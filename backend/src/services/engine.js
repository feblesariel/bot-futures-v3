const { randomUUID } = require("node:crypto");
const { Op } = require("sequelize");
const db = require("../models");
const cfg = require("../config");
const UniverseService = require("./universe");
const MarketService = require("./market");
const MarketScanner = require("./scanner");
const { classify } = require("./regime");
const { StrategyEngine } = require("./strategies");
const scoring = require("./scoring");
const { mergePolicy } = require("./policy");
const {
  PortfolioRiskEngine,
  correlation,
  positionRisk,
} = require("./portfolio");
const ExecutionService = require("./execution");
const ExitManager = require("./exit");
const LearningEngine = require("./learning");
const ShadowService = require("./shadow");
const { protectiveOrders } = require("./live-orders");
const activeStatuses = [
  "PENDING_ENTRY",
  "OPEN_UNPROTECTED",
  "OPEN_PROTECTED",
  "CLOSING",
  "RECONCILING",
];
const n = (value) => Number(value || 0),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class AutonomousEngine {
  constructor(binance, events, telegram) {
    Object.assign(this, { binance, events, telegram });
    this.universe = new UniverseService(binance);
    this.scanner = new MarketScanner();
    this.strategies = new StrategyEngine();
    this.portfolio = new PortfolioRiskEngine();
    this.execution = new ExecutionService(
      binance,
      events,
      telegram,
      this.portfolio,
    );
    this.exits = new ExitManager(this.execution, events, (position, closedAt) =>
      this.positionClosed(position, closedAt),
    );
    this.learning = new LearningEngine();
    this.shadow = new ShadowService(this.portfolio);
    this.market = new MarketService(
      binance,
      (symbol, candle) => this.onTick(symbol, candle),
      (state, reason) => this.onMarketStatus(state, reason),
    );
    this.features = new Map();
    this.regimes = new Map();
    this.watchRows = [];
    this.watchResidence = new Map();
    this.opportunities = new Map();
    this.pendingTicks = new Map();
    this.tickBusy = new Set();
    this.scanPromise = null;
    this.decidePromise = null;
    this.decisionBusy = false;
    this.scanTimer = null;
    this.reconcileTimer = null;
    this.lastScan = null;
    this.lastReconciliation = null;
    this.liveAccount = null;
    this.marketState = "DISCONNECTED";
    this.lastError = null;
    this.marketRecoveryPending = false;
    this.marketRecoveryBusy = false;
    this.marketDegradePromise = Promise.resolve();
    this.stopping = false;
    this.starting = false;
    this.cycleId = null;
    this.cachedLearning = null;
  }
  async config() {
    const [bot] = await db.Configuration.findOrCreate({
      where: { singletonKey: 1 },
      defaults: {
        mode: "PAPER",
        state: "STOPPED",
        settlementAsset: "USDT",
        onboardingCompleted: false,
        paperBalance: 5000,
        policy: mergePolicy({}),
      },
    });
    return bot;
  }
  policy(bot) {
    return {
      ...mergePolicy(bot.policy || {}),
      settlementAsset: bot.settlementAsset || "USDT",
    };
  }
  async changeSettlement(asset) {
    this.market.stop();
    this.universe.clear();
    this.watchRows = [];
    this.watchResidence.clear();
    this.features.clear();
    this.regimes.clear();
    this.opportunities.clear();
    this.strategies.invalidate();
    await db.Opportunity.update(
      { status: "INVALIDATED", finalizedAt: new Date() },
      { where: { status: ["DETECTED", "WATCHING", "READY"] } },
    );
    await this.scan();
    await this.events.add(
      "SETTLEMENT_CHANGED",
      `Universo reconstruido para contratos ${asset}.`,
      "INFO",
    );
  }
  async initialize() {
    const bot = await this.config();
    if (bot.state !== "STOPPED") await bot.update({ state: "STOPPED" });
    await this.shadow.load();
    const paper = await db.Position.findAll({
      where: { mode: "PAPER", status: "OPEN_PROTECTED" },
    });
    await this.restoreCooldowns();
    const watched = [
      ...new Set([...paper.map((x) => x.symbol), ...this.shadow.open.keys()]),
    ];
    if (watched.length) {
      try {
        await this.market.watch(watched);
        await this.events.add(
          "PAPER_RECOVERED",
          `${paper.length} posiciones PAPER recuperadas.`,
        );
      } catch (error) {
        this.lastError = error.message;
        await this.events.add("PAPER_RECOVERY_ERROR", error.message, "ERROR");
      }
    }
    this.reconcileTimer = setInterval(
      () => void this.maintenance().catch((error) => this.fail(error)),
      cfg.reconcileMs,
    );
  }
  async restoreCooldowns() {
    const rows = await db.Position.findAll({
      where: { status: "CLOSED" },
      order: [["closedAt", "DESC"]],
      limit: 500,
    });
    const seen = new Set();
    for (const row of rows) {
      if (seen.has(row.symbol)) continue;
      seen.add(row.symbol);
      const minutes = n(
        row.policySnapshot?.strategyPolicies?.MEAN_REVERSION?.cooldownMinutes ||
          row.policySnapshot?.symbolCooldownMinutes,
      );
      this.strategies.setCooldown(row.symbol, row.closedAt, minutes);
    }
  }
  async positionClosed(position, closedAt) {
    const minutes = n(
      position.policySnapshot?.strategyPolicies?.MEAN_REVERSION
        ?.cooldownMinutes || position.policySnapshot?.symbolCooldownMinutes,
    );
    this.strategies.setCooldown(position.symbol, closedAt, minutes);
    await this.events.add(
      "STRATEGY_COOLDOWN",
      `${position.symbol}: espera ${minutes} min y exige una nueva salida/entrada de zona RSI.`,
      "INFO",
      { positionId: position.id },
    );
  }
  async strategyTransitions(symbol, outcomes, policy) {
    for (const outcome of outcomes) {
      const transition = outcome.transition;
      if (!transition || outcome.strategy !== "MEAN_REVERSION") continue;
      if (transition.reason === "ZONE_ENTRY" && outcome.armed) {
        const side = outcome.armed.direction,
          text = `RSI en ${side === "SHORT" ? "sobrecompra" : "sobreventa"}\n${symbol}\nCandidato: ${side}\nRSI actual: ${n(outcome.armed.extremeValue).toFixed(1)}\nRetroceso requerido: ${n(outcome.armed.currentRequiredTrail)}\nValidez: ${n(policy.strategyPolicies.MEAN_REVERSION.extremeValidityMinutes)} min`;
        await this.events.add(
          "RSI_EXTREME_ARMED",
          `${symbol}: candidato ${side} por entrada a zona RSI.`,
          "WARN",
          { candidateId: outcome.armed.candidateId },
        );
        void this.telegram.send(text).catch(() => {});
      }
      if (transition.reason === "EXTREME_EXPIRED" && outcome.expired) {
        const text = `Candidato RSI vencido\n${symbol}\nNo se abrió posición. El RSI permaneció en zona extrema durante ${n(policy.strategyPolicies.MEAN_REVERSION.extremeValidityMinutes)} min.\nEsperando salida de zona antes de habilitar otra señal.`;
        await this.events.add(
          "RSI_EXTREME_EXPIRED",
          `${symbol}: candidato RSI vencido; esperando reset de zona.`,
          "INFO",
          { candidateId: outcome.expired.candidateId },
        );
        void this.telegram.send(text).catch(() => {});
      }
    }
  }
  async setState(value, message) {
    const bot = await this.config();
    await bot.update({ state: value });
    await this.events.add(`ENGINE_${value}`, message);
  }
  onMarketStatus(state, reason) {
    this.marketState = state;
    if (["STALE", "ERROR", "RECONNECTING"].includes(state)) {
      this.strategies.invalidate();
      this.marketRecoveryPending = true;
      void this.events
        .add(
          "MARKET_DEGRADED",
          `Datos de mercado ${state}: ${reason || ""}`,
          "WARN",
        )
        .catch(() => {});
      this.marketDegradePromise = this.config()
        .then((bot) =>
          bot.state === "RUNNING" ? bot.update({ state: "DEGRADED" }) : null,
        )
        .catch((error) => {
          this.lastError = error.message;
        });
    }
    if (state === "CONNECTED" && this.marketRecoveryPending)
      setTimeout(
        () =>
          void this.recoverMarket().catch((error) => {
            this.lastError = error.message;
          }),
        100,
      );
  }
  async recoverMarket() {
    if (
      this.marketRecoveryBusy ||
      this.starting ||
      this.stopping ||
      !this.marketRecoveryPending
    )
      return;
    this.marketRecoveryBusy = true;
    try {
      await this.marketDegradePromise;
      const bot = await this.config(),
        snapshot = this.market.snapshot();
      if (bot.state !== "DEGRADED") {
        this.marketRecoveryPending = false;
        return;
      }
      if (
        snapshot.state !== "CONNECTED" ||
        !snapshot.watched.every(
          (symbol) => this.market.fresh(symbol) && this.market.features(symbol),
        )
      )
        return;
      await db.sequelize.authenticate();
      if (bot.mode === "LIVE") {
        await this.reconcileLive();
        if (
          await db.Position.count({
            where: {
              mode: "LIVE",
              status: ["RECONCILING", "OPEN_UNPROTECTED"],
            },
          })
        )
          return;
      }
      await this.setState(
        "RUNNING",
        "Market WebSocket recuperado; contextos RSI reiniciados.",
      );
      this.marketRecoveryPending = false;
    } finally {
      this.marketRecoveryBusy = false;
    }
  }
  validatePolicy(policy) {
    for (const key of [
      "allocatedCapital",
      "maxRiskPerTradePct",
      "maxTotalOpenRiskPct",
      "maxDailyLossPct",
      "maxWeeklyLossPct",
      "maxDrawdownPct",
      "maxLeverage",
      "maxOpenPositions",
      "topN",
      "watchN",
      "minQuoteVolume",
      "maxSpreadPct",
      "minScore",
    ]) {
      if (!(n(policy[key]) > 0))
        throw Object.assign(Error(`${key} debe ser mayor que cero.`), {
          status: 400,
          code: "INVALID_POLICY",
        });
    }
    if (
      policy.maxRiskPerTradePct > policy.maxTotalOpenRiskPct ||
      policy.maxLeverage > 20 ||
      policy.maxOpenPositions > 10 ||
      policy.topN > 50 ||
      policy.watchN > 10 ||
      policy.watchN > policy.topN ||
      policy.minScore > 100
    )
      throw Object.assign(
        Error("Límites de riesgo o scanner fuera de rango."),
        { status: 400, code: "INVALID_POLICY" },
      );
    for (const key of [
      "maxDirectionalRiskPct",
      "maxStrategyRiskPct",
      "maxCorrelatedRiskPct",
    ]) {
      if (
        !(n(policy[key]) > 0) ||
        n(policy[key]) > n(policy.maxTotalOpenRiskPct)
      )
        throw Object.assign(
          Error(
            `${key} debe ser positivo y no superar el riesgo abierto total.`,
          ),
          { status: 400, code: "INVALID_POLICY" },
        );
    }
    if (
      !(n(policy.maxSymbolRiskPct) > 0) ||
      n(policy.maxSymbolRiskPct) > n(policy.maxRiskPerTradePct)
    )
      throw Object.assign(
        Error(
          "El riesgo por símbolo no puede superar el riesgo por operación.",
        ),
        { status: 400, code: "INVALID_POLICY" },
      );
    if (
      n(policy.paperFeePct) < 0 ||
      n(policy.paperSlippagePct) < 0 ||
      n(policy.paperAdaptiveSlippageMaxPct) < 0
    )
      throw Object.assign(
        Error("Fees y slippage PAPER no pueden ser negativos."),
        { status: 400, code: "INVALID_POLICY" },
      );
    const mean = policy.strategyPolicies?.MEAN_REVERSION || {};
    if (
      !(
        n(mean.oversold) > n(mean.longMediumThreshold) &&
        n(mean.longMediumThreshold) > n(mean.longExtremeThreshold) &&
        n(mean.longExtremeThreshold) >= 0
      )
    )
      throw Object.assign(
        Error("RSI LONG debe cumplir: 0 ≤ extremo < medio < sobreventa."),
        { status: 400, code: "INVALID_STRATEGY_POLICY" },
      );
    if (
      !(
        n(mean.overbought) < n(mean.shortMediumThreshold) &&
        n(mean.shortMediumThreshold) < n(mean.shortExtremeThreshold) &&
        n(mean.shortExtremeThreshold) <= 100
      )
    )
      throw Object.assign(
        Error("RSI SHORT debe cumplir: sobrecompra < medio < extremo ≤ 100."),
        { status: 400, code: "INVALID_STRATEGY_POLICY" },
      );
    for (const [name, rules] of Object.entries(policy.strategyPolicies || {})) {
      if (
        !(n(rules.targetR) > 1) ||
        !(n(rules.stopAtrBuffer) > 0) ||
        n(rules.partialFraction) <= 0 ||
        n(rules.partialFraction) >= 1 ||
        !(n(rules.timeStopHours) > 0)
      )
        throw Object.assign(
          Error(`Política de salida inválida para ${name}.`),
          { status: 400, code: "INVALID_STRATEGY_POLICY" },
        );
    }
  }
  async start(confirmLive = false) {
    if (this.starting || this.stopping)
      throw Object.assign(Error("El motor ya está iniciando o deteniéndose."), {
        status: 409,
        code: "ENGINE_BUSY",
      });
    const bot = await this.config();
    if (bot.state === "RUNNING") return this.snapshot();
    this.starting = true;
    try {
      const policy = this.policy(bot);
      this.validatePolicy(policy);
      if (bot.mode === "LIVE") await this.livePreflight(confirmLive, policy);
      await db.sequelize.authenticate();
      await this.setState("STARTING", "Cargando mercado y cartera.");
      await this.scan();
      const open = await db.Position.findAll({
          where: { mode: bot.mode, status: activeStatuses },
        }),
        watch = [
          ...new Set([
            ...this.watchRows.map((x) => x.symbol),
            ...open.map((x) => x.symbol),
          ]),
        ];
      if (!watch.length)
        throw Object.assign(
          Error(`No se encontraron contratos ${policy.settlementAsset} elegibles con los filtros actuales.`),
          { code: "NO_ELIGIBLE_SETTLEMENT_CONTRACTS", status: 409 },
        );
      await this.market.watch(watch);
      for (let i = 0; i < 120 && !this.market.connected; i++) await wait(250);
      if (
        !this.market.connected ||
        !watch.every(
          (symbol) => this.market.fresh(symbol) && this.market.features(symbol),
        )
      )
        throw Object.assign(
          Error("Market WS no entregó datos multi-timeframe recientes."),
          { status: 503, code: "MARKET_NOT_READY" },
        );
      clearInterval(this.scanTimer);
      this.scanTimer = setInterval(
        () => void this.scan().catch((error) => this.fail(error)),
        Math.max(60000, cfg.scanMs),
      );
      await this.setState("RUNNING", "Autonomous Engine iniciado.");
      this.marketRecoveryPending = false;
      void this.telegram
        .send(
          `V3 Autonomous ${bot.mode} iniciado. ${this.universe.rows.filter((x) => x.eligible).length} contratos elegibles.`,
        )
        .catch(() => {});
      return this.snapshot();
    } catch (error) {
      await this.setState("DEGRADED", error.message).catch(() => {});
      this.lastError = error.message;
      const paper = await db.Position.count({
        where: { mode: "PAPER", status: "OPEN_PROTECTED" },
      }).catch(() => 1);
      if (!paper && !this.shadow.open.size) this.market.stop();
      throw error;
    } finally {
      this.starting = false;
    }
  }
  async livePreflight(confirmLive, policy) {
    if (!confirmLive)
      throw Object.assign(Error("Confirme que LIVE usa dinero real."), {
        status: 400,
        code: "LIVE_CONFIRMATION_REQUIRED",
      });
    if (!cfg.liveEnabled)
      throw Object.assign(
        Error(
          "LIVE_AUTONOMOUS_ENABLED está desactivado. Validación privada requerida.",
        ),
        { status: 409, code: "PRIVATE_VALIDATION_REQUIRED" },
      );
    await this.binance.test();
    await this.reconcileLive();
    if (
      await db.Position.count({
        where: { mode: "LIVE", managedByBot: false, status: activeStatuses },
      })
    )
      throw Object.assign(
        Error(
          "Hay posiciones LIVE externas; quedan sólo lectura y bloquean nuevas entradas.",
        ),
        { status: 409, code: "IMPORTED_POSITIONS" },
      );
    if (
      await db.Position.count({
        where: { mode: "LIVE", status: ["RECONCILING", "OPEN_UNPROTECTED"] },
      })
    )
      throw Object.assign(
        Error("Existe estado LIVE sin reconciliar o protección incompleta."),
        { status: 409, code: "LIVE_RECONCILIATION_REQUIRED" },
      );
    if (policy.marginMode !== "ISOLATED")
      throw Object.assign(
        Error("LIVE autónomo requiere ISOLATED en esta versión."),
        { code: "MARGIN_POLICY_INVALID", status: 409 },
      );
    const sample = this.watchRows
      .slice(0, Math.max(1, policy.watchN))
      .map((x) => x.symbol);
    for (const symbol of sample)
      await this.binance.exchangeWithBrackets(symbol);
  }
  async pause() {
    const bot = await this.config();
    if (bot.state !== "RUNNING") throw Error("El motor no está en marcha.");
    await this.setState(
      "PAUSED",
      "Entradas pausadas; posiciones siguen gestionadas.",
    );
    return this.snapshot();
  }
  async stop() {
    this.stopping = true;
    this.marketRecoveryPending = false;
    clearInterval(this.scanTimer);
    this.scanTimer = null;
    this.opportunities.clear();
    await this.setState(
      "STOPPED",
      "Entradas detenidas; posiciones siguen gestionadas.",
    );
    const paper = await db.Position.findAll({
        where: { mode: "PAPER", status: "OPEN_PROTECTED" },
      }),
      watched = [
        ...new Set([...paper.map((x) => x.symbol), ...this.shadow.open.keys()]),
      ];
    if (watched.length) await this.market.watch(watched);
    else this.market.stop();
    this.stopping = false;
    return this.snapshot();
  }
  async scan() {
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this.performScan().finally(() => {
      this.scanPromise = null;
    });
    return this.scanPromise;
  }
  async performScan() {
    const bot = await this.config(),
      policy = this.policy(bot);
    this.cycleId = randomUUID();
    const top = await this.universe.refresh(policy),
      ranked = [];
    let index = 0;
    const workers = Array.from(
      { length: Math.min(4, top.length) },
      async () => {
        while (index < top.length) {
          const item = top[index++];
          try {
            await this.market.hydrate(item.symbol);
            const features = this.market.features(item.symbol);
            if (!features) throw Error("Timeframes incompletos o stale.");
            const regime = classify(features),
              preview = this.strategies.preview(
                item.symbol,
                regime,
                features,
                item,
                policy,
              ),
              priority = this.scanner.priority(item, features, regime, preview),
              row = {
                ...item,
                ...priority,
                regime,
                features,
                selector: preview.selections,
                setupProximity: preview.proximity,
              };
            ranked.push(row);
            this.features.set(item.symbol, features);
            this.regimes.set(item.symbol, regime);
            await db.MarketSnapshot.create({
              cycleId: this.cycleId,
              symbol: item.symbol,
              settlementAsset: policy.settlementAsset,
              quoteVolume: item.quoteVolume,
              spreadPct: item.spreadPct,
              funding: item.funding,
              regime: regime.name,
              confidence: regime.confidence,
              watchPriorityScore: priority.watchPriorityScore,
              watchPriorityBreakdown: priority.watchPriorityBreakdown,
              selector: { items: preview.selections },
              outcome: {
                status: "BROAD_SCAN",
                setupProximity: preview.proximity,
              },
              features,
            });
            await this.journal(
              item.symbol,
              null,
              "NO_SETUP",
              [
                ...preview.selections
                  .filter((x) => !x.eligible)
                  .map((x) => `${x.strategy}: ${x.reason}`),
                `Broad scan: proximidad ${preview.proximity.toFixed(1)}/100; esperando confirmación intravela.`,
              ],
              features,
              regime,
            );
          } catch (error) {
            await this.journal(item.symbol, null, "NO_SETUP", [
              `Datos insuficientes: ${error.message}`,
            ]);
          }
        }
      },
    );
    await Promise.all(workers);
    const residence = n(policy.watchMinResidenceMinutes) * 60000,
      chosen = this.scanner.choose(
        ranked,
        this.watchResidence,
        n(policy.watchN),
        residence,
      ),
      now = Date.now(),
      old = new Set(this.watchRows.map((x) => x.symbol));
    for (const row of chosen)
      if (!this.watchResidence.has(row.symbol))
        this.watchResidence.set(row.symbol, now);
    for (const symbol of [...this.watchResidence.keys()])
      if (!chosen.some((x) => x.symbol === symbol))
        this.watchResidence.delete(symbol);
    this.watchRows = chosen;
    if (
      chosen.some((x) => !old.has(x.symbol)) ||
      [...old].some((x) => !chosen.some((y) => y.symbol === x))
    )
      await this.events.add(
        "WATCHLIST_CHANGED",
        `Active Watch: ${chosen.map((x) => `${x.symbol} ${x.watchPriorityScore}`).join(", ")}.`,
        "INFO",
      );
    const open = await db.Position.findAll({
      where: { mode: bot.mode, status: "OPEN_PROTECTED" },
    });
    if (["RUNNING", "PAUSED"].includes(bot.state) && this.market.active)
      await this.market.watch([
        ...new Set([
          ...chosen.map((x) => x.symbol),
          ...open.map((x) => x.symbol),
        ]),
      ]);
    this.lastScan = new Date();
    await this.events.add(
      "SCAN_COMPLETED",
      `${top.length} analizados; Active Watch ${chosen.length}.`,
    );
    return {
      total: this.universe.total,
      eligible: this.universe.rows.filter((x) => x.eligible).length,
      analyzed: top.length,
      watchlist: chosen.map((x) => ({
        symbol: x.symbol,
        score: x.watchPriorityScore,
      })),
    };
  }
  async onTick(symbol, candle) {
    this.pendingTicks.set(symbol, candle);
    if (this.tickBusy.has(symbol)) return;
    this.tickBusy.add(symbol);
    try {
      while (this.pendingTicks.has(symbol)) {
        const current = this.pendingTicks.get(symbol);
        this.pendingTicks.delete(symbol);
        await this.exits.onPrice(symbol, current.close);
        await this.shadow.onPrice(symbol, current.close);
        const bot = await this.config();
        if (
          bot.state !== "RUNNING" ||
          !this.market.fresh(symbol) ||
          !this.market.timeframeFresh(symbol) ||
          this.market.lock
        )
          continue;
        const policy = this.policy(bot),
          features = this.market.features(symbol),
          market = this.universe.get(symbol);
        if (!features || !market?.eligible) continue;
        const regime = classify(features),
          result = this.strategies.detectDetailed(
            symbol,
            regime,
            features,
            market,
            policy,
          );
        this.features.set(symbol, features);
        this.regimes.set(symbol, regime);
        await this.strategyTransitions(symbol, result.outcomes, policy);
        if (bot.policy.shadowEnabled && bot.challenger?.version) {
          const positions = await db.Position.findAll({
              where: { mode: bot.mode, status: activeStatuses },
            }),
            equity = await this.equity(bot, positions),
            portfolio = await this.portfolio.state(
              bot.mode,
              policy,
              equity,
              positions,
            );
          await this.shadow.considerMarket({
            symbol,
            regime,
            features,
            market,
            bot,
            portfolio,
            positions,
            featureMap: this.features,
          });
        }
        if (
          !this.cachedLearning ||
          Date.now() - this.cachedLearning.at > 300000
        )
          this.cachedLearning = {
            at: Date.now(),
            stats: await this.learning.stats(policy.minimumSampleSize, policy),
          };
        for (const raw of result.opportunities) {
          const historical = this.learning.adjustment(
              this.cachedLearning.stats,
              raw,
            ),
            op = scoring.score(
              { ...raw, historicalMultiplier: historical.multiplier },
              {
                historicalAdjustment: historical.points,
                weights: bot.champion?.scoringWeights || {},
              },
            );
          this.opportunities.set(op.id, op);
          await this.persistOpportunity(op, "WATCHING");
          await this.journal(
            symbol,
            op,
            "WATCHING",
            op.reasons,
            features,
            regime,
          );
        }
        if (result.opportunities.length && !this.decidePromise)
          this.decidePromise = wait(3000)
            .then(() => this.decide())
            .catch((error) => this.fail(error))
            .finally(() => {
              this.decidePromise = null;
            });
      }
    } finally {
      this.tickBusy.delete(symbol);
    }
  }
  validateOpportunity(op, policy) {
    if (op.validUntil <= Date.now())
      return {
        valid: false,
        status: "EXPIRED",
        reason: "La oportunidad venció.",
      };
    if (!this.market.fresh(op.symbol) || !this.market.timeframeFresh(op.symbol))
      return {
        valid: false,
        status: "REJECTED_STALE",
        reason: "Los datos de mercado o algún timeframe están desactualizados.",
      };
    const market = this.universe.get(op.symbol),
      regime = this.regimes.get(op.symbol),
      features = this.market.features(op.symbol) || this.features.get(op.symbol),
      price = n(
        features?.["5m"]?.close ||
          this.market.books.get(op.symbol)?.["5m"]?.at(-1)?.close,
      );
    if (!market?.eligible)
      return {
        valid: false,
        status: "INVALIDATED",
        reason: "El contrato dejó de ser elegible.",
      };
    if (regime?.name !== op.regime)
      return {
        valid: false,
        status: "INVALIDATED",
        reason: `El régimen cambió de ${op.regime} a ${regime?.name || "desconocido"}.`,
      };
    if (n(market.spreadPct) > n(policy.maxSpreadPct))
      return {
        valid: false,
        status: "REJECTED_SPREAD",
        reason: "El spread se degradó por encima del límite configurado.",
      };
    if (Math.abs(n(market.funding)) > n(policy.maxFundingAbs))
      return {
        valid: false,
        status: "REJECTED_FUNDING",
        reason: "El funding actual supera el límite configurado.",
      };
    if (
      price &&
      ((op.direction === "LONG" && price <= n(op.invalidationPrice)) ||
        (op.direction === "SHORT" && price >= n(op.invalidationPrice)))
    )
      return {
        valid: false,
        status: "INVALIDATED",
        reason:
          "El precio atravesó la invalidación estructural antes de ejecutar.",
      };
    op.spreadPct = n(market.spreadPct);
    op.funding = n(market.funding);
    op.nextFundingTime = market.nextFundingTime;
    op.liquidity = n(market.liquidityProxy);
    return { valid: true };
  }
  async equity(bot, positions) {
    if (bot.mode === "PAPER") {
      const unrealized = positions
        .filter((p) => p.mode === "PAPER")
        .reduce((sum, p) => {
          const price =
            this.market.books.get(p.symbol)?.["5m"]?.at(-1)?.close ||
            n(p.entryPrice);
          return (
            sum +
            (price - n(p.entryPrice)) *
              n(p.remainingQuantity) *
              (p.side === "LONG" ? 1 : -1)
          );
        }, 0);
      return n(bot.paperBalance) + unrealized;
    }
    const account = await this.binance.account(),
      settlementAsset = bot.settlementAsset || "USDT",
      asset = (account.assets || []).find(
        (x) => String(x.asset).toUpperCase() === settlementAsset,
      );
    return n(asset?.marginBalance || asset?.walletBalance);
  }
  async decide(explicit = null) {
    if (this.decisionBusy) {
      if (explicit)
        throw Object.assign(Error("Ya se está evaluando otra decisión."), {
          status: 409,
          code: "DECISION_BUSY",
        });
      return;
    }
    const bot = await this.config();
    if (
      bot.state !== "RUNNING" ||
      this.market.lock ||
      (!explicit && !this.opportunities.size)
    )
      return;
    this.decisionBusy = true;
    try {
      const policy = this.policy(bot);
      const candidates = explicit
        ? [explicit]
        : [...this.opportunities.values()];
      if (!explicit) this.opportunities.clear();
      let positions = await db.Position.findAll({
        where: { mode: bot.mode, status: activeStatuses },
      });
      let equity = await this.equity(bot, positions);
      let portfolio = await this.portfolio.state(
        bot.mode,
        policy,
        equity,
        positions,
      );
      const prepared = [];

      for (const candidate of candidates) {
        const raw = {
          id: candidate.id || randomUUID(),
          timestamp: candidate.timestamp || Date.now(),
          createdAt: candidate.createdAt || new Date().toISOString(),
          risks: candidate.risks?.length
            ? candidate.risks
            : ["Toda operación puede alcanzar su Stop Loss."],
          warnings: candidate.warnings || [],
          reasons: candidate.reasons || [],
          stopPrice: candidate.stopPrice || candidate.invalidationPrice,
          ...candidate,
        };
        const valid = this.validateOpportunity(raw, policy);
        if (!valid.valid) {
          await this.rejectOpportunity(raw, valid.status, valid.reason);
          continue;
        }
        const exposure = this.portfolio.exposure(
          raw,
          policy,
          portfolio,
          positions,
          this.features,
        );
        const historical = this.learning.adjustment(
          this.cachedLearning?.stats || [],
          raw,
        );
        const op = scoring.score(
          { ...raw, historicalMultiplier: historical.multiplier },
          {
            historicalAdjustment: historical.points,
            correlation: exposure.maxCorrelation,
            weights: bot.champion?.scoringWeights || {},
          },
        );
        prepared.push({ op, exposure });
      }

      prepared.sort(
        (a, b) =>
          b.op.score - a.op.score ||
          b.op.expectedRR - a.op.expectedRR ||
          b.op.liquidity - a.op.liquidity ||
          a.op.spreadPct - b.op.spreadPct ||
          Math.abs(a.op.funding) - Math.abs(b.op.funding),
      );

      for (const { op } of prepared) {
        if ((await this.config()).state !== "RUNNING") break;
        if (op.score < n(policy.minScore)) {
          await this.rejectOpportunity(
            op,
            "REJECTED_LOW_SCORE",
            `Score ${op.score} < ${policy.minScore}.`,
          );
          continue;
        }
        if (
          n(policy.symbolCooldownMinutes) > 0 &&
          (await db.Position.findOne({
            where: {
              mode: bot.mode,
              symbol: op.symbol,
              status: "CLOSED",
              closedAt: {
                [Op.gte]: new Date(
                  Date.now() - n(policy.symbolCooldownMinutes) * 60000,
                ),
              },
            },
          }))
        ) {
          await this.rejectOpportunity(
            op,
            "COOLDOWN",
            `Contrato en espera ${policy.symbolCooldownMinutes} min tras el cierre.`,
          );
          continue;
        }

        let exchange = this.universe.get(op.symbol);
        if (bot.mode === "LIVE") {
          const liveExchange = await this.binance.exchangeWithBrackets(
            op.symbol,
          );
          exchange = { ...exchange, ...liveExchange };
        }
        const plan = this.portfolio.plan(
          op,
          policy,
          portfolio,
          positions,
          this.features,
          exchange,
        );
        if (!plan.accepted) {
          await this.rejectOpportunity(op, plan.reason, plan.detail, {
            portfolio,
            plan,
          });
          continue;
        }
        if (op.dbId) {
          const record = await db.Opportunity.findByPk(op.dbId);
          const history = [
            ...(record?.decisionHistory?.items || []),
            { status: "READY", at: new Date().toISOString() },
          ];
          await record?.update({
            status: "READY",
            riskUsd: plan.riskUsd,
            portfolio: { state: portfolio, plan },
            decisionHistory: { items: history },
          });
        }

        try {
          if (bot.mode === "LIVE") {
            await this.reconcileLive();
            const unsafeImported = await db.Position.count({
              where: {
                mode: "LIVE",
                managedByBot: false,
                status: activeStatuses,
              },
            });
            if ((await this.config()).state !== "RUNNING" || unsafeImported) {
              throw Error(
                "El estado LIVE cambió durante la decisión o existe una posición externa no adoptada.",
              );
            }
          }
          const position = await this.execution.open(
            op,
            plan,
            policy,
            bot.mode,
            exchange,
            {
              portfolio,
              positions,
              featureMap: this.features,
            },
          );
          await this.finalizeOpportunity(
            op,
            "EXECUTED",
            { portfolio, plan },
            position.id,
          );
          await this.journal(
            op.symbol,
            op,
            "EXECUTED",
            [`Mejor oportunidad elegible: ${op.score}/100.`, plan.reason],
            null,
            null,
            { portfolio, plan },
            position.id,
          );
          this.strategies.context(op.symbol).holdPosition();
          positions.push(position);
          equity = await this.equity(bot, positions);
          portfolio = await this.portfolio.state(
            bot.mode,
            policy,
            equity,
            positions,
          );
        } catch (error) {
          const status =
            error.code === "REJECTED_POST_FILL_RISK"
              ? "REJECTED_POST_FILL_RISK"
              : "REJECTED_EXECUTION";
          await this.rejectOpportunity(op, status, error.message, {
            risk: error.risk,
          });
          await this.fail(error);
          if (status !== "REJECTED_POST_FILL_RISK") break;
        }
      }
    } finally {
      this.decisionBusy = false;
    }
  }
  async persistOpportunity(op, status) {
    const thesisKey = `${op.settlementAsset || "USDT"}:${op.symbol}:${op.strategy}:${op.direction}:${this.cycleId || "runtime"}`;
    const values = {
      opportunityKey: thesisKey,
      cycleId: this.cycleId,
      symbol: op.symbol,
      settlementAsset: op.settlementAsset || "USDT",
      strategy: op.strategy,
      direction: op.direction,
      regime: op.regime,
      regimeConfidence: op.regimeConfidence,
      status,
      score: op.score,
      entryReference: op.entryReference,
      invalidationPrice: op.invalidationPrice,
      stopPrice: op.stopPrice,
      targetPrice: op.targetCandidates?.[0],
      expectedRR: op.expectedRR,
      volatility: op.volatility,
      liquidity: op.liquidity,
      spreadPct: op.spreadPct,
      funding: op.funding,
      nextFundingTime: op.nextFundingTime ? new Date(op.nextFundingTime) : null,
      validUntil: new Date(op.validUntil),
      detectedAt: new Date(op.timestamp),
      reasons: { items: op.reasons },
      risks: { items: op.risks },
      warnings: { items: op.warnings },
      features: op.featuresSnapshot,
      scoreBreakdown: op.scoreBreakdown,
      decisionHistory: { items: [{ status, at: new Date().toISOString() }] },
    };
    const [record, created] = await db.Opportunity.findOrCreate({
      where: { opportunityKey: thesisKey },
      defaults: values,
    });
    if (!created) {
      const history = [
        ...(record.decisionHistory?.items || []),
        { status, at: new Date().toISOString() },
      ];
      await record.update({ ...values, decisionHistory: { items: history } });
    }
    op.dbId = record.id;
    return record;
  }
  async finalizeOpportunity(op, status, portfolio = {}, positionId = null) {
    const record = op.dbId
        ? await db.Opportunity.findByPk(op.dbId)
        : await this.persistOpportunity(op, status),
      history = [
        ...(record.decisionHistory?.items || []),
        { status, at: new Date().toISOString() },
      ];
    await record.update({
      status,
      portfolio,
      positionId,
      finalizedAt: new Date(),
      decisionHistory: { items: history },
    });
  }
  async rejectOpportunity(op, status, reason, portfolio = {}) {
    await this.finalizeOpportunity(op, status, portfolio);
    await this.journal(op.symbol, op, status, [reason], null, null, portfolio);
  }
  async journal(
    symbol,
    op,
    status,
    reasons = [],
    features = null,
    regime = null,
    portfolio = null,
    positionId = null,
  ) {
    return db.Decision.create({
      cycleId: this.cycleId,
      opportunityId: op?.dbId || null,
      symbol,
      settlementAsset:
        op?.settlementAsset || this.universe.get(symbol)?.settlementAsset || "USDT",
      strategy: op?.strategy,
      direction: op?.direction,
      regime: op?.regime || regime?.name,
      status,
      score: op?.score,
      reasons: { items: reasons },
      features: features || op?.featuresSnapshot || {},
      scoreBreakdown: op?.scoreBreakdown || {},
      proposal: op || {},
      portfolio: portfolio || {},
      positionId,
      validUntil: op?.validUntil ? new Date(op.validUntil) : null,
    });
  }
  async syncLiveAccounting(position) {
    const startTime = Math.max(
      0,
      new Date(position.openedAt || position.createdAt).getTime() - 60000,
    );
    const [trades, income] = await Promise.all([
      this.binance.trades(position.symbol, { startTime, limit: 1000 }),
      this.binance
        .income({ symbol: position.symbol, startTime })
        .catch(() => []),
    ]);
    for (const trade of trades) {
      await db.Fill.findOrCreate({
        where: {
          mode: "LIVE",
          symbol: position.symbol,
          exchangeTradeId: String(trade.id),
          positionId: position.id,
        },
        defaults: {
          positionId: position.id,
          mode: "LIVE",
          symbol: position.symbol,
          exchangeTradeId: String(trade.id),
          side: trade.side,
          quantity: trade.qty,
          price: trade.price,
          commission: trade.commission,
          commissionAsset: trade.commissionAsset,
          realizedPnl: trade.realizedPnl,
          expectedPrice: position.expectedEntryPrice,
          slippagePct: position.expectedEntryPrice
            ? (n(trade.price) / n(position.expectedEntryPrice) - 1) *
              (position.side === "LONG" ? 100 : -100)
            : null,
          executedAt: new Date(n(trade.time)),
        },
      });
    }
    const commissions = trades.reduce(
      (sum, trade) => sum + n(trade.commission),
      0,
    );
    const gross = trades.reduce((sum, trade) => sum + n(trade.realizedPnl), 0);
    const funding = income
      .filter((item) => item.incomeType === "FUNDING_FEE")
      .reduce((sum, item) => sum + n(item.income), 0);
    const closingSide = position.side === "LONG" ? "SELL" : "BUY";
    const exits = trades.filter(
      (trade) => trade.side === closingSide && n(trade.realizedPnl) !== 0,
    );
    const exitQty = exits.reduce((sum, trade) => sum + n(trade.qty), 0);
    const exitPrice = exitQty
      ? exits.reduce((sum, trade) => sum + n(trade.price) * n(trade.qty), 0) /
        exitQty
      : null;
    await position.update({
      fees: commissions,
      funding,
      grossPnl: gross,
      netPnl: gross - commissions + funding,
      realizedR: n(position.initialRiskUsd)
        ? (gross - commissions + funding) / n(position.initialRiskUsd)
        : null,
      exitPrice: exitPrice || position.exitPrice,
    });
    return {
      trades,
      income,
      exitPrice,
      lastTradeAt: trades.length
        ? new Date(Math.max(...trades.map((trade) => n(trade.time))))
        : null,
    };
  }

  async reconcileLive() {
    const [account, remote, local] = await Promise.all([
      this.binance.account(),
      this.binance.positions(),
      db.Position.findAll({ where: { mode: "LIVE", status: activeStatuses } }),
    ]);
    const active = remote.filter((row) => Math.abs(n(row.positionAmt)) > 0);
    const symbols = [
      ...new Set([
        ...active.map((row) => row.symbol),
        ...local.map((position) => position.symbol),
      ]),
    ];
    const orders = (
      await Promise.all(
        symbols.map((symbol) => this.binance.openOrders(symbol)),
      )
    ).flat();
    let mismatch = false;
    for (const row of active) {
      const side = n(row.positionAmt) > 0 ? "LONG" : "SHORT";
      const quantity = Math.abs(n(row.positionAmt));
      const entry = n(row.entryPrice);
      let position = local.find(
        (item) =>
          item.symbol === row.symbol &&
          item.side === side &&
          String(item.exchangeSnapshot?.positionSide || "BOTH") ===
            String(row.positionSide || "BOTH"),
      );
      if (!position)
        position = await db.Position.create({
          mode: "LIVE",
          symbol: row.symbol,
          settlementAsset: this.universe.get(row.symbol)?.settlementAsset || "USDT",
          side,
          managedByBot: false,
          status: "OPEN_UNPROTECTED",
          strategy: "IMPORTED",
          openedAt: new Date(),
        });
      const { stop: sl, target: tp } = protectiveOrders(row, orders, position);
      const notional = Math.abs(n(row.notional)) || quantity * n(row.markPrice);
      const status = sl && tp ? "OPEN_PROTECTED" : "OPEN_UNPROTECTED";
      const risk = sl
        ? Math.abs(entry - n(sl.stopPrice)) * quantity
        : notional * 0.05;
      if (position.managedByBot && status !== "OPEN_PROTECTED") mismatch = true;
      await position.update({
        entryPrice: entry,
        quantity,
        remainingQuantity: quantity,
        notional,
        margin: notional / Math.max(1, n(row.leverage)),
        leverage: n(row.leverage),
        plannedRiskUsd: risk,
        initialRiskUsd: n(position.initialRiskUsd) || risk,
        stopPrice: sl?.stopPrice || null,
        currentStop: sl?.stopPrice || null,
        targetPrice: tp?.stopPrice || null,
        status,
        exchangeSnapshot: {
          markPrice: row.markPrice,
          unrealizedPnl: row.unRealizedProfit,
          liquidationPrice: row.liquidationPrice,
          positionSide: row.positionSide,
          marginType: row.marginType,
          isolatedMargin: row.isolatedMargin,
          breakEvenPrice: row.breakEvenPrice,
          lastSync: Date.now(),
          slOrderId: sl?.orderId || null,
          tpOrderId: tp?.orderId || null,
        },
      });
      if (position.managedByBot) await this.syncLiveAccounting(position);
    }
    for (const position of local) {
      const stillOpen = active.some(
        (row) =>
          row.symbol === position.symbol &&
          Math.abs(n(row.positionAmt)) > 0 &&
          String(row.positionSide || "BOTH") ===
            String(position.exchangeSnapshot?.positionSide || "BOTH"),
      );
      if (stillOpen) continue;
      if (!position.managedByBot) {
        await position.update({
          status: "CLOSED",
          closedAt: new Date(),
          closeReason: "BINANCE_FLAT",
        });
        continue;
      }
      const accounting = await this.syncLiveAccounting(position);
      const signedQuantity = accounting.trades.reduce(
        (sum, trade) => sum + n(trade.qty) * (trade.side === "BUY" ? 1 : -1),
        0,
      );
      if (
        accounting.trades.length &&
        Math.abs(signedQuantity) <= Math.max(1e-8, n(position.quantity) * 1e-6)
      ) {
        await position.update({
          status: "CLOSED",
          remainingQuantity: 0,
          closedAt: accounting.lastTradeAt || new Date(),
          closeReason: position.closeReason || "BINANCE_CONFIRMED_CLOSE",
        });
      } else {
        await position.update({ status: "RECONCILING" });
        mismatch = true;
      }
    }
    if (mismatch) {
      const bot = await this.config();
      if (bot.mode === "LIVE" && bot.state === "RUNNING")
        await bot.update({ state: "RECONCILING" });
      await this.events.add(
        "LIVE_RECONCILIATION_MISMATCH",
        "La cuenta LIVE requiere revisión.",
        "ERROR",
      );
    }
    this.lastReconciliation = new Date();
    this.liveAccount = {
      positions: active.length,
      orders: orders.length,
      openOrders: orders.map((order) => ({
        symbol: order.symbol,
        type: order.type,
        side: order.side,
        stopPrice: order.stopPrice,
        workingType: order.workingType,
        positionSide: order.positionSide,
        closePosition: order.closePosition,
        reduceOnly: order.reduceOnly,
      })),
      assets: (account.assets || [])
        .filter((item) => n(item.walletBalance) > 0)
        .map((item) => ({
          asset: item.asset,
          walletBalance: item.walletBalance,
          availableBalance: item.availableBalance,
        })),
      updatedAt: this.lastReconciliation,
    };
    return this.liveAccount;
  }
  async maintenance() {
    if (
      this.marketRecoveryPending &&
      this.market.snapshot().state === "CONNECTED"
    )
      await this.recoverMarket();
    const bot = await this.config();
    if (await db.ExchangeCredential.count())
      try {
        await this.reconcileLive();
      } catch (error) {
        this.lastError = error.message;
        if (bot.mode === "LIVE" && bot.state === "RUNNING")
          await bot.update({ state: "RECONCILING" });
      }
    const open = await db.Position.findAll({
        where: { mode: "PAPER", status: "OPEN_PROTECTED" },
      }),
      watched = [
        ...new Set([...open.map((x) => x.symbol), ...this.shadow.open.keys()]),
      ];
    if (watched.length && !this.market.active) await this.market.watch(watched);
    const now = Date.now();
    await db.Opportunity.update(
      { status: "EXPIRED", finalizedAt: new Date() },
      {
        where: {
          status: ["DETECTED", "WATCHING", "READY"],
          validUntil: { [Op.lt]: new Date() },
        },
      },
    );
    await db.Decision.destroy({
      where: {
        status: ["NO_SETUP", "WATCHING"],
        createdAt: { [Op.lt]: new Date(now - 90 * 86400000) },
      },
    });
    await db.MarketSnapshot.destroy({
      where: { createdAt: { [Op.lt]: new Date(now - 14 * 86400000) } },
    });
    // Los eventos son diagnósticos operativos, no el journal financiero. Se
    // conservan seis meses para evitar que una instalación 24/7 crezca sin
    // límite; posiciones, fills y decisiones ejecutadas no se eliminan aquí.
    await db.Event.destroy({
      where: { createdAt: { [Op.lt]: new Date(now - 180 * 86400000) } },
    });
    await db.Opportunity.destroy({
      where: {
        status: ["EXPIRED", "INVALIDATED", "REJECTED_LOW_SCORE"],
        createdAt: { [Op.lt]: new Date(now - 180 * 86400000) },
      },
    });
  }
  portfolioDetails(positions, risk) {
    const pairs = [];
    for (let i = 0; i < positions.length; i++)
      for (let j = i + 1; j < positions.length; j++) {
        const left = positions[i],
          right = positions[j],
          value = correlation(
            this.features.get(left.symbol)?.["1h"]?.returns,
            this.features.get(right.symbol)?.["1h"]?.returns,
          );
        pairs.push({
          left: left.symbol,
          right: right.symbol,
          correlation: Number(value.toFixed(4)),
          sameDirection: left.side === right.side,
        });
      }
    const byStrategy = {},
      bySymbol = {};
    for (const position of positions) {
      const value = positionRisk(position);
      byStrategy[position.strategy || "IMPORTED"] =
        (byStrategy[position.strategy || "IMPORTED"] || 0) + value;
      bySymbol[position.symbol] = (bySymbol[position.symbol] || 0) + value;
    }
    return {
      longRisk: n(risk?.longRisk),
      shortRisk: n(risk?.shortRisk),
      netDirectionalRisk: n(risk?.netDirectionalRisk),
      totalNotional: n(risk?.totalNotional),
      byStrategy,
      bySymbol,
      correlations: pairs,
    };
  }
  async fail(error) {
    this.lastError = error.message;
    await this.events.add("ENGINE_ERROR", error.message, "ERROR");
  }
  async snapshot() {
    const bot = await this.config();
    const policy = this.policy(bot);
    const open = await db.Position.findAll({
      where: { mode: bot.mode, status: activeStatuses },
      order: [["id", "DESC"]],
    });
    const equity = await this.equity(bot, open).catch(() => null);
    const risk =
      equity === null
        ? null
        : await this.portfolio
            .state(bot.mode, policy, equity, open)
            .catch(() => null);
    const performance = await this.learning.report(bot.mode, equity);
    const market = this.market.snapshot();
    const requiresMarket =
      bot.state === "RUNNING" ||
      open.some((position) => position.mode === "PAPER") ||
      this.shadow.open.size > 0;
    const health =
      risk?.state === "RISK_LOCKED"
        ? "UNSAFE"
        : ["DEGRADED", "RECONCILING", "ERROR"].includes(bot.state) ||
            (requiresMarket && market.state !== "CONNECTED")
          ? "DEGRADED"
          : "HEALTHY";
    const [events, privateCredentials] = await Promise.all([
      db.Event.findAll({
      order: [["id", "DESC"]],
      limit: 8,
      }),
      db.ExchangeCredential.count(),
    ]);
    return {
      mode: bot.mode,
      settlementAsset: bot.settlementAsset || "USDT",
      onboardingCompleted: Boolean(bot.onboardingCompleted),
      state:
        bot.state === "RUNNING" && market.state !== "CONNECTED"
          ? "DEGRADED"
          : bot.state,
      systemHealth: health,
      policy,
      capital: risk,
      portfolio: this.portfolioDetails(open, risk),
      market,
      connections: {
        backend: "CONNECTED",
        database: "CONNECTED",
        binanceRest: privateCredentials ? "CONFIGURED" : "PUBLIC_ONLY",
        marketWs: market.state,
        engine: bot.state,
      },
      scan: {
        last: this.lastScan,
        total: this.universe.total,
        eligible: this.universe.rows.filter((item) => item.eligible).length,
        top: this.universe.rows.slice(0, policy.topN),
        watchlist: this.watchRows.map((item) => ({
          symbol: item.symbol,
          settlementAsset: item.settlementAsset,
          watchPriorityScore: item.watchPriorityScore,
          breakdown: item.watchPriorityBreakdown,
        })),
      },
      opportunities: [...this.opportunities.values()].sort(
        (left, right) => right.score - left.score,
      ),
      positions: open,
      performance,
      lastReconciliation: this.lastReconciliation,
      lastError: this.lastError,
      liveAvailable: cfg.liveEnabled,
      privateValidationRequired: !cfg.liveEnabled,
      recentEvents: events,
    };
  }
  async shutdown() {
    clearInterval(this.scanTimer);
    clearInterval(this.reconcileTimer);
    this.scanTimer = null;
    this.reconcileTimer = null;
    this.market.stop();
    await Promise.allSettled([this.scanPromise, this.decidePromise]);
  }
}
module.exports = AutonomousEngine;
