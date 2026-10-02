const { randomUUID } = require("node:crypto");
const { CORE, policy, fault } = require("./policy");
const { d, str } = require("./decimal");
const { FxStore, plain } = require("./store");
const Spot = require("./spot"),
  Market = require("./market"),
  Inventory = require("./inventory"),
  math = require("./math");
const { FxExecutor, CLOSED } = require("./execution");
const { Opportunities, evidence } = require("./opportunities");
const { operationalState } = require("./state");
class FxEngine {
  constructor(
    db,
    secrets,
    {
      liveEnabled = false,
      leaseReady = () => true,
      adapter,
      market,
      notify = async () => {},
      now = Date.now,
    } = {},
  ) {
    Object.assign(this, { db, liveEnabled, leaseReady, notify, now });
    this.store = new FxStore(db);
    this.adapter = adapter || new Spot(secrets);
    this.market = market || new Market(this.adapter);
    this.mode = "PAPER";
    this.busy = false;
    this.transition = false;
    this.stopRequested = false;
    this.closed = false;
    this.lastEvaluation = 0;
    this.privateAt = 0;
    this.lastRebalance = 0;
    this.executor = new FxExecutor(this.store, this.adapter, this.market, {
      guard: (mode, p, operation) => this.guard(mode, p, operation),
      notify: (type, data) => this.notification(type, data),
      now,
    });
    this.opportunities = new Opportunities(this.store);
    this.market.on("tick", () => this.schedule());
    this.market.on("problem", () => this.schedule());
  }
  async initialize() {
    const selected = (
      await this.store.rows("EngineState", {}, { limit: 2 })
    ).find((s) => s.selected);
    this.mode = selected?.mode || "PAPER";
    for (const mode of ["PAPER", "LIVE"]) {
      const row = await this.store.get("EngineState", mode);
      if (row.state !== "STOPPED")
        await row.update({ state: "STOPPED", reason: "PROCESS_RESTART" });
    }
    await this.opportunities.initialize(this.mode);
    const config = await this.store.get("Configuration", this.mode);
    this.p = policy(config.policy);
    // Public observer only. Startup never authorizes a new cycle or funding.
    this.marketStart = this.market
      .start(this.p)
      .catch((error) => this.degrade(error.code || "FX_MARKET_UNAVAILABLE"))
      .catch(() => {});
    this.maintenanceTimer = setInterval(
      () =>
        void this.maintenance()
          .catch((e) => this.degrade(e.code || "FX_MAINTENANCE_ERROR"))
          .catch(() => {}),
      5000,
    );
    this.maintenanceTimer.unref?.();
    const incomplete = await this.incomplete();
    if (incomplete.length) {
      await this.store.patch("EngineState", this.mode, {
        state: "DEGRADED",
        reason: "FX_RESTART_RECOVERY_REQUIRED",
      });
    } else if (this.mode === "PAPER") await this.resolveSettledPaperRecovery();
  }
  async config() {
    const row = await this.store.get("Configuration", this.mode);
    return {
      mode: this.mode,
      revision: row.revision,
      configured: !!row.configured,
      policy: policy(row.policy),
      defaults: policy(),
      liveAvailable: this.liveEnabled,
    };
  }
  async incomplete(mode = this.mode) {
    return this.store.rows(
      "Cycle",
      { mode, completedAt: null },
      { limit: 1000 },
    );
  }
  async inventory(p = this.p) {
    const books = this.market.views(),
      rates = this.market.graph
        ? math.rates(this.market.graph, books, p, this.now())
        : { USDT: 1 };
    return {
      rates,
      ...Inventory.view(
        await this.store.rows("Inventory", { mode: this.mode }, { limit: 40 }),
        rates,
        p,
        this.balances
          ? Object.fromEntries(
              Object.entries(this.balances).map(([a, b]) => [a, b.total]),
            )
          : {},
      ),
    };
  }
  async save(body) {
    if (this.transition || this.busy || this.executor.busy)
      throw fault("FX_BUSY");
    this.transition = true;
    try {
      const state = await this.store.get("EngineState", this.mode);
      if (state.state !== "STOPPED" || (await this.incomplete()).length)
        throw fault(
          "FX_MUST_STOP",
          "Detenga FX y resuelva ejecuciones pendientes antes de configurar.",
        );
      const mode = body.mode || this.mode;
      if (!["PAPER", "LIVE"].includes(mode)) throw fault("FX_INVALID_MODE");
      if (mode !== this.mode && (await this.incomplete(mode)).length)
        throw fault("FX_PENDING_EXECUTION");
      const config = await this.store.get("Configuration", mode),
        raw = { ...config.policy, ...body.policy },
        target = await this.store.get("EngineState", mode);
      if (
        target.bootstrapState === "UNFUNDED" &&
        (body.policy?.fundingAsset != null ||
          body.policy?.fundingAmount != null)
      ) {
        await this.ensureCoreMarket();
        const rates = math.rates(
          this.market.graph,
          this.market.views(),
          this.p,
          this.now(),
        );
        if (!(rates[raw.fundingAsset] > 0)) throw fault("FX_FUNDING_UNVALUED");
        raw.capitalUSDT = Number(raw.fundingAmount) * rates[raw.fundingAsset];
      }
      const next = policy(raw);
      if (body.revision != null && Number(body.revision) !== config.revision)
        throw fault("FX_CONFIG_CHANGED");
      if (
        target.bootstrapState !== "UNFUNDED" &&
        (!d(next.capitalUSDT).eq(target.authorizedCapital) ||
          next.fundingAsset !== policy(config.policy).fundingAsset ||
          !d(next.fundingAmount).eq(policy(config.policy).fundingAmount))
      )
        throw fault(
          "FX_CAPITAL_ALREADY_ASSIGNED",
          "El capital ya está asignado. Puede modificar los límites; para iniciar otra simulación reinicie únicamente FX PAPER.",
        );
      if (mode === "LIVE" && mode !== this.mode && body.confirmLive !== true)
        throw fault("FX_LIVE_CONFIRMATION_REQUIRED");
      await this.store.transaction(async (t) => {
        await this.store.patch(
          "Configuration",
          mode,
          { policy: next, configured: true, revision: config.revision + 1 },
          t,
        );
        await this.store.patch(
          "EngineState",
          this.mode,
          { selected: false },
          t,
        );
        await this.store.patch("EngineState", mode, { selected: true }, t);
      });
      this.mode = mode;
      this.p = next;
      this.privateAt = 0;
      this.balances = null;
      await this.opportunities.initialize(mode);
      this.market.p = next;
      await this.market.discover();
      return this.config();
    } finally {
      this.transition = false;
    }
  }
  async refreshPrivate(p, { force = false } = {}) {
    if (!force && this.now() - this.privateAt < 30000 && this.balances) return;
    const permission = await this.adapter.apiPermissions();
    if (
      permission.enableReading !== true ||
      permission.enableSpotAndMarginTrading !== true
    )
      throw fault("FX_API_KEY_SPOT_PERMISSION");
    const account = await this.adapter.account();
    if (
      account.canTrade !== true ||
      account.accountType !== "SPOT" ||
      !Array.isArray(account.permissions)
    )
      throw fault("FX_SPOT_TRADING_PERMISSION");
    this.balances = Object.fromEntries(
      account.balances.map((b) => [
        b.asset,
        { free: b.free, locked: b.locked, total: str(d(b.free).add(b.locked)) },
      ]),
    );
    this.permissions = account.permissions;
    const fees = {};
    for (const s of this.market.graph.symbols.keys()) {
      let cached = this.commissions?.[s];
      if (!cached || this.now() - cached.at > 60000) {
        cached = { value: await this.adapter.commission(s), at: this.now() };
        this.commissions ||= {};
        this.commissions[s] = cached;
      }
      const c = cached.value;
      // Binance can debit discount BNB automatically. External BNB must never finance FX fees.
      if (
        c.discount?.enabledForAccount &&
        c.discount?.enabledForSymbol &&
        d(this.balances[c.discount.discountAsset]?.total || 0).gt(0)
      )
        throw fault(
          "FX_EXTERNAL_DISCOUNT_ASSET",
          "Binance cobraría fees en BNB ajeno a FX. Desactive el descuento BNB antes de autorizar FX LIVE.",
        );
      fees[s] = { BUY: math.feeRate(c, "BUY"), SELL: math.feeRate(c, "SELL") };
    }
    this.executor.feeCache = fees;
    this.executor.balances = this.balances;
    this.executor.permissions = this.permissions;
    this.privateAt = this.now();
  }
  async guard(
    mode,
    p,
    { cycle, kind, recovery = false, preflight = false } = {},
  ) {
    if (!this.leaseReady()) throw fault("FX_DATABASE_LEASE_LOST");
    if (!p.enabled) throw fault("FX_DISABLED");
    if (mode !== this.mode) throw fault("FX_CONTEXT_CHANGED");
    const state = await this.store.get("EngineState", mode);
    if (!cycle && !["STARTING", "RUNNING", "STOPPED"].includes(state.state))
      throw fault("FX_ENGINE_UNHEALTHY");
    if (!this.market.graph || this.now() - this.market.discoveredAt > 1800000)
      throw fault("FX_EXCHANGE_INFO_STALE");
    if (!recovery && kind === "ARBITRAGE" && this.stopRequested && !cycle)
      throw fault("FX_STOPPING");
    if (mode === "LIVE") {
      if (!this.liveEnabled) throw fault("FX_LIVE_DISABLED_BY_SERVER");
      await this.refreshPrivate(p, { force: !!cycle || preflight });
      const inventory = await this.store.rows(
          "Inventory",
          { mode },
          { limit: 40 },
        ),
        rates = math.rates(
          this.market.graph,
          this.market.views(),
          p,
          this.now(),
        ),
        mismatches = Inventory.mismatch(
          inventory,
          this.balances,
          state.accountBaseline,
          p,
          rates,
        );
      if (mismatches.length) {
        await this.store.incident(mode, "FX_LEDGER_MISMATCH", {
          items: mismatches,
        });
        throw fault("FX_LEDGER_MISMATCH");
      }
      for (const row of inventory)
        if (d(this.balances[row.asset]?.free || 0).lt(row.owned))
          throw fault("FX_OWNED_FUNDS_LOCKED");
    }
    if (!recovery) {
      const incidents = await this.store.rows(
        "Incident",
        { mode, status: "OPEN" },
        { limit: 1000 },
      );
      if (incidents.some((i) => i.severity === "CRITICAL"))
        throw fault("FX_CRITICAL_INCIDENT_OPEN");
    }
  }
  async preview({ unwind = false, starting = false } = {}) {
    if (this.marketStart) await this.marketStart;
    await this.ensureCoreMarket();
    const c = await this.config(),
      p = c.policy,
      state = await this.store.get("EngineState", this.mode);
    let inventory = await this.inventory(p);
    const checks = [];
    const check = (code, ok, message, details) =>
      checks.push({ code, ok, message, ...(details ? { details } : {}) });
    check("FX_LEASE", this.leaseReady(), "Lease MySQL");
    check("FX_ENABLED", p.enabled, "Policy FX");
    check(
      "FX_MARKETS",
      !!this.market.graph && CORE.every((a) => inventory.rates[a] > 0),
      "Mercados Spot y valores ARS/USDT/USDC",
    );
    check(
      "FX_STOPPED",
      state.state === "STOPPED" &&
        !this.busy &&
        (!this.transition || starting) &&
        !this.executor.busy,
      "FX detenido",
    );
    check(
      "FX_NO_PENDING",
      !(await this.incomplete()).length,
      "Ninguna ejecución pendiente",
    );
    check("FX_NO_RESERVATIONS", inventory.items.every(i => Number(i.reserved) === 0), "Sin reservas pendientes");
    check(
      "FX_NO_INCIDENTS",
      !(
        await this.store.rows(
          "Incident",
          { mode: this.mode, status: "OPEN", severity: "CRITICAL" },
          { limit: 1 },
        )
      ).length,
      "Ningún incidente crítico pendiente",
    );
    if (this.mode === "LIVE") {
      check("FX_LIVE_GATE", this.liveEnabled, "FX_LIVE_ENABLED");
      try {
        await this.refreshPrivate(p, { force: true });
        check("FX_PRIVATE", true, "Cuenta Spot, permisos y comisiones");
        const inventoryRows = await this.store.rows(
            "Inventory",
            { mode: this.mode },
            { limit: 40 },
          ),
          mismatch = Inventory.mismatch(
            inventoryRows,
            this.balances,
            state.accountBaseline,
            p,
            inventory.rates,
          );
        check("FX_OWNERSHIP", !mismatch.length, "Ownership conciliado");
        check(
          "FX_FUNDING_CAPITAL",
          state.bootstrapState !== "UNFUNDED" ||
            d(this.balances[p.fundingAsset]?.free || 0).gte(p.fundingAmount),
          "Saldo Spot libre suficiente",
          {
            asset: p.fundingAsset,
            required: p.fundingAmount,
            available: this.balances[p.fundingAsset]?.free || "0",
          },
        );
      } catch (e) {
        check(e.code || "FX_PRIVATE_ERROR", false, e.message);
      }
    }
    await this.ensureCoreMarket();
    inventory = await this.inventory(p);
    checks.find(c => c.code === "FX_MARKETS").ok =
      !!this.market.graph && CORE.every(a => inventory.rates[a] > 0);
    const target = CORE.map((asset) => ({
        asset,
        target: p.inventoryTargets[asset],
        valueUSDT: p.capitalUSDT * p.inventoryTargets[asset],
        estimatedAmount: inventory.rates[asset]
          ? (p.capitalUSDT * p.inventoryTargets[asset]) / inventory.rates[asset]
          : null,
      })),
      paths = [];
    if (!unwind && state.bootstrapState !== "READY") {
      const virtual = {
          rates: inventory.rates,
          ...Inventory.view(
            [{ asset: p.fundingAsset, owned: p.fundingAmount, reserved: 0 }],
            inventory.rates,
            p,
          ),
        },
        rows = virtual.items.map((i) => ({
          asset: i.asset,
          owned: i.owned,
          reserved: 0,
        }));
      let projected = state.bootstrapState === "UNFUNDED" ? virtual : inventory;
      if (state.bootstrapState !== "UNFUNDED") {
        rows.splice(0, rows.length, ...inventory.items.map(i => ({ asset: i.asset, owned: i.owned, reserved: i.reserved })));
      }
      for (let attempt = 0; attempt < 6 && !Inventory.bootstrapReady(projected, p); attempt++) {
        const plan = Inventory.rebalancePlan(projected, p, { bootstrap: true });
        if (!plan || projected.items.every((i) => Math.abs(i.deviation) < 0.02))
          break;
        try {
          const quote = this.quoteConversion(plan, projected, p, {
            bootstrap: true,
          });
          paths.push({
            asset: plan.to,
            from: plan.from,
            selected: quote.path.map((e) => e.symbol),
            estimatedCostBps: quote.costBps,
            maximumCostBps: p.maxBootstrapCostBps,
            estimatedCostUSDT: str(
              quote.spentUSDT.mul(quote.costBps).div(10000),
            ),
            alternatives: quote.alternatives,
          });
          for (const leg of quote.legs) {
            const inputRow =
                rows.find((i) => i.asset === leg.from) ||
                rows[rows.push({ asset: leg.from, owned: 0, reserved: 0 }) - 1],
              outputRow =
                rows.find((i) => i.asset === leg.to) ||
                rows[rows.push({ asset: leg.to, owned: 0, reserved: 0 }) - 1];
            inputRow.owned = str(d(inputRow.owned).sub(leg.input));
            outputRow.owned = str(d(outputRow.owned).add(leg.output));
          }
          projected = {
            rates: inventory.rates,
            ...Inventory.view(rows, inventory.rates, p),
          };
          check(
            "FX_PREPARATION_" + plan.to,
            true,
            "Preparación de " + plan.to + " disponible",
            {
              route: quote.path.map((e) => e.symbol),
              estimatedCostBps: quote.costBps,
              maximumCostBps: p.maxBootstrapCostBps,
            },
          );
        } catch (error) {
          check(
            "FX_PREPARATION_" + plan.to,
            false,
            "No se puede preparar " + plan.to,
            { reasonCode: error.code, ...error.details },
          );
          break;
        }
      }
      for (const t of target)
        t.estimatedAmount = Number(
          projected.items.find((i) => i.asset === t.asset)?.owned || 0,
        );
      check(
        "FX_BOOTSTRAP_INVENTORY",
        projected.items
          .filter((i) => CORE.includes(i.asset))
          .every(
            (i) => Number(i.owned) > 0 && Math.abs(i.deviation) <= p.softBand,
          ),
        "Inventario inicial dentro de las bandas de seguridad",
      );
    }
    if (unwind)
      for (const item of inventory.items.filter(
        (i) => i.asset !== "USDT" && Number(i.available) > 0,
      )) {
        try {
          const quote = this.quoteConversion(
            {
              from: item.asset,
              to: "USDT",
              amountUSDT: Number(item.valueUSDT),
            },
            inventory,
            p,
          );
          paths.push({
            from: item.asset,
            asset: "USDT",
            selected: quote.path.map((e) => e.symbol),
            estimatedCostBps: quote.costBps,
            maximumCostBps: p.maxRebalanceCostBps,
            estimatedCostUSDT: str(
              quote.spentUSDT.mul(quote.costBps).div(10000),
            ),
          });
          check("FX_UNWIND_" + item.asset, true, "Conversión disponible");
        } catch (error) {
          if (!this.executor.isDust(item.asset, item.available, p))
            check(
              "FX_UNWIND_" + item.asset,
              false,
              "No se puede convertir " + item.asset,
              { reasonCode: error.code, ...error.details },
            );
        }
      }
    return {
      mode: this.mode,
      capitalUSDT: p.capitalUSDT,
      funding: {
        asset: p.fundingAsset,
        amount: p.fundingAmount,
        valueUSDT: p.capitalUSDT,
        available:
          this.mode === "LIVE"
            ? (this.balances?.[p.fundingAsset]?.free ?? null)
            : null,
      },
      bootstrapState: state.bootstrapState,
      revision: c.revision,
      target,
      markets: paths,
      estimatedCostUSDT: paths.reduce(
        (s, i) => s + Number(i.estimatedCostUSDT || 0),
        0,
      ),
      checks,
      ready: checks.every((c) => c.ok),
      inventory,
      marketHealth: this.market.snapshot(p),
      expiresAt: this.now() + 30000,
      warning:
        this.mode === "LIVE"
          ? "LIVE utilizará fondos reales de Binance Spot."
          : "PAPER utiliza precios reales de Binance Spot con fondos simulados.",
      unwind,
    };
  }
  async ensureCoreMarket() {
    if (!this.market.graph || !this.market.ensureFresh) return;
    const symbols = [];
    for (const a of ["ARS", "USDC"])
      for (const [from, to] of [
        ["USDT", a],
        [a, "USDT"],
      ]) {
        const path = [...this.market.graph.paths(from, to, 2)].sort(
          (a, b) => a.length - b.length,
        )[0];
        if (path) symbols.push(...path.map((e) => e.symbol));
      }
    // Confirm dependencies together; a nearly expired book can expire while
    // another REST snapshot is in flight. No age limit is relaxed.
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.market.ensureFresh(symbols);
      const rates = math.rates(this.market.graph, this.market.views(), this.p, this.now());
      if (CORE.every(a => rates[a] > 0)) return;
    }
  }
  async start(body) {
    const config = await this.config();
    if (body.confirm !== true || (this.mode === "LIVE" && body.confirmLive !== true))
      throw fault("FX_PLAY_CONFIRMATION_REQUIRED");
    if (body.revision !== config.revision || Number(body.capitalUSDT) !== config.policy.capitalUSDT)
      throw fault("FX_PREVIEW_CHANGED");
    if (this.startPromise) return this.startPromise;
    const state = await this.store.get("EngineState", this.mode);
    if (state.state === "RUNNING") return this.snapshot();
    // Set the promise before the first awaited operation in startConfirmed.
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startConfirmed(body);
    try { return await this.startPromise; }
    finally { this.startPromise = null; }
  }
  async startConfirmed(body) {
    if (this.transition || this.busy || this.executor.busy)
      throw fault("FX_BUSY");
    this.transition = true;
    let entered = false;
    try {
      const preview = await this.preview({ starting: true });
      if (
        body.confirm !== true ||
        (this.mode === "LIVE" && body.confirmLive !== true)
      )
        throw fault("FX_PLAY_CONFIRMATION_REQUIRED");
      if (
        body.revision !== preview.revision ||
        Number(body.capitalUSDT) !== preview.capitalUSDT
      )
        throw fault("FX_PREVIEW_CHANGED");
      if (!preview.ready)
        throw Object.assign(
          fault(
            "FX_PREFLIGHT_BLOCKED",
            "La preparación todavía no cumple las condiciones de seguridad.",
          ),
          { details: { checks: preview.checks.filter((c) => !c.ok) } },
        );
      this.p = (await this.config()).policy;
      this.stopRequested = false;
      await this.store.patch("EngineState", this.mode, {
        state: "STARTING",
        reason: null,
        startedAt: new Date(),
      });
      entered = true;
      const state = await this.store.get("EngineState", this.mode);
      if (state.bootstrapState === "UNFUNDED") {
        const baseline =
          this.mode === "LIVE"
            ? Object.fromEntries(
                this.market.graph.assets.map((a) => [
                  a,
                  str(
                    d(this.balances[a]?.total || 0).sub(
                      a === this.p.fundingAsset ? this.p.fundingAmount : 0,
                    ),
                  ),
                ]),
              )
            : {};
        await this.store.fund(this.mode, this.p.capitalUSDT, baseline, {
          asset: this.p.fundingAsset,
          amount: this.p.fundingAmount,
        });
      }
      await this.bootstrap();
      if (this.stopRequested) {
        await this.store.patch("EngineState", this.mode, { state: "STOPPED" });
        return this.snapshot();
      }
      await this.store.patch("EngineState", this.mode, {
        state: "RUNNING",
        reason: null,
      });
      await this.notification("START", {
        mode: this.mode,
        capitalUSDT: this.p.capitalUSDT,
      });
      this.schedule();
      return this.snapshot();
    } catch (error) {
      // A rejected preview did not start an engine or create an incident.
      if (entered) await this.degrade(error.code || "FX_START_FAILED");
      throw error;
    } finally {
      this.transition = false;
    }
  }
  async bootstrap() {
    const state = await this.store.get("EngineState", this.mode);
    if (state.bootstrapState === "READY") return;
    await this.ensureCoreMarket();
    if (Inventory.bootstrapReady(await this.inventory(), this.p)) {
      await this.store.patch("EngineState", this.mode, { bootstrapState: "READY" });
      return;
    }
    const rebalance = await this.rebalance(true);
    await this.ensureCoreMarket();
    const inventory = await this.inventory();
    if (!inventory.valuationComplete) throw fault("FX_INVENTORY_UNVALUED");
    if (
      inventory.items
        .filter((i) => CORE.includes(i.asset))
        .some(
          (i) =>
            Number(i.owned) <= 0 || Math.abs(i.deviation) > this.p.softBand,
        )
    )
      throw fault(
        "FX_BOOTSTRAP_INCOMPLETE",
        "El inventario quedó pendiente de preparación; no se reasigna capital.",
      );
    await this.store.patch("EngineState", this.mode, {
      bootstrapState: "READY",
    });
    return rebalance;
  }
  quoteConversion(plan, inventory, p = this.p, { bootstrap = false } = {}) {
    if (
      !this.market.graph ||
      !(inventory.rates[plan.from] > 0) ||
      !(inventory.rates[plan.to] > 0)
    )
      throw fault("FX_REBALANCE_UNVALUED");
    const input = d(plan.amountUSDT).div(inventory.rates[plan.from]),
      choices = [],
      alternatives = [];
    for (const path of this.market.graph.paths(plan.from, plan.to, 2)) {
      try {
        let amount = input,
          residualValue = d(0),
          spentUSDT = null;
        const legs = [];
        for (const edge of path) {
          const symbol = this.market.graph.symbols.get(edge.symbol);
          if (
            this.mode === "LIVE" &&
            (symbol.permissionSets?.some(
              (set) =>
                !set.some((permission) =>
                  this.permissions?.includes(permission),
                ),
            ) ||
              (symbol.allowedSelfTradePreventionModes &&
                !symbol.allowedSelfTradePreventionModes.includes(
                  "EXPIRE_TAKER",
                )))
          )
            throw fault("FX_SYMBOL_PERMISSION");
          const rate = this.executor.fees(this.mode, p)[edge.symbol]?.[
            edge.side
          ];
          if (rate == null) throw fault("FX_FEES_UNAVAILABLE");
          const leg = math.planLeg(
            edge,
            amount,
            symbol,
            this.market.views().get(edge.symbol),
            p,
            rate,
            {
              now: this.now(),
              adverseBps: this.mode === "PAPER" ? p.paperAdverseSlippageBps : 0,
            },
          );
          if (!leg.full || d(leg.input).div(amount).lt(0.5))
            throw fault("FX_DEPTH_INSUFFICIENT");
          legs.push(leg);
          spentUSDT ??= d(leg.input).mul(inventory.rates[plan.from]);
          if (CORE.includes(edge.from))
            residualValue = residualValue.add(
              d(leg.inputResidual).mul(inventory.rates[edge.from]),
            );
          amount = d(leg.output);
        }
        const outputValue = amount.mul(inventory.rates[plan.to]),
          value = outputValue.add(residualValue),
          cost = d(plan.amountUSDT).sub(value).div(spentUSDT).mul(10000);
        choices.push({
          path,
          input,
          output: amount,
          value,
          outputValue,
          spentUSDT,
          legs,
          costBps: cost.toNumber(),
        });
        alternatives.push({
          route: path.map((e) => e.symbol),
          costBps: cost.toNumber(),
          output: str(amount),
        });
      } catch (error) {
        alternatives.push({
          route: path.map((e) => e.symbol),
          reasonCode: error.code || "FX_CONVERSION_UNAVAILABLE",
        });
      }
    }
    const maximumCostBps = bootstrap
      ? p.maxBootstrapCostBps
      : p.maxRebalanceCostBps;
    if (!choices.length)
      throw Object.assign(fault("FX_REBALANCE_ROUTE_UNAVAILABLE"), {
        details: { alternatives, maximumCostBps },
      });
    const allowed = choices.filter((c) => c.costBps <= maximumCostBps);
    if (!allowed.length)
      throw Object.assign(
        fault(
          bootstrap ? "FX_BOOTSTRAP_COST_GUARD" : "FX_REBALANCE_COST_GUARD",
        ),
        {
          details: {
            estimatedCostBps: Math.min(...choices.map((c) => c.costBps)),
            maximumCostBps,
            alternatives,
          },
        },
      );
    allowed.sort(
      (a, b) => b.outputValue.cmp(a.outputValue) || a.costBps - b.costBps,
    );
    return { ...allowed[0], alternatives };
  }
  async conversion(plan, { kind = "REBALANCE", requestKey } = {}) {
    const pathSymbols =
      this.market.graph
        ?.paths(plan.from, plan.to, 2)
        .sort((a, b) => a.length - b.length)[0]
        ?.map((e) => e.symbol) || [];
    await this.market.ensureFresh?.(pathSymbols);
    await this.ensureCoreMarket();
    const inventory = await this.inventory(),
      best = this.quoteConversion(plan, inventory, this.p, {
        bootstrap: kind === "BOOTSTRAP",
      });
    return this.executor.execute({
      mode: this.mode,
      route: {
        assets: [plan.from, ...best.path.map((e) => e.to)],
        legs: best.path,
      },
      input: best.input,
      kind,
      expected: { costBps: best.costBps, output: str(best.output) },
      policy: this.p,
      valuation: inventory.rates,
      requestKey,
    });
  }
  async rebalance(bootstrap = false) {
    if (
      !bootstrap &&
      this.now() - this.lastRebalance < this.p.rebalanceCooldownMs
    )
      return null;
    this.lastRebalance = this.now();
    await this.ensureCoreMarket();
    let inventory = await this.inventory(),
      plan = Inventory.rebalancePlan(inventory, this.p, { bootstrap });
    if (!inventory.valuationComplete) {
      if (bootstrap) throw fault("FX_INVENTORY_UNVALUED");
      return null;
    }
    if (!plan) return null;
    const rebalance = await this.store.create("Rebalance", {
      id: randomUUID(),
      mode: this.mode,
      kind: bootstrap ? "BOOTSTRAP" : "AUTOMATIC",
      status: "RUNNING",
      reason: plan.reason,
      before: inventory,
      target: this.p.inventoryTargets,
      cycles: { ids: [] },
    });
    let cost = d(0);
    const ids = [];
    try {
      for (let count = 0; count < 6 && plan && !this.stopRequested; count++) {
        const cycle = await this.conversion(plan, {
          kind: bootstrap ? "BOOTSTRAP" : "REBALANCE",
          requestKey: `rebalance:${rebalance.id}:${count}`,
        });
        ids.push(cycle.id);
        cost = cost.sub(cycle.actual?.netPnlUSDT || 0);
        if (!CLOSED.has(cycle.status))
          throw fault("FX_REBALANCE_RECOVERY_REQUIRED");
        if (cycle.status !== "COMPLETED")
          throw fault(cycle.actual?.reason || "FX_BOOTSTRAP_INCOMPLETE");
        await this.ensureCoreMarket();
        inventory = await this.inventory();
        if (!inventory.valuationComplete) throw fault("FX_INVENTORY_UNVALUED");
        plan = Inventory.rebalancePlan(inventory, this.p, { bootstrap });
        if (
          bootstrap &&
          inventory.items
            .filter((i) => CORE.includes(i.asset))
            .every((i) => Math.abs(i.deviation) < 0.02)
        )
          break;
      }
      if (bootstrap && inventory.items.filter(i => CORE.includes(i.asset))
        .some(i => Number(i.owned) <= 0 || Math.abs(i.deviation) > this.p.softBand))
        throw fault("FX_BOOTSTRAP_INCOMPLETE");
      await rebalance.update({
        status: "COMPLETED",
        after: inventory,
        cycles: { ids },
        costUSDT: str(cost),
        costBps:
          Number(rebalance.before.equityUSDT) > 0
            ? cost.div(rebalance.before.equityUSDT).mul(10000).toNumber()
            : 0,
      });
      if (!bootstrap) await this.notification("REBALANCE", plain(rebalance));
      return rebalance;
    } catch (error) {
      await rebalance.update({
        status: "BLOCKED",
        after: await this.inventory(),
        cycles: { ids },
        costUSDT: str(cost),
      });
      if (error.code === "FX_REBALANCE_RECOVERY_REQUIRED") throw error;
      await this.store.incident(
        this.mode,
        error.code || "FX_REBALANCE_ERROR",
        { reason: plan?.reason },
        null,
        "WARNING",
      );
      if (bootstrap) throw error;
      return rebalance;
    }
  }
  schedule() {
    if (this.closed || this.tickTimer || this.now() - this.lastEvaluation < 250)
      return;
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      void this.tick()
        .catch((e) => this.degrade(e.code || "FX_TICK_ERROR"))
        .catch(() => {});
    }, 100);
    this.tickTimer.unref?.();
  }
  async tick() {
    if (
      this.closed ||
      this.busy ||
      this.transition ||
      this.executor.busy ||
      this.stopRequested ||
      !this.leaseReady()
    )
      return;
    const state = await this.store.get("EngineState", this.mode);
    if (state.state !== "RUNNING" || this.closed || this.busy || this.transition ||
      this.executor.busy || this.stopRequested || !this.leaseReady()) return;
    this.busy = true;
    try {
      this.lastEvaluation = this.now();
      await this.guard(this.mode, this.p, { kind: "ARBITRAGE" });
      const stats = await this.store.statistics(this.mode, this.now());
      if (Number(stats.dailyCapitalResultUSDT) <= -this.p.maxDailyLossUSDT)
        throw fault("FX_DAILY_LOSS_GUARD");
      const inventory = await this.inventory();
      // Temporary missing valuation waits for fresh books without a permanent incident.
      if (!inventory.valuationComplete) return;
      const fees = this.executor.fees(this.mode, this.p),
        candidates = [],
        books = this.market.views();
      for (const route of this.market.graph.routes) {
        const asset = route.assets[0],
          available =
            inventory.items.find((i) => i.asset === asset)?.available || 0,
          rate = inventory.rates[asset];
        if (!(rate > 0)) continue;
        const usd = Math.min(
          Number(available) * rate,
          this.p.maxCycleNotional,
          (this.p.capitalUSDT * this.p.maxCapitalPctPerCycle) / 100,
        );
        if (usd <= 0) continue;
        const op = math.executableOpportunity(
          route,
          d(usd).div(rate),
          this.market.graph,
          books,
          this.p,
          fees,
          this.now(),
          this.mode,
        );
        op.expectedNetPnlUSDT = op.expectedNetPnl
          ? str(d(op.expectedNetPnl).mul(rate))
          : null;
        if (
          op.eligible &&
          Number(op.expectedNetPnlUSDT) < this.p.minimumExpectedProfit
        ) {
          op.eligible = false;
          op.reason = "FX_MINIMUM_PROFIT";
        }
        if (op.eligible && !Inventory.allowsCycle(inventory, op, this.p)) {
          op.eligible = false;
          op.reason = "FX_INVENTORY_HARD_GUARD";
        }
        const row = await this.opportunities.observe(
          this.mode,
          op,
          this.p,
          inventory,
          books,
          this.now(),
        );
        if (op.eligible && row && row.status === "ELIGIBLE")
          candidates.push({
            op,
            row,
            preference: Inventory.preference(inventory, op),
          });
      }
      candidates.sort((a, b) =>
        Math.abs(b.op.netEdgeBps - a.op.netEdgeBps) <= 5
          ? b.preference - a.preference
          : b.op.netEdgeBps - a.op.netEdgeBps,
      );
      await this.opportunities.expire(this.now());
      const chosen = candidates.find((c) => c.row.status === "ELIGIBLE");
      if (chosen && !this.stopRequested) {
        const { op, row } = chosen;
        await row.update({
          status: "EXECUTION_STARTED",
          size: op.executableSize,
          grossEdgeBps: op.grossEdgeBps,
          netEdgeBps: op.netEdgeBps,
          expectedNetPnl: op.expectedNetPnl,
          evidence: {
            ...evidence(op, this.p, inventory, books),
            materialHistory: row.evidence.materialHistory,
          },
        });
        let cycle;
        try {
          cycle = await this.executor.execute({
            mode: this.mode,
            route: op.route,
            input: op.startAmount,
            expected: { ...row.evidence, netPnlUSDT: op.expectedNetPnlUSDT },
            policy: this.p,
            valuation: inventory.rates,
            opportunityId: row.id,
            requestKey: "opportunity:" + row.id,
          });
        } catch (error) {
          await this.opportunities.terminal(
            row,
            "INVALIDATED",
            error.code || "FX_EXECUTION_ERROR",
            this.now(),
          );
          throw error;
        }
        await this.opportunities.terminal(
          row,
          cycle.status === "COMPLETED" ? "EXECUTED" : "INVALIDATED",
          cycle.status,
          this.now(),
        );
        if (!CLOSED.has(cycle.status)) throw fault("FX_RECOVERY_REQUIRED");
        if (this.mode === "LIVE" && cycle.status === "COMPLETED")
          await this.notification("CYCLE", plain(cycle));
      } else if (!this.stopRequested) await this.rebalance();
    } finally {
      this.busy = false;
    }
  }
  async stop() {
    this.stopRequested = true;
    await this.store.patch("EngineState", this.mode, {
      state: "STOPPING",
      reason: "USER_STOP",
    });
    while (this.busy || this.transition || this.executor.busy)
      await new Promise((r) => setTimeout(r, 50));
    const pending = await this.incomplete();
    await this.store.patch("EngineState", this.mode, {
      state: pending.length ? "DEGRADED" : "STOPPED",
      reason: pending.length ? "FX_RECOVERY_REQUIRED" : null,
    });
    await this.notification("STOP", {
      mode: this.mode,
      pending: pending.length,
    });
    return this.snapshot();
  }
  async degrade(code) {
    if (this.closed) return;
    const state = await this.store
      .get("EngineState", this.mode)
      .catch(() => null);
    if (!state) return;
    if (state.state === "DEGRADED" && state.reason === code) return;
    await state.update({
      state: state.state === "STOPPED" ? "STOPPED" : "DEGRADED",
      reason: code,
    });
    if (state.state === "DEGRADED") {
      await this.store.incident(
        this.mode,
        code,
        { component: "FX" },
        null,
        ["FX_BOOK_STALE", "FX_MARKET_UNAVAILABLE", "FX_INVENTORY_UNVALUED"].includes(code)
          ? "WARNING"
          : "CRITICAL",
      );
      await this.notification("DEGRADED", { mode: this.mode, reason: code });
    }
  }
  async maintenance() {
    if (this.closed) return;
    await this.opportunities.expire();
    if (!this.leaseReady()) return;
    if (!this.busy && !this.transition && !this.executor.busy) {
      const pending = await this.incomplete();
      if (
        pending.length &&
        !this.busy &&
        !this.transition &&
        !this.executor.busy &&
        (this.mode === "PAPER" || this.market.snapshot(this.p).healthy)
      ) {
        this.busy = true;
        try {
          if (this.mode === "LIVE")
            await this.refreshPrivate(this.p, { force: true });
          await this.executor.restart(this.mode);
          if (this.mode === "PAPER") await this.resolveSettledPaperRecovery();
        } catch (e) {
          await this.degrade(e.code || "FX_RECONCILIATION_FAILED");
        } finally {
          this.busy = false;
        }
      }
    }
    this.schedule();
  }
  async resolveSettledPaperRecovery() {
    if ((await this.incomplete()).length) return;
    const inventory = await this.store.rows("Inventory", { mode: "PAPER" }, { limit: 40 });
    if (inventory.some(i => d(i.reserved).gt(0))) return;
    const orders = await this.store.rows("Order", { mode: "PAPER", accounted: false }, { limit: 1000 });
    if (orders.some(o => o.status !== "REJECTED")) return;
    const resolvable = ["FX_ORDER_UNCERTAIN", "FX_FEE_VALUATION_PENDING", "FX_REBALANCE_RECOVERY_REQUIRED", "FX_RESTART_RECOVERY_REQUIRED"];
    for (const incident of await this.store.rows("Incident", { mode: "PAPER", status: "OPEN" }, { limit: 1000 }))
      if (resolvable.includes(incident.code)) await incident.update({ status: "RESOLVED", resolvedAt: new Date() });
    const state = await this.store.get("EngineState", "PAPER");
    if (state.state === "DEGRADED" && resolvable.includes(state.reason))
      await state.update({ state: "STOPPED", reason: null });
  }
  async reconcile(body) {
    if (this.busy || this.transition || this.executor.busy)
      throw fault("FX_BUSY");
    this.transition = true;
    try {
      const state = await this.store.get("EngineState", this.mode);
      if (!["DEGRADED", "STOPPED"].includes(state.state))
        throw fault("FX_MUST_STOP");
      if (this.mode === "LIVE")
        await this.refreshPrivate(this.p, { force: true });
      await this.executor.restart(this.mode, { recover: false });
      for (const cycle of await this.incomplete())
        if (
          (
            await this.store.rows("Order", { cycleId: cycle.id }, { limit: 30 })
          ).some((o) => !o.accounted && o.status !== "REJECTED")
        )
          throw fault("FX_PENDING_EXECUTION");
      const inventory = await this.inventory();
      if (this.mode === "LIVE") {
        const rows = await this.store.rows(
          "Inventory",
          { mode: this.mode },
          { limit: 40 },
        );
        if (rows.some((r) => d(this.balances[r.asset]?.total || 0).lt(r.owned)))
          throw fault("FX_OWNED_BALANCE_MISSING");
        const mismatches = Inventory.mismatch(
          rows,
          this.balances,
          state.accountBaseline,
          this.p,
          inventory.rates,
        );
        if (mismatches.length) {
          if (body.confirmation !== "RECONCILE FX")
            throw fault(
              "FX_MISMATCH_ACK_REQUIRED",
              "Confirme RECONCILE FX para registrar los movimientos externos.",
            );
          await state.update({
            accountBaseline: Object.fromEntries(
              this.market.graph.assets.map((a) => [
                a,
                str(
                  d(this.balances[a]?.total || 0).sub(
                    rows.find((r) => r.asset === a)?.owned || 0,
                  ),
                ),
              ]),
            ),
          });
          await this.store.create("LedgerEvent", {
            id: randomUUID(),
            mode: this.mode,
            type: "EXTERNAL_BASELINE_ACKNOWLEDGED",
            evidence: { items: mismatches },
          });
        }
      }
      await this.executor.restart(this.mode);
      if ((await this.incomplete()).length) throw fault("FX_PENDING_EXECUTION");
      for (const incident of await this.store.rows(
        "Incident",
        { mode: this.mode, status: "OPEN" },
        { limit: 1000 },
      ))
        await incident.update({ status: "RESOLVED", resolvedAt: new Date() });
      await state.update({ state: "STOPPED", reason: null });
      await this.notification("RECOVERED", { mode: this.mode });
      return this.snapshot();
    } finally {
      this.transition = false;
    }
  }
  async unwind(body) {
    if (this.busy || this.transition || this.executor.busy)
      throw fault("FX_BUSY");
    this.transition = true;
    try {
      const state = await this.store.get("EngineState", this.mode);
      if (state.state !== "STOPPED" || (await this.incomplete()).length)
        throw fault("FX_MUST_STOP");
      const config = await this.config();
      if (
        body.confirmation !== "UNWIND FX" ||
        body.revision !== config.revision ||
        (this.mode === "LIVE" && body.confirmLive !== true)
      )
        throw fault("FX_UNWIND_CONFIRMATION_REQUIRED");
      this.stopRequested = false;
      let inventory = await this.inventory();
      const before = inventory,
        operations = [];
      for (const item of inventory.items.filter(
        (i) => i.asset !== "USDT" && Number(i.available) > 0,
      ))
        try {
          const cycle = await this.conversion(
            {
              from: item.asset,
              to: "USDT",
              amountUSDT: Number(item.valueUSDT),
            },
            {
              kind: "UNWIND",
              requestKey: "unwind:" + body.requestId + ":" + item.asset,
            },
          );
          operations.push(cycle.id);
          if (!CLOSED.has(cycle.status)) throw fault("FX_RECOVERY_REQUIRED");
        } catch (error) {
          if (this.executor.isDust(item.asset, item.available, this.p))
            continue;
          throw error;
        }
      inventory = await this.inventory();
      const costs = (
        await this.store.rows("Cycle", { id: operations }, { limit: 30 })
      ).reduce((s, c) => s - Number(c.actual?.netPnlUSDT || 0), 0);
      await this.store.create("Rebalance", {
        id: randomUUID(),
        mode: this.mode,
        kind: "UNWIND",
        reason: "USER_CONFIRMED",
        status: "COMPLETED",
        before,
        after: inventory,
        cycles: { ids: operations },
        costUSDT: costs,
        costBps:
          Number(before.equityUSDT) > 0
            ? (costs / Number(before.equityUSDT)) * 10000
            : 0,
      });
      // Ownership remains allocated after conversion. This action does not silently release capital or erase its ledger.
      await state.update({ bootstrapState: "PREPARING" });
      return this.snapshot();
    } catch (e) {
      await this.degrade(e.code || "FX_UNWIND_FAILED");
      throw e;
    } finally {
      this.transition = false;
    }
  }
  async snapshot() {
    const config = await this.config(),
      state = await this.store.get("EngineState", this.mode),
      inventory = await this.inventory(config.policy),
      statistics = await this.store.statistics(this.mode, this.now());
    const [opportunities, cycles, rebalances, incidents] = await Promise.all(
      ["Opportunity", "Cycle", "Rebalance", "Incident"].map((name) =>
        this.store.rows(name, { mode: this.mode }, { limit: 30 }),
      ),
    );
    const movementCycles = await this.store.rows("Cycle", {
      mode: this.mode, id: rebalances.flatMap(r => r.cycles?.ids || []),
    }, { limit: 1000 });
    const pendingCount = (await this.incomplete()).length;
    return {
      ...config,
      state: state.state,
      control: operationalState(state, {
        pending: pendingCount, orphanReserve: !pendingCount && inventory.items.some(i => Number(i.reserved) > 0), incidents,
        transition: this.transition || this.executor.busy,
        market: this.market.snapshot(config.policy),
      }),
      reason: state.reason,
      bootstrapState: state.bootstrapState,
      authorizedCapital: state.authorizedCapital,
      marketHealth: this.market.snapshot(config.policy),
      privateHealth:
        this.mode === "LIVE" ? this.adapter.health.private : "NOT_REQUIRED",
      inventory,
      fairValue: this.market.graph
        ? math.fairValue(
            this.market.graph,
            this.market.views(),
            config.policy,
            this.now(),
          )
        : [],
      opportunities: opportunities.map(plain),
      cycles: (await this.store.rows("Cycle", { mode: this.mode, kind: "ARBITRAGE" }, { limit: 30 })).map(plain),
      inventoryMovements: rebalances.map(r => ({ ...plain(r), operations: movementCycles.filter(c => r.cycles?.ids?.includes(c.id)).map(plain) })),
      lastRebalance: plain(rebalances[0]) || null,
      incidents: incidents.map(plain),
      pendingCycles: pendingCount,
      graph: this.market.graph?.view() || null,
      transition: this.transition || this.executor.busy || this.busy,
      statistics,
      accounting: {
        netPnlUSDT: statistics.netPnlUSDT,
        scope: "ALL_CLOSED_ARBITRAGE_CYCLES",
        totalCapitalResultUSDT: inventory.valuationComplete
          ? Number(inventory.equityUSDT) - Number(state.authorizedCapital)
          : null,
      },
    };
  }
  async notification(type, data) {
    try {
      const inventoryState =
        type === "CYCLE"
          ? (await this.inventory()).items
              .filter((i) => CORE.includes(i.asset))
              .map((i) => ({ asset: i.asset, pct: i.pct, band: i.band }))
          : undefined;
      await this.notify(type, {
        ...plain(data),
        mode: this.mode,
        inventoryState,
      });
    } catch {}
  }
  async shutdown() {
    this.closed = true;
    this.stopRequested = true;
    clearInterval(this.maintenanceTimer);
    clearTimeout(this.tickTimer);
    while (this.busy || this.transition || this.executor.busy)
      await new Promise((r) => setTimeout(r, 50));
    this.market.stop();
  }
  async resetPaper(body) {
    if (this.mode !== "PAPER" || body.confirmation !== "RESET FX PAPER")
      throw fault("FX_PAPER_RESET_CONFIRMATION");
    const state = await this.store.get("EngineState", "PAPER");
    if (
      state.state !== "STOPPED" ||
      this.busy ||
      this.transition ||
      this.executor.busy ||
      (await this.incomplete()).length
    )
      throw fault("FX_MUST_STOP");
    this.transition = true;
    try {
      await this.store.transaction(async (transaction) => {
        for (const name of [
          "Fill",
          "LedgerEvent",
          "Order",
          "Leg",
          "Rebalance",
          "Incident",
          "Cycle",
          "Opportunity",
          "Inventory",
        ])
          await this.db["Fx" + name].destroy({
            where: { mode: "PAPER" },
            transaction,
          });
        await state.update(
          {
            authorizedCapital: 0,
            bootstrapState: "UNFUNDED",
            accountBaseline: {},
            reason: null,
          },
          { transaction },
        );
      });
      await this.opportunities.initialize("PAPER");
      return this.snapshot();
    } finally {
      this.transition = false;
    }
  }
}
module.exports = FxEngine;
