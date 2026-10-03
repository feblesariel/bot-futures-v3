const { randomUUID } = require("node:crypto");
const { Op } = require("sequelize");
const { defaults, validate, fault } = require("./policy");
const { MarketData } = require("./data");
const math = require("./math");
const OPEN = [
  "PLANNED",
  "OPEN",
  "PARTIALLY_FILLED",
  "CANCEL_PENDING",
  "REPLACE_PENDING",
  "RECONCILING",
];
const horizons = [100, 500, 1000, 5000, 30000];
const reasons = {
  STOPPED: "Detenido por el usuario.",
  OBSERVING: "Reuniendo una muestra inicial del mercado.",
  NO_MARKETS: "No se encontraron mercados compatibles.",
  STALE_BOOK: "Libro desincronizado o datos desactualizados.",
  STALE_TRADES: "Flujo de operaciones sin datos recientes.",
  FAIR_INCONSISTENT:
    "Las referencias de precio no son suficientemente consistentes.",
  SYNTHETIC_STALE: "Referencia sintética desactualizada.",
  SPREAD_INSUFFICIENT: "El spread no cubre fees, buffers y edge mínimo.",
  CAPITAL_REQUIRED: "Asigná capital simulado para evaluar quotes.",
  VALUATION_REQUIRED: "Falta una referencia fresca para valorar el capital.",
  SIZE_DEPTH_OR_INVENTORY:
    "Tamaño mínimo, profundidad o inventario impiden cotizar.",
  DAILY_LOSS: "Límite de pérdida diaria alcanzado.",
  DRAWDOWN: "Límite de drawdown alcanzado.",
  TOXICITY: "Volatilidad o selección adversa elevadas.",
  CHURN: "Límite de reemplazos alcanzado.",
  DATABASE_LEASE_LOST: "Ownership de DB pendiente de recuperación.",
  MARKET_CONNECTION: "Conexión pública Binance interrumpida.",
  SIMULATION_ERROR: "La simulación requiere revisar su estado persistido.",
};
const json = (value) => JSON.parse(JSON.stringify(value));
class MarketMaker {
  constructor(
    db,
    {
      data = new MarketData(),
      leaseReady = () => true,
      notify = async () => {},
      now = Date.now,
      feeResolver = null,
      liveEnabled = false,
    } = {},
  ) {
    Object.assign(this, {
      db,
      data,
      leaseReady,
      notify,
      now,
      feeResolver,
      liveEnabled,
    });
    this.state = "STOPPED";
    this.running = false;
    this.queue = Promise.resolve();
    this.samples = new Map();
    this.views = new Map();
    this.quotes = new Map();
    this.accounts = new Map();
    this.pendingMarkouts = new Map();
    this.markoutHistory = new Map();
    this.metrics = new Map();
    this.replacements = [];
    this.lastObserved = new Map();
    this.lastPersisted = new Map();
    this.transition = false;
    data.on("trade", (trade) => {
      if (this.running && this.quotes.size)
        void this.serial(() => this.trade(trade)).catch(() => {});
    });
    data.on("invalid", () => {
      if (this.running)
        void this.serial(() => this.cancelAll("STALE_BOOK")).catch(() => {});
    });
    data.on("book", (symbol) => {
      if (this.running) this.sample(symbol);
    });
  }
  serial(fn) {
    const work = this.queue.then(fn);
    this.queue = work.catch(async (error) => {
      if (error.status) return;
      this.running = false;
      this.state = "ERROR";
      this.reason = "SIMULATION_ERROR";
      this.incident = {
        code: error.code || "MM_RUNTIME_ERROR",
        message: reasons.SIMULATION_ERROR,
        at: new Date(this.now()).toISOString(),
      };
      clearInterval(this.timer);
      this.data.stop();
      try {
        await this.config?.update({ state: "ERROR", incident: this.incident });
        await this.notify(
          "Market Making requiere revisión: simulación detenida.",
        );
      } catch {
        /* Existing evidence remains persisted for restart. */
      }
    });
    return work;
  }
  async initialize() {
    this.config = await this.db.MarketMakingConfiguration.findByPk(1);
    if (!this.config)
      throw fault("Ejecute npm run migrate.", "MM_SCHEMA_REQUIRED", 503);
    this.p = validate(this.config.policy);
    this.mode = this.config.mode;
    // No replay of missed trades or auto-promotion: unclean restart cancels
    // persisted simulated quotes, without resetting inventory or fees.
    await this.db.MarketMakingQuote.update(
      {
        status: "CANCELLED",
        reason: "RESTART",
        closedAt: new Date(this.now()),
      },
      { where: { status: OPEN } },
    );
    await this.config.update({ state: "STOPPED", incident: null });
    this.incident = null;
    const rows = await this.db.MarketMakingAccount.findAll({
      where: { mode: this.mode },
    });
    for (const row of rows) this.accounts.set(row.symbol, row);
    const observations = await this.db.MarketMakingObservation.findAll({
      where: { mode: this.mode },
      order: [["bucket", "DESC"]],
      limit: 100,
    });
    for (const row of observations)
      if (!this.metrics.has(row.symbol))
        this.metrics.set(row.symbol, row.metrics);
    const fills = await this.db.MarketMakingFill.findAll({
      where: { mode: this.mode },
      order: [["executedAt", "DESC"]],
      limit: 200,
    });
    for (const fill of fills) {
      const missing = horizons.some((h) => !(String(h) in fill.markouts));
      if (missing)
        this.pendingMarkouts.set(fill.id, {
          row: fill,
          markouts: { ...fill.markouts },
          dirty: false,
        });
      if (Number.isFinite(fill.markouts["5000"]?.bps)) {
        const xs = this.markoutHistory.get(fill.symbol) || [];
        xs.push(fill.markouts["5000"].bps);
        this.markoutHistory.set(fill.symbol, xs.slice(-50));
      }
    }
    return this.snapshot();
  }
  async configure(input) {
    return this.serial(async () => {
      if (this.running || this.transition)
        throw fault(
          "Detenga Market Making antes de configurar.",
          "MM_MUST_STOP",
          409,
        );
      if (!["SHADOW", "PAPER"].includes(input.mode || this.mode))
        throw fault(
          "LIVE no está implementado ni habilitado en esta versión.",
          "MM_LIVE_UNAVAILABLE",
          409,
        );
      if (input.revision !== this.config.revision)
        throw fault(
          "La configuración cambió. Recargá la pantalla.",
          "MM_CONFIGURATION_CHANGED",
          409,
        );
      const mode = input.mode || this.mode,
        p = validate({ ...this.p, ...input.policy });
      const existing = await this.db.MarketMakingAccount.findOne({
        where: { mode, symbol: p.symbol },
      });
      if (existing && existing.ledger.initialCapitalUSD !== p.capital)
        throw fault(
          "El capital de un mercado ya inicializado se conserva. No se reinicia su contabilidad al configurar.",
          "MM_CAPITAL_LOCKED",
          409,
        );
      if (
        this.mode === mode &&
        this.p.symbol &&
        p.symbol !== this.p.symbol &&
        (await this.db.MarketMakingAccount.count({ where: { mode } }))
      )
        throw fault(
          "Esta simulación ya tiene inventario. Conservá el mercado; no se reasigna capital automáticamente.",
          "MM_INVENTORY_OWNERSHIP",
          409,
        );
      await this.config.update({
        mode,
        policy: p,
        revision: this.config.revision + 1,
      });
      this.mode = mode;
      this.p = p;
      this.fees = null;
      this.metrics.clear();
      this.markoutHistory.clear();
      this.pendingMarkouts.clear();
      this.views.clear();
      this.samples.clear();
      this.lastObserved.clear();
      this.lastPersisted.clear();
      this.accounts.clear();
      for (const row of await this.db.MarketMakingAccount.findAll({
        where: { mode },
      }))
        this.accounts.set(row.symbol, row);
      await this.initialize();
      return this.snapshot();
    });
  }
  async start() {
    if (this.transition)
      throw fault("Hay una transición pendiente.", "MM_BUSY", 409);
    this.transition = true;
    try {
      return await this.serial(async () => {
        if (this.running) return this.snapshot();
        if (!this.leaseReady())
          throw fault(reasons.DATABASE_LEASE_LOST, "DATABASE_LEASE_LOST", 503);
        await this.cancelAll("RESTART");
        this.accounts.clear();
        for (const row of await this.db.MarketMakingAccount.findAll({
          where: { mode: this.mode },
        }))
          this.accounts.set(row.symbol, row);
        if (!["SHADOW", "PAPER"].includes(this.mode))
          throw fault("LIVE no está disponible.", "MM_LIVE_UNAVAILABLE", 409);
        this.fees = {
          makerFeeBps: Math.max(10, this.p.makerFeeBps),
          takerFeeBps: Math.max(10, this.p.takerFeeBps),
          estimated: true,
          source: "CONSERVATIVE_ESTIMATE",
          at: this.now(),
        };
        if (this.feeResolver && this.p.symbol) {
          try {
            const fees = await this.feeResolver(this.p.symbol);
            if (
              fees.estimated === false &&
              Number.isFinite(fees.makerFeeBps) &&
              fees.makerFeeBps >= 0 &&
              fees.makerFeeBps <= 100
            )
              this.fees = fees;
          } catch {
            /* Public simulation remains available with conservative fees. */
          }
        }
        this.state = "RECOVERING";
        this.reason = "OBSERVING";
        await this.data.start(this.p);
        if (
          this.p.symbol &&
          !this.data.markets.some((m) => m.symbol === this.p.symbol)
        ) {
          this.data.stop();
          this.state = "STOPPED";
          this.reason = "MM_MARKET_UNAVAILABLE";
          await this.config.update({ state: "STOPPED" });
          throw fault(
            "El mercado configurado no está disponible para maker Spot.",
            "MM_MARKET_UNAVAILABLE",
            409,
          );
        }
        this.samples.clear();
        this.views.clear();
        this.lastObserved.clear();
        this.lastPersisted.clear();
        this.startedAt = this.now();
        this.running = true;
        this.state = "OBSERVING";
        this.incident = null;
        await this.config.update({ state: "OBSERVING", incident: null });
        this.timer = setInterval(() => {
          if (!this.tickPending) {
            this.tickPending = true;
            void this.serial(() => this.tick())
              .finally(() => {
                this.tickPending = false;
              })
              .catch(() => {});
          }
        }, 250);
        await this.notify(
          "Market Making inició " + this.mode + ". Sin órdenes reales.",
        );
        return this.snapshot();
      });
    } finally {
      this.transition = false;
    }
  }
  async stop() {
    if (this.transition)
      throw fault("Hay una transición pendiente.", "MM_BUSY", 409);
    this.transition = true;
    this.running = false;
    clearInterval(this.timer);
    this.data.stop();
    try {
      return await this.serial(async () => {
        await this.cancelAll("STOPPED");
        await this.flushMarkouts(true);
        await this.persistAccounts();
        this.state = "STOPPED";
        this.reason = "STOPPED";
        await this.config.update({ state: "STOPPED" });
        await this.notify(
          "Market Making detenido. Inventario simulado conservado.",
        );
        return this.snapshot();
      });
    } finally {
      this.transition = false;
    }
  }
  async shutdown() {
    this.running = false;
    clearInterval(this.timer);
    this.data.stop();
    await this.queue;
    if (this.leaseReady()) {
      await this.cancelAll("SHUTDOWN");
      await this.flushMarkouts(true);
      await this.persistAccounts();
    }
    await this.data.flush();
  }
  async persistAccounts() {
    for (const row of this.accounts.values())
      await row.update({ ledger: json(row.ledger) });
    for (const [symbol, view] of this.views)
      await this.db.MarketMakingObservation.upsert({
        mode: this.mode,
        symbol,
        bucket: Math.floor(this.now() / this.p.snapshotMs),
        snapshot: json({
          fair: view.fair,
          edge: view.plan.edge,
          reasons: view.plan.reasons,
        }),
        metrics: json(this.metric(symbol)),
      });
  }
  async leaseLost() {
    this.running = false;
    clearInterval(this.timer);
    this.data.stop();
    this.reason = "DATABASE_LEASE_LOST";
    this.state = "PAUSED";
    await this
      .queue; /* No DB mutation without ownership. Startup will cancel persisted simulated quotes. */
  }
  sample(symbol) {
    const now = this.now(),
      market = this.data.markets.find((m) => m.symbol === symbol);
    if (!market) return;
    const book = this.data.books.get(symbol)?.view(now, this.p.staleMs),
      synthetic = this.data.synthetic(market, this.p),
      rate = this.data.value("USDT", market.quote, this.p),
      fair =
        book &&
        math.fairValue(
          book,
          synthetic,
          { ...this.p, depthReferenceQuote: 100 * (rate?.value || 1) },
          now,
        );
    if (!fair) return;
    const list = this.samples.get(symbol) || [],
      last = list.at(-1);
    if (!last || book.eventAt - last.at >= 80) {
      list.push({
        at: book.eventAt,
        fair: fair.value,
        spreadBps: fair.spreadBps,
      });
      while (list.length > 2400 || (list.length && now - list[0].at > 60000))
        list.shift();
      this.samples.set(symbol, list);
    }
    for (const fill of this.pendingMarkouts.values())
      if (fill.row.symbol === symbol) {
        const age = book.eventAt - new Date(fill.row.executedAt).getTime();
        for (const h of horizons) {
          if (String(h) in fill.markouts || age < h) continue;
          const tolerance = Math.max(100, h * 0.05);
          fill.markouts[h] =
            age - h <= tolerance
              ? {
                  bps:
                    ((fill.row.side === "BUY"
                      ? fair.value - Number(fill.row.price)
                      : Number(fill.row.price) - fair.value) /
                      Number(fill.row.price)) *
                    10000,
                  fair: fair.value,
                  observedAt: book.eventAt,
                  delayMs: age - h,
                }
              : null;
          fill.dirty = true;
        }
      }
  }
  async account(market, fair) {
    const rate = this.data.value("USDT", market.quote, this.p);
    if (!rate) return null;
    let row = this.accounts.get(market.symbol);
    if (!row && this.p.capital > 0) {
      const capital = this.p.capital * rate.value,
        base = (capital * this.p.targetInventoryPct) / 100 / fair.value;
      const [created] = await this.db.MarketMakingAccount.findOrCreate({
        where: { mode: this.mode, symbol: market.symbol },
        defaults: {
          baseAsset: market.base,
          quoteAsset: market.quote,
          ledger: {
            base,
            quote: capital - base * fair.value,
            averageCost: fair.value,
            initialCapital: capital,
            initialCapitalUSD: this.p.capital,
            initialFair: fair.value,
            fees: 0,
            grossSpreadCapture: 0,
            realizedPnl: 0,
            turnover: 0,
            peakEquity: capital,
            day: new Date(this.now()).toISOString().slice(0, 10),
            dayEquity: capital,
            ownership: "BOT_OWNED_SIMULATED",
          },
        },
      });
      row = created;
      this.accounts.set(market.symbol, row);
    }
    return row ? { row, rate: rate.value, ledger: json(row.ledger) } : null;
  }
  metric(symbol) {
    if (!this.metrics.has(symbol))
      this.metrics.set(symbol, {
        observedMs: 0,
        quotedMs: 0,
        quotes: 0,
        fills: 0,
        partials: 0,
        optimisticTouches: 0,
        conservativeFills: 0,
        cancels: 0,
        replacements: 0,
        quoteLifetimeMs: 0,
        maxInventoryPct: 50,
        tradeCount: 0,
      });
    return this.metrics.get(symbol);
  }
  async tick() {
    if (!this.running) return;
    if (!this.leaseReady()) {
      this.running = false;
      clearInterval(this.timer);
      this.data.stop();
      this.reason = "DATABASE_LEASE_LOST";
      this.state = "PAUSED";
      return;
    }
    const now = this.now();
    let chosen = null;
    if (now - this.data.discoveredAt > 1800000) {
      await this.cancelAll("MARKET_REFRESH");
      await this.data.start(this.p);
    }
    for (const m of this.data.markets) {
      const book = this.data.books.get(m.symbol)?.view(now, this.p.staleMs) || {
        valid: false,
      };
      const synthetic = this.data.synthetic(m, this.p),
        rate = this.data.value("USDT", m.quote, this.p),
        fair = math.fairValue(
          book,
          synthetic,
          { ...this.p, depthReferenceQuote: 100 * (rate?.value || 1) },
          now,
        );
      const samples = this.samples.get(m.symbol) || [],
        quality = math.quality(
          samples,
          book,
          this.p,
          now,
          this.markoutHistory.get(m.symbol) || [],
        );
      if (fair)
        fair.confidence = Math.max(
          0,
          fair.confidence -
            15 * Math.min(1, quality.volatilityBps / this.p.maxVolBps),
        );
      const active = m.symbol === this.p.symbol,
        account = active && fair ? await this.account(m, fair) : null;
      if (account) {
        const equity = account.ledger.quote + account.ledger.base * fair.value,
          day = new Date(now).toISOString().slice(0, 10);
        account.ledger.peakEquity = Math.max(account.ledger.peakEquity, equity);
        account.ledger.maxDrawdownPct = Math.max(account.ledger.maxDrawdownPct || 0, (account.ledger.peakEquity - equity) / account.ledger.peakEquity * 100);
        account.ledger.lastFair = fair.value;
        account.ledger.lastValuedAt = now;
        if (day !== account.ledger.day) {
          account.ledger.day = day;
          account.ledger.dayEquity = equity;
        }
        account.row.set("ledger", account.ledger);
      }
      const convertedPolicy = {
        ...this.effectivePolicy(active),
        capital: this.p.capital * (account?.rate || 0),
      };
      const plan = math.plan(
        m,
        book,
        fair,
        account?.ledger,
        convertedPolicy,
        quality,
        now,
      );
      if (fair && active && !account) plan.reasons.push("VALUATION_REQUIRED");
      if (this.data.reference(m, this.p).length && !synthetic)
        plan.reasons.push("SYNTHETIC_STALE");
      if (now - (this.data.tradesAt.get(m.symbol) || 0) > this.p.tradeStaleMs)
        plan.reasons.push("STALE_TRADES");
      if (
        now - this.startedAt < this.p.minObserveSeconds * 1000 ||
        samples.length < 20
      )
        plan.reasons.push("OBSERVING");
      if (!this.p.symbol) plan.reasons.push("CAPITAL_REQUIRED");
      const metric = this.metric(m.symbol),
        previous = this.lastObserved.get(m.symbol) || now,
        dt = Math.min(1000, now - previous);
      this.lastObserved.set(m.symbol, now);
      if (fair) metric.observedMs += dt;
      if (this.quotes.size && active) metric.quotedMs += dt;
      metric.maxInventoryPct = Math.max(
        metric.maxInventoryPct,
        plan.inventoryPct,
      );
      const spreads = samples.map((s) => s.spreadBps);
      const conservativeSpread = math.quantile(spreads, 0.1);
      if (conservativeSpread != null) {
        plan.edge.sustainableNetEdgeBps =
          Math.min(fair?.spreadBps || 0, conservativeSpread) -
          plan.edge.makerFeesBps -
          plan.edge.inventoryCostBps -
          plan.edge.adverseSelectionBufferBps -
          plan.edge.executionBufferBps;
        if (
          plan.edge.sustainableNetEdgeBps < this.p.minNetEdgeBps &&
          !plan.reasons.includes("SPREAD_INSUFFICIENT")
        )
          plan.reasons.unshift("SPREAD_INSUFFICIENT");
      }
      const view = {
        ...m,
        book,
        fair,
        quality,
        plan: { ...plan, quotes: plan.reasons.length ? [] : plan.quotes },
        spreadStatistics: {
          samples: spreads.length,
          mean: math.mean(spreads),
          median: math.quantile(spreads, 0.5),
          p10: math.quantile(spreads, 0.1),
          p90: math.quantile(spreads, 0.9),
        },
        metrics: metric,
        reason: plan.reasons[0] || null,
      };
      this.views.set(m.symbol, view);
      if (active) {
        chosen = view;
        if (plan.reasons.length) await this.cancelAll(plan.reasons[0]);
        else await this.requote(m, view, account, now);
      }
      if (now - (this.lastPersisted.get(m.symbol) || 0) >= this.p.snapshotMs) {
        await this.db.MarketMakingObservation.upsert({
          mode: this.mode,
          symbol: m.symbol,
          bucket: Math.floor(now / this.p.snapshotMs),
          snapshot: json({
            fair,
            quality,
            book: { bid: book.bid, ask: book.ask, id: book.id, at: book.at },
            edge: plan.edge,
            reasons: plan.reasons,
            inventoryPct: plan.inventoryPct,
            skew: plan.skew,
          }),
          metrics: json(metric),
        });
        if (account) await account.row.update({ ledger: account.ledger });
        this.lastPersisted.set(m.symbol, now);
      }
    }
    await this.flushMarkouts();
    const state = !this.data.markets.length
      ? "PAUSED"
      : chosen?.reason
        ? chosen.reason === "OBSERVING" ? "OBSERVING" : "PAUSED"
        : chosen
          ? chosen.quality.state === "CAUTIOUS"
            ? "CAUTIOUS"
            : this.quotes.size
              ? "QUOTING"
              : "READY"
          : "OBSERVING";
    this.reason = !this.data.markets.length
      ? "NO_MARKETS"
      : chosen?.reason || (!this.p.symbol ? "CAPITAL_REQUIRED" : null);
    if (state !== this.state) {
      this.state = state;
      await this.config.update({ state });
      if (["DAILY_LOSS", "DRAWDOWN", "TOXICITY"].includes(this.reason))
        await this.notify("Market Making pausado: " + reasons[this.reason]);
    }
  }
  async requote(m, view, account, now) {
    this.replacements = this.replacements.filter((at) => now - at < 60000);
    for (const quote of [...this.quotes.values()]) {
      const desired = view.plan.quotes.find((x) => x.side === quote.side),
        age = now - quote.createdAt;
      const reprice =
        !desired ||
        desired.quantity < quote.quantity - quote.filledQuantity - 1e-10 ||
        age >= this.p.maxQuoteAgeMs ||
        (age >= this.p.minReplaceMs &&
          (Math.abs(quote.price - desired.price) >=
            m.tick * this.p.repriceTicks ||
            Math.abs(view.fair.value / quote.context.fair.value - 1) * 10000 >=
              this.p.fairMoveBps ||
            Math.abs(view.plan.inventoryPct - quote.context.inventoryPct) > 5));
      if (reprice) {
        await this.cancel(quote, desired ? "REPLACED" : "INVENTORY_LIMIT");
        if (desired) this.replacements.push(now);
      }
    }
    if (this.replacements.length >= this.p.maxReplacementsPerMinute) {
      view.reason = "CHURN";
      view.plan.reasons.push("CHURN");
      await this.cancelAll("CHURN");
      return;
    }
    for (const desired of view.plan.quotes) {
      if (
        [...this.quotes.values()].some((x) => x.side === desired.side) ||
        this.quotes.size >= this.p.maxOpenOrders
      )
        continue;
      const id = randomUUID(),
        context = json({
          fair: view.fair,
          book: {
            bid: view.book.bid,
            ask: view.book.ask,
            id: view.book.id,
            at: view.book.at,
          },
          edge: view.plan.edge,
          quality: view.quality,
          inventoryPct: view.plan.inventoryPct,
          skew: view.plan.skew,
          policy: this.effectivePolicy(),
          fees: this.fees,
          filters: m.filters,
          feesEstimated: this.fees?.estimated !== false,
          ownership: "BOT_OWNED_SIMULATED",
          quoteUSD: desired.notional / account.rate,
          quoteAsset: m.quote,
        });
      const simulation = {
        queueAhead: desired.estimatedQueueAhead,
        initialQueueAhead: desired.estimatedQueueAhead,
        executedThroughLevel: 0,
        touched: false,
        createdAt: now,
        restUntil: now + this.p.minQuoteRestMs,
      };
      const row = await this.db.MarketMakingQuote.create({
        id,
        mode: this.mode,
        symbol: m.symbol,
        ...desired,
        status: "PLANNED",
        context,
        simulation,
      });
      await row.update({ status: "OPEN" });
      this.quotes.set(id, {
        ...desired,
        id,
        createdAt: now,
        queueAhead: simulation.queueAhead,
        filledQuantity: 0,
        context,
        simulation,
        row,
      });
      this.metric(m.symbol).quotes++;
    }
  }
  async cancel(quote, reason) {
    if (!this.leaseReady()) return;
    const status = reason === "REPLACED" ? "REPLACED" : "CANCELLED";
    await quote.row.update({
      status: reason === "REPLACED" ? "REPLACE_PENDING" : "CANCEL_PENDING",
    });
    await quote.row.update({
      status,
      reason,
      closedAt: new Date(this.now()),
      simulation: { ...quote.simulation, queueAhead: quote.queueAhead },
    });
    this.quotes.delete(quote.id);
    const metric = this.metric(quote.row.symbol);
    metric.cancels++;
    metric.replacements += reason === "REPLACED" ? 1 : 0;
    metric.quoteLifetimeMs += this.now() - quote.createdAt;
  }
  async cancelAll(reason) {
    for (const quote of [...this.quotes.values()])
      await this.cancel(quote, reason);
  }
  async trade(trade) {
    if (![...this.quotes.values()].some((q) => q.row.symbol === trade.symbol))
      return;
    this.lastTradeIds ||= new Map();
    if (
      this.lastTradeIds.has(trade.symbol) &&
      BigInt(trade.id) <= BigInt(this.lastTradeIds.get(trade.symbol))
    )
      return;
    this.lastTradeIds.set(trade.symbol, trade.id);
    if (!this.running || !this.leaseReady()) return;
    const now = this.now(),
      view = this.views.get(trade.symbol),
      book = this.data.books.get(trade.symbol)?.view(now, this.p.staleMs);
    if (
      !book?.valid ||
      !view?.fair ||
      now - trade.at > this.p.staleMs ||
      trade.at > now + 1000
    ) {
      await this.cancelAll("STALE_BOOK");
      return;
    }
    this.metric(trade.symbol).tradeCount++;
    for (const quote of [...this.quotes.values()].filter(
      (q) => q.row.symbol === trade.symbol,
    )) {
      if (
        quote.simulation.lastTradeId &&
        BigInt(trade.id) <= BigInt(quote.simulation.lastTradeId)
      )
        continue;
      quote.simulation.lastTradeId = trade.id;
      const previous = quote.queueAhead,
        flow = math.consume(quote, trade, this.p, now);
      if (!flow.touch) continue;
      if (!quote.simulation.touched) {
        quote.simulation.touched = true;
        quote.simulation.touchAt = trade.at;
        this.metric(trade.symbol).optimisticTouches++;
      }
      quote.simulation.executedThroughLevel += flow.executedThroughLevel;
      if (flow.fill <= 0) continue;
      const quantity = math.quantize(flow.fill, view.step);
      if (quantity <= 0) continue;
      const key = { quoteId: quote.id, tradeId: trade.id };
      let evidence, fill;
      await this.db.sequelize.transaction(async (transaction) => {
        if (await this.db.MarketMakingFill.findOne({ where: key, transaction }))
          return;
        const row = await this.db.MarketMakingAccount.findOne({
          where: { mode: this.mode, symbol: trade.symbol },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!row || row.ledger.ownership !== "BOT_OWNED_SIMULATED")
          throw Error("Inventory ownership missing");
        const ledger = json(row.ledger),
          cached = this.accounts.get(trade.symbol)?.ledger;
        if (cached) {
          ledger.peakEquity = Math.max(ledger.peakEquity, cached.peakEquity);
          ledger.maxDrawdownPct = Math.max(ledger.maxDrawdownPct || 0, cached.maxDrawdownPct || 0);
          ledger.day = cached.day;
          ledger.dayEquity = cached.dayEquity;
        }
        const currentFair = math.fairValue(
          book,
          this.data.synthetic(view, this.p),
          this.p,
          now,
        );
        if (!currentFair) throw Error("Fill valuation missing");
        ledger.lastFair = currentFair.value;
        ledger.lastValuedAt = now;
        evidence = math.applyFill(
          ledger,
          quote,
          quantity,
          currentFair.value,
          quote.context.policy,
          now,
        );
        fill = await this.db.MarketMakingFill.create(
          {
            ...key,
            mode: this.mode,
            symbol: trade.symbol,
            side: quote.side,
            price: quote.price,
            quantity,
            fee: evidence.fee,
            executedAt: new Date(trade.at),
            markouts: {},
            evidence: {
              ...evidence,
              trade,
              fillFair: currentFair.value,
              estimatedQueueAhead: previous,
              executedThroughLevel: quote.simulation.executedThroughLevel,
              timeToFillMs: trade.at - quote.createdAt,
              spreadBucket: Math.floor(currentFair.spreadBps / 10) * 10,
              volatilityBps: view.quality.volatilityBps,
              model: "QUEUE_ADJUSTED_SIMULATION",
            },
          },
          { transaction },
        );
        await row.update({ ledger }, { transaction });
        await quote.row.update(
          {
            filledQuantity: quote.filledQuantity + quantity,
            status:
              quote.filledQuantity + quantity >= quote.quantity - 1e-10
                ? "FILLED"
                : "PARTIALLY_FILLED",
            simulation: { ...quote.simulation, queueAhead: quote.queueAhead },
            closedAt:
              quote.filledQuantity + quantity >= quote.quantity - 1e-10
                ? new Date(now)
                : null,
          },
          { transaction },
        );
        this.accounts.set(trade.symbol, row);
      });
      if (!fill) continue;
      const firstFill = quote.filledQuantity === 0;
      quote.filledQuantity += quantity;
      this.pendingMarkouts.set(fill.id, {
        row: fill,
        markouts: {},
        dirty: false,
      });
      const metric = this.metric(trade.symbol);
      if (firstFill) metric.filledQuotes = (metric.filledQuotes || 0) + 1;
      metric.fills++;
      metric.conservativeFills++;
      if (quote.filledQuantity < quote.quantity - 1e-10) metric.partials++;
      else {
        this.quotes.delete(quote.id);
        metric.quoteLifetimeMs += now - quote.createdAt;
      }
      // Re-evaluate inventory before any further quote or fill callback.
      const ledger = this.accounts.get(trade.symbol).ledger;
      const proposed = math.plan(
        view,
        book,
        view.fair,
        ledger,
        { ...this.effectivePolicy(), capital: ledger.initialCapital },
        view.quality,
        now,
      );
      for (const open of [...this.quotes.values()])
        if (!proposed.quotes.some((q) => q.side === open.side))
          await this.cancel(open, "INVENTORY_LIMIT");
    }
  }
  async flushMarkouts(final = false) {
    for (const [id, fill] of this.pendingMarkouts) {
      const age = this.now() - new Date(fill.row.executedAt).getTime();
      for (const h of horizons)
        if (
          !(String(h) in fill.markouts) &&
          (final || age > h + Math.max(100, h * 0.05))
        ) {
          fill.markouts[h] = null;
          fill.dirty = true;
        }
      if (fill.dirty) {
        await fill.row.update({ markouts: { ...fill.markouts } });
        fill.dirty = false;
      }
      if (horizons.every((h) => String(h) in fill.markouts)) {
        const x = fill.markouts["5000"]?.bps;
        if (Number.isFinite(x)) {
          const xs = this.markoutHistory.get(fill.row.symbol) || [];
          xs.push(x);
          this.markoutHistory.set(fill.row.symbol, xs.slice(-50));
        }
        this.pendingMarkouts.delete(id);
      }
    }
  }
  snapshot() {
    const selected = this.views.get(this.p?.symbol),
      account = this.accounts.get(this.p?.symbol)?.ledger,
      fair = selected?.fair?.value || account?.lastFair,
      valid =
        this.running &&
        selected?.book?.valid &&
        this.now() - selected.book.at <= this.p?.staleMs,
      rate =
        this.p?.symbol &&
        selected &&
        this.data.value("USDT", selected.quote, this.p)?.value;
    const equity = account && fair ? account.quote + account.base * fair : null;
    const reserved = [...this.quotes.values()].reduce(
      (s, q) =>
        s +
        (q.quantity - q.filledQuantity) *
          q.price *
          (q.side === "BUY"
            ? 1 + (q.context.policy.makerFeeBps || 0) / 10000
            : 1),
      0,
    );
    const net = equity == null ? null : equity - account.initialCapital;
    const markets = [...this.views.values()]
      .map((v) => ({ ...v, reasonText: reasons[v.reason] || null }))
      .sort(
        (a, b) =>
          b.plan.edge.expectedNetEdgeBps - a.plan.edge.expectedNetEdgeBps,
      );
    return {
      at: new Date(this.now()).toISOString(),
      mode: this.mode,
      state: this.state,
      reason: this.reason,
      reasonText: reasons[this.reason] || null,
      running: this.running,
      transition: this.transition,
      liveAvailable: false,
      liveAvailability: this.liveEnabled
        ? "NOT_IMPLEMENTED"
        : "DISABLED_BY_SERVER",
      fees: this.fees || {
        makerFeeBps: Math.max(10, this.p?.makerFeeBps || 10),
        estimated: true,
        source: "CONSERVATIVE_ESTIMATE",
      },
      policy: this.p,
      revision: this.config?.revision,
      incident: this.incident || null,
      health: {
        public: this.data.state,
        book: !this.running
          ? "NOT_REQUIRED"
          : valid
            ? "SYNCHRONIZED"
            : "WAITING",
        lease: this.leaseReady() ? "HELD" : "LOST",
      },
      discovery: {
        candidates: this.data.candidateCount || 0,
        observed: this.data.markets.length,
        at: this.data.discoveredAt || null,
      },
      selected: selected
        ? { ...selected, reasonText: reasons[selected.reason] || null }
        : null,
      markets,
      quotes: [...this.quotes.values()].map((q) => ({
        id: q.id,
        mode: this.mode,
        symbol: q.row.symbol,
        side: q.side,
        price: q.price,
        quantity: q.quantity,
        filledQuantity: q.filledQuantity,
        status: q.row.status,
        createdAt: q.createdAt,
        queueAhead: q.queueAhead,
        context: q.context,
      })),
      account: account
        ? {
            ...account,
            baseAsset:
              selected?.base || this.accounts.get(this.p.symbol).baseAsset,
            quoteAsset:
              selected?.quote || this.accounts.get(this.p.symbol).quoteAsset,
            equity,
            valuationCurrent: !!valid,
            capitalUSD: account.initialCapitalUSD,
            equityUSD: equity != null && rate ? equity / rate : null,
            reserved,
            available: equity == null ? null : Math.max(0, equity - reserved),
            grossSpreadCapture: account.grossSpreadCapture,
            inventoryPnl:
              net == null
                ? null
                : net - account.grossSpreadCapture + account.fees,
            netPnl: net,
            unrealizedPnl:
              account && fair
                ? (fair - account.averageCost) * account.base
                : null,
            maxDrawdownPct:
              equity == null
                ? null
                : Math.max(
                    account.maxDrawdownPct || 0,
                    ((account.peakEquity - equity) / account.peakEquity) * 100,
                  ),
          }
        : null,
      metrics: this.p?.symbol ? this.metrics.get(this.p.symbol) || null : null,
    };
  }
  effectivePolicy(selected = true) {
    return {
      ...this.p,
      makerFeeBps:
        selected && this.fees
          ? this.fees.makerFeeBps
          : Math.max(10, this.p.makerFeeBps),
    };
  }
  async activity(query = {}) {
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1)),
      size = 20;
    const result = await this.db.MarketMakingQuote.findAndCountAll({
      where: { mode: this.mode },
      order: [["createdAt", "DESC"]],
      limit: size,
      offset: (page - 1) * size,
    });
    const ids = result.rows.map((q) => q.id);
    const fills = ids.length
      ? await this.db.MarketMakingFill.findAll({
          where: { quoteId: { [Op.in]: ids } },
          order: [["executedAt", "ASC"]],
        })
      : [];
    return {
      mode: this.mode,
      rows: result.rows.map((q) => ({
        ...q.toJSON(),
        fills: fills.filter((f) => f.quoteId === q.id),
      })),
      total: result.count,
      pages: Math.max(1, Math.ceil(result.count / size)),
      page,
    };
  }
  async evaluation() {
    const fills = await this.db.MarketMakingFill.findAll({
      where: { mode: this.mode },
      order: [["executedAt", "DESC"]],
      limit: 500,
    });
    const summarize = (rows) =>
      Object.fromEntries(
        horizons.map((h) => {
          const values = rows
            .map((f) => f.markouts[h]?.bps)
            .filter(Number.isFinite);
          return [
            h,
            {
              samples: values.length,
              missing: rows.length - values.length,
              meanBps: math.mean(values),
              medianBps: math.quantile(values, 0.5),
              adversePct: values.length
                ? (values.filter((x) => x < 0).length / values.length) * 100
                : null,
            },
          ];
        }),
      );
    const group = (key) => {
      const groups = {};
      for (const f of fills) {
        const label = key(f);
        (groups[label] ||= []).push(f);
      }
      return Object.fromEntries(
        Object.entries(groups).map(([k, rows]) => [k, summarize(rows)]),
      );
    };
    return {
      mode: this.mode,
      scope: "LAST_500_RECORDED_FILLS",
      fills: fills.length,
      markouts: summarize(fills),
      byMarket: group((f) => f.symbol),
      byHourUTC: group((f) =>
        new Date(f.executedAt).toISOString().slice(11, 13),
      ),
      bySpreadBucket: group((f) => String(f.evidence.spreadBucket)),
      byVolatility: group((f) =>
        f.evidence.volatilityBps >= this.p.cautiousVolBps
          ? "CAUTIOUS"
          : "NORMAL",
      ),
    };
  }
}
module.exports = { MarketMaker, OPEN, reasons };
