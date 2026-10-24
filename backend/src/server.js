const path = require("node:path"),
  fs = require("node:fs"),
  express = require("express"),
  cors = require("cors"),
  bcrypt = require("bcryptjs"),
  pino = require("pino");
const { Op } = require('sequelize');
const db = require("./models"),
  cfg = require("./config"),
  Secrets = require("./services/secrets"),
  Events = require("./services/events"),
  Binance = require("./services/binance"),
  Telegram = require("./services/telegram"),
  Engine = require("./services/engine"),
  { mergePolicy } = require("./services/policy");
const { scope, resetPaper, decisionsPage, validateAllocation } = require('./services/environment');
const { opportunitiesCounts, opportunitiesPage, opportunityDetail } = require('./services/decision-view');
const { initializePaper, transferPaperSettlement, reportingStatistics } = require('./services/accounting');
const { scannerView } = require('./services/scanner-view');
const connectionDiagnostics = require('./services/connection-diagnostics');
const { safeException, installProcessHandlers, journal } = require('./services/runtime-safety');
const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
const logDirectory = path.resolve(__dirname, '../logs');
const incidents = journal(logDirectory);
const previousProcessIncident = incidents.last();
const { resilientDestination, resilientLogger, compactConsoleStream } = require('./services/operational-logging');
const logDestination = resilientDestination(path.join(logDirectory, 'backend.jsonl'));
const runtimeMetrics = require('./services/runtime-observability').runtimeObservability();
process.stdout.on('error',logDestination.failed);
process.stderr.on('error',logDestination.failed);
const logger = resilientLogger(pino({
    level: process.env.DEBUG ? "debug" : "info",
    redact: {
      paths: [
        "*.password",
        "*.apiSecret",
        "*.token",
        "*.secret",
        "req.headers.authorization",
        "req.headers.cookie",
      ],
      remove: true,
    },
  }, pino.multistream([{ level:20, stream: compactConsoleStream() }, { level:20, stream: logDestination.stream }])), logDestination.failed),
  active = [
    "PENDING_ENTRY",
    "OPEN_UNPROTECTED",
    "OPEN_PROTECTED",
    "CLOSING",
    "RECONCILING",
  ],
  fault = (message, code = "INVALID_REQUEST", status = 400) =>
    Object.assign(Error(message), { code, status });
async function main() {
  cfg.shuttingDown = false;
  connectionDiagnostics.configure({ mysqlHost: cfg.db.host, mysqlPort: cfg.db.port });
  await db.sequelize.authenticate();
  await require('./services/schema').verify(db);
  cfg.databaseLeaseReady = false;
  let engine, leaseReady = false, leaseChangePromise = Promise.resolve();
  async function capitalResetSafety(bot, resetting = false, transaction) {
    const risk = await db.RiskState.findOne({where:{mode:'LIVE'},transaction});
    return {...engine.currentLiveSafety(bot),
      reconciliationState:engine.reconciliationStatus(bot).state,accountingWarnings:engine.accountingWarnings || [],
      transitioning:Boolean((engine.contextBusy && !resetting) || engine.starting || engine.stopping || engine.closeAll.busy),
      pendingOperation:Boolean(engine.execution?.lock || engine.execution?.reconciling || engine.execution?.closing?.size || engine.manualPositionActions || engine.decisionBusy || engine.scanPromise || engine.observationJobs?.size || engine.opportunityPersistence?.size || engine.opportunityWrites?.size || engine.proDecisionWrites?.size),
      recoveryPending:Boolean(engine.degradation || engine.recoveryBusy || engine.leaseLossPending || engine.databaseBlocked),
      riskState:risk?.state,riskReason:risk?.reason};
  }
  const lock = new (require('./services/database-lease'))({ host: cfg.db.host, port: cfg.db.port, user: cfg.db.username, password: cfg.db.password, database: cfg.db.database }, `trading_v3_${cfg.db.database}`.slice(0, 64), (ready, code) => {
    leaseReady = ready; cfg.databaseLeaseReady = ready;
    if (!engine || cfg.shuttingDown) return;
    engine.databaseBlocked = !ready;
    leaseChangePromise = leaseChangePromise.then(() => cfg.shuttingDown ? undefined : engine.onLeaseChange(ready, code))
      .catch(error => logger.error({ code: error.code }, 'lease transition failed'));
    if (!ready) {
      logger.error({ code }, 'database lease lost; entries blocked');
    }
  });
  await lock.start();
  cfg.verifyDatabaseLease = () => lock.verify();
  const events = new Events(),
    secrets = new Secrets(),
    binance = new Binance(secrets, events),
    telegram = new Telegram(events);
  engine = new Engine(binance, events, telegram, logger);
  engine.storageHealth = new (require('./services/storage-health').StorageHealth)({ logger });
  await engine.storageHealth.initialize({ storagePath: process.env.MYSQL_STORAGE_PATH });
  try {
    await engine.initialize();
  } catch (error) { engine.storageHealth.stop(); await lock.stop(); throw error; }
  const technicalObservation = new (require('./services/technical-observability'))(engine,runtimeMetrics,db.sequelize);
  technicalObservation.start();
  const operationalNotifications = new (require('./services/operational-notifications'))(engine, telegram);
  engine.operationalNotifications = operationalNotifications;
  operationalNotifications.start();
  const operationalConsole=new (require('./services/operational-console'))(engine);
  engine.operationalConsole=operationalConsole;
  operationalConsole.start();
  let shutdownPromise, requests = 0;
  const requestTasks = new Set();
  const shuttingDownResponse = res => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.end();
    res.set('Connection', 'close').status(503).json({ shuttingDown: true });
  };
  // A disconnected client does not cancel its async handler. Track the work
  // separately from HTTP connections, including asynchronous middleware.
  const wrap = fn => (req, res, next) => {
    const task = Promise.resolve().then(() => cfg.shuttingDown ? shuttingDownResponse(res) : fn(req, res, next))
      .catch(next).finally(() => requestTasks.delete(task));
    requestTasks.add(task);
    return task;
  };
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (cfg.shuttingDown) return shuttingDownResponse(res);
    requests++;
    res.once("close", () => {
      requests--;
      if (cfg.shuttingDown) server.closeIdleConnections();
    });
    next();
  });
  app.use(cors({ origin: cfg.frontendUrl, credentials:true }));
  app.use(require("./services/session").writeGuard);
  app.use(express.json({ limit: "1mb" }));
  app.use((req, res, next) => {
    if (req.path === "/api/login" || !req.path.startsWith("/api"))
      return next();
    try {
      req.user = require('./services/session').identity(req,cfg.sessionSecret);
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
  // Authenticated pure memory projection; available even while MySQL is degraded.
  app.get('/api/technical/observability',(req,res)=>res.json(technicalObservation.snapshot()));
  app.use('/api', wrap(async (req, res, next) => {
    if (req.path === '/login') return next();
    if (!leaseReady) throw fault('MySQL se está recuperando. Se conserva la sesión; las nuevas entradas están bloqueadas.', 'DATABASE_UNAVAILABLE', 503);
    const bot = await engine.config();
    if (req.query.mode && req.query.mode !== bot.mode || req.query.environment && req.query.environment !== bot.mode)
      throw fault('El entorno cambió. Recargue esta vista.', 'ENVIRONMENT_MISMATCH', 409);
    if (engine.contextBusy && req.method !== 'GET') throw fault('Espere a que termine el cambio de entorno.', 'CONTEXT_BUSY', 409);
    next();
  }));

  app.post(
    "/api/login",
    wrap(async (req, res) => {
      const user = await db.User.findOne();
      if (!user) throw fault("Falta completar la instalación local y crear el usuario de acceso.", "APPLICATION_SETUP_REQUIRED", 503);
      if (
        user.email !== String(req.body.username || "").trim() ||
        !(await bcrypt.compare(req.body.password || "", user.passwordHash))
      )
        throw fault(
          "Usuario o contraseña incorrectos.",
          "INVALID_CREDENTIALS",
          401,
        );
      require('./services/session').issue(req,res,user.id,cfg.sessionSecret);
      res.json({ok:true});
    }),
  );
  app.get('/api/session',(req,res)=>res.json({ok:true}));
  app.post('/api/logout',(req,res)=>{require('./services/session').clear(req,res);res.json({ok:true});});
  app.post('/api/session/refresh', wrap(async (req, res) => {
    // Middleware verifies the existing JWT. Transient DB errors are not auth failures.
    require('./services/session').issue(req,res,req.user.id,cfg.sessionSecret);res.json({ok:true});
  }));
  app.get('/api/overview',wrap(async(req,res)=>res.json(await require('./services/dashboard').overview(db,engine,lock.snapshot()))));
  app.get(
    "/health",
    wrap(async (req, res) => {
      if(req.query.detail!=='1') {
        const summary=require('./services/health-summary').healthSummary(engine,{leaseReady,
          runtime:runtimeMetrics.snapshot(db.sequelize.connectionManager?.pool)});
        return res.status(summary.db==='ERROR'?503:200).json(summary);
      }
      const processHealth = { processStartedAt, pid: process.pid, uptimeSeconds: Math.floor(process.uptime()), previousProcessIncident, backend: 'ALIVE',
        reconciliation: engine.reconciliationStatus?.() || null,
        liveAvailability: cfg.liveEnabled ? 'ENABLED' : 'DISABLED_BY_SERVER',
        privateValidation: engine.binance.privateValidation || {state:'NOT_CHECKED'},
        runtime: runtimeMetrics.snapshot(db.sequelize.connectionManager?.pool),
        logging: { backend: { ...logDestination.status }, processIncidents: { ...incidents.status } },
        binance: engine.binance.snapshot?.() || null,
        storage: engine.storageHealth.snapshot(), persistenceWrites: require('./services/record-persistence').metrics,
        databasePersistence: engine.databasePersistence().snapshot() };
      // Included for all health outcomes, including lease loss and DB failure.
      const json = res.json.bind(res);
      res.json = body => json({ ...processHealth, ...body });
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
          decisionPersistence: snapshot.decisionPersistence,
          paperIntegrity: snapshot.paperIntegrity,
          stopReplacements: snapshot.stopReplacements || [],
          ...engine.recoveryStatus(bot, market),
          lastError: snapshot.lastError,
          activeIncident: snapshot.activeIncident || null,
          lastRecoveredIncident: snapshot.lastRecoveredIncident || null,
          engineState: snapshot.engineState,
          lease: lock.snapshot(),
          market,
          lastScan: engine.lastScan,
          lastReconciliation: engine.lastReconciliation,
          accountingState: snapshot.accountingState || (bot.mode === 'PAPER' ? 'PAPER' : null),
          executionState: snapshot.executionState,
          risk: { state: snapshot.capital?.state || 'UNCONFIRMED', lockReason: snapshot.capital?.riskLockReason || null },
          positions: (snapshot.positions || []).map(p => ({ id: p.id, symbol: p.symbol, status: p.status,
            recovery: p.exitState?.recovery || null, remainingQuantity: p.remainingQuantity,
            execution: Object.fromEntries(['orderStatus', 'exposure', 'fillConfirmed', 'protectionsConfirmed',
              'reconciliationPending', 'entryOrderId', 'historicalFillState', 'orderResolutionState',
              'exchangeCurrentlyFlat', 'exchangeFlatConfirmed', 'lastReconciliationAttempt', 'nextRetryAt', 'resolvedAt']
              .map(key => [key, p.thesis?.executionState?.[key] ?? null])
              .concat([['clientOrderId', engine.safeClientOrderId(p.thesis?.executionState?.clientOrderId)]])),
            commissionValuationStatus: p.thesis?.commissionAccounting?.status || null,
            protections: { source: p.exchangeSnapshot?.protectionSource || null,
              slOrderId: p.exchangeSnapshot?.slOrderId || null, tpOrderId: p.exchangeSnapshot?.tpOrderId || null,
              lastSync: p.exchangeSnapshot?.lastSync || null } })),
          positionRecoveryState: snapshot.positions?.some(p => p.exitState?.recovery?.status === 'MANUAL_REVIEW_REQUIRED') ? 'MANUAL_REVIEW_REQUIRED' :
            engine.exits?.recovered?.size ? 'WAITING_FRESH_PRICE' : snapshot.positions?.some(p => p.exitState?.recovery?.status === 'RESUMED') ? 'RESUMED' : 'NOT_REQUIRED',
          lastPositionRecoveryAt: (snapshot.positions || []).map(p => p.exitState?.recovery?.at).filter(Boolean).sort().at(-1) || null,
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
          attributes: [...require('./services/credential-status').credentialFields('binance'), "status", "apiKeyMasked", "verification", "lastVerifiedAt"],
        }),
        tg = await db.TelegramConfiguration.findOne({
          attributes: [...require('./services/credential-status').credentialFields('telegram'), "enabled", "status", "notificationPreferences", "lastVerifiedAt"],
        });
      const transitioning = Boolean(engine.contextBusy || engine.starting || engine.stopping);
      const managedOpenPositions = await db.Position.count({ where: { mode: bot.mode, managedByBot: true, status: active } });
      const editable = bot.state === 'STOPPED' && !transitioning;
      let capitalAvailability=null, capitalAvailabilityError=null;
      if (bot.mode==='LIVE') {
        try {
          const available=await engine.liveCapitalAvailability(bot.settlementAsset);
          const reconciliation=engine.reconciliationStatus(bot), safety=engine.currentLiveSafety(bot);
          if (reconciliation.state!=='CONFIRMED') throw fault(
            ['NOT_REQUIRED','NOT_VERIFIED'].includes(reconciliation.state) ? 'La cuenta LIVE todavía no fue verificada con Binance.' : 'El estado de Binance todavía se está verificando.',
            ['NOT_REQUIRED','NOT_VERIFIED'].includes(reconciliation.state) ? 'LIVE_RECONCILIATION_NOT_VERIFIED' : reconciliation.blocker || 'LIVE_RECONCILIATION_REQUIRED',409);
          if (engine.accountingWarnings?.length || engine.financialError) throw fault(
            engine.financialError?.message || 'El estado financiero todavía se está verificando.',engine.financialError?.code || 'LIVE_ACCOUNTING_INVALID',409);
          if (safety?.state!=='CONFIRMED') throw fault('El estado de ejecución todavía se está verificando.',safety?.blocker || 'LIVE_RECONCILIATION_REQUIRED',409);
          capitalAvailability=available;
        } catch (error) {
          const failure=safeException(error);
          capitalAvailabilityError={code:failure.code || 'LIVE_ACCOUNT_UNAVAILABLE',message:failure.message};
        }
      }
      const reasonCode = transitioning ? 'CONTEXT_BUSY' : bot.state !== 'STOPPED' ? 'ENGINE_MUST_STOP' : null;
      const reason = transitioning ? 'Espere a que termine la transición del motor.' : bot.state === 'PAUSED' ? 'Las entradas están pausadas.' : bot.state !== 'STOPPED' ? `Detenga el motor para editar; está ${bot.state === 'RUNNING' ? 'en marcha' : 'en estado ' + bot.state}.` : null;
      const positionReason = managedOpenPositions ? 'V3 mantiene posiciones propias abiertas. Ciérrelas antes de cambiar el entorno o la moneda.' : null;
      let capitalBaseAccess={eligible:false,reason:null,reasonCode:null};
      if (bot.mode==='LIVE') {
        try {
          if (capitalAvailabilityError) throw fault(capitalAvailabilityError.message,capitalAvailabilityError.code,409);
          await require('./services/accounting').validateCapitalBaseReset(bot,capitalAvailability,await capitalResetSafety(bot));
          capitalBaseAccess={eligible:true,reason:bot.state==='PAUSED' ? 'Las entradas están pausadas. Podés iniciar una nueva medición.' : null,reasonCode:null};
        } catch(error) {
          if(error.status!==409) throw error;
          capitalBaseAccess={eligible:false,reason:error.message,reasonCode:error.code};
        }
      }
      res.json({
        mode: bot.mode,
        state: bot.state,
        engineTransition: engine.starting ? 'STARTING' : engine.stopping ? 'STOPPING' : engine.contextBusy ? 'CONFIGURING' : null,
        liveAvailability: cfg.liveEnabled ? 'ENABLED' : 'DISABLED_BY_SERVER',
        configurationAccess: { editable, reasonCode, reason, managedOpenPositions, canChangeMode: editable && !managedOpenPositions, canChangeSettlement: editable && !managedOpenPositions, contextChangeReason: reason || positionReason },
        capitalBaseAccess: {...capitalBaseAccess,reconciliation:bot.mode==='LIVE' ? engine.reconciliationStatus(bot).state : null},
        capitalAvailability,
        capitalAvailabilityError,
        resetInitialBalanceSupported: true,
        revision: bot.revision,
        settlementAsset: bot.settlementAsset || "USDT",
        configured: Number(bot.policy.allocatedCapital)>0 && (bot.mode==='LIVE'||Number(bot.paperInitialEquity)>0),
        ...(bot.mode === "PAPER" ? { paperBalance: bot.paperBalance, paperInitialEquity: bot.paperInitialEquity } : {}),
        policy: mergePolicy(bot.policy),
        strategyConfiguration: {...require('./services/strategy-policy-update').readiness(bot.policy), values:require('./services/strategy-policy-update').configuration(bot.policy,bot.mode)},
        riskProfiles: require('./services/risk-profiles').presets,
        riskProfileLabels: require('./services/risk-profiles').labels,
        factoryPolicy: require('./services/policy').factoryPolicy(bot.mode),
        policyFields: require('./services/policy-context').fields,
        strategyRsiLimits: require("./services/policy-validation").rsiBounds,
        strategyLimits: require("./services/policy-validation").strategyLimits,
        policyLimits: { ...require('./services/policy-validation').policyLimitsForMode(bot.mode), ...(bot.mode === 'LIVE' ? { allocatedCapital: { min: 0,...(capitalAvailability ? {max:capitalAvailability.maxAssignableCapital} : {}) } } : {}) },
        binance: require('./services/credential-status').credentialView(credential,'binance'),
        telegram: {...require('./services/credential-status').credentialView(tg,'telegram'),chatIdMasked:tg?.chatIdCiphertext?(() => {try {return '••••'+require('./utils/crypto').decrypt({ciphertext:tg.chatIdCiphertext,iv:tg.chatIdIv,tag:tg.chatIdTag}).slice(-4);}catch{return null;}})():null},
        liveAvailable: cfg.liveEnabled,
        privateValidationRequired: !cfg.liveEnabled,
      });
    }),
  );
  app.get('/api/config/shared-strategies-preview',wrap(async(req,res)=>res.json(require('./services/shared-strategy-policy').preview(await engine.config()))));
  app.put(
    "/api/config",
    wrap(async (req, res) => {
      if(req.body.syncSharedStrategies===true)return res.json(await require('./services/shared-strategy-policy').synchronize(engine,req.body));
      if(req.body.updateStrategies===true)return res.json(await require('./services/strategy-policy-update').updateStrategies(engine,req.body));
      if (engine.contextBusy || engine.starting || engine.stopping || engine.closeAll.busy) throw fault('Espere a que termine la operación del motor.', 'CONTEXT_BUSY', 409);
      engine.contextBusy = true;
      try {
      const bot = await engine.config();
      const resetInitialBalance=req.body.resetInitialBalance===true;
      if(!req.body.mode&&!resetInitialBalance)require('./services/strategy-policy-update').assertCurrent(bot.policy);
      require('./services/policy-context').assertRevision(bot,req.body.revision);
      const requestedSettlement = String(
        req.body.settlementAsset || (req.body.mode && req.body.mode !== bot.mode ? bot.environmentPolicies?.[req.body.mode]?.settlementAsset : null) || bot.settlementAsset || "USDT",
      ).toUpperCase();
      if (
        bot.state !== "STOPPED" &&
        (!req.body.mode || req.body.mode===bot.mode) &&
        requestedSettlement !== (bot.settlementAsset || "USDT")
      )
        throw fault(
          "Detenga el bot antes de cambiar la stablecoin.",
          "ENGINE_MUST_STOP_FOR_SETTLEMENT_CHANGE",
          409,
        );
      if (bot.state !== "STOPPED" && !(resetInitialBalance && bot.state==='PAUSED'))
        throw fault(
          "Detenga el motor antes de guardar cambios de autonomía.",
          "ENGINE_MUST_STOP",
          409,
        );
      const nextMode = req.body.mode || bot.mode, modeChanged = nextMode !== bot.mode;
      const previousMode=bot.mode,previousRevision=bot.revision;
      if(modeChanged && (Object.keys(req.body.policy || {}).length || req.body.applyRiskProfile || req.body.settlementAsset || resetInitialBalance))
        throw fault('Cambiar de entorno es una acción separada de editar su configuración o capital.', 'ENVIRONMENT_CHANGE_ONLY',409);
      if ((resetInitialBalance || req.body.capitalBaseMode==='NEW_BASE') &&
          (!resetInitialBalance || req.body.confirmResetInitialBalance!==true))
        throw fault('Confirme explícitamente Resetear saldo inicial.', 'INITIAL_BALANCE_CONFIRMATION_REQUIRED',409);
      if (resetInitialBalance && (req.body.applyRiskProfile || Object.keys(req.body.policy || {}).some(key=>key!=='allocatedCapital')))
        throw fault('Resetear saldo inicial es una acción separada de los demás cambios.', 'INITIAL_BALANCE_RESET_ONLY',409);
      const capitalBaseMode=resetInitialBalance ? 'NEW_BASE' : req.body.capitalBaseMode || 'CONTINUE';
      if (!['CONTINUE','NEW_BASE'].includes(capitalBaseMode)) throw fault('Seleccione cómo conservar el rendimiento.', 'INVALID_CAPITAL_BASE_MODE');
      if (capitalBaseMode==='NEW_BASE' && (nextMode!=='LIVE' || modeChanged || requestedSettlement!==bot.settlementAsset))
        throw fault('Seleccione primero LIVE y su moneda antes de resetear el saldo inicial.', 'CAPITAL_BASE_CONTEXT_REQUIRED',409);
      if (!["PAPER", "LIVE"].includes(nextMode)) throw fault("Modo inválido.");
      const saved = bot.environmentPolicies?.[nextMode];
      require('./services/policy-context').validatePolicyPayload(req.body,modeChanged ? saved?.policy || mergePolicy({}) : mergePolicy(bot.policy),nextMode);
      let policy = require('./services/policy-context').contextPolicy(bot,nextMode,req.body.policy);
      const profiles = require('./services/risk-profiles');
      if (req.body.applyRiskProfile) policy = profiles.applyPreset(policy,req.body.applyRiskProfile);
      if(!modeChanged)policy.riskProfile = profiles.profileName(policy);
      policy=mergePolicy(policy);
      // Selecting an existing STOPPED environment must not convert its policy.
      // Validate financial fields using a pure current strategic preview; persist
      // the original obsolete policy below, still blocked for new entries.
      const obsoleteSelection=modeChanged&&saved?.policy&&!require('./services/strategy-policy-update').readiness(saved.policy).ready;
      const validationPolicy=obsoleteSelection?{...policy,...require('./services/strategy-policy-update').configuration(saved.policy,nextMode),strategyModel:require('./services/scalping').MODEL,strategyRevision:require('./services/live-fees').REVISION}:policy;
      engine.validatePolicy(validationPolicy, { allowUnallocatedCapital: true, mode:nextMode });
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
      const validateModeChange=async transaction=>{
        if(bot.state!=='STOPPED')throw fault('Detenga el motor antes de cambiar de entorno.','ENGINE_MUST_STOP',409);
        const count=await db.Position.count({ where: { mode: bot.mode, managedByBot: true, status: active },transaction });
        if (count)
          throw Object.assign(fault(
            `No se puede cambiar de entorno mientras existen posiciones ${bot.mode} propias abiertas o pendientes.`,
            "MANAGED_POSITION_OPEN",
            409,
          ),{details:{mode:bot.mode,openPositions:count}});
        if (req.body.mode === "LIVE" && req.body.confirmLive !== true)
          throw fault(
            "Confirme el cambio a dinero real.",
            "LIVE_CONFIRMATION_REQUIRED",
          );
      };
      if(modeChanged)await validateModeChange();
      const firstFunding = !modeChanged && nextMode==='PAPER' && !(Number(bot.paperInitialEquity)>0) && Number(policy.allocatedCapital)>0;
      const previousAllocation = Number(bot.policy.allocatedCapital);
      let capitalBaseEvidence=null, allocationEvidence=null;
      if (capitalBaseMode==='NEW_BASE') {
        if (engine.execution?.lock || engine.execution?.closing?.size || engine.manualPositionActions || engine.decisionBusy || engine.scanPromise || engine.databaseBlocked)
          throw fault('Espere a que termine la operación pendiente del motor.', 'CONTEXT_BUSY',409);
        const own=await db.Position.findAll({where:{mode:'LIVE',managedByBot:true}});
        if (own.some(p=>!['CLOSED','ENTRY_FAILED'].includes(p.status) || Number(p.remainingQuantity || 0)!==0))
          throw fault('Resetear saldo inicial requiere no tener posiciones propias ni entradas pendientes.', 'MANAGED_POSITION_OPEN',409);
      }
      if (!modeChanged && nextMode === 'LIVE' && Number(policy.allocatedCapital) > 0) {
        // Validate an allocation edit, never a context selection. Selecting an
        // existing environment does not reconcile, authorize capital or trade;
        // private execution gates remain in start/livePreflight.
        try { await engine.reconcileLive({safetyActions:capitalBaseMode!=='NEW_BASE'}); }
        catch { throw fault('No se pudo consultar Binance. Verifique las credenciales en Preparación LIVE.', 'LIVE_ACCOUNT_UNAVAILABLE', 409); }
        if (Number(policy.allocatedCapital) > 0) {
          const asset = engine.liveAccount?.assets?.find(a => a.asset === nextSettlement);
          allocationEvidence={
            walletBalance:asset?.walletBalance,accountEquity:asset?.accountEquity,accountAvailable:asset?.availableBalance,
            observedAt:engine.liveAccount.updatedAt,settlementAsset:nextSettlement,
          };
          const evidenceAge=Date.now()-new Date(allocationEvidence.observedAt).getTime();
          if (!Number.isFinite(evidenceAge) || evidenceAge<0 || evidenceAge>30000)
            throw fault('Actualice el saldo Binance antes de guardar el capital.', 'LIVE_ACCOUNT_UNAVAILABLE',409);
          const ownPositions=capitalBaseMode==='NEW_BASE' ? [] : await db.Position.findAll({where:{mode:'LIVE',settlementAsset:nextSettlement,managedByBot:true,status:'OPEN_PROTECTED'}});
          validateAllocation(policy.allocatedCapital,allocationEvidence,require('./services/accounting').allocationMargin(ownPositions,nextSettlement));
          if (capitalBaseMode==='NEW_BASE') capitalBaseEvidence=allocationEvidence;
        }
      }
      if (capitalBaseMode==='NEW_BASE' && !capitalBaseEvidence) throw fault('Confirme un capital LIVE positivo.', 'LIVE_ALLOCATION_EXCEEDS_AVAILABLE',409);
      const environmentPolicies = require('./services/policy-context').savedEnvironments(bot,
        obsoleteSelection?structuredClone(saved.policy):policy,nextMode,nextSettlement);
      if (modeChanged) await engine.changeMode();
      await db.sequelize.transaction(async transaction => {
      await bot.reload({transaction,lock:transaction.LOCK.UPDATE});
      require('./services/policy-context').assertRevision(bot,req.body.revision);
      if(bot.state!=='STOPPED'&&!(resetInitialBalance&&bot.state==='PAUSED'))throw fault('El estado operativo cambió.',resetInitialBalance?'CONFIG_CONTEXT_CHANGED':'ENGINE_MUST_STOP',409);
      if(modeChanged){
        if(bot.mode!==previousMode || Number(bot.revision)!==Number(previousRevision))
          throw fault('La configuración cambió. Recargue antes de cambiar de entorno.','CONFIG_CONTEXT_CHANGED',409);
        await validateModeChange(transaction);
      }
      if (capitalBaseMode==='NEW_BASE') {
        await bot.reload({transaction,lock:transaction.LOCK.UPDATE});
        if (!['STOPPED','PAUSED'].includes(bot.state) || req.body.revision==null || Number(req.body.revision)!==Number(bot.revision))
          throw fault('La configuración cambió. Recargue antes de confirmar el saldo inicial.', 'CONFIG_CONTEXT_CHANGED',409);
        const capitalBaseSafety=await capitalResetSafety(bot,true,transaction);
        await require('./services/accounting').validateCapitalBaseReset(bot,capitalBaseEvidence,capitalBaseSafety,transaction);
      }
      await bot.update({
        policy:obsoleteSelection?structuredClone(saved.policy):policy,
        environmentPolicies,
        mode: nextMode,
        settlementAsset: nextSettlement,
        revision: bot.revision + 1,
      }, { transaction });
      if (firstFunding) await initializePaper(bot, Number(policy.allocatedCapital), transaction);
      else if (settlementChanged && !modeChanged) await transferPaperSettlement(bot, previousSettlement, transaction);
      if (capitalBaseMode==='NEW_BASE') await require('./services/accounting').startCapitalBase(bot,capitalBaseEvidence,await capitalResetSafety(bot,true,transaction),transaction);
      if (!firstFunding && !modeChanged && previousAllocation !== Number(policy.allocatedCapital)) await db.Event.create({ mode: bot.mode, type: 'CAPITAL_ALLOCATION_CHANGE', level: 'INFO', message: `Capital asignado actualizado de ${previousAllocation} a ${policy.allocatedCapital} ${nextSettlement}.`, metadata: { mode: bot.mode, settlementAsset: nextSettlement, previousAllocation, allocatedCapital: Number(policy.allocatedCapital), changesPerformance: capitalBaseMode==='NEW_BASE', ...(allocationEvidence?{account:allocationEvidence}: {}) } }, { transaction });
      });
      if (capitalBaseMode==='NEW_BASE') {
        engine.measurementCache = null;
        engine.opportunities?.clear();
        engine.opportunityEpisodeRecords?.clear();
        engine.proDecisionSignatures?.clear();
        engine.proDecisionCounts?.clear();
        engine.journalSlots?.clear();
      }
      if (modeChanged) await engine.changeMode();
      else if (settlementChanged) await engine.changeSettlement(nextSettlement);
      engine.confirmedConfig?.(bot);
      res.json({
        success: true,
        policy:bot.policy,
        mode: bot.mode,
        settlementAsset: bot.settlementAsset,
        configured: Number(bot.policy.allocatedCapital)>0,
        ...(bot.mode === "PAPER" ? { paperBalance: bot.paperBalance, paperInitialEquity: bot.paperInitialEquity } : {}),
      });
      } finally { engine.contextBusy = false; }
    }),
  );
  app.post('/api/config/restore-defaults', wrap(async (req,res) => res.json(await require('./services/restore-defaults').restoreDefaults(engine,req.body))));
  app.get('/api/paper/reset-preview', wrap(async (req, res) => {
    const bot = await engine.config();
    if (bot.mode !== 'PAPER') throw fault('El reset sólo existe en PAPER.', 'PAPER_CONTEXT_REQUIRED', 409);
    const counts = {};
    for (const name of ['Position','Order','Fill','Decision','Opportunity','MarketSnapshot']) counts[name] = await db[name].count({ where: { mode: 'PAPER' } });
    res.json({ counts, openPositions: await db.Position.count({ where: { mode: 'PAPER', status: active } }) });
  }));
  app.post('/api/paper/reset', wrap(async (req, res) => {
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
  async function editBinanceCredentials(write) {
    if(engine.contextBusy || engine.starting || engine.stopping) throw fault('Espere a que termine la operación del motor.','CONTEXT_BUSY',409);
    engine.contextBusy=true;
    try {
    const bot = await engine.config();
    if(bot.state !== 'STOPPED') throw fault('Detenga el motor antes de cambiar credenciales.', 'ENGINE_MUST_STOP', 409);
    if(await db.Position.count({where:{mode:'LIVE',status:active}})) throw fault('Hay exposición LIVE pendiente. Conserve las credenciales para poder gestionarla.', 'LIVE_EXPOSURE_PRESENT', 409);
    if(await db.ExchangeCredential.count()) {
      const [positions,orders]=await Promise.all([binance.positions(),binance.openOrders()]);
      if(positions.some(p=>Math.abs(Number(p.positionAmt))>0)||orders.length) throw fault('Binance registra posiciones u órdenes LIVE. No se cambiarán credenciales.', 'LIVE_EXPOSURE_PRESENT',409);
    }
    await write();binance.client=null;binance.writeClient=null;
    } finally {engine.contextBusy=false;}
  }
  app.delete('/api/binance',wrap(async(req,res)=>{await editBinanceCredentials(()=>db.ExchangeCredential.destroy({where:{}}));res.json({ok:true});}));
  app.delete('/api/telegram',wrap(async(req,res)=>{await db.TelegramConfiguration.destroy({where:{}});res.json({ok:true});}));
  app.put('/api/telegram/preferences',wrap(async(req,res)=>{
    const allowed=['engine','entry','partial','protection','close','risk','incident'];
    if(!req.body || Object.entries(req.body).some(([k,v])=>!allowed.includes(k)||typeof v!=='boolean')) throw fault('Preferencias inválidas.');
    const record=await db.TelegramConfiguration.findOne();if(!record)throw fault('Configure Telegram primero.');
    await record.update({notificationPreferences:{...record.notificationPreferences,...req.body}});res.json({ok:true});
  }));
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
      if (typeof req.body.apiKey !== 'string' || !req.body.apiKey.trim() || typeof req.body.apiSecret !== 'string' || !req.body.apiSecret.trim())
        throw fault("Ingrese API Key y API Secret.");
      await editBinanceCredentials(()=>secrets.saveBinance(req.body.apiKey, req.body.apiSecret));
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
      let result;
      try { result=await binance.privateDiagnostic(bot.settlementAsset || "USDT"); }
      catch(error) { await db.ExchangeCredential.update({status:'ERROR',lastVerifiedAt:new Date(),verification:{errorCode:'CONNECTION_CHECK_FAILED'}},{where:{}});throw error; }
      await db.ExchangeCredential.update({status: "CONNECTED", lastVerifiedAt: new Date(), verification: {canTrade: result.canTrade === true, positionMode: result.positionMode, multiAssetsMargin: result.multiAssetsMargin === true, assets: (result.assets || []).map(x => x.asset), marginModes: [...new Set((result.positions || []).map(x => x.marginMode))]}}, {where: {}});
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
    wrap(async (req, res) => {
      const result=await telegram.send(require('./services/notification-formatters').formatNotification('TEST'),{strict:true});
      if(result.ok)await db.TelegramConfiguration.update({lastVerifiedAt:new Date()},{where:{}});
      res.json(result);
    }),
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
        (await db.Opportunity.findAll({ where: require('./services/measurement').measurementWhere(await require('./services/measurement').measurementContext(await engine.config()), 'Opportunity', req.query.measurement==='all'), order: [["id", "DESC"]], limit: 200 })).map(item=>engine.opportunityView(item)),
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
      const snapshot = await engine.snapshot();
      res.set('X-Financial-As-Of', snapshot.asOf).json(snapshot.positions);
    }),
  );
  app.get(
    "/api/history",
    wrap(async (req, res) => {
      const bot = await engine.config();
      const result = await require('./services/history').historyPage(bot, req.query.page ? req.query : { ...req.query,pageSize: 100 });
      result.rows = result.rows.map(p => ({ ...engine.positionView(p), recordedCloseReason: p.closeReason, closeReason: p.closeReason === 'STOP_LOSS' ? require('./services/exit').stopCloseReason(p) : p.closeReason,
        ...(p.mode === 'PAPER' ? { paperIntegrity: result.paperIntegrity?.affectedPositions.find(item => item.positionId === p.id) || { status: 'NO_RECORDED_GAPS' } } : {}) }));
      res.json(req.query.page ? result : result.rows);
    }),
  );
  app.post('/api/positions/close-all',wrap(async(req,res)=>res.json(await engine.closeAll.run(req.body))));
  app.get('/api/positions/close-all/:requestId',wrap(async(req,res)=>res.json(await engine.closeAll.get(req.params.requestId))));
  app.get('/api/positions/:id', wrap(async (req, res) => {
    const result = await db.sequelize.transaction({ isolationLevel: 'REPEATABLE READ', readOnly: true }, async transaction => {
    const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction });
    // LIVE portfolio displays both account assets. Detail is read-only and
    // stays mode-scoped, including external positions in the other stablecoin.
    const position = await db.Position.findOne({ where: { id: req.params.id, mode: bot.mode, ...(bot.mode === 'PAPER' ? { settlementAsset: bot.settlementAsset, paperGeneration: bot.paperGeneration } : {}) }, transaction });
    if (!position) throw fault('Posición no encontrada.', 'NOT_FOUND', 404);
    const [orders, fills, operationalEvents] = await Promise.all([
      db.Order.findAll({ where: { positionId: position.id, mode: bot.mode }, order: [['createdAt', 'ASC'], ['id', 'ASC']], transaction }),
      db.Fill.findAll({ where: { positionId: position.id, mode: bot.mode }, order: [['executedAt', 'ASC'], ['id', 'ASC']], transaction }),
      db.Event.findAll({
        where: { mode: position.mode, [Op.and]: db.sequelize.where(db.sequelize.json('metadata.positionId'), Number(position.id)) },
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
        transaction,
      }),
    ]);
    let entryContext = null;
    if (position.managedByBot !== false && position.strategy !== 'IMPORTED') {
      const saved = position.thesis || {};
      entryContext = { opportunity: saved.opportunity || null, allocation: saved.allocation || null };
      if (!saved.opportunity) {
        // Only an executed entry snapshot is valid evidence. Never reconstruct
        // entry from today's market or a still-evolving opportunity record.
        const decision = await db.Decision.findOne({ where: { positionId: position.id, mode: position.mode, settlementAsset: position.settlementAsset, status: 'EXECUTED' }, attributes: ['proposal', 'portfolio'], order: [['id', 'ASC']], transaction });
        if (decision) entryContext = { opportunity: decision.proposal, allocation: decision.portfolio?.plan || decision.portfolio?.allocation || null };
      }
    }
    const normalizedCloseReason = position.closeReason === 'STOP_LOSS' ? require('./services/exit').stopCloseReason(position) : position.closeReason;
    const view = { ...engine.positionView(position), recordedCloseReason: position.closeReason, closeReason: normalizedCloseReason };
    const history = require('./services/position-history');
    const audit = history.projectPositionHistory(view, orders, fills, operationalEvents);
    const integrity = await require('./services/paper-integrity').read(db, { mode: position.mode, paperAccountStartedAt: position.openedAt }, [position], transaction);
    return { ...view, ...audit, paperIntegrity: integrity?.affectedPositions[0] || null, asOf:new Date().toISOString(), historicalSize: history.historicalSize(position, orders, fills), entryContext: entryContext ? { ...entryContext, postFillRisk: position.thesis?.postFillRisk || null, initialExecution: position.thesis?.initialExecution || null } : null, Orders: orders, Fills: fills };
    });
    res.json(result);
  }));
  app.get(
    "/api/portfolio",
    wrap(async (req, res) => {
      const snapshot = await engine.snapshot();
      const positions = snapshot.mode === 'LIVE' ? (await db.Position.findAll({ where: { mode: 'LIVE', status: active }, order: [['id', 'DESC']] })).map(p => snapshot.positions.find(view=>view.id===p.id) || { ...engine.positionView(p), asOf:new Date().toISOString() }) : snapshot.positions;
      res.json({
        asOf: snapshot.asOf,
        mode: snapshot.mode,
        settlementAsset: snapshot.settlementAsset,
        capital: snapshot.capital,
        portfolio: snapshot.portfolio,
        positions,
        assets: snapshot.accountAssets,
        finances: snapshot.finances,
        statistics: await reportingStatistics(engine.learning,snapshot),
        costs: snapshot.costs,
        watchlist: snapshot.scan.watchlist,
        systemHealth: snapshot.systemHealth,
      });
    }),
  );
  app.post(
    "/api/positions/:id/paper-review",
    wrap(async(req,res)=>{
      if(engine.contextBusy||engine.stopping||engine.closeAll.busy)throw fault('Espere a que termine la operación del motor.','CONTEXT_BUSY',409);
      engine.manualPositionActions++;
      try {
        const result=await engine.exits.resolvePaperReview(Number(req.params.id),req.body.action,req.body.expectedRecoveryAt,req.user.id,symbol=>{
          const candle=engine.market.books.get(symbol)?.['5m']?.at(-1);
          if(!engine.market.fresh(symbol)||!candle)return null;
          const market=engine.universe.get(symbol);
          return {price:candle.close,at:engine.market.last.get(symbol),executionContext:market?{spreadPct:market.spreadPct,quoteVolume:market.quoteVolume,volatility:market.volatility,source:'LAST_PUBLIC_SCAN'}:null};
        });
        res.json(result);
      } finally {engine.manualPositionActions--;}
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
    if (cfg.shuttingDown && (error.code === 'SHUTTING_DOWN' || error.expectedGuard))
      return shuttingDownResponse(res);
    logger.error(
      { code: error.code || "SERVER_ERROR", message: error.message, validationErrors: error.validationErrors,
        ...(error.code==='LIVE_PREFLIGHT_FAILED' || error.code==='LIVE_ALLOCATION_EXCEEDS_AVAILABLE' ? {details:error.details} : {}),
        ...(error.startGate ? { startGate: error.startGate } : {}) },
      "request failed",
    );
    res
      .status(error.status || 500)
      .json({
        success: false,
        code: error.code || "SERVER_ERROR",
        ...(error.validationErrors ? { validationErrors: error.validationErrors } : {}),
        ...(error.details ? {details:error.details} : {}),
        ...(error.riskLockReason ? { riskLockReason: error.riskLockReason } : {}),
        message: error.status
          ? error.message
          : "No se pudo completar la operación. Revise el diagnóstico.",
      });
  });
  const server = app.listen(cfg.port, () =>
    console.log(
      `Trading Bot V3\nWeb: http://localhost:${server.address().port}`,
    ),
  );
  const shutdown = (reason) => {
    if (shutdownPromise) return shutdownPromise;
    // Set the process-wide gate synchronously, before any cleanup awaits.
    cfg.shuttingDown = true;
    operationalConsole.close();
    logger.warn({ reason }, "shutdown started");
    const watchdog = setTimeout(() => {
      const details = { reason: 'SHUTDOWN_TIMEOUT', trigger: reason, requests, requestTasks: requestTasks.size };
      incidents.record(details); logger.fatal(details, 'shutdown deadline exceeded');
      server.closeAllConnections(); process.exit(1);
    }, 30000);
    // Keep the deadline referenced so an unresolved drain cannot silently exit.
    shutdownPromise = (async () => {
      try {
        const httpClosed = new Promise((resolve, reject) => server.close(error => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error); else resolve();
        }));
        server.closeIdleConnections();
        technicalObservation.close();
        runtimeMetrics.close();
        engine.storageHealth.stop();
        operationalNotifications.stop();
        engine.beginShutdown();
        await httpClosed;
        while (requestTasks.size) await Promise.allSettled([...requestTasks]);
        await leaseChangePromise;
        // Requests already admitted can spawn persistence; drain the engine
        // after those handlers finish, while ownership and DB remain available.
        await engine.shutdown();
        await Promise.allSettled([binance.timeSyncPromise, ...(binance.privateDiagnostics?.values() || [])]);
        await operationalNotifications.queue;
        await events.shutdown?.();
        await lock.stop();
        await db.sequelize.close();
        logger.info("shutdown complete");
        if (logger.flush) await new Promise(resolve => logger.flush(resolve));
      } finally { clearTimeout(watchdog); }
    })();
    return shutdownPromise;
  };
  installProcessHandlers({ target: process, logger, shutdown, exitOnComplete: true, record: incidents.record, context: () => ({
    component: 'PROCESS', asynchronousOperation: connectionDiagnostics.currentContext?.(), processStartedAt, recentConnections: connectionDiagnostics.snapshot(),
    market: engine.market.snapshot(), lastScan: engine.lastScan, lastReconciliation: engine.lastReconciliation,
    lastError: engine.lastError, stopping: engine.stopping, databaseLease: lock.snapshot(),
    financialState: engine.lastFinancialState,
    activeSymbols: [...(engine.tickBusy || [])], executionLocked: engine.execution?.lock,
    closingPositionIds: [...(engine.execution?.closing || [])],
    positionCheckpoints: [...(engine.exits?.checkpoints || [])].map(([positionId, point]) => ({ positionId, ...point })),
  }) });
  return {server, engine, databaseLease:lock, shutdown};
}
const n = (value) => Number(value || 0),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomId = () => require("node:crypto").randomUUID();
if (require.main === module) main().catch(async (error) => {
  incidents.record({ reason: 'STARTUP_FAILED', error: safeException(error), context: { component: 'STARTUP', processStartedAt } });
  logger.fatal(
    { error: safeException(error), recentConnections: connectionDiagnostics.snapshot() },
    "startup failed",
  );
  await db.sequelize.close().catch(() => {});
  process.exitCode = 1;
});
module.exports = main;
