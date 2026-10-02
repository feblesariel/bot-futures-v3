const path = require("node:path"),
  fs = require("node:fs"),
  express = require("express"),
  cors = require("cors"),
  bcrypt = require("bcryptjs"),
  jwt = require("jsonwebtoken"),
  pino = require("pino");
const { Op } = require('sequelize');
const db = require("./models"),
  cfg = require("./config"),
  Secrets = require("./services/secrets"),
  Events = require("./services/events"),
  Binance = require("./services/binance"),
  Telegram = require("./services/telegram"),
  Engine = require("./services/engine"),
  { ResearchService } = require("./services/research"),
  { mergePolicy } = require("./services/policy");
const { active: contextActive, scope, resetPaper, decisionsPage, validateAllocation } = require('./services/environment');
const { opportunitiesCounts, opportunitiesPage, opportunityDetail } = require('./services/decision-view');
const { initializePaper, hasPaperActivity, transferPaperSettlement } = require('./services/accounting');
const { scannerView } = require('./services/scanner-view');
const connectionDiagnostics = require('./services/connection-diagnostics');
const safeException = error => ({
  name: /^[A-Za-z0-9_]{1,64}$/.test(String(error?.name || '')) ? error.name : 'Error',
  code: /^[A-Za-z0-9_-]{1,64}$/.test(String(error?.code || error?.original?.code || '')) ? (error.code || error.original.code) : null,
  stackFrames: String(error?.stack || '').split('\n').slice(1).filter(line => /^\s*at /.test(line))
    .map(line => line.replace(/(?:https?|wss?):\/\/[^\s)]+/gi, '[URL_REDACTED]')),
});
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
  connectionDiagnostics.configure({ mysqlHost: cfg.db.host, mysqlPort: cfg.db.port });
  await db.sequelize.authenticate();
  if (!(await db.SchemaMigration.findByPk("015-v3-simple-reinvestment")))
    throw Error("Run npm run migrate before starting V3.");
  if(!(await db.SchemaMigration.findByPk(require('./services/fx/migration').NAME)))throw Error('Run node backend/scripts/migrate-fx.js before starting V3 Trading Bot.');
  let engine, fx, leaseReady = false, leaseChangePromise = Promise.resolve();
  cfg.databaseLeaseReady = false;
  const lock = new (require('./services/database-lease'))({ host: cfg.db.host, port: cfg.db.port, user: cfg.db.username, password: cfg.db.password, database: cfg.db.database }, `trading_v3_${cfg.db.database}`.slice(0, 64), (ready, code) => {
    leaseReady = ready; cfg.databaseLeaseReady = ready;
    if (!engine) return;
    engine.databaseBlocked = !ready;
    leaseChangePromise = leaseChangePromise.then(() => engine.onLeaseChange(ready, code))
      .catch(error => logger.error({ code: error.code }, 'lease transition failed'));
    if (!ready) {
      logger.error({ code }, 'database lease lost; entries blocked');
      if(fx)void fx.degrade('FX_DATABASE_LEASE_LOST').catch(()=>{});
    }
  });
  await lock.start();
  const events = new Events(),
    secrets = new Secrets(),
    binance = new Binance(secrets, events),
    telegram = new Telegram(events),
    research = new ResearchService(binance);
  engine = new Engine(binance, events, telegram);
  fx = new (require('./services/fx/engine'))(db,secrets,{liveEnabled:cfg.fxLiveEnabled,leaseReady:()=>leaseReady,notify:async(type,data)=>{const text=require('./services/fx/notifications').format(type,data);if(text)await telegram.send(text);}});
  try {
    await db.BacktestRun.update({status:'ERROR',error:'Research interrumpido por un reinicio del servidor; vuelva a ejecutarlo.'},{where:{status:'RUNNING'}});
    await engine.initialize();
    await fx.initialize();
  } catch (error) { await lock.stop(); throw error; }
  const operationalNotifications = new (require('./services/operational-notifications'))(engine, telegram);
  engine.operationalNotifications = operationalNotifications;
  operationalNotifications.start();
  let closing = false,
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
  app.use('/api', wrap(async (req, res, next) => {
    if (req.path === '/login') return next();
    if (!leaseReady) throw fault('MySQL se está recuperando. Se conserva la sesión; las nuevas entradas están bloqueadas.', 'DATABASE_UNAVAILABLE', 503);
    if(req.path.startsWith('/fx'))return next();
    const bot = await engine.config();
    if (req.query.mode && req.query.mode !== bot.mode || req.query.environment && req.query.environment !== bot.mode)
      throw fault('El entorno cambió. Recargue esta vista.', 'ENVIRONMENT_MISMATCH', 409);
    if (engine.contextBusy && req.method !== 'GET') throw fault('Espere a que termine el cambio de entorno.', 'CONTEXT_BUSY', 409);
    next();
  }));
  app.use('/api/fx',require('./services/fx/routes')(fx));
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
  app.post('/api/session/refresh', wrap(async (req, res) => {
    // Middleware verifies the existing JWT. Transient DB errors are not auth failures.
    res.json({ token: jwt.sign({ id: req.user.id }, cfg.sessionSecret, { expiresIn: '12h' }) });
  }));
  app.get(
    "/health",
    wrap(async (req, res) => {
      if (!leaseReady) return res.status(503).json({ api: 'OK', db: 'DEGRADED', databaseState: 'DEGRADED', engine: 'DEGRADED', engineState: 'DEGRADED', systemHealth: 'UNSAFE', degradedReason: 'LEASE_LOST', degradedSince: engine.degradation?.since || lock.lastChangeAt || null, degradedComponent: 'DATABASE_LEASE', leaseStatus: 'LOST', ownershipStatus: 'UNCONFIRMED', lease: lock.snapshot(), marketState: engine.market.snapshot().state, marketFresh: false, requiresManualStart: true, manualStartReason: 'LEASE_LOST', infrastructureRecovered: false, recoveryState: 'WAITING_FOR_MANUAL_START', recoveryPending: true, retryAfterMs: engine.market.snapshot().retryAfterMs, lastHealthyAt: engine.lastHealthyAt, lastRunningAt: engine.lastRunningAt, lastRecoveryAt: engine.lastRecoveryAt, lastError: { code: lock.lastCode, message: 'LEASE_LOST' }, code: 'DATABASE_LEASE_LOST' });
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
          ...engine.recoveryStatus(bot, market),
          engineState: snapshot.engineState,
          lease: lock.snapshot(),
          market,
          fx: { state:(await fx.store.get('EngineState',fx.mode)).state,mode:fx.mode,market:fx.market.snapshot(fx.p),private:fx.mode==='LIVE'?fx.adapter.health.private:'NOT_REQUIRED' },
          lastScan: engine.lastScan,
          lastReconciliation: engine.lastReconciliation,
          uptimeSeconds: Math.round(process.uptime()),
        });
      } catch (error) {
        res
          .status(503)
          .json({
            api: "OK",
            db: "ERROR",
            databaseState: "ERROR",
            engine: "DEGRADED",
            engineState: "UNKNOWN",
            systemHealth: "UNSAFE",
            degradedReason: "DATABASE_UNAVAILABLE",
            degradedComponent: "DATABASE",
            degradedSince: engine.degradation?.since || null,
            infrastructureRecovered: false,
            requiresManualStart: true,
            manualStartReason: "DATABASE_UNAVAILABLE",
            recoveryPending: true,
            retryAfterMs: 0,
            leaseStatus: lock.snapshot().status,
            ownershipStatus: lock.snapshot().status === 'HELD' ? 'CONFIRMED' : 'UNCONFIRMED',
            marketState: engine.market.snapshot().state,
            marketFresh: false,
            lastHealthyAt: engine.lastHealthyAt,
            lastRunningAt: engine.lastRunningAt,
            lastRecoveryAt: engine.lastRecoveryAt,
            lastError: { code: safeException(error).code, message: 'DATABASE_UNAVAILABLE' },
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
          attributes: [...require('./services/credential-status').credentialFields('binance'), "status"],
        }),
        tg = await db.TelegramConfiguration.findOne({
          attributes: [...require('./services/credential-status').credentialFields('telegram'), "enabled", "status"],
        });
      const transitioning = Boolean(engine.contextBusy || engine.starting || engine.stopping);
      const managedOpenPositions = await db.Position.count({ where: { mode: bot.mode, managedByBot: true, status: active } });
      const editable = bot.state === 'STOPPED' && !transitioning;
      const reasonCode = transitioning ? 'CONTEXT_BUSY' : bot.state !== 'STOPPED' ? 'ENGINE_MUST_STOP' : null;
      const reason = transitioning ? 'Espere a que termine la transición del motor.' : bot.state !== 'STOPPED' ? `Detenga el motor para editar; está ${bot.state === 'RUNNING' ? 'en marcha' : bot.state === 'PAUSED' ? 'pausado' : 'en estado ' + bot.state}.` : null;
      const positionReason = managedOpenPositions ? 'V3 mantiene posiciones propias abiertas. Ciérrelas antes de cambiar el entorno o la moneda.' : null;
      res.json({
        mode: bot.mode,
        state: bot.state,
        engineTransition: engine.starting ? 'STARTING' : engine.stopping ? 'STOPPING' : engine.contextBusy ? 'CONFIGURING' : null,
        liveAvailability: cfg.liveEnabled ? 'ENABLED' : 'DISABLED_BY_SERVER',
        configurationAccess: { editable, reasonCode, reason, managedOpenPositions, canChangeMode: editable && !managedOpenPositions, canChangeSettlement: editable && !managedOpenPositions, contextChangeReason: reason || positionReason },
        revision: bot.revision,
        settlementAsset: bot.settlementAsset || "USDT",
        onboardingCompleted: Boolean(bot.onboardingCompleted),
        ...(bot.mode === "PAPER" ? { paperBalance: bot.paperBalance, paperInitialEquity: bot.paperInitialEquity } : {}),
        policy: mergePolicy(bot.policy),
        riskProfiles: require('./services/risk-profiles').presets,
        riskProfileLabels: require('./services/risk-profiles').labels,
        factoryPolicy: require('./services/policy').factoryPolicy(),
        policyFields: require('./services/policy-context').fields,
        policyLimits: { ...require('./services/policy-validation').policyLimits, ...(bot.mode === 'LIVE' ? { allocatedCapital: { min: 0 } } : {}) },
        champion: bot.champion,
        challenger: bot.challenger,
        binance: require('./services/credential-status').credentialView(credential,'binance'),
        telegram: require('./services/credential-status').credentialView(tg,'telegram'),
        liveAvailable: cfg.liveEnabled,
        privateValidationRequired: !cfg.liveEnabled,
      });
    }),
  );
  app.put(
    "/api/config",
    wrap(async (req, res) => {
      if (engine.contextBusy || engine.starting || engine.stopping || engine.closeAll.busy) throw fault('Espere a que termine la operación del motor.', 'CONTEXT_BUSY', 409);
      engine.contextBusy = true;
      try {
      const bot = await engine.config();
      const requestedSettlement = String(
        req.body.settlementAsset || (req.body.mode && req.body.mode !== bot.mode ? bot.environmentPolicies?.[req.body.mode]?.settlementAsset : null) || bot.settlementAsset || "USDT",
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
      const nextMode = req.body.mode || bot.mode, modeChanged = nextMode !== bot.mode;
      if (research.running && (modeChanged || requestedSettlement !== bot.settlementAsset)) throw fault('Espere a que termine Research antes de cambiar el entorno.', 'RESEARCH_BUSY', 409);
      if (!["PAPER", "LIVE"].includes(nextMode)) throw fault("Modo inválido.");
      const saved = bot.environmentPolicies?.[nextMode];
      require('./services/policy-context').validatePolicyPayload(req.body,modeChanged ? saved?.policy || mergePolicy({}) : mergePolicy(bot.policy),nextMode);
      let policy = require('./services/policy-context').contextPolicy(bot,nextMode,req.body.policy);
      const profiles = require('./services/risk-profiles');
      if (req.body.applyRiskProfile) policy = profiles.applyPreset(policy,req.body.applyRiskProfile);
      policy.riskProfile = profiles.profileName(policy);
      if(nextMode==='PAPER' && bot.paperInitialEquity!=null && Number(bot.paperInitialEquity)>0) {
        if(req.body.policy?.allocatedCapital!=null && Number(req.body.policy.allocatedCapital)!==Number(bot.paperInitialEquity))throw fault('Para cambiar el capital PAPER utilice Reiniciar PAPER. Guardar límites no modifica el saldo ni el experimento actual.','PAPER_CAPITAL_REQUIRES_RESET',409);
        policy.allocatedCapital=Number(bot.paperInitialEquity);
      }
      engine.validatePolicy(policy, { allowUnallocatedCapital: nextMode === 'LIVE' });
      const nextSettlement = requestedSettlement;
      if (!["USDT", "USDC"].includes(nextSettlement))
        throw fault(
          "Seleccione USDT o USDC como moneda de liquidación.",
          "INVALID_SETTLEMENT_ASSET",
        );
      // Compare to the TARGET environment, not to the mode we are leaving.
      // Restoring LIVE/USDC from PAPER/USDT is not a LIVE currency change.
      const settlementChanged = nextSettlement !== (modeChanged ? saved?.settlementAsset || nextSettlement : bot.settlementAsset);
      const previousSettlement = bot.settlementAsset;
      if (
        settlementChanged &&
        (await db.Position.count({ where: { mode: nextMode, managedByBot: true, status: active } }))
      )
        throw fault(
          "V3 mantiene posiciones propias abiertas. Ciérrelas antes de cambiar la moneda de liquidación.",
          "OPEN_POSITIONS_BLOCK_SETTLEMENT_CHANGE",
          409,
        );
      if (req.body.mode && req.body.mode !== bot.mode) {
        if (!["PAPER", "LIVE"].includes(req.body.mode))
          throw fault("Modo inválido.");
        if (
          await db.Position.count({ where: { mode: bot.mode, managedByBot: true, status: active } })
        )
          throw fault(
            "Cierre las posiciones administradas por V3 antes de cambiar de modo.",
            "MANAGED_POSITION_OPEN",
            409,
          );
        if (req.body.mode === "LIVE" && req.body.confirmLive !== true)
          throw fault(
            "Confirme el cambio a dinero real.",
            "LIVE_CONFIRMATION_REQUIRED",
          );
      }
      const firstOnboarding = !bot.onboardingCompleted && req.body.onboardingCompleted === true;
      const previousAllocation = Number(bot.policy.allocatedCapital);
      if (firstOnboarding && await hasPaperActivity()) throw fault('La cuenta ya tiene actividad PAPER. Conserve su saldo y use la configuración normal.', 'PAPER_ACTIVITY_BEFORE_ONBOARDING', 409);
      if (nextMode === 'LIVE' && Number(policy.allocatedCapital) > 0) {
        // Selecting the read-only LIVE context is not permission to trade.
        // Private execution gates remain in start/livePreflight.
        try { await engine.reconcileLive(); }
        catch { throw fault('No se pudo consultar Binance. Verifique las credenciales en Preparación LIVE.', 'LIVE_ACCOUNT_UNAVAILABLE', 409); }
        if (Number(policy.allocatedCapital) > 0) {
          const asset = engine.liveAccount?.assets?.find(a => a.asset === nextSettlement);
          validateAllocation(policy.allocatedCapital, asset?.availableBalance || 0);
        }
      }
      const environmentPolicies = { ...(bot.environmentPolicies || {}), [bot.mode]: { policy: bot.policy, settlementAsset: bot.settlementAsset, champion: bot.champion, challenger: bot.challenger } };
      if (modeChanged) await engine.changeMode();
      await db.sequelize.transaction(async transaction => {
      await bot.update({
        policy,
        environmentPolicies,
        ...(modeChanged ? { champion: saved?.champion || {}, challenger: saved?.challenger || {} } : {}),
        mode: nextMode,
        settlementAsset: nextSettlement,
        onboardingCompleted:
          req.body.onboardingCompleted === true || bot.onboardingCompleted,
        revision: bot.revision + 1,
      }, { transaction });
      if (firstOnboarding) await initializePaper(bot, Number(policy.allocatedCapital), transaction);
      else if (settlementChanged && !modeChanged) await transferPaperSettlement(bot, previousSettlement, transaction);
      if (!firstOnboarding && !modeChanged && previousAllocation !== Number(policy.allocatedCapital)) await db.Event.create({ mode: bot.mode, type: 'CAPITAL_ALLOCATION_CHANGE', level: 'INFO', message: `Capital asignado actualizado de ${previousAllocation} a ${policy.allocatedCapital} ${nextSettlement}.`, metadata: { mode: bot.mode, settlementAsset: nextSettlement, previousAllocation, allocatedCapital: Number(policy.allocatedCapital), changesPerformance: false } }, { transaction });
      });
      if (modeChanged) await engine.changeMode();
      else if (settlementChanged) await engine.changeSettlement(nextSettlement);
      res.json({
        success: true,
        policy,
        mode: bot.mode,
        settlementAsset: bot.settlementAsset,
        onboardingCompleted: bot.onboardingCompleted,
        ...(bot.mode === "PAPER" ? { paperBalance: bot.paperBalance, paperInitialEquity: bot.paperInitialEquity } : {}),
      });
      } finally { engine.contextBusy = false; }
    }),
  );
  app.post('/api/config/restore-defaults', wrap(async (req,res) => res.json(await require('./services/restore-defaults').restoreDefaults(engine,research,req.body))));
  app.get('/api/paper/reset-preview', wrap(async (req, res) => {
    const bot = await engine.config();
    if (bot.mode !== 'PAPER') throw fault('El reset sólo existe en PAPER.', 'PAPER_CONTEXT_REQUIRED', 409);
    const counts = {};
    for (const name of ['Position','Order','Fill','Decision','Opportunity','BacktestRun','MarketSnapshot']) counts[name] = await db[name].count({ where: { mode: 'PAPER' } });
    res.json({ counts, openPositions: await db.Position.count({ where: { mode: 'PAPER', status: active } }) });
  }));
  app.post('/api/paper/reset', wrap(async (req, res) => {
    if (research.running) throw fault('Espere a que termine Research antes de eliminar la simulación PAPER.', 'RESEARCH_BUSY', 409);
    res.json(await resetPaper(engine, req.body));
  }));
  app.get('/api/live/preflight', wrap(async (req, res) => {
    const bot = await engine.config();
    res.json(await engine.liveReadiness(engine.policy(bot)));
  }));
  app.get(
    "/api/live-account",
    wrap(async (req, res) => {
      const bot = await engine.config();
      if (bot.mode !== "LIVE") throw fault("La cuenta Binance sólo se consulta en el contexto LIVE.", "LIVE_CONTEXT_REQUIRED", 409);
      if (!(await db.ExchangeCredential.count()))
        return res.json({ configured: false, positions: [], account: null });
      if (
        !engine.liveAccount ||
        Date.now() - new Date(engine.liveAccount.updatedAt).getTime() > 60000
      )
        await engine.reconcileLive();
      res.json({
        configured: true,
        positions: (await db.Position.findAll({
          where: { mode: "LIVE", settlementAsset: bot.settlementAsset, status: active },
          order: [["id", "DESC"]],
        })).map(p => engine.positionView(p)),
        account: { ...engine.liveAccount, assets: engine.liveAccount.assets.filter(a => a.asset === bot.settlementAsset), openOrders: engine.liveAccount.openOrders.filter(o => engine.universe.get(o.symbol)?.settlementAsset === bot.settlementAsset || engine.binance.filters.get(o.symbol)?.marginAsset === bot.settlementAsset) },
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
      if((await fx.store.get('EngineState',fx.mode)).state!=='STOPPED'||fx.busy||fx.transition||fx.executor.busy||(await fx.incomplete()).length)throw fault('Detenga FX y resuelva ejecuciones pendientes antes de cambiar credenciales.','FX_MUST_STOP',409);
      if (typeof req.body.apiKey !== 'string' || !req.body.apiKey.trim() || typeof req.body.apiSecret !== 'string' || !req.body.apiSecret.trim())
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
      const result = await binance.privateDiagnostic(bot.settlementAsset || "USDT");
      res.json({
        success: true,
        mode: bot.mode,
        ok: result.ok === true,
        readOnly: true,
        canTrade: result.canTrade === true,
        positionMode: result.positionMode,
        multiAssetsMargin: result.multiAssetsMargin === true,
        // Connection diagnostics are common technical settings, NOT another
        // financial context. Balances/positions are available only in LIVE APIs.
        checks: result.checks?.length ? result.checks : [
          { name: "Autenticación Binance Futures", ok: result.ok === true },
          { name: "Modo de posiciones", value: result.positionMode },
          { name: "Tipo de cuenta", value: result.multiAssetsMargin ? "MULTI_ASSET" : "SINGLE_ASSET" },
        ],
        verified: { authentication: result.ok === true, readOnly: true, exchangeFilters: Boolean(result.exchangeSample) },
      });
    }),
  );
  app.post(
    "/api/telegram",
    wrap(async (req, res) => {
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
        await telegram.send(require('./services/notification-formatters').formatNotification('TEST'), {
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
  app.get(
    "/api/scanner",
    wrap(async (req, res) => res.json(
      await scannerView(engine, await engine.config(), db.MarketSnapshot),
    )),
  );
  app.get(
    "/api/opportunities",
    wrap(async (req, res) =>
      res.json(
        (await db.Opportunity.findAll({ where: scope(await engine.config()), order: [["id", "DESC"]], limit: 200 })).map(item=>engine.opportunityView(item)),
      ),
    ),
  );
  app.get(
    "/api/opportunities/:id",
    wrap(async (req, res) => {
      const item = await db.Opportunity.findOne({ where: { id: req.params.id, ...scope(await engine.config()) } });
      if (!item) throw fault("Oportunidad no encontrada.", "NOT_FOUND", 404);
      res.json({
        opportunity: engine.opportunityView(item),
        decisions: await db.Decision.findAll({
          where: { opportunityId: item.id, mode: item.mode, settlementAsset: item.settlementAsset },
          order: [["id", "ASC"]],
        }),
        position: item.positionId
          ? await db.Position.findOne({
              where: { id: item.positionId, mode: item.mode, settlementAsset: item.settlementAsset },
              include: [{model:db.Order,where:{mode:item.mode},required:false},{model:db.Fill,where:{mode:item.mode},required:false}],
            })
          : null,
      });
    }),
  );
  app.get(
    "/api/decisions",
    wrap(async (req, res) =>
      res.json(
        await decisionsPage(await engine.config(), req.query),
      ),
    ),
  );
  // Product view: one row per Opportunity, separate from the existing audit API.
  app.get('/api/decision-opportunities', wrap(async (req, res) => res.json(await opportunitiesPage(await engine.config(), req.query))));
  app.get('/api/decision-opportunities/counts', wrap(async (req, res) => res.json(await opportunitiesCounts(await engine.config()))));
  app.get('/api/decision-opportunities/:id', wrap(async (req, res) => res.json(await opportunityDetail(await engine.config(), req.params.id))));
  app.get(
    "/api/decisions/:id",
    wrap(async (req, res) => {
      const decision = await db.Decision.findOne({ where: { id: req.params.id, ...scope(await engine.config()) } });
      if (!decision) throw fault("Decisión no encontrada.", "NOT_FOUND", 404);
      res.json({
        decision,
        opportunity: decision.opportunityId
          ? await db.Opportunity.findOne({ where: { id: decision.opportunityId, mode: decision.mode, settlementAsset: decision.settlementAsset } })
          : null,
        position: decision.positionId
          ? await db.Position.findOne({
              where: { id: decision.positionId, mode: decision.mode, settlementAsset: decision.settlementAsset },
              include: [{model:db.Order,where:{mode:decision.mode},required:false},{model:db.Fill,where:{mode:decision.mode},required:false}],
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
        (await db.Position.findAll({
          where: { ...scope(bot), status: active },
          include: [{model:db.Order,where:{mode:bot.mode},required:false}],
          order: [["id", "DESC"]],
        })).map(p => engine.positionView(p)),
      );
    }),
  );
  app.get(
    "/api/history",
    wrap(async (req, res) => {
      const bot = await engine.config();
      const result = await require('./services/history').historyPage(bot, req.query.page ? req.query : { pageSize: 100 });
      result.rows = result.rows.map(p => ({ ...engine.positionView(p), recordedCloseReason: p.closeReason, closeReason: p.closeReason === 'STOP_LOSS' ? require('./services/exit').stopCloseReason(p) : p.closeReason }));
      res.json(req.query.page ? result : result.rows);
    }),
  );
  app.post('/api/positions/close-all',wrap(async(req,res)=>res.json(await engine.closeAll.run(req.body))));
  app.get('/api/positions/close-all/:requestId',wrap(async(req,res)=>res.json(await engine.closeAll.get(req.params.requestId))));
  app.get('/api/positions/:id', wrap(async (req, res) => {
    const bot = await engine.config();
    // LIVE portfolio displays both account assets. Detail is read-only and
    // stays mode-scoped, including external positions in the other stablecoin.
    const position = await db.Position.findOne({ where: { id: req.params.id, mode: bot.mode, ...(bot.mode === 'PAPER' ? { settlementAsset: bot.settlementAsset } : {}) } });
    if (!position) throw fault('Posición no encontrada.', 'NOT_FOUND', 404);
    const [orders, fills, operationalEvents] = await Promise.all([
      db.Order.findAll({ where: { positionId: position.id, mode: bot.mode }, order: [['createdAt', 'ASC'], ['id', 'ASC']] }),
      db.Fill.findAll({ where: { positionId: position.id, mode: bot.mode }, order: [['executedAt', 'ASC'], ['id', 'ASC']] }),
      db.Event.findAll({
        where: { mode: position.mode, [Op.and]: db.sequelize.where(db.sequelize.json('metadata.positionId'), Number(position.id)) },
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
      }),
    ]);
    let entryContext = null;
    if (position.managedByBot !== false && position.strategy !== 'IMPORTED') {
      const saved = position.thesis || {};
      entryContext = { opportunity: saved.opportunity || null, allocation: saved.allocation || null };
      if (!saved.opportunity) {
        // Only an executed entry snapshot is valid evidence. Never reconstruct
        // entry from today's market or a still-evolving opportunity record.
        const decision = await db.Decision.findOne({ where: { positionId: position.id, mode: position.mode, settlementAsset: position.settlementAsset, status: 'EXECUTED' }, attributes: ['proposal', 'portfolio'], order: [['id', 'ASC']] });
        if (decision) entryContext = { opportunity: decision.proposal, allocation: decision.portfolio?.plan || decision.portfolio?.allocation || null };
      }
    }
    const normalizedCloseReason = position.closeReason === 'STOP_LOSS' ? require('./services/exit').stopCloseReason(position) : position.closeReason;
    const view = { ...engine.positionView(position), recordedCloseReason: position.closeReason, closeReason: normalizedCloseReason };
    const history = require('./services/position-history');
    const audit = history.projectPositionHistory(view, orders, fills, operationalEvents);
    res.json({ ...view, ...audit, historicalSize: history.historicalSize(position, orders, fills), entryContext: entryContext ? { ...entryContext, postFillRisk: position.thesis?.postFillRisk || null, initialExecution: position.thesis?.initialExecution || null } : null, Orders: orders, Fills: fills });
  }));
  app.get(
    "/api/portfolio",
    wrap(async (req, res) => {
      const snapshot = await engine.snapshot();
      const positions = snapshot.mode === 'LIVE' ? (await db.Position.findAll({ where: { mode: 'LIVE', status: active }, order: [['id', 'DESC']] })).map(p => engine.positionView(p)) : snapshot.positions;
      res.json({
        mode: snapshot.mode,
        settlementAsset: snapshot.settlementAsset,
        capital: snapshot.capital,
        portfolio: snapshot.portfolio,
        positions,
        assets: snapshot.accountAssets,
        finances: snapshot.finances,
        watchlist: snapshot.scan.watchlist,
        systemHealth: snapshot.systemHealth,
      });
    }),
  );
  app.post(
    "/api/positions/:id/close",
    wrap(async (req, res) => {
      if(engine.contextBusy || engine.stopping || engine.closeAll.busy)throw fault('Espere a que termine la operación del motor.','CONTEXT_BUSY',409);
      engine.manualPositionActions++;
      try {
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
        await engine.exits.flush(position);
        await engine.execution.closePaper(position, price, "MANUAL");
        await engine.positionClosed(position, new Date());
      } else {
        if (req.body.confirmLive !== true)
          throw fault("Confirme cierre LIVE.", "LIVE_CONFIRMATION_REQUIRED");
        await engine.execution.closeLive(position, "MANUAL");
        await engine.reconcileLive();
      }
      res.json({ success: true });
      } finally { engine.manualPositionActions--; }
    }),
  );
  const promotionEligibility = async (bot) => {
    if (!bot.challenger?.version)
      return { eligible: false, reasons: ["No existe challenger."] };
    const shadowRows = await db.Decision.findAll({
        where: { ...scope(bot), status: "SHADOW_CLOSED" },
        order: [["id", "DESC"]],
        limit: 2000,
      }),
      shadow = shadowRows.filter(
        (x) => x.proposal?.version === bot.challenger.version,
      ).length,
      runs = await db.BacktestRun.findAll({
        where: { ...scope(bot), status: "COMPLETED" },
        order: [["id", "DESC"]],
        limit: 50,
      }),
      evidence = require('./services/research-analysis').promotionEvidence(runs, bot.challenger, bot.policy, bot.mode, bot.settlementAsset);
    return { ...evidence, shadowSamples: shadow, shadowCompleteness: 'HARD_STOP_TARGET_ONLY' };
  };
  app.get(
    "/api/learning",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        policy = engine.policy(bot);
      res.json({
        minimumSampleSize: policy.minimumSampleSize,
        stats: await engine.learning.stats(policy.minimumSampleSize, { ...policy, mode: bot.mode }, req.query),
        mode: bot.mode,
        champion: bot.champion,
        challenger: bot.challenger,
        shadow: await engine.shadow.summary(bot.mode),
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
        mode: bot.mode,
        version: String(Date.now()),
        minScore,
        scoringWeights:
          req.body.scoringWeights || bot.champion?.scoringWeights || {},
        strategyPolicies:
          req.body.strategyPolicies ||
          bot.champion?.strategyPolicies ||
          mergePolicy(bot.policy).strategyPolicies,
      };
      engine.validatePolicy(mergePolicy({ ...bot.policy, minScore, strategyPolicies: challenger.strategyPolicies }));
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
      engine.validatePolicy(policy);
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
          where: scope(await engine.config()),
          attributes: [
            "id",
            "mode",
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
  app.post('/api/research/scanner-recall',wrap(async(req,res)=>{const bot=await engine.config();res.json(await research.observeScannerRecall(engine.policy(bot),bot.mode));}));
  app.post(
    "/api/backtests",
    wrap(async (req, res) => {
      const bot = await engine.config(),
        to = req.body.to == null ? Date.now() : new Date(req.body.to).getTime(),
        from = req.body.from == null ? to - n(req.body.days || 21) * 86400000 : new Date(req.body.from).getTime(),
        symbols = Array.isArray(req.body.symbols)
          ? req.body.symbols
          : String(
              req.body.symbol || `BTC${bot.settlementAsset || "USDT"}`,
            ).split(",");
      if (research.running)
        throw fault("Ya existe un backtest en curso.", "RESEARCH_BUSY", 409);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to > Date.now()) throw fault('Período Research inválido.', 'INVALID_RESEARCH_PERIOD', 400);
      if (req.body.useChallenger && !bot.challenger?.version) throw fault('No existe Challenger para evaluar.', 'CHALLENGER_REQUIRED', 400);
      const version = req.body.useChallenger ? bot.challenger : bot.champion;
      const evaluatedPolicy = mergePolicy({ ...bot.policy, ...(req.body.useChallenger ? { minScore: version.minScore, strategyPolicies: version.strategyPolicies } : {}), scoringWeights: version?.scoringWeights || {},strategyEngineVersion:'3.1',settlementAsset:bot.settlementAsset });
      engine.validatePolicy(evaluatedPolicy);
      const researchFamilies = req.body.researchFamilies || ['TREND_PULLBACK'];
      if (!Array.isArray(researchFamilies) || researchFamilies.some(x => !['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT','COSTS','EXITS','TP_REAL_PULLBACK','TP_STRUCTURE','TP_CONFIRMATION','TP_VOLUME','BREAKOUT_COMPRESSION','BREAKOUT_EXPANSION','BREAKOUT_VOLUME','BREAKOUT_CANDLE','REGIME_STRENGTH','RELATIVE_ATR','DYNAMIC_SCORE','RUNNER','TIME_STOP','LEARNING_CONFIDENCE'].includes(x))) throw fault('Familias de sensibilidad inválidas.', 'INVALID_RESEARCH_OPTIONS', 400);
      const options = {
        mode: bot.mode,
        sensitivity: Boolean(req.body.sensitivity),
        walkForward: Boolean(req.body.walkForward),
        trainDays: n(req.body.trainDays || 30),
        testDays: n(req.body.testDays || 10),
        stepDays: n(req.body.stepDays || 10),
        researchFamilies,
        scannerPanel: req.body.scannerPanel || null,
        evaluationKind: req.body.useChallenger ? 'CHALLENGER' : 'CHAMPION',
        configVersion: version?.version || null,
        settlementAsset: String(
          req.body.settlementAsset || bot.settlementAsset || "USDT",
        ).toUpperCase(),
      };
      void research
        .run(
          symbols,
          from,
          to,
          { ...evaluatedPolicy, settlementAsset: options.settlementAsset },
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
      const positions = await db.Position.findAll({ where: { ...scope(bot), status: active } });
      const financial = await engine.financial(bot, positions);
      res.json(await engine.learning.report(bot.mode, financial));
    }),
  );
  app.get(
    "/api/events",
    wrap(async (req, res) =>
      res.json(await db.Event.findAll({ where: { mode: (await engine.config()).mode }, order: [["id", "DESC"]], limit: 50 })),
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
      { code: error.code || "SERVER_ERROR", message: error.message, validationErrors: error.validationErrors },
      "request failed",
    );
    res
      .status(error.status || 500)
      .json({
        success: false,
        code: error.code || "SERVER_ERROR",
        ...(error.validationErrors ? { validationErrors: error.validationErrors } : {}),
        ...(error.riskLockReason ? { riskLockReason: error.riskLockReason } : {}),
        message: error.status
          ? error.message
          : "No se pudo completar la operación. Revise el diagnóstico.",
      });
  });
  const server = app.listen(cfg.port, () =>
    console.log(
      `${require("./services/product").PRODUCT_DISPLAY_NAME}\nWeb: http://localhost:${cfg.port}\nHealth: http://localhost:${cfg.port}/health`,
    ),
  );
  const shutdown = async (reason) => {
    if (closing) return;
    closing = true;
    logger.warn({ reason }, "shutdown started");
    operationalNotifications.stop();
    server.close();
    await Promise.all([engine.shutdown(),fx.shutdown(),research.shutdown()]);
    const deadline = Date.now() + 30000;
    while (requests && Date.now() < deadline) await wait(100);
    if (requests) {
      logger.fatal({ requests }, "active requests remain");
      process.exit(1);
    }
    await lock.stop();
    await db.sequelize.close();
    logger.info("shutdown complete");
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (error) => {
    logger.error({ error: safeException(error), recentConnections: connectionDiagnostics.snapshot() }, "unhandled rejection");
    void engine
      .fail(error instanceof Error ? error : Error(String(error)))
      .catch(() => {});
  });
  process.on("uncaughtException", (error) => {
    logger.fatal(
      { error: safeException(error), recentConnections: connectionDiagnostics.snapshot() },
      "uncaught exception",
    );
    void shutdown("uncaughtException");
  });
  return { server, engine, fx, databaseLease: lock, shutdown };
}
const n = (value) => Number(value || 0),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomId = () => require("node:crypto").randomUUID();
if (require.main === module) main().catch(async (error) => {
  logger.fatal(
    { error: safeException(error), recentConnections: connectionDiagnostics.snapshot() },
    "startup failed",
  );
  await db.sequelize.close().catch(() => {});
  process.exitCode = 1;
});
module.exports = main;
