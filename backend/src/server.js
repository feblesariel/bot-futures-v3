const path = require("node:path"),
  fs = require("node:fs"),
  express = require("express"),
  cors = require("cors"),
  bcrypt = require("bcryptjs"),
  jwt = require("jsonwebtoken"),
  pino = require("pino"),
  mysql = require("mysql2/promise");
const db = require("./models"),
  cfg = require("./config"),
  Secrets = require("./services/secrets"),
  Events = require("./services/events"),
  Binance = require("./services/binance"),
  Telegram = require("./services/telegram"),
  Engine = require("./services/engine"),
  { ResearchService } = require("./services/research"),
  { mergePolicy } = require("./services/policy");
const logger = pino({
    level: "info",
    redact: {
      paths: [
        "*.password",
        "*.apiSecret",
        "*.token",
        "*.secret",
        "req.headers.authorization",
      ],
      remove: true,
    },
  }),
  active = [
    "PENDING_ENTRY",
    "OPEN_UNPROTECTED",
    "OPEN_PROTECTED",
    "CLOSING",
    "RECONCILING",
  ],
  wrap = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next),
  fault = (message, code = "INVALID_REQUEST", status = 400) =>
    Object.assign(Error(message), { code, status });
async function main() {
  await db.sequelize.authenticate();
  if (!(await db.SchemaMigration.findByPk("009-v3-settlement-onboarding")))
    throw Error("Run npm run migrate before starting V3.");
  const lock = await mysql.createConnection({
      host: cfg.db.host,
      port: cfg.db.port,
      user: cfg.db.username,
      password: cfg.db.password,
      database: cfg.db.database,
    }),
    [[lease]] = await lock.query("SELECT GET_LOCK(?,0) AS ok", [
      `trading_v3_${cfg.db.database}`.slice(0, 64),
    ]);
  if (lease.ok !== 1) throw Error("Another V3 process is using this database.");
  const events = new Events(),
    secrets = new Secrets(),
    binance = new Binance(secrets, events),
    telegram = new Telegram(events),
    engine = new Engine(binance, events, telegram),
    research = new ResearchService(binance);
  await engine.initialize();
  let leaseReady = true,
    closing = false,
    requests = 0;
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    requests++;
    res.once("close", () => requests--);
    next();
  });
  app.use(cors({ origin: cfg.frontendUrl }));
  app.use(express.json({ limit: "1mb" }));
  app.use((req, res, next) => {
    if (req.path === "/api/login" || !req.path.startsWith("/api"))
      return next();
    try {
      req.user = jwt.verify(
        req.headers.authorization?.replace(/^Bearer /, ""),
        cfg.sessionSecret,
      );
      next();
    } catch {
      res
        .status(401)
        .json({
          success: false,
          code: "UNAUTHORIZED",
          message: "Inicie sesión nuevamente.",
        });
    }
  });
  app.post(
    "/api/login",
    wrap(async (req, res) => {
      const user = await db.User.findOne();
      if (
        !user ||
        user.email !== String(req.body.username || "").trim() ||
        !(await bcrypt.compare(req.body.password || "", user.passwordHash))
      )
        throw fault(
          "Usuario o contraseña incorrectos.",
          "INVALID_CREDENTIALS",
          401,
        );
      res.json({
        token: jwt.sign({ id: user.id }, cfg.sessionSecret, {
          expiresIn: "12h",
        }),
      });
    }),
  );
  app.get(
    "/health",
    wrap(async (req, res) => {
      try {
        await db.sequelize.authenticate();
        const bot = await engine.config(),
          market = engine.market.snapshot(),
          snapshot = await engine.snapshot();
        res.json({
          api: "OK",
          db: leaseReady ? "CONNECTED" : "DEGRADED",
          engine: snapshot.state,
          systemHealth: snapshot.systemHealth,
          market,
          lastScan: engine.lastScan,
          lastReconciliation: engine.lastReconciliation,
          uptimeSeconds: Math.round(process.uptime()),
        });
      } catch {
        res
          .status(503)
          .json({
            api: "OK",
            db: "ERROR",
            engine: "DEGRADED",
            systemHealth: "UNSAFE",
          });
      }
    }),
  );
  app.get(
    "/api/dashboard",
    wrap(async (req, res) => res.json(await engine.snapshot())),
  );
  app.get(
    "/api/config",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        credential = await db.ExchangeCredential.findOne({
          attributes: ["apiKeyMasked", "status"],
        }),
        tg = await db.TelegramConfiguration.findOne({
          attributes: ["enabled", "status"],
        });
      res.json({
        mode: bot.mode,
        state: bot.state,
        revision: bot.revision,
        settlementAsset: bot.settlementAsset || "USDT",
        onboardingCompleted: Boolean(bot.onboardingCompleted),
        policy: mergePolicy(bot.policy),
        champion: bot.champion,
        challenger: bot.challenger,
        binance: credential,
        telegram: tg,
        liveAvailable: cfg.liveEnabled,
        privateValidationRequired: !cfg.liveEnabled,
      });
    }),
  );
  app.put(
    "/api/config",
    wrap(async (req, res) => {
      const bot = await engine.config();
      const requestedSettlement = String(
        req.body.settlementAsset || bot.settlementAsset || "USDT",
      ).toUpperCase();
      if (
        bot.state !== "STOPPED" &&
        requestedSettlement !== (bot.settlementAsset || "USDT")
      )
        throw fault(
          "Detenga el bot antes de cambiar la stablecoin.",
          "ENGINE_MUST_STOP_FOR_SETTLEMENT_CHANGE",
          409,
        );
      if (bot.state !== "STOPPED")
        throw fault(
          "Detenga el motor antes de guardar cambios de autonomía.",
          "ENGINE_MUST_STOP",
          409,
        );
      const policy = mergePolicy({ ...bot.policy, ...req.body.policy });
      engine.validatePolicy(policy);
      const nextSettlement = requestedSettlement;
      if (!["USDT", "USDC"].includes(nextSettlement))
        throw fault(
          "Seleccione USDT o USDC como moneda de liquidación.",
          "INVALID_SETTLEMENT_ASSET",
        );
      const settlementChanged = nextSettlement !== bot.settlementAsset;
      if (
        settlementChanged &&
        (await db.Position.count({ where: { status: active } }))
      )
        throw fault(
          "Existen posiciones abiertas. Cierre o gestione las posiciones antes de cambiar la moneda de liquidación.",
          "OPEN_POSITIONS_BLOCK_SETTLEMENT_CHANGE",
          409,
        );
      if (req.body.mode && req.body.mode !== bot.mode) {
        if (!["PAPER", "LIVE"].includes(req.body.mode))
          throw fault("Modo inválido.");
        if (
          await db.Position.count({ where: { mode: "PAPER", status: active } })
        )
          throw fault(
            "Cierre posiciones PAPER antes de cambiar de modo.",
            "PAPER_POSITION_OPEN",
            409,
          );
        if (req.body.mode === "LIVE" && req.body.confirmLive !== true)
          throw fault(
            "Confirme el cambio a dinero real.",
            "LIVE_CONFIRMATION_REQUIRED",
          );
      }
      await bot.update({
        policy,
        mode: req.body.mode || bot.mode,
        settlementAsset: nextSettlement,
        onboardingCompleted:
          req.body.onboardingCompleted === true || bot.onboardingCompleted,
        revision: bot.revision + 1,
      });
      if (settlementChanged) await engine.changeSettlement(nextSettlement);
      res.json({
        success: true,
        policy,
        mode: bot.mode,
        settlementAsset: bot.settlementAsset,
        onboardingCompleted: bot.onboardingCompleted,
      });
    }),
  );
  app.get(
    "/api/live-account",
    wrap(async (req, res) => {
      if (!(await db.ExchangeCredential.count()))
        return res.json({ configured: false, positions: [], account: null });
      if (
        !engine.liveAccount ||
        Date.now() - new Date(engine.liveAccount.updatedAt).getTime() > 60000
      )
        await engine.reconcileLive();
      res.json({
        configured: true,
        positions: await db.Position.findAll({
          where: { mode: "LIVE", status: active },
          order: [["id", "DESC"]],
        }),
        account: engine.liveAccount,
      });
    }),
  );
  app.post(
    "/api/binance",
    wrap(async (req, res) => {
      const bot = await engine.config();
      if (bot.state !== "STOPPED")
        throw fault(
          "Detenga el motor antes de cambiar credenciales.",
          "ENGINE_MUST_STOP",
          409,
        );
      if (!req.body.apiKey || !req.body.apiSecret)
        throw fault("Ingrese API Key y API Secret.");
      await secrets.saveBinance(req.body.apiKey, req.body.apiSecret);
      binance.client = null;
      res.json({
        success: true,
        message: "Credenciales cifradas y guardadas.",
      });
    }),
  );
  app.post(
    "/api/binance/test",
    wrap(async (req, res) => {
      const bot = await engine.config();
      res.json({
        success: true,
        ...(await binance.privateDiagnostic(bot.settlementAsset || "USDT")),
      });
    }),
  );
  app.post(
    "/api/telegram",
    wrap(async (req, res) => {
      if (!req.body.token || !req.body.chatId)
        throw fault("Ingrese Bot Token y Chat ID.");
      await secrets.saveTelegram(
        req.body.token,
        req.body.chatId,
        Boolean(req.body.enabled),
      );
      res.json({ success: true });
    }),
  );
  app.post(
    "/api/telegram/test",
    wrap(async (req, res) =>
      res.json(
        await telegram.send("Trading Bot V3: conexión verificada.", {
          strict: true,
        }),
      ),
    ),
  );
  app.post(
    "/api/engine/start",
    wrap(async (req, res) =>
      res.json(await engine.start(req.body.confirmLive === true)),
    ),
  );
  app.post(
    "/api/engine/pause",
    wrap(async (req, res) => res.json(await engine.pause())),
  );
  app.post(
    "/api/engine/stop",
    wrap(async (req, res) => res.json(await engine.stop())),
  );
  app.post(
    "/api/scanner/refresh",
    wrap(async (req, res) => res.json(await engine.scan())),
  );
  app.post(
    "/api/market/reconnect",
    wrap(async (req, res) => {
      if (!engine.market.active)
        throw fault(
          "Market Data no está activo. Inicie el motor o recupere una posición PAPER.",
          "MARKET_NOT_ACTIVE",
          409,
        );
      await engine.market.reconnect("MANUAL");
      res.json({ success: true, market: engine.market.snapshot() });
    }),
  );
  app.get(
    "/api/scanner",
    wrap(async (req, res) =>
      res.json({
        last: engine.lastScan,
        rows: engine.universe.rows.slice(0, 100),
        regimes: Object.fromEntries(engine.regimes),
        watchlist: engine.watchRows.map((x) => ({
          symbol: x.symbol,
          watchPriorityScore: x.watchPriorityScore,
          breakdown: x.watchPriorityBreakdown,
        })),
      }),
    ),
  );
  app.get(
    "/api/opportunities",
    wrap(async (req, res) =>
      res.json(
        await db.Opportunity.findAll({ order: [["id", "DESC"]], limit: 200 }),
      ),
    ),
  );
  app.get(
    "/api/opportunities/:id",
    wrap(async (req, res) => {
      const item = await db.Opportunity.findByPk(req.params.id);
      if (!item) throw fault("Oportunidad no encontrada.", "NOT_FOUND", 404);
      res.json({
        opportunity: item,
        decisions: await db.Decision.findAll({
          where: { opportunityId: item.id },
          order: [["id", "ASC"]],
        }),
        position: item.positionId
          ? await db.Position.findByPk(item.positionId, {
              include: [db.Order, db.Fill],
            })
          : null,
      });
    }),
  );
  app.get(
    "/api/decisions",
    wrap(async (req, res) =>
      res.json(
        await db.Decision.findAll({ order: [["id", "DESC"]], limit: 200 }),
      ),
    ),
  );
  app.get(
    "/api/decisions/:id",
    wrap(async (req, res) => {
      const decision = await db.Decision.findByPk(req.params.id);
      if (!decision) throw fault("Decisión no encontrada.", "NOT_FOUND", 404);
      res.json({
        decision,
        opportunity: decision.opportunityId
          ? await db.Opportunity.findByPk(decision.opportunityId)
          : null,
        position: decision.positionId
          ? await db.Position.findByPk(decision.positionId, {
              include: [db.Order, db.Fill],
            })
          : null,
      });
    }),
  );
  app.get(
    "/api/positions",
    wrap(async (req, res) => {
      const bot = await engine.config();
      res.json(
        await db.Position.findAll({
          where: { mode: bot.mode, status: active },
          include: [db.Order],
          order: [["id", "DESC"]],
        }),
      );
    }),
  );
  app.get(
    "/api/history",
    wrap(async (req, res) => {
      const bot = await engine.config();
      res.json(
        await db.Position.findAll({
          where: { mode: bot.mode, status: "CLOSED" },
          include: [db.Order, db.Fill],
          order: [["closedAt", "DESC"]],
          limit: 200,
        }),
      );
    }),
  );
  app.get(
    "/api/portfolio",
    wrap(async (req, res) => {
      const snapshot = await engine.snapshot();
      res.json({
        capital: snapshot.capital,
        portfolio: snapshot.portfolio,
        positions: snapshot.positions,
        watchlist: snapshot.scan.watchlist,
        systemHealth: snapshot.systemHealth,
      });
    }),
  );
  app.post(
    "/api/positions/:id/close",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        position = await db.Position.findByPk(req.params.id);
      if (
        !position ||
        position.mode !== bot.mode ||
        !active.includes(position.status)
      )
        throw fault(
          "Posición no disponible en este modo.",
          "POSITION_NOT_FOUND",
          404,
        );
      if (position.mode === "PAPER") {
        const price = engine.market.books
          .get(position.symbol)
          ?.["5m"]?.at(-1)?.close;
        if (!engine.market.fresh(position.symbol) || !price)
          throw fault(
            "No hay precio PAPER reciente para cerrar.",
            "MARKET_STALE",
            409,
          );
        await engine.execution.closePaper(position, price, "MANUAL");
        await engine.positionClosed(position, new Date());
      } else {
        if (req.body.confirmLive !== true)
          throw fault("Confirme cierre LIVE.", "LIVE_CONFIRMATION_REQUIRED");
        await engine.execution.closeLive(position, "MANUAL");
        await engine.reconcileLive();
      }
      res.json({ success: true });
    }),
  );
  app.post(
    "/api/paper/test-opportunity",
    wrap(async (req, res) => {
      const bot = await engine.config();
      if (bot.mode !== "PAPER" || bot.state !== "RUNNING")
        throw fault("Disponible sólo con PAPER en marcha.", "PAPER_ONLY", 409);
      const symbol = String(
          req.body.symbol || engine.market.snapshot().watched[0] || "",
        ).toUpperCase(),
        direction = req.body.direction;
      if (
        !["LONG", "SHORT"].includes(direction) ||
        !engine.market.fresh(symbol)
      )
        throw fault("Dirección o precio no válido.", "MARKET_STALE");
      const f = engine.market.features(symbol),
        m = engine.universe.get(symbol),
        regime = engine.regimes.get(symbol);
      if (!f || !m || !regime) throw fault("El contrato no está listo.");
      const price = f["5m"].close,
        stop =
          direction === "LONG"
            ? price - f["15m"].atr * 2
            : price + f["15m"].atr * 2,
        target =
          direction === "LONG"
            ? price + (price - stop) * 2
            : price - (stop - price) * 2,
        op = {
          id: randomId(),
          symbol,
          strategy: "PAPER_TEST",
          direction,
          regime: regime.name,
          regimeConfidence: 80,
          entryReference: price,
          entryType: "MARKET",
          invalidationPrice: stop,
          stopPrice: stop,
          stopDistancePct: (Math.abs(price - stop) / price) * 100,
          targetCandidates: [target],
          expectedRR: 2,
          volatility: f["5m"].atrPct,
          volatilitySuitability: 80,
          liquidity: m.liquidityProxy,
          spreadPct: m.spreadPct,
          funding: m.funding,
          nextFundingTime: m.nextFundingTime,
          featuresSnapshot: f,
          features: f,
          setupQuality: 85,
          structureQuality: 85,
          momentumQuality: 85,
          risks: ["Herramienta de prueba PAPER."],
          warnings: [],
          reasons: ["Prueba técnica iniciada por usuario."],
          timestamp: Date.now(),
          validUntil: Date.now() + 300000,
          status: "DETECTED",
          score: 85,
          scoreBreakdown: { finalScore: 85 },
        };
      await engine.persistOpportunity(op, "WATCHING");
      await engine.decide(op);
      const decision = await db.Decision.findOne({
        where: { opportunityId: op.dbId },
        order: [["id", "DESC"]],
      });
      if (decision?.status !== "EXECUTED")
        throw fault(
          `Prueba PAPER no ejecutada: ${decision?.reasons?.items?.join(" ") || "riesgo no disponible"}.`,
          "PAPER_TEST_REJECTED",
          409,
        );
      res.json({ success: true, positionId: decision.positionId });
    }),
  );
  const promotionEligibility = async (bot) => {
    if (!bot.challenger?.version)
      return { eligible: false, reasons: ["No existe challenger."] };
    const min = n(bot.policy.minimumSampleSize || 50),
      shadowRows = await db.Decision.findAll({
        where: { status: "SHADOW_CLOSED" },
        order: [["id", "DESC"]],
        limit: 2000,
      }),
      shadow = shadowRows.filter(
        (x) => x.proposal?.version === bot.challenger.version,
      ).length,
      runs = await db.BacktestRun.findAll({
        where: { status: "COMPLETED" },
        order: [["id", "DESC"]],
        limit: 50,
      }),
      backtest = runs.find(
        (run) =>
          n(run.metrics?.trades) >= min &&
          run.parameters?.options?.configVersion === bot.challenger.version,
      );
    return {
      eligible: Boolean(backtest || shadow >= min),
      shadowSamples: shadow,
      backtestId: backtest?.id || null,
      minimumSampleSize: min,
      reasons:
        backtest || shadow >= min
          ? []
          : [
              `Se requieren ${min} outcomes shadow o backtest challenger con esa muestra.`,
            ],
    };
  };
  app.get(
    "/api/learning",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        policy = mergePolicy(bot.policy);
      res.json({
        minimumSampleSize: policy.minimumSampleSize,
        stats: await engine.learning.stats(policy.minimumSampleSize, policy),
        champion: bot.champion,
        challenger: bot.challenger,
        shadow: await engine.shadow.summary(),
        promotionEligibility: await promotionEligibility(bot),
      });
    }),
  );
  app.put(
    "/api/challenger",
    wrap(async (req, res) => {
      const bot = await engine.config();
      if (bot.state !== "STOPPED")
        throw fault(
          "Detenga el motor antes de editar challenger.",
          "ENGINE_MUST_STOP",
          409,
        );
      const minScore = n(req.body.minScore);
      if (minScore < 50 || minScore > 100)
        throw fault("Score challenger entre 50 y 100.");
      const challenger = {
        version: String(Date.now()),
        minScore,
        scoringWeights:
          req.body.scoringWeights || bot.champion?.scoringWeights || {},
        strategyPolicies:
          req.body.strategyPolicies ||
          bot.champion?.strategyPolicies ||
          mergePolicy(bot.policy).strategyPolicies,
      };
      await bot.update({ challenger, revision: bot.revision + 1 });
      res.json({ success: true, challenger });
    }),
  );
  app.post(
    "/api/challenger/promote",
    wrap(async (req, res) => {
      const bot = await engine.config();
      if (bot.state !== "STOPPED" || req.body.confirmation !== "PROMOVER")
        throw fault(
          "Detenga el motor y confirme PROMOVER.",
          "CONFIRMATION_REQUIRED",
          409,
        );
      const evidence = await promotionEligibility(bot);
      if (!evidence.eligible)
        throw fault(
          evidence.reasons.join(" "),
          "PROMOTION_EVIDENCE_REQUIRED",
          409,
        );
      const policy = mergePolicy({
        ...bot.policy,
        minScore: bot.challenger.minScore,
        strategyPolicies: bot.challenger.strategyPolicies,
      });
      await bot.update({
        champion: bot.challenger,
        policy,
        revision: bot.revision + 1,
      });
      res.json({ success: true, champion: bot.challenger, evidence });
    }),
  );
  app.get(
    "/api/backtests",
    wrap(async (req, res) =>
      res.json(
        await db.BacktestRun.findAll({
          attributes: [
            "id",
            "symbol",
            "settlementAsset",
            "strategy",
            "status",
            "metrics",
            "error",
            "createdAt",
          ],
          order: [["id", "DESC"]],
          limit: 30,
        }),
      ),
    ),
  );
  app.post(
    "/api/backtests",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        to = Date.now(),
        from = to - n(req.body.days || 21) * 86400000,
        symbols = Array.isArray(req.body.symbols)
          ? req.body.symbols
          : String(
              req.body.symbol || `BTC${bot.settlementAsset || "USDT"}`,
            ).split(",");
      if (research.running)
        throw fault("Ya existe un backtest en curso.", "RESEARCH_BUSY", 409);
      const options = {
        walkForward: Boolean(req.body.walkForward),
        trainDays: n(req.body.trainDays || 30),
        testDays: n(req.body.testDays || 10),
        stepDays: n(req.body.stepDays || 10),
        configVersion: bot.challenger?.version || bot.champion?.version,
        settlementAsset: String(
          req.body.settlementAsset || bot.settlementAsset || "USDT",
        ).toUpperCase(),
      };
      void research
        .run(
          symbols,
          from,
          to,
          { ...mergePolicy(bot.policy), settlementAsset: options.settlementAsset },
          req.body.strategy || "AUTO",
          options,
        )
        .catch((error) =>
          logger.error({ error: error.message }, "backtest failed"),
        );
      res
        .status(202)
        .json({ success: true, message: "Backtest multi-símbolo iniciado." });
    }),
  );
  app.get(
    "/api/reports/daily",
    wrap(async (req, res) => {
      const bot = await engine.config();
      res.json(await engine.learning.report(bot.mode));
    }),
  );
  app.get(
    "/api/events",
    wrap(async (req, res) =>
      res.json(await db.Event.findAll({ order: [["id", "DESC"]], limit: 50 })),
    ),
  );
  app.use("/api", (req, res) =>
    res
      .status(404)
      .json({
        success: false,
        code: "NOT_FOUND",
        message: "Ruta no encontrada.",
      }),
  );
  const dist = path.resolve(__dirname, "../../frontend/dist");
  if (fs.existsSync(path.join(dist, "index.html"))) {
    app.use(express.static(dist));
    app.get("*", (req, res) => res.sendFile(path.join(dist, "index.html")));
  }
  app.use((error, req, res, next) => {
    logger.error(
      { code: error.code || "SERVER_ERROR", message: error.message },
      "request failed",
    );
    res
      .status(error.status || 500)
      .json({
        success: false,
        code: error.code || "SERVER_ERROR",
        message: error.status
          ? error.message
          : "No se pudo completar la operación. Revise el diagnóstico.",
      });
  });
  const server = app.listen(cfg.port, () =>
    console.log(
      `Trading Bot V3 Autonomous\nWeb: http://localhost:${cfg.port}\nHealth: http://localhost:${cfg.port}/health`,
    ),
  );
  lock.on("error", (error) => {
    leaseReady = false;
    logger.error({ error: error.message }, "database lease lost");
    void engine
      .config()
      .then((bot) => bot.update({ state: "DEGRADED" }))
      .catch(() => {});
  });
  const shutdown = async (reason) => {
    if (closing) return;
    closing = true;
    logger.warn({ reason }, "shutdown started");
    server.close();
    await engine.shutdown();
    const deadline = Date.now() + 30000;
    while (requests && Date.now() < deadline) await wait(100);
    if (requests) {
      logger.fatal({ requests }, "active requests remain");
      process.exit(1);
    }
    await lock.end().catch(() => {});
    await db.sequelize.close();
    logger.info("shutdown complete");
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (error) => {
    logger.error({ error: String(error) }, "unhandled rejection");
    void engine
      .fail(error instanceof Error ? error : Error(String(error)))
      .catch(() => {});
  });
  process.on("uncaughtException", (error) => {
    logger.fatal(
      { message: error.message, stack: error.stack },
      "uncaught exception",
    );
    void shutdown("uncaughtException");
  });
}
const n = (value) => Number(value || 0),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomId = () => require("node:crypto").randomUUID();
main().catch(async (error) => {
  logger.fatal(
    { message: error.message, stack: error.stack },
    "startup failed",
  );
  await db.sequelize.close().catch(() => {});
  process.exitCode = 1;
});
