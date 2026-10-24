// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "startup": () => {
    ﻿const { test } = require("node:test");
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const vm = require("node:vm");
    const jwt = require("jsonwebtoken");

    test("startup initializes one engine, holds ownership and exposes current status", async () => {
      const calls = { initialize: 0, shutdown: 0, notifications: 0 };
      let credentialsPhase = false;
      let settingsReadPhase = false;
      let capitalBasePhase=false;
      let modeSwitchPhase=false;
      let pendingOrders=[],resetRisk={state:'NORMAL'};
      const capitalHistory=[{id:1,mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',status:'CLOSED',remainingQuantity:0,
        grossPnl:-.05,fees:.16,funding:0,netPnl:-.21,thesis:{}}],capitalStages=[],capitalEvents=[];
      const credentialClient = { client: { old: 'read' }, writeClient: { old: 'write' } };
      const futures = {
        mode: "PAPER",
        state: "STOPPED",
        settlementAsset: 'USDT',
        paperInitialEquity: 1000,
        paperBalance: 1000,
        revision: 1,
        policy: require('./helpers').currentPolicy({ allocatedCapital: 1000 }),
        async update(values) { Object.assign(this, values); },
        async reload() {if(calls.reloadState)this.state=calls.reloadState;if(calls.reloadRevision)this.revision++;return this;},
        market: { state: "CONNECTED" },
        capital: { botEquity: 1000 },
        lastError: null,
        activeIncident: null,
        lastRecoveredIncident: {eventId:115,code:'REJECTED_POST_FILL_RISK',state:'RECOVERED'},
      };
      futures.environmentPolicies=require('../src/services/shared-strategy-policy').initial(futures.policy);
      const cfg = {
        port: 0,
        db: { host: "unused", database: "test" },
        sessionSecret: "test-secret-only",
        frontendUrl: "http://localhost",
      };
      const db = {
        sequelize: { authenticate: async () => {}, close: async () => {}, transaction: async work => work({LOCK:{UPDATE:'UPDATE'}}) },
        User: { findOne: async () => ({id:1,email:'qa@example.test',passwordHash:await require('bcryptjs').hash('qa-password',4)}) },
        Event: { findAll: async () => [],create:async values=>{capitalEvents.push(values);return values;} },
        ExchangeCredential: { findOne: async () => null, count: async () => 0, destroy: async () => {} },
        TelegramConfiguration: {findOne:async()=>null},
        // Configuration must not mutate existing financial rows or query them to
        // forbid a profile-only change. Any such access fails the integration test.
        Position: new Proxy({}, { get(target, property) { if(capitalBasePhase && property==='findAll')return async()=>capitalHistory;
          if(settingsReadPhase && property==='count')return async()=>0;
          if(modeSwitchPhase && property==='count')return async({where})=>capitalHistory.filter(p=>p.mode===where.mode&&p.managedByBot!==false&&where.status.includes(p.status)).length;
          if ((capitalBasePhase || credentialsPhase) && property === 'count') return async () => capitalBasePhase ? capitalHistory.filter(p=>p.status!=='CLOSED').length : 0; throw Error('Profile save touched positions'); } }),
        RiskState:{findOne:async()=>resetRisk},
        Order: new Proxy({}, { get() { throw Error('Profile save touched orders'); } }),
        Fill: new Proxy({}, { get() { throw Error('Profile save touched fills'); } }),
      };
      class Engine {
        constructor() {
          calls.engine=this;this.analysisBot=futures;this.events={};
          this.market = { snapshot: () => futures.market };
          this.binance = {snapshot:()=>({cooldownUntil:null,lastFailure:null})};
          this.closeAll = { busy: false };
        }
        async initialize() {
          calls.initialize++;
        }
        async config() {
          return futures;
        }
        async changeMode(){calls.modeChanges=(calls.modeChanges||0)+1;}
        async snapshot() {
          return futures;
        }
        databasePersistence(){return {snapshot:()=>({state:'HEALTHY',blockNewEntries:false,incidents:[]})};}
        recoveryStatus() {
          return {lastError:{code:null,message:'ENGINE_ERROR'}};
        }
        async reconcileLive(options) {
          calls.reconciliations=(calls.reconciliations||0)+1;
          calls.reconcileOptions=options;
          this.liveAccount={updatedAt:new Date(Date.now()-(calls.balanceAge || 0)),assets:[{asset:'USDT',walletBalance:'97.63424933',accountEquity:'97.63424933',availableBalance:'97.63424933'}]};
        }
        async liveCapitalAvailability(settlementAsset) {
          if(calls.capitalReadError)throw calls.capitalReadError;
          return {...require('../src/services/accounting').capitalAvailability({walletBalance:'97.63424933',accountEquity:'97.63424933',accountAvailable:'97.63424933',observedAt:new Date(Date.now()-(calls.balanceAge || 0)).toISOString()}),settlementAsset};
        }
        currentLiveSafety(){return calls.resetSafety || {state:'CONFIRMED'};}
        reconciliationStatus() {
          if(capitalBasePhase)return {state:calls.resetReconciliation || 'CONFIRMED'};
          return { state: 'BLOCKED', reason: 'POSITION_UNPROTECTED', blocker: 'POSITION_UNPROTECTED',
            startedAt: '2026-10-05T11:48:06.118Z', lastAttemptAt: '2026-10-05T11:48:06.118Z',
            lastError: null, retryAt: '2026-10-05T11:48:36.118Z', resolvedAt: null };
        }
        validatePolicy(policy, options) {
          require('../src/services/policy-validation').validateRiskPolicy(policy, options);
        }
        beginShutdown() { this.shuttingDown = true; }
        async shutdown() {
          calls.shutdown++;
        }
      }
      class Lease {
        constructor(options, name, onChange) {
          this.onChange = onChange;
        }
        async start() {
          this.onChange(true);
        }
        async stop() {}
        snapshot() {
          return { status: "HELD" };
        }
      }
      const loaded = [];
      const localRequire = (name) => {
        loaded.push(name);
        if (name === "./models") return db;
        if (name === "./config") return cfg;
        if (name === './services/binance') return class { constructor() { return credentialClient; } };
        if (name === './services/secrets') return class { async saveBinance(key, secret) { calls.savedCredentials = [key, secret]; } };
        if (name === "pino")
          return Object.assign(() => ({ info() {}, warn() {}, error(value) {calls.lastError=value;}, fatal() {} }), { multistream() {}, destination() {} });
        if (name === './services/runtime-safety') return { ...require('../src/services/runtime-safety'), journal: () => ({ last: () => null, record() {} }) };
        if (name === './services/operational-logging') return {resilientDestination:()=>({stream:{write(){}},status:{state:'CONFIRMED'},failed(){}}),resilientLogger:logger=>logger,compactConsoleStream:()=>({write(){}})};
        if (name === './services/runtime-observability') return {runtimeObservability:()=>({snapshot:()=>({memory:{rss:123},eventLoop:{p99Ms:1},databasePool:null}),close(){}})};
        if (name === './services/storage-health') return {StorageHealth:class {
          async initialize(){calls.storageInitialized=(calls.storageInitialized||0)+1;}
          snapshot(){return {state:'OK',blockNewEntries:false};}
          stop(){calls.storageStopped=(calls.storageStopped||0)+1;}
        }};
        if (name === './services/technical-observability') return require('../src/services/technical-observability');
        if (name === './services/record-persistence') return {metrics:{}};
        if (name === "./services/engine") return Engine;
        if (name === './services/accounting') return require('../src/services/accounting');
        if (name === './services/environment') return require('../src/services/environment');
        if (name === "./services/schema") return {verify: async () => {}};
        if (name === "./services/session") return require("../src/services/session");
        if (name === "./services/database-lease") return Lease;
        if (name === "./services/connection-diagnostics") return { configure() {} };
        if (name === "./services/operational-notifications")
          return class {
            start() {
              calls.notifications++;
            }
            stop() {}
          };
        if (name === "./services/dashboard")
          return require("../src/services/dashboard");
        if (name === "./services/product") return { PRODUCT_DISPLAY_NAME: "Test" };
        if (['./services/policy', './services/policy-context','./services/shared-strategy-policy', './services/risk-profiles','./services/credential-status','./services/policy-validation','./services/strategy-policy-update','./services/scalping','./services/live-fees'].includes(name))
          return require('../src/' + name.slice(2));
        if (
          [
            "./services/events",
            "./services/secrets",
            "./services/binance",
            "./services/telegram",
          ].includes(name)
        )
          return class {};
        if(['./services/operational-console','./services/health-summary','./services/candle-stream'].includes(name))return require('../src/'+name.slice(2));
        if (name.startsWith("./services/")) return {};
        return require(name);
      };
      const module = { exports: {} };
      vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, "../src/server.js"), "utf8"),
        {
          require: localRequire,
          module,
          __dirname: path.join(__dirname, "../src"),
          process: { env: {}, on() {}, stdout:{on(){}},stderr:{on(){}}, uptime: () => 0 },
          console: { log() {} },
          setTimeout,
          clearTimeout,
          structuredClone,
        },
      );
      const runtime = await module.exports();
      try {
        assert.equal(calls.initialize, 1);
        assert.equal(calls.storageInitialized, 1);
        assert.equal(calls.notifications, 1);
        if (!runtime.server.listening)
          await new Promise((resolve) => runtime.server.once("listening", resolve));
        const url = `http://127.0.0.1:${runtime.server.address().port}`;
        const originalHealthConfig=calls.engine.config,originalHealthSnapshot=calls.engine.snapshot,originalHealthDb=db.sequelize.authenticate;
        const forbiddenHealthRead=()=>{throw Error('Compact health must read memory only');};
        calls.engine.config=forbiddenHealthRead;calls.engine.snapshot=forbiddenHealthRead;db.sequelize.authenticate=forbiddenHealthRead;
        try{const response=await fetch(url+'/health'),compact=await response.json();assert.equal(response.status,200);assert.equal(compact.engine,'STOPPED');assert.equal(compact.mode,'PAPER');assert.equal(compact.scanner.max,50);assert.equal(compact.market,undefined);assert.equal(compact.lastRecoveredIncident,undefined);assert.ok(JSON.stringify(compact).length<2000);}
        finally{calls.engine.config=originalHealthConfig;calls.engine.snapshot=originalHealthSnapshot;db.sequelize.authenticate=originalHealthDb;}

        const login=await fetch(url+'/api/login',{method:'POST',headers:{'content-type':'application/json','x-requested-with':'TradingBotV3'},body:JSON.stringify({username:'qa@example.test',password:'qa-password'})});
        assert.equal(login.status,200);
        assert.equal((await login.json()).token,undefined);
        const cookie=login.headers.get('set-cookie');
        assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Strict/i);
        assert.equal(jwt.verify(decodeURIComponent(cookie.split(';')[0].split('=')[1]),cfg.sessionSecret).id,1);
        const headers = {
          cookie: cookie.split(';')[0],
        };
        const writeHeaders = { ...headers, 'content-type': 'application/json', 'x-requested-with': 'TradingBotV3' };
        const saveProfile = name => fetch(url + '/api/config', { method: 'PUT', headers: writeHeaders, body: JSON.stringify({ revision: futures.revision, applyRiskProfile: name }) });
        for (const state of ['RUNNING', 'PAUSED']) {
          futures.state = state;
          const rejected = await saveProfile('AGGRESSIVE');
          assert.equal(rejected.status, 409); assert.equal((await rejected.json()).code, 'ENGINE_MUST_STOP');
          assert.equal(futures.policy.riskProfile, 'BALANCED'); assert.equal(futures.revision, 1);
        }
        futures.state = 'STOPPED';
        for (const name of ['AGGRESSIVE', 'BALANCED']) {
          const saved = await saveProfile(name);
          assert.equal(saved.status, 200); assert.equal((await saved.json()).policy.riskProfile, name);
          assert.equal(futures.policy.riskProfile, name); assert.equal(futures.paperBalance, 1000);
        }
        assert.equal(futures.revision, 3);
        const guardedPolicy=structuredClone(futures.policy);
        for(const revision of [undefined,2]){
          const denied=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision,applyRiskProfile:'AGGRESSIVE'})});
          assert.equal(denied.status,409);assert.equal((await denied.json()).code,'CONFIG_CONTEXT_CHANGED');assert.deepEqual(futures.policy,guardedPolicy);
        }
        calls.reloadRevision=true;const racedSave=await saveProfile('AGGRESSIVE');delete calls.reloadRevision;
        assert.equal(racedSave.status,409);assert.equal((await racedSave.json()).code,'CONFIG_CONTEXT_CHANGED');assert.deepEqual(futures.policy,guardedPolicy);
        const {factoryPolicy,mergePolicy,policyFingerprint}=require('../src/services/policy'),factory=factoryPolicy();
        const settingsPatch={topN:100,watchN:25,strategyPolicies:{...factory.strategyPolicies,TREND_PULLBACK:{...factory.strategyPolicies.TREND_PULLBACK,minScore:61}}};
        for(const state of ['RUNNING','DEGRADED']){futures.state=state;const denied=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:settingsPatch})});assert.equal(denied.status,409);assert.equal(futures.policy.strategyPolicies.TREND_PULLBACK.minScore,70);}
        futures.state='STOPPED';const beforePolicy=structuredClone(futures.policy);
        const upgraded=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:settingsPatch})});assert.equal(upgraded.status,200);const savedPolicy=(await upgraded.json()).policy;
        assert.equal(savedPolicy.policyFingerprint,policyFingerprint(savedPolicy));assert.deepEqual(mergePolicy(JSON.parse(JSON.stringify(futures.policy))),savedPolicy);
        assert.deepEqual([savedPolicy.topN,savedPolicy.watchN,savedPolicy.scanMinutes,savedPolicy.minQuoteVolume],[100,25,3,5e6]);
        for(const patch of [{topN:2001},{watchN:51},{topN:24,watchN:25}]){
          const rejected=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:patch})});assert.equal(rejected.status,400);
          assert.equal(futures.policy.topN,100);assert.equal(futures.policy.watchN,25);
        }
        for(const key of ['allocatedCapital','riskProfile','maxRiskPerTradePct','maxLeverage','maxOpenPositions','maxTotalOpenRiskPct','maxDailyLossPct','maxWeeklyLossPct','maxDrawdownPct','minimumSampleSize','learningWindowTrades','learningHalfLifeDays'])assert.equal(savedPolicy[key],beforePolicy[key],key);
        assert.equal(savedPolicy.strategyPolicies.TREND_PULLBACK.minScore,61);assert.equal(Object.hasOwn(savedPolicy.strategyPolicies.TREND_PULLBACK,'recoveryFreshnessMinutes'),false);assert.equal(futures.paperBalance,1000);
        assert.equal(futures.environmentPolicies.PAPER.policy.strategyPolicies.TREND_PULLBACK.minScore,61);assert.equal(futures.environmentPolicies.LIVE.policy.strategyPolicies.TREND_PULLBACK.minScore,61);
        // Exercise the UI mapping through the real config route; persistence is synthetic.
        const settingsSource=fs.readFileSync(path.resolve(__dirname,'../../frontend/src/settings-schema.js'),'utf8');
        const {policyPatch}=await import(`data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`);
        const uiDraft=structuredClone(savedPolicy);
        uiDraft.maxFundingAbs=.00123456789;uiDraft.dynamicScoreEnabled=false;uiDraft.reinvestmentMode='OFF';
        uiDraft.strategyPolicies.BREAKOUT.enabled=false;uiDraft.strategyPolicies.TREND_PULLBACK.partialFraction=.34;uiDraft.strategyPolicies.TREND_PULLBACK.remainingFraction=.66;
        const uiPayload=policyPatch(uiDraft,savedPolicy);
        const uiSaved=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:uiPayload})});
        assert.equal(uiSaved.status,200,JSON.stringify(await uiSaved.clone().json()));
        settingsReadPhase=true;
        const uiRead=await fetch(url+'/api/config',{headers});settingsReadPhase=false;
        assert.equal(uiRead.status,200,JSON.stringify(calls.lastError));
        const uiReloaded=(await uiRead.json()).policy;
        for(const key of Object.keys(uiPayload))assert.deepEqual(uiReloaded[key],uiDraft[key],key+' UI → HTTP → effective policy → reload');
        assert.equal(typeof uiReloaded.dynamicScoreEnabled,'boolean');assert.equal(typeof uiReloaded.maxFundingAbs,'number');
        assert.equal(uiReloaded.policyFingerprint,policyFingerprint(uiReloaded));assert.notEqual(uiReloaded.policyFingerprint,savedPolicy.policyFingerprint);
        const restoreDraft=mergePolicy({...savedPolicy,reinvestmentMode:savedPolicy.reinvestmentMode||(savedPolicy.autoCompound===false?'OFF':'AUTOMATIC')});
        const uiRestored=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:policyPatch(restoreDraft,uiReloaded)})});
        assert.equal(uiRestored.status,200);assert.deepEqual((await uiRestored.json()).policy,restoreDraft);
        const invalid=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,body:JSON.stringify({revision:futures.revision,policy:{strategyPolicies:{...savedPolicy.strategyPolicies,TREND_PULLBACK:{...savedPolicy.strategyPolicies.TREND_PULLBACK,recoveryRsiLong:-1}}}})});assert.equal(invalid.status,400);
        // Real HTTP configuration flow, with only synthetic account reads and
        // in-memory financial persistence. Ordinary saves never create a stage.
        const savedContext={mode:futures.mode,policy:futures.policy};capitalBasePhase=true;
        const {resetModels,row}=require('./helpers');
        resetModels({Order:{findAll:async()=>pendingOrders},Position:{findAll:async()=>capitalHistory},FinancialAccount:{
          findOne:async()=>capitalStages.at(-1)||null,
          create:async values=>{const stage=row(values);capitalStages.push(stage);return stage;}},
          Event:db.Event});
        futures.mode='LIVE';futures.state='STOPPED';futures.policy=mergePolicy({...futures.policy,allocatedCapital:97});
        const maximumResponse=await fetch(url+'/api/config',{headers});assert.equal(maximumResponse.status,200,JSON.stringify(calls.lastError));
        const maximumConfig=await maximumResponse.json();assert.equal(maximumConfig.capitalAvailability.maxAssignableCapital,97.63);
        assert.equal(maximumConfig.policy.topN,100);assert.equal(maximumConfig.policy.watchN,25);
        assert.equal(maximumConfig.policyLimits.topN.max,2000);assert.equal(maximumConfig.policyLimits.watchN.max,50);assert.equal(maximumConfig.policyLimits.watchN.maxField,'topN');
        assert.equal(maximumConfig.policyLimits.allocatedCapital.max,97.63);
        const persistedPolicy=structuredClone(futures.policy),persistedRevision=futures.revision;
        for(const [state,code] of [['NOT_REQUIRED','LIVE_RECONCILIATION_NOT_VERIFIED'],['BLOCKED','LIVE_RECONCILIATION_REQUIRED']]) {
          calls.resetReconciliation=state;
          const pending=(await (await fetch(url+'/api/config',{headers})).json());
          assert.equal(pending.capitalAvailability,null);assert.equal(pending.capitalAvailabilityError.code,code);
          assert.equal(pending.capitalBaseAccess.reasonCode,code);
          assert.deepEqual(pending.policy,persistedPolicy);assert.equal(futures.revision,persistedRevision);
          if(state==='NOT_REQUIRED')assert.ok(!pending.capitalBaseAccess.reason.includes('operación pendiente'));
        }
        calls.capitalReadError=Object.assign(Error('Configure primero las credenciales Binance.'),{code:'BINANCE_CREDENTIALS_REQUIRED'});
        const noCredentials=await (await fetch(url+'/api/config',{headers})).json();
        assert.equal(noCredentials.capitalAvailabilityError.code,'BINANCE_CREDENTIALS_REQUIRED');
        assert.equal(noCredentials.capitalBaseAccess.reasonCode,'BINANCE_CREDENTIALS_REQUIRED');
        delete calls.capitalReadError;delete calls.resetReconciliation;
        calls.engine.financialError={code:'SETTLEMENT_BALANCE_UNAVAILABLE',message:'Binance no devuelve saldo USDT.'};
        const unconfirmedAccounting=await (await fetch(url+'/api/config',{headers})).json();
        assert.equal(unconfirmedAccounting.capitalAvailability,null);
        assert.equal(unconfirmedAccounting.capitalBaseAccess.reasonCode,'SETTLEMENT_BALANCE_UNAVAILABLE');
        calls.engine.financialError=null;
        const recoveredMaximum=await (await fetch(url+'/api/config',{headers})).json();
        assert.equal(recoveredMaximum.capitalAvailability.maxAssignableCapital,97.63);
        assert.equal(calls.initialize,1,'capital recovers on a GET without restarting');
        const tooMuch=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,
          body:JSON.stringify({revision:futures.revision,policy:{allocatedCapital:97.64},resetInitialBalance:true,confirmResetInitialBalance:true})});
        assert.equal(tooMuch.status,409);const capitalError=await tooMuch.json();assert.equal(capitalError.code,'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
        assert.equal(capitalError.details.maxAssignableCapital,97.63);assert.equal(capitalStages.length,0);
        const tooMuchSave=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,
          body:JSON.stringify({revision:futures.revision,policy:{allocatedCapital:97.64}})});
        assert.equal(tooMuchSave.status,409);assert.equal((await tooMuchSave.json()).code,'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
        assert.deepEqual(futures.policy,persistedPolicy);assert.equal(futures.revision,persistedRevision);
        calls.balanceAge=35000;
        const staleSave=await fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,
          body:JSON.stringify({revision:futures.revision,policy:{allocatedCapital:97.63}})});
        assert.equal(staleSave.status,409);assert.equal((await staleSave.json()).code,'LIVE_ACCOUNT_UNAVAILABLE');
        delete calls.balanceAge;assert.deepEqual(futures.policy,persistedPolicy);assert.equal(futures.revision,persistedRevision);
        const saveCapital=(capitalBaseMode,revision=futures.revision)=>fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,
          body:JSON.stringify({revision,policy:{allocatedCapital:97.63},capitalBaseMode,...(capitalBaseMode==='NEW_BASE'?{resetInitialBalance:true,confirmResetInitialBalance:true}:{})})});
        let capitalResponse=await saveCapital('CONTINUE');assert.equal(capitalResponse.status,200);assert.equal(capitalStages.length,0);
        assert.equal(calls.reconcileOptions.safetyActions,true);
        capitalHistory[0].status='OPEN_PROTECTED';capitalResponse=await saveCapital('NEW_BASE');
        assert.equal(capitalResponse.status,409);assert.equal((await capitalResponse.json()).code,'MANAGED_POSITION_OPEN');
        capitalHistory[0].status='CLOSED';const baseRevision=futures.revision;
        futures.state='PAUSED';
        const pausedConfig=await (await fetch(url+'/api/config',{headers})).json();
        assert.equal(pausedConfig.configurationAccess.editable,false,'reset permission is separate from normal settings edits');
        assert.equal(pausedConfig.capitalBaseAccess.eligible,true);
        assert.equal(pausedConfig.capitalBaseAccess.reason,'Las entradas están pausadas. Podés iniciar una nueva medición.');
        assert.equal((await saveCapital('CONTINUE')).status,409,'PAUSED only admits the explicit reset action');
        capitalResponse=await saveCapital('NEW_BASE');assert.equal(capitalResponse.status,200,JSON.stringify(await capitalResponse.json()));
        assert.equal(futures.state,'PAUSED','reset never resumes entries or stops their management infrastructure');
        assert.equal(calls.reconcileOptions.safetyActions,false);assert.equal(capitalStages.length,1);assert.equal(capitalStages[0].initialEquity,97.63);
        assert.equal(capitalEvents.find(e=>e.type==='CAPITAL_BASE_STARTED').metadata.account.accountEquity,'97.63424933');
        assert.equal(capitalHistory.length,1);assert.equal(capitalHistory[0].thesis.accountingPeriod,undefined);
        capitalResponse=await saveCapital('NEW_BASE',baseRevision);assert.equal(capitalResponse.status,409);assert.equal(capitalStages.length,1);
        for (const [block,restore,code] of [
          [()=>pendingOrders=[{kind:'ENTRY',status:'SUBMITTING'}],()=>pendingOrders=[],'ORDER_UNCERTAIN'],
          [()=>calls.resetReconciliation='BLOCKED',()=>delete calls.resetReconciliation,'LIVE_RECONCILIATION_REQUIRED'],
          [()=>calls.engine.accountingWarnings=[{}],()=>calls.engine.accountingWarnings=[],'LIVE_ACCOUNTING_INVALID'],
          [()=>calls.resetSafety={state:'BLOCKED',blocker:'OWNERSHIP_UNCERTAIN'},()=>delete calls.resetSafety,'OWNERSHIP_UNCERTAIN'],
          [()=>calls.engine.recoveryBusy=true,()=>calls.engine.recoveryBusy=false,'RECOVERY_PENDING'],
          [()=>calls.engine.execution={reconciling:true},()=>delete calls.engine.execution,'CONTEXT_BUSY'],
          [()=>calls.engine.observationJobs=new Set([{}]),()=>delete calls.engine.observationJobs,'CONTEXT_BUSY'],
          [()=>resetRisk={state:'RISK_LOCKED',reason:'Límite diario alcanzado.'},()=>resetRisk={state:'NORMAL'},'RISK_LOCKED'],
          [()=>calls.balanceAge=35000,()=>delete calls.balanceAge,'LIVE_ACCOUNT_UNAVAILABLE'],
          [()=>futures.state='RUNNING',()=>futures.state='PAUSED','CAPITAL_BASE_REQUIRES_STOPPED'],
        ]) {
          block();
          const access=(await (await fetch(url+'/api/config',{headers})).json()).capitalBaseAccess;
          assert.equal(access.eligible,false,code);assert.equal(access.reasonCode,code);
          assert.ok(!access.reason.includes('está pausado'),code);
          capitalResponse=await saveCapital('NEW_BASE');assert.equal(capitalResponse.status,409,code);
          assert.equal(capitalStages.length,1,code);restore();
        }
        capitalHistory.push({...capitalHistory[0],id:2,status:'OPEN_PROTECTED'},{...capitalHistory[0],id:3,status:'OPEN_PROTECTED'});
        const exposedAccess=(await (await fetch(url+'/api/config',{headers})).json()).capitalBaseAccess;
        assert.equal(exposedAccess.eligible,false);assert.equal(exposedAccess.reason,'Hay 2 posiciones propias abiertas. Cerrá las posiciones antes de resetear.');
        assert.equal((await saveCapital('NEW_BASE')).status,409);assert.equal(capitalStages.length,1);
        capitalHistory.splice(1);futures.state='STOPPED';
        futures.state='PAUSED';calls.reloadState='RUNNING';
        capitalResponse=await saveCapital('NEW_BASE');assert.equal(capitalResponse.status,409);
        assert.equal((await capitalResponse.json()).code,'CONFIG_CONTEXT_CHANGED');assert.equal(capitalStages.length,1,'locked confirmation rejects a resume after the quote');
        delete calls.reloadState;futures.state='STOPPED';
        capitalBasePhase=false;Object.assign(futures,savedContext);
        modeSwitchPhase=true;
        const switchContext={...futures},paperPolicy=mergePolicy({...futures.policy,allocatedCapital:100}),livePolicy=mergePolicy({...futures.policy,allocatedCapital:2900.26});
        futures.environmentPolicies={sharedStrategies:require('../src/services/shared-strategy-policy').initial(paperPolicy).sharedStrategies,PAPER:{policy:paperPolicy,settlementAsset:'USDT'},LIVE:{policy:livePolicy,settlementAsset:'USDC'}};
        futures.mode='PAPER';futures.policy=paperPolicy;futures.settlementAsset='USDT';futures.state='STOPPED';
        const historyBefore=JSON.stringify(capitalHistory),ledgersBefore=JSON.stringify(capitalStages),riskBefore=JSON.stringify(resetRisk),paperFunds=futures.paperBalance;
        const reconciliationsBefore=calls.reconciliations;
        calls.engine.liveAccount=null;
        const switchMode=(mode,extra={})=>fetch(url+'/api/config',{method:'PUT',headers:writeHeaders,
          body:JSON.stringify({mode,revision:futures.revision,confirmLive:mode==='LIVE',...extra})});
        for(const mode of ['LIVE','PAPER']) {
          const response=await switchMode(mode);assert.equal(response.status,200,JSON.stringify(calls.lastError));
          const result=await response.json();assert.equal(result.mode,mode);assert.equal(futures.state,'STOPPED','selecting context never starts the engine');
          assert.deepEqual(futures.policy,mode==='LIVE'?livePolicy:paperPolicy,'target policy is selected without retuning');
          assert.equal(futures.settlementAsset,mode==='LIVE'?'USDC':'USDT');assert.equal(futures.paperBalance,paperFunds);
          assert.equal(JSON.stringify(capitalHistory),historyBefore);assert.equal(JSON.stringify(capitalStages),ledgersBefore);assert.equal(JSON.stringify(resetRisk),riskBefore);
        }
        const obsolete={...livePolicy,strategyModel:undefined,strategyPolicies:{TREND_PULLBACK:{enabled:true,minScore:54,timeStopHours:3,maxHoldingHours:8}}};
        futures.environmentPolicies.LIVE.policy=obsolete;
        const oldSelection=await switchMode('LIVE');assert.equal(oldSelection.status,409);assert.equal((await oldSelection.json()).code,'SHARED_STRATEGIES_DIVERGED');
        assert.deepEqual(futures.policy,paperPolicy,'a divergent old context cannot replace the selected policy');
        assert.deepEqual(futures.environmentPolicies.LIVE.policy,obsolete,'the old LIVE policy remains untouched for explicit reconciliation');
        futures.environmentPolicies.LIVE.policy=livePolicy;
        assert.equal(calls.reconciliations,reconciliationsBefore,'a mode-only PUT never reads/reconciles Binance or authorizes the old LIVE allocation');
        for(const state of ['RUNNING','PAUSED']){futures.state=state;const rejected=await switchMode('LIVE');assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'ENGINE_MUST_STOP');}
        futures.state='STOPPED';calls.engine.starting=true;
        let rejected=await switchMode('LIVE');assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'CONTEXT_BUSY');calls.engine.starting=false;
        rejected=await switchMode('LIVE',{confirmLive:false});assert.equal(rejected.status,400);assert.equal((await rejected.json()).code,'LIVE_CONFIRMATION_REQUIRED');
        rejected=await switchMode('LIVE',{revision:futures.revision-1});assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'CONFIG_CONTEXT_CHANGED');
        rejected=await switchMode('LIVE',{policy:{...require('./helpers').currentPolicy(),allocatedCapital:paperFunds}});assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'ENVIRONMENT_CHANGE_ONLY');
        for(const mode of ['PAPER','LIVE']) {
          futures.mode=mode;futures.policy=mode==='LIVE'?livePolicy:paperPolicy;futures.settlementAsset=mode==='LIVE'?'USDC':'USDT';
          capitalHistory.push({id:99,mode,managedByBot:true,status:'OPEN_PROTECTED'});
          rejected=await switchMode(mode==='LIVE'?'PAPER':'LIVE');assert.equal(rejected.status,409);
          const failure=await rejected.json();assert.equal(failure.code,'MANAGED_POSITION_OPEN');assert.equal(failure.details.mode,mode);assert.equal(failure.details.openPositions,1);
          assert.ok(failure.message.includes(mode));assert.equal(futures.mode,mode);capitalHistory.pop();
        }
        futures.mode='PAPER';futures.policy=paperPolicy;futures.settlementAsset='USDT';
        capitalHistory.push({id:99,mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED'});
        assert.equal((await switchMode('LIVE')).status,200,'target positions are preserved and do not block selecting their environment');
        assert.equal(capitalHistory.at(-1).status,'OPEN_PROTECTED');capitalHistory.pop();
        calls.reloadState='RUNNING';rejected=await switchMode('PAPER');assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'ENGINE_MUST_STOP');
        delete calls.reloadState;futures.state='STOPPED';futures.paperInitialEquity=0;futures.paperBalance=0;
        const unfundedGeneration=futures.paperGeneration;
        assert.equal((await switchMode('PAPER')).status,200,'selecting an unfunded PAPER context does not initialize an account');
        assert.equal(futures.paperInitialEquity,0);assert.equal(futures.paperBalance,0);assert.equal(futures.paperGeneration,unfundedGeneration);
        assert.equal(JSON.stringify(capitalStages),ledgersBefore);assert.equal(JSON.stringify(capitalHistory),historyBefore);
        modeSwitchPhase=false;Object.assign(futures,switchContext);calls.engine.contextBusy=false;
        const health = await fetch(url + "/health?detail=1");
        assert.equal(health.status, 200,JSON.stringify(calls.lastError));
        const healthBody = await health.json();
        assert.equal(healthBody.db, 'CONNECTED');
        assert.equal(healthBody.lastError,null);
        assert.equal(healthBody.activeIncident,null);
        assert.equal(healthBody.lastRecoveredIncident.code,'REJECTED_POST_FILL_RISK');
        assert.equal(healthBody.backend, 'ALIVE');
        assert.ok(Date.parse(healthBody.processStartedAt));
        assert.equal(healthBody.uptimeSeconds, 0);
        assert.equal(healthBody.reconciliation.blocker, 'POSITION_UNPROTECTED');
        assert.ok(Date.parse(healthBody.reconciliation.lastAttemptAt));
        assert.equal(healthBody.runtime.memory.rss,123);
        assert.equal(healthBody.logging.backend.state,'CONFIRMED');
        assert.equal(healthBody.binance.cooldownUntil,null);
        futures.state = 'RUNNING'; futures.systemHealth = 'DEGRADED';
        futures.decisionPersistence = { state: 'DEGRADED', incidents: [{ operation: 'OBSERVE_DETECTION', symbol: 'ETHUSDT', dbCode: 'ER_LOCK_DEADLOCK' }] };
        const persistenceHealth = await (await fetch(url + '/health?detail=1')).json();
        assert.equal(persistenceHealth.db, 'CONNECTED');
        assert.equal(persistenceHealth.systemHealth, 'DEGRADED');
        assert.equal(persistenceHealth.decisionPersistence.incidents[0].dbCode, 'ER_LOCK_DEADLOCK');
        const overview = await fetch(url + "/api/overview", { headers });
        assert.equal(overview.status, 200);
        const body = await overview.json();
        assert.equal(body.system.state, 'ATTENTION');
        assert.equal(body.system.marketData, "CONNECTED");
        assert.equal(body.system.credentials.credentialsConfigured, false);
        futures.state = 'STOPPED'; credentialsPhase = true;
        const savedCredentials = await fetch(url + '/api/binance', { method: 'POST', headers: writeHeaders, body: JSON.stringify({ apiKey: 'isolated-key', apiSecret: 'isolated-secret' }) });
        assert.equal(savedCredentials.status, 200);
        assert.deepEqual(calls.savedCredentials, ['isolated-key', 'isolated-secret']);
        assert.equal(credentialClient.client, null);
        assert.equal(credentialClient.writeClient, null, 'credential rotation must invalidate the client that signs financial writes');
        credentialClient.client = { old: 'read' }; credentialClient.writeClient = { old: 'write' };
        assert.equal((await fetch(url + '/api/binance', { method: 'DELETE', headers: writeHeaders })).status, 200);
        assert.equal(credentialClient.client, null); assert.equal(credentialClient.writeClient, null);
        assert.equal((await fetch(url+'/api/session')).status,401);
        assert.equal((await fetch(url+'/api/logout',{method:'POST',headers})).status,403);
        const logout=await fetch(url+'/api/logout',{method:'POST',headers:{...headers,'x-requested-with':'TradingBotV3'}});
        assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie'),/Expires=/);
      } finally {
        await runtime.shutdown("TEST");
        runtime.server.closeAllConnections();
      }
      assert.equal(calls.shutdown, 1);
    });

  },
  "shutdown": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
    const {EventEmitter}=require('node:events');
    const turn=()=>new Promise(resolve=>setImmediate(resolve));
    const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
    async function fixture() {
      const order=[],logs=[],exits=[],cfg={port:0,db:{host:'unused',database:'test'},sessionSecret:'test',frontendUrl:'http://localhost'};
      const target=new EventEmitter();Object.assign(target,{env:{},stdout:new EventEmitter(),stderr:new EventEmitter(),uptime:()=>0,exit:code=>exits.push(code)});
      const controls={dbClosed:false,dbAfterClose:0,snapshotCalls:0};
      const useDb=()=>{if(controls.dbClosed){controls.dbAfterClose++;throw Error('DB accessed after close');}};
      const bot={mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',policy:require('./helpers').currentPolicy()};
      const engineGate=deferred(),notificationsGate=deferred();
      class Engine {
        constructor(){controls.engine=this;this.events={};this.analysisBot=bot;this.market={snapshot:()=>({})};this.binance={snapshot:()=>({})};this.closeAll={busy:false};}
        async initialize(){}
        async config(){useDb();if(controls.configGate){controls.configEntered.resolve();await controls.configGate.promise;useDb();}return bot;}
        async snapshot(){controls.snapshotCalls++;useDb();controls.entered?.resolve();if(controls.requestGate)await controls.requestGate.promise;useDb();order.push('request done');return {ok:true};}
        beginShutdown(){order.push('quiesce');this.shuttingDown=true;clearInterval(this.timer);}
        async shutdown(){order.push('engine drain');await engineGate.promise;order.push('engine done');}
      }
      class Lease {
        constructor(options,name,onChange){this.onChange=onChange;controls.lease=this;}
        async start(){this.onChange(true);}
        async stop(){order.push('lease released');}
        snapshot(){return {status:'HELD'};}
      }
      const db={sequelize:{authenticate:async()=>useDb(),close:async()=>{order.push('DB closed');controls.dbClosed=true;}}};
      const logger=Object.fromEntries(['info','warn','error','fatal'].map(level=>[level,(details,message)=>logs.push({level,details,message:message || (typeof details==='string' ? details : undefined)})]));
      const localRequire=name=>{
        if(name==='./models')return db;if(name==='./config')return cfg;
        if(name==='express')return require('express');
        if(name==='pino')return Object.assign(()=>logger,{multistream(){}});
        if(name==='./services/runtime-safety')return {...require('../src/services/runtime-safety'),journal:()=>({last:()=>null,record(){}})};
        if(name==='./services/operational-logging')return {resilientDestination:()=>({stream:{write(){}},status:{},failed(){}}),resilientLogger:l=>l,compactConsoleStream:()=>({write(){}})};
        if(name==='./services/technical-observability')return require('../src/services/technical-observability');
        if(name==='./services/runtime-observability')return {runtimeObservability:()=>({snapshot:()=>({}),close:()=>order.push('metrics stopped')})};
        if(name==='./services/storage-health')return {StorageHealth:class {async initialize(){} snapshot(){return {state:'OK',blockNewEntries:false};} stop(){}}};
        if(name==='./services/record-persistence')return {metrics:{}};
        if(name==='./services/connection-diagnostics')return {configure(){},snapshot:()=>[]};
        if(name==='./services/engine')return Engine;if(name==='./services/database-lease')return Lease;
        if(name==='./services/schema')return {verify:async()=>{}};
        if(name==='./services/session')return {writeGuard:(req,res,next)=>next(),identity:()=>({id:1})};
        if(name==='./services/dashboard')return {overview:(db,e)=>e.snapshot()};
        if(name==='./services/product')return {PRODUCT_DISPLAY_NAME:'Test'};
        if(name==='./services/operational-notifications')return class {
          constructor(){this.queue=notificationsGate.promise.then(()=>order.push('notifications done'));}
          start(){}stop(){order.push('notifications stopped');}
        };
        if(['./services/events','./services/secrets','./services/binance','./services/telegram'].includes(name))return class {};
        if(['./services/operational-console','./services/health-summary','./services/candle-stream'].includes(name))return require('../src/'+name.slice(2));
        if(name.startsWith('./services/'))return {};
        return require(name);
      };
      const module={exports:{}};
      vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/server.js'),'utf8'),{require:localRequire,module,__dirname:path.join(__dirname,'../src'),process:target,console:{log(){}},setTimeout,clearTimeout});
      const runtime=await module.exports();
      if(!runtime.server.listening)await new Promise(r=>runtime.server.once('listening',r));
      const url=`http://127.0.0.1:${runtime.server.address().port}`;
      return {runtime,url,target,cfg,controls,order,logs,exits,engineGate,notificationsGate};
    }
    test('shutdown refuses polling with 503 before DB/auth and repeated signals share one cleanup',async()=>{
      const f=await fixture(),close=f.runtime.server.close.bind(f.runtime.server);let closeCallback;
      // Keep the listener open briefly to reproduce polling on admitted sockets.
      f.runtime.server.close=callback=>{closeCallback=callback;return f.runtime.server;};
      try {
        f.target.emit('SIGINT');assert.equal(f.cfg.shuttingDown,true);assert.equal(f.controls.engine.shuttingDown,true);
        const pending=f.runtime.shutdown('SIGINT');assert.equal(pending,f.runtime.shutdown('SIGTERM'));
        f.target.emit('SIGINT');f.target.emit('SIGTERM');
        for(const route of ['/health','/api/overview','/api/login']) {
          const response=await fetch(f.url+route);
          assert.equal(response.status,503);assert.deepEqual(await response.json(),{shuttingDown:true});
        }
        assert.equal(f.controls.snapshotCalls,0);assert.equal(f.controls.dbClosed,false);
        f.runtime.server.close=close;await new Promise(resolve=>close(error=>{closeCallback(error);resolve();}));
        await assert.rejects(fetch(f.url+'/health'));
        f.engineGate.resolve();await turn();assert.equal(f.controls.dbClosed,false,'notification queue still owns DB work');
        f.notificationsGate.resolve();await pending;await turn();
        assert.equal(f.order.filter(x=>x==='quiesce').length,1);assert.equal(f.order.filter(x=>x==='DB closed').length,1);
        assert.ok(f.order.indexOf('engine done')<f.order.indexOf('lease released'));
        assert.ok(f.order.indexOf('notifications done')<f.order.indexOf('lease released'));
        assert.equal(f.order.at(-1),'DB closed');assert.equal(f.controls.dbAfterClose,0);assert.deepEqual(f.exits,[0]);
        assert.equal(f.logs.filter(x=>x.message==='shutdown complete').length,1);
        assert.equal(f.logs.filter(x=>x.level==='error'||x.level==='fatal').length,0);
      } finally {f.engineGate.resolve();f.notificationsGate.resolve();f.runtime.server.close=close;if(closeCallback)close(closeCallback);await f.runtime.shutdown('TEST');}
    });
    for(const disconnected of [false,true])test(`shutdown drains async HTTP work even when client disconnected=${disconnected}`,async()=>{
      const f=await fixture();f.controls.entered=deferred();f.controls.requestGate=deferred();let response;
      const request=http.get(f.url+'/api/overview',res=>{response=res;res.resume();});request.on('error',()=>{});
      try {
        await f.controls.entered.promise;
        if(disconnected){request.destroy();await turn();}
        const pending=f.runtime.shutdown('SIGINT');await turn();
        assert.equal(f.runtime.server.listening,false);assert.equal(f.controls.dbClosed,false);
        f.engineGate.resolve();f.notificationsGate.resolve();await turn();
        assert.equal(f.order.includes('engine drain'),false,'HTTP work must finish before final engine drain');
        f.controls.requestGate.resolve();await pending;
        assert.ok(f.order.indexOf('request done')<f.order.indexOf('engine drain'));
        assert.equal(f.order.at(-1),'DB closed');assert.equal(f.controls.dbAfterClose,0);
        assert.equal(f.logs.some(x=>x.details?.code==='SERVER_ERROR'),false);
      } finally {f.controls.requestGate.resolve();f.engineGate.resolve();f.notificationsGate.resolve();request.destroy();response?.destroy();await f.runtime.shutdown('TEST');}
    });
    test('middleware admitted before shutdown cannot start its DB-backed endpoint afterwards',async()=>{
      const f=await fixture();f.controls.configEntered=deferred();f.controls.configGate=deferred();
      const request=fetch(f.url+'/api/overview');
      try {
        await f.controls.configEntered.promise;const pending=f.runtime.shutdown('SIGINT');
        f.controls.configGate.resolve();const response=await request;
        assert.equal(response.status,503);assert.deepEqual(await response.json(),{shuttingDown:true});
        assert.equal(f.controls.snapshotCalls,0);f.engineGate.resolve();f.notificationsGate.resolve();await pending;
        assert.equal(f.controls.dbAfterClose,0);assert.equal(f.logs.some(x=>x.level==='error'),false);
      } finally {f.controls.configGate.resolve();f.engineGate.resolve();f.notificationsGate.resolve();await f.runtime.shutdown('TEST');}
    });
    test('failed engine persistence exits as failure without prematurely closing DB or releasing ownership',async()=>{
      const f=await fixture();f.controls.engine.shutdown=async()=>{throw Error('checkpoint failed');};
      try {
        f.target.emit('SIGTERM');await assert.rejects(f.runtime.shutdown('TEST'),/checkpoint failed/);await turn();
        assert.deepEqual(f.exits,[1]);assert.equal(f.controls.dbClosed,false);
        assert.equal(f.order.includes('lease released'),false);assert.equal(f.logs.some(x=>x.message==='shutdown complete'),false);
      } finally {f.engineGate.resolve();f.notificationsGate.resolve();f.runtime.server.closeAllConnections();}
    });
  },
  "schema": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {initialize,verify}=require('../src/services/schema');

    test('canonical initialization creates an empty schema once, seeds stopped PAPER, and refuses incompatible columns',async()=>{
      const tables=new Map(),indexes=new Map(),configurations=[];
      const qi={
        showAllTables:async()=>[...tables.keys()],
        createTable:async(name,attributes)=>{assert.equal(tables.has(name),false);tables.set(name,{...attributes});indexes.set(name,[]);},
        describeTable:async name=>tables.get(name),
        showIndex:async name=>indexes.get(name),
        addIndex:async(name,fields,options)=>indexes.get(name).push({...options,fields}),
      };
      const model=(name,attributes)=>({getTableName:()=>name,getAttributes:()=>attributes,options:{indexes:[]}});
      const db={sequelize:{getQueryInterface:()=>qi},Configuration:{...model('Configurations',{id:{},policy:require('./helpers').currentPolicy()}),findOrCreate:async({where,defaults})=>{
        if(!configurations.length)configurations.push({...where,...defaults});return [configurations[0],configurations.length===1];
      }},Position:model('Positions',{id:{},mode:{},status:{},symbol:{},closedAt:{}})};
      await initialize(db);await initialize(db);await verify(db);
      assert.equal(tables.size,2);assert.equal(configurations.length,1);
      assert.equal(configurations[0].mode,'PAPER');assert.equal(configurations[0].state,'STOPPED');
      assert.equal(configurations[0].paperBalance,0);assert.equal(configurations[0].policy.riskProfile,'BALANCED');
      assert.deepEqual(configurations[0].policy.strategyPolicies,require('../src/services/policy').factoryPolicy().strategyPolicies,'fresh db:init creates the canonical strategic defaults directly');
      assert.equal(configurations[0].policy.regimeMinTimeframeEfficiency,undefined);
      assert.equal(configurations[0].policy.topN,250);assert.equal(configurations[0].policy.watchN,30);assert.equal(configurations[0].policy.scanMinutes,3);assert.equal(configurations[0].policy.watchMinResidenceMinutes,10);assert.equal(configurations[0].policy.minQuoteVolume,5000000);assert.equal(configurations[0].policy.allocatedCapital,0);assert.equal(configurations[0].policy.policyFingerprint,require('../src/services/policy').policyFingerprint(configurations[0].policy));
      configurations[0].policy=require('../src/services/policy').mergePolicy({allocatedCapital:98,strategyPolicies:{TREND_PULLBACK:{minScore:61}}});await initialize(db);assert.equal(configurations[0].policy.strategyPolicies.TREND_PULLBACK.minScore,61,'db:init preserves explicitly saved settings');
      assert.equal(indexes.get('Positions').length,2);
      delete tables.get('Configurations').policy;
      await assert.rejects(initialize(db),/incompatible/);await assert.rejects(verify(db),/incompatible/);
      assert.equal(tables.get('Configurations').policy,undefined,'no destructive implicit schema repair');
    });

  },
  "setup-dependencies": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const h=require('../../scripts/setup-helpers');
    test('setup clean/repeat/manifest/lock/missing dependency: install only when needed; propagate install failures',()=>{
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v3-setup-unit-')),calls=[];
      try{
        fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dependencies:{example:'1.0.0'}}));fs.writeFileSync(path.join(dir,'package-lock.json'),'{}');
        const dependency=path.join(dir,'node_modules','example','package.json');
        const run=(args)=>{calls.push(args[0]);if(args[0]==='ci'){fs.mkdirSync(path.dirname(dependency),{recursive:true});fs.writeFileSync(dependency,'{}');}else if(!fs.existsSync(dependency))throw Error('npm ls: missing example');};
        assert.equal(h.ensureDependencies(dir,{run}).installed,true);assert.deepEqual(calls,['ci','ls']);
        assert.equal(h.ensureDependencies(dir,{run}).installed,false);assert.deepEqual(calls,['ci','ls','ls']);
        fs.appendFileSync(path.join(dir,'package-lock.json'),'\n');assert.equal(h.ensureDependencies(dir,{run}).installed,true);
        fs.unlinkSync(dependency);assert.equal(h.ensureDependencies(dir,{run}).installed,true);
        fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dependencies:{example:'1.1.0'}}));assert.equal(h.ensureDependencies(dir,{run}).installed,true);
        fs.appendFileSync(path.join(dir,'package-lock.json'),'\n');assert.throws(()=>h.ensureDependencies(dir,{run:()=>{throw Error('installation failure');}}),/installation failure/);
      }finally{assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});}
    });
    test('root npm install has no recursive lifecycle; setup remains the canonical install command',()=>{
      const p=require('../../package.json'),lock=require('../../package-lock.json');assert.equal(p.scripts.postinstall,undefined);assert.equal(p.scripts['install:all'],undefined);assert.equal(lock.packages[''].hasInstallScript,undefined);assert.equal(p.scripts.setup,'node scripts/setup.js');
    });
    test('unavailable configured MySQL fails clearly without provisioning or changing secrets',async()=>{
      const original=h.mysql;const {prepareMySql}=require('../../scripts/setup');let reads=0;
      const config={DB_HOST:'127.0.0.1',DB_PORT:'1',DB_NAME:'existing',DB_USER:'v3user',DB_PASSWORD:'fixture-secret'};
      h.mysql=()=>({createConnection:async()=>{reads++;throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});}});
      try{await assert.rejects(prepareMySql(config),/MySQL 8\+ is required/);assert.equal(reads,1);assert.equal(config.DB_PASSWORD,'fixture-secret');}finally{h.mysql=original;}
    });

  },
  "dashboard": () => {
    const { test } = require("node:test"),
      assert = require("node:assert/strict");
    const { activityMessage } = require("../src/services/dashboard");
    test('overview presents canonical reconciliation independently of an unrelated financial or engine blocker',async()=>{
      const {overview}=require('../src/services/dashboard');
      const db={ExchangeCredential:{findOne:async()=>null},Event:{findAll:async()=>[]}};
      for(const state of ['CONFIRMED','IN_PROGRESS','BLOCKED','NOT_REQUIRED']){
        const snapshot={mode:'LIVE',state:'DEGRADED',systemHealth:'UNSAFE',lastReconciliation:new Date(),reconciliation:{state}};
        const result=await overview(db,{snapshot:async()=>snapshot,binance:{publicReadHealth:{ok:true}}});
        assert.equal(result.system.reconciliation,state==='CONFIRMED'?'VERIFIED':state);
        assert.equal(result.system.state,'ATTENTION','a real blocker is never cleared by presentation');
      }
    });
    test("QA notification disable does not send and a strict connection test reports disabled instead of success", async () => {
      const original = process.env.DISABLE_NOTIFICATIONS;
      const cryptoPath = require.resolve("../src/utils/crypto");
      const originalCrypto = require.cache[cryptoPath];
      require.cache[cryptoPath] = {
        exports: {
          decrypt: () =>
            assert.fail("Disabled notifications must not decrypt credentials"),
        },
      };
      process.env.DISABLE_NOTIFICATIONS = "true";
      try {
        const service = new (require("../src/services/telegram"))();
        assert.deepEqual(await service.send("QA"), { ok: false, disabled: true });
        await assert.rejects(service.send("QA", { strict: true }), {
          code: "TELEGRAM_DISABLED_BY_SERVER",
        });
      } finally {
        if (originalCrypto) require.cache[cryptoPath] = originalCrypto;
        else delete require.cache[cryptoPath];
        if (original == null) delete process.env.DISABLE_NOTIFICATIONS;
        else process.env.DISABLE_NOTIFICATIONS = original;
      }
    });

    test("global activity translates actual Futures events without exposing strategy or lifecycle codes", () => {
      assert.equal(
        activityMessage({
          type: "ENGINE_STATE_CHANGED",
          metadata: { to: "STOPPED" },
        }),
        "Futuros se detuvo",
      );
      assert.equal(
        activityMessage({
          type: "ENGINE_DEGRADATION_ESCALATED",
          metadata: { to: "DEGRADED" },
        }),
        "Futuros necesita atención",
      );
      assert.equal(
        activityMessage({
          type: "POSITION_OPENED",
          message: "PAPER BTCUSDT LONG · MEAN_REVERSION",
        }),
        "Futuros abrió BTCUSDT LONG",
      );
      assert.equal(
        activityMessage({
          type: "POSITION_CLOSED",
          message: "ETHUSDT STOP_LOSS · -1.20",
        }),
        "Futuros cerró ETHUSDT",
      );
    });

  },
  "presentation": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    require('./helpers');
    const { marketCounters } = require('../src/services/market-counters');
    const { summary, detail } = require('../src/services/decision-view');
    test('market counters count full universe separately from analyzed and watched contracts', () => {
      const engine={universe:{total:600,rows:Array.from({length:600},(_,i)=>({eligible:i<142}))},lastAnalyzedCount:50,watchRows:Array(10).fill({}),lastScan:new Date(),cycleId:'scan'};
      assert.deepEqual(marketCounters(engine,3),{universe:600,eligible:142,analyzed:50,activeWatch:10,target:30,requested:10,subscribed:0,fresh:10,evaluated:0,stale:0,websocketConnections:0,coverage:'INCOMPLETE',opportunitiesInEvaluation:3,lastScan:engine.lastScan,cycleId:'scan'});
      engine.market={streams:new Map()};
      assert.equal(marketCounters(engine).activeWatch,0);
      engine.watchRows=[{symbol:'BTCUSDT'},{symbol:'ETHUSDT'}];
      engine.market.streams.set('BTCUSDT',{});
      assert.equal(marketCounters(engine).activeWatch,1);
    });
    test('opportunity presentation translates historical reasons and uses a canonical state label', () => {
      const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},id:1,status:'REJECTED_SETUP_NO_LONGER_VALID',strategy:'TREND_PULLBACK',decisionHistory:{terminal:{reason:'Volume pace insuficiente o todavía no fiable.'}}};
      assert.equal(summary(op).statusLabel,'Confirmación perdida');
      const view=detail(op);
      assert.equal(view.conclusion,'No se abrió una posición porque la señal dejó de cumplir sus condiciones de confirmación.');
      assert.equal(view.reasonDetail,'El ritmo de volumen fue insuficiente o todavía no era fiable.');
      assert.equal(summary({...op,status:'EXPIRED'}).statusLabel,'Expirada');
      assert.equal(summary({...op,status:'EXECUTED'}).statusLabel,'Ejecutada');
      for (const state of ['REJECTED_ENTRY_GUARD', 'REJECTED_ENTRY_NO_FILL', 'REJECTED_PRE_ORDER_RISK', 'REJECTED_EXPOSURE'])
        assert.notEqual(summary({...op,status:state}).statusLabel,'Descartada');
      const timeline=detail({...op,decisionHistory:{...op.decisionHistory,lifecycle:[{type:'MOMENTUM_RECOVERED',at:new Date()}]}}).timeline;
      assert.equal(timeline[0].title,'Recuperación de impulso');
    });
    test('reason mapper separates and deduplicates confirmation failures for every contract', () => {
      const {reasonItems}=require('../src/services/decision-view');
      assert.deepEqual(reasonItems('PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED; PULLBACK_STRUCTURE_AMBIGUOUS; NET_RISK_REWARD_INSUFFICIENT; ECONOMIC_COST_EVIDENCE_INVALID'),['El impulso de 15m todavía no acompaña la tendencia.','La estructura de 15m es contradictoria.','Beneficio neto insuficiente después de costos.','No se pudieron validar los costos de entrada.']);
      assert.deepEqual(reasonItems('Confirmación perdida: Recuperación de impulso no vigente; El ritmo de volumen era insuficiente o todavía no fiable; Recuperación de impulso no vigente.'),
        ['La recuperación del impulso dejó de ser válida.','El ritmo de volumen fue insuficiente o todavía no era fiable.']);
    });
    test('scanner projects persisted score/confidence, sorts nulls last and preserves actual Active Watch', () => {
      const {projectRows}=require('../src/services/scanner-view');
      const rows=projectRows({rows:['NULL','BBB','AAA','CCC'].map(symbol=>({symbol})),watchlist:[{symbol:'BBB'}]},
        [{symbol:'BBB',watchPriorityScore:65.5,confidence:45.6539281},{symbol:'AAA',watchPriorityScore:65.5,confidence:50},{symbol:'CCC',watchPriorityScore:70,confidence:20}]);
      assert.deepEqual(rows.map(r=>r.symbol),['CCC','AAA','BBB','NULL']);
      assert.equal(rows[2].confidence,45.6539281);assert.equal(rows[2].activeWatch,true);
      assert.equal(rows[3].score,null);assert.equal(rows[3].activeWatch,false);
    });
    test('Watch volatility is descriptive, uses the existing classification and marks missing/stale contexts',()=>{
      const {watchVolatility}=require('../src/services/market-counters'),now=Date.now();
      const engine={watchRows:[{symbol:'A'},{symbol:'B'},{symbol:'NOT_SUBSCRIBED'}],
        regimes:new Map([['A',{name:'TREND_DOWN',volatility:'HIGH_VOLATILITY'}],['B',{name:'RANGE',volatility:'NORMAL'}]]),
        market:{streams:new Map([['A',{}],['B',{}]]),fresh:()=>true,timeframeFresh:()=>true}};
      const view=watchVolatility(engine,now);assert.equal(view.highVolatilityWatchCount,1);assert.equal(view.watchCount,2);
      assert.equal(view.asOf,new Date(now).toISOString());assert.equal(view.status,'CURRENT');
      engine.market.fresh=s=>s!=='A';assert.equal(watchVolatility(engine,now).status,'STALE');
      engine.regimes.delete('A');assert.equal(watchVolatility(engine,now).status,'CALCULATING');
      engine.regimes.set('A',{name:'HIGH_VOLATILITY',volatility:'NORMAL'});
      assert.equal(watchVolatility(engine,now).highVolatilityWatchCount,0,'no second volatility definition from trend name');
    });

    test('opportunity detail exposes stored exchange tick and participation without changing levels',()=>{const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},id:99,status:'DETECTED',symbol:'ZECUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:1307.94,stopPrice:1290,targetPrice:1340,features:{exchangeFilters:[{filterType:'PRICE_FILTER',tickSize:'0.01'}],'5m':{volumePaceNormalized:.83},viabilityEvidence:{setup:{ema20Slope15m:1,structureUnambiguous:true}},economicViability:{expectedNetTargetR:1.8}}};const result=detail(op);assert.equal(result.tickSize,'0.01');assert.equal(result.participation,.83);assert.equal(result.tradePlan.entry,1307.94);assert.deepEqual(result.technical.viabilityEvidence,op.features.viabilityEvidence);assert.deepEqual(result.technical.economicViability,op.features.economicViability);});

  },
});
