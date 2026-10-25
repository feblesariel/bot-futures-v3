const { randomUUID } = require("node:crypto");
const { Op, where, json } = require("sequelize");
const db = require("../models");
const opportunityLifecycle = require('./opportunity-lifecycle');
const decisionObservation = require('./decision-observability');
const { activeDecisions } = require('./decision-view');
const cfg = require("../config");
const { taskBoundary, safeException } = require('./runtime-safety');
const fatalTask = error => { setImmediate(() => { throw error; }); };
const UniverseService = require("./universe");
const MarketService = require("./market");
const MarketScanner = require("./scanner");
const { classify } = require("./regime");
const { StrategyEngine } = require("./strategies");
const scoring = require("./scoring");
const { mergePolicy, strategyMinScore } = require("./policy");
const { validateRiskPolicy } = require('./policy-validation');
const { AccountingService, positionMetrics } = require("./accounting");
const { projectPositionHistory } = require('./position-history');
const {
  PortfolioRiskEngine,
  correlationDetails,
  positionRisk,
} = require("./portfolio");
const ExecutionService = require("./execution");
const ExitManager = require("./exit");
const LearningEngine = require("./learning");
const { protectiveOrders } = require("./live-orders");
const { isExternal, externalPositionExposure } = require('./external-exposure');
const liveExecutionState = require('./live-execution-state');
const activeStatuses = [
  "PENDING_ENTRY",
  "OPEN_UNPROTECTED",
  "OPEN_PROTECTED",
  "CLOSING",
  "RECONCILING",
  "MANUAL_REVIEW_REQUIRED",
];
const LIVE_AUTO_RECOVERY_REASONS = Object.freeze(['MARKET_WS_STALE']);
function canAutoRecover(mode, reason, component, requested) {
  return requested === true && (mode === 'PAPER' ||
    (mode === 'LIVE' && ((component === 'MARKET_WS' && LIVE_AUTO_RECOVERY_REASONS.includes(reason)) ||
      (component === 'EXECUTION' && ['EXECUTION_STATE_UNKNOWN','BINANCE_TRANSIENT_REJECTION'].includes(reason)) ||
      (component === 'DATABASE' && reason === 'TRANSIENT_DATABASE_ERROR') ||
      (component === 'SCANNER' && reason === 'PUBLIC_REST_UNAVAILABLE') ||
      (['SCANNER','MAINTENANCE','ENGINE','MARKET_WS'].includes(component) && reason === 'TRANSIENT_CONNECTIVITY_ERROR') ||
      (component === 'LIVE_RECONCILIATION' && ['RECONCILIATION_REQUIRED', 'RECONCILIATION_FAILED'].includes(reason)))));
}
// Routine diagnostics cover a full weekly cycle; terminal non-trade outcomes
// cover the monthly review window. Trade/ownership/accounting are never purged.
const retentionDays = { routineDecisions: 7, terminalOutcomes: 30, snapshots: 14, candleCache: 90, operationalEvents: 180 };
const n = (value) => Number(value || 0),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class AutonomousEngine {
  constructor(binance, events, telegram, logger) {
    Object.assign(this, { binance, events, telegram, logger });
    this.universe = new UniverseService(binance);
    this.scanner = new MarketScanner();
    this.disposableRetention=new (require('./disposable-retention'))();
    this.strategies = new StrategyEngine();
    this.portfolio = new PortfolioRiskEngine();
    this.accounting = new AccountingService();
    this.execution = new ExecutionService(
      binance,
      events,
      telegram,
      this.portfolio,
    );
    this.exits = new ExitManager(this.execution, events, (position, closedAt) =>
      this.positionClosed(position, closedAt), {readCandles:args=>this.binance.candles(args),readMarkCandles:args=>this.binance.markCandles(args),
        watchMark:(symbol,callback,onError)=>this.binance.markPriceWs(symbol,callback,onError),
        contractPrice:symbol=>this.market.fresh(symbol)?this.market.books.get(symbol)?.['5m']?.at(-1)?.close:null});
    this.execution.onEntryFilled=position=>this.exits.trackPosition(position);
    this.execution.onEntryProtected=position=>{if(Object.hasOwn(db,'TelemetrySnapshot'))this.telemetry.milestone(position.thesis.opportunity,'ENTRY_FILL',{position,evidence:{fill:Number(position.entryPrice),economics:position.thesis.economicViability}});};
    this.learning = new LearningEngine();
    this.market = new MarketService(
      binance,
      (symbol, candle) => this.onTick(symbol, candle),
      (state, reason, error, details) => this.onMarketStatus(state, reason, error, details),
    );
    this.telemetry=new (require('./prospective-telemetry'))(db,this.market.shadow);
    this.firstMinutes=new (require('./first-minutes').FirstMinutes)(db,(p,seconds)=>{let shadowFlow;try{if(this.market.shadow.enabled&&[60,300].includes(seconds))shadowFlow=this.market.shadow.snapshot(p.symbol);}catch{this.telemetry.failures++;}return {shadowFlow,contract:this.market.fresh(p.symbol)?{price:Number(this.market.books.get(p.symbol)?.['5m']?.at(-1)?.close),eventTime:this.market.eventTimes.get(p.symbol),receivedAt:this.market.accepted.get(p.symbol)}:null,mark:this.exits.markObservation(p.symbol)};});
    this.firstMinutes.context=async()=>this.measurementContext(await this.config());
    if(Object.hasOwn(db,'TelemetrySnapshot'))this.execution.firstMinutes=this.firstMinutes;
    this.features = new Map();
    this.regimes = new Map();
    this.watchRows = [];
    this.watchResidence = new Map();
    this.opportunities = new Map();
    this.entryAdmissions = new Map();
    this.entryAdmissionEpoch = 0;
    binance.entryAdmission = (position, params, intent) => this.prepareEntryAdmission(position, params, intent);
    this.execution.entryAdmission = binance.entryAdmission;
    this.pendingTicks = new Map();
    this.tickScheduler = new (require('./market-work').MarketWork)((symbol,candle)=>this.processTick(symbol,candle), {priority:symbol=>this.managedSymbol(symbol),onOverload:(symbol,reason,error)=>{this.marketProcessingIncident={symbol,reason,at:new Date().toISOString()};this.logger?.warn?.({type:'MARKET_PROCESSING_INCOMPLETE',symbol,reason});if(error)void this.fail(error,'MARKET_PROCESSING').catch(()=>{});}});
    this.tickBusy = new Set();
    this.analysisBusy = new Set();
    this.activityProjection = new (require('./engine-activity'))();
    this.manualPositionActions = 0;
    this.closeAll = new (require('./close-all'))(this);
    this.scanPromise = null;
    this.maintenancePromise = null;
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
    this.cachedLearning = null; this.learningRead = null;
    this.diagnosticSlots = new Map();
    this.journalSlots = new Map();
    this.lastRetentionAt = new Map();
    this.degradation = null;
    this.lastHealthyAt = null;
    this.lastRunningAt = null;
    this.runningSince = null;
    this.lastRecoveryAt = null;
    this.recoveryBusy = false;
    this.stateEpoch = 0;
    this.stateTransitionQueue = Promise.resolve();
    this.databasePersistence();
  }
  databasePersistence() {
    if (!this.dbPersistence) {
      const { DatabasePersistenceHealth } = require('./database-persistence-health');
      this.dbPersistence = new DatabasePersistenceHealth({ onFailure: (error, context, first) => {
        this.entryAdmissions?.clear();
        this.exits?.persistenceInterrupted(error, this.dbPersistence.incident);
        if (first && this.lastConfirmedBot) this.degradation = { reason: 'DATABASE_PERSISTENCE_FAILURE', component: 'DATABASE',
          errorCode: this.dbPersistence.incident.code, since: this.dbPersistence.incident.since,
          mode: this.lastConfirmedBot.mode, settlementAsset: this.lastConfirmedBot.settlementAsset,
          autoRecoverable: false, requiresManualStart: true, infrastructureRecovered: false, positionIds: [] };
        if (this.degradation) { this.degradation.infrastructureRecovered = false; this.degradation.recoveredEventSent = false; }
        if (first && context.rootLogger !== 'DECISION_PERSISTENCE') this.logger?.error?.({ type: 'DB_PERSISTENCE_INCIDENT', ...this.dbPersistence.snapshot(), context,
          error: safeException(error), dbCode: error.original?.code || error.parent?.code || error.code || null,
          sqlState: error.original?.sqlState || error.parent?.sqlState || null }, 'Persistencia bloqueada');
      } });
      if (Object.hasOwn(db, 'sequelize')) db.sequelize.persistenceHealth = this.dbPersistence;
    }
    return this.dbPersistence;
  }
  async recoverDatabasePersistence() {
    const health = this.databasePersistence();
    return health.verify(async (incident, step) => {
      // A committed, idempotent write plus an independent read; SELECT 1 alone
      // cannot establish that the failing write path or its transaction works.
      const event = await db.sequelize.transaction(async transaction => {
        const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
        if (!bot) throw Error('Configuration missing during persistence recovery');
        await bot.update({ state: 'DEGRADED' }, { transaction });
        const key = `${incident.id}:${step}`;
        const verification = randomUUID();
        let row = await db.Event.findOne({ where: { mode: bot.mode, type: 'DB_PERSISTENCE_CHECK', metadata: { key } }, transaction });
        if (!row) row = await db.Event.create({ mode: bot.mode, type: 'DB_PERSISTENCE_CHECK', level: 'INFO',
          message: 'Comprobación durable de persistencia.', metadata: { key, incidentId: incident.id, step, since: incident.since, verification } }, { transaction });
        else await row.update({ metadata: { ...row.metadata, verification } }, { transaction });
        const recorded = await db.Event.findOne({ where: { mode: bot.mode, type: 'DB_PERSISTENCE_INCIDENT', metadata: { incidentId: incident.id } }, transaction });
        if (!recorded) await db.Event.create({ mode: bot.mode, type: 'DB_PERSISTENCE_INCIDENT', level: 'ERROR',
          message: 'Persistencia interrumpida; nuevas entradas bloqueadas.', metadata: { incidentId: incident.id,
            since: incident.since, lastFailureAt: incident.lastFailureAt, code: incident.code, failures: incident.failures } }, { transaction });
        else if (recorded.metadata.lastFailureAt !== incident.lastFailureAt) await recorded.update({ metadata: {
          ...recorded.metadata, lastFailureAt: incident.lastFailureAt, failures: incident.failures } }, { transaction });
        return row;
      });
      const durable = await db.Event.findByPk(event.id);
      if (durable?.metadata?.key !== event.metadata.key || durable?.metadata?.verification !== event.metadata.verification)
        throw Object.assign(Error('Persistence readback failed'), { code: 'DATABASE_UNAVAILABLE' });
    }, async incident => {
      await Promise.allSettled([...(this.observationJobs || []), ...(this.opportunityWrites?.values() || []), ...(this.opportunityPersistence?.values() || [])]);
      const bot = await this.config();
      if (bot.mode === 'PAPER') {
        await this.execution.recoverPaperPending();
        const recovered = await db.Position.findAll({ where: { mode: 'PAPER', settlementAsset: bot.settlementAsset, status: 'OPEN_PROTECTED', managedByBot: true } });
        for (const position of recovered) {
          this.exits.trackPosition?.(position);
          const observedAt = Date.parse(position.exitState?.lastObservedAt || position.openedAt);
          if (Date.now() - observedAt > cfg.staleMs && !this.exits.persistenceFailures?.has(position.id))
            this.exits.persistenceInterrupted(null, incident, [position]);
        }
      }
      if (!await this.exits.reconcilePersistence(this.market)) return false;
      await this.exits.flushAll();
      const positions = await db.Position.findAll({ where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: activeStatuses } });
      if (positions.some(p => ['PENDING_ENTRY','OPEN_UNPROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED'].includes(p.status) || p.exitState?.recovery?.status === 'MANUAL_REVIEW_REQUIRED')) return false;
      if (bot.mode === 'LIVE') {
        await this.reconcileLive();
        if (!(await this.canResumeLiveSafely(this.policy(bot))).ready) return false;
      }
      // The durable records are authoritative. No failed transition/fill is
      // replayed from memory; re-entry still requires the normal manual START.
      this.opportunities?.clear(); this.entryAdmissions?.clear();
      this.persistenceHealth().reconcileDatabase();
      await db.sequelize.transaction(async transaction => {
        await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
        const existing = await db.Event.findOne({ where: { mode: bot.mode, type: 'DB_PERSISTENCE_RECOVERED', metadata: { incidentId: incident.id } }, transaction });
        if (!existing) await db.Event.create({ mode: bot.mode, type: 'DB_PERSISTENCE_RECOVERED', level: 'INFO',
          message: 'Persistencia y gestión conciliadas; nuevas entradas requieren START manual.',
          metadata: { incidentId: incident.id, since: incident.since, lastFailureAt: incident.lastFailureAt,
            proofs: incident.proofs, requiresManualStart: true } }, { transaction });
      });
      return true;
    });
  }
  async restoreDatabasePersistence(bot) {
    const incident = await db.Event.findOne({ where: { mode: bot.mode, type: 'DB_PERSISTENCE_INCIDENT' }, order: [['id','DESC']] });
    let evidence = incident?.metadata;
    const error = await db.Event.findOne({ where: { mode: bot.mode, type: 'ENGINE_ERROR' }, order: [['id','DESC']] });
    if (!evidence || error?.id > incident.id) {
      const code = error?.metadata?.error?.code || error?.metadata?.code;
      if (require('./database-persistence-health').databaseError({ code })) evidence = { incidentId: `legacy-${error.id}`, since: new Date(error.createdAt).toISOString(),
        lastFailureAt: new Date(error.createdAt).toISOString(), code };
      else if (!evidence) return false;
    }
    const recovered = await db.Event.findOne({ where: { mode: bot.mode, type: 'DB_PERSISTENCE_RECOVERED', metadata: { incidentId: evidence.incidentId } } });
    // A fresh process must demonstrate writes with its new pool as well. Reuse
    // the incident/check identities and update their verification nonce.
    if (recovered && this.databasePersistence().incident?.id === evidence.incidentId && !this.databasePersistence().blocked) return false;
    this.databasePersistence().restore({ ...evidence, id: evidence.incidentId });
    this.degradation = { reason: 'DATABASE_PERSISTENCE_FAILURE', component: 'DATABASE', since: evidence.since,
      errorCode: evidence.code, mode: bot.mode, settlementAsset: bot.settlementAsset,
      autoRecoverable: false, requiresManualStart: true, infrastructureRecovered: false, positionIds: [] };
    await bot.update({ state: 'DEGRADED' });
    return true;
  }
  async config() {
    return this.confirmedConfig(await db.Configuration.findOne({ where: { singletonKey: 1 } }));
  }
  confirmedConfig(bot) {
    if (!bot || !['PAPER','LIVE'].includes(bot.mode) || !['USDT','USDC'].includes(bot.settlementAsset) ||
        !['allocatedCapital','riskProfile','maxRiskPerTradePct'].every(key =>
          Object.hasOwn(bot.policy || {}, key) && bot.policy[key] != null))
      throw Object.assign(Error('Configuración pendiente de verificación. No se habilita la edición hasta confirmar los valores persistidos.'),
        {code:'CONFIGURATION_UNVERIFIED',status:409});
    this.lastConfirmedBot = { mode: bot.mode, settlementAsset: bot.settlementAsset };
    this.analysisBot = bot;
    return bot;
  }
  policy(bot) {
    if(this.policyCache?.source===bot.policy&&this.policyCache.mode===bot.mode&&this.policyCache.asset===bot.settlementAsset&&this.policyCache.revision===bot.revision)return this.policyCache.value;
    const value=mergePolicy({...bot.policy,settlementAsset:bot.settlementAsset||'USDT'});
    this.policyCache={source:bot.policy,mode:bot.mode,asset:bot.settlementAsset,revision:bot.revision,value};
    if(this.strategies)this.strategies.normalizedPolicy=value;
    return value;
  }
  async learningStatistics(bot, policy) {
    const key = JSON.stringify([bot.mode, bot.settlementAsset, bot.paperGeneration, bot.revision, policy.policyFingerprint, policy.minimumSampleSize, policy.learningWindowTrades, policy.learningHalfLifeDays]);
    if (this.cachedLearning?.key === key && Date.now() - this.cachedLearning.at <= 300000) return this.cachedLearning;
    if (this.learningRead?.key === key) return this.learningRead.promise;
    const promise = (async()=>{
      const context=await this.measurementContext(bot);
      const stats = await this.learning.stats(policy.minimumSampleSize, { ...policy, mode: bot.mode, accountingPeriod:context.accountingPeriod });
      const result={key,at:Date.now(),stats};
      if(this.learningRead?.promise===promise)this.cachedLearning=result;
      return result;
    })();
    this.learningRead={key,promise};
    try{return await promise;}finally{if(this.learningRead?.promise===promise)this.learningRead=null;}
  }
  async clearContext() {
    this.stopping = true;
    clearInterval(this.scanTimer); this.scanTimer = null;
    this.market.stop(); this.pendingTicks.clear();
    await Promise.allSettled([this.scanPromise, this.decidePromise, this.maintenancePromise, this.marketDegradePromise]);
    await this.tickScheduler?.idle();
    await Promise.allSettled([...(this.exits.breakEvenJobs||[]),...(this.exits.markQueues?.values()||[])]);
    while (this.decisionBusy || this.tickBusy.size || this.manualPositionActions || this.execution.lock || this.execution.closing.size) await wait(25);
    await this.firstMinutesShutdownJob;
    await this.telemetry?.flushing;
    await this.execution.paperAccountingQueue;
    await this.exits.flushAll();
    this.observePendingReset('ENGINE_CONTEXT_RESET', 'El contexto del motor se reinició.');
    await Promise.allSettled([...(this.observationJobs || [])]);
    await Promise.allSettled([...this.opportunityPersistence?.values() || [], ...this.opportunityWrites?.values() || [], ...this.proDecisionWrites?.values() || []]);
    for (const name of ['opportunityEpisodeRecords', 'opportunityPersistence', 'opportunityWrites', 'proDecisionWrites', 'proDecisionSignatures', 'proDecisionCounts', 'opportunityHandoffs']) this[name]?.clear();
    this.market.books.clear(); this.market.frameUpdated.clear(); this.market.initialized = false;
    this.universe.clear(); this.watchRows = []; this.watchResidence.clear();
    this.features.clear(); this.regimes.clear(); this.opportunities.clear();
    this.strategies.reset();this.restoredEpisodeSymbols?.clear();this.marketProcessingIncident=null;this.activeEpisodeCache=null;this.opportunityRecordCache?.clear();this.evaluatedSymbols?.clear();this.positionIndexReady=false;
    this.exits.checkpoints?.clear(); this.exits.observedPositions?.clear(); this.cachedLearning = null; this.learningRead = null; this.lastScan = null;
    this.healthPositions=null;if(this.portfolio)this.portfolio.lastObservation=null;
    this.diagnosticSlots.clear(); this.journalSlots.clear();
    this.cycleId = null; this.lastError = null; this.marketRecoveryPending = false;
    this.lastReconciliation = null; this.liveAccount = null;
    this.accountingWarnings = []; this.executionIncidents = [];
    this.stopping = Boolean(this.shuttingDown);
  }
  async changeMode() {
    await this.clearContext();
    await this.restoreCooldowns();
  }
  async changeSettlement(asset) {
    this.market.stop();
    this.universe.clear();
    this.watchRows = [];
    this.watchResidence.clear();
    this.features.clear();
    this.regimes.clear();
    this.opportunities.clear();
    this.observePendingReset('SETTLEMENT_CHANGED', 'Cambió el universo de contratos de la moneda.');
    this.strategies.invalidate();
    await this.invalidateOpportunities({ mode: (await this.config()).mode }, 'SETTLEMENT_CHANGED', 'Cambió el universo de contratos de la moneda.');
    await this.scan(true);
    await this.events.add(
      "SETTLEMENT_CHANGED",
      `Universo reconstruido para contratos ${asset}.`,
      "INFO",
    );
  }
  async initialize() {
    const bot = await this.config();
    if (bot.state !== "STOPPED") await this.setState('STOPPED', 'Proceso reiniciado; entradas requieren START.', { reason: 'PROCESS_RESTART', component: 'PROCESS' });
    await this.restoreDatabasePersistence(bot);
    // Recover external exposure before publishing the first LIVE dashboard,
    // not only at the first periodic reconciliation. Entry remains disabled;
    // confirmed owned exposure without a hard stop may require a safety close.
    if (bot.mode === 'LIVE' && await db.ExchangeCredential.count()) {
      try { await this.reconcileLive(); }
      catch (error) {
        this.lastError = error.message;
        await this.events.add('LIVE_RECOVERY_ERROR', 'No se pudo evaluar la cuenta LIVE al recuperar el estado. ' + error.message, 'ERROR');
      }
    }
    if(bot.mode==='PAPER' && !this.databasePersistence().blocked)await this.execution?.recoverPaperPending?.();
    const paper = await db.Position.findAll({
      where: { mode: bot.mode, settlementAsset: bot.settlementAsset, managedByBot: true, status: "OPEN_PROTECTED" },
    });
    await this.restoreCooldowns();
    const watched = await this.marketSubscriptionSymbols(bot, paper, []);
    this.exits.restorePaper(paper);
    if(Object.hasOwn(db,'TelemetrySnapshot')){for(const p of paper)this.firstMinutes.enqueue(p);this.firstMinutes.start();}
    if (watched.length) {
      try {
        // Metadata is an explicit recovery dependency, not an error to swallow
        // and misreport as an unknown contract when opening recovered streams.
        if (typeof this.binance.ensureExchangeInfo === 'function') await this.binance.ensureExchangeInfo();
        else if (typeof this.binance.exchange === 'function') await this.binance.exchange(watched[0]);
        // Validate recovered stream identifiers against the official metadata
        // already fetched above, before opening either mark or candle sockets.
        for(const position of paper)this.exits.trackPosition?.(position);
        if (this.databasePersistence().blocked) this.exits.persistenceInterrupted(null, this.databasePersistence().incident);
        await this.market.watch(watched);
        await this.events.add(
          `${bot.mode}_RECOVERED`,
          `${paper.length} posiciones ${bot.mode} recuperadas.`,
        );
      } catch (error) {
        this.lastError = error.message;
        await this.events.add(`${bot.mode}_RECOVERY_ERROR`, error.message, "ERROR");
      }
    }
    clearInterval(this.reconcileTimer);
    this.reconcileTimer = setInterval(
      () => this.runBackgroundTask(() => this.maintenance(), error => this.fail(error, 'MAINTENANCE')),
      cfg.reconcileMs,
    );
  }
  async restoreCooldowns() {
    const bot=await this.config();
    const rows = await db.Position.findAll({
      where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: "CLOSED" },
      order: [["closedAt", "DESC"]],
      limit: 500,
    });
    const seen = new Set();
    for (const row of rows) {
      if (seen.has(row.symbol)) continue;
      seen.add(row.symbol);
      const minutes = row.policySnapshot?.strategyRevision===require('./live-fees').REVISION
        ? Number(row.policySnapshot.strategyPolicies.MEAN_REVERSION.cooldownMinutes) : require('./symbol-cooldown').cooldownMinutes(row, bot.policy);
      this.strategies.setCooldown(row.symbol, row.closedAt, minutes);
    }
  }
  async positionClosed(position, closedAt) {
    if(this.healthPositions)this.healthPositions.positions=this.healthPositions.positions.filter(p=>p.id!==position.id);
    this.exits.checkpoints.delete(position.id);
    this.exits.releasePosition?.(position);
    this.cachedLearning = null; this.learningRead = null;
    this.strategies.context(position.symbol).releasePosition();
    this.strategies.pullbackTrace.states.delete(position.symbol);
    const minutes = position.policySnapshot?.strategyRevision===require('./live-fees').REVISION
      ? Number(position.policySnapshot.strategyPolicies.MEAN_REVERSION.cooldownMinutes) : require('./symbol-cooldown').cooldownMinutes(position);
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
      if (outcome.strategy !== "MEAN_REVERSION") continue;
      this.rsiObservationKeys ||= new Map();
      const emit = async (type, candidate, message, level) => {
        const key = `${candidate.candidateId}:${type}:${type === 'RSI_EXTREME_UPDATED' ? candidate.extremeUpdatedAt : candidate.enteredAt}`;
        const previous = this.rsiObservationKeys.get(symbol) || {};
        if (previous[type] === key) return;
        await this.events.add(type, message, level, {
          symbol, strategy: 'MEAN_REVERSION', ...candidate,
          extremeAt: candidate.enteredAt, extremeRsi: candidate.extremeValue,
          timestamp: new Date().toISOString(),
          policySnapshot: opportunityLifecycle.policyEvidence(policy, 'MEAN_REVERSION'),
        });
        this.rsiObservationKeys.set(symbol, { ...previous, [type]: key });
      };
      if (transition?.reason === "ZONE_ENTRY" && outcome.armed) {
        const side = outcome.armed.direction;
        await emit('RSI_EXTREME_ARMED', outcome.armed, `${symbol}: candidato ${side} por entrada a zona RSI.`, 'WARN');
      }
      if (outcome.extremeUpdated) await emit('RSI_EXTREME_UPDATED', outcome.extremeUpdated, `${symbol}: extremo RSI actualizado.`, 'INFO');
      if (transition?.reason === "EXTREME_EXPIRED" && outcome.expired) {
        await this.events.add(
          "RSI_EXTREME_EXPIRED",
          `${symbol}: candidato RSI vencido; esperando reset de zona.`,
          "INFO",
          { symbol, ...outcome.expired },
        );
      }
      // Optional, compact evidence: at most four changed observations per
      // candidate (or one no-candidate observation per closed 5m slot).
      if(outcome.strategyState){
        this.rsiDiagnosticKeys ||= new Map();
        const state=outcome.strategyState,period=state.candidateId||Math.floor(Date.now()/300000),previous=this.rsiDiagnosticKeys.get(symbol),key=JSON.stringify([period,state.status,outcome.reason]);
        const count=previous?.period===period?previous.count:0;
        this.rsiDiagnosticPending ||= new Set();
        if(previous?.key!==key&&count<4&&this.rsiDiagnosticPending.size<2){
          this.rsiDiagnosticKeys.set(symbol,{key,period,count:count+1});
          if(this.rsiDiagnosticKeys.size>100)this.rsiDiagnosticKeys.delete(this.rsiDiagnosticKeys.keys().next().value);
          try{const job=Promise.resolve(this.events.add('MR_CANDIDATE_DIAGNOSTIC',`${symbol}: ${outcome.reason||outcome.status}`,'INFO',{symbol,strategy:'MEAN_REVERSION',reason:outcome.reason||outcome.status,...state,blockers:outcome.viabilityEvidence?.earlyEconomics,observedAt:new Date().toISOString()})).catch(()=>{}).finally(()=>this.rsiDiagnosticPending.delete(job));this.rsiDiagnosticPending.add(job);}catch{}
        }
      }
    }
  }
  async setState(value, message, metadata = {}) {
    // Invalidate in-flight admission before the queued DB transition can await.
    if (value !== 'RUNNING') this.entryAdmissionEpoch=(this.entryAdmissionEpoch||0)+1;
    const task = (this.stateTransitionQueue || Promise.resolve()).then(() => this.transitionState(value, message, metadata));
    this.stateTransitionQueue = task.catch(() => {});
    return task;
  }
  async transitionState(value, message, metadata = {}) {
    const bot = await this.config();
    const from = bot.state;
    if(metadata.expectedEpoch!=null && metadata.expectedEpoch!==this.stateEpoch)return;
    const requestedAutoRecovery = canAutoRecover(bot.mode, metadata.reason, metadata.component, metadata.autoRecoverable) &&
      (bot.mode !== 'LIVE' || !metadata.code ||
        (metadata.reason === 'RECONCILIATION_FAILED' && metadata.component === 'LIVE_RECONCILIATION' &&
          ['BINANCE_RATE_LIMIT','BINANCE_READ_ERROR','ETIMEDOUT','ECONNABORTED','ECONNRESET','EAI_AGAIN','ECONNREFUSED',
            'ENOTFOUND','ENETUNREACH','-1000','-1001','-1007','-1008','LIVE_ORPHAN_PROTECTION_PENDING'].includes(String(metadata.code))) ||
        (metadata.reason === 'TRANSIENT_DATABASE_ERROR' && ['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT','1213','1205'].includes(String(metadata.code))) ||
        (['PUBLIC_REST_UNAVAILABLE','TRANSIENT_CONNECTIVITY_ERROR'].includes(metadata.reason) &&
          ['ECONNRESET','ETIMEDOUT','ECONNABORTED','ENOTFOUND','EAI_AGAIN','ENETUNREACH','ECONNREFUSED','BINANCE_RATE_LIMIT','BINANCE_PUBLIC_ERROR'].includes(String(metadata.code))) ||
        (metadata.reason === 'BINANCE_TRANSIENT_REJECTION' && metadata.component === 'EXECUTION' &&
          metadata.code === 'BINANCE_ORDER_REJECTED' && metadata.positionIds?.length > 0) ||
        (metadata.reason === 'EXECUTION_STATE_UNKNOWN' && ['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN'].includes(metadata.code) && metadata.positionIds?.length > 0));
    const continuingReconciliation = from === 'RECONCILING' && value === 'DEGRADED' &&
      metadata.expectedIncident === this.degradation && this.degradation?.component === 'LIVE_RECONCILIATION' &&
      metadata.reason === this.degradation.reason && requestedAutoRecovery === Boolean(this.degradation.autoRecoverable);
    const autoRecoverable = requestedAutoRecovery && (bot.mode !== 'LIVE' || continuingReconciliation ||
      (from === 'RUNNING' && ['DEGRADED', 'RECONCILING'].includes(value)));
    const escalating = from === 'DEGRADED' && value === 'DEGRADED' && metadata.replaceAutoIncident &&
      this.degradation?.autoRecoverable && !requestedAutoRecovery;
    if (from === value && !escalating) return;
    if (metadata.expectedFrom && from !== metadata.expectedFrom && !escalating) return;
    if (metadata.expectedIncident && this.degradation !== metadata.expectedIncident) return;
    if (metadata.expectedExecutionRevision != null && metadata.expectedExecutionRevision !== (this.execution.revision||0)) return;
    if (metadata.reason === 'AUTO_RECOVERY' && metadata.expectedIncident &&
        (!this.recoveryReady(bot, metadata.expectedIncident, metadata.recoveryPositions || []) ||
         (bot.mode === 'LIVE' && this.liveRecoveryBlocker(metadata.recoveryPositions || [], true)))) return;
    if (value === 'RUNNING' && cfg.databaseLeaseReady !== true)
      throw Object.assign(Error('Ownership de DB perdido durante transición a RUNNING.'), { code: 'DATABASE_LEASE_LOST' });
    await bot.update({ state: value });
    this.stateEpoch++;
    const now = new Date();
    if (['STOPPED', 'STARTING', 'PAUSED'].includes(value)) this.runningSince = null;
    if (value === 'RUNNING') {
      this.runningSince ||= now;
      this.lastRunningAt = now;
      this.lastHealthyAt = now;
      if (this.degradation) this.lastRecoveryAt = now;
      this.degradation = null;
      if (metadata.reason === 'AUTO_RECOVERY') {
        this.lastResolvedExecutionRevision=this.execution.revision||0;
        this.marketRecoveryPending = false;
        this.lastError = null;
      }
    } else if ((value === 'DEGRADED' || value === 'RECONCILING') && !continuingReconciliation) {
      this.degradation = {
        reason: metadata.reason || metadata.code || (value === 'RECONCILING' ? 'RECONCILIATION_REQUIRED' : 'UNKNOWN_ENGINE_FAILURE'),
        component: metadata.component || 'ENGINE', since: now,
        errorCode: metadata.code || null,
        autoRecoverable,
        requiresManualStart: !autoRecoverable,
        infrastructureRecovered: false,
        mode: bot.mode, settlementAsset: bot.settlementAsset,
        positionIds: metadata.positionIds || [],
      };
    } else if (value === 'STOPPED' || value === 'PAUSED') this.degradation = null;
    await this.events.add(escalating ? 'ENGINE_DEGRADATION_ESCALATED' : 'ENGINE_STATE_CHANGED', `${from} -> ${value}`, 'INFO', {
      mode: bot.mode, settlementAsset: bot.settlementAsset,
      notificationContext: { policy: this.policy(bot), analyzedMarkets: this.lastAnalyzedCount, activeWatch: this.watchRows?.length },
      from, to: value, reason: metadata.reason || this.degradation?.reason || value,
      component: metadata.component || this.degradation?.component || 'ENGINE',
      errorCode: metadata.code || null,
      autoRecoverable: this.degradation?.autoRecoverable || false,
      requiresManualStart: this.degradation?.requiresManualStart || false,
      ...(metadata.entryRisk ? { infrastructureRecovered: true, entryRisk: metadata.entryRisk } : {}),
    });
    const { recoveryPositions, ...eventMetadata } = metadata;
    await this.events.add(`ENGINE_${value}`, message, 'INFO', eventMetadata);
  }
  async degrade(reason, component, errorCode = null, autoRecoverable = false, message = reason, positionIds = [], expectedEpoch) {
    await this.setState('DEGRADED', message, { reason, component, code: errorCode, autoRecoverable, positionIds,
      expectedFrom: 'RUNNING', replaceAutoIncident: true,expectedEpoch });
  }
  async onLeaseChange(ready, code) {
    this.databaseBlocked = !ready;
    if (!ready) {
      this.leaseLossPending = true;
      this.marketRecoveryPending = false;
      if (this.degradation && this.degradation.reason !== 'LEASE_LOST') {
        this.degradation = { ...this.degradation, reason: 'LEASE_LOST', component: 'DATABASE_LEASE', errorCode: code,
          autoRecoverable: false, requiresManualStart: true, infrastructureRecovered: false };
        await this.events.add('LEASE_LOST', 'Ownership perdido durante DEGRADED; entradas requieren START.', 'ERROR', { reason: 'LEASE_LOST', code });
      } else await this.degrade('LEASE_LOST', 'DATABASE_LEASE', code, false);
    } else if (this.leaseLossPending) {
      this.leaseLossPending = false;
      if (!this.degradation) await this.degrade('LEASE_LOST', 'DATABASE_LEASE', code, false);
      if (this.degradation?.reason === 'LEASE_LOST') {
        this.degradation.infrastructureRecovered = true;
        await this.events.add('LEASE_RECOVERED', 'Lease recuperado; START manual requerido.', 'WARN', { reason: 'LEASE_LOST' });
      }
    }
  }
  recoveryStatus(bot, market = this.market.snapshot()) {
    const warningCode=this.accountingWarnings?.some(item=>item.valuationStatus==='FILL_UNKNOWN')?'BINANCE_FILL_UNKNOWN':'COMMISSION_VALUATION_PENDING';
    const d = this.degradation || (this.unresolvedExecutionOrders?.length ? {reason:'EXECUTION_STATE_UNKNOWN',component:'EXECUTION',errorCode:'ORDER_UNCERTAIN',requiresManualStart:true,since:this.lastReconciliation} : warningCode==='BINANCE_FILL_UNKNOWN' ? {reason:warningCode,component:'ACCOUNTING',errorCode:warningCode,requiresManualStart:true,since:this.lastReconciliation} : null);
    const reconciliation=this.reconciliationStatus(bot),errorCode=d?.errorCode || this.financialError?.code || reconciliation.lastError?.code;
    const fresh = market.globalFresh ?? (market.state === 'CONNECTED' && market.watched.length > 0 &&
      market.watched.every(symbol => this.market.fresh(symbol) && this.market.features(symbol)));
    const effectiveReason = d?.reason || (bot.state === 'DEGRADED' ? 'UNKNOWN_PREVIOUS_INCIDENT' : bot.state === 'RUNNING' && !fresh ? 'MARKET_WS_STALE' : null);
    return {
      reconciliation,
      startup: this.startAttempt ? { ...this.startAttempt } : null,
      currentSafety: this.currentLiveSafety(bot),
      recoveryTimers: { scanTimerReady: Boolean(this.scanTimer), reconciliationTimerReady: Boolean(this.reconcileTimer),
        lastScanAt: this.lastScan || null, activeWatchCount: this.watchRows?.length || 0, scope: 'RUNNING_SESSION' },
      degradedReason: effectiveReason,
      degradedSince: d?.since || (bot.state === 'DEGRADED' ? bot.updatedAt : null),
      degradedComponent: d?.component || null,
      infrastructureRecovered: d?.infrastructureRecovered || Boolean(!d && bot.state === 'RUNNING' &&
        this.lastRecoveryAt && fresh && cfg.databaseLeaseReady === true),
      recoveryState: d?.requiresManualStart && d.infrastructureRecovered ? 'RECOVERED_WAITING_FOR_MANUAL_START' :
        d?.autoRecoverable ? 'AUTO_RECOVERY_PENDING' : d ? 'WAITING_FOR_MANUAL_START' : null,
      requiresManualStart: d ? d.requiresManualStart : bot.state === 'DEGRADED',
      manualStartReason: d?.requiresManualStart ? d.reason : bot.state === 'DEGRADED' && !d ? 'UNKNOWN_PREVIOUS_INCIDENT' : null,
      recoveryPending: Boolean(d?.autoRecoverable && !d.infrastructureRecovered),
      recoveryBlocker: d?.recoveryBlocker || null,
      retryAfterMs: market.retryAfterMs || 0,
      leaseStatus: cfg.databaseLeaseReady === true ? 'HELD' : 'LOST',
      ownershipStatus: cfg.databaseLeaseReady === true ? 'CONFIRMED' : 'UNCONFIRMED',
      marketState: market.state, marketFresh: fresh,
      databaseState: cfg.databaseLeaseReady === true ? 'CONNECTED' : 'DEGRADED',
      accountingState: this.accountingWarnings?.length ? warningCode==='BINANCE_FILL_UNKNOWN'?'FILL_UNKNOWN':'PARTIALLY_VALUED' : this.financialError ? 'UNCONFIRMED' : 'CONFIRMED',
      accountingWarnings: this.accountingWarnings || [],
      executionState: this.unresolvedExecutionOrders?.length || this.executionIncidents?.some(item=>item.reconciliationPending || ['UNKNOWN','UNPROTECTED'].includes(item.exposure)) ? 'RECONCILIATION_REQUIRED' : d?.component==='EXECUTION' && !d.infrastructureRecovered ? 'FAILED' : 'CONFIRMED',
      executionIncidents: [...(this.executionIncidents || []), ...(this.unresolvedExecutionOrders || []).map(liveExecutionState.incident)],
      lastHealthyAt: this.lastHealthyAt, lastRunningAt: this.lastRunningAt,
      lastRecoveryAt: this.lastRecoveryAt,
      lastError: this.lastError && d?.reason !== 'START_FAILED' ? { code: /^[A-Za-z0-9_-]{1,64}$/.test(String(errorCode || '')) ? errorCode : null,
        message: ['COMMISSION_VALUATION_PENDING','COMMISSION_CONVERSION_REQUIRED'].includes(errorCode) ? require('./commissions').pendingMessage : errorCode==='BINANCE_FILL_UNKNOWN'?'Binance confirmó una orden pero aún faltan fills por verificar en userTrades. Nuevas entradas bloqueadas.':d?.reason || this.financialError?.message || safeException(this.lastError).message } : this.financialError ? {code:this.financialError.code,message:this.financialError.message} : null,
    };
  }
  incidentStatus(bot, health, events, positions, recovery) {
    const timestamp = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;
    const incidents = (events || []).filter(e=>e.type==='ENGINE_ERROR').map(event=>{
      const metadata=event.metadata||{}, code=metadata.error?.code||metadata.code||null;
      const affected=(metadata.positionIds||[]).map(id=>(positions||[]).find(p=>Number(p.id)===Number(id)));
      const failure=affected.find(p=>p?.thesis?.executionFailure?.code===code)?.thesis.executionFailure;
      const occurredAt=timestamp(failure?.at)||timestamp(metadata.at)||timestamp(event.createdAt);
      const descriptor={eventId:event.id,code,component:metadata.component||'ENGINE',message:event.message,occurredAt,positionIds:metadata.positionIds||[]};
      const confirmedClose=affected.length>0 && affected.every(p=>p?.status==='CLOSED' && Number(p.remainingQuantity)===0 &&
        p.thesis?.executionState?.exchangeFlatConfirmed===true && p.thesis.executionState.orderResolutionState==='CLOSE_CONFIRMED' &&
        p.thesis?.commissionAccounting?.status==='VALUED' && occurredAt && Date.parse(p.thesis.executionState.resolvedAt)>=Date.parse(occurredAt));
      const resumedAt=[this.lastRecoveryAt,this.lastRunningAt].filter(at=>at && new Date(at).getTime()>Date.parse(occurredAt)).sort((a,b)=>new Date(b)-new Date(a))[0];
      const resumed=health==='HEALTHY' && bot.state==='RUNNING' && !recovery.degradedReason &&
        recovery.executionState==='CONFIRMED' && !recovery.accountingWarnings?.length && recovery.marketFresh &&
        (bot.mode!=='LIVE'||recovery.currentSafety?.state==='CONFIRMED') && resumedAt;
      const resolved=code==='REJECTED_POST_FILL_RISK' ? confirmedClose : resumed;
      // A pre-entry liquidity rejection without exposure is historical after
      // restart when no current failure corroborates it. STOPPED is not proof
      // of an active execution incident; retain the original Event for audit.
      const historical=code==='REJECTED_EXECUTION_LIQUIDITY' && !descriptor.positionIds.length &&
        !recovery.lastError && !recovery.degradedReason && recovery.executionState==='CONFIRMED';
      const recoveredAt=confirmedClose ? new Date(Math.max(...affected.map(p=>Date.parse(p.thesis.executionState.resolvedAt)))).toISOString() : resumedAt;
      return {...descriptor,state:resolved?'RECOVERED':historical?'HISTORICAL':'ACTIVE',...(resolved?{recoveredAt,resolution:confirmedClose?'SAFETY_CLOSE_CONFIRMED':'SAFE_RESUMPTION'}:{})};
    });
    const lastRecoveredIncident=incidents.find(e=>e.state==='RECOVERED')||null;
    // Current blockers always outrank historical recovery, even if its close was confirmed.
    const currentFailure=recovery.degradedReason || health==='UNSAFE' || health==='DEGRADED';
    const activeIncident=currentFailure && recovery.lastError ? {
      ...incidents.find(e=>e.state==='ACTIVE'), state:'ACTIVE', ...recovery.lastError,
      component:recovery.degradedComponent||(this.financialError ? 'ACCOUNTING' : 'ENGINE'), occurredAt:timestamp(recovery.degradedSince || this.financialError?.at),
    } : incidents.find(e=>e.state==='ACTIVE')||null;
    return {activeIncident,lastRecoveredIncident,lastHistoricalIncident:incidents.find(e=>e.state==='HISTORICAL')||null,lastError:currentFailure && recovery.lastError ? recovery.lastError :
      activeIncident ? {code:activeIncident.code,message:activeIncident.message} :
      lastRecoveredIncident ? null : recovery.lastError};
  }
  currentLiveSafety(bot) {
    if (bot.mode !== 'LIVE') return null;
    const reconciliation = this.reconciliationStatus(bot);
    const orders = (this.unresolvedExecutionOrders || []).map(order => ({
      ...liveExecutionState.incident(order), clientOrderId: this.safeClientOrderId(order.clientOrderId),
      localOrderId: order.id, exchangeOrderId: order.exchangeOrderId || null,
      lastLookup: this.orderLookupDiagnostics?.get(order.clientOrderId) || null,
      nextRetryAt: this.orderLookupDiagnostics?.get(order.clientOrderId)?.nextRetryAt || reconciliation.retryAt,
    }));
    const positionBlocker = (this.executionIncidents || []).map(p => {
      const reason = this.livePositionBlocker(p, true);
      return reason ? { ...reason, positionId: p.positionId, symbol: p.symbol,
        operation: p.operation || 'POSITION_RECONCILIATION', clientOrderId: this.safeClientOrderId(p.clientOrderId),
        orderStatus: p.orderStatus, nextRetryAt: p.nextRetryAt || reconciliation.retryAt } : null;
    }).find(Boolean);
    const warning = this.accountingWarnings?.find(w => !['VALUED', 'PENDING'].includes(w.valuationStatus));
    const blocker = cfg.databaseLeaseReady !== true || this.databaseBlocked ? 'DATABASE_LEASE_LOST' : orders.length ? 'ORDER_UNCERTAIN' : positionBlocker?.reason ||
      (warning ? warning.valuationStatus === 'FILL_UNKNOWN' ? 'BINANCE_FILL_UNKNOWN' : 'LIVE_ACCOUNTING_INVALID' : null) ||
      reconciliation.blocker || (this.degradation && !this.degradation.infrastructureRecovered && this.degradation.recoveryBlocker) || (this.degradation?.reason === 'START_FAILED' &&
        !['ORDER_UNCERTAIN', 'RECOVERY_TIMERS_NOT_READY'].includes(this.degradation.recoveryBlocker) ? this.degradation.recoveryBlocker : null) || null;
    return { observedAt: new Date().toISOString(), state: this.liveReconciliationPromise ? 'VERIFYING' : blocker ? 'BLOCKED' : 'CONFIRMED',
      blocker, orders, position: positionBlocker || null, lastValidatedAt: this.lastReconciliation || null,
      lastStartError: this.startAttempt?.lastError || null };
  }
  safeClientOrderId(value) {
    const id = String(value || '');
    return /^BOTV3_\d+_[A-Z_]+_[a-zA-Z0-9]+$/.test(id) ? id.replace(/_[a-zA-Z0-9]+$/, match => `_${match.slice(1, 5)}…${match.slice(-4)}`) : null;
  }
  async lookupLiveIntent(position, intent, algo = false) {
    this.orderLookupDiagnostics ||= new Map();
    if (!this.orderLookupDiagnostics.has(intent.clientOrderId) && this.orderLookupDiagnostics.size >= 500)
      this.orderLookupDiagnostics.delete(this.orderLookupDiagnostics.keys().next().value);
    const at = new Date().toISOString();
    try {
      const remote = await this.binance.orderByClientId(position.symbol, intent.clientOrderId, algo);
      this.orderLookupDiagnostics.set(intent.clientOrderId, { at, finishedAt: new Date().toISOString(),
        state: remote?.status || 'NOT_FOUND', errorCode: null,
        nextRetryAt: remote && !liveExecutionState.unresolved({ ...intent, status: remote.status }) ? null : new Date(Date.now() + cfg.reconcileMs).toISOString() });
      return remote;
    } catch (error) {
      this.orderLookupDiagnostics.set(intent.clientOrderId, { at, finishedAt: new Date().toISOString(),
        state: 'LOOKUP_FAILED', errorCode: safeException(error).code,
        nextRetryAt: new Date(Date.now() + cfg.reconcileMs).toISOString() });
      throw error;
    }
  }
  recoveryReady(bot, d, open = [], validationOnly = false) {
    const market = this.market.snapshot();
    return ['DEGRADED', 'RECONCILING'].includes(bot.state) && bot.mode === d.mode && bot.settlementAsset === d.settlementAsset &&
      !this.starting && !this.stopping && !this.contextBusy && !this.databaseBlocked && !this.databasePersistence().blocked &&
      cfg.databaseLeaseReady === true && !this.leaseLossPending &&
      !this.execution.lock && !this.execution.closing.size && !this.decisionBusy && !this.scanPromise &&
      !this.manualPositionActions && !this.closeAll?.busy && !this.liveReconciliationPromise &&
      Boolean(this.scanTimer && this.reconcileTimer && this.lastScan && this.watchRows?.length) &&
      Date.now() - new Date(this.lastScan).getTime() <= 2 * scanIntervalMs(this.policy(bot)) &&
      market.allSymbolsFresh !== false &&
      this.watchRows.every(row => market.watched.includes(row.symbol) && this.market.fresh(row.symbol) && this.market.features(row.symbol)) &&
      open.every(p => !p.managedByBot || (p.status === 'OPEN_PROTECTED' && market.watched.includes(p.symbol) &&
        (market.globalFresh === true || this.market.fresh(p.symbol) && this.market.features(p.symbol)))) &&
      this.recoveryStatus(bot, market).marketFresh &&
      (bot.mode !== 'LIVE' || (cfg.liveEnabled === true && (validationOnly || !d.requiresManualStart &&
        canAutoRecover(bot.mode, d.reason, d.component, d.autoRecoverable))));
  }
  liveRecoveryBlocker(open, reconciled = false) {
    const warnings = this.accountingWarnings || [];
    if (warnings.some(item => item.valuationStatus === 'FILL_UNKNOWN') ||
        open.some(p => p.managedByBot && p.thesis?.commissionAccounting?.status === 'FILL_UNKNOWN'))
      return { reason: 'BINANCE_FILL_UNKNOWN', component: 'ACCOUNTING' };
    if (warnings.some(item => !['PENDING', 'VALUED'].includes(item.valuationStatus)))
      return { reason: 'LIVE_ACCOUNTING_INVALID', component: 'ACCOUNTING' };
    const currentIds = new Set(open.map(p => p.id));
    for (const p of [...open.filter(p => p.managedByBot), ...(this.executionIncidents || []).filter(p => !currentIds.has(p.positionId))]) {
      const blocker = this.livePositionBlocker(p, reconciled);
      if (blocker) return { ...blocker, positionId: p.id || p.positionId, symbol: p.symbol,
        clientOrderId: this.safeClientOrderId(p.thesis?.stopReplacement?.clientOrderId || p.thesis?.executionState?.clientOrderId || p.clientOrderId) };
    }
    if (reconciled && (this.lastMismatchEventAt || !this.lastReconciliation || !this.liveAccount ||
        !Number.isFinite(new Date(this.lastReconciliation).getTime()) ||
        new Date(this.lastReconciliation) < new Date(this.degradation?.since) ||
        Date.now() - new Date(this.lastReconciliation).getTime() > Math.max(60000, 2 * cfg.reconcileMs) ||
        new Date(this.liveAccount.updatedAt).getTime() !== new Date(this.lastReconciliation).getTime()))
      return { reason: 'RECONCILIATION_REQUIRED', component: 'LIVE_RECONCILIATION' };
    const since = this.degradation?.since ? new Date(this.degradation.since).getTime() : 0;
    if (reconciled && open.some(p => p.managedByBot &&
        (!(Number(p.remainingQuantity) > 0) || !Number.isFinite(Number(p.remainingQuantity)) ||
         p.exchangeSnapshot?.protectionSource !== 'BINANCE' || !p.exchangeSnapshot.slOrderId || !p.exchangeSnapshot.tpOrderId ||
         !Number.isFinite(Number(p.exchangeSnapshot.lastSync)) || !(Number(p.exchangeSnapshot.lastSync) >= since))))
      return { reason: 'EXPOSURE_MISMATCH', component: 'EXECUTION' };
    return null;
  }
  livePositionBlocker(p, reconciled = false) {
      if(require('./stop-replacement').active(p.thesis?.stopReplacement))return {reason:p.thesis.stopReplacement.state==='MANUAL_REVIEW_REQUIRED'?'SAFETY_CLOSE_FAILED':'SL_REPLACE_ACTIVE',component:'EXECUTION'};
      if(p.thesis?.stopReplacement?.state==='MANUAL_REVIEW_REQUIRED')return {reason:'STOP_REPLACEMENT_CONFLICT',component:'EXECUTION'};
      if(['PENDING','AWAITING_RECONCILIATION'].includes(p.thesis?.stopReplacement?.state))return {reason:'ORDER_UNCERTAIN',component:'EXECUTION'};
      const state = p.thesis?.executionState || p;
      const accounting = p.thesis?.commissionAccounting?.status || p.commissionValuationStatus;
      if (accounting && !['VALUED', 'PENDING'].includes(accounting))
        return { reason: accounting === 'FILL_UNKNOWN' ? 'BINANCE_FILL_UNKNOWN' : 'LIVE_ACCOUNTING_INVALID', component: 'ACCOUNTING' };
      if (p.status === 'MANUAL_REVIEW_REQUIRED') return { reason: 'MANUAL_REVIEW_REQUIRED', component: 'EXECUTION' };
      if (p.status === 'RECONCILING') return { reason: 'RECONCILIATION_REQUIRED', component: 'LIVE_RECONCILIATION' };
      if (p.status === 'OPEN_UNPROTECTED' || state.exposure === 'UNPROTECTED' || state.protectionsConfirmed === false)
        return { reason: 'POSITION_UNPROTECTED', component: 'EXECUTION' };
      if (p.status !== 'OPEN_PROTECTED' || state.reconciliationPending ||
          ['UNKNOWN', 'SUBMITTING', 'ORDER_UNCERTAIN'].includes(state.orderStatus) ||
          ['UNKNOWN', 'ORDER_UNCERTAIN'].includes(state.exposure) || state.historicalFillState === 'UNKNOWN' ||
          ['AWAITING_RECONCILIATION', 'TRADES_OR_EXPOSURE_UNRESOLVED', 'MANUAL_REVIEW_REQUIRED'].includes(state.orderResolutionState))
        return { reason: 'ORDER_UNCERTAIN', component: 'EXECUTION' };
      if (p.exchangeSnapshot?.ownershipConflict || state.exchangeFlatConfirmed || state.exchangeCurrentlyFlat)
        return { reason: 'EXPOSURE_MISMATCH', component: 'EXECUTION' };
      if (reconciled && (state.exposure !== 'PROTECTED' || state.protectionsConfirmed !== true || state.fillConfirmed !== true))
        return { reason: 'EXECUTION_STATE_UNKNOWN', component: 'EXECUTION' };
    return null;
  }
  async blockLiveRecovery(d, blocker) {
    if (this.degradation !== d) return;
    const bot = await this.config();
    await this.setState('DEGRADED', 'Recuperación LIVE bloqueada: requiere intervención manual.', {
      reason: blocker.reason, component: blocker.component, autoRecoverable: false,
      replaceAutoIncident: true, expectedFrom: bot.state, expectedIncident: d,
    });
    this.marketRecoveryPending = false;
  }
  async hasUnresolvedLiveOrders() {
    const pending=await db.Order.findAll({where:liveExecutionState.pendingWhere,attributes:['id','positionId','symbol','kind','clientOrderId','exchangeOrderId','status','createdAt','updatedAt']});
    this.unresolvedExecutionOrders=pending.filter(liveExecutionState.unresolved);
    return this.unresolvedExecutionOrders.length > 0;
  }
  async canResumeLiveSafely(policy) {
    // Manual START and recovery use the same account/capital/risk checks.
    // Empty position/incident arrays are insufficient: durable intents count.
    const revision=this.execution.revision||0;
    const readiness=await this.liveReadiness(policy);
    const unknown=await this.hasUnresolvedLiveOrders();
    if(unknown)readiness.checks.push({code:'ORDER_UNCERTAIN',ok:false,message:'Hay órdenes propias pendientes de verificar con Binance.'});
    const open=await db.Position.findAll({where:{mode:'LIVE',status:activeStatuses}});
    const blocker=this.liveRecoveryBlocker(open,true);
    if(blocker)readiness.checks.push({code:blocker.reason,ok:false,message:'El estado financiero o las protecciones requieren verificación.',details:blocker});
    if(revision!==(this.execution.revision||0)||this.execution.lock||this.execution.reconciling||this.execution.closing?.size)
      readiness.checks.push({code:'EXECUTION_BUSY',ok:false,message:'La ejecución cambió durante la verificación.'});
    readiness.ready=readiness.checks.every(check=>check.ok);
    readiness.executionRevision=this.execution.revision||0;
    return readiness;
  }
  async resolveFailedLiveStart(bot, incident, epoch, revision) {
    // A failed START after restart has no entry scan timer/authorization. Prove
    // safety with the manual preflight, then return STOPPED; never RUNNING.
    if (!this.reconcileTimer) { incident.recoveryBlocker = 'RECONCILIATION_TIMER_NOT_READY'; return; }
    if (this.liveReconciliationPromise || this.execution.lock || this.execution.closing.size ||
        this.decisionBusy || this.scanPromise || this.manualPositionActions || this.closeAll?.busy || this.leaseLossPending) return;
    const readiness = await this.canResumeLiveSafely(this.policy(bot));
    if (this.degradation !== incident || epoch !== this.stateEpoch || revision !== (this.execution.revision || 0)) return;
    if (!readiness.ready) {
      incident.recoveryBlocker = readiness.checks.find(c => !c.ok)?.code || 'RECOVERY_VALIDATION_FAILED';
      return;
    }
    const open = await db.Position.findAll({ where: { mode: 'LIVE', managedByBot: true, status: activeStatuses } });
    const market = this.market.snapshot();
    if (open.some(p => p.status !== 'OPEN_PROTECTED' || !market.watched.includes(p.symbol) ||
        !this.market.fresh(p.symbol) || !this.market.features(p.symbol))) {
      incident.recoveryBlocker = 'MARKET_NOT_READY'; return;
    }
    this.execution.recoveryGate = true;
    try {
      if (await this.hasUnresolvedLiveOrders() || this.liveRecoveryBlocker(open, true) ||
          this.databaseBlocked || cfg.databaseLeaseReady !== true || this.leaseLossPending || !this.reconcileTimer ||
          this.liveReconciliationPromise || this.execution.lock || this.execution.closing.size ||
          this.starting || this.stopping || this.contextBusy) return;
      await this.setState('STOPPED', 'Estado LIVE verificado; listo para PLAY manual sin nuevas entradas.', {
        reason: 'START_FAILURE_RESOLVED', component: 'START', expectedFrom: 'DEGRADED',
        expectedIncident: incident, expectedEpoch: epoch, expectedExecutionRevision: revision,
      });
      if ((await this.config()).state !== 'STOPPED' || this.degradation) return;
      this.lastError = null;
      if (this.startAttempt) this.startAttempt.resolution = { state: 'RESOLVED', resolvedAt: new Date().toISOString(),
        previousErrorCode: this.startAttempt.lastError?.code || incident.errorCode, requiresManualStart: true };
      await this.events.add('ENGINE_START_FAILURE_RESOLVED', 'La causa del START fallido fue verificada; PLAY sigue siendo explícito.', 'INFO',
        { attemptId: this.startAttempt?.id, previousErrorCode: incident.errorCode, at: this.startAttempt?.resolution?.resolvedAt });
    } finally { this.execution.recoveryGate = false; }
  }
  recoveryGateBlocker(bot) {
    if (this.databaseBlocked || cfg.databaseLeaseReady !== true || this.leaseLossPending) return 'DATABASE_LEASE_LOST';
    if (this.starting || this.stopping || this.contextBusy) return 'ENGINE_BUSY';
    if (this.execution.lock || this.execution.closing.size || this.manualPositionActions || this.closeAll?.busy) return 'EXECUTION_BUSY';
    if (this.liveReconciliationPromise) return 'RECONCILIATION_IN_PROGRESS';
    if (this.scanPromise || this.decisionBusy) return 'SCANNER_BUSY';
    if (!this.scanTimer || !this.reconcileTimer || !this.lastScan || !this.watchRows?.length) return 'RECOVERY_TIMERS_NOT_READY';
    if (Date.now()-new Date(this.lastScan).getTime() > 2*scanIntervalMs(this.policy(bot))) return 'SCAN_STALE';
    const market = this.market.snapshot();
    if (!this.watchRows.every(row => market.watched.includes(row.symbol))) return 'WATCHLIST_NOT_READY';
    if (!this.recoveryStatus(bot, market).marketFresh || market.allSymbolsFresh === false ||
        !this.watchRows.every(row => this.market.fresh(row.symbol) && this.market.features(row.symbol))) return 'MARKET_NOT_READY';
    if (bot.mode === 'LIVE' && cfg.liveEnabled !== true) return 'SERVER_ENABLED';
    return 'POSITION_RECOVERY_NOT_READY';
  }
  async reconciliationWaiting(d, blocker) {
    d.recoveryBlocker = blocker;
    // A continuing discrepancy has an explicit degraded state while keeping
    // the running session's authorization. It can still recover after proof.
    if (d.component !== 'LIVE_RECONCILIATION' || !d.autoRecoverable ||
        Date.now()-new Date(d.since).getTime() < Math.max(120000, 4*cfg.reconcileMs)) return;
    await this.setState('DEGRADED', 'Conciliación pendiente; se conserva el blocker y se reintenta sin nuevas entradas.',
      { reason: d.reason, code: d.errorCode, component: d.component, autoRecoverable: true,
        expectedFrom: 'RECONCILING', expectedIncident: d, blocker });
  }
  async recoverDegraded() {
    if (this.shuttingDown || this.recoveryBusy || this.starting || this.stopping || this.contextBusy ||
        this.databaseBlocked || this.databasePersistence().blocked || cfg.databaseLeaseReady !== true) return;
    const d = this.degradation;
    if (!d) return;
    this.recoveryBusy = true;
    const epoch = this.stateEpoch;
    const executionRevision=this.execution.revision||0;
    try {
      const bot = await this.config();
      if (!['DEGRADED', 'RECONCILING'].includes(bot.state) || bot.mode !== d.mode || bot.settlementAsset !== d.settlementAsset) return;
      if (bot.mode === 'LIVE' && d.reason === 'START_FAILED' && d.component === 'START' &&
          ['ORDER_UNCERTAIN', 'LIVE_RECONCILIATION_REQUIRED'].includes(d.errorCode)) {
        await this.resolveFailedLiveStart(bot, d, epoch, executionRevision);
        return;
      }
      if (!this.recoveryReady(bot, d, [], true) ||
          (d.reason === 'PUBLIC_REST_UNAVAILABLE' && new Date(this.lastScan) <= new Date(d.since))) {
        await this.reconciliationWaiting(d, this.recoveryGateBlocker(bot));
        return;
      }
      await db.sequelize.authenticate();
      let open = await db.Position.findAll({ where: { mode: bot.mode,
        ...(bot.mode === 'PAPER' ? { settlementAsset: bot.settlementAsset } : {}), status: activeStatuses } });
      if (bot.mode === 'LIVE') {
        if (!this.recoveryReady(bot, d, [], true)) return;
        const startedAt = Date.now();
        const reconciliation = await this.reconcileLive();
        if (!reconciliation || new Date(this.lastReconciliation).getTime() < startedAt) {
          d.recoveryBlocker = 'RECONCILIATION_NOT_CONFIRMED';
          return;
        }
        open = await db.Position.findAll({ where: { mode: 'LIVE', status: activeStatuses } });
        const readiness=await this.canResumeLiveSafely(this.policy(bot));
        // Recovery proves infrastructure, not permission to open a new trade.
        // Manual START still requires every preflight check, including Risk.
        const failed = readiness.checks?.filter(check => !check.ok) || [];
        const technicalFailures = failed.filter(check => check.code !== 'RISK_UNLOCKED');
        if(!readiness.ready && (!failed.length || technicalFailures.length)){
          d.infrastructureRecovered=false;
          d.recoveryBlocker=technicalFailures[0]?.code||'RECOVERY_VALIDATION_FAILED';
          const manual = readiness.checks.find(check => !check.ok &&
            ['MANUAL_REVIEW_REQUIRED','LIVE_ACCOUNTING_INVALID','STOP_REPLACEMENT_CONFLICT','SAFETY_CLOSE_FAILED'].includes(check.code));
          if (manual && d.autoRecoverable) await this.blockLiveRecovery(d, { reason: manual.code, component: 'LIVE_RECONCILIATION' });
          else await this.reconciliationWaiting(d, d.recoveryBlocker);
          return;
        }
      }
      const market = this.market.snapshot();
      if (open.some(p => p.managedByBot && (p.status !== 'OPEN_PROTECTED' || !market.watched.includes(p.symbol) ||
          !this.market.fresh(p.symbol) || !this.market.features(p.symbol))) || !this.recoveryReady(bot, d, open, true)) return;
      this.validatePolicy(this.policy(bot));
      const equity = await this.financial(bot, open);
      const risk = await this.portfolio.state(bot.mode, this.policy(bot), equity, open);
      if (!['NORMAL', 'REDUCED_RISK', 'RISK_LOCKED'].includes(risk.state)) {
        d.recoveryBlocker = 'RISK_STATE_UNCONFIRMED'; return;
      }
      const entryRisk = { state: risk.state, blockNewEntries: risk.state === 'RISK_LOCKED',
        riskLockReason: risk.riskLockReason || null };
      const current = await this.config();
      if (epoch !== this.stateEpoch || executionRevision !== (this.execution.revision||0) || this.degradation !== d || !this.recoveryReady(current, d, open, true)) return;
      if (bot.mode === 'LIVE') {
        const blocker = this.liveRecoveryBlocker(open, true);
        if (blocker) return await this.blockLiveRecovery(d, blocker);
      }
      if (d.requiresManualStart) {
        d.infrastructureRecovered = true;
        d.recoveryBlocker = null;
        if(d.reason==='EXECUTION_STATE_UNKNOWN'){
          d.originalReason=d.reason;d.reason='EXECUTION_RECONCILED';this.lastError=null;
        }
        if (!d.recoveredEventSent) {
          d.recoveredEventSent = true;
          await this.events.add('ENGINE_RECOVERED_WAITING_FOR_MANUAL_START', 'Infraestructura validada; nuevas entradas requieren START explícito.', 'WARN', { reason: d.reason, component: d.component, infrastructureRecovered: true, entryRisk });
        }
        if (bot.state === 'RECONCILING') await this.setState('DEGRADED', 'Conciliación confirmada; la policy exige START manual.',
          { reason: d.reason, code: d.errorCode, component: d.component, autoRecoverable: false,
            expectedFrom: 'RECONCILING', expectedIncident: d });
        return;
      }
      this.execution.recoveryGate=true;
      try {
        if(d.component==='LIVE_RECONCILIATION')await this.events.add('LIVE_RECONCILIATION_RECOVERED', 'Conciliación y preflight LIVE confirmados; se retoma la autorización vigente.', 'INFO', { positionIds: d.positionIds || [], reason: d.reason, durationMs: Date.now()-new Date(d.since).getTime() });
        if(d.component==='EXECUTION')await this.events.add('EXECUTION_RECONCILED','Estado financiero verificado con Binance.','INFO',{positionIds:d.positionIds||[],reason:d.reason,durationMs:Date.now()-new Date(d.since).getTime()});
        await this.setState('RUNNING', entryRisk.blockNewEntries
          ? 'Infraestructura recuperada. Nuevas entradas bloqueadas por Risk.' : 'Recuperación técnica automática validada.', { reason: 'AUTO_RECOVERY', component: d.component, entryRisk,
          expectedFrom: bot.state, expectedEpoch: epoch, expectedIncident: d, expectedExecutionRevision:executionRevision, recoveryPositions: bot.mode === 'LIVE' ? open : undefined });
      } finally {this.execution.recoveryGate=false;}
    } catch (error) {
      this.lastError = error.message;
      if (d.mode === 'LIVE' && this.degradation === d) {
        d.recoveryBlocker = safeException(error).code || 'RECOVERY_VALIDATION_FAILED';
        await this.fail(error, 'LIVE_RECOVERY').catch(() => {});
      }
    }
    finally { this.recoveryBusy = false; }
  }
  trackShutdownJob(job) {
    this.shutdownJobs ||= new Set();
    const task = Promise.resolve(job).finally(() => this.shutdownJobs.delete(task));
    this.shutdownJobs.add(task);
    return task;
  }
  runBackgroundTask(task, recover) {
    if (this.shuttingDown) return;
    return this.trackShutdownJob(taskBoundary(task, recover, fatalTask)());
  }
  onMarketStatus(state, reason, error, details = {}) {
    if (this.shuttingDown) return;
    this.operationalConsole?.marketEvent(state,reason,details);
    if(state.startsWith('MICRO_')||state.startsWith('DATA_')){
      this.marketDiagnosticSlots ||= new Map();const key=state+':'+reason,now=Date.now();
      if(now-(this.marketDiagnosticSlots.get(key)||0)>60000){this.marketDiagnosticSlots.set(key,now);if(this.marketDiagnosticSlots.size>256)this.marketDiagnosticSlots.delete(this.marketDiagnosticSlots.keys().next().value);void this.trackShutdownJob(this.events.add(state,reason+': '+(details.reason||state),'DEBUG',{symbol:reason,...details}).catch(()=>{}));}return;
    }
    if(state==='CONNECTED'&&details.recoveredAt)void this.trackShutdownJob(this.events.add('MARKET_GLOBAL_RECOVERED',reason,'INFO',details).catch(()=>{}));
    if (['SYMBOL_STALE','SYMBOL_RECOVERED','SYMBOL_RECONNECTING','CONTEXT_REFRESHING','SYMBOL_RECOVERY_FAILED'].includes(state)) {
      if (state === 'SYMBOL_STALE') {
        this.observePendingReset('FRESHNESS_LOST', details.cause || reason, reason);
        (this.strategies.suspend||this.strategies.invalidate).call(this.strategies,reason);
        for (const [id, op] of this.opportunities) if (op.symbol === reason) {
          this.opportunities.delete(id);
          void this.trackShutdownJob(this.rejectOpportunity(op, 'REJECTED_STALE', `Datos no utilizables: ${details.cause || 'SYMBOL_STALE'}.`).catch(error => this.fail(error, 'DECISION')));
        }
      }
      void this.trackShutdownJob(this.events.add(`MARKET_${state}`, `${reason}: ${details.cause || state}`, state === 'SYMBOL_RECOVERED' ? 'INFO' : 'WARN',
        { ...details, symbol: reason, ...(error ? { error: safeException(error) } : {}) }).catch(() => {}));
      return;
    }
    this.marketState = state;
    if (state === 'TICK_ERROR') {
      void this.trackShutdownJob(this.fail(error || Error(reason)).catch(() => {}));
      return;
    }
    if (["STALE", "ERROR", "RECONNECTING", "GLOBAL_MARKET_STALE"].includes(state)) {
      this.entryAdmissionEpoch=(this.entryAdmissionEpoch||0)+1;
      this.observePendingReset('FRESHNESS_LOST', reason || state);
      (this.strategies.suspend||this.strategies.invalidate).call(this.strategies);
      this.marketRecoveryPending = true;
      void this.trackShutdownJob(this.events
        .add(
          "MARKET_DEGRADED",
          `Datos de mercado ${state}: ${reason || ""}`,
          "WARN",
          { component: 'MARKET_WS', operation: state, ...details, ...(error ? { error: safeException(error) } : {}) },
        )
        .catch(() => {}));
      this.marketDegradePromise = this.marketDegradePromise.then(async () => {
          if (this.marketReady()) return;
          await this.degrade('MARKET_WS_STALE', 'MARKET_WS', null, true,
            `Datos de mercado ${state}: ${reason || ''}`);
        })
        .catch((error) => {
          this.lastError = error.message;
        });
    }
    if (state === "CONNECTED" && this.marketRecoveryPending) {
      this.marketRecoveryTimers ||= new Set();
      const timer = setTimeout(
        () => {
          this.marketRecoveryTimers.delete(timer);
          void this.recoverMarket().catch((error) => {
            this.lastError = error.message;
          });
        },
        100,
      );
      this.marketRecoveryTimers.add(timer);
    }
  }
  async recoverMarket() {
    if (
      this.shuttingDown ||
      this.databaseBlocked || cfg.databaseLeaseReady === false ||
      this.marketRecoveryBusy ||
      this.starting ||
      this.stopping ||
      !this.marketRecoveryPending
    )
      return;
    this.marketRecoveryBusy = true;
    try {
      await this.marketDegradePromise;
      await this.recoverDegraded();
      if (this.marketReady() && !this.degradation?.autoRecoverable)
        this.marketRecoveryPending = false;
    } finally {
      this.marketRecoveryBusy = false;
    }
  }
  validatePolicy(policy, options) {
    validateRiskPolicy(policy, {mode:this.policyCache?.value===policy?this.policyCache.mode:undefined,...options});
    if (!['OFF', 'AUTOMATIC'].includes(require('./reinvestment').reinvestmentMode(policy))) throw Object.assign(Error('Seleccione Reinvertir ganancias ON u OFF. Actualice la opción desde Configuración.'), { status: 400, code: 'INVALID_POLICY' });
    const mean = policy.strategyPolicies?.MEAN_REVERSION || {}, rsiBounds=require("./policy-validation").rsiBounds;
    if (
      !(
        n(mean.oversold) > n(mean.longMediumThreshold) &&
        n(mean.longMediumThreshold) > n(mean.longExtremeThreshold) &&
        n(mean.longExtremeThreshold) >= rsiBounds.longExtremeThreshold.min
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
        n(mean.shortExtremeThreshold) <= rsiBounds.shortExtremeThreshold.max
      )
    )
      throw Object.assign(
        Error("RSI SHORT debe cumplir: sobrecompra < medio < extremo ≤ 100."),
        { status: 400, code: "INVALID_STRATEGY_POLICY" },
      );
  }

  async start(confirmLive = false) {
    if (this.databasePersistence().blocked) throw Object.assign(Error('Persistencia pendiente de comprobación y conciliación.'), { code: 'DB_PERSISTENCE_BLOCKED', status: 409 });
    if(this.startPromise)throw Object.assign(Error('El motor ya está iniciando.'),{status:409,code:'ENGINE_BUSY'});
    const pending=Promise.resolve().then(()=>this.performStart(confirmLive));
    this.startPromise=pending;
    try{return await pending;}finally{if(this.startPromise===pending)this.startPromise=null;}
  }
  async assertStartRisk(bot) {
    // No cached recovery result authorizes START or resets a financial period.
    const open = await db.Position.findAll({ where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: activeStatuses } });
    const risk = await this.portfolio.state(bot.mode, this.policy(bot), await this.financial(bot, open), open);
    if (!['NORMAL', 'REDUCED_RISK'].includes(risk.state)) throw Object.assign(
      Error(risk.state === 'RISK_LOCKED' ? 'START no autorizado: nuevas entradas bloqueadas por Risk. ' + (risk.reason || '') : 'START no autorizado: estado financiero sin confirmar.'),
      { status: 409, code: risk.state === 'RISK_LOCKED' ? 'RISK_LOCKED' : 'RISK_STATE_UNCONFIRMED',
        riskLockReason: risk.riskLockReason || null, expectedGuard: true });
  }
  async performStart(confirmLive = false) {
    if (this.shuttingDown) throw Object.assign(Error('El proceso se está apagando.'), { code: 'SHUTTING_DOWN', status: 503, expectedGuard: true });
    if (this.databaseBlocked || cfg.databaseLeaseReady === false) throw Object.assign(Error('La conexión exclusiva con MySQL no está confirmada.'), { status: 503, code: 'DATABASE_LEASE_LOST' });
    if (this.starting || this.stopping || this.contextBusy || this.closeAll?.busy)
      throw Object.assign(Error("El motor ya está iniciando o deteniéndose."), {
        status: 409,
        code: "ENGINE_BUSY",
      });
    const bot = await this.config();
    if (this.degradation?.autoRecoverable && bot.state === 'DEGRADED')
      throw Object.assign(Error('Recuperación técnica pendiente. START no autorizado; se conservan los bloqueos financieros de nuevas entradas.'),
        { status: 409, code: 'AUTO_RECOVERY_PENDING' });
    require('./strategy-policy-update').assertCurrent(bot.policy);
    require('./shared-strategy-policy').assertReady(bot);
    if (bot.mode === 'PAPER' || bot.state === 'RUNNING') await this.assertStartRisk(bot);
    if (bot.state === "RUNNING") return this.snapshot();
    if(this.closeAll?.busy)throw Object.assign(Error('Cierre conjunto en curso; entradas pausadas.'),{code:'CLOSE_ALL_BUSY',status:409});
    const initialState = bot.state, initialIncident = this.degradation, marketWasActive = this.market.active;
    let startEpoch;
    this.starting = true;
    this.startAttempt = { id: randomUUID(), startedAt: new Date().toISOString(), phase: 'PREFLIGHT',
      state: 'STARTING', initialState, waitDeadlineAt: null, finishedAt: null, lastError: null };
    try {
      const traceContext={attemptId:this.startAttempt.id,at:this.startAttempt.startedAt,initialState},tracePolicy=this.policy(bot);
      // Git inspection runs outside startup gates and the price/exit loop.
      void this.trackShutdownJob(require('./runtime-build').metadata(tracePolicy,bot,Date.parse(traceContext.at)).then(metadata=>this.events.add('ENGINE_RUNTIME_TRACE','Software y policy del intento de inicio.','INFO',{...traceContext,...metadata})).catch(()=>{}));
      await this.events.add('ENGINE_START_REQUESTED', 'Inicio solicitado; validando condiciones de seguridad.', 'INFO',
        {...traceContext,policyFingerprint:tracePolicy.policyFingerprint,mode:bot.mode,settlementAsset:bot.settlementAsset});
      const policy = this.policy(bot);
      if (!(Number(bot.policy.allocatedCapital)>0)) throw Object.assign(Error('Configure el capital de Futuros antes de iniciar.'), {code:'FUTURES_NOT_CONFIGURED',status:409});
      this.validatePolicy(policy);
      const startRevision=bot.mode==='LIVE' ? this.execution.revision || 0 : undefined;
      if (bot.mode === 'LIVE') {
        if (!confirmLive) throw Object.assign(Error('Confirme el uso de fondos reales.'), {code:'LIVE_CONFIRMATION_REQUIRED',status:409});
        if (!cfg.liveEnabled) throw Object.assign(Error('LIVE no está autorizado por el servidor.'), {code:'LIVE_TRADING_GUARD',status:409});
      }
      await db.sequelize.authenticate();
      await this.setState("STARTING", "Cargando mercado y cartera.");
      startEpoch=this.stateEpoch;
      this.startAttempt.phase = 'EXCHANGE_METADATA';
      if (typeof this.binance?.ensureExchangeInfo === 'function') await this.binance.ensureExchangeInfo();
      this.startAttempt.phase = 'MARKET';
      await this.scan();
      const open = await db.Position.findAll({
          where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: activeStatuses },
        }),
        watch = await this.marketSubscriptionSymbols(bot, open);
      if (!watch.length) {
        const dataFailed = this.scanDiagnostics?.excludedByData > 0 ||
          (this.scanDiagnostics?.analyzedAttempted > 0 && this.scanDiagnostics?.analyzed === 0);
        throw Object.assign(
          Error(dataFailed ? 'No se pudieron preparar los datos de mercado. Revisá el diagnóstico del escaneo.' :
            `No se encontraron contratos ${policy.settlementAsset} elegibles con los filtros actuales.`),
          { code: dataFailed ? 'MARKET_NOT_READY' : 'NO_ELIGIBLE_SETTLEMENT_CONTRACTS', status: dataFailed ? 503 : 409,
            details: { scanner: this.scanDiagnostics } },
        );
      }
      await this.market.watch(watch);
      await this.waitForStartMarket(watch, startEpoch);
      if (this.databaseBlocked || cfg.databaseLeaseReady !== true)
        throw Object.assign(Error('El lease se perdió durante START.'), { code: 'DATABASE_LEASE_LOST' });
      if (bot.mode === 'LIVE') {
        await this.prepareLiveStartReconciliation(startEpoch);
        await this.waitForLiveStartReconciliation();
        // Market initialization yielded to other callbacks. Revalidate fresh
        // financial evidence rather than treating an overlapping read as failure.
        await this.livePreflight(confirmLive, policy);
      }
      await this.waitForStartMarket(watch, startEpoch);
      // Preserve the second financial authorization and the original revision
      // fence. Preparing market data never authorizes an execution mutation.
      if (bot.mode==='LIVE') await this.livePreflight(confirmLive,policy);
      await this.events.add('ENGINE_START_PREFLIGHT_CONFIRMED', 'Preflight de inicio confirmado.', 'INFO',
        {attemptId:this.startAttempt.id,at:new Date().toISOString(),executionRevision:startRevision,configurationRevision:bot.revision});
      this.startAttempt.phase = 'COMMIT';
      this.execution.recoveryGate=true;
      try {
        if (bot.mode === 'LIVE') {
          // Drain a pass that started at the last async boundary. The gate now
          // prevents another pass or financial mutation until RUNNING commits.
          if (await this.waitForLiveStartReconciliation()) await this.livePreflight(confirmLive, policy);
          const unresolvedOrders = await this.hasUnresolvedLiveOrders();
          const gate = { at: new Date().toISOString(), expectedRevision: startRevision, observedRevision: this.execution.revision || 0,
            executionLocked: Boolean(this.execution.lock), reconciliationInProgress: Boolean(this.execution.reconciling || this.liveReconciliationPromise), unresolvedOrders };
          if (gate.expectedRevision !== gate.observedRevision || gate.executionLocked || gate.reconciliationInProgress || unresolvedOrders)
            throw Object.assign(Error('El estado de ejecución cambió durante START. Se debe volver a verificar.'),
              { code: 'LIVE_RECONCILIATION_REQUIRED', status: 409, startGate: gate, details: gate });
          if (this.reconciliationHealth().snapshot().state !== 'CONFIRMED')
            throw Object.assign(Error('La conciliación de Binance no está confirmada.'),
              {code:'LIVE_RECONCILIATION_REQUIRED',status:409,details:{reconciliation:this.reconciliationStatus()}});
        }
        if (bot.mode === 'PAPER') await this.assertStartRisk(bot);
        if (!this.startMarketReady(watch)) throw Object.assign(Error('No fue posible obtener datos de mercado actualizados.'), {code:'MARKET_NOT_READY',status:503,expectedGuard:true});
        await this.setState("RUNNING", "Autonomous Engine iniciado.",{expectedFrom:'STARTING',expectedEpoch:startEpoch,expectedExecutionRevision:startRevision});
        if(bot.mode==='LIVE' && this.stateEpoch===startEpoch+1)this.lastResolvedExecutionRevision=startRevision;
      } finally {this.execution.recoveryGate=false;}
      if ((await this.config()).state === 'RUNNING' && this.stateEpoch === startEpoch + 1 && !this.shuttingDown) {
        clearInterval(this.scanTimer);
        this.scanTimer = setInterval(
          () => this.runBackgroundTask(() => { this.nextScanAt=Date.now()+scanIntervalMs(policy); return this.scan(); }, error => this.fail(error, 'SCANNER')),
          scanIntervalMs(policy),
        );
        this.nextScanAt=Date.now()+scanIntervalMs(policy);
      }
      Object.assign(this.startAttempt, { state: (await this.config()).state, phase: 'FINISHED', finishedAt: new Date().toISOString() });
      this.marketRecoveryPending = false;
      return this.snapshot();
    } catch (error) {
      const expectedGuard = error.expectedGuard === true || ['FUTURES_NOT_CONFIGURED', 'PRIVATE_VALIDATION_REQUIRED', 'LIVE_TRADING_GUARD', 'LIVE_CONFIRMATION_REQUIRED'].includes(error.code);
      Object.assign(this.startAttempt, { state: error.code === 'RECONCILIATION_IN_PROGRESS' ? 'RETRY_REQUIRED' : 'FAILED',
        finishedAt: new Date().toISOString(), lastError: { code: safeException(error).code }, gate: error.startGate || null });
      if (error.details?.checks) {
        this.startAttempt.failedChecks=error.details?.checks || [];
        await this.events.add('ENGINE_START_BLOCKED',error.message,'INFO',
          {attemptId:this.startAttempt.id,at:this.startAttempt.finishedAt,code:error.code,checks:this.startAttempt.failedChecks});
      }
      if (error.code === 'RECONCILIATION_IN_PROGRESS') {
        await this.events.add('ENGINE_START_RETRY_REQUIRED', error.message, 'INFO',
          { attemptId: this.startAttempt.id, at: this.startAttempt.finishedAt, retryable: true });
      }
      if (expectedGuard) {
        const current = await this.config();
        if (startEpoch != null && current.state === 'STARTING' && this.stateEpoch === startEpoch) {
          await this.setState(initialState, 'Inicio no autorizado todavía; se conserva el estado previo.',
            { reason: initialIncident?.reason || 'START_RETRY_REQUIRED', component: initialIncident?.component || 'START',
              code: initialIncident?.errorCode, expectedFrom: 'STARTING', expectedEpoch: startEpoch });
          if (this.stateEpoch === startEpoch + 1) this.degradation = initialIncident;
          const protectedPositions = await db.Position.count({ where: { mode: bot.mode, settlementAsset: bot.settlementAsset,
            managedByBot: true, status: 'OPEN_PROTECTED' } }).catch(() => 1);
          if (!marketWasActive && !protectedPositions) this.market.stop();
        }
      }
      // A rejected authorization request is not a subsystem failure.
      // Keep existing managers and engine state; never make a healthy STOPPED
      // account DEGRADED just because LIVE is deliberately disabled.
      if (!expectedGuard) {
        await this.setState("DEGRADED", error.message, {
          reason: error.code === 'DATABASE_LEASE_LOST' ? 'LEASE_LOST' : ['COMMISSION_VALUATION_PENDING','BINANCE_FILL_UNKNOWN'].includes(error.code) ? error.code : 'START_FAILED', component: error.code === 'DATABASE_LEASE_LOST' ? 'DATABASE_LEASE' : ['COMMISSION_VALUATION_PENDING','BINANCE_FILL_UNKNOWN'].includes(error.code) ? 'ACCOUNTING' : 'START', code: error.code,
          validationErrors: error.validationErrors || [],
          attemptId: this.startAttempt.id, at: this.startAttempt.finishedAt, gate: error.startGate || null,
        }).catch(() => {});
        this.lastError = error.message;
        const paper = await db.Position.count({
          where: { mode: bot.mode, settlementAsset: bot.settlementAsset, managedByBot: true, status: "OPEN_PROTECTED" },
        }).catch(() => 1);
        if (!paper) this.market.stop();
      }
      throw error;
    } finally {
      this.starting = false;
    }
  }
  startMarketReady(watch) {
    // Same strict healthy majority as runtime. Minority stale symbols remain
    // ineligible through the unchanged per-symbol admission / final POST gate.
    const ready=watch.filter(symbol=>this.market.fresh(symbol) && this.market.features(symbol)).length;
    return this.marketReady() && ready > watch.length-ready;
  }
  async waitForStartMarket(watch, epoch, timeoutMs = this.startMarketTimeoutMs ?? 30000) {
    // Keep the existing 30s market budget, but wait for actual usable context,
    // not a transport flag that becomes true before every subscription loads.
    const deadline=this.startAttempt.marketDeadlineAt ? Date.parse(this.startAttempt.marketDeadlineAt) : Date.now()+timeoutMs;
    this.startAttempt.marketDeadlineAt=new Date(deadline).toISOString();
    this.startAttempt.phase='MARKET';
    while (!this.startMarketReady(watch)) {
      if (this.stateEpoch!==epoch || this.stopping) throw Object.assign(Error('Inicio cancelado por un cambio de estado.'), {code:'ENGINE_BUSY',status:409,expectedGuard:true});
      if (Date.now()>=deadline) throw Object.assign(Error('No fue posible obtener datos de mercado actualizados.'), {code:'MARKET_NOT_READY',status:503,expectedGuard:true});
      await wait(Math.min(250,Math.max(1,deadline-Date.now())));
    }
    this.startAttempt.phase='VALIDATING';
  }
  async waitForLiveStartReconciliation(timeoutMs) {
    const pending = this.liveReconciliationPromise;
    if (!pending) return;
    const budget=timeoutMs ?? (this.startAttempt?.reconciliationDeadlineAt ? Math.max(0,Date.parse(this.startAttempt.reconciliationDeadlineAt)-Date.now()) : 15000);
    const deadline = this.startAttempt?.waitDeadlineAt || new Date(Date.now() + budget).toISOString();
    if (this.startAttempt) Object.assign(this.startAttempt, { phase: 'WAITING_FOR_RECONCILIATION', waitDeadlineAt: deadline });
    await this.events.add('ENGINE_START_RECONCILIATION_WAIT', 'Binance todavía se está conciliando; el inicio espera la validación.', 'INFO',
      { attemptId: this.startAttempt?.id, at: new Date().toISOString(), deadlineAt: deadline,
        reconciliation: this.reconciliationStatus() });
    let timer;
    try {
      await Promise.race([pending, new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(Error('Conciliación con Binance en curso. Esperá a que termine y volvé a pulsar PLAY.'),
          { code: 'RECONCILIATION_IN_PROGRESS', status: 409, expectedGuard: true })), Math.max(0, Date.parse(deadline) - Date.now()));
      })]);
    } finally { clearTimeout(timer); }
    if (this.startAttempt) this.startAttempt.phase = 'VALIDATING';
    return true;
  }
  async prepareLiveStartReconciliation(epoch) {
    // Reuse the reconciliation watchdog's existing budget and retry cadence.
    // A completed pass can still be waiting for historical fills; that is not
    // confirmation. START owns retries while maintenance yields to starting.
    const health=this.reconciliationHealth(), deadline=Date.now()+(this.startReconciliationTimeoutMs ?? health.timeoutMs);
    Object.assign(this.startAttempt,{phase:'WAITING_FOR_RECONCILIATION',reconciliationDeadlineAt:new Date(deadline).toISOString()});
    const transient=new Set(['TRADES_OR_EXPOSURE_UNRESOLVED','RECONCILIATION_NOT_CONFIRMED']);
    for (;;) {
      if(this.stateEpoch!==epoch || this.stopping)
        throw Object.assign(Error('Inicio cancelado por un cambio de estado.'),{code:'ENGINE_BUSY',status:409,expectedGuard:true});
      if(Date.now()>=deadline)
        throw Object.assign(Error('No se confirmó la conciliación de Binance dentro del plazo de preparación.'),
          {code:'RECONCILIATION_TIMEOUT',status:409,details:{reconciliation:health.snapshot()}});
      if(!this.liveReconciliationPromise) {
        // Let the existing owner launch the pass; never bypass execution locks.
        void this.reconcileLive({safetyActions:false}).catch(()=>{});
      }
      await this.waitForLiveStartReconciliation();
      const status=health.snapshot();
      if(status.state==='CONFIRMED') {this.startAttempt.phase='VALIDATING';return;}
      if(status.state==='BLOCKED' && !status.blockers.every(item=>transient.has(item.reason))) {
        // Preserve the existing ambiguous-order response and its evidence;
        // coordination must not downgrade an execution-specific blocker.
        if(status.blockers.some(item=>item.reason==='BINANCE_FILL_UNKNOWN'))
          throw Object.assign(Error('Binance confirmó una orden pero faltan fills por verificar en userTrades.'),
            {code:'BINANCE_FILL_UNKNOWN',details:{reconciliation:status}});
        if(status.blockers.some(item=>item.reason==='ORDER_UNCERTAIN'))
          throw Object.assign(Error('Hay órdenes propias pendientes de verificar; START no reenvía órdenes.'),
            {code:'ORDER_UNCERTAIN',status:409,details:{currentSafety:this.currentLiveSafety(await this.config()),reconciliation:status}});
        throw Object.assign(Error('La conciliación encontró un bloqueo real de Binance.'),
          {code:'LIVE_RECONCILIATION_REQUIRED',status:409,details:{reconciliation:status,checks:status.blockers.map(item=>({code:item.reason,ok:false,details:item}))}});
      }
      if(Date.now()>=deadline)
        throw Object.assign(Error('No se confirmó la conciliación de Binance dentro del plazo de preparación.'),
          {code:'RECONCILIATION_TIMEOUT',status:409,details:{reconciliation:status}});
      // A still-running pass remains owned by its promise even after timeout.
      const retryAt=Date.parse(status.retryAt);
      while(Number.isFinite(retryAt) && Date.now()<Math.min(retryAt,deadline)) {
        if(this.stateEpoch!==epoch || this.stopping)
          throw Object.assign(Error('Inicio cancelado por un cambio de estado.'),{code:'ENGINE_BUSY',status:409,expectedGuard:true});
        await wait(Math.min(250,Math.max(1,Math.min(retryAt,deadline)-Date.now())));
      }
      if(!Number.isFinite(retryAt))await wait(Math.min(250,Math.max(1,deadline-Date.now())));
    }
  }
  async livePreflight(confirmLive, policy) {
    require('./shared-strategy-policy').assertReady(await this.config());
    if (!confirmLive)
      throw Object.assign(Error("Confirme que LIVE usa dinero real."), {
        status: 400,
        code: "LIVE_CONFIRMATION_REQUIRED",
      });
    if (!cfg.liveEnabled)
      throw Object.assign(
        Error(
          "El inicio LIVE está deshabilitado en el servidor (LIVE_AUTONOMOUS_ENABLED).",
        ),
        { status: 409, code: "LIVE_TRADING_GUARD", details: { gate:'SERVER_ENABLED', liveAvailability:'DISABLED_BY_SERVER' } },
      );
    await this.waitForLiveStartReconciliation();
    let readiness = await this.canResumeLiveSafely(policy);
    while (!readiness.ready && this.liveReconciliationPromise &&
        readiness.checks.filter(check => !check.ok).every(check => ['EXECUTION_BUSY', 'RECONCILIATION_REQUIRED'].includes(check.code))) {
      await this.waitForLiveStartReconciliation();
      readiness = await this.canResumeLiveSafely(policy);
    }
    if (!readiness.ready) {
      const failed = readiness.checks.filter(c => !c.ok);
      const privateFailure=failed.find(c=>c.code==='BINANCE_REST');
      if(privateFailure)throw Object.assign(Error(privateFailure.message),{code:privateFailure.details?.code||'BINANCE_READ_ERROR',status:409,expectedGuard:true,details:{stage:'PRIVATE_VALIDATION',checks:failed}});
      if (failed.some(c=>c.code === 'BINANCE_FILL_UNKNOWN')) throw Object.assign(Error('Binance confirmó una orden pero faltan fills por verificar en userTrades.'),{code:'BINANCE_FILL_UNKNOWN'});
      if (failed.some(c=>c.code === 'COMMISSION_VALUATION_PENDING')) throw require('./commissions').pendingError((this.accountingWarnings || []).map(item=>item.positionId));
      if(failed.some(c=>c.code==='ORDER_UNCERTAIN'))throw Object.assign(Error('Hay órdenes propias pendientes de verificar; START no reenvía órdenes.'),
        {code:'ORDER_UNCERTAIN',status:409,details:{currentSafety:this.currentLiveSafety(await this.config())}});
      if(failed.some(c=>['MANUAL_REVIEW_REQUIRED','POSITION_UNPROTECTED','RECONCILIATION_REQUIRED'].includes(c.code)))throw Object.assign(Error('Existe estado LIVE sin reconciliar o protección incompleta.'),{code:'LIVE_RECONCILIATION_REQUIRED',status:409,details:{checks:failed,reconciliation:this.reconciliationStatus()}});
      const policyGuards = ['SERVER_ENABLED', 'RISK_POLICY', 'ACCOUNT_TRADING', 'POSITION_MODE', 'SINGLE_ASSET_MODE', 'MARGIN_POLICY', 'ALLOCATED_CAPITAL', 'OPERATING_CAPITAL', 'EXTERNAL_POSITIONS', 'RISK_UNLOCKED'];
      throw Object.assign(Error(failed.map(c => c.message).join(' ')), { code: 'LIVE_PREFLIGHT_FAILED', status: 409, riskLockReason: readiness.capital?.riskLockReason || null, details:{checks:failed}, expectedGuard: failed.every(c => policyGuards.includes(c.code)) });
    }
    await this.reconcileLive();
    if (
      await db.Position.count({
        where: { mode: "LIVE", managedByBot: true, status: ["RECONCILING", "MANUAL_REVIEW_REQUIRED", "OPEN_UNPROTECTED"] },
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
  async liveReadiness(policy) {
    const checks = [], add = (code, ok, message, details = null, failureStatus = 'BLOCKED') => checks.push({ id: code, code, ok: Boolean(ok), message, reason: message, details, status: ok ? 'PASS' : failureStatus });
    const parity=require('./shared-strategy-policy').readiness(await this.config());
    add('SHARED_STRATEGIES',parity.ready,parity.message||'Reglas estratégicas compartidas verificadas.',parity);
    add('SERVER_ENABLED', cfg.liveEnabled, cfg.liveEnabled ? 'Inicio LIVE habilitado; requiere confirmación explícita.' : 'Inicio LIVE deshabilitado en el servidor. Puede configurar la cuenta y comprobar su preparación.');
    const databaseReady = await db.sequelize.authenticate().then(() => true).catch(() => false);
    add('DATABASE', databaseReady, databaseReady ? 'Base de datos disponible.' : 'No se pudo conectar con MySQL.');
    add('DATABASE_LEASE', cfg.databaseLeaseReady === true, cfg.databaseLeaseReady === true ? 'Ownership de la base confirmado.' : 'La conexión exclusiva de V3 con la base no está confirmada.');
    try {
      // A zero budget is an editable LIVE configuration. Capital readiness is
      // checked separately; every entry still uses the strict validator.
      this.validatePolicy(policy, { allowUnallocatedCapital: true, mode:'LIVE' });
      add('RISK_POLICY', true, 'Política de riesgo válida.');
    } catch (error) {
      add('RISK_POLICY', false, `Política de riesgo inválida: ${error.message}`, { code: error.code, validationErrors: error.validationErrors || [] });
    }
    let diagnostic = null, capital = null, external = null;
    try {
      diagnostic = await this.binance.privateDiagnostic(policy.settlementAsset);
      add('BINANCE_REST', true, 'Autenticación y acceso Futures confirmados mediante consultas de lectura.');
      add('ACCOUNT_TRADING', diagnostic.canTrade, diagnostic.canTrade ? 'Binance informa una cuenta habilitada para operar; el permiso de envío de la API no se certifica con esta lectura.' : 'Binance informa que la cuenta no está habilitada para operar.');
      add('POSITION_MODE', diagnostic.positionMode === 'ONE_WAY', diagnostic.positionMode === 'ONE_WAY' ? 'Modo ONE-WAY confirmado.' : `Modo ${diagnostic.positionMode}: V3 requiere ONE-WAY para iniciar.`);
      add('SINGLE_ASSET_MODE', !diagnostic.multiAssetsMargin, diagnostic.multiAssetsMargin ? 'Multi-Assets Margin está activo; V3 requiere margen por stablecoin.' : 'Margen por stablecoin confirmado.');
      add('MARGIN_POLICY', policy.marginMode === 'ISOLATED', policy.marginMode === 'ISOLATED' ? 'Política ISOLATED configurada.' : `Política ${policy.marginMode}: V3 requiere ISOLATED.`);
      const asset = diagnostic.assets.find(a => a.asset === policy.settlementAsset);
      // A diagnostic GET must not initiate protection replacement, cleanup or
      // emergency close. Ongoing maintenance owns those safety actions.
      await this.reconcileLive({ safetyActions: false });
      const positions = await db.Position.findAll({ where: { mode: 'LIVE', settlementAsset: policy.settlementAsset, status: activeStatuses } });
      const bot = await this.config();
      const financial = await this.financial({ ...bot.toJSON(), mode: 'LIVE', settlementAsset: policy.settlementAsset, policy }, positions);
      capital = await this.portfolio.state('LIVE', policy, financial, positions);
      external = capital.externalExposure;
      const {capitalAvailability,allocationMargin}=require('./accounting');
      const availability=capitalAvailability({...capital,observedAt:this.lastFinancialState?.at || new Date().toISOString()},allocationMargin(positions,policy.settlementAsset));
      // SAVE validates the authorization against fresh Binance balances. At
      // runtime it is a ceiling, never a minimum wallet/equity requirement.
      const allocationValid = Number.isFinite(Number(policy.allocatedCapital)) && Number(policy.allocatedCapital) > 0;
      add('ALLOCATED_CAPITAL', allocationValid, allocationValid ? 'Autorización de capital configurada.' : 'Asigne un capital mayor que cero para iniciar LIVE.');
      const capitalValid = asset && Number.isFinite(Number(capital.operatingCapital)) && Number(capital.operatingCapital) > 0 && Number(capital.riskBasis) > 0;
      add('OPERATING_CAPITAL', capitalValid, capitalValid ? 'Capital operativo respaldado por patrimonio propio y saldo Binance actuales.' : 'No hay capital operativo utilizable para operar.',
        {...availability,settlementAsset:policy.settlementAsset,binanceAvailable:capital.accountAvailable,allocatedCapital:n(policy.allocatedCapital),
          authorizedCapital:capital.authorizedCapital,initialEquity:capital.initialEquity,botEquity:capital.botEquity,realizedBotEquity:capital.realizedBotEquity,
          operatingCapital:capital.operatingCapital,riskBasis:capital.riskBasis,reservedMargin:capital.reservedMargin,availableCapital:capital.availableCapital,
          usedV3Margin:capital.usedMargin,riskLockReason:capitalValid?null:'INSUFFICIENT_CAPITAL'});
      add('EXTERNAL_POSITIONS', external.compatible, external.count ? external.compatible ? 'Exposición externa evaluada: conserva presupuesto de seguridad de cuenta. Cada entrada comprobará contrato, dirección y correlación.' : external.reasons.join(' ') : 'No hay posiciones externas en la stablecoin seleccionada.', { count: external.count, estimatedRisk: external.estimatedRisk, accountRisk: external.accountRisk, accountRiskLimit: external.limits.totalRisk, riskLockReason: external.compatible ? null : 'EXTERNAL_EXPOSURE' });
      const filtersReady = diagnostic.exchangeSample?.tick && diagnostic.exchangeSample?.step;
      add('EXCHANGE_FILTERS', filtersReady, filtersReady ? 'Filtros de precio y cantidad cargados.' : 'No se confirmaron los filtros de precio y cantidad.');
      add('LEVERAGE_BRACKETS', diagnostic.exchangeSample?.brackets > 0, diagnostic.exchangeSample?.brackets > 0 ? 'Tramos de notional y leverage cargados.' : 'No se confirmaron los tramos de leverage.');
      const unsafe = await db.Position.count({ where: { mode: 'LIVE', managedByBot: true, status: ['RECONCILING', 'MANUAL_REVIEW_REQUIRED', 'OPEN_UNPROTECTED'] } });
      add('RECONCILIATION', !unsafe, unsafe ? 'Existen posiciones propias sin reconciliar o con protección incompleta.' : 'Posiciones propias reconciliadas. Las externas permanecen sólo lectura.');
      add('RISK_UNLOCKED', capital.state !== 'RISK_LOCKED', capital.reason || 'Sin bloqueos financieros propios ni exposición externa incompatible.', { riskLockReason: capital.riskLockReason });
    } catch (error) { add(['COMMISSION_VALUATION_PENDING','BINANCE_FILL_UNKNOWN'].includes(error.code) ? error.code : diagnostic ? 'ACCOUNT_EVALUATION' : 'BINANCE_REST', false, error.message, {code:String(safeException(error).code||'BINANCE_READ_ERROR')}); }
    const market = this.market.snapshot();
    return { ready: checks.every(c => c.ok), status: checks.every(c => c.ok) ? 'READY' : 'BLOCKED', liveAvailability: cfg.liveEnabled ? 'ENABLED' : 'DISABLED_BY_SERVER', checks, fulfilled: checks.filter(c => c.ok).length, total: checks.length, capital, externalExposure: external, readOnly: true, marketReady: market.state === 'CONNECTED', marketNote: 'Al iniciar se conectará el WebSocket y se exigirán datos frescos antes de RUNNING.', diagnostic, requiresExplicitConfirmation: true, orderPermissionsValidated: false };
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
    const bot = await this.config();
    this.stopping = true;
    try {
      this.marketRecoveryPending = false;
      clearInterval(this.scanTimer);
      this.scanTimer = null;
      this.opportunities.clear();
      await this.setState(
        "STOPPED",
        "Entradas detenidas; posiciones siguen gestionadas.",
      );
      // STOP closes admission immediately, but must retain transition ownership
      // until old discovery/start jobs settle. Otherwise SAVE/PLAY can inherit
      // a scan hydrated under the previous configuration or reopen old streams.
      await Promise.allSettled([this.scanPromise,this.decidePromise,this.marketSubscriptionSync,this.startPromise]);
      const paper = await db.Position.findAll({
        where: { mode: bot.mode, settlementAsset: bot.settlementAsset, managedByBot: true, status: "OPEN_PROTECTED" },
      }),
      watched = await this.marketSubscriptionSymbols(bot, paper, []);
      if (watched.length) await this.market.watch(watched);
      else this.market.stop();
    } finally {
      this.stopping = Boolean(this.shuttingDown);
    }
    return this.snapshot();
  }
  async scan(administrative = false) {
    if (this.databasePersistence().blocked) return { canceled: true, reason: 'DB_PERSISTENCE_BLOCKED' };
    if (this.shuttingDown) return { canceled: true };
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this.performScan(administrative).finally(() => {
      this.scanPromise = null;
      this.scanActivity = null;
    });
    return this.scanPromise;
  }
  async performScan(administrative = false) {
    const scanStarted=Date.now(),cpuStarted=process.cpuUsage(),requestsStarted=this.binance.publicRequestCount??null;
    const bot = await this.config(),
      policy = this.policy(bot);
    if (!administrative && (this.stopping || this.contextBusy)) return { canceled: true };
    this.scanActivity = 'MARKETS';
    this.cycleId = randomUUID();
    const top = await this.universe.refresh(policy),
      ranked = [];
    if(this.stopping||this.shuttingDown)return {canceled:true,reason:'ENGINE_STOPPING'};
    // One active-episode read per scan, not one full JSON read per symbol/tick.
    const episodeContext=await this.measurementContext(bot);
    this.activeEpisodeCache={key:[bot.mode,bot.settlementAsset,bot.paperGeneration].join(':'),rows:Object.hasOwn(db,'Opportunity')?await db.Opportunity.findAll({where:{...require('./measurement').measurementWhere(episodeContext,'Opportunity'),status:[...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES]}}):[]};
    const dataFailures=[];
    let index = 0;
    const workers = Array.from(
      { length: Math.min(4, top.length) },
      async () => {
        while (index < top.length) {
          if(this.stopping||this.shuttingDown)return;
          const item = top[index++];
          let featuresReady=false;
          try {
            await this.market.hydrate(item.symbol, undefined, { reuse: true });
            if(this.stopping||this.shuttingDown)return;
            const features = this.market.features(item.symbol);
            if (!features){const failure=this.market.featureErrors?.get(item.symbol);throw Object.assign(Error(failure?.message||'Timeframes incompletos o stale.'),{code:failure?.code||'MARKET_FEATURES_UNAVAILABLE'});}
            featuresReady=true;
            const regime = classify(features,policy),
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
            await db.MarketSnapshot.create(require('./market-snapshot-persistence').record({
              mode: bot.mode,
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
                ...({ regimeEvidence: { name: regime.name, quality: regime.regimeQuality ?? regime.confidence, confidence: regime.confidence, scale: '0_100_HEURISTIC', formula: 'SEPARATION_EFFICIENCY_V3_PRO' } }),
              },
              // OHLC/MTF payload has no consumer here. Executed setups retain
              // their full entry context in Opportunity, Decision and Position.
            }));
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
            if (require('./database-persistence-health').databaseError(error)) { await this.fail(error, 'SCANNER'); throw error; }
            await this.events.add('SCAN_ANALYSIS_FAILURE',item.symbol+': '+error.message,'WARN',{symbol:item.symbol,stage:featuresReady?'ANALYSIS':'FEATURES',reason:error.code||'UNCLASSIFIED_ANALYSIS_ERROR',message:error.message}).catch(()=>{});
            if(!featuresReady)dataFailures.push(item.symbol);
            await this.journal(item.symbol, null, "NO_SETUP", [
              `Datos insuficientes: ${error.message}`,
            ]);
          }
        }
      },
    );
    // A rejected worker does not cancel its peers. Retain scan ownership until
    // every worker has settled, so finally cannot admit an overlapping scan.
    const completed = await Promise.allSettled(workers);
    const failed = completed.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    if(this.stopping||this.shuttingDown)return {canceled:true,reason:'ENGINE_STOPPING'};
    const residence = n(policy.watchMinResidenceMinutes) * 60000,
      chosen = require('./scanner-scope').select(ranked, this.scanner, this.watchResidence, policy),
      now = Date.now(),
      old = new Set(this.watchRows.map((x) => x.symbol));
    for (const row of chosen)
      if (!this.watchResidence.has(row.symbol))
        this.watchResidence.set(row.symbol, now);
    for (const symbol of [...this.watchResidence.keys()])
      if (!chosen.some((x) => x.symbol === symbol))
        this.watchResidence.delete(symbol);
    this.watchRows = chosen;
    this.scanActivity = 'ACTIVE_WATCH';
    if (
      chosen.some((x) => !old.has(x.symbol)) ||
      [...old].some((x) => !chosen.some((y) => y.symbol === x))
    )
      await this.events.add(
        "WATCHLIST_CHANGED",
        `Active Watch: ${chosen.map((x) => `${x.symbol} ${x.watchPriorityScore}`).join(", ")}.`,
        "INFO",
        ...([{observedAt:now,promoted:chosen.filter(x=>!old.has(x.symbol)).map(x=>({symbol:x.symbol,eventPromotion:Boolean(x.eventPromotion),sourceObservedAt:x.features?.['5m']?.lastUpdated??null,selectionLagMs:Number.isFinite(x.features?.['5m']?.lastUpdated)?Math.max(0,now-x.features['5m'].lastUpdated):null})),lagMeaning:'LAST_OBSERVATION_TO_WATCH_NOT_SETUP_ONSET'}]),
      );
    const open = await db.Position.findAll({
      where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: "OPEN_PROTECTED" },
    });
    for(const position of open)this.exits?.trackPosition?.(position);
    this.positionIndexReady=true;
    if (["RUNNING", "PAUSED", "DEGRADED"].includes(bot.state) && this.market.active)
      await this.market.watch(await this.marketSubscriptionSymbols(bot, open, chosen));
    this.lastScan = new Date();
    this.lastAnalyzedCount = ranked.length;
    const cpu=process.cpuUsage(cpuStarted),memory=process.memoryUsage();
    this.scanDiagnostics={...this.universe.diagnostics,excludedByData:(this.universe.diagnostics?.excludedByData||0)+dataFailures.length,
      analysisDataFailures:dataFailures,analyzedAttempted:top.length,analyzed:ranked.length,eligible:this.universe.rows.filter(x=>x.eligible).length,
      activeWatch:chosen.length,wsSubscriptions:this.market.streams?.size??null,durationMs:Date.now()-scanStarted,cpuMs:(cpu.user+cpu.system)/1000,
      rssBytes:memory.rss,heapUsedBytes:memory.heapUsed,publicRequests:requestsStarted==null?null:this.binance.publicRequestCount-requestsStarted,
      estimatedKlineWeight:top.length*8,cycleId:this.cycleId};
    this.scanDiagnostics.localScalping={model:require('./scalping').MODEL,eventCandidates:ranked.filter(x=>x.eventPromotion).length,notPromoted:ranked.filter(x=>x.eventPromotion&&!chosen.some(c=>c.symbol===x.symbol)).slice(0,5).map(x=>x.symbol),lostProfitability:'NOT_INFERRED'};
    await this.events.add(
      "SCAN_COMPLETED",
      `${ranked.length} analizados; Active Watch ${chosen.length}.`,
      'INFO', {mode:bot.mode,scanner:this.scanDiagnostics},
    );
    return {
      total: this.universe.total,
      eligible: this.universe.rows.filter((x) => x.eligible).length,
      analyzed: ranked.length,
      watchlist: [...chosen].sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore).map((x) => ({
        symbol: x.symbol,
        score: x.watchPriorityScore,
      })),
    };
  }
  managedSymbol(symbol) { return !this.positionIndexReady || [...this.exits?.observedPositions?.values() || []].some(point=>point.position.symbol===symbol) || [...this.execution?.paperStopRecovery?.values() || []].includes(symbol); }
  async onTick(symbol, candle) {
    if(this.tickScheduler){if(this.shuttingDown)return;this.exits.observeCandle?.(symbol,candle);return this.tickScheduler.enqueue(symbol,candle);}
    return this.processTick(symbol,candle);
  }
  async processTick(symbol, candle) {
    if (this.shuttingDown) return;
    // Capture contract observations, including provably post-fill OHLC extrema,
    // before pendingTicks coalesces updates. Management execution stays separate.
    if(candle.eventTime!=null)this.exits.observeCandle?.(symbol,candle);
    this.pendingTicks.set(symbol, candle);
    if (this.databasePersistence().blocked && !this.databasePersistence().writeReady) return;
    if (cfg.databaseLeaseReady === false) return;
    if(this.execution?.reconciling)return;
    if (this.tickBusy.has(symbol)) return;
    this.tickBusy.add(symbol);
    try {
      while (this.pendingTicks.has(symbol)) {
        this.analysisBusy?.delete(symbol);
        if (cfg.databaseLeaseReady === false) return;
        const current = this.pendingTicks.get(symbol);
        this.pendingTicks.delete(symbol);
        if(current.eventTime!=null && (Date.now()-Number(current.eventTime)>cfg.staleMs || Number(current.eventTime)>Date.now()+1000)){require('./technical-metrics').metrics.count('expiredQueuedTicks');continue;}
        let managementFeatures = null;
        try { if (this.market.timeframeFresh(symbol)) managementFeatures = this.market.features(symbol,current); } catch { /* Hard stops remain active without optional trailing structure. */ }
        if (!this.market.fresh(symbol)) continue;
        const exitMarket = this.universe.get(symbol);
        const executionContext = exitMarket ? { spreadPct: exitMarket.spreadPct, quoteVolume: exitMarket.quoteVolume, volatility: managementFeatures?.['5m']?.atrPct ?? exitMarket.volatility, source: 'LAST_PUBLIC_SCAN_AND_CURRENT_FEATURES' } : null;
        if(this.managedSymbol(symbol))await this.exits.onPrice(symbol, current.close, Date.now(), managementFeatures, executionContext, current);
        // Discovery reuses confirmed configuration; financial decisions always validate durable state.
        const bot = this.analysisBot || await this.config();
        if (
          this.storageHealth?.snapshot().blockNewEntries || this.databaseBlocked || this.databasePersistence().blocked || cfg.databaseLeaseReady === false ||
          this.stopping ||
          bot.state !== "RUNNING" ||
          Array.isArray(this.watchRows) && !this.watchRows.some(row=>row.symbol===symbol) ||
          !this.market.fresh(symbol) ||
          !this.market.timeframeFresh(symbol) ||
          this.market.lock || !this.marketReady() || this.market.diagnose?.(symbol).fresh === false
        )
          continue;
        const policy = this.policy(bot),
          features = managementFeatures || this.market.features(symbol,current),
          market = this.universe.get(symbol);
        if (!features || !market?.eligible || !require('./strategy-policy-update').readiness(bot.policy).ready) continue;
        this.analysisBusy?.add(symbol);
        await this.restoreStrategyEpisodes(symbol,bot);
        const observationBefore = decisionObservation.capture(this.strategies, symbol);
        const regime = classify(features,policy),
          result = this.strategies.detectDetailed(
            symbol,
            regime,
            features,
            { ...market, mode: bot.mode },
            policy,
            Number(current.observedAt)||Date.now(),
          );
        const observedAt = Date.now();
        this.evaluatedSymbols ||= new Map();this.evaluatedSymbols.set(symbol,observedAt);
        require('./technical-metrics').metrics.count('strategyEvaluationSymbols');
        for(const outcome of result.outcomes||[])require('./technical-metrics').metrics.count('detectorOutcome.'+outcome.strategy+'.'+outcome.status);
        this.features.set(symbol, features);
        this.regimes.set(symbol, regime);
        await this.strategyTransitions(symbol, result.outcomes, policy);
        if (await this.observeDetection(observationBefore, result, symbol, features, policy, observedAt, bot) === false) continue;
        for(const detected of result.detected||[])await this.persistOpportunity(detected,detected.localSetup?.model===require('./scalping').MODEL?'WATCHING':"DETECTED");
        const diagnostic = result.outcomes.find(item => item.strategy === 'TREND_PULLBACK' && item.setupTrace);
        const diagnosticSlot = features['5m']?.openTime;
        if (diagnostic && !result.opportunities.length && this.diagnosticSlots.get(symbol) !== diagnosticSlot) {
          this.diagnosticSlots.set(symbol, diagnosticSlot);
          await this.journal(symbol, null, 'NO_SETUP', [diagnostic.reason], { ...features, setupTrace: diagnostic.setupTrace,candidateEvaluation:diagnostic.candidateEvaluation,viabilityEvidence:diagnostic.viabilityEvidence }, regime);
        }
        await this.learningStatistics(bot, policy);
        for (const raw of result.opportunities) {
          if(raw.nextAdmissionAt>Date.now())continue;
          const historical = this.learning.adjustment(
              this.cachedLearning.stats,
              raw,
            ),
            op = scoring.score(
              { ...raw, historicalMultiplier: historical.multiplier, learning: historical },
              {
                historicalAdjustment: historical.points,
                policy,mode:bot.mode,
                weights: {},
              },
            );
          this.opportunities.set(op.id, op);
          await this.persistOpportunity(op, "WATCHING", bot);
          if (op.lifecycleTerminal) { this.opportunities.delete(op.id); continue; }
          await this.journal(
            symbol,
            op,
            "WATCHING",
            op.reasons,
            features,
            regime,
            null,
            null,
            bot,
          );
        }
        if (result.opportunities.length && !this.decidePromise)
          this.decidePromise = wait(require('./algorithm-contract').localScalpingBatchMs)
            .then(() => this.decide())
            .catch((error) => this.fail(error, 'DECISION'))
            .finally(() => {
              this.decidePromise = null;
            });
      }
    } finally {
      this.tickBusy.delete(symbol);
      this.analysisBusy?.delete(symbol);
    }
  }
  validateOpportunity(op, policy, mode=policy.mode||'LIVE') {
    delete op.strategyViabilityPassedAt;
    if(op.mode!=null&&op.mode!==mode)return {valid:false,status:'REJECTED_STRATEGY_POLICY',reason:'OPPORTUNITY_MODE_MISMATCH'};
    if(Array.isArray(this.watchRows)&&!this.watchRows.some(row=>row.symbol===op.symbol))return {valid:false,status:'REJECTED_STALE',reason:'OUTSIDE_ACTIVE_WATCH'};
    if(!require('./strategy-policy-update').readiness(policy).ready)return {valid:false,status:'REJECTED_STRATEGY_POLICY',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'};
    if(op.localSetup?.model!==require('./scalping').MODEL||op.localSetup?.strategyRevision!==policy.strategyRevision)return {valid:false,status:'REJECTED_STRATEGY_POLICY',reason:'OBSOLETE_STRATEGY_EPISODE'};
    if (op.validUntil <= Date.now())
      return {
        valid: false,
        status: "EXPIRED",
        reason: "La oportunidad venció.",
      };
    if (!this.market.fresh(op.symbol) || !this.market.timeframeFresh(op.symbol) || this.market.diagnose?.(op.symbol).fresh === false)
      return {
        valid: false,
        status: "REJECTED_STALE",
        reason: "Los datos de mercado o algún timeframe están desactualizados.",
      };
    const market = this.universe.get(op.symbol),
      features = this.market.features(op.symbol) || this.features.get(op.symbol),
      regime = features ? require('./scalping').regimeForOpportunity(classify(features,policy),features,policy,op) : null,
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
    // An eligibility flag can outlive the quote that justified it. Never turn
    // absent current entry-cost inputs into zero spread/funding or liquidity.
    const knownCost=value=>(typeof value==='number'||typeof value==='string'&&value.trim()!=='')&&Number.isFinite(Number(value));
    if(op.strategy!=='PAPER_TEST'&&(![market.spreadPct,market.quoteVolume,market.funding].every(knownCost)||
      Number(market.spreadPct)<0||!(Number(market.quoteVolume)>0)))
      return {valid:false,status:'REJECTED_STALE',reason:'MARKET_COST_CONTEXT_MISSING'};
    if(price&&op.localSetup?.model===require('./scalping').MODEL&&(price-Number(op.invalidationPrice))*(op.direction==='LONG'?1:-1)<=0)return {valid:false,status:'INVALIDATED',reason:'SCALP_STOP_INVALIDATED'};
    if(op.localSetup?.model===require('./scalping').MODEL&&require('./scalping').context(features,policy,op.direction).code==='LOCAL_CONTEXT_INCOMPLETE')return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'SCALP_CONTEXT_INCOMPLETE'};
    if (regime?.name !== op.regime && !(op.strategy==='MEAN_REVERSION'&&require('./scalping').meanReversionEligible(regime)))
      return {
        valid: false,
        status: "INVALIDATED",
        reason: `El régimen cambió de ${op.regime} a ${regime?.name || "desconocido"}.`,
      };
    if (op.strategy !== 'PAPER_TEST' && !this.strategies.selectorResult(regime, features, policy).some(item => item.strategy === op.strategy && item.eligible && (!item.direction || item.direction === op.direction)))
      return { valid: false, status: 'INVALIDATED', reason: 'La estrategia dejó de ser elegible en el régimen/volatilidad actual.' };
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
    if(op.strategy!=='PAPER_TEST'){
      // The same frozen episode must remain active before final admission.
      const current=this.strategies.alphaPending?.get(`${op.symbol}:${op.strategy}`)?.raw;
      if(!current||current.id!==op.id||current.signalStage!=='CONFIRMED'||current.confirmation?.conditionValidSince!==op.confirmation?.conditionValidSince)
        return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'La confirmación vigente desapareció o se reinició.'};
      const checked=this.strategies.revalidateOpportunity({...op,spreadPct:n(market.spreadPct)},regime,features,policy);
      if(!checked.valid){
        op.featuresSnapshot={...op.featuresSnapshot,viabilityEvidence:checked.viabilityEvidence};
        if(checked.reason?.includes('RSI_RECOVERY_')&&current.id===op.id)this.strategies.alphaPending.delete(`${op.symbol}:${op.strategy}`);
        if(checked.reason?.includes('PULLBACK_LOCAL_STRUCTURE_BREACHED')&&current.id===op.id){this.strategies.alphaPending.delete(`${op.symbol}:${op.strategy}`);this.strategies.pullbackTrace.states.delete(op.symbol);}
        return checked;
      }
      Object.assign(op,checked.opportunity);
      op.strategyViabilityPassedAt=Date.now();
    }
    const target = n(op.targetCandidates?.[0]);
    if (price && target && (op.direction === 'LONG' ? price >= target : price <= target))
      return { valid: false, status: 'INVALIDATED', reason: 'El precio alcanzó el objetivo antes de la entrada.' };
    if (price) {
      // MARKET sizing/PAPER fills must use the fresh execution reference, not
      // the detection price from before the batch delay. Keep the original
      // signal reference for historical explanation; stops/targets stay fixed.
      op.signalEntryReference ??= op.entryReference;
      op.entryReference = price;
      op.stopDistancePct = Math.abs(price - n(op.invalidationPrice)) / price * 100;
      op.expectedRR = target ? Math.abs(target - price) / Math.abs(price - n(op.invalidationPrice)) : op.expectedRR;
    }
    op.spreadPct = n(market.spreadPct);
    op.spreadObservedAt=market.observedAt??null;op.liquidityObservedAt=market.observedAt??null;op.volatilityObservedAt=features?.['5m']?.observedAt??null;
    op.funding = n(market.funding);
    op.nextFundingTime = market.nextFundingTime;
    op.liquidity = n(market.liquidityProxy);
    op.quoteVolume = n(market.quoteVolume);
    op.volatility = n(features?.['5m']?.atrPct);
    op.fundingIntervalHours = market.fundingIntervalHours || 8;
    op.fundingIntervalSource = market.fundingIntervalSource || 'ESTIMATED_8H';
    if(['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'].includes(op.strategy)){
      const economic=this.entryEconomics(op,policy,{mode});
      if(!economic.accepted)return {valid:false,status:economic.reason,reason:economic.reason};
    }
    return { valid: true };
  }
  entryEconomics(op,policy,options={}) {
    const result=require('./live-fees').economicViability(op,policy,options);
    op.featuresSnapshot={...op.featuresSnapshot,economicViability:result.evidence};
    op.revalidation={...op.revalidation,economicViability:result.evidence};
    if (!result.accepted) {
      const rejection = decisionObservation.netEconomicsRejection(op, result.evidence, result.reason);
      if (rejection) op.rejectionEvidence = rejection;
    } else delete op.rejectionEvidence;
    return result;
  }
  opportunityView(opportunity) {
    const view = opportunity.toJSON ? opportunity.toJSON() : opportunity;
    const filters = view.features?.exchangeFilters || view.featuresSnapshot?.exchangeFilters || this.universe.get(view.symbol)?.filters || [];
    const cached = this.binance.filters?.get(view.symbol);
    return { ...view, tickSize: cached?.tick || filters.find(f=>f.filterType==='PRICE_FILTER')?.tickSize, stepSize: cached?.step || filters.find(f=>f.filterType==='MARKET_LOT_SIZE' && n(f.stepSize)>0)?.stepSize || filters.find(f=>f.filterType==='LOT_SIZE')?.stepSize };
  }
  positionView(position) {
    const last = this.market.books.get(position.symbol)?.["5m"]?.at(-1)?.close;
    const view = positionMetrics(position, last, this.market.fresh(position.symbol));
    const metadata = this.universe.get(position.symbol), filters = metadata?.filters || [];
    const cached = this.binance.filters?.get(position.symbol);
    const enriched = { ...view, ...(this.exits.checkpoints.get(position.id)?.values || {}), ...(isExternal(position) ? { external: true, currentR: null, externalExposure: externalPositionExposure(position) } : {}), tickSize: view.tickSize || cached?.tick || filters.find(f => f.filterType === 'PRICE_FILTER')?.tickSize || position.exchangeSnapshot?.tick || position.exchangeSnapshot?.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize || position.thesis?.opportunity?.featuresSnapshot?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize, stepSize: view.stepSize || cached?.step || filters.find(f => f.filterType === 'MARKET_LOT_SIZE' && n(f.stepSize) > 0)?.stepSize || filters.find(f => f.filterType === 'LOT_SIZE')?.stepSize };
    if(position.mode==='PAPER'&&position.exitState?.recovery?.status==='MANUAL_REVIEW_REQUIRED')enriched.paperRecoveryLevels=require('./paper-recovery').recoveryLevels(position);
    const audit = projectPositionHistory(enriched);
    return audit ? { ...enriched, initialExposure: audit.initialExposure, currentExposure: audit.currentExposure, realizedResult: audit.realizedResult, unrealizedResult: audit.unrealizedResult, riskEvolution: audit.riskEvolution, stopEvolution: audit.stopEvolution, managementState: audit.managementState } : enriched;
  }
  async liveCapitalAvailability(settlementAsset) {
    const raw=await this.binance.account(),asset=raw.assets?.find(a=>a.asset===settlementAsset);
    if (!asset) throw Object.assign(Error('Binance no confirmó el saldo de la moneda seleccionada.'),{code:'LIVE_ACCOUNT_UNAVAILABLE',status:409});
    const positions=await db.Position.findAll({where:{mode:'LIVE',settlementAsset,managedByBot:true,status:'OPEN_PROTECTED'}});
    const {capitalAvailability,allocationMargin}=require('./accounting');
    return {...capitalAvailability({walletBalance:asset.walletBalance,accountEquity:asset.marginBalance,
      accountAvailable:asset.availableBalance,observedAt:new Date().toISOString()},allocationMargin(positions,settlementAsset)),settlementAsset};
  }
  async financial(bot, positions, presentation = {}) {
    this.healthPositions={mode:bot.mode,settlementAsset:bot.settlementAsset,positions,at:new Date().toISOString()};
    const views = presentation.positionViews || positions.map(p => this.positionView(p));
    let account;
    if (bot.mode === 'PAPER') {
      const unrealized = views.reduce((sum, p) => sum + n(p.unrealizedPnl), 0);
      account = { walletBalance: n(bot.paperBalance), accountEquity: n(bot.paperBalance) + unrealized, accountAvailable: n(bot.paperBalance) + unrealized - views.reduce((sum, p) => sum + n(p.margin), 0) };
      this.accountAssets = [{ asset: bot.settlementAsset, walletBalance: n(bot.paperBalance), accountEquity: account.accountEquity, availableBalance: Math.max(0, account.accountAvailable), usedMargin: views.reduce((sum, p) => sum + n(p.margin), 0), orderMargin: 0, unrealizedPnl: unrealized }];
    } else {
      const raw = await this.binance.account();
      this.accountAssets = (raw.assets || []).filter(a => ['USDT', 'USDC'].includes(a.asset)).map(a => ({ asset: a.asset, walletBalance: n(a.walletBalance), accountEquity: n(a.marginBalance ?? n(a.walletBalance) + n(a.unrealizedProfit)), availableBalance: n(a.availableBalance), usedMargin: n(a.positionInitialMargin), orderMargin: n(a.openOrderInitialMargin), unrealizedPnl: n(a.unrealizedProfit) }));
      const asset = raw.assets?.find(a => a.asset === bot.settlementAsset);
      if (!asset) throw Object.assign(Error(`Binance no devuelve saldo ${bot.settlementAsset}.`), { code: 'SETTLEMENT_BALANCE_UNAVAILABLE' });
      account = { walletBalance: n(asset.walletBalance), accountEquity: n(asset.marginBalance ?? n(asset.walletBalance) + n(asset.unrealizedProfit)), accountAvailable: n(asset.availableBalance) };
    }
    presentation.accountAssets = this.accountAssets;
    const financial = await this.accounting.snapshot(bot, account, views, presentation.now || new Date(), presentation);
    this.lastFinancialState = { at: new Date().toISOString(), mode: bot.mode, state: bot.state, settlementAsset: bot.settlementAsset,
      account, financial, positions: views.map(p => ({ id: p.id, symbol: p.symbol, status: p.status, remainingQuantity: p.remainingQuantity, margin: p.margin, currentStop: p.currentStop, targetPrice: p.targetPrice, recovery: p.exitState?.recovery })) };
    return financial;
  }
  marketReady() {
    if(this.marketProcessingIncident)return false;
    if(this.market.entryReady)return this.market.entryReady();
    const state = this.market.snapshot();
    return state.globalFresh ?? (state.state === 'CONNECTED');
  }
  async prepareEntryAdmission(position, params, intent) {
    const reject = reason => {
      position.thesis={...position.thesis,finalAdmission:{...position.thesis?.finalAdmission,accepted:false,mode:position.mode,at:Date.now(),reason}};
      if(position.thesis?.finalQuantity)position.thesis={...position.thesis,finalQuantity:{...position.thesis.finalQuantity,rejectionReason:reason}};
      throw Object.assign(Error(`Entrada abortada antes de POST: ${reason}.`),
      { code: 'REJECTED_ENTRY_ADMISSION', admissionReason: reason, postNotSent: true }); };
    if (this.databasePersistence().blocked) reject('DB_PERSISTENCE_BLOCKED');
    if (this.storageHealth && (await this.storageHealth.check(true)).blockNewEntries) reject('MYSQL_STORAGE_UNSAFE');
    const admission = this.entryAdmissions?.get(position.thesis?.opportunity?.id);
    if (!admission) reject('ADMISSION_MISSING');
    const { op, policy, exchange } = admission, mode=position.mode, executionRevision = this.execution.revision || 0;
    const bot = await this.config();
    if(!require('./strategy-policy-update').readiness(bot.policy).ready)reject('STRATEGY_POLICY_UPDATE_REQUIRED');
    const persisted = op.dbId ? await db.Opportunity.findByPk(op.dbId) : null;
    const owned = await db.Position.findByPk(position.id);
    const orders = await db.Order.findAll({ where: {...liveExecutionState.pendingWhere,mode} });
    const positions = (await db.Position.findAll({ where: { mode, settlementAsset: bot.settlementAsset, status: activeStatuses } }))
      .filter(p => p.id !== position.id);
    const portfolio = await this.portfolio.state(mode, policy, await this.financial(bot, positions), positions);
    const economic=this.entryEconomics(op,policy,{mode,quantity:Number(params.quantity),exchange,liquidity:op.executionLiquidity,feeEstimate:exchange.accountCapabilities?.feeEstimate});
    await position.update({thesis:{...position.thesis,economicViability:economic.evidence}});
    if(!economic.accepted)reject(economic.reason);
    const proofAt = Date.now(), account = this.liveAccount, reconciliation = this.lastReconciliation;
    const {lotQuantity}=require('./live-orders');
    const lot=(exchange.filters||[]).find(f=>f.filterType==='MARKET_LOT_SIZE'&&Number(f.stepSize)>0)||
      (exchange.filters||[]).find(f=>f.filterType==='LOT_SIZE');
    const stepSize=lot?.stepSize||exchange.step;
    if(!stepSize)reject('EXCHANGE_FILTER');
    const prepared=lotQuantity(params.quantity,stepSize),preparedPlan=structuredClone(admission.plan);
    // The mutable Opportunity may already have a newer reference than the plan
    // that originally sized the intent. Keep that plan's actual price basis.
    const preparedReference=Number((preparedPlan.notional/preparedPlan.quantity).toPrecision(15));
    const preparedStop=Number((preparedReference+(op.direction==='LONG'?-1:1)*preparedPlan.riskUsd/preparedPlan.quantity).toPrecision(15));
    position.thesis={...position.thesis,finalQuantity:{preparedQuantity:prepared.quantity,preparedQuantitySteps:prepared.steps.toString(),
      finalAuthorizedQuantity:null,finalAuthorizedQuantitySteps:null,stepSize}};
    const revalidate = () => {
      if(!require('./shared-strategy-policy').readiness(bot).ready)reject('SHARED_STRATEGIES_DIVERGED');
      if (bot.mode !== mode || bot.state !== 'RUNNING' || this.degradation || this.stopping || this.starting ||
          this.contextBusy || this.closeAll?.busy || this.execution.entriesPausedByCloseAll ||
          admission.epoch !== this.entryAdmissionEpoch || admission.stateEpoch !== this.stateEpoch ||
          admission.revision !== bot.revision) reject('ENGINE_OR_CONFIGURATION_CHANGED');
      if (this.databaseBlocked || this.databasePersistence().blocked || this.leaseLossPending || cfg.databaseLeaseReady !== true || mode==='LIVE'&&!cfg.liveEnabled ||
          !this.execution.lock || executionRevision !== (this.execution.revision || 0) ||
          this.execution.reconciling || this.execution.recoveryGate || this.execution.closing?.size ||
          this.entryAdmissions.get(op.id) !== admission || !this.opportunityHandoffs?.has(op.id) ||
          !owned?.managedByBot || owned.mode !== mode || owned.symbol !== op.symbol || owned.status !== 'PENDING_ENTRY' ||
          intent.positionId !== position.id || intent.status !== 'SUBMITTING' || intent.clientOrderId !== params.newClientOrderId)
        reject('OWNERSHIP_OR_ADMISSION_LOST');
      if (!this.marketReady() || this.market.lock || !this.market.fresh(op.symbol) || !this.market.timeframeFresh(op.symbol) ||
          this.market.diagnose?.(op.symbol).fresh === false || !this.market.features(op.symbol) ||
          admission.symbolRevision !== (this.market.symbolRevision?.get(op.symbol) || 0)) reject('MARKET_NOT_FRESH');
      if (op.lifecycleTerminal || op.dbId && (!persisted || opportunityLifecycle.isTerminal(persisted) ||
          persisted.decisionHistory?.activeInstance !== op.id || !Number.isFinite(new Date(persisted.validUntil).getTime()) ||
          new Date(persisted.validUntil).getTime() <= Date.now()) ||
          this.observationJobs?.size || this.persistenceHealth().snapshot().state === 'DEGRADED') reject('DECISION_NOT_CURRENT');
      const valid = this.validateOpportunity(op, policy, mode);
      if (!valid.valid) {
        position.thesis={...position.thesis,entryAdmissionEvidence:op.featuresSnapshot?.viabilityEvidence,economicViability:op.featuresSnapshot?.economicViability};
        reject(valid.reason==='BREAKOUT_OVEREXPANDED_RETEST_REQUIRED'?valid.reason:['FROZEN_STOP_NOISE_INSUFFICIENT','RSI_RECOVERY_LOST','RSI_RECOVERY_EVIDENCE_MISSING','PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED','PULLBACK_STRUCTURE_AMBIGUOUS'].find(code=>valid.reason?.includes(code))||valid.status);
      }
      if (mode==='LIVE'&&(this.liveReconciliationPromise || this.lastReconciliation !== reconciliation || this.liveAccount !== account ||
          Date.now() - proofAt > cfg.staleMs || Date.now() < proofAt || this.liveRecoveryBlocker(positions, true) ||
          (this.unresolvedExecutionOrders || []).some(o => o.clientOrderId !== params.newClientOrderId) ||
          orders.some(o => o.clientOrderId !== params.newClientOrderId && liveExecutionState.unresolved(o)))) reject('RECONCILIATION_BLOCKER');
      if(Date.now()-proofAt>cfg.staleMs||Date.now()<proofAt)reject('ACCOUNT_STATE_EXPIRED');
      if(op.executionLiquidity?.accepted===false)reject(op.executionLiquidity.reason||'REJECTED_EXECUTION_LIQUIDITY');
      if(exchange.tick||(exchange.filters||[]).some(f=>f.filterType==='PRICE_FILTER')){
        const protection=require('./live-orders').entryProtection(op,exchange);
        op.stopPrice=protection.stopPrice;op.targetCandidates[0]=protection.targetPrice;op.referenceTarget=protection.targetPrice;
      }
      if(['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'].includes(op.strategy)){
        // Validate the actual exchange-rounded stop too, at the final admission.
        const noise=require('./strategy-conditions').stopNoise({...op,
          spreadPct:n(this.universe.get(op.symbol)?.spreadPct),
          featuresSnapshot:{...op.featuresSnapshot,exchangeFilters:exchange.filters}},this.market.features(op.symbol),policy);
        if(!noise.valid){
          const evidence={...op.featuresSnapshot?.viabilityEvidence,stopNoise:noise};
          op.featuresSnapshot={...op.featuresSnapshot,viabilityEvidence:evidence};
          position.thesis={...position.thesis,entryAdmissionEvidence:evidence};
          reject(noise.reason);
        }
        const historical=this.learning.adjustment(this.cachedLearning?.stats||[],op);
        Object.assign(op,scoring.score({...op,historicalMultiplier:historical.multiplier,learning:historical},{weights:{},policy,mode,economicContext:{quantity:Number(params.quantity),exchange,feeEstimate:exchange.accountCapabilities?.feeEstimate},
          correlation:this.portfolio.exposure(op,policy,portfolio,positions,this.features).maxCorrelation,historicalAdjustment:historical.points}));
        if(op.score<strategyMinScore(policy,op.strategy))reject('REJECTED_LOW_SCORE');
      }
      let plan = this.portfolio.plan(op, policy, portfolio, positions, this.features, {...exchange,mode});
      if(plan.accepted&&this.portfolio.prepareAdmissionPlan)plan=this.portfolio.prepareAdmissionPlan(op,plan,policy,portfolio,positions,this.features,{...exchange,mode});
      if (!plan.accepted) reject(plan.reason || 'RISK_ADMISSION_CHANGED');
      if(Number(plan.leverage)!==Number(position.leverage))reject('RISK_ADMISSION_CHANGED');
      const authorized=lotQuantity(plan.quantity,stepSize),current=lotQuantity(params.quantity,stepSize);
      const final=authorized.steps<current.steps?authorized:current;
      position.thesis={...position.thesis,finalQuantity:{...position.thesis.finalQuantity,
        finalCandidateQuantity:final.quantity,finalCandidateQuantitySteps:final.steps.toString(),quantityDifference:final.quantity-prepared.quantity}};
      if(final.steps>prepared.steps)reject('RISK_ADMISSION_CHANGED');
      const sizingPrice=require('./entry-pricing').projected(op,policy,mode);
      const finalPlan={...plan,quantity:final.quantity,notional:final.quantity*sizingPrice,
        margin:final.quantity*sizingPrice/Number(plan.leverage),riskUsd:final.quantity*Math.abs(sizingPrice-Number(op.stopPrice))};
      finalPlan.riskPct=finalPlan.riskUsd/Number(portfolio.riskBasis)*100;
      if(plan.sizing)finalPlan.sizing={...plan.sizing,quantity:final.quantity,authorizedNotional:finalPlan.notional,margin:finalPlan.margin,
        authorizedRiskUsd:finalPlan.riskUsd,effectiveRiskPct:finalPlan.riskPct,effectiveRiskFraction:finalPlan.riskUsd/plan.sizing.requestedRiskUsd};
      // Recheck the capped quantity too: keeping a smaller previous authorization
      // must still satisfy meaningful sizing, filters, budgets and available margin.
      const knownEntryFee=sizingPrice*final.quantity*Number(require('./live-fees').economicViability(op,policy,{mode,quantity:final.quantity,exchange,feeEstimate:exchange.accountCapabilities?.feeEstimate}).evidence.feeRatePct)/100;
      const risk=this.portfolio.validatePostFill({op,fillPrice:sizingPrice,entryCommission:knownEntryFee,quantity:final.quantity,leverage:plan.leverage,
        policy,portfolio,positions,featureMap:this.features,exchange,plan:finalPlan});
      if(!risk.accepted)reject(risk.violations?.[0]||risk.reason);
      const liquidity = op.executionLiquidity, price = Number(op.entryReference);
      if (!liquidity?.accepted || ![liquidity.at,liquidity.worstPrice,liquidity.maxSlippagePct,price].every(Number.isFinite) ||
          Date.now() - liquidity.at > cfg.staleMs || liquidity.at > Date.now() + 1000 ||
          (liquidity.worstPrice - price) * (op.direction === 'LONG' ? 1 : -1) / price * 100 > liquidity.maxSlippagePct)
        reject('EXECUTION_CONTEXT_EXPIRED');
      // The existing depth proof was acquired for at least this quantity. Reusing
      // its larger-order VWAP/worst price is conservative; no second depth GET.
      if(!Number.isFinite(Number(liquidity.quantity))||Number(liquidity.quantity)<=0||final.quantity>Number(liquidity.quantity))reject('EXECUTION_CONTEXT_EXPIRED');
      const economic=this.entryEconomics(op,policy,{mode,quantity:final.quantity,exchange,liquidity,feeEstimate:exchange.accountCapabilities?.feeEstimate});
      position.thesis={...position.thesis,economicViability:economic.evidence};
      if(!economic.accepted)reject(economic.reason);
      // Final quantity/lot rounding and fee capability must also be the Score
      // basis. Never authorize a larger quantity than today's unchanged sizer.
      Object.assign(op,scoring.score(op,{economicResult:economic,
        historicalAdjustment:op.scoreBreakdown?.historicalAdjustment||0,
        correlation:this.portfolio.exposure(op,policy,portfolio,positions,this.features).maxCorrelation}));
      if(op.score<strategyMinScore(policy,op.strategy))reject('REJECTED_LOW_SCORE');
      let scoredPlan=this.portfolio.plan(op,policy,portfolio,positions,this.features,{...exchange,mode});
      if(scoredPlan.accepted&&this.portfolio.prepareAdmissionPlan)scoredPlan=this.portfolio.prepareAdmissionPlan(op,scoredPlan,policy,portfolio,positions,this.features,{...exchange,mode});
      if(!scoredPlan.accepted)reject(scoredPlan.reason||'RISK_ADMISSION_CHANGED');
      if(lotQuantity(scoredPlan.quantity,stepSize).steps<final.steps)reject('RISK_ADMISSION_CHANGED');
      // Synchronous calculation can consume the last milliseconds of validity.
      if (!this.marketReady() || !this.market.fresh(op.symbol) || !this.market.timeframeFresh(op.symbol)) reject('MARKET_NOT_FRESH');
      if (op.validUntil <= Date.now()) reject('EXPIRED');
      const finalAdmission={accepted:true,at:Date.now(),mode,strategy:op.strategy,direction:op.direction,score:op.score,scoreBreakdown:op.scoreBreakdown,
        currentExecutablePrice:op.entryReference,stop:op.stopPrice,target:economic.evidence.targetPrice,structuralTarget:op.targetCandidates[0],scoreEconomics:op.scoreEconomics,leverage:finalPlan.leverage,
        quantity:final.quantity,quantitySteps:final.steps.toString(),stepSize,plannedRiskUsd:finalPlan.riskUsd,
        contractFilters:exchange.filters||[],accountCapabilities:exchange.accountCapabilities||null,brackets:exchange.brackets||[],
        depth:liquidity,economicViability:economic.evidence,viabilityEvidence:op.featuresSnapshot?.viabilityEvidence};
      position.thesis={...position.thesis,finalAdmission};
      if(Object.hasOwn(db,'TelemetrySnapshot')){try{this.telemetry.milestone(op,'FINAL_ADMISSION',{position,evidence:{economics:economic.evidence}});}catch{}}
      return {final,plan:finalPlan,economic,risk};
    };
    // Persistence may yield to another price. Settle any further downsize before
    // signing; the final synchronous check releases zero bytes if it changed again.
    const check=()=>{
      const result=revalidate();
      if(result.final.steps!==lotQuantity(intent.quantity,stepSize).steps||result.final.steps!==lotQuantity(params.quantity,stepSize).steps)
        reject('FINAL_QUANTITY_CHANGED');
      if(Number(position.stopPrice)!==Number(op.stopPrice)||Number(position.targetPrice)!==Number(op.targetCandidates[0]))
        reject('FINAL_PROTECTION_CHANGED');
      return result;
    };
    check.riskContext={portfolio,positions,featureMap:this.features,exchange};
    const financialBalance=Number(bot.paperBalance);
    check.verifyFinancialState=current=>{
      if(current.mode!==mode||current.state!=='RUNNING'||current.revision!==bot.revision)reject('ENGINE_OR_CONFIGURATION_CHANGED');
      if(mode==='PAPER'&&Number(current.paperBalance)!==financialBalance)reject('ACCOUNT_STATE_CHANGED');
    };
    check.prepare=async()=>{
      const {final,plan,economic}=revalidate();
      const differences=[
        ...(preparedReference!==Number(op.entryReference)?['ENTRY_REFERENCE_CHANGED']:[]),
        ...(preparedStop!==Number(op.stopPrice)?['STOP_REFERENCE_REVALIDATED']:[]),
        ...(preparedPlan.sizing?.riskBasis!==plan.sizing?.riskBasis?['RISK_BASIS_CHANGED']:[]),
        ...(preparedPlan.sizing?.requestedRiskUsd!==plan.sizing?.requestedRiskUsd?['REQUESTED_RISK_CHANGED']:[]),
        ...(preparedPlan.sizing?.bindingConstraint!==plan.sizing?.bindingConstraint?['BINDING_CONSTRAINT_CHANGED']:[])];
      const evidence={preparedQuantity:prepared.quantity,preparedQuantitySteps:prepared.steps.toString(),
        finalAuthorizedQuantity:final.quantity,finalAuthorizedQuantitySteps:final.steps.toString(),stepSize,
        quantityDifference:final.quantity-prepared.quantity,quantityDifferenceReason:final.steps<prepared.steps?
          (differences.join('|')||'FINAL_RISK_ALLOCATION_CHANGED'):'SAME_LOT_UNITS',
        reasonCode:final.steps<prepared.steps?'FINAL_QUANTITY_DOWNSIZED':'FINAL_QUANTITY_UNCHANGED',
        preparedEntryReference:preparedReference,finalEntryReference:Number(op.entryReference),preparedStopReference:preparedStop,finalStopReference:Number(op.stopPrice),
        preparedRiskBasis:preparedPlan.sizing?.riskBasis??null,finalRiskBasis:plan.sizing?.riskBasis??null,at:new Date().toISOString()};
      const values={quantity:final.quantity,remainingQuantity:final.quantity,entryPrice:op.entryReference,expectedEntryPrice:op.entryReference,notional:plan.notional,margin:plan.margin,
        plannedRiskUsd:plan.riskUsd,initialRiskUsd:plan.riskUsd,stopPrice:op.stopPrice,currentStop:op.stopPrice,targetPrice:op.targetCandidates[0],thesis:{...position.thesis,allocation:plan,
          finalQuantity:evidence,economicViability:economic.evidence,entryAdmissionEvidence:op.featuresSnapshot?.viabilityEvidence}};
      await db.sequelize.transaction(async transaction=>{
        const ownedNow=await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE});
        const intentNow=await db.Order.findOne({where:{clientOrderId:intent.clientOrderId,positionId:position.id},transaction,lock:transaction.LOCK.UPDATE});
        if(!ownedNow?.managedByBot||ownedNow.status!=='PENDING_ENTRY'||intentNow?.status!=='SUBMITTING'||cfg.databaseLeaseReady!==true)
          reject('OWNERSHIP_OR_ADMISSION_LOST');
        await ownedNow.update(values,{transaction});
        await intentNow.update({quantity:final.quantity},{transaction});
      });
      position.set(values);intent.set({quantity:final.quantity});params.quantity=final.text;
      Object.assign(admission.plan,plan);
      if(admission.riskContext)Object.assign(admission.riskContext,{portfolio,positions,featureMap:this.features});
    };
    return check;
  }
  async decide(explicit = null) {
    if (this.databasePersistence().blocked) return;
    if (this.shuttingDown) return;
    if (this.decisionBusy) {
      if (explicit)
        throw Object.assign(Error("Ya se está evaluando otra decisión."), {
          status: 409,
          code: "DECISION_BUSY",
        });
      return;
    }
    this.decisionBusy = true;
    try {
      // Acquire synchronously, before the first await: all entry paths share it.
      const bot = await this.config();
      if (this.storageHealth?.snapshot().blockNewEntries || this.databaseBlocked || cfg.databaseLeaseReady === false || this.stopping || this.contextBusy || this.closeAll?.busy || bot.state !== 'RUNNING' || this.market.lock || (!explicit && !this.opportunities.size)) return;
      const policy = this.policy(bot);
      require('./strategy-policy-update').assertCurrent(bot.policy);
      require('./shared-strategy-policy').assertReady(bot);
      this.validatePolicy(policy);
      await this.learningStatistics(bot, policy);
      const observedCandidates = explicit
        ? [explicit]
        : [...this.opportunities.values()];
      if (!explicit) this.opportunities.clear();
      // Intrabar updates of one thesis are not independent opportunities.
      const latest = new Map();
      for (const op of observedCandidates) {
        const key = op.dbId || `${op.symbol}:${op.strategy}:${op.direction}`;
        if (!latest.has(key) || n(op.timestamp) >= n(latest.get(key).timestamp)) latest.set(key,op);
      }
      const candidates = [...latest.values()].filter(op=>!(op.nextAdmissionAt>Date.now()));
      if(!candidates.length)return;
      let positions = await db.Position.findAll({
        where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: activeStatuses },
      });
      let equity = await this.financial(bot, positions);
      let portfolio = await this.portfolio.state(
        bot.mode,
        policy,
        equity,
        positions,
      );
      const prepared = [];

      for (const candidate of candidates) {
        if(this.evaluatingOpportunity?.symbol!==candidate.symbol)this.evaluatingOpportunity={symbol:candidate.symbol,since:Date.now()};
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
        if (raw.lifecycleTerminal || raw.dbId && opportunityLifecycle.isTerminal(await db.Opportunity.findByPk(raw.dbId))) continue;
        const valid = this.validateOpportunity(raw, policy, bot.mode);
        if(raw.strategyViabilityPassedAt)this.observeOpportunity(raw,{key:'viability:approved',type:'STRATEGY_VIABILITY_APPROVED',at:new Date(raw.strategyViabilityPassedAt).toISOString(),checks:['strategyViability'],evidence:{phase:'ENTRY_ADMISSION'}});
        this.observeOpportunity(raw, { key: `evaluation:${bot.revision || 0}`, type: 'EVALUATION_STARTED', at: new Date().toISOString(), evidence: { policySnapshot: opportunityLifecycle.policyEvidence(policy, raw.strategy) } });
        if (!valid.valid) {
          await this.rejectOpportunity(raw, valid.status, valid.reason);
          continue;
        }
        this.observeOpportunity(raw, { key: 'revalidation:initial', type: 'REVALIDATION_APPROVED', at: new Date().toISOString(), checks: ['revalidation', 'freshness', 'regime', 'spread', 'funding'], evidence: { phase: 'INITIAL', ...({ featureSnapshotId: require('./score-snapshot').fingerprint(raw.featuresSnapshot) }) } });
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
          { ...raw, historicalMultiplier: historical.multiplier, learning: historical },
          {
            historicalAdjustment: historical.points,
            policy,mode:bot.mode,
            correlation: exposure.maxCorrelation,
            weights: {},
          },
        );
        this.observeOpportunity(op, require('./score-snapshot').event(op, new Date().toISOString()));
        prepared.push({ op, exposure });
      }

      prepared.sort(
        (a, b) =>
          b.op.score - a.op.score ||
          b.op.expectedRR - a.op.expectedRR ||
          b.op.structureQuality - a.op.structureQuality ||
          b.op.liquidity - a.op.liquidity ||
          a.op.spreadPct - b.op.spreadPct ||
          Math.abs(a.op.funding) - Math.abs(b.op.funding) ||
          a.op.symbol.localeCompare(b.op.symbol) || a.op.strategy.localeCompare(b.op.strategy),
      );
      const batchId = randomUUID();
      const comparison = prepared.map(({op}) => ({symbol:op.symbol,strategy:op.strategy,direction:op.direction,score:op.score,expectedRR:op.expectedRR,structureQuality:op.structureQuality,liquidity:op.liquidity,spreadPct:op.spreadPct,funding:op.funding}));
      prepared.forEach(({op},index) => { op.batchSelection={id:batchId,rank:index+1,comparedAt:new Date().toISOString(),tieBreakOrder:['score','expectedRR','structureQuality','liquidity','spreadPct','absFunding','symbol','strategy'],candidates:comparison}; });

      for (const { op } of prepared) {
        if(this.evaluatingOpportunity?.symbol!==op.symbol)this.evaluatingOpportunity={symbol:op.symbol,since:Date.now()};
        if ((await this.config()).state !== "RUNNING") break;
        if (op.dbId && opportunityLifecycle.isTerminal(await db.Opportunity.findByPk(op.dbId))) continue;
        const finalValidity = this.validateOpportunity(op, policy, bot.mode);
        if (!finalValidity.valid) { await this.rejectOpportunity(op, finalValidity.status, finalValidity.reason, { portfolio }); continue; }
        this.rescoreProOpportunity(op, bot, portfolio, positions, 'FINAL_REVALIDATION');
        if (op.score < strategyMinScore(policy,op.strategy)) {
          await this.rejectOpportunity(
            op,
            "REJECTED_LOW_SCORE",
            `Score ${op.score} < ${strategyMinScore(policy,op.strategy)}.`,
          );
          continue;
        }
        this.observeOpportunity(op, { key: 'score:approved', type: 'SCORE_APPROVED', at: new Date().toISOString(), checks: ['score'], evidence: { score: op.score, minScore: strategyMinScore(policy,op.strategy), breakdown: op.scoreBreakdown } });
        const lastClose = await db.Position.findOne({
          where: { mode: bot.mode, settlementAsset: bot.settlementAsset, symbol: op.symbol, managedByBot: true, status: 'CLOSED' },
          order: [['closedAt', 'DESC']],
        });
        if (lastClose && require('./symbol-cooldown').cooldownUntil(lastClose, policy) > Date.now()) {
          const minutes = require('./symbol-cooldown').cooldownMinutes(lastClose, policy);
          await this.rejectOpportunity(op, 'COOLDOWN', 'Contrato en espera '+minutes+' min tras '+lastClose.closeReason+'.');
          continue;
        }

        let exchange = {...this.universe.get(op.symbol),...await this.binance.exchange(op.symbol)};
        if (bot.mode === "LIVE") {
          const liveExchange = await this.binance.exchangeWithBrackets(
            op.symbol,
          );
          exchange = { ...exchange, ...liveExchange };
        }
        try {
          const protection=require('./live-orders').entryProtection(op,exchange);
          op.stopPrice=protection.stopPrice;op.targetCandidates[0]=protection.targetPrice;op.referenceTarget=protection.targetPrice;
        }catch(error){await this.rejectOpportunity(op,error.code,error.message);continue;}
        exchange={...exchange,mode:bot.mode};
        let plan = this.portfolio.plan(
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
          if (record) await this.updateOpportunityRecord(record, current => opportunityLifecycle.isTerminal(current) ? null : ({ status: 'READY', riskUsd: plan.riskUsd, portfolio: { state: portfolio, plan },
            decisionHistory: opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus({ ...current.decisionHistory,
              ...(op.scoreSnapshot ? { executableScoreSnapshot: op.scoreSnapshot } : {}) }, 'READY', new Date().toISOString()), [{ key: `risk:approved:${current.decisionHistory?.activeInstance}`, instance: current.decisionHistory?.activeInstance, type: 'RISK_APPROVED', at: new Date().toISOString(), checks: ['risk', 'capital', 'cooldown'], evidence: { riskUsd: plan.riskUsd, plan } }]) }));
        }

        try {
          if (bot.mode === "LIVE") {
            await this.reconcileLive();
            if ((await this.config()).state !== "RUNNING") {
              throw Error(
                "El estado LIVE cambió durante la decisión; se requiere reconciliación.",
              );
            }
            positions = await db.Position.findAll({ where: { mode: 'LIVE', settlementAsset: bot.settlementAsset, status: activeStatuses } });
            portfolio = await this.portfolio.state('LIVE', policy, await this.financial(bot, positions), positions);
            plan = this.portfolio.plan(op, policy, portfolio, positions, this.features, exchange);
            if (!plan.accepted) { await this.rejectOpportunity(op, plan.reason, plan.detail, { portfolio, plan }); continue; }
          }
          {
            const fresh=this.validateOpportunity(op,policy,bot.mode);
            if(!fresh.valid){await this.rejectOpportunity(op,fresh.status,fresh.reason);continue;}
            this.observeOpportunity(op, { key: 'revalidation:execution', type: 'REVALIDATION_APPROVED', at: new Date().toISOString(), checks: ['revalidation', 'freshness', 'regime', 'spread', 'funding'], evidence: { phase: 'BEFORE_EXECUTION' } });
            const historical=this.learning.adjustment(this.cachedLearning?.stats||[],op);
            Object.assign(op,scoring.score({...op,historicalMultiplier:historical.multiplier,learning:historical},{
              policy,mode:bot.mode,economicContext:{exchange,feeEstimate:exchange.accountCapabilities?.feeEstimate},
              weights:{},
              correlation:this.portfolio.exposure(op,policy,portfolio,positions,this.features).maxCorrelation,
              historicalAdjustment:historical.points,
            }));
            this.observeOpportunity(op, require('./score-snapshot').event(op, new Date().toISOString()));
            if(op.score<strategyMinScore(policy,op.strategy)){await this.rejectOpportunity(op,'REJECTED_LOW_SCORE','Score revalidado insuficiente.');continue;}
            plan=this.portfolio.plan(op,policy,portfolio,positions,this.features,exchange);
            if(!plan.accepted){await this.rejectOpportunity(op,plan.reason,plan.detail,{portfolio,plan});continue;}
          }
          {
            const liquidity=await this.binance.executionLiquidity(op.symbol,op.direction,plan.quantity,policy,op.entryReference,{allowResize:true});
            if(!liquidity.accepted){
              this.observeOpportunity(op,{key:'execution:depth-sizing:LIQUIDITY_REJECTED',type:'DEPTH_SIZING',at:new Date().toISOString(),checks:['depth'],
                evidence:{...liquidity,finalQuantity:0,finalReason:liquidity.reason}});
              await this.rejectOpportunity(op,liquidity.reason,liquidity.detail,{portfolio,plan,executionLiquidity:liquidity});continue;
            }
            const fresh=this.validateOpportunity(op,policy,bot.mode);
            if(!fresh.valid){await this.rejectOpportunity(op,fresh.status,fresh.reason);continue;}
            const adversePct=(liquidity.worstPrice-op.entryReference)*(op.direction==='LONG'?1:-1)/op.entryReference*100;
            if(!Number.isFinite(liquidity.at)||Date.now()-liquidity.at>cfg.staleMs||!Number.isFinite(adversePct)||adversePct>liquidity.maxSlippagePct){
              await this.rejectOpportunity(op,'REJECTED_EXECUTION_LIQUIDITY','La profundidad o el precio ejecutable dejaron de ser vigentes después de revalidar.',{portfolio,plan,executionLiquidity:liquidity});continue;
            }
            op.executionLiquidity=liquidity;
            // One public book per existing preflight. Reuse its bounded proof
            // through the shared planner and final synchronous admission gate.
            plan=this.portfolio.plan(op,policy,portfolio,positions,this.features,exchange);
            if(plan.accepted)plan=this.portfolio.prepareAdmissionPlan(op,plan,policy,portfolio,positions,this.features,exchange);
            this.observeOpportunity(op,{key:`execution:depth-sizing:${plan.accepted?'APPROVED':plan.reason}`,type:'DEPTH_SIZING',at:new Date().toISOString(),checks:['depth','sizing'],
              evidence:{...liquidity,finalQuantity:plan.accepted?plan.quantity:0,candidateQuantity:plan.quantity??plan.sizing?.quantity??null,
                finalReason:plan.accepted?'APPROVED':plan.reason,depthSizing:plan.sizing?.depthSizing}});
            if(!plan.accepted){await this.rejectOpportunity(op,plan.reason,plan.detail,{portfolio,plan,executionLiquidity:liquidity});continue;}
            this.observeOpportunity(op, {key:'execution:approved',type:'EXECUTION_APPROVED',at:new Date().toISOString(),checks:['execution'],evidence:{quantity:plan.quantity,observedAt:liquidity.at}});
            op.executionApprovedAt=Date.now();require('./technical-metrics').metrics.observe('signalToApproval',op.executionApprovedAt-(op.confirmation?.confirmationAt||op.timestamp));
          }
          const economic=this.entryEconomics(op,policy,{mode:bot.mode,quantity:plan.quantity,exchange,feeEstimate:exchange.accountCapabilities?.feeEstimate,liquidity:op.executionLiquidity,entryCost:plan.sizing?.estimatedEntryCost});
          if(!economic.accepted){await this.rejectOpportunity(op,economic.reason,economic.reason,{portfolio,plan,economicViability:economic.evidence});continue;}
          this.observeOpportunity(op,{key:'economics:approved',type:'ECONOMICS_APPROVED',at:new Date().toISOString(),checks:['economics'],evidence:{quantity:plan.quantity,expectedNetTargetR:economic.evidence.expectedNetTargetR}});
          { this.opportunityHandoffs ||= new Set(); this.opportunityHandoffs.add(op.id); }
          const riskContext={portfolio,positions,featureMap:this.features};
          (this.entryAdmissions ||= new Map()).set(op.id, { op, plan, policy, exchange, riskContext, revision: bot.revision,
            stateEpoch: this.stateEpoch, epoch: this.entryAdmissionEpoch, symbolRevision: this.market.symbolRevision?.get(op.symbol) || 0 });
          const position = await this.execution.open(
            op,
            plan,
            policy,
            bot.mode,
            exchange,
            riskContext,
          );
          if(op.executionApprovedAt)require('./technical-metrics').metrics.observe('approvalToExecutionConfirmed',Date.now()-op.executionApprovedAt);
          await this.finalizeOpportunity(
            op,
            "EXECUTED",
            { portfolio, plan },
            position.id,
            'Entrada ejecutada; oportunidad entregada a la gestión de la posición.',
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
          {this.strategies.alphaPending?.delete(op.symbol+':'+op.strategy);this.strategies.pullbackTrace.states.delete(op.symbol);}
          positions.push(position);
          if (position.thesis?.commissionAccounting?.status && position.thesis.commissionAccounting.status !== 'VALUED') {
            this.accountingWarnings = [{positionId:position.id,symbol:position.symbol,exposure:'PROTECTED',valuationStatus:position.thesis.commissionAccounting.status,commissions:position.thesis.commissionAccounting.commissions.filter(item=>item.status === 'PENDING')}];
            if(position.thesis.commissionAccounting.status === 'FILL_UNKNOWN' || position.thesis.accountingRiskUnsafe){
              const error=Object.assign(Error('Fills incompletos o reserva post-fill fuera de límites; nuevas entradas bloqueadas.'),{code:position.thesis.accountingRiskUnsafe?'ACCOUNTING_RISK_UNSAFE':'BINANCE_FILL_UNKNOWN',positionIds:[position.id]});
              await this.fail(error,'ACCOUNTING');break;
            }
          }
          equity = await this.financial(bot, positions);
          portfolio = await this.portfolio.state(
            bot.mode,
            policy,
            equity,
            positions,
          );
        } catch (error) {
          if(error.postNotSent&&error.admissionReason==='BREAKOUT_OVEREXPANDED_RETEST_REQUIRED'){
            await this.rejectOpportunity(op,'REJECTED_SETUP_NO_LONGER_VALID',error.admissionReason,{portfolio,plan});
            continue;
          }
          const status = String(error.code || '').startsWith('REJECTED_') ? error.code : "REJECTED_EXECUTION";
          const rejection = decisionObservation.netEconomicsRejection(op, error.economicViability || op.featuresSnapshot?.economicViability, error.economicRejectionReason || error.code, 'EXECUTION_PRECOMMIT');
          if (rejection) op.rejectionEvidence = rejection;
          await this.rejectOpportunity(op, status, error.message, {
            portfolio, plan, risk: error.risk,
          });
          if (error.postNotSent) continue;
          await this.fail(error, 'EXECUTION');
          if (status !== "REJECTED_POST_FILL_RISK") break;
        } finally {
          this.opportunityHandoffs?.delete(op.id);
          this.entryAdmissions?.delete(op.id);
        }
      }
    } finally {
      this.decisionBusy = false;
      this.evaluatingOpportunity = null;
    }
  }
  rescoreProOpportunity(op, bot, portfolio, positions, phase) {
    this.observeOpportunity(op, { key: `revalidation:${phase}:${require('./score-snapshot').fingerprint(op.featuresSnapshot)}`, type: 'REVALIDATION_APPROVED', at: new Date().toISOString(), checks: ['revalidation', 'freshness', 'regime', 'spread', 'funding'], evidence: { phase, featureSnapshotId: require('./score-snapshot').fingerprint(op.featuresSnapshot) } });
    const historical = this.learning.adjustment(this.cachedLearning?.stats || [], op);
    Object.assign(op, scoring.score({ ...op, historicalMultiplier: historical.multiplier, learning: historical }, {
      historicalAdjustment: historical.points,
      policy:this.policy(bot),mode:bot.mode,
      correlation: this.portfolio.exposure(op, this.policy(bot), portfolio, positions, this.features).maxCorrelation,
      weights: {},
    }));
    const event = require('./score-snapshot').event(op, new Date().toISOString());
    event.evidence.phase = phase;
    this.observeOpportunity(op, event);
    return op;
  }
  persistenceHealth() {
    if (!this.decisionPersistence) {
      this.decisionPersistence = new (require('./decision-persistence-health'))(this.logger);
      this.decisionPersistence.onFailure = (error, context) => this.databasePersistence().failure(error, context);
    }
    return this.decisionPersistence;
  }
  async persistOpportunity(op, status, observedBot = null) {
    const bot = observedBot || await this.config(), key = opportunityLifecycle.identity(bot, op);
    this.opportunityPersistence ||= new Map();
    const previous = this.opportunityPersistence.get(key) || Promise.resolve();
    const context = { mode: bot.mode, settlementAsset: op.settlementAsset || bot.settlementAsset, symbol: op.symbol, strategy: op.strategy, operation: 'PERSIST_EPISODE' };
    const task = previous.catch(() => {}).then(() => this.persistenceHealth().run(context, () => this.persistOpportunityEpisode(op, status, bot)));
    this.opportunityPersistence.set(key, task);
    try { return await task; }
    finally { if (this.opportunityPersistence.get(key) === task) this.opportunityPersistence.delete(key); }
  }
  async measurementContext(bot) {
    const key = JSON.stringify([bot.mode, bot.settlementAsset, bot.revision, bot.paperGeneration]);
    if (this.measurementCache?.key !== key) this.measurementCache = { key,
      promise: require('./measurement').measurementContext(bot).then(context => context.accountingPeriod) };
    try { return { ...(bot.toJSON ? bot.toJSON() : bot), accountingPeriod: await this.measurementCache.promise }; }
    catch (error) { this.measurementCache = null; throw error; }
  }
  async marketSubscriptionSymbols(bot, positions, watch = this.watchRows || []) {
    const strategic=watch.slice(0,require('./scanner-scope').capacity(bot.policy));
    if (!Object.hasOwn(db, 'Opportunity')) return opportunityLifecycle.subscriptionSymbols(strategic, positions);
    const otherPositionOwners = await
      // Do not drop exposure while protection/close/reconciliation is in flight.
      // OPEN_PROTECTED owners were already read by the caller.
      db.Position.findAll({ attributes: ['id', 'symbol', 'status'], where: { mode: bot.mode, settlementAsset: bot.settlementAsset,
        status: activeStatuses.filter(status => status !== 'OPEN_PROTECTED') } });
    // An old signal cannot keep strategic streams outside Watch indefinitely.
    // Financial owners always retain coverage, including incomplete execution.
    return opportunityLifecycle.subscriptionSymbols(strategic, [...positions, ...otherPositionOwners.filter(row => activeStatuses.includes(row.status))]);
  }
  requestMarketSubscriptionSync() {
    // A persisted episode owns tracking independently of the decision batch.
    // Coalesce changes and read owners again after every awaited watch update.
    // This work is not awaited by financial commit/protection installation.
    if (!this.market?.active || !(this.market.desiredSymbols instanceof Set) || this.stopping || this.shuttingDown || this.contextBusy) return;
    this.marketSubscriptionDirty = true;
    if (this.marketSubscriptionSync) return;
    const task = new Promise(resolve => setImmediate(resolve)).then(async () => {
      while (this.marketSubscriptionDirty && this.market.active && !this.stopping && !this.shuttingDown && !this.contextBusy) {
        this.marketSubscriptionDirty = false;
        const bot = await this.config();
        const positions = await db.Position.findAll({ where: { mode: bot.mode, settlementAsset: bot.settlementAsset, status: activeStatuses } });
        const watch = ['STARTING', 'RUNNING', 'PAUSED', 'DEGRADED', 'RECONCILING'].includes(bot.state) ? this.watchRows || [] : [];
        const wanted = await this.marketSubscriptionSymbols(bot, positions, watch);
        if (this.stopping || this.shuttingDown || this.contextBusy || !this.market.active) return;
        if (wanted.length !== this.market.desiredSymbols.size || wanted.some(symbol => !this.market.desiredSymbols.has(symbol))) await this.market.watch(wanted);
      }
    }).catch(error => { this.lastSubscriptionError = error.message; }).finally(() => {
      if (this.marketSubscriptionSync === task) this.marketSubscriptionSync = null;
    });
    this.marketSubscriptionSync = task;
    this.trackShutdownJob(task);
  }
  async persistOpportunityEpisode(op, status, bot) {
    bot = await this.measurementContext(bot);
    const mode = bot.mode;
    const at = new Date().toISOString();
    const policySnapshot = opportunityLifecycle.policyEvidence(this.policy(bot), op.strategy);
    const thesisKey = opportunityLifecycle.identity(bot, op);
    const scope = { ...require('./measurement').measurementWhere(bot, 'Opportunity'), settlementAsset: op.settlementAsset || bot.settlementAsset || 'USDT', symbol: op.symbol, strategy: op.strategy, direction: op.direction };
    // The active-status index cannot provide global id order across statuses.
    // Even SELECT id filesorts the JSON read for the measurement predicate.
    // MAX selects the same newest active episode without sorting its evidence.
    const activeId = await db.Opportunity.max('id', { where: { ...scope, status: [...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES] } });
    const lastId = activeId != null ? activeId : await db.Opportunity.max('id', { where: scope });
    const latest = lastId == null ? null : { id: lastId };
    let record = latest ? await db.Opportunity.findByPk(latest.id) : null;
    this.opportunityEpisodeRecords ||= new Map();
    if (record && this.opportunityHandoffs?.has(record.decisionHistory?.activeInstance)) {
      // An execution already owns this episode. Observation must not replace
      // its signal, terminal result or position link while it is in flight.
      op.dbId = record.id;
      op.lifecycleTerminal = op.id !== record.decisionHistory.activeInstance;
      return record;
    }
    if (record && opportunityLifecycle.isActiveOpportunity(record) && new Date(record.validUntil).getTime() <= Date.now()) {
      await this.finalizeOpportunity({ dbId: record.id, id: record.decisionHistory?.activeInstance }, 'EXPIRED', {}, null, 'La oportunidad alcanzó su vencimiento.');
      await record.reload();
    }
    if (record && opportunityLifecycle.isActiveOpportunity(record) && !opportunityLifecycle.sameEpisodeStructure(record, op)) {
      if (['TREND_PULLBACK','BREAKOUT'].includes(record.strategy) && !opportunityLifecycle.permitsNewEpisode(record, op)) {
        // A delayed/relabelled candidate must not terminate the current owner.
        op.dbId = record.id;
        op.lifecycleTerminal = true;
        return record;
      }
      if (record.strategy === 'BREAKOUT') {
        const previous = (await db.Opportunity.findAll({where:scope})).find(row => row.id !== record.id && opportunityLifecycle.sameEpisodeStructure(row, op));
        if (previous) { op.dbId=previous.id;op.lifecycleTerminal=true;return previous; }
      }
      await this.finalizeOpportunity({ dbId: record.id, id: record.decisionHistory?.activeInstance }, 'INVALIDATED', {}, null, 'La estrategia inició una estructura nueva.', { origin: 'STRATEGY_EPISODE_RESET' });
      await record.reload();
    }
    const predecessor = record;
    if (record && opportunityLifecycle.isTerminal(record)) {
      if (!opportunityLifecycle.permitsNewEpisode(record, op)) {
        op.dbId = record.id;
        op.lifecycleTerminal = true;
        this.opportunityEpisodeRecords.set(thesisKey, record);
        return record;
      }
      if (record.strategy === 'BREAKOUT') {
        const previous = (await db.Opportunity.findAll({where:scope})).find(row => row.id !== record.id && opportunityLifecycle.sameEpisodeStructure(row, op));
        if (previous) { op.dbId=previous.id;op.lifecycleTerminal=true;return previous; }
      }
      record = null;
    }
    if(['TREND_PULLBACK','BREAKOUT'].includes(record?.strategy)&&record.features?.setupEvidence){
      // A recreated candidate is an observation of the same durable episode,
      // never permission to replace its objective, reference or causal proof.
      const frozen={stopPrice:Number(record.stopPrice),invalidationPrice:Number(record.invalidationPrice),
        referenceTarget:Number(record.targetPrice),targetCandidates:[Number(record.targetPrice)],
        setupEvidence:record.features.setupEvidence,targetSelection:record.features.targetSelection,
        exitTargetConstraint:record.features.exitTargetConstraint};
      Object.assign(op,frozen);op.featuresSnapshot={...op.featuresSnapshot,setupEvidence:frozen.setupEvidence,
        targetSelection:frozen.targetSelection,exitTargetConstraint:frozen.exitTargetConstraint};
      op.expectedRR=(op.referenceTarget-op.entryReference)/(op.entryReference-op.stopPrice);
      const pending=this.strategies?.alphaPending?.get(op.symbol+':'+op.strategy)?.raw;
      if(pending?.id===op.id){Object.assign(pending,frozen);pending.featuresSnapshot={...pending.featuresSnapshot,
        setupEvidence:frozen.setupEvidence,targetSelection:frozen.targetSelection,exitTargetConstraint:frozen.exitTargetConstraint};
        pending.validUntil=Math.min(pending.validUntil,new Date(record.validUntil).getTime());
      }
      if(op.scoreSnapshot&&record.decisionHistory?.activeInstance!==op.id)Object.assign(op,scoring.score(op,{
        policy:this.policy(bot),mode,historicalAdjustment:op.scoreSnapshot.options?.historicalAdjustment??0,
        correlation:op.scoreSnapshot.options?.correlation??0,weights:op.scoreSnapshot.options?.weights||{}}));
    }
    const persistedStatus = !opportunityLifecycle.isActiveOpportunity({ status }) ? 'DETECTED' : status;
    const values = {
      mode,
      opportunityKey: record?.opportunityKey || opportunityLifecycle.episodeKey(bot, op, predecessor) + (bot.accountingPeriod.generation > 1 ? `:measurement:${bot.accountingPeriod.generation}` : ''),
      cycleId: this.cycleId,
      symbol: op.symbol,
      settlementAsset: op.settlementAsset || (bot.settlementAsset) || "USDT",
      strategy: op.strategy,
      direction: op.direction,
      regime: op.regime,
      regimeConfidence: op.regimeConfidence,
      status: persistedStatus,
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
      detectedAt: new Date(op.createdAt ? op.createdAt : op.timestamp),
      reasons: { items: op.reasons },
      risks: { items: op.risks },
      warnings: { items: op.warnings },
      features: { ...(op.scoreSnapshot?.input.featuresSnapshot || op.featuresSnapshot),microEntry:op.microEntry, policyFingerprint: op.policyFingerprint, regimeEvidence: { name: op.regime, quality: op.scoreSnapshot?.input.regimeConfidence ?? op.regimeConfidence, scale: '0_100_HEURISTIC' } },
      scoreBreakdown: op.scoreBreakdown,
      decisionHistory: opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus({ accountingPeriod: bot.accountingPeriod, policySnapshot, activeInstance: op.id, episode: { structure: opportunityLifecycle.episodeStructure(op) } }, persistedStatus, at), decisionObservation.initialEvents(op, at)),
    };
    if (!record) {
      [record] = await db.Opportunity.findOrCreate({ where: { opportunityKey: values.opportunityKey }, defaults: values });
    } else {
      await this.updateOpportunityRecord(record, current => {
        if (opportunityLifecycle.isTerminal(current)) return null;
        const instanceChanged = current.decisionHistory?.activeInstance !== op.id;
        const scoreChanged = op.score != null && Number(op.score) !== Number(current.score);
        const minimum = require('./policy').strategyMinScore(this.policy(bot), op.strategy);
        const crossed = (Number(op.score) >= minimum) !== (Number(current.score) >= minimum);
        const refreshScore = instanceChanged || scoreChanged && (crossed || Math.abs(Number(op.score) - Number(current.score)) >= 1 ||
          Date.now() - Date.parse(current.decisionHistory?.lastMarketScoreAt || current.detectedAt) >= 30000);
        // Routine observations with no new lifecycle/score information require
        // neither JSON cloning nor SQL. Financial transitions still persist.
        if(!instanceChanged&&!refreshScore&&!op.admissionBlockers?.length&&!op.microEntry?.events?.length&&current.status===persistedStatus&&
          (!op.confirmation?.confirmationAt||current.decisionHistory?.lifecycle?.some(e=>e.key==='confirmed:'+op.confirmation.conditionValidSince)))return null;
        const initial = decisionObservation.initialEvents(op, at).filter(event => event.type !== 'OPPORTUNITY_CREATED').map(event => {
          return event.type === 'SCORE_CALCULATED' ? { ...event, type: 'SCORE_RECALCULATED' } : event;
        }).filter(event => refreshScore || event.type !== 'SCORE_RECALCULATED');
        if (instanceChanged) initial.push({ key: `rearm:${op.id}`, instance: op.id, type: 'SIGNAL_REARMED', at, evidence: { signalId: op.id } });
        // Detection evidence and original geometry are immutable. Current prices
        // remain in memory; actual admission/terminal decisions persist immediately.
        return { status: persistedStatus,
          ...(refreshScore ? { score: op.score ?? current.score, scoreBreakdown: op.scoreBreakdown || current.scoreBreakdown } : {}),
          decisionHistory: opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus({ ...current.decisionHistory, episode: current.decisionHistory?.episode || values.decisionHistory.episode, policySnapshot: current.decisionHistory?.policySnapshot || policySnapshot, activeInstance: op.id, ...(instanceChanged ? { lastEvaluation: null } : {}), ...(refreshScore ? { lastMarketScoreAt: at } : {}) }, persistedStatus, at), initial) };
      });
    }
    this.opportunityRecordCache ||= new Map();this.opportunityRecordCache.set(record.id,record);
    if(this.opportunityRecordCache.size>4096)this.opportunityRecordCache.delete(this.opportunityRecordCache.keys().next().value);
    if(this.activeEpisodeCache&&!this.activeEpisodeCache.rows.some(r=>r.id===record.id))this.activeEpisodeCache.rows.push(record);
    op.dbId = record.id;
    op.validUntil = Math.min(op.validUntil,new Date(record.validUntil).getTime());
    op.timestamp = require('./opportunity-time').detectedTime(record);
    op.createdAt = new Date(op.timestamp).toISOString();
    if(op.localSetup?.model===require('./scalping').MODEL&&[record.stopPrice,record.invalidationPrice,record.targetPrice].every(value=>value!=null&&Number.isFinite(Number(value))))Object.assign(op,{stopPrice:Number(record.stopPrice),invalidationPrice:Number(record.invalidationPrice),referenceTarget:Number(record.targetPrice),targetCandidates:[Number(record.targetPrice)]});
    op.lifecycleTerminal = opportunityLifecycle.isTerminal(record);
    this.opportunityEpisodeRecords.set(thesisKey, record);
    if (!op.lifecycleTerminal && this.market?.desiredSymbols instanceof Set && !this.market.desiredSymbols.has(record.symbol)) this.requestMarketSubscriptionSync();
    Object.assign(op,{mode,paperGeneration:bot.mode==='PAPER'?bot.paperGeneration:null,measurementStartedAt:bot.accountingPeriod.startedAt});
    if(Object.hasOwn(db,'TelemetrySnapshot')&&!op.lifecycleTerminal){try{
      this.telemetry.milestone(op,'OPPORTUNITY_DETECTED',{at:op.timestamp});
      this.telemetry.milestone(op,'CONFIRMATION_STARTED',{at:op.confirmation?.conditionValidSince??op.timestamp,evidence:{conditionValidSince:op.confirmation?.conditionValidSince??null}});
      for(const item of op.microEntry?.events||[]){const stage=item.stage==='WAITING_RECLAIM'?'RETEST':item.stage==='ACCEPTANCE_CONFIRMED'?'ACCEPTANCE':item.stage==='RECLAIM_CONFIRMED'?'RECLAIM':item.stage==='MICRO_CONTINUATION_CONFIRMED'?'MICRO_CONTINUATION':item.stage;this.telemetry.milestone(op,stage,{at:item.at,evidence:{microEntry:op.microEntry}});}
    }catch{}}
    return record;
  }
  async finalizeOpportunity(op, status, portfolio = {}, positionId = null, reason = null, observation = {}) {
    const record = op.dbId
        ? await db.Opportunity.findByPk(op.dbId)
        : await this.persistOpportunity(op, status),
      at = new Date().toISOString();
    if (!record) throw Object.assign(new Error('La Opportunity dejó de existir en el contexto persistido.'), { code: 'OPPORTUNITY_RECORD_MISSING', persistenceContext: { entity: 'Opportunity', operation: 'FIND_BY_PK', opportunityId: op.dbId } });
    if (opportunityLifecycle.isActiveOpportunity(record) && record.decisionHistory?.activeInstance !== op.id) {
      this.opportunities?.delete(op.id);

      return record;
    }
    if (opportunityLifecycle.isActiveOpportunity(record) && new Date(record.validUntil).getTime()>Date.now() && (observation.transient || status === 'REJECTED_SETUP_NO_LONGER_VALID' && opportunityLifecycle.transientRejection(reason, op))) {
      await this.updateOpportunityRecord(record, current => opportunityLifecycle.isActiveOpportunity(current) && current.decisionHistory?.activeInstance === op.id ? {
        ...(reason==='BREAKOUT_OVEREXPANDED_RETEST_REQUIRED'||!this.opportunityHandoffs?.has(op.id)?{status:op.localSetup?'WATCHING':'DETECTED'}:{}),
        ...(op.microEntry ? {features:{...current.features,microEntry:op.microEntry}} : {}),
        decisionHistory: { ...(observation.origin === 'DETECTION_RESET' ? current.decisionHistory : opportunityLifecycle.appendLifecycle(current.decisionHistory, [{ key: `confirmation-lost:${op.id}:${reason}`, instance: op.id, type: 'CONFIRMATION_RESET', at, code: status, reason,
          evidence:{viabilityEvidence:op.featuresSnapshot?.viabilityEvidence,viabilityEvidenceSource:'REJECTION_OBSERVATION'} }])), lastEvaluation: null },
      } : null);
      this.opportunities?.delete(op.id);
      return record;
    }
    // Several batch candidates may refer to one deduplicated thesis. A later
    // rejection cannot erase the successful execution or its ownership link.
    if (record.positionId != null || record.status === 'EXECUTED' || opportunityLifecycle.isTerminal(record)) {
      {
        op.lifecycleTerminal = true;

      }
      return record;
    }
    await this.updateOpportunityRecord(record, current => {
      if (observation.origin === 'DETECTION_RESET' && this.opportunityHandoffs?.has(op.id) && opportunityLifecycle.isActiveOpportunity(current)) {
        const event = { key: `${op.id}:handoff-reset:${status}:${reason || ''}`, instance: op.id, type: 'EXECUTION_HANDOFF_OBSERVATION', at, code: status, reason, evidence: { authoritative: false, awaitingExecutionResult: true } };
        return { decisionHistory: opportunityLifecycle.appendLifecycle(current.decisionHistory, [event]) };
      }
      if (opportunityLifecycle.isTerminal(current)) {
        return null;
      }
      if (current.positionId != null || current.status === 'EXECUTED') return null;
      const type = status === 'EXECUTED' ? 'OPPORTUNITY_EXECUTED' : status === 'EXPIRED' ? 'OPPORTUNITY_EXPIRED' : status === 'INVALIDATED' ? 'OPPORTUNITY_INVALIDATED' : 'OPPORTUNITY_REJECTED';
      const rejection = observation.rejectionEvidence || op.featuresSnapshot?.viabilityEvidence?.rejectionEvidence || op.rejectionEvidence ||
        decisionObservation.netEconomicsRejection(op, portfolio.economicViability || op.featuresSnapshot?.economicViability, status);
      const rejectionEvidence = rejection ? JSON.parse(JSON.stringify({ ...rejection, opportunityId: current.id, terminalReason: reason })) : null;
      const terminal = { code: status, reason, at, previousStatus: current.status, ...(rejectionEvidence ? { rejectionEvidence } : {}) };
      const evidence = { previousStatus: current.status, positionId, ...(op.scoreSnapshot ? { finalScoreSnapshot: op.scoreSnapshot } : {}),viabilityEvidence:observation.viabilityEvidence||op.featuresSnapshot?.viabilityEvidence,viabilityEvidenceSource:observation.viabilityEvidence||op.featuresSnapshot?.viabilityEvidence?.rejectionEvidence?'REJECTION_OBSERVATION':'LAST_AVAILABLE_SNAPSHOT',economicViability:op.featuresSnapshot?.economicViability, ...(rejectionEvidence ? { rejectionEvidence } : {}), ...(status === 'EXPIRED' ? { expiredAt: at, validUntil: current.validUntil, lastKnownStage: current.decisionHistory?.lifecycle?.at(-1)?.type || current.status, ...(current.decisionHistory?.policySnapshot?.opportunityTtlMinutes != null ? { thresholdMinutes: current.decisionHistory.policySnapshot.opportunityTtlMinutes } : {}) } : {}) };
      // Snapshot all terminal diagnostics, not only rejectionEvidence. A later
      // projection must not mutate a cached terminal event before another write.
      const frozenEvidence=JSON.parse(JSON.stringify(evidence));
      const history = opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus(current.decisionHistory, status, at, { reason }), [{ key: `terminal:${current.decisionHistory?.activeInstance || 'legacy'}:${status}`, instance: current.decisionHistory?.activeInstance, type, at, code: status, reason, evidence:frozenEvidence }]);
      return { status, portfolio, positionId, finalizedAt: new Date(), score: op.score ?? current.score, scoreBreakdown: op.scoreBreakdown || current.scoreBreakdown,
        decisionHistory: { ...history, terminal } };
    });
    { op.lifecycleTerminal = opportunityLifecycle.isTerminal(record); if (op.lifecycleTerminal) this.opportunities?.delete(op.id); }
    if(record.strategy==='BREAKOUT'&&record.status===status&&op.lifecycleTerminal&&['EXECUTED','EXPIRED','INVALIDATED'].includes(status))
      require('./breakout-observation').breakoutObservation.stage(status);
    return record;
  }
  async rejectOpportunity(op, status, reason, portfolio = {}) {
    if(op.strategy==='BREAKOUT')require('./breakout-observation').breakoutObservation.rejection(status);
    const pending=this.strategies?.alphaPending?.get(`${op.symbol}:${op.strategy}`)?.raw;
    const admissionOnly=op.localSetup?.model===require('./scalping').MODEL&&pending?.id===op.id&&pending.validUntil>Date.now()&&!this.opportunityHandoffs?.has(op.id)&&['NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR','REJECTED_EXECUTION_LIQUIDITY','REJECTED_STALE','REJECTED_SPREAD','REJECTED_FUNDING'].includes(status);
    if(admissionOnly){
      pending.nextAdmissionAt=Math.min(pending.validUntil,Date.now()+require('./algorithm-contract').localAdmissionRetryMs);
      const record=await this.finalizeOpportunity(op,status,portfolio,null,reason,{transient:true});
      return record;
    }
    if (status === 'REJECTED_LOW_SCORE') {
      const current = this.strategies.alphaPending?.get(`${op.symbol}:${op.strategy}`)?.raw;
      if (current?.id === op.id && current.validUntil > Date.now()) {
        const record = op.dbId ? await db.Opportunity.findByPk(op.dbId) : await this.persistOpportunity(op, 'WATCHING');
        const at = new Date().toISOString(), code = 'SCORE_BELOW_THRESHOLD';
        await this.updateOpportunityRecord(record, stored => {
          if (!opportunityLifecycle.isActiveOpportunity(stored)) return null;
          const evidence = { score: op.score, minScore: stored.decisionHistory?.policySnapshot?.minScore, snapshotId: op.scoreSnapshot?.id, reason };
          const same = stored.decisionHistory?.lastEvaluation;
          if (stored.status === 'WATCHING' && same?.code === code && same.reason === reason &&
            (Number(same.score) === Number(op.score) || Math.abs(Number(same.score) - Number(op.score)) < 1 && Date.now() - Date.parse(same.at) < 30000)) return null;
          return { status: 'WATCHING', score: op.score, scoreBreakdown: op.scoreBreakdown, decisionHistory: { ...opportunityLifecycle.appendLifecycle(stored.decisionHistory, [{ key: `below:${op.id}:${op.scoreSnapshot?.id || op.score}`, instance: op.id, type: code, at, code, reason, evidence }]), lastEvaluation: { code, at, ...evidence } } };
        });
        if (opportunityLifecycle.isActiveOpportunity(record)) await this.journal(op.symbol, op, code, [reason], null, null, portfolio);
        return record;
      }
    }
    const record = await this.finalizeOpportunity(op, status, portfolio, null, reason);
    if (record.status === status) await this.journal(op.symbol, op, status, [reason], null, null, portfolio);
  }
  updateOpportunityRecord(record, transform, {optional=false}={}) {
    // Serialize all JSON history writes in this engine; fresh reload preserves
    // a reset recorded while the execution batch still holds an older proposal.
    this.opportunityWrites ||= new Map();
    const previous = this.opportunityWrites.get(record.id) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      let operation = 'RELOAD';
      try {
        if(optional&&this.opportunityRecordCache?.has(record.id))record=this.opportunityRecordCache.get(record.id);
        else if (record.reload) await record.reload();
        const proposed = transform(record);
        const values = proposed && require('./record-persistence').changes(record, proposed);
        operation = 'UPDATE';
        if (values && Object.keys(values).length) {
          const wasActive = opportunityLifecycle.isActiveOpportunity(record);
          await record.update(values);
          if (wasActive !== opportunityLifecycle.isActiveOpportunity(record)) this.requestMarketSubscriptionSync();
        }
      } catch (error) {
        this.opportunityRecordCache?.delete(record.id);
        error.persistenceContext = { entity: 'Opportunity', operation, opportunityId: record.id, symbol: record.symbol, strategy: record.strategy, transaction: 'NONE' };
        throw error;
      }
      this.opportunityRecordCache ||= new Map();this.opportunityRecordCache.set(record.id,record);
      if(this.opportunityRecordCache.size>4096)this.opportunityRecordCache.delete(this.opportunityRecordCache.keys().next().value);
      if(this.activeEpisodeCache)this.activeEpisodeCache.rows=this.activeEpisodeCache.rows.filter(r=>r.id!==record.id).concat(opportunityLifecycle.isActiveOpportunity(record)?[record]:[]);
      return record;
    });
    this.opportunityWrites.set(record.id, task);
    void task.finally(() => { if (this.opportunityWrites.get(record.id) === task) this.opportunityWrites.delete(record.id); }).catch(() => {});
    return task;
  }
  observeOpportunity(op, event) {
    const instance = op.id;
    event = { ...event, instance, key: `${instance}:${event.key}` };
    this.observationKeys ||= new Map();
    const observationKey = `${op.dbId}:${event.key}`;
    if (op.dbId && this.observationKeys.has(observationKey)) return;
    if(op.strategy==='BREAKOUT')require('./breakout-observation').breakoutObservation.stage(event.type);
    if (op.dbId) {
      this.observationKeys.set(observationKey, true);
      if (this.observationKeys.size > 4096) this.observationKeys.delete(this.observationKeys.keys().next().value);
    }
    let depthKeys;
    if(event.type==='DEPTH_SIZING'&&op.dbId){
      // Retry proposals are copies of the active episode. Deduplicate before
      // SQL too, so an unchanged rejection does not reload its JSON history.
      const owner=this.opportunities?.get(op.id)||op;
      this.depthSizingObservationKeys ||= new WeakMap();
      depthKeys=this.depthSizingObservationKeys.get(owner);
      if(!depthKeys){depthKeys=new Set();this.depthSizingObservationKeys.set(owner,depthKeys);}
      if(depthKeys.has(event.key)||depthKeys.size>=9||depthKeys.size>=8&&event.evidence?.finalReason!=='APPROVED')return;
      depthKeys.add(event.key);
    }
    // Optional timeline writes do not change trading permission. Their health
    // is separate from financial integrity and authoritative lifecycle writes.
    const job = async () => {
      if (!op.dbId) return;
      const record = this.opportunityRecordCache?.get(op.dbId) || await db.Opportunity.findByPk(op.dbId);
      if (record) await this.updateOpportunityRecord(record, current => current.decisionHistory?.lifecycle?.some(item => item.key === event.key) ||
        !require('./opportunity-time').lifecycleEvents(current,[...(current.decisionHistory?.lifecycle||[]),event],{includeDiagnostics:true}).includes(event) ? null :
        ({ decisionHistory: opportunityLifecycle.appendLifecycle(current.decisionHistory, [event]) }),{optional:true});
    };
    this.observationJobs ||= new Set();
    const context = { symbol: op.symbol, strategy: op.strategy, opportunityId: op.dbId, operation: 'APPEND_LIFECYCLE' };
    const task = this.persistenceHealth().run(context, job, false).catch(() => {depthKeys?.delete(event.key);this.observationKeys.delete(observationKey);}).finally(() => this.observationJobs.delete(task));
    this.observationJobs.add(task);
  }
  observePendingReset(code, reason, symbol = null) {
    const at = new Date().toISOString();
    for (const { raw } of this.strategies.alphaPending?.values() || []) if (!symbol || raw.symbol === symbol) this.observeOpportunity(raw, {
      key: `reset:${raw.id}:${raw.confirmation?.conditionValidSince}`, type: 'CONFIRMATION_RESET', at, code, reason,
      evidence: { previousStage: raw.signalStage, conditionValidSince: raw.confirmation?.conditionValidSince },
    });
  }
  async restoreStrategyEpisodes(symbol,bot){
    this.restoredEpisodeSymbols ||= new Set();const key=[bot.mode,bot.settlementAsset,bot.paperGeneration,symbol].join(':');if(this.restoredEpisodeSymbols.has(key))return;
    const context=await this.measurementContext(bot),records=this.activeEpisodeCache?.key===[bot.mode,bot.settlementAsset,bot.paperGeneration].join(':')?this.activeEpisodeCache.rows.filter(r=>r.symbol===symbol&&opportunityLifecycle.isActiveOpportunity(r)):await db.Opportunity.findAll({where:{...require('./measurement').measurementWhere(context,'Opportunity'),symbol,settlementAsset:bot.settlementAsset,status:[...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES]}});
    this.strategies.alphaPending ||= new Map();
    for(const record of records){const raw=require('./alpha').restore(record);if(!raw)continue;
      const pendingKey=symbol+':'+raw.strategy;if(this.strategies.alphaPending.has(pendingKey))continue;
      this.strategies.alphaPending.set(pendingKey,{since:Date.now(),raw});
      if(raw.setupTrace)this.strategies.pullbackTrace.states.set(symbol,{...raw.setupTrace,samples:[],alphaRecoveryEvent:{at:raw.setupTrace.recoveryEventAt}});
      if(raw.meanReversionEvidence){const state=this.strategies.context(symbol);state.status='SIGNAL_TRIGGERED';state.waitingSide=raw.direction;state.candidate=null;}

    }
    this.restoredEpisodeSymbols.add(key);
  }
  async observeDetection(before, result, symbol, features, policy, now, context = {}) {
    context = await this.measurementContext(context);
    for (const { opportunity, event } of decisionObservation.confirmationChanges(before, this.strategies, result, symbol, features, policy, now)) {
      this.observeOpportunity(opportunity, event);
      {
        // Detector eligibility is unchanged; only the persisted episode differs.
        this.observationJobs ||= new Set();
        const expired = now >= opportunity.validUntil;
        const observationContext = { mode: context.mode, settlementAsset: context.settlementAsset, symbol, strategy: opportunity.strategy, opportunityId: opportunity.dbId, operation: 'CONFIRMATION_RESET' };
        const task = this.persistenceHealth().run(observationContext, () => this.finalizeOpportunity(opportunity, expired ? 'EXPIRED' : 'INVALIDATED', {}, null, expired ? 'La oportunidad alcanzó su vencimiento.' : `Confirmación perdida: ${event.reason}`, { origin: 'DETECTION_RESET', transient: !expired && opportunityLifecycle.transientReset(event,opportunity), viabilityEvidence:event.evidence?.viabilityEvidence,rejectionEvidence: event.evidence?.rejectionEvidence })).then(() => true, () => false).finally(() => this.observationJobs.delete(task));
        this.observationJobs.add(task);
        if (!await task) return false;
      }
    }
    try {
      const records = this.activeEpisodeCache?.key===[context.mode,context.settlementAsset,context.paperGeneration].join(':')?this.activeEpisodeCache.rows.filter(r=>r.symbol===symbol&&opportunityLifecycle.isActiveOpportunity(r)):await db.Opportunity.findAll({ where: { ...require('./measurement').measurementWhere(context, 'Opportunity'), settlementAsset: context.settlementAsset || 'USDT', symbol, status: [...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES] } });
      const cached = [];
      for (const [key, record] of this.opportunityEpisodeRecords || []) {
        if (Number(record.decisionHistory?.accountingPeriod?.generation || 1)!==context.accountingPeriod.generation) {
          this.opportunityEpisodeRecords.delete(key);continue;
        }
        if (record.mode !== context.mode || record.settlementAsset !== (context.settlementAsset || 'USDT') || record.symbol !== symbol || records.some(item => item.id === record.id)) continue;
        // A context reset may have deleted an old generation's row. Never
        // reload/mutate a stale Sequelize instance or recreate the old thesis.
        const fresh = this.opportunityRecordCache?.get(record.id) || await db.Opportunity.findByPk(record.id);
        if (!fresh) { this.opportunityEpisodeRecords.delete(key); continue; }
        cached.push(fresh);
      }
      for (const record of [...records, ...cached]) {
        if (record.decisionHistory?.episode?.resetComplete || this.opportunityHandoffs?.has(record.decisionHistory?.activeInstance)) continue;
        const code = opportunityLifecycle.episodeResetReason(record, this.strategies, result, features, now);
        if (!code) continue;
        if (opportunityLifecycle.isActiveOpportunity(record)) await this.finalizeOpportunity({ dbId: record.id, id: record.decisionHistory?.activeInstance }, 'INVALIDATED', {}, null, 'La estructura del episodio dejó de estar vigente.', { origin: code });
        await this.updateOpportunityRecord(record, current => ({ decisionHistory: { ...current.decisionHistory, episode: { ...current.decisionHistory?.episode, resetComplete: true, resetCode: code, resetAt: new Date(now).toISOString(), ...(code === 'BREAKOUT_CLOSED_INSIDE_RANGE' ? { resetEvidence: { closedAt: features['5mClosed'].openTime + 300000, close: features['5mClosed'].close } } : {}) } } }));
      }
      this.persistenceHealth().success({ mode: context.mode, settlementAsset: context.settlementAsset, symbol, operation: 'OBSERVE_DETECTION' });
    } catch (error) {
      this.persistenceHealth().failure(error, { mode: context.mode, settlementAsset: context.settlementAsset, symbol, operation: 'OBSERVE_DETECTION' });
      return false;
    }
    const after = this.strategies.contexts.get(symbol)?.candidate;
    if (before.candidate && after?.candidateId === before.candidate.candidateId && after.currentRequiredTrail !== before.candidate.currentRequiredTrail) void this.events.add('RSI_TRAIL_CHANGED', `${symbol}: cambió el trail RSI requerido.`, 'INFO', { mode: context.mode, symbol, candidateId: after.candidateId, previousValue: before.candidate.currentRequiredTrail, currentValue: after.currentRequiredTrail, extremeRsi: after.extremeValue, at: new Date(now).toISOString() });
    if (before.candidate && !after) {
      const op = [...(result.detected || []), ...result.opportunities].find(item => item.strategy === 'MEAN_REVERSION');
      const state = this.strategies.contexts.get(symbol);
      if (state.status === 'SIGNAL_TRIGGERED') {
        const evidence = op?.meanReversionEvidence || { at: before.candidate.enteredAt, extremeRsi: before.candidate.extremeValue, trail: before.candidate.currentRequiredTrail, candidateId: before.candidate.candidateId };
        if (op && !op.meanReversionEvidence) { op.meanReversionEvidence = evidence; op.featuresSnapshot = { ...op.featuresSnapshot, meanReversionEvidence: evidence }; }
        void this.events.add('RSI_SIGNAL_TRIGGERED', `${symbol}: recuperación RSI completada.`, 'INFO', { mode: context.mode, symbol, candidateId: evidence.candidateId, direction: before.candidate.direction, extremeRsi: evidence.extremeRsi, requiredTrail: evidence.trail, currentRsi: features['5m'].rsi, recovery: Math.abs(features['5m'].rsi - evidence.extremeRsi), at: new Date(now).toISOString(), ...(op ? {} : { proposalReason: result.outcomes.find(item => item.strategy === 'MEAN_REVERSION')?.reason }) });
      } else if (!result.outcomes.some(item => item.expired?.candidateId === before.candidate.candidateId)) {
        void this.events.add('RSI_CANDIDATE_RESET', `${symbol}: candidato RSI reseteado.`, 'INFO', { mode: context.mode, symbol, ...before.candidate, code: state.lastTransition?.reason || 'CANDIDATE_RESET', reason: result.outcomes.find(item => item.strategy === 'MEAN_REVERSION')?.reason, at: new Date(now).toISOString() });
      }
    }
    return true;
  }
  async expireOpportunities(bot, now = Date.now()) {
    bot = await this.measurementContext(bot);
    const records = await db.Opportunity.findAll({ where: { ...require('./measurement').measurementWhere(bot, 'Opportunity'), status: [...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES], validUntil: { [Op.lt]: new Date(now) } } });
    for (const record of records) await this.updateOpportunityRecord(record, current => {
      if (!opportunityLifecycle.isActiveOpportunity(current) || new Date(current.validUntil).getTime() >= now) return null;
      if (this.opportunityHandoffs?.has(current.decisionHistory?.activeInstance)) return null;
      const at = new Date(now).toISOString(), history = current.decisionHistory || {};
      const confirmed = history.lifecycle?.some(event => event.type === 'CONFIRMATION_CONFIRMED' && event.instance === history.activeInstance) || current.features?.signalConfirmation?.confirmationAt;
      const trackedConfirmation = history.lifecycle?.some(event => event.type === 'CONFIRMATION_STARTED' && event.instance === history.activeInstance);
      const reason = confirmed ? 'Expirada: alcanzó su vencimiento antes de la ejecución.' : trackedConfirmation ? 'Expirada: no consiguió confirmación dentro del tiempo permitido.' : 'Expirada: alcanzó su vencimiento. No disponible la evidencia histórica de confirmación.';
      const evidence = { expiredAt: at, validUntil: current.validUntil, previousStatus: current.status, lastKnownStage: history.lifecycle?.at(-1)?.type || current.features?.signalConfirmation?.stage || current.status,
        ...(history.policySnapshot?.opportunityTtlMinutes != null ? { thresholdMinutes: history.policySnapshot.opportunityTtlMinutes } : {}) };
      return { status: 'EXPIRED', finalizedAt: new Date(now), decisionHistory: { ...opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus(history, 'EXPIRED', at, { reason }), [{ key: `terminal:${history.activeInstance || 'legacy'}:EXPIRED`, instance: history.activeInstance, type: 'OPPORTUNITY_EXPIRED', at, code: 'EXPIRED', reason, evidence }]), terminal: { code: 'EXPIRED', reason, at, previousStatus: current.status } } };
    });
  }
  async invalidateOpportunities(context, code, reason) {
    context = await this.measurementContext(context);
    const records = await db.Opportunity.findAll({ where: { ...require('./measurement').measurementWhere(context, 'Opportunity'), status: [...opportunityLifecycle.ACTIVE_OPPORTUNITY_STATUSES] } });
    for (const record of records) await this.updateOpportunityRecord(record, current => {
      if (!opportunityLifecycle.isActiveOpportunity(current)) return null;
      if (this.opportunityHandoffs?.has(current.decisionHistory?.activeInstance)) return null;
      const at = new Date().toISOString(), history = current.decisionHistory || {};
      return { status: 'INVALIDATED', finalizedAt: new Date(), decisionHistory: { ...opportunityLifecycle.appendLifecycle(opportunityLifecycle.appendStatus(history, 'INVALIDATED', at, { reason }), [{ key: `terminal:${history.activeInstance || 'legacy'}:INVALIDATED`, instance: history.activeInstance, type: 'OPPORTUNITY_INVALIDATED', at, code, reason, evidence: { previousStatus: current.status } }]), terminal: { code, reason, at, previousStatus: current.status } } };
    });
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
    observedBot = null,
  ) {
    const hasSignal = !!op;
    const routine = status === 'NO_SETUP' || status === 'WATCHING';
    const bot = await this.measurementContext(routine && observedBot ? observedBot : await this.config());
    let routineKey = null, routineSlot = null;
    if (routine && !hasSignal) {
      const slot = Math.floor(Date.now() / 300000);
      const key = `${bot.mode}:${bot.settlementAsset}:${symbol}:${op?.strategy || 'SCAN'}:${status}`;
      for (const [old, at] of this.journalSlots) if (at !== slot) this.journalSlots.delete(old);
      if (this.journalSlots.get(key) === slot) return null;
      this.journalSlots.set(key, slot);
      routineKey = key; routineSlot = slot;
    }
    const values = {
      mode: bot.mode,
      cycleId: this.cycleId,
      opportunityId: op?.dbId || null,
      symbol,
      settlementAsset:
        op?.settlementAsset || (hasSignal ? bot.settlementAsset : null) || this.universe.get(symbol)?.settlementAsset || "USDT",
      strategy: op?.strategy,
      direction: op?.direction,
      regime: op?.regime || regime?.name,
      status,
      score: op?.score,
      reasons: { items: reasons },
      features: {policyFingerprint:op?.policyFingerprint||this.policy(bot).policyFingerprint,...(hasSignal ? op.scoreSnapshot?.input.featuresSnapshot || op.featuresSnapshot || features || {} : routine ? {
        ...(features?.setupTrace ? { setupTrace: features.setupTrace } : {}),
        ...(features?.candidateEvaluation ? { candidateEvaluation: features.candidateEvaluation } : {}),
      } : features || op?.featuresSnapshot || {})},
      scoreBreakdown: op?.scoreBreakdown || {},
      // Intermediate Pro observations retain exact score inputs without
      // repeating the full proposal (already available in Opportunity).
      // EXECUTED/rejections keep their complete execution proposal.
      proposal: hasSignal && (routine || status === 'SCORE_BELOW_THRESHOLD') ? { id: op.id, policyFingerprint: op.policyFingerprint, scoreSnapshot: op.scoreSnapshot } : routine ? {} : op || {},
      portfolio: portfolio || {},
      positionId,
      validUntil: op?.validUntil ? new Date(op.validUntil) : null,
    };
    const persistenceContext = { entity: 'Decision', mode: bot.mode, settlementAsset: values.settlementAsset, symbol, strategy: op?.strategy, opportunityId: op?.dbId, operation: 'CREATE_DECISION' };
    const createDecision = data => this.persistenceHealth().run(persistenceContext, () => db.Decision.create({ ...data,
      proposal: { ...data.proposal, accountingPeriod: bot.accountingPeriod } }));
    if (hasSignal && op.dbId) {
      this.proDecisionWrites ||= new Map();
      this.proDecisionSignatures ||= new Map();
      const key = `${bot.mode}:${bot.settlementAsset}:${op.dbId}:${status}`;
      const sampled = routine || status === 'SCORE_BELOW_THRESHOLD';
      const signature = require('./score-snapshot').fingerprint(sampled ? {instance:op.id,status,scoreBucket:Math.floor(op.score),positionId} : { instance: op.id, status, reasons, score: op.score, snapshotId: op.scoreSnapshot?.id || null, positionId });
      this.proDecisionCounts ||= new Map();
      const remember = value => {
        this.proDecisionSignatures.delete(key); this.proDecisionSignatures.set(key, value);
        // Persisted signatures remain authoritative after cache eviction.
        if (this.proDecisionSignatures.size > 4096) { const evicted=this.proDecisionSignatures.keys().next().value;this.proDecisionSignatures.delete(evicted);this.proDecisionCounts.delete(evicted); }
      };
      const previous = this.proDecisionWrites.get(key) || Promise.resolve();
      const task = previous.catch(() => {}).then(async () => {
        if (!this.proDecisionSignatures.has(key)) {
          const stored = await this.persistenceHealth().run({ ...persistenceContext, operation: 'FIND_LAST_DECISION' }, () => require('./latest-record')(db.Decision, { mode: bot.mode, settlementAsset: bot.settlementAsset, opportunityId: op.dbId, status }, { attributes: ['proposal'] }));
          remember(stored?.proposal?.observationSignature || null);
        }
        if (this.proDecisionSignatures.get(key) === signature || sampled && (this.proDecisionCounts.get(key)||0)>=12) return null;
        const item = await createDecision({ ...values, proposal: { ...values.proposal, observationSignature: signature } });
        remember(signature);
        if(sampled)this.proDecisionCounts.set(key,(this.proDecisionCounts.get(key)||0)+1);
        return item;
      });
      this.proDecisionWrites.set(key, task);
      void task.finally(() => { if (this.proDecisionWrites.get(key) === task) this.proDecisionWrites.delete(key); }).catch(() => {});
      return task;
    }
    return createDecision(values).catch(error => {
      if (routineKey && this.journalSlots.get(routineKey) === routineSlot) this.journalSlots.delete(routineKey);
      throw error;
    });
  }
  async syncLiveAccounting(position, context = {}) {
    const endTime = position.closedAt ? new Date(position.thesis?.executionState?.closedFillAt || position.thesis?.manualBinanceIntervention?.closedAt || position.closedAt).getTime() : Date.now();
    const startTime = Math.max(
      0,
      new Date(position.openedAt || position.createdAt).getTime() - 60000,
    );
    const [trades, income] = await Promise.all([
      this.binance.trades(position.symbol, { startTime, endTime, limit: 1000 }),
      this.binance.income({ symbol: position.symbol, startTime, endTime }),
    ]);
    const intents = await db.Order.findAll({ where: { mode: 'LIVE', positionId: position.id } });
    let orderHistory=null;
    // A POST may have reached Binance before local acknowledgement/polling.
    // Resolve persisted IDs first; no submission occurs during accounting.
    for (const intent of intents.filter(o=>(o.kind==='ENTRY'||!o.exchangeOrderId) && !o.kind.startsWith('SL') && !o.kind.startsWith('TP'))) {
      let remoteOrder = await this.lookupLiveIntent(position, intent);
      if(!remoteOrder && ['ENTRY','CLOSE','PARTIAL'].includes(intent.kind) && Date.now()-new Date(position.openedAt || position.createdAt).getTime()>=30000){
        orderHistory ||= await this.binance.allOrders(position.symbol,{startTime,endTime,limit:1000});
        if(orderHistory.length>=1000&&!orderHistory.evidenceComplete)throw Object.assign(Error('Historial de órdenes Binance incompleto; no se resuelve intent.'),{code:'LIVE_ORDERS_INCOMPLETE'});
        remoteOrder=orderHistory.find(order=>order.clientOrderId===intent.clientOrderId)||null;
      }
      if (remoteOrder) await intent.update({exchangeOrderId:String(remoteOrder.orderId),status:remoteOrder.status,filledQuantity:remoteOrder.executedQty,averagePrice:remoteOrder.avgPrice});
    }
    const intervention = require('./manual-binance-intervention');
    const ownIds = new Set(intents.filter(o => o.exchangeOrderId && !intervention.observed(o.kind) && !o.kind.startsWith('SL') && !o.kind.startsWith('TP')).map(o => String(o.exchangeOrderId)));
    const intentByExchangeId = new Map(intents.filter(o => o.exchangeOrderId && !intervention.observed(o.kind) && !o.kind.startsWith('SL') && !o.kind.startsWith('TP')).map(o => [String(o.exchangeOrderId), o]));
    const protectiveKinds = new Map();
    for (const intent of intents.filter(o => o.kind.startsWith('SL') || o.kind.startsWith('TP'))) {
      if(intent.status==='INVALID_REFERENCE')continue;
      if(['REJECTED','NOT_SENT'].includes(intent.status))continue;
      if(liveExecutionState.unresolved(intent) && this.protectionLookupIds && !this.protectionLookupIds.has(intent.clientOrderId))continue;
      let remote;
      try {remote=await this.lookupLiveIntent(position, intent, true);}
      catch(error) {
        if(error.code!=='BINANCE_ORDER_IDENTITY_MISMATCH')throw error;
        await intent.update({status:'INVALID_REFERENCE'});
        await this.events.add('LIVE_PROTECTION_IDENTITY_MISMATCH','Referencia histórica de protección de otro contrato; no se atribuye a esta posición.','WARN',{positionId:position.id,clientOrderId:intent.clientOrderId,exchangeOrderId:error.exchangeOrderId,requestedSymbol:position.symbol,responseSymbol:error.responseSymbol});
        continue;
      }
      if (remote) await intent.update({status:remote.status,exchangeOrderId:String(remote.orderId)});
      if(!remote && liveExecutionState.unresolved(intent)){
        const audit=await require('./latest-record')(db.Event,{mode:'LIVE',type:'BINANCE_REQUEST_AUDIT',[Op.and]:where(json('metadata.clientOrderId'),intent.clientOrderId)},{attributes:['id','metadata']});
        // Historical -4130 was mislabeled ERROR/SUBMITTING. A negative lookup
        // alone is never evidence of rejection; the original response is.
        if(Number(audit?.metadata?.errorCode)===-4130){
          await intent.update({status:'REJECTED',filledQuantity:0});
          await this.events.add('EXECUTION_INTENT_RESOLVED','Protección rechazada confirmada; no se reenvía.','INFO',{positionId:position.id,symbol:position.symbol,operation:intent.kind,clientOrderId:intent.clientOrderId,localStatus:'REJECTED',binanceStatus:'REJECTED',uncertaintyReason:'-4130',resolution:'DEFINITIVE_REJECTION',auditEventId:audit.id,reconciliationAttempts:1,durationMs:Date.now()-new Date(intent.createdAt).getTime()});
        }
      }
      if (remote?.actualOrderId) { ownIds.add(String(remote.actualOrderId)); protectiveKinds.set(String(remote.actualOrderId), intent.kind); intentByExchangeId.set(String(remote.actualOrderId), intent); }
    }
    let ownedTrades = require('./live-trades').uniqueTrades(trades.filter(t => ownIds.has(String(t.orderId))));
    if (trades.length >= 1000 && !trades.evidenceComplete) throw Object.assign(Error('El historial LIVE requiere paginación adicional antes de confirmar contabilidad.'), { code: 'LIVE_TRADES_INCOMPLETE' });
    let manualIntervention = null;
    const foreign = trades.filter(t => !ownIds.has(String(t.orderId)) && n(t.time) >= new Date(position.openedAt || position.createdAt).getTime() &&
      String(t.positionSide || 'BOTH') === String(position.exchangeSnapshot?.positionSide || 'BOTH'));
    if (position.managedByBot && foreign.length) {
      this.reconciliationHealth().verifyExternal(position);
      if (!position.thesis?.manualBinanceIntervention) {
        await position.update({ thesis: { ...position.thesis, manualBinanceIntervention: { state: 'VERIFYING', source: 'BINANCE_EXTERNAL' } } });
        await this.events.add('EXTERNAL_POSITION_CHANGE', `Detectamos un cambio externo en ${position.symbol}. Verificando con Binance.`, 'INFO', { positionId: position.id, symbol: position.symbol });
      }
      orderHistory ||= await this.binance.allOrders(position.symbol, { startTime, endTime, limit: 1000 });
      const native = context.remoteQuantity == null ? (await this.binance.positions()).find(p => p.symbol === position.symbol &&
        String(p.positionSide || 'BOTH') === String(position.exchangeSnapshot?.positionSide || 'BOTH')) : null;
      const entries = intents.filter(o => o.kind === 'ENTRY'), entrySide = position.side === 'LONG' ? 'BUY' : 'SELL';
      const entryProven = entries.length && entries.every(o => o.clientOrderId?.startsWith(`BOTV3_${position.id}_`) &&
        ['FILLED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(o.status) && o.exchangeOrderId && n(o.filledQuantity) > 0) &&
        Math.abs(entries.reduce((sum,o)=>sum+n(o.filledQuantity),0)-ownedTrades.filter(t=>t.side===entrySide).reduce((sum,t)=>sum+n(t.qty),0)) <= 1e-8;
      const ambiguous = intents.some(o => !intervention.observed(o.kind) && !liveExecutionState.protective(o.kind) && liveExecutionState.unresolved(o)) ||
        require('./stop-replacement').active(position.thesis?.stopReplacement);
      manualIntervention = entryProven && !ambiguous ? intervention.proveReduction({ position, ownedTrades, allTrades: trades,
        remoteOrders: orderHistory, remoteQuantity: position.status === 'CLOSED' && position.thesis?.executionState?.orderResolutionState === 'CLOSE_CONFIRMED' ? 0 : context.remoteQuantity ?? n(native?.positionAmt),
        peers: context.peers || await db.Position.findAll({ where: { mode: 'LIVE', symbol: position.symbol, status: activeStatuses } }),
        complete: orderHistory.length < 1000 || orderHistory.evidenceComplete === true }) :
        { state: 'BLOCKED', blocker: ambiguous ? 'INTENT_UNRESOLVED' : 'OWNED_ENTRY_UNPROVEN' };
      if (manualIntervention.state === 'CONFIRMED') {
        for (const remoteOrder of manualIntervention.orders) {
          const orderFills = manualIntervention.trades.filter(t => String(t.orderId) === String(remoteOrder.orderId));
          const [record] = await db.Order.findOrCreate({ where: { clientOrderId: remoteOrder.clientOrderId }, defaults: {
            mode: 'LIVE', positionId: position.id, symbol: position.symbol, kind: manualIntervention.resolvedAs,
            exchangeOrderId: String(remoteOrder.orderId), status: remoteOrder.status, side: remoteOrder.side,
            quantity: remoteOrder.origQty, filledQuantity: remoteOrder.executedQty, averagePrice: remoteOrder.avgPrice,
          } });
          if (record.mode !== 'LIVE' || Number(record.positionId) !== Number(position.id) || record.symbol !== position.symbol ||
              !intervention.observed(record.kind) || String(record.exchangeOrderId) !== String(remoteOrder.orderId) ||
              record.side !== remoteOrder.side || Math.abs(n(record.averagePrice)-n(remoteOrder.avgPrice)) > 1e-8 ||
              Math.abs(n(record.filledQuantity)-orderFills.reduce((sum,t)=>sum+n(t.qty),0)) > intervention.tolerance(position.exchangeSnapshot?.step))
            throw Object.assign(Error('La orden externa observada contradice su atribución persistida.'), { code: 'LIVE_ACCOUNTING_INVALID' });
          if (!intents.some(o => o.id === record.id)) intents.push(record);
          intentByExchangeId.set(String(remoteOrder.orderId), record);
        }
        ownedTrades = require('./live-trades').uniqueTrades([...ownedTrades, ...manualIntervention.trades]);
      } else if (manualIntervention.state === 'BLOCKED') {
        // A later external conflict must not erase an earlier proved partial.
        // Retain only previously attributed IDs still present in native history;
        // the immutable Fill/commission checks below validate their replay.
        const confirmed = new Set(position.thesis?.manualBinanceIntervention?.confirmedTradeIds || []);
        const previous = trades.filter(t=>confirmed.has(String(t.id)) && intents.some(o=>intervention.observed(o.kind) && String(o.exchangeOrderId)===String(t.orderId)));
        for (const t of previous) intentByExchangeId.set(String(t.orderId), intents.find(o=>intervention.observed(o.kind) && String(o.exchangeOrderId)===String(t.orderId)));
        ownedTrades = require('./live-trades').uniqueTrades([...ownedTrades, ...previous]);
      }
    }
    for (const trade of ownedTrades) {
      const intent = intentByExchangeId.get(String(trade.orderId));
      const [fill] = await db.Fill.findOrCreate({
        where: {
          mode: "LIVE",
          symbol: position.symbol,
          exchangeTradeId: String(trade.id),
          positionId: position.id,
        },
        defaults: {
          positionId: position.id,
          orderId: intent?.id || null,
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
      if(fill.commissionAsset!==trade.commissionAsset || !Number.isFinite(Number(fill.commission)) || Math.abs(n(fill.commission)-n(trade.commission))>1e-12 || Math.abs(n(fill.quantity)-n(trade.qty))>1e-8)
        throw Object.assign(Error('Fill persistido no coincide con la comisión/cantidad confirmada por Binance.'),{code:'LIVE_ACCOUNTING_INVALID'});
      if (intervention.observed(intent?.kind) && (fill.side !== trade.side ||
          Math.abs(n(fill.quantity)-n(trade.qty)) > intervention.tolerance(position.exchangeSnapshot?.step) ||
          Math.abs(n(fill.price)-n(trade.price)) > 1e-8 || Math.abs(n(fill.realizedPnl)-n(trade.realizedPnl)) > 1e-10 ||
          (fill.orderId && Number(fill.orderId) !== Number(intent.id))))
        throw Object.assign(Error('Fill externo persistido contradice precio, resultado o identidad Binance.'), { code: 'LIVE_ACCOUNTING_INVALID' });
      if (!fill.orderId && intent?.id) await fill.update({ orderId: intent.id });
    }
    const previousAccounting=position.thesis?.commissionAccounting;
    const commissionAccounting = await require('./commissions').valueCommissions(ownedTrades,position.settlementAsset,previousAccounting,this.execution?.commissionResolver,{estimateRatePct:position.thesis?.liveFeeEstimate?.ratePct??position.policySnapshot?.liveFeeEstimatePct??0.06});
    const confirmedEntry=intents.filter(item=>item.kind==='ENTRY').reduce((total,item)=>total+n(item.filledQuantity),0);
    const observedEntry=ownedTrades.filter(item=>item.side===(position.side==='SHORT'?'SELL':'BUY')).reduce((total,item)=>total+n(item.qty),0);
    const missingNativeEvidence=previousAccounting?.commissions?.some(item=>!ownedTrades.some(trade=>String(trade.id)===item.tradeId));
    if (confirmedEntry > observedEntry + 1e-8 || missingNativeEvidence) Object.assign(commissionAccounting,{status:'FILL_UNKNOWN',convertedTotal:null,pendingReason:missingNativeEvidence?'PREVIOUS_TRADES_MISSING':'ENTRY_TRADES_INCOMPLETE',confirmedEntryQuantity:confirmedEntry,observedEntryQuantity:observedEntry,...(missingNativeEvidence?{commissions:previousAccounting.commissions,feesNative:previousAccounting.feesNative}:{} )});
    if(commissionAccounting.status==='PENDING' && commissionAccounting.riskConvertedTotal===null)throw Object.assign(Error('Comisión pendiente sin reserva de seguridad verificable.'),{code:'ACCOUNTING_RESERVE_UNAVAILABLE'});
    const commissions = commissionAccounting.convertedTotal;
    const gross = ownedTrades.reduce((sum, trade) => sum + n(trade.realizedPnl), 0);
    if (income.some(item=>item.incomeType === 'FUNDING_FEE' && n(item.income) !== 0 && item.asset !== position.settlementAsset)) throw Object.assign(Error('Funding en una moneda distinta: requiere valuación confirmada.'),{code:'LIVE_ACCOUNTING_INVALID'});
    const fundingEvents = income
      .filter((item) => item.incomeType === "FUNDING_FEE" && n(item.time) >= new Date(position.openedAt || position.createdAt).getTime() && (!position.closedAt || n(item.time) <= endTime))
      .map(item => ({
        id: `LIVE:${item.tranId || `${item.time}:${item.income}`}`,
        at: new Date(n(item.time)).toISOString(),
        amount: n(item.income),
        asset: item.asset || position.settlementAsset,
        source: 'BINANCE_INCOME_HISTORY',
      }));
    const durableFunding = new Map((position.fundingState?.events || []).map(event => [event.id, event]));
    for(const event of fundingEvents){
      const previous=durableFunding.get(event.id);
      if(previous&&(n(previous.amount)!==n(event.amount)||previous.asset!==event.asset||Date.parse(previous.at)!==Date.parse(event.at)))
        throw Object.assign(Error('Funding persistido contradice evidencia Binance.'),{code:'LIVE_ACCOUNTING_INVALID'});
      durableFunding.set(event.id,event);
    }
    // REST retention does not erase a payment already proved and persisted.
    const funding=[...durableFunding.values()].reduce((sum,event)=>sum+n(event.amount),0);
    const closingSide = position.side === "LONG" ? "SELL" : "BUY";
    const partialFilled = ownedTrades.some(trade=>trade.side===closingSide&&n(trade.qty)>0&&intentByExchangeId.get(String(trade.orderId))?.kind==='PARTIAL');
    const exits = ownedTrades.filter(
      (trade) => trade.side === closingSide,
    );
    const exitQty = exits.reduce((sum, trade) => sum + n(trade.qty), 0);
    const exitPrice = exitQty
      ? exits.reduce((sum, trade) => sum + n(trade.price) * n(trade.qty), 0) /
        exitQty
      : null;
    await position.update({
      partialTaken: Boolean(position.partialTaken || partialFilled),
      fees: commissions,
      entryFee: commissionAccounting.status !== 'VALUED' ? null : commissionAccounting.commissions.filter(item=>intentByExchangeId.get(item.orderId)?.kind === 'ENTRY').reduce((sum,item)=>sum+item.convertedAmount,0),
      thesis:{...position.thesis,commissionAccounting,...(manualIntervention ? { manualBinanceIntervention: {
        ...position.thesis?.manualBinanceIntervention, state: manualIntervention.state, blocker: manualIntervention.blocker || null,
        resolvedAs: manualIntervention.resolvedAs || null, source: 'BINANCE_EXTERNAL', verifiedAt: new Date().toISOString(),
        orderIds: manualIntervention.orders?.map(o=>String(o.orderId)) || [],
        tradeIds: manualIntervention.trades?.map(t=>String(t.id)) || [],
        confirmedTradeIds: [...new Set([...(position.thesis?.manualBinanceIntervention?.confirmedTradeIds || []),
          ...(manualIntervention.state === 'CONFIRMED' ? manualIntervention.trades.map(t=>String(t.id)) : [])])],
        remainingQuantity: manualIntervention.remainingQuantity ?? null,
        closedAt: manualIntervention.closedAt || null,
        externalQuantity: manualIntervention.externalQuantity ?? null,
        ...(n(manualIntervention.externalQuantity) ? { externalAfterClose: { quantity: manualIntervention.externalQuantity,
          tradeIds: manualIntervention.externalTradeIds, observedAt: new Date().toISOString() } } : {}),
      } } : {})},
      funding,
      grossPnl: gross,
      netPnl: commissions === null ? null : gross - commissions + funding,
      fundingState: { ...(position.fundingState || {}), accountingStatus:'KNOWN',accountingSource:'BINANCE_CONFIRMED_INCOME',
        events: [...durableFunding.values()].sort((a, b) => new Date(a.at) - new Date(b.at)) },
      realizedR: commissions !== null && n(position.initialRiskUsd)
        ? (gross - commissions + funding) / n(position.initialRiskUsd)
        : null,
      exitPrice: exitPrice || position.exitPrice,
    });
    if(previousAccounting?.status==='PENDING' && commissionAccounting.status==='VALUED'){
      this.cachedLearning=null;this.learningRead=null;
      await this.events.add('COMMISSION_VALUED',`${position.symbol}: comisiones nativas valoradas con evidencia histórica Binance.`,'INFO',{positionId:position.id,settlementAsset:position.settlementAsset,feesNative:commissionAccounting.feesNative,convertedTotal:commissionAccounting.convertedTotal,references:commissionAccounting.commissions.map(item=>({tradeId:item.tradeId,source:item.source,reference:item.reference,priceTimestamp:item.priceTimestamp}))});
    }
    else if(commissionAccounting.status==='PENDING' && commissionAccounting.commissions.some(item=>item.attempts>(previousAccounting?.commissions?.find(saved=>saved.tradeId===item.tradeId)?.attempts||0))){
      await this.events.add('COMMISSION_VALUATION_RETRY',`${position.symbol}: valoración histórica pendiente; reserva estimada conservada.`,'WARN',{positionId:position.id,settlementAsset:position.settlementAsset,provisionalReserve:commissionAccounting.provisionalReserve,pending:commissionAccounting.commissions.filter(item=>item.status==='PENDING').map(item=>({tradeId:item.tradeId,nativeAsset:item.nativeAsset,nativeAmount:item.nativeAmount,fillTimestamp:item.fillTimestamp,attempts:item.attempts,lastAttemptAt:item.lastAttemptAt,nextRetryAt:item.nextRetryAt,code:item.lastErrorCode,priceDiagnostic:item.lastPriceError}))});
    }
    return {
      trades: ownedTrades,
      allTradesSinceOpen: trades.filter(trade=>n(trade.time)>=new Date(position.openedAt || position.createdAt).getTime()),
      orderHistory,
      intents,
      commissionAccounting,
      income,
      manualIntervention,
      exitPrice,
      lastTradePrice: (()=>{const end=Math.max(0,...exits.map(trade=>n(trade.time))),prices=exits.filter(trade=>n(trade.time)===end).map(trade=>n(trade.price));return prices.length?(position.side==='LONG'?Math.min(...prices):Math.max(...prices)):null;})(),
      exitReason: (() => { const last = [...exits].sort((a, b) => n(a.time) - n(b.time)).at(-1), kind = protectiveKinds.get(String(last?.orderId)) || intentByExchangeId.get(String(last?.orderId))?.kind; return kind?.startsWith('TP') ? 'TAKE_PROFIT' : kind?.startsWith('SL') ? require('./exit').stopCloseReason(position) : intervention.observed(kind) ? 'MANUAL_BINANCE_CLOSE' : null; })(),
      lastTradeAt: ownedTrades.length
        ? new Date(Math.max(...ownedTrades.map((trade) => n(trade.time))))
        : null,
    };
  }

  async confirmOpenLiveExecution(position, accounting) {
    const state = position.thesis?.executionState || {}, entries = accounting.intents.filter(o => o.kind === 'ENTRY');
    if (position.status !== 'OPEN_PROTECTED' || !['VALUED', 'PENDING'].includes(accounting.commissionAccounting.status) ||
        position.exchangeSnapshot?.protectionSource !== 'BINANCE' || !position.exchangeSnapshot.slOrderId ||
        !position.exchangeSnapshot.tpOrderId || !Number.isFinite(Number(position.exchangeSnapshot.lastSync)) ||
        !entries.length || entries.some(o => !['FILLED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(o.status) || !o.exchangeOrderId || !(n(o.filledQuantity) > 0)) ||
        accounting.intents.some(liveExecutionState.unresolved) ||
        require('./stop-replacement').active(position.thesis?.stopReplacement) ||
        position.thesis?.stopReplacement?.state === 'MANUAL_REVIEW_REQUIRED' || state.orderResolutionState === 'MANUAL_REVIEW_REQUIRED') return false;
    const signed = accounting.trades.reduce((sum, t) => sum + n(t.qty) * (t.side === 'BUY' ? 1 : -1), 0);
    const entryQuantity = accounting.trades.filter(t => t.side === (position.side === 'LONG' ? 'BUY' : 'SELL')).reduce((sum, t) => sum + n(t.qty), 0);
    const filled = entries.reduce((sum, o) => sum + n(o.filledQuantity), 0);
    if (!(n(position.remainingQuantity) > 0) || Math.abs(entryQuantity - filled) > 1e-8 ||
        Math.abs(signed - n(position.remainingQuantity) * (position.side === 'LONG' ? 1 : -1)) > 1e-8) return false;
    const entry = entries.at(-1), resolved = Boolean(state.reconciliationPending || state.historicalFillState === 'UNKNOWN' ||
      ['UNKNOWN', 'SUBMITTING', 'ORDER_UNCERTAIN'].includes(state.orderStatus) ||
      ['AWAITING_RECONCILIATION', 'TRADES_OR_EXPOSURE_UNRESOLVED'].includes(state.orderResolutionState));
    await position.update({ thesis: { ...position.thesis, executionState: { ...state,
      exposure: 'PROTECTED', protectionsConfirmed: true, fillConfirmed: true, historicalFillState: 'CONFIRMED',
      orderStatus: entry.status, entryOrderId: String(entry.exchangeOrderId), clientOrderId: entry.clientOrderId,
      reconciliationPending: false, exchangeCurrentlyFlat: false, exchangeFlatConfirmed: false,
      orderResolutionState: 'OPEN_CONFIRMED', nextRetryAt: null,
      resolvedAt: resolved ? new Date().toISOString() : state.resolvedAt || null } } });
    if (resolved) await this.events.add('EXECUTION_INTENT_RESOLVED', 'Exposición, fills y ambas protecciones LIVE confirmados.', 'INFO', {
      positionId: position.id, symbol: position.symbol, operation: position.thesis?.stopReplacement ? 'SL_REPLACE' : 'ENTRY',
      clientOrderId: position.thesis?.stopReplacement?.clientOrderId || entry.clientOrderId,
      entryOrderId: entry.exchangeOrderId, resolution: 'OPEN_CONFIRMED', remainingQuantity: n(position.remainingQuantity),
      slOrderId: position.exchangeSnapshot.slOrderId, tpOrderId: position.exchangeSnapshot.tpOrderId,
      at: position.thesis.executionState.resolvedAt,
    });
    return true;
  }
  async recoverIncompleteLiveProtection(position, accounting) {
    if (position.status !== 'OPEN_UNPROTECTED' || (position.exchangeSnapshot?.slOrderId && position.exchangeSnapshot?.tpOrderId) ||
        !this.execution.flattenUnprotected || require('./stop-replacement').active(position.thesis?.stopReplacement)) return;
    const entry = accounting.intents.filter(o=>o.kind==='ENTRY');
    const signed = accounting.trades.reduce((sum,t)=>sum+n(t.qty)*(t.side==='BUY'?1:-1),0);
    const ownIds = new Set(accounting.trades.map(t=>String(t.orderId)));
    if (!entry.length || entry.some(o=>!['FILLED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(o.status)||!o.exchangeOrderId||!(n(o.filledQuantity)>0)) ||
        accounting.intents.some(o=>liveExecutionState.unresolved(o)&&!liveExecutionState.protective(o.kind)) || accounting.commissionAccounting.status==='FILL_UNKNOWN' ||
        accounting.allTradesSinceOpen?.some(t=>n(t.qty)>0&&!ownIds.has(String(t.orderId))) ||
        Math.abs(signed-n(position.remainingQuantity)*(position.side==='LONG'?1:-1))>1e-8) return;
    this.execution.closing.add(position.id);this.execution.revision=(this.execution.revision||0)+1;
    try {
      await position.update({thesis:{...position.thesis,executionFailure:{code:'PROTECTION_UNCONFIRMED',at:new Date().toISOString()},
        executionState:{...position.thesis.executionState,reconciliationPending:true}}});
      await this.execution.flattenUnprotected(position);
    } catch (error) {
      await this.events.add('UNPROTECTED_CLOSE_FAILED','Cierre de seguridad no confirmado; se conserva el intent y se reintenta sólo su resolución.',
        'CRITICAL',{positionId:position.id,symbol:position.symbol,code:safeException(error).code});
    } finally { this.execution.closing.delete(position.id); }
  }
  reconciliationHealth() {
    return this.liveReconciliationHealth ||= new (require('./live-reconciliation-health'))({
      retryMs: cfg.reconcileMs,
      onTimeout: () => this.trackShutdownJob((async () => {
        if (this.shuttingDown) return;
        const attempt = this.liveReconciliationPromise, epoch = this.stateEpoch, incident = this.degradation;
        try {
          await this.events.add('LIVE_RECONCILIATION_TIMEOUT',
            'Conciliación excedió el plazo; entradas bloqueadas y gate conservado hasta finalizar el intento.', 'ERROR',
            { lastAttemptAt: this.liveReconciliationHealth.value.lastAttemptAt, blocker: 'RECONCILIATION_TIMEOUT' });
        } catch (error) { this.logger?.error({ code: safeException(error).code }, 'reconciliation timeout audit failed'); }
        if (!attempt || this.liveReconciliationPromise !== attempt || epoch !== this.stateEpoch || incident !== this.degradation) return;
        const bot = await this.config();
        if (bot.mode === 'LIVE' && (bot.state === 'RUNNING' || bot.state === 'RECONCILING' && incident?.component === 'LIVE_RECONCILIATION'))
          await this.setState('DEGRADED', 'Conciliación excedió el plazo; revisión manual requerida.',
            { reason: 'RECONCILIATION_TIMEOUT', component: 'LIVE_RECONCILIATION', code: 'RECONCILIATION_TIMEOUT',
              expectedFrom: bot.state, expectedIncident: incident, expectedEpoch: epoch });
      })()),
    });
  }
  reconciliationStatus(bot) {
    const result = this.reconciliationHealth().snapshot(), d = this.degradation;
    // Ownership/exposure confirmation is independent of market, capital and
    // risk readiness. Recovery blockers remain in recovery/currentSafety.
    if (bot?.state === 'RECONCILING' && result.state === 'NOT_REQUIRED' && !d) {
      result.state = 'MANUAL_REVIEW_REQUIRED'; result.reason = 'UNKNOWN_PREVIOUS_INCIDENT';
      result.blocker = 'UNKNOWN_PREVIOUS_INCIDENT';
    }
    return result;
  }
  async reconcileLive({ safetyActions = true } = {}) {
    if(this.liveReconciliationPromise)return this.liveReconciliationPromise;
    if(this.shuttingDown)return;
    if(this.execution?.lock || this.execution?.closing?.size || this.execution?.recoveryGate)return;
    // Hold the execution gate across all REST reads and DB updates, not just
    // at the start: a tick cannot mutate exposure against an older snapshot.
    if(this.execution)this.execution.reconciling=true;
    const health = this.reconciliationHealth(); health.begin();
    this.latestReconciliationBlockers = [];
    this.latestManualResolutions = [];
    this.liveReconciliationPromise=this.reconcileLiveOnce({ safetyActions }).then(result => {
      health.finish(result ? this.latestReconciliationBlockers : [{ reason: 'RECONCILIATION_NOT_CONFIRMED' }], { resolutions: this.latestManualResolutions });
      return result;
    }, error => { health.fail(error); throw error; }).finally(()=>{if(this.execution)this.execution.reconciling=false;this.liveReconciliationPromise=null;});
    return this.liveReconciliationPromise;
  }
  async reconcileLiveOnce({ safetyActions = true } = {}) {
    // Maintenance must not finalize the gap between provisional Position and
    // persisted intent while the serialized execution path is still opening.
    if (this.execution?.lock || this.execution?.closing?.size) return;
    const stopRecoveryErrors=safetyActions && this.execution.recoverStopReplacements?await this.execution.recoverStopReplacements():[];
    this.latestManualResolutions ||= [];
    const pending=await db.Order.findAll({where:liveExecutionState.pendingWhere,attributes:['positionId','kind','clientOrderId','status']});
    // Rotate historical unknown protections in bounded batches. Normal active
    // protections are still checked; hundreds of legacy intents must not turn
    // a periodic safety check into a REST request burst.
    const unknownProtections=pending.filter(order=>liveExecutionState.protective(order.kind)&&liveExecutionState.unresolved(order));
    const offset=(this.protectionLookupOffset||0)%Math.max(1,unknownProtections.length);
    this.protectionLookupIds=new Set(Array.from({length:Math.min(3,unknownProtections.length)},(_,i)=>unknownProtections[(offset+i)%unknownProtections.length].clientOrderId));
    this.protectionLookupOffset=offset+this.protectionLookupIds.size;
    const pendingPositionIds=[...new Set(pending.map(order=>order.positionId))];
    const [account, remote, local] = await Promise.all([
      this.binance.account(),
      this.binance.positions(),
      db.Position.findAll({ where: { mode: "LIVE", [Op.or]: [{status:activeStatuses},{status:'CLOSED',netPnl:null},
        ...(pendingPositionIds.length ? [{id:pendingPositionIds}] : []),
        {status:'CLOSED',[Op.and]:where(json('thesis.executionState.orderResolutionState'),'AWAITING_RECONCILIATION')},
        {status:'CLOSED',[Op.and]:where(json('thesis.manualBinanceIntervention.externalOrdersState'),'PENDING')},
        {status:'CLOSED',closeReason:'BINANCE_CONFIRMED_CLOSE',[Op.and]:where(json('thesis.executionFailure.message'),'Hard Stop no confirmado por REST; no se continúa a Take Profit.')},
        ...(this.degradation?.component==='EXECUTION' && this.degradation.positionIds?.length ? [{id:this.degradation.positionIds}] : []),
      ] } }),
    ]);
    const active = remote.filter((row) => Math.abs(n(row.positionAmt)) > 0);
    // Current financial uncertainty has priority over the historical backlog.
    for(const intent of unknownProtections)if(local.some(position=>position.id===intent.positionId&&activeStatuses.includes(position.status)))this.protectionLookupIds.add(intent.clientOrderId);
    if (this.execution?.lock || this.execution?.closing?.size) return;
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
    const blockers = [];
    const block = (reason, position, details = {}) => {
      mismatch = true;
      blockers.push({ reason, positionId: position.id, symbol: position.symbol, ...details });
    };
    const accountingWarnings = [];
    const rememberAccounting = position => {
      if (position.thesis?.commissionAccounting?.status && position.thesis.commissionAccounting.status !== 'VALUED') accountingWarnings.push({positionId:position.id,symbol:position.symbol,exposure:position.status === 'CLOSED' ? 'NONE' : position.status === 'OPEN_PROTECTED' ? 'PROTECTED' : 'UNKNOWN',valuationStatus:position.thesis.commissionAccounting.status,commissions:position.thesis.commissionAccounting.commissions.filter(item=>item.status === 'PENDING')});
    };
    for (const row of active) {
      const exchange = await this.binance.exchange(row.symbol,{requireTrading:false});
      const side = n(row.positionAmt) > 0 ? "LONG" : "SHORT";
      const quantity = Math.abs(n(row.positionAmt));
      const entry = n(row.entryPrice);
      let position = local.find(
        (item) =>
          item.symbol === row.symbol &&
          !['CLOSED','ENTRY_FAILED'].includes(item.status) &&
          item.side === side &&
          String(item.exchangeSnapshot?.positionSide || "BOTH") ===
            String(row.positionSide || "BOTH"),
      );
      if (!position)
        position = await db.Position.create({
          mode: "LIVE",
          symbol: row.symbol,
          settlementAsset: exchange.marginAsset,
          side,
          managedByBot: false,
          status: "OPEN_UNPROTECTED",
          strategy: "IMPORTED",
          openedAt: new Date(),
          thesis: local.some(p=>p.managedByBot && p.symbol===row.symbol && p.side!==side &&
            String(p.exchangeSnapshot?.positionSide || 'BOTH')===String(row.positionSide || 'BOTH')) ?
            { externalIntervention: { source: 'BINANCE_EXTERNAL_REVERSAL', requiresReview: true } } : {},
        });
      if (!position.managedByBot && position.thesis?.externalIntervention?.requiresReview)
        block('EXTERNAL_POSITION_CONFLICT', position, { externalQuantity: n(row.positionAmt) });
      let liveConfiguration=position.thesis?.liveConfiguration;
      if(position.managedByBot){
        liveConfiguration ||= {marginMode:position.policySnapshot?.marginMode||'ISOLATED',
          leverage:n(position.thesis?.initialExecution?.leverage||position.leverage)};
        if((row.marginType&&String(row.marginType).toUpperCase()!==liveConfiguration.marginMode)||
          (liveConfiguration.leverage>0&&n(row.leverage)!==liveConfiguration.leverage))
          block('LIVE_POSITION_CONFIGURATION_CHANGED',position,{expected:liveConfiguration,
            observed:{marginMode:row.marginType||null,leverage:n(row.leverage)}});
      }
      const replacementId=position.thesis?.stopReplacement?.clientOrderId;
      const preferred=orders.find(order=>order.clientOrderId===replacementId);
      const { stop: sl, target: tp } = protectiveOrders(row, preferred?[preferred,...orders.filter(order=>order!==preferred)]:orders, position);
      if(position.managedByBot&&require('./stop-replacement').active(position.thesis?.stopReplacement)){
        // An unresolved replacement owns status/protection transitions. Still
        // reconcile its fills and continue checking every other position.
        block('SL_REPLACE_ACTIVE', position, { state: position.thesis.stopReplacement.state });
        await this.syncLiveAccounting(position);rememberAccounting(position);
        continue;
      }
      const notional = Math.abs(n(row.notional)) || quantity * n(row.markPrice);
      const accountPosition = account.positions?.find(p => p.symbol === row.symbol && String(p.positionSide || 'BOTH') === String(row.positionSide || 'BOTH'));
      const status = sl && tp ? "OPEN_PROTECTED" : "OPEN_UNPROTECTED";
      const risk = sl
        ? Math.max(0, (entry - n(sl.stopPrice))*(side === 'LONG' ? 1 : -1)) * quantity
        : notional * 0.05;
      let accounting;
      if (position.managedByBot) {
        // Resolve original order IDs/fills before judging a growing partial
        // ENTRY. A quantity step is executable exposure, not roundoff.
        accounting = await this.syncLiveAccounting(position, { remoteQuantity: n(row.positionAmt), peers: local });
        const signed = accounting.trades.reduce((sum,t)=>sum+n(t.qty)*(t.side==='BUY'?1:-1),0);
        const quantityTolerance = n(exchange.step)>0 ? Math.min(1e-8,n(exchange.step)/2) : 1e-8;
        if (accounting.manualIntervention?.state === 'BLOCKED' || (accounting.commissionAccounting.status !== 'FILL_UNKNOWN' &&
            Math.abs(signed-n(row.positionAmt)) > quantityTolerance)) {
          await position.update({status:'RECONCILING',
            exchangeSnapshot:{...position.exchangeSnapshot,ownershipConflict:true,lastSync:Date.now(),
              observedQuantity:quantity,markPrice:row.markPrice,unrealizedPnl:row.unRealizedProfit},
            thesis:{...position.thesis,executionState:{...position.thesis?.executionState,
              exposure:'UNKNOWN',reconciliationPending:true,orderResolutionState:'TRADES_OR_EXPOSURE_UNRESOLVED'}}});
          block('LIVE_EXPOSURE_EVIDENCE_MISMATCH',position,{binanceQuantity:quantity,ownedFillQuantity:Math.abs(signed),manualInterventionGate:accounting.manualIntervention?.blocker || null,
            dbQuantity:n(position.remainingQuantity),stopConfirmed:Boolean(sl),targetConfirmed:Boolean(tp)});
          rememberAccounting(position);
          continue;
        }
      }
      if (position.managedByBot && status !== "OPEN_PROTECTED") block('POSITION_UNPROTECTED', position,
        { binanceQuantity: quantity, dbQuantity: n(position.remainingQuantity), stopConfirmed: Boolean(sl), targetConfirmed: Boolean(tp),
          observedOrderIds: orders.filter(order => order.symbol === position.symbol).map(order => String(order.orderId)) });
      const confirmedEntryQuantity = position.managedByBot && accounting.commissionAccounting.status !== 'FILL_UNKNOWN'
        ? accounting.trades.filter(t=>t.side===(side==='LONG'?'BUY':'SELL')).reduce((sum,t)=>sum+n(t.qty),0) : 0;
      await position.update({
        settlementAsset: exchange.marginAsset,
        entryPrice: entry,
        quantity: position.managedByBot ? confirmedEntryQuantity || position.quantity : quantity,
        remainingQuantity: quantity,
        notional,
        margin: n(accountPosition?.positionInitialMargin || accountPosition?.initialMargin || row.positionInitialMargin) || (row.marginType === 'isolated' && n(row.isolatedWallet) > 0 ? n(row.isolatedWallet) : notional / Math.max(1, n(row.leverage))),
        leverage: n(row.leverage),
        plannedRiskUsd: risk,
        initialRiskUsd: isExternal(position) ? 0 : n(position.initialRiskUsd) || risk,
        stopPrice: position.managedByBot && position.stopPrice ? position.stopPrice : sl?.stopPrice || null,
        currentStop: sl?.stopPrice || null,
        targetPrice: tp?.stopPrice || null,
        status,
        thesis:{...position.thesis,...(liveConfiguration?{liveConfiguration}:{}),executionState:{...position.thesis?.executionState,exposure:status === 'OPEN_PROTECTED'?'PROTECTED':'UNPROTECTED',protectionsConfirmed:status === 'OPEN_PROTECTED',exchangeFlatConfirmed:false}},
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
          tick: exchange.tick,
          step: exchange.step,
          protectionSource: 'BINANCE',
          protectionOrders: [sl, tp].filter(Boolean).map(order => ({ orderId: order.orderId, type: order.type, stopPrice: order.stopPrice, side: order.side, workingType: order.workingType, reduceOnly: order.reduceOnly, closePosition: order.closePosition })),
        },
      });
      if (position.managedByBot) {
        rememberAccounting(position);
        if (safetyActions) await this.recoverIncompleteLiveProtection(position, accounting);
        const replacement=position.thesis?.stopReplacement?.version===2?null:position.thesis?.stopReplacement;
        if(replacement && ['PENDING','AWAITING_RECONCILIATION'].includes(replacement.state)){
          const intent=accounting.intents.find(order=>order.clientOrderId===replacement.clientOrderId);
          if(!intent && !orders.some(order=>order.clientOrderId===replacement.clientOrderId)){
            // Crash before durable intent creation: this execution path cannot
            // POST before Order.findOrCreate, so no order was sent.
            await position.update({thesis:{...position.thesis,stopReplacement:{...replacement,state:'NOT_SENT',resolvedAt:new Date().toISOString()}}});
          }else if(intent?.status==='REJECTED'){
            await position.update({thesis:{...position.thesis,stopReplacement:{...replacement,state:'MANUAL_REVIEW_REQUIRED'}}});
          }
        }
        if(replacement && ['PENDING','AWAITING_RECONCILIATION'].includes(replacement.state) && sl?.clientOrderId===replacement.clientOrderId && n(sl.stopPrice)===n(replacement.newStop)){
          await position.update({thesis:{...position.thesis,stopReplacement:{...replacement,state:'CONFIRMED',resolvedAt:new Date().toISOString()}}});
          await this.events.add('EXECUTION_INTENT_RESOLVED','Reemplazo del STOP confirmado con Binance.','INFO',{positionId:position.id,symbol:position.symbol,operation:'SL_REPLACE',clientOrderId:replacement.clientOrderId,localStatus:'CONFIRMED',binanceStatus:sl.status,resolution:'PROTECTION_CONFIRMED',reconciliationAttempts:1,durationMs:Date.now()-new Date(replacement.at).getTime()});
        }
        await this.confirmOpenLiveExecution(position, accounting);
        if (accounting.manualIntervention?.state === 'CONFIRMED') {
          this.latestManualResolutions.push({ positionId: position.id, symbol: position.symbol, resolvedAs: 'MANUAL_BINANCE_PARTIAL' });
          const persistedIds = position.thesis?.manualBinanceIntervention?.notifiedTradeIds || [];
          const newIds = accounting.manualIntervention.trades.map(t=>String(t.id)).filter(id=>!persistedIds.includes(id));
          if (newIds.length) {
            await this.events.add('MANUAL_BINANCE_PARTIAL', `${position.symbol}: reducción manual en Binance conciliada.`, 'INFO', { positionId: position.id, symbol: position.symbol, tradeIds: newIds, remainingQuantity: quantity });
            await position.update({ thesis: { ...position.thesis, manualBinanceIntervention: { ...position.thesis.manualBinanceIntervention,
              notifiedTradeIds: [...new Set([...persistedIds, ...newIds])] } } });
          }
        }
        const executionBlocker = this.livePositionBlocker(position, true);
        // Accounting has its own degradation/audit path below; retain its
        // exact reason and keep native fee valuation warnings non-blocking.
        if (executionBlocker && executionBlocker.component !== 'ACCOUNTING' && status === 'OPEN_PROTECTED')
          block(executionBlocker.reason, position);
      }
    }
    for (const position of local) {
      const stillOpen = active.some(
        (row) =>
          !['CLOSED','ENTRY_FAILED'].includes(position.status) &&
          row.symbol === position.symbol &&
          (n(row.positionAmt) > 0 ? 'LONG' : 'SHORT') === position.side &&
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
      const native = remote.find(row => row.symbol === position.symbol && String(row.positionSide || 'BOTH') === String(position.exchangeSnapshot?.positionSide || 'BOTH'));
      const accounting = await this.syncLiveAccounting(position, { remoteQuantity: n(native?.positionAmt), peers: local });
      if (this.execution?.lock || this.execution?.closing?.size) return;
      let resolutionState=null;
      if (!accounting.trades.length) {
        const entryIntents = accounting.intents.filter(intent=>intent.kind === 'ENTRY');
        // The durable intent is created before any POST in this execution path.
        let terminal = accounting.intents.length === 0;
        for (const intent of entryIntents) {
          const openedAt=new Date(position.openedAt || position.createdAt).getTime(),now=Date.now();
          let remoteEntry=await this.binance.orderByClientId(position.symbol,intent.clientOrderId);
          const attempts=n(position.thesis?.executionState?.reconciliationAttempts)+1;
          let history=null,binanceCode=Number(position.thesis?.executionFailure?.binanceCode)||null,auditEventId=null;
          if(!remoteEntry && now-openedAt>=30000){
            history=accounting.orderHistory||await this.binance.allOrders(position.symbol,{startTime:Math.max(0,openedAt-60000),endTime:now,limit:1000});
            remoteEntry=history.find(item=>item.clientOrderId===intent.clientOrderId)||null;
            if(remoteEntry?.orderId)await intent.update({exchangeOrderId:String(remoteEntry.orderId),status:remoteEntry.status,filledQuantity:remoteEntry.executedQty,averagePrice:remoteEntry.avgPrice});
            if(!binanceCode){
              const audits=await db.Event.findAll({where:{mode:'LIVE',type:'BINANCE_REQUEST_AUDIT',createdAt:{[Op.between]:[new Date(openedAt-60000),new Date(openedAt+300000)]}},attributes:['id','metadata'],order:[['id','DESC']],limit:50});
              const rejection=audits.find(item=>item.metadata?.clientOrderId===intent.clientOrderId && Number(item.metadata?.errorCode)===-1111);
              if(rejection){binanceCode=-1111;auditEventId=rejection.id;}
            }
          }
          const evidence=require('./order-resolution').resolveEntry({remote:remoteEntry,localStatus:binanceCode===-1111?'REJECTED':intent.status,binanceCode,allOrders:history,allTrades:accounting.allTradesSinceOpen||[],openOwnedOrders:orders.filter(item=>item.symbol===position.symbol&&item.clientOrderId?.startsWith(`BOTV3_${position.id}_`)),flat:true,ageMs:now-openedAt,attempts});
          resolutionState={...evidence,attempts,at:new Date(now).toISOString(),nextRetryAt:evidence.state==='MANUAL_REVIEW_REQUIRED'?null:new Date(now+cfg.reconcileMs).toISOString(),auditEventId};
          if(evidence.state!=='NO_FILL_CONFIRMED' && position.thesis?.executionState?.orderResolutionState!==evidence.state)await this.events.add('BINANCE_ORDER_RESOLUTION_AUDIT',`${position.symbol}: ${evidence.state}`, 'INFO',{positionId:position.id,symbol:position.symbol,operation:'ENTRY',clientOrderId:intent.clientOrderId,orderId:remoteEntry?.orderId||null,localStatus:intent.status,binanceStatus:remoteEntry?.status||'NOT_FOUND',resolution:evidence.state,orderStatus:remoteEntry?.status||'NOT_FOUND',allOrdersCount:history?.length??null,userTradesCount:(accounting.allTradesSinceOpen||[]).length,exchangeCurrentlyFlat:true,attempts,reconciliationAttempts:attempts,ageMs:now-openedAt,durationMs:now-openedAt,binanceCode,auditEventId});
          if(evidence.state!=='NO_FILL_CONFIRMED'){terminal=false;break;}
          terminal=true;
          await intent.update({status:remoteEntry?.status||'REJECTED',exchangeOrderId:remoteEntry?.orderId?String(remoteEntry.orderId):intent.exchangeOrderId,filledQuantity:0});
        }
        // Absence alone never proves an ambiguous POST failed. Pending/NEW or
        // missing exchange orders keep ownership and block another entry.
        if (terminal && accounting.intents.every(intent=>intent.kind === 'ENTRY') && !orders.some(order=>order.symbol === position.symbol && order.clientOrderId?.startsWith(`BOTV3_${position.id}_`))) {
          await position.update({status:'ENTRY_FAILED',quantity:0,remainingQuantity:0,margin:0,notional:0,plannedRiskUsd:0,initialRiskUsd:0,entryPrice:null,entryFee:null,fees:null,grossPnl:null,netPnl:null,realizedR:null,closedAt:new Date(),closeReason:'ENTRY_NO_FILL',thesis:{...position.thesis,executionState:{...position.thesis?.executionState,fillConfirmed:false,exposure:'NONE',exchangeCurrentlyFlat:true,exchangeFlatConfirmed:true,historicalFillState:'NO_FILL',orderResolutionState:'NO_FILL_CONFIRMED',orderStatus:entryIntents.length?entryIntents.at(-1).status:'NOT_SENT',reconciliationAttempts:resolutionState?.attempts||0,lastReconciliationAttempt:resolutionState?.at||new Date().toISOString(),rejectAuditEventId:resolutionState?.auditEventId||null}}});
          await this.events.add('LIVE_ENTRY_FINALIZED_NO_FILL',`${position.symbol}: entrada finalizada sin fill confirmado ni exposición.`, 'INFO',{positionId:position.id,clientOrderIds:entryIntents.map(intent=>intent.clientOrderId)});
          continue;
        }
      }
      const signedQuantity = accounting.trades.reduce(
        (sum, trade) => sum + n(trade.qty) * (trade.side === "BUY" ? 1 : -1),
        0,
      );
      if (
        accounting.trades.length &&
        accounting.commissionAccounting.status !== 'FILL_UNKNOWN' &&
        Math.abs(signedQuantity) <= require('./manual-binance-intervention').tolerance(position.exchangeSnapshot?.step) &&
        accounting.manualIntervention?.state !== 'BLOCKED'
      ) {
        if (accounting.manualIntervention?.state === 'CONFIRMED' && position.status !== 'CLOSED') {
          const fresh = (await this.binance.positions()).find(row => row.symbol === position.symbol &&
            String(row.positionSide || 'BOTH') === String(position.exchangeSnapshot?.positionSide || 'BOTH'));
          if (Math.abs(n(fresh?.positionAmt)-n(accounting.manualIntervention.externalQuantity)) > require('./manual-binance-intervention').tolerance(position.exchangeSnapshot?.step)) {
            await position.update({ status: 'RECONCILING', exchangeSnapshot: { ...position.exchangeSnapshot,
              ownershipConflict: true, observedQuantity: Math.abs(n(fresh?.positionAmt)) },
              thesis: { ...position.thesis, executionState: { ...position.thesis?.executionState,
                exposure: 'UNKNOWN', reconciliationPending: true, orderResolutionState: 'TRADES_OR_EXPOSURE_UNRESOLVED' } } });
            block('TRADES_OR_EXPOSURE_UNRESOLVED', position, { manualInterventionGate: 'EXPOSURE_CHANGED_DURING_VERIFICATION' });
            continue;
          }
        }
        // A triggered stop or emergency flatten may leave another conditional
        // order behind. Only persisted orders belonging to this position may
        // be removed; read-only/disabled LIVE must never perform cleanup writes.
        const prefixOrders = orders.filter(order => order.symbol === position.symbol && order.clientOrderId?.startsWith(`BOTV3_${position.id}_`));
        const orphaned = prefixOrders.filter(order => accounting.intents.some(intent => liveExecutionState.protective(intent.kind) &&
          intent.clientOrderId === order.clientOrderId && String(intent.exchangeOrderId) === String(order.orderId)));
        if (orphaned.length !== prefixOrders.length) {
          await position.update({ status: 'RECONCILING', remainingQuantity: 0, margin: 0, plannedRiskUsd: 0 });
          block('LIVE_ORPHAN_PROTECTION_PENDING', position, { identityUnproven: true, clientOrderIds: prefixOrders.map(order=>order.clientOrderId) });
          continue;
        }
        if (orphaned.length) {
          const bot = await this.config();
          if (!safetyActions || bot.mode !== 'LIVE') {
            await position.update({ status: 'RECONCILING', remainingQuantity: 0, margin: 0, plannedRiskUsd: 0 });
            block('LIVE_ORPHAN_PROTECTION_PENDING', position, { clientOrderIds: orphaned.map(order => order.clientOrderId) });
            await this.events.add('LIVE_ORPHAN_PROTECTION_PENDING', `${position.symbol}: posición flat con protecciones propias pendientes; esta consulta no autoriza cancelarlas.`, 'WARN', { positionId: position.id });
            continue;
          }
          for (const order of orphaned) {
            await this.binance.cancel(order, position);
            await db.Order.update({ status: 'CANCELED' }, { where: { mode: 'LIVE', positionId: position.id, symbol: position.symbol, clientOrderId: order.clientOrderId } });
          }
          if ((await this.binance.openOrders(position.symbol)).some(order => order.clientOrderId?.startsWith(`BOTV3_${position.id}_`))) throw Object.assign(Error('Protecciones propias huérfanas pendientes de confirmar.'), { code: 'LIVE_ORPHAN_PROTECTION_PENDING' });
        }
        const alreadyClosed = position.status === 'CLOSED';
        const safetyEvents=position.closeReason==='BINANCE_CONFIRMED_CLOSE' && position.thesis?.executionFailure ? await db.Event.findAll({where:{mode:'LIVE',type:'UNPROTECTED_AUTO_CLOSE',[Op.and]:where(json('metadata.positionId'),Number(position.id))}}) : [];
        await position.update({
          status: "CLOSED",
          remainingQuantity: 0,
          margin: 0,
          notional: 0,
          plannedRiskUsd: 0,
          closedAt: accounting.lastTradeAt || new Date(),
          ...(!alreadyClosed ? (this.exits?.closedObservations?.(position,accounting.lastTradeAt || new Date(),accounting.lastTradePrice) || {}) : {}),
          closeReason: require('./position-history').resolvedCloseReason(position,safetyEvents) || accounting.exitReason || "BINANCE_CONFIRMED_CLOSE",
          exchangeSnapshot: { ...position.exchangeSnapshot, unrealizedPnl: 0, ownershipConflict: false },
          thesis:{...position.thesis,executionState:{...position.thesis?.executionState,fillConfirmed:true,exposure:'NONE',protectionsConfirmed:false,exchangeCurrentlyFlat:!n(native?.positionAmt),exchangeFlatConfirmed:!n(native?.positionAmt),ownedExposureFlatConfirmed:true,historicalFillState:'CONFIRMED',orderResolutionState:'CLOSE_CONFIRMED',orderStatus:'FILLED',reconciliationPending:false,nextRetryAt:null,closedFillAt:accounting.lastTradeAt?.toISOString() || position.thesis?.executionState?.closedFillAt || null,resolvedAs:accounting.exitReason === 'MANUAL_BINANCE_CLOSE' ? 'MANUAL_BINANCE_CLOSE' : null,resolvedAt:position.thesis?.executionState?.resolvedAt || new Date().toISOString()}},
        });
        if (accounting.manualIntervention?.state === 'CONFIRMED') {
          this.latestManualResolutions.push({ positionId: position.id, symbol: position.symbol, resolvedAs: accounting.exitReason === 'MANUAL_BINANCE_CLOSE' ? 'MANUAL_BINANCE_CLOSE' : 'MANUAL_BINANCE_PARTIAL' });
          if (!alreadyClosed && accounting.exitReason === 'MANUAL_BINANCE_CLOSE') await this.events.add('MANUAL_BINANCE_CLOSE', `${position.symbol} fue cerrada manualmente en Binance y conciliada.`, 'INFO', {
            positionId: position.id, symbol: position.symbol, orderIds: accounting.manualIntervention.orders.map(o=>String(o.orderId)),
            tradeIds: accounting.manualIntervention.trades.map(t=>String(t.id)), exitPrice: accounting.exitPrice,
            grossPnl: position.grossPnl, fees: position.fees, funding: position.funding, netPnl: position.netPnl });
          if (n(accounting.manualIntervention.externalQuantity)) block('EXTERNAL_POSITION_CONFLICT', position, { externalQuantity: accounting.manualIntervention.externalQuantity });
          const pendingExternal = orders.filter(o=>o.symbol===position.symbol && !o.clientOrderId?.startsWith(`BOTV3_${position.id}_`) &&
            String(o.positionSide || 'BOTH')===String(position.exchangeSnapshot?.positionSide || 'BOTH') &&
            !(o.reduceOnly===true || o.reduceOnly==='true' || o.closePosition===true || o.closePosition==='true'));
          await position.update({ thesis: { ...position.thesis, manualBinanceIntervention: { ...position.thesis.manualBinanceIntervention,
            externalOrdersState: pendingExternal.length ? 'PENDING' : 'RESOLVED', pendingExternalOrderIds: pendingExternal.map(o=>String(o.orderId)) } } });
          if (pendingExternal.length) block('EXTERNAL_POSITION_CONFLICT', position, { pendingExternalOrderIds: pendingExternal.map(o=>String(o.orderId)) });
        }
        if (!alreadyClosed) await this.positionClosed(position, position.closedAt);
        if(position.thesis?.stopReplacement?.state==='EXCHANGE_FLAT_ACCOUNTING_PENDING'){
          const intent=position.thesis.stopReplacement;
          const close=accounting.intents.find(order=>order.clientOrderId===intent.closeClientOrderId&&order.status==='FILLED');
          const recovered=new (require('./stop-replacement').StopReplacement)(this.execution);
          await recovered.phase(position,close?'EMERGENCY_CLOSE_CONFIRMED':'REPLACE_REJECTED',{closeFillConfirmed:Boolean(close),resolution:'FLAT_AND_ACCOUNTING_RECONCILED'});
          if(close)await recovered.emit('SAFETY_POSITION_CLOSED',`${position.symbol}: posición cerrada por seguridad.`, 'WARN',{positionId:position.id,symbol:position.symbol,clientOrderId:intent.closeClientOrderId,reason:'SAFETY_CLOSE_STOP_REPLACE'});
        }
        rememberAccounting(position);
      } else {
        const reviewRequired=resolutionState?.state==='MANUAL_REVIEW_REQUIRED';
        const wasReviewRequired=position.status==='MANUAL_REVIEW_REQUIRED';
        await position.update({ status:reviewRequired?'MANUAL_REVIEW_REQUIRED':'RECONCILING',thesis:{...position.thesis,executionState:{...position.thesis?.executionState,exposure:'UNKNOWN',reconciliationPending:true,exchangeCurrentlyFlat:!n(native?.positionAmt),exchangeFlatConfirmed:!n(native?.positionAmt),historicalFillState:resolutionState?.historicalFillState||'UNKNOWN',orderResolutionState:resolutionState?.state||'TRADES_OR_EXPOSURE_UNRESOLVED',orderStatus:accounting.intents.find(intent=>intent.kind==='ENTRY')?.status || 'UNKNOWN',fillConfirmed:accounting.trades.some(trade=>trade.side === (position.side === 'SHORT'?'SELL':'BUY')),reconciliationAttempts:resolutionState?.attempts||n(position.thesis?.executionState?.reconciliationAttempts),lastReconciliationAttempt:resolutionState?.at||new Date().toISOString(),nextRetryAt:resolutionState?.nextRetryAt||null}} });
        if(reviewRequired&&!wasReviewRequired)await this.events.add('LIVE_MANUAL_REVIEW_REQUIRED',`${position.symbol}: Binance no permite determinar el resultado histórico del intent; no se reenvía la orden ni se libera el riesgo.`, 'ERROR',{positionId:position.id,clientOrderIds:accounting.intents.map(intent=>intent.clientOrderId)});
        block(reviewRequired ? 'MANUAL_REVIEW_REQUIRED' : accounting.commissionAccounting.status === 'FILL_UNKNOWN' ? 'BINANCE_FILL_UNKNOWN' : 'TRADES_OR_EXPOSURE_UNRESOLVED',
          position, { signedQuantity, resolution: resolutionState?.state || 'TRADES_OR_EXPOSURE_UNRESOLVED',
            manualInterventionGate: accounting.manualIntervention?.blocker || null,
            clientOrderIds: accounting.intents.map(intent => intent.clientOrderId) });
      }
    }
    this.accountingWarnings = accountingWarnings;
    for(const error of stopRecoveryErrors||[])await this.fail(error,'EXECUTION');
    await this.hasUnresolvedLiveOrders();
    this.executionIncidents = local.filter(position=>position.managedByBot && !['CLOSED','ENTRY_FAILED'].includes(position.status) && this.livePositionBlocker(position, true)).map(position=>({positionId:position.id,symbol:position.symbol,status:position.status,...position.thesis?.executionState,reconciliationPending:Boolean(position.thesis?.executionState?.reconciliationPending)||['RECONCILING','MANUAL_REVIEW_REQUIRED'].includes(position.status),commissionValuationStatus:position.thesis?.commissionAccounting?.status || 'UNKNOWN'}));
    if(!mismatch && this.unresolvedExecutionOrders.length){
      const bot=await this.config();
      if(bot.state==='RUNNING')await this.degrade('EXECUTION_STATE_UNKNOWN','EXECUTION','ORDER_UNCERTAIN',true,'Hay intents persistidos pendientes de confirmar.',[...new Set(this.unresolvedExecutionOrders.map(order=>order.positionId))]);
    }
    const incident = this.degradation;
    const incidentPositions = incident?.positionIds?.length ? local.filter(p=>incident.positionIds.includes(p.id)) : local.filter(p=>p.thesis?.executionFailure && Math.abs(new Date(p.thesis.executionFailure.at)-new Date(incident?.since))<5000 && p.thesis.executionFailure.code===incident?.errorCode);
    if (!mismatch && !orders.length && !active.length && !this.unresolvedExecutionOrders.length && incident?.component==='EXECUTION' && !incident.autoRecoverable &&
        incidentPositions.length && (!incident.positionIds?.length || incidentPositions.length===incident.positionIds.length) &&
        incidentPositions.every(p=>p.status==='CLOSED' && p.thesis?.executionState?.orderResolutionState==='CLOSE_CONFIRMED' && p.thesis.executionState.exchangeFlatConfirmed && p.thesis.commissionAccounting?.status!=='FILL_UNKNOWN')) {
      // Resolve the incident without reauthorizing LIVE entries.
      await this.setState('PAUSED','Ejecución reconciliada; motor pausado hasta START manual.',{reason:'EXECUTION_RECONCILED',component:'EXECUTION',expectedFrom:'DEGRADED',expectedIncident:incident});
      if (!this.degradation) this.lastError = null;
    }
    if (mismatch) {
      const bot = await this.config();
      if (bot.mode === "LIVE" && bot.state === "RUNNING")
        await this.setState('RECONCILING', 'La cuenta LIVE requiere reconciliación.', { reason: 'RECONCILIATION_REQUIRED', component: 'LIVE_RECONCILIATION',
          autoRecoverable: true, positionIds: [...new Set(blockers.map(item => item.positionId))], blockers, expectedFrom: 'RUNNING' });
      if(!this.lastMismatchEventAt || Date.now()-this.lastMismatchEventAt>300000){
        this.lastMismatchEventAt=Date.now();
        await this.events.add("LIVE_RECONCILIATION_MISMATCH","La cuenta LIVE requiere revisión.","ERROR", { blockers });
      }
    }
    else this.lastMismatchEventAt=null;
    if (!mismatch && accountingWarnings.some(item=>item.valuationStatus==='FILL_UNKNOWN')) {
      const error = Object.assign(Error('Binance no devolvió todos los fills necesarios para confirmar contabilidad LIVE. Nuevas entradas bloqueadas.'),{code:'BINANCE_FILL_UNKNOWN',positionIds:accountingWarnings.map(item=>item.positionId)});
      this.lastError = error.message;
      await this.degrade(error.code,'ACCOUNTING',error.code,false,error.message);
    }
    this.lastReconciliation = new Date();
    this.latestReconciliationBlockers = [...blockers,
      ...this.unresolvedExecutionOrders.map(order => ({ reason: 'ORDER_UNCERTAIN', ...liveExecutionState.incident(order) })),
      ...accountingWarnings.filter(item => !['VALUED', 'PENDING'].includes(item.valuationStatus)).map(item =>
        ({ reason: item.valuationStatus === 'FILL_UNKNOWN' ? 'BINANCE_FILL_UNKNOWN' : 'LIVE_ACCOUNTING_INVALID', positionId: item.positionId, symbol: item.symbol }))];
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
          accountEquity: item.marginBalance,
          unrealizedPnl: item.unrealizedProfit,
        })),
      updatedAt: this.lastReconciliation,
    };
    return this.liveAccount;
  }
  async maintenance() {
    if (this.shuttingDown || this.stopping || this.contextBusy) return;
    if (this.maintenancePromise) return this.maintenancePromise;
    this.maintenancePromise = this.performMaintenance().finally(()=>{this.maintenancePromise=null;});
    return this.maintenancePromise;
  }
  async performMaintenance() {
    if (cfg.databaseLeaseReady === false) return;
    if (this.databasePersistence().blocked) {
      await this.recoverDatabasePersistence();
      return;
    }
    if (
      this.marketRecoveryPending &&
      this.marketReady()
    )
      await this.recoverMarket();
    const bot = await this.config();
    if (!this.starting && bot.mode === "LIVE" && await db.ExchangeCredential.count())
      try {
        await this.reconcileLive();
      } catch (error) {
        this.lastError = error.message;
        if (bot.mode === "LIVE" && bot.state === "RUNNING")
          await this.setState('RECONCILING', 'No se pudo reconciliar la cuenta LIVE.', { reason: 'RECONCILIATION_FAILED', component: 'LIVE_RECONCILIATION', code: error.code,
            autoRecoverable: true, expectedFrom: 'RUNNING' });
      }
    if (this.stopping || this.contextBusy) return;
    const open = await db.Position.findAll({
        where: { mode: bot.mode, settlementAsset: bot.settlementAsset, managedByBot: true, status: "OPEN_PROTECTED" },
      }),
      watched = await this.marketSubscriptionSymbols(bot, open, ['RUNNING', 'PAUSED', 'DEGRADED', 'RECONCILING'].includes(bot.state) ? this.watchRows || [] : []);
    if(Object.hasOwn(db,'TelemetrySnapshot'))for(const p of open)this.firstMinutes?.enqueue(p);
    if (watched.length && !this.market.active && !this.stopping && !this.contextBusy) await this.market.watch(watched);
    // Revalue managed PAPER positions from a fresh current price after DB
    // recovery. Never process a stale mark or synthesize missed tick fills.
    if (bot.mode === 'PAPER') for (const position of open) {
      const candle = this.market.books.get(position.symbol)?.['5m']?.at(-1);
      if (candle && this.market.fresh(position.symbol)) await this.onTick(position.symbol, {...candle,eventTime:this.market.eventTimes?.get(position.symbol)??this.market.accepted?.get(position.symbol),observedAt:this.market.accepted?.get(position.symbol)});
    }
    const now = Date.now();
    await this.expireOpportunities(bot, now);
    this.requestMarketSubscriptionSync();
    await this.disposableRetention?.run(db,{mode:bot.mode,cycleId:this.cycleId},now);
    await this.pruneDiagnostics(bot.mode, now);
    if (['DEGRADED', 'RECONCILING'].includes(bot.state)) await this.recoverDegraded();
  }
  async pruneDiagnostics(mode, now = Date.now()) {
    if (now - (this.lastRetentionAt.get(mode) || 0) < 3600000) return;
    const cutoff = days => ({ [Op.lt]: new Date(now - days * 86400000) });
    // Fallback entry contexts and uncertain executions must survive as well as
    // normal EXECUTED links. Never infer ownership from just symbol or status.
    const unlinkedOpportunity = alias => `NOT EXISTS (SELECT 1 FROM Positions AS retainedPosition WHERE retainedPosition.id = ${alias}.positionId OR JSON_UNQUOTE(JSON_EXTRACT(retainedPosition.thesis, '$.opportunity.dbId')) = CAST(${alias}.id AS CHAR))`;
    const unlinkedDecision = db.sequelize.literal(`NOT EXISTS (SELECT 1 FROM Opportunities AS retainedOpportunity WHERE retainedOpportunity.id = Decisions.opportunityId AND (retainedOpportunity.positionId IS NOT NULL OR retainedOpportunity.status = 'EXECUTED' OR NOT (${unlinkedOpportunity('retainedOpportunity')})))`);
    const terminal = ['EXPIRED', 'INVALIDATED', 'COOLDOWN', 'REJECTED_LOW_SCORE', 'REJECTED_STALE', 'REJECTED_SPREAD', 'REJECTED_FUNDING', 'REJECTED_LOW_RR', 'REJECTED_RISK', 'REJECTED_EXPOSURE', 'REJECTED_CORRELATION', 'REJECTED_EXCHANGE_FILTER', 'REJECTED_MAX_POSITIONS', 'REJECTED_SYMBOL_CONCENTRATION', 'REJECTED_DIRECTIONAL_RISK', 'REJECTED_STRATEGY_RISK', 'REJECTED_RISK_BUDGET', 'REJECTED_INSUFFICIENT_MEANINGFUL_RISK', 'REJECTED_INSUFFICIENT_CAPITAL', 'REJECTED_LIQUIDATION_SAFETY', 'RISK_LOCKED'];
    await db.sequelize.transaction(async transaction => {
      await db.Decision.destroy({ where: { mode, positionId: null, [Op.and]: unlinkedDecision, [Op.or]: [
        { status: ['NO_SETUP', 'WATCHING'], createdAt: cutoff(retentionDays.routineDecisions) },
        { status: terminal, createdAt: cutoff(retentionDays.terminalOutcomes) },
      ] }, limit: 1000, transaction });
      // FK-linked decisions are removed first. Any remaining audit/recovery
      // reference protects the Opportunity rather than cascading deletes.
      await db.Opportunity.destroy({ where: { mode, positionId: null, status: terminal, createdAt: cutoff(retentionDays.terminalOutcomes), [Op.and]: [
        db.sequelize.literal(unlinkedOpportunity('Opportunities')),
        db.sequelize.literal('NOT EXISTS (SELECT 1 FROM Decisions AS retainedDecision WHERE retainedDecision.opportunityId = Opportunities.id)'),
      ] }, limit: 1000, transaction });
      // Disposable market/telemetry retention runs separately in bounded batches.
      await db.Event.destroy({ where: { mode, createdAt: cutoff(retentionDays.operationalEvents), type: { [Op.notIn]: ['CAPITAL_ALLOCATION_CHANGE', 'PAPER_SETTLEMENT_CHANGE', 'REINVESTMENT_SIMPLIFIED', 'TELEGRAM_DELIVERY', 'TELEGRAM_RISK_STATE', 'TELEGRAM_INCIDENT', 'TELEGRAM_PENDING', 'CAPITAL_BASE_STARTED', 'POLICY_DEFAULTS_RESTORED'] }, [Op.and]: db.sequelize.literal("JSON_EXTRACT(metadata, '$.positionId') IS NULL") }, limit: 1000, transaction });
    });
    this.lastRetentionAt.set(mode, now);
  }
  portfolioDetails(positions, risk) {
    const pairs = [];
    for (let i = 0; i < positions.length; i++)
      for (let j = i + 1; j < positions.length; j++) {
        const left = positions[i],
          right = positions[j],
          metric = correlationDetails(
            this.features.get(left.symbol)?.["1h"]?.returns,
            this.features.get(right.symbol)?.["1h"]?.returns,
          );
        pairs.push({
          left: left.symbol,
          right: right.symbol,
          correlation: metric.value === null ? null : Number(metric.value.toFixed(4)),
          status: metric.status, sample: metric.sample,
          sameDirection: left.side === right.side,
          external: isExternal(left) || isExternal(right),
        });
      }
    const byStrategy = {},
      bySymbol = {};
    for (const position of positions.filter(p => !isExternal(p))) {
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
      externalExposure: risk?.externalExposure,
    };
  }
  async fail(error, source = 'ENGINE') {
    if (error.code === 'DB_PERSISTENCE_BLOCKED') return;
    const { databaseError, databaseCode } = require('./database-persistence-health');
    const dbFailure = databaseError(error), health = this.databasePersistence();
    if (dbFailure) {
      // The model wrapper may already have registered this exact failure.
      health.failure(error, { component: source });
      if (health.incident?.errorReported) return;
      if (health.incident) health.incident.errorReported = true;
      this.lastError = error.message;
      await this.events.add('ENGINE_ERROR', safeException(error).message, 'ERROR', { code: databaseCode(error),
        component: source, positionIds: error.positionIds || [], error: safeException(error) });
      await this.degrade('DATABASE_PERSISTENCE_FAILURE', 'DATABASE', databaseCode(error), false,
        'Persistencia interrumpida; se requiere comprobación y conciliación.', error.positionIds || []).catch(() => {});
      return;
    }
    // Serialization contention is not an uncertain Binance execution.
    if(error.code==='EXECUTION_LOCKED')return;
    if(['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN'].includes(error.code) && error.executionRevision!=null &&
        this.lastResolvedExecutionRevision!=null && error.executionRevision<=this.lastResolvedExecutionRevision && error.clientOrderId &&
        !(await this.hasUnresolvedLiveOrders()))return;
    const failureEpoch=this.stateEpoch;
    if(error.code==='COMMISSION_VALUATION_PENDING'){
      await this.events.add('COMMISSION_VALUATION_PENDING',require('./commissions').pendingMessage,'WARN',{component:'ACCOUNTING',positionIds:error.positionIds||[]});return;
    }
    this.lastError = error.message;
    await this.events.add("ENGINE_ERROR", safeException(error).message, "ERROR", {code:error.code || null,component:source,positionIds:error.positionIds || [],error:safeException(error)});
    if (String(error.code || '').startsWith('REJECTED_')) return;
    const code = String(error.code || error.original?.code || error.parent?.code || 'UNKNOWN');
    const databaseTransient = ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', '1213', '1205'].includes(code) || /Deadlock found when trying to get lock/i.test(error.message);
    const networkTransient = ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED', 'BINANCE_RATE_LIMIT', 'BINANCE_PUBLIC_ERROR'].includes(code);
    const valuationPending = code === 'COMMISSION_VALUATION_PENDING',fillUnknown=code==='BINANCE_FILL_UNKNOWN';
    const accountingUnsafe=['LIVE_ACCOUNTING_INVALID','COMMISSION_ASSET_UNKNOWN','ACCOUNTING_RESERVE_UNAVAILABLE','ACCOUNTING_RISK_UNSAFE'].includes(code);
    const executionUnknown=['EXECUTION_STATE_UNKNOWN','ORDER_UNCERTAIN'].includes(code);
    const transientRejection=code==='BINANCE_ORDER_REJECTED'&&require('./order-resolution').transientRejection(error.binanceCode);
    const reason = valuationPending || fillUnknown || accountingUnsafe ? code : transientRejection ? 'BINANCE_TRANSIENT_REJECTION' : ['BINANCE_ORDER_REJECTED','STOP_REPLACEMENT_CONFLICT','SAFETY_CLOSE_FAILED'].includes(code)?code : executionUnknown ? 'EXECUTION_STATE_UNKNOWN' : databaseTransient ? 'TRANSIENT_DATABASE_ERROR' : networkTransient && source === 'SCANNER' ? 'PUBLIC_REST_UNAVAILABLE' : networkTransient ? 'TRANSIENT_CONNECTIVITY_ERROR' : 'ENGINE_FAILURE';
    await this.degrade(reason, valuationPending || fillUnknown || accountingUnsafe ? 'ACCOUNTING' : executionUnknown || transientRejection || ['STOP_REPLACEMENT_CONFLICT','SAFETY_CLOSE_FAILED'].includes(code) ? 'EXECUTION' : databaseTransient ? 'DATABASE' : source, code,
      databaseTransient || networkTransient || executionUnknown || transientRejection, valuationPending ? error.message : reason, error.positionIds || [],failureEpoch).catch(() => {});
  }
  async snapshot() {
    const frozen = await this.accounting.presentationInput(), bot = frozen.bot;
    const watchVolatility=require('./market-counters').watchVolatility(this);
    this.confirmedConfig(bot);
    if(bot.mode==='LIVE')await this.hasUnresolvedLiveOrders();
    const policy = this.policy(bot);
    let policyValidation = { valid: true };
    try { require('./strategy-policy-update').assertCurrent(bot.policy);this.validatePolicy(policy, { allowUnallocatedCapital: bot.state === 'STOPPED' }); }
    catch (error) { policyValidation = { valid: false, code: error.code, message: error.message, errors: error.validationErrors || [] }; }
    const open = frozen.positions;
    const paperIntegrity = await require('./paper-integrity').read(db, bot, frozen.history);
    // Freeze each market valuation once. Never re-read WS marks after awaiting
    // accounting/risk queries to construct the position rows in this payload.
    frozen.positionViews = open.map(p => {
      const priceAt = bot.mode === 'LIVE' ? p.exchangeSnapshot?.lastSync : this.market.last?.get(p.symbol);
      return { ...this.positionView(p), asOf:frozen.now.toISOString(), priceAsOf:priceAt ? new Date(priceAt).toISOString() : null };
    });
    let equity;
    try {
      equity = await this.financial(bot, open, frozen);
      if (this.lastError===this.financialError?.message && !this.degradation && !this.reconciliationStatus(bot).blocker) this.lastError=null;
      this.financialError = null;
    } catch (error) {
      const failure = safeException(error);
      this.financialError = {code:failure.code,message:failure.message,at:this.financialError?.code===failure.code ? this.financialError.at : new Date().toISOString()};
      equity = null;
    }
    const risk =
      equity === null
        ? null
        : await this.portfolio
            .state(bot.mode, policy, equity, open)
            .catch(() => null);
    const performance = await this.learning.report(bot.mode, equity);
    const finances = await this.accounting.presentation(bot, equity, frozen.accountAssets || [], frozen.now, frozen);
    const closed = frozen.history.filter(p=>p.status==='CLOSED').sort((a,b)=>new Date(b.closedAt)-new Date(a.closedAt)||b.id-a.id);
    const historyRows = closed.slice(0,20).map(p=>{
      const view = { ...positionMetrics(p), ...projectPositionHistory(p), recordedCloseReason:p.closeReason,
        closeReason:p.closeReason==='STOP_LOSS'?require('./exit').stopCloseReason(p):p.closeReason, asOf:frozen.now.toISOString() };
      // Entry evidence is available through detail; do not duplicate its JSON
      // payloads in every overview/history row.
      for(const key of ['thesis','policySnapshot','exchangeSnapshot','fundingState']) delete view[key];
      return view;
    });
    const costs = { fees:equity?.feesAccumulated ?? null, funding:equity?.fundingAccumulated ?? null, pending:equity?.pendingCommissionPositions?.length || 0, asOf:frozen.now.toISOString() };
    const learning = await this.learningStatistics(bot, policy)
      .then(cached => this.learning.status({ ...policy, mode: bot.mode }, cached.stats, cached.at))
      .catch(() => ({ state: 'UNAVAILABLE' }));
    const market = this.market.snapshot();
    const requiresMarket =
      bot.state === "RUNNING" ||
      open.some((position) => position.mode === "PAPER");
    const decisionPersistence = this.persistenceHealth().snapshot();
    const storage = this.storageHealth?.snapshot() || null;
    const health =
      !risk || (bot.mode==='LIVE' && this.unresolvedExecutionOrders?.length) || open.some(p => p.managedByBot && ['OPEN_UNPROTECTED', 'RECONCILING', 'MANUAL_REVIEW_REQUIRED'].includes(p.status)) ? 'UNSAFE' :
        storage && storage.state !== 'OK' ||
        this.databasePersistence().blocked || decisionPersistence.state === 'DEGRADED' || ["DEGRADED", "RECONCILING", "ERROR"].includes(bot.state) ||
            (requiresMarket && (!(market.globalFresh ?? (market.state === "CONNECTED")) || market.allSymbolsFresh===false))
          ? "DEGRADED"
          : !requiresMarket && bot.state === 'STOPPED' ? 'READY' : "HEALTHY";
    const [events, privateCredentials, activeDecisionSnapshot, incidentEvents] = await Promise.all([
      db.Event.findAll({
      where: { mode: bot.mode },
      order: [["id", "DESC"]],
      limit: 8,
      }),
      db.ExchangeCredential.count(),
      activeDecisions({ ...bot.toJSON(), accountingPeriod: { generation: bot.mode==='PAPER' ? n(bot.paperGeneration)||1 : equity?.accountingGeneration || 1, startedAt: equity?.accountingStartedAt || null } }),
      db.Event.findAll({where:{mode:bot.mode,type:'ENGINE_ERROR'},attributes:['id','type','message','metadata','createdAt'],order:[['id','DESC']],limit:10}),
    ]);
    const incidentStatus=this.incidentStatus(bot,health,incidentEvents,frozen.history,this.recoveryStatus(bot,market));
    return {
      asOf: frozen.now.toISOString(),
      paperGeneration: bot.mode==='PAPER' ? n(bot.paperGeneration) : null,
      mode: bot.mode,
      settlementAsset: bot.settlementAsset || "USDT",
      configured: Number(bot.policy.allocatedCapital)>0 && (bot.mode==='LIVE'||Number(bot.paperInitialEquity)>0),
      state:
        bot.state === "RUNNING" && (this.databasePersistence().blocked || !(market.globalFresh ?? (market.state === "CONNECTED")))
          ? "DEGRADED"
          : bot.state,
      engineState: bot.state,
      storage,
      runningSince: this.runningSince,
      engineActivity: (this.activityProjection ||= new (require('./engine-activity'))()).read(this,bot,policy,open,market,risk),
      ...this.recoveryStatus(bot, market),
      stopReplacements:open.filter(p=>require('./stop-replacement').active(p.thesis?.stopReplacement)).map(p=>({positionId:p.id,symbol:p.symbol,state:p.thesis.stopReplacement.state,hardStopConfirmed:Boolean(p.currentStop&&p.exchangeSnapshot?.slOrderId),unprotectedSince:p.thesis.stopReplacement.unprotectedSince||null,manualReview:p.thesis.stopReplacement.state==='MANUAL_REVIEW_REQUIRED'})),
      engineTransition: this.starting ? 'STARTING' : this.stopping ? 'STOPPING' : this.contextBusy ? 'CONFIGURING' : null,
      liveAvailability: cfg.liveEnabled ? 'ENABLED' : 'DISABLED_BY_SERVER',
      systemHealth: health==='HEALTHY' && incidentStatus.activeIncident ? 'DEGRADED' : health,
      decisionPersistence,
      databasePersistence: this.databasePersistence().snapshot(),
      paperIntegrity,
      policyValidation,
      strategyConfiguration:require('./strategy-policy-update').readiness(bot.policy),
      engineBlockReason: policyValidation.valid ? null : policyValidation.code,
      policy,
      capital: risk,
      accountAssets: equity ? frozen.accountAssets || [] : [],
      activeDecisions: activeDecisionSnapshot,
      opportunityCounts: {
        activeTheses: activeDecisionSnapshot.total,
        pendingRuntimeCandidates: this.opportunities.size,
        pendingRuntimeTheses: new Set([...this.opportunities.values()].map(op => op.dbId || `${op.symbol}:${op.strategy}:${op.direction}`)).size,
      },
      ...(bot.mode === "PAPER" ? { paperInitialEquity: bot.paperInitialEquity } : {}),
      portfolio: this.portfolioDetails(open, risk),
      market,
      marketFactorDiagnostics: require('./trade-analytics').marketFactorDiagnostics(this.features, `BTC${bot.settlementAsset || 'USDT'}`),
      connections: {
        backend: "CONNECTED",
        database: "CONNECTED",
        binanceRest: bot.mode === "LIVE" && privateCredentials ? "CONFIGURED" : "PUBLIC_ONLY",
        marketWs: market.state,
        engine: bot.state,
      },
      scan: {
        watchVolatility,
        counters: require('./market-counters').marketCounters(this, activeDecisionSnapshot.total),
        last: this.lastScan,
        total: this.universe.total,
        eligible: this.universe.rows.filter((item) => item.eligible).length,
        top: require('./scanner-scope').analysisRows(this.universe.rows,policy),
        watchlist: [...require('./market-counters').activeWatch(this)].sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore).map((item) => ({
          symbol: item.symbol,
          settlementAsset: item.settlementAsset,
          watchPriorityScore: item.watchPriorityScore,
          breakdown: item.watchPriorityBreakdown,
        })),
      },
      opportunities: [...this.opportunities.values()].sort(
        (left, right) => right.score - left.score,
      ),
      positions: frozen.positionViews,
      costs,
      prospectiveTelemetry:{shadow:{enabled:this.market.shadow?.enabled??false,symbols:this.market.shadow?.symbols.size??0,sockets:this.market.shadow?.sockets.size??0,requests:this.market.shadow?.requests??0,cooldownUntil:this.market.shadow?.cooldownUntil??null},queue:{pending:this.telemetry?.queue.length??0,dropped:this.telemetry?.dropped??0,failures:this.telemetry?.failures??0,persisted:this.telemetry?.persisted??0},firstMinutes:{failures:this.firstMinutes?.failures??0,pending:this.firstMinutes?.queue.size??0,dropped:this.firstMinutes?.dropped??0}},
      history: { rows:historyRows,total:closed.length,page:1,pageSize:20,pages:Math.max(1,Math.ceil(closed.length/20)),asOf:frozen.now.toISOString() },
      performance,
      finances,
      learning,
      lastReconciliation: this.lastReconciliation,
      ...incidentStatus,
      liveAvailable: cfg.liveEnabled,
      privateValidationRequired: !cfg.liveEnabled,
      recentEvents: events,
    };
  }
  beginShutdown() {
    if(this.exits)this.exits.shuttingDown=true;
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.stopping = true;
    clearInterval(this.scanTimer);
    clearInterval(this.reconcileTimer);
    this.scanTimer = null;
    this.reconcileTimer = null;
    for (const timer of this.marketRecoveryTimers || []) clearTimeout(timer);
    this.marketRecoveryTimers?.clear();
    clearTimeout(this.liveReconciliationHealth?.timer);
    // An admitted request may still call watch after an await. Closing the
    // market lifecycle prevents it from restarting sockets or watchdogs.
    this.firstMinutesShutdownJob=this.firstMinutes?.stop();
    this.market.shuttingDown = true;
    this.exits.stopMarkStreams?.();
    this.marketShutdownJobs = [...(this.market.jobs?.values() || [])];
    this.market.stop();
    this.pendingTicks.clear();
  }
  shutdown() {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.beginShutdown();
    this.shutdownPromise = this.drainShutdown();
    return this.shutdownPromise;
  }
  async drainShutdown() {
    await this.tickScheduler?.idle();
    await Promise.allSettled([...(this.exits.breakEvenJobs||[])]);
    await Promise.allSettled([...(this.exits.markQueues?.values()||[])]);
    await Promise.allSettled([this.startPromise, this.scanPromise, this.decidePromise, this.maintenancePromise,
      this.marketDegradePromise, this.liveReconciliationPromise, ...(this.marketShutdownJobs || [])]);
    // DB remains open until market callbacks already in flight finish.
    while (this.decisionBusy || this.tickBusy.size || this.manualPositionActions || this.execution.lock || this.execution.closing.size ||
        this.recoveryBusy || this.marketRecoveryBusy || this.closeAll?.busy || this.market.lock) await wait(25);
    await this.stateTransitionQueue;
    while (this.shutdownJobs?.size || this.observationJobs?.size || this.opportunityPersistence?.size || this.opportunityWrites?.size || this.proDecisionWrites?.size) {
      await Promise.allSettled([...(this.shutdownJobs || []), ...(this.observationJobs || []), ...(this.opportunityPersistence?.values() || []),
        ...(this.opportunityWrites?.values() || []), ...(this.proDecisionWrites?.values() || [])]);
    }
    await this.execution.paperAccountingQueue;
    await this.exits.flushAll();
  }
}
function scanIntervalMs(policy) { return Math.max(60000, Number(policy.scanMinutes) * 60000); }
module.exports = AutonomousEngine;
module.exports.scanIntervalMs = scanIntervalMs;
module.exports.LIVE_AUTO_RECOVERY_REASONS = LIVE_AUTO_RECOVERY_REASONS;
