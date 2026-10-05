const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const Engine=service('engine'),Execution=service('execution'),Binance=service('binance');
const ledger=service('live-execution-state'),cfg=require('../src/config');

function fixture(){
  cfg.liveEnabled=true;cfg.databaseLeaseReady=true;
  const bot=row({mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:{}}),orders=[],positions=[],records=[];
  const engine=Object.create(Engine.prototype);
  resetModels({sequelize:{authenticate:async()=>{}},Order:{findAll:async()=>orders},Position:{findAll:async()=>positions}});
  Object.assign(engine,{config:async()=>bot,events:{add:async(...args)=>records.push(args)},stateEpoch:0,execution:{lock:false,closing:new Set(),revision:1},
    market:{snapshot:()=>({state:'CONNECTED',watched:['TESTUSDT'],retryAfterMs:0}),fresh:()=>true,features:()=>({'5m':{}})},
    scanTimer:1,reconcileTimer:1,lastScan:new Date(),watchRows:[{symbol:'TESTUSDT'}],policy:()=>({scanMinutes:5}),validatePolicy:()=>{},
    financial:async()=>({initialEquity:100}),portfolio:{state:async()=>({state:'NORMAL'})},executionIncidents:[],accountingWarnings:[],
    reconcileLive:async()=>{engine.lastReconciliation=new Date();engine.liveAccount={updatedAt:engine.lastReconciliation};return engine.liveAccount;},
    liveReadiness:async()=>{await engine.reconcileLive();return {checks:[{code:'ACCOUNT_TRADING',ok:true},{code:'RISK_UNLOCKED',ok:true}]};},
  });
  const protectedPosition=()=>row({id:2,symbol:'TESTUSDT',status:'OPEN_PROTECTED',managedByBot:true,remainingQuantity:1,
    thesis:{executionState:{exposure:'PROTECTED',protectionsConfirmed:true,fillConfirmed:true},commissionAccounting:{status:'VALUED'}},
    exchangeSnapshot:{protectionSource:'BINANCE',slOrderId:'sl',tpOrderId:'tp',lastSync:Date.now()+1000}});
  return {engine,bot,orders,positions,records,protectedPosition};
}

test('F/L: fully verified transient LIVE execution resumes once and clears stale health/error',async()=>{
  const f=fixture();f.positions.push(f.protectedPosition());
  await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2],clientOrderId:'BOTV3_2_ENTRY'}));
  assert.equal(f.bot.state,'DEGRADED');assert.equal(f.engine.degradation.autoRecoverable,true);
  await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');
  const health=f.engine.recoveryStatus(f.bot);assert.equal(health.degradedReason,null);assert.equal(health.executionState,'CONFIRMED');assert.equal(health.lastError,null);
  const count=f.records.length;await f.engine.recoverDegraded();assert.equal(f.records.length,count);
});

test('G/M: one unresolved intent blocks recovery despite flat Binance and empty position incidents',async()=>{
  const f=fixture();f.orders.push(row({positionId:2,kind:'SL_REPLACE',status:'SUBMITTING',symbol:'TESTUSDT',clientOrderId:'BOTV3_2_SL_REPLACE'}));
  await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));
  await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');assert.equal(f.engine.degradation.recoveryBlocker,'ORDER_UNCERTAIN');
  const health=f.engine.recoveryStatus(f.bot);assert.equal(health.executionState,'RECONCILIATION_REQUIRED');assert.equal(health.executionIncidents.length,1);
  f.orders[0].status='REJECTED';await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');
});

test('M: every unresolved financial/account/lease/market invariant refuses automatic LIVE recovery',async()=>{
  const changes=[f=>{f.positions.push({...f.protectedPosition(),status:'RECONCILING'});},f=>{f.positions.push({...f.protectedPosition(),status:'OPEN_UNPROTECTED'});},
    f=>{const p=f.protectedPosition();p.thesis.executionState.fillConfirmed=false;f.positions.push(p);},
    f=>{const p=f.protectedPosition();p.exchangeSnapshot.tpOrderId=null;f.positions.push(p);},
    f=>{const p=f.protectedPosition();p.thesis.commissionAccounting.status='FILL_UNKNOWN';f.positions.push(p);},
    f=>{const p=f.protectedPosition();p.thesis.stopReplacement={state:'MANUAL_REVIEW_REQUIRED'};f.positions.push(p);},
    f=>{cfg.databaseLeaseReady=false;},f=>{f.engine.market.fresh=()=>false;},
    f=>{f.engine.liveReadiness=async()=>({checks:[{code:'ACCOUNT_TRADING',ok:false}]});},
    f=>{f.engine.portfolio.state=async()=>({state:'RISK_LOCKED'});},
    f=>{f.orders.push({kind:'ENTRY',status:'PARTIALLY_FILLED',positionId:2});}];
  for(const change of changes){const f=fixture();await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));change(f);await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');}
});

test('verified legacy execution requires manual START and reports resolved reason',async()=>{
  const f=fixture();await f.engine.degrade('EXECUTION_STATE_UNKNOWN','ENGINE','ORDER_UNCERTAIN',false);
  await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');const health=f.engine.recoveryStatus(f.bot);
  assert.equal(health.degradedReason,'EXECUTION_RECONCILED');assert.equal(health.requiresManualStart,true);assert.equal(health.lastError,null);
  assert.equal(health.recoveryState,'RECOVERED_WAITING_FOR_MANUAL_START');
});

test('H: delayed error or recovery callback cannot regress a verified execution or override STOP',async()=>{
  const f=fixture(),error=Object.assign(Error('old timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2],clientOrderId:'BOTV3_2_ENTRY',executionRevision:1});
  await f.engine.fail(error);const old=f.engine.degradation;await f.engine.recoverDegraded();await f.engine.fail(error);assert.equal(f.bot.state,'RUNNING');
  await f.engine.setState('STOPPED','operator stop');await f.engine.setState('RUNNING','old recovery',{reason:'AUTO_RECOVERY',expectedFrom:'DEGRADED',expectedIncident:old});assert.equal(f.bot.state,'STOPPED');
});

test('I: reconciliation holds execution gate through asynchronous snapshots and shares one pass',async()=>{
  const f=fixture();f.engine.execution=new Execution(noNetwork);let release,calls=0;
  const gate=new Promise(resolve=>{release=resolve;});f.engine.reconcileLive=Engine.prototype.reconcileLive;
  f.engine.reconcileLiveOnce=async()=>{calls++;await gate;return 'verified';};
  const first=f.engine.reconcileLive(),second=f.engine.reconcileLive();assert.equal(f.engine.execution.reconciling,true);
  await assert.rejects(f.engine.execution.exclusive(()=>assert.fail('must not mutate old snapshot')),{code:'EXECUTION_LOCKED'});
  release();assert.deepEqual(await Promise.all([first,second]),['verified','verified']);assert.equal(calls,1);assert.equal(f.engine.execution.reconciling,false);
});

test('recovery rejects a mutation completed during financial validation',async()=>{
  const f=fixture();await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));
  f.engine.financial=async()=>{f.engine.execution.revision++;return {};};await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');
});

test('manual START uses the same durable order blocker as recovery',async()=>{
  const f=fixture();f.orders.push({kind:'ENTRY',status:'SUBMITTING',positionId:2});
  await assert.rejects(f.engine.livePreflight(true,{marginMode:'ISOLATED'}),{code:'ORDER_UNCERTAIN'});
});

test('session replay: -4130 is an explicit rejection, never a timeout and never cancels the old STOP',async()=>{
  const records=[],b=new Binance({}, {add:async(...args)=>records.push(args)});let posts=0,reads=0;
  resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};
  b.orderByClientId=async()=>{reads++;return null;};b.get=async()=>({futuresOrder:async()=>{posts++;throw Object.assign(Error('duplicate close-position'),{code:-4130});}});
  await assert.rejects(b.submit({symbol:'PONSUSDT',newClientOrderId:'BOTV3_2_SL_REPLACE',type:'STOP_MARKET',closePosition:true},{id:2,symbol:'PONSUSDT'},'SL'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-4130});
  assert.equal(posts,1);assert.equal(reads,1);assert.equal(records.at(-1)[3].responseStatus,'REJECTED');
});

test('session replay/J: unresolved persisted replacement blocks new ticks and restart',async()=>{
  const p=row({id:2,mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED',symbol:'PONSUSDT',side:'SHORT',quantity:32,remainingQuantity:22,currentStop:.43,thesis:{orderNamespace:'session'},exitState:{}});
  const intents=[row({kind:'SL_REPLACE',status:'SUBMITTING'})];
  resetModels({Position:{findByPk:async()=>p},Order:{findAll:async()=>intents}});
  const b={qPrice:async()=>{throw Error('No new execution permitted');}};
  const e=new Execution(b,{add:async()=>{}});
  for(let i=0;i<10;i++)assert.equal(await e.replaceLiveStop(p,.4231,'BREAK_EVEN'),false);
  assert.equal(await new Execution(b).replaceLiveStop(p,.4231),false);assert.equal(p.currentStop,.43);
});

for(const kind of ['SL','TP'])test(`D/E/J: uncertain ${kind} creation survives restart without another POST`,async()=>{
  let posts=0,known=false;const local=row({id:1,kind,status:'SUBMITTING',clientOrderId:`BOTV3_2_${kind}`});
  resetModels({Order:{findOrCreate:async()=>[local,posts===0]}});
  const remote={orderId:'original',status:'NEW',executedQty:0,clientOrderId:local.clientOrderId};
  const b={orderByClientId:async()=>known?remote:null,submit:async()=>{posts++;throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});},poll:async()=>remote};
  const p={id:2,symbol:'TESTUSDT',quantity:1},params={type:kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',closePosition:true};
  await assert.rejects(new Execution(b).order(p,kind,params),{code:'ORDER_UNCERTAIN'});await assert.rejects(new Execution(b).order(p,kind,params),{code:'ORDER_UNCERTAIN'});
  known=true;await new Execution(b).order(p,kind,params);assert.equal(posts,1);assert.equal(local.exchangeOrderId,'original');
});

test('ledger includes unresolved intents on CLOSED positions and recognizes conditional terminal states',()=>{
  assert.equal(ledger.unresolved({status:'SUBMITTING',kind:'SL_REPLACE'}),true);
  for(const status of ['FINISHED','EXPIRED','REJECTED','NOT_SENT'])assert.equal(ledger.unresolved({status,kind:'SL'}),false);
  assert.equal(ledger.unresolved({status:'PARTIALLY_FILLED',kind:'ENTRY'}),true);
});

test('K: own LIVE partial and STOP management still run during DEGRADED, without evaluating entries',async()=>{
  const f=fixture(),Exit=service('exit'),policy=service('policy').mergePolicy({strategyPolicies:{MEAN_REVERSION:{trailingAtR:0,timeStopHours:0}}});
  f.bot.state='DEGRADED';const p=row({id:2,mode:'LIVE',symbol:'TESTUSDT',managedByBot:true,status:'OPEN_PROTECTED',strategy:'MEAN_REVERSION',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:110,highestPrice:100,lowestPrice:100,initialRiskUsd:20,policySnapshot:policy,thesis:{},exitState:{},openedAt:new Date()});
  let partials=0,stops=0;resetModels({Configuration:{findOne:async()=>f.bot},Position:{findAll:async()=>[p],findByPk:async()=>p}});
  Object.assign(f.engine,{pendingTicks:new Map(),tickBusy:new Set(),universe:{get:()=>null},exits:new Exit({closeLiveFraction:async()=>{partials++;await p.update({partialTaken:true,remainingQuantity:5});},replaceLiveStop:async()=>{stops++;}},f.engine.events)});
  f.engine.market.timeframeFresh=()=>false;f.engine.market.books=new Map();
  await f.engine.onTick('TESTUSDT',{close:103});assert.equal(partials,1);
  p.thesis.commissionAccounting={status:'VALUED'};p.entryFee=0.04;p.policySnapshot.liveFeeEstimatePct=.04;
  await f.engine.onTick('TESTUSDT',{close:103});assert.equal(stops,1);assert.equal(f.bot.state,'DEGRADED');
});

test('new ENTRY, PARTIAL and another STOP are refused while a legacy financial intent is unresolved',async()=>{
  const p=row({id:2,mode:'LIVE',symbol:'PONSUSDT',managedByBot:true,status:'OPEN_PROTECTED',thesis:{},remainingQuantity:22});
  resetModels({Order:{findAll:async()=>[{kind:'SL_REPLACE',status:'SUBMITTING'}]},Position:{findByPk:async()=>p}});
  const e=new Execution(noNetwork);
  await assert.rejects(e.open({strategyEngineVersion:'3.1'}, {}, {},'LIVE',{}),{code:'REJECTED_ENTRY_GUARD'});
  assert.equal(await e.replaceLiveStop(p,.42),false);assert.equal(await e.closeLiveFraction(p,.33),false);
});

test('another CLOSE is refused after an uncertain prior close, including after restart',async()=>{
  resetModels({Position:{findByPk:async()=>({id:2,managedByBot:true})},Order:{findOne:async()=>({kind:'CLOSE',status:'SUBMITTING'})}});
  assert.equal(await new Execution(noNetwork).closeLive({id:2,managedByBot:true}),false);
});

async function requireReconciliation(f, reason = 'RECONCILIATION_REQUIRED', code) {
  await f.engine.setState('RECONCILING', 'fixture mismatch', {
    reason, code, component: 'LIVE_RECONCILIATION', autoRecoverable: true, expectedFrom: 'RUNNING', positionIds: [2],
  });
}

test('incident regression: flat Binance and consistent DB leave RECONCILING automatically exactly once', async () => {
  const f = fixture(); await requireReconciliation(f);
  assert.equal(f.bot.state, 'RECONCILING'); assert.equal(f.engine.degradation.autoRecoverable, true);
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
  assert.equal(f.records.filter(([type]) => type === 'LIVE_RECONCILIATION_RECOVERED').length, 1);
  await f.engine.recoverDegraded();
  assert.equal(f.records.filter(([type]) => type === 'LIVE_RECONCILIATION_RECOVERED').length, 1);
});

test('maintenance actually schedules recovery for RECONCILING after the next verified pass', async () => {
  const f = fixture(); await requireReconciliation(f);
  const db = require('../src/models'); db.ExchangeCredential = { count: async () => 1 };
  f.engine.expireOpportunities = async () => {}; f.engine.pruneDiagnostics = async () => {};
  await f.engine.performMaintenance(); assert.equal(f.bot.state, 'RUNNING');
});

test('manual PLAY and automatic recovery accept the same reconciled financial evidence', async () => {
  const auto = fixture(); await requireReconciliation(auto); await auto.engine.recoverDegraded();
  assert.equal(auto.bot.state, 'RUNNING');
  const manual = fixture(); await requireReconciliation(manual);
  // Legacy incident retained explicit START policy, as in the historical process.
  manual.engine.degradation.autoRecoverable = false; manual.engine.degradation.requiresManualStart = true;
  manual.bot.policy.allocatedCapital = 100;
  require('../src/models').Position.count = async () => 0;
  Object.assign(manual.engine, { binance: { exchangeWithBrackets: async () => ({}) },
    scan: async () => {}, snapshot: async () => manual.bot.toJSON() });
  manual.engine.policy = () => ({ scanMinutes: 5, marginMode: 'ISOLATED', watchN: 1 });
  manual.engine.market.watch = async () => {}; manual.engine.market.connected = true;
  try { await manual.engine.start(true); assert.equal(manual.bot.state, 'RUNNING'); }
  finally { clearInterval(manual.engine.scanTimer); }
});

for (const condition of ['orphan', 'fill', 'intent', 'external']) test(`RECONCILING refuses both PLAY and auto recovery with unresolved ${condition}`, async () => {
  const f = fixture(); await requireReconciliation(f);
  if (condition === 'intent' || condition === 'orphan') f.orders.push(row({ positionId: 2,
    kind: condition === 'intent' ? 'ENTRY' : 'SL_REPLACE', status: 'SUBMITTING', clientOrderId: 'BOTV3_2_PENDING' }));
  if (condition === 'fill') f.engine.accountingWarnings = [{ positionId: 2, valuationStatus: 'FILL_UNKNOWN' }];
  if (condition === 'external') f.engine.liveReadiness = async () => ({ checks: [{ code: 'EXTERNAL_POSITIONS', ok: false }] });
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RECONCILING');
  assert.ok(f.engine.degradation.recoveryBlocker);
  f.engine.policy = () => ({ scanMinutes: 5, marginMode: 'ISOLATED' });
  await assert.rejects(f.engine.livePreflight(true, f.engine.policy()));
  f.orders.length = 0; f.engine.accountingWarnings = [];
  f.engine.liveReadiness = async () => { await f.engine.reconcileLive(); return { checks: [{ code: 'ACCOUNT_TRADING', ok: true }] }; };
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
});

test('manual review escalates RECONCILING to DEGRADED and keeps explicit START policy', async () => {
  const f = fixture(); await requireReconciliation(f);
  f.positions.push({ ...f.protectedPosition(), status: 'MANUAL_REVIEW_REQUIRED' });
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.reason, 'MANUAL_REVIEW_REQUIRED');
  f.positions.length = 0; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.recoveryStatus(f.bot).requiresManualStart, true);
});

test('transient read failure is retryable; financial corruption is never auto authorized', async () => {
  const f = fixture(); await requireReconciliation(f, 'RECONCILIATION_FAILED', 'ETIMEDOUT');
  assert.equal(f.engine.degradation.autoRecoverable, true);
  let failed = true;
  f.engine.reconcileLive = async () => {
    if (failed) throw Object.assign(Error('timeout'), { code: 'ETIMEDOUT' });
    f.engine.lastReconciliation = new Date(); f.engine.liveAccount = { updatedAt: f.engine.lastReconciliation };
    return f.engine.liveAccount;
  };
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RECONCILING');
  assert.equal(f.engine.degradation.recoveryBlocker, 'ETIMEDOUT');
  failed = false; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
  const corrupt = fixture(); await requireReconciliation(corrupt, 'RECONCILIATION_FAILED', 'LIVE_ACCOUNTING_INVALID');
  assert.equal(corrupt.engine.degradation.requiresManualStart, true);
  await corrupt.engine.recoverDegraded(); assert.equal(corrupt.bot.state, 'DEGRADED');
  assert.equal(corrupt.engine.recoveryStatus(corrupt.bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
});

test('restart during reconciliation preserves explicit START requirement and never restores RUNNING', async () => {
  const f = fixture(); f.bot.state = 'RECONCILING';
  require('../src/models').ExchangeCredential = { count: async () => 1 };
  f.engine.restoreCooldowns = async () => {}; f.engine.exits = { restorePaper: () => {} };
  try {
    await f.engine.initialize(); assert.equal(f.bot.state, 'STOPPED');
    await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'STOPPED');
    assert.ok(f.records.some(([type, message]) => type === 'ENGINE_STATE_CHANGED' && message === 'RECONCILING -> STOPPED'));
  } finally { clearInterval(f.engine.reconcileTimer); }
});

test('STOP, lost lease, changed revision and stale market cannot be overridden from RECONCILING', async () => {
  for (const change of [async f => f.engine.setState('STOPPED', 'manual stop'),
    async () => { cfg.databaseLeaseReady = false; }, async f => { f.engine.market.fresh = () => false; },
    async f => { f.engine.financial = async () => { f.engine.execution.revision++; return {}; }; }]) {
    const f = fixture(); await requireReconciliation(f); await change(f);
    await f.engine.recoverDegraded(); assert.notEqual(f.bot.state, 'RUNNING');
  }
});

test('RECONCILING health distinguishes financial confirmation from scanner/recovery gates', async () => {
  const f = fixture(); await requireReconciliation(f); f.engine.lastScan = new Date(0);
  await f.engine.recoverDegraded(); const health = f.engine.recoveryStatus(f.bot);
  assert.equal(health.reconciliation.blocker, 'SCAN_STALE');
  assert.equal(health.reconciliation.state, 'VALIDATING_RECOVERY');
  assert.equal(health.reconciliation.startedAt, f.engine.degradation.since);
});

test('persistent reconciliation becomes explicit DEGRADED and still recovers when its intent resolves', async () => {
  const f = fixture(); await requireReconciliation(f);
  const incident = f.engine.degradation; incident.since = new Date(Date.now()-180000);
  f.orders.push(row({ positionId: 2, kind: 'ENTRY', status: 'SUBMITTING' }));
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation, incident); assert.equal(incident.autoRecoverable, true);
  assert.equal(incident.recoveryBlocker, 'ORDER_UNCERTAIN');
  f.orders[0].status = 'REJECTED'; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
});

for(const [code,source] of [['ER_LOCK_DEADLOCK','DATABASE'],['ETIMEDOUT','SCANNER'],['ENETUNREACH','MAINTENANCE'],['BINANCE_RATE_LIMIT','SCANNER']])
test(`safe ${source}/${code} recovery runs full validation and resumes an authorized session`,async()=>{
  const f=fixture();await f.engine.fail(Object.assign(Error('transient'),{code}),source);
  assert.equal(f.engine.degradation.autoRecoverable,true);f.engine.lastScan=new Date(Date.now()+1);
  await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');assert.equal(f.engine.degradation,null);
});

test('transient fault does not resume when accounting/preflight cannot prove safety',async()=>{
  const f=fixture();await f.engine.fail(Object.assign(Error('deadlock'),{code:'ER_LOCK_DEADLOCK'}),'DATABASE');
  f.engine.liveReadiness=async()=>({checks:[{code:'ACCOUNT_TRADING',ok:false}]});await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');
});

test('auth failure never becomes automatic LIVE recovery',async()=>{
  const f=fixture();await f.engine.fail(Object.assign(Error('key revoked'),{code:'-2015'}),'MAINTENANCE');
  assert.equal(f.engine.degradation.autoRecoverable,false);await f.engine.recoverDegraded();assert.notEqual(f.bot.state,'RUNNING');
});

test('documented transient POST rejection resumes only after full financial validation; auth rejection stays manual',async()=>{
  for(const binanceCode of [-1008,'HTTP_503_SERVICE_UNAVAILABLE',-2015]){
    const f=fixture();await f.engine.fail(Object.assign(Error('rejected'),{code:'BINANCE_ORDER_REJECTED',binanceCode,positionIds:[2]}),'EXECUTION');
    assert.equal(f.engine.degradation.autoRecoverable,binanceCode!==-2015);f.engine.lastScan=new Date(Date.now()+1);
    await f.engine.recoverDegraded();assert.equal(f.bot.state==='RUNNING',binanceCode!==-2015);
  }
});
