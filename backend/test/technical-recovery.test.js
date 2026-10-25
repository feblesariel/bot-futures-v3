const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, currentPolicy } = require('./helpers');
const Engine = service('engine');
const cfg = require('../src/config');
const symbols = Array.from({ length: 100 }, (_, i) => 'S' + i + 'USDT');

// Real engine transitions and recovery; DB, exchange and financial state are isolated.
function fixture(mode = 'PAPER', locked = true) {
  cfg.databaseLeaseReady = true; cfg.liveEnabled = true;
  const bot = row.configuration({ state: 'RUNNING', mode, settlementAsset: 'USDT', policy: currentPolicy(), paperGeneration: 1 });
  const risk = { state: locked ? 'RISK_LOCKED' : 'NORMAL', riskLockReason: locked ? 'DAILY_LOSS' : null,
    reason: locked ? 'Límite diario alcanzado.' : '' };
  const financial = { dailyLocked: locked, dailyStartEquity: 10000, initialEquity: 10000, lastEquity: 9689.84782766 };
  const flags = { globalFresh: true, stale: new Set(), dbBlocked: false, pendingStreams: false };
  const records = [], positions = [], managed = [];
  const engine = Object.create(Engine.prototype);
  resetModels({ sequelize: { authenticate: async () => {} },
    Position: { findAll: async () => positions, count: async () => positions.length },
    Order: { findAll: async () => [] }, Event: { findOne: async () => null }, Opportunity: { findAll: async () => [] } });
  Object.assign(engine, {
    config: async () => bot, policy: () => bot.policy, validatePolicy() {},
    events: { add: async (...args) => records.push(args) },
    financial: async () => financial,
    portfolio: Object.assign(new (service('portfolio').PortfolioRiskEngine)(), { state: async () => risk }),
    databasePersistence: () => ({ blocked: flags.dbBlocked, snapshot: () => ({ blockNewEntries: flags.dbBlocked }) }),
    market: {
      snapshot: () => ({ state: flags.globalFresh ? flags.stale.size ? 'PARTIAL' : 'CONNECTED' : 'STALE',
        watched: symbols, globalFresh: flags.globalFresh, allSymbolsFresh: flags.globalFresh && !flags.stale.size && !flags.pendingStreams }),
      fresh: s => !flags.stale.has(s), features: () => ({ '5m': {} }), timeframeFresh: () => true,
      lock: false, stop() {},
    },
    execution: { revision: 1, lock: false, closing: new Set(), open: async () => assert.fail('Entry execution forbidden') },
    exits: { onPrice: async (...args) => managed.push(args), restorePaper() {}, trackPosition() {} },
    scanTimer: 1, reconcileTimer: 1, lastScan: new Date(), watchRows: symbols.map(symbol => ({ symbol })),
    stateEpoch: 0, degradation: null, marketDegradePromise: Promise.resolve(),
    strategies: { invalidate() {} }, observePendingReset() {},
    pendingTicks: new Map(), tickBusy: new Set(), universe: { get: () => ({}) },
    reconcileLive: async () => { engine.lastReconciliation = new Date(); engine.liveAccount = { updatedAt: engine.lastReconciliation }; return engine.liveAccount; },
    liveReadiness: async () => ({ checks: [{ code: 'ACCOUNT_TRADING', ok: true }, { code: 'RISK_UNLOCKED', ok: risk.state !== 'RISK_LOCKED' }] }),
  });
  async function outage() {
    flags.globalFresh = false;
    engine.onMarketStatus('GLOBAL_MARKET_STALE', 'HEALTHY_QUORUM_LOST');
    await engine.marketDegradePromise;
    assert.equal(bot.state, 'DEGRADED');
    flags.globalFresh = true;
  }
  return { engine, bot, risk, financial, flags, records, positions, managed, outage };
}

for(const mode of ['PAPER','LIVE'])test(mode+': exhausted public ECONNABORTED recovers only after a new scan and safe gates, without START or duplicate transitions',async()=>{
 const f=fixture(mode,false),error=Object.assign(Error('public HTTP timeout'),{code:'ECONNABORTED'});
 await f.engine.fail(error,'SCANNER');
 assert.equal(f.bot.state,'DEGRADED');assert.equal(f.engine.degradation.reason,'PUBLIC_REST_UNAVAILABLE');
 assert.equal(f.engine.degradation.autoRecoverable,true);
 f.engine.lastScan=new Date(Date.now()-60000);
 await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED','old fresh streams do not prove REST recovery');
 f.engine.lastScan=new Date(Date.now()+1);f.flags.stale.add(symbols[0]);
 await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');
 f.flags.stale.clear();f.engine.liveRecoveryBlocker=()=>null;
 await Promise.all([f.engine.recoverDegraded(),f.engine.recoverDegraded()]);
 await f.engine.recoverDegraded();
 assert.equal(f.bot.state,'RUNNING');
 assert.equal(f.records.filter(([t,,,m])=>t==='ENGINE_STATE_CHANGED'&&m.reason==='AUTO_RECOVERY').length,1);
 assert.equal(f.engine.execution.lock,false);
});

test('manual STOP during an exhausted public timeout forbids automatic resumption',async()=>{
 const f=fixture('PAPER',false);
 await f.engine.fail(Object.assign(Error('timeout'),{code:'ECONNABORTED'}),'SCANNER');
 await f.engine.setState('STOPPED','manual STOP');
 f.engine.lastScan=new Date(Date.now()+1);await f.engine.recoverDegraded();
 assert.equal(f.bot.state,'STOPPED');assert.equal(f.engine.degradation,null);
 assert.equal(f.records.some(([t,,,m])=>t==='ENGINE_STATE_CHANGED'&&m.reason==='AUTO_RECOVERY'),false);
});

for (const mode of ['PAPER', 'LIVE']) for (const locked of [false, true])
  test(mode + ': WS recovery resolves infrastructure independently of financial entry permission: locked=' + locked, async () => {
    const f = fixture(mode, locked), before = JSON.stringify({ risk: f.risk, financial: f.financial });
    await f.outage();
    await Promise.all([f.engine.recoverMarket(), f.engine.recoverMarket(), f.engine.recoverDegraded()]);
    assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.engine.degradation, null);
    assert.equal(f.engine.marketRecoveryPending, false);
    const status = f.engine.recoveryStatus(f.bot);
    assert.equal(status.infrastructureRecovered, true); assert.equal(status.recoveryState, null);
    assert.equal(status.recoveryBlocker, null); assert.equal(status.degradedReason, null);
    assert.equal(JSON.stringify({ risk: f.risk, financial: f.financial }), before);
    const recovered = f.records.filter(([type, , , m]) => type === 'ENGINE_STATE_CHANGED' && m.to === 'RUNNING');
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0][3].entryRisk.blockNewEntries, locked);
    assert.equal(recovered[0][3].entryRisk.riskLockReason, locked ? 'DAILY_LOSS' : null);
    if (locked) {
      const rejected = f.engine.portfolio.plan({ symbol: symbols[0], direction: 'LONG', entryReference: 100,
        stopPrice: 95, referenceTarget: 110 }, f.bot.policy, f.risk, [], new Map(), { mode });
      assert.equal(rejected.accepted, false); assert.equal(rejected.reason, 'RISK_LOCKED');
      await assert.rejects(f.engine.start(true), { code: 'RISK_LOCKED', status: 409 });
      if (mode === 'LIVE') await assert.rejects(f.engine.livePreflight(true, f.bot.policy),
        error => error.code === 'LIVE_PREFLIGHT_FAILED' && error.details.checks.some(check => check.code === 'RISK_UNLOCKED' && !check.ok));
    }
    const count = f.records.length;
    await f.engine.recoverDegraded();
    f.engine.onMarketStatus('RECONNECTING', 'delayed old callback');
    await f.engine.marketDegradePromise;
    assert.equal(f.bot.state, 'RUNNING');
    assert.equal(f.records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 2);
    assert.ok(f.records.length >= count);
  });

for (const fault of ['persistence', 'ownership', 'mysql', 'partial-market', 'streams', 'unprotected-position'])
  test('DAILY_LOSS does not mask an unresolved technical condition: ' + fault, async () => {
    const f = fixture(); await f.outage();
    if (fault === 'persistence') f.flags.dbBlocked = true;
    if (fault === 'ownership') cfg.databaseLeaseReady = false;
    if (fault === 'mysql') require('../src/models').sequelize.authenticate = async () => { throw Error('MySQL unavailable'); };
    if (fault === 'partial-market') f.flags.stale.add(symbols[99]);
    if (fault === 'streams') f.flags.pendingStreams = true;
    if (fault === 'unprotected-position') f.positions.push({ symbol: symbols[0], managedByBot: true, status: 'OPEN_UNPROTECTED' });
    try {
      await f.engine.recoverDegraded();
      assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.infrastructureRecovered, false);
      assert.equal(f.records.some(([type, , , m]) => type === 'ENGINE_STATE_CHANGED' && m.to === 'RUNNING'), false);
      assert.equal(f.risk.state, 'RISK_LOCKED');
    } finally { cfg.databaseLeaseReady = true; }
  });

for (const mode of ['PAPER', 'LIVE']) test(mode + ': management of a protected existing position precedes the entry gate during DEGRADED and DAILY_LOSS', async () => {
  const f = fixture(mode), p = { id: 1, symbol: symbols[0], managedByBot: true, status: 'OPEN_PROTECTED',
    remainingQuantity: 1, stopPrice: 95, targetPrice: 110, exitState: { partialTaken: false },
    thesis: { executionState: { exposure: 'PROTECTED', protectionsConfirmed: true, fillConfirmed: true }, commissionAccounting: { status: 'VALUED' } },
    exchangeSnapshot: { protectionSource: 'BINANCE', slOrderId: 'sl', tpOrderId: 'tp', lastSync: Date.now() + 1000 } };
  f.positions.push(p); const before = JSON.stringify(p);
  await f.outage();
  await f.engine.processTick(p.symbol, { close: 100 });
  assert.equal(f.managed.length, 1); assert.equal(f.managed[0][0], p.symbol);
  await f.engine.recoverDegraded();
  assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.risk.state, 'RISK_LOCKED');
  assert.equal(JSON.stringify(p), before);
});

test('ignoring the Risk entry gate never bypasses another failed LIVE preflight check', async () => {
  const f = fixture('LIVE'); await f.outage();
  f.engine.liveReadiness = async () => ({ checks: [{ code: 'RISK_UNLOCKED', ok: false }, { code: 'ACCOUNT_TRADING', ok: false }] });
  await f.engine.recoverDegraded();
  assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.recoveryBlocker, 'ACCOUNT_TRADING');
  assert.equal(f.engine.degradation.infrastructureRecovered, false);
});

test('START during technical recovery is rejected without mutation or a duplicate incident', async () => {
  const f = fixture(); await f.outage(); const count = f.records.length;
  await assert.rejects(f.engine.start(), error => error.code === 'AUTO_RECOVERY_PENDING' &&
    error.status === 409 && /técnica pendiente/.test(error.message) && /bloqueos financieros/.test(error.message));
  assert.equal(f.records.length, count); assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.financial.dailyLocked, true);
});

test('scanner wait during recovery is transient, rejects PLAY safely, and preserves DAILY_LOSS',async()=>{
  const f=fixture();await f.outage();let release;
  const before=JSON.stringify(f.risk),gate=new Promise(resolve=>{release=resolve;});
  f.engine.performScan=async()=>{await gate;f.engine.lastScan=new Date();return {analyzed:100};};
  const scanning=f.engine.scan();
  try{
    await f.engine.recoverDegraded();
    assert.equal(f.engine.degradation.recoveryBlocker,'SCANNER_BUSY');assert.equal(f.bot.state,'DEGRADED');
    const count=f.records.length;await assert.rejects(f.engine.start(),{code:'AUTO_RECOVERY_PENDING'});
    assert.equal(f.records.length,count,'PLAY cannot create another incident');
  }finally{release();await scanning;}
  assert.equal(f.engine.scanPromise,null);await f.engine.recoverDegraded();
  assert.equal(f.bot.state,'RUNNING');assert.equal(f.engine.degradation,null);assert.equal(JSON.stringify(f.risk),before);
});

test('START joins an already running scan, serializes concurrent PLAY and completes after the scan',async t=>{
  const f=fixture('PAPER',false);f.bot.state='STOPPED';f.engine.scanTimer=null;let release,calls=0;
  t.after(()=>clearInterval(f.engine.scanTimer));
  const gate=new Promise(resolve=>{release=resolve;});
  Object.assign(f.engine,{binance:{},snapshot:async()=>({state:f.bot.state}),
    performScan:async()=>{calls++;await gate;f.engine.lastScan=new Date();return {analyzed:100};}});
  f.engine.market.watch=async()=>{};
  const scanning=f.engine.scan(),starting=f.engine.start();
  try{
    for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,1);assert.equal(f.bot.state,'STARTING');assert.ok(f.engine.startPromise);
    await assert.rejects(f.engine.start(),{code:'ENGINE_BUSY'});
  }finally{release();await scanning;}
  assert.equal((await starting).state,'RUNNING');assert.equal(calls,1);
  assert.equal(f.engine.scanPromise,null);assert.equal(f.engine.startPromise,null);assert.equal(f.engine.starting,false);
});

test('manual restart authorization is preserved while infrastructure recovery ignores DAILY_LOSS', async () => {
  const f = fixture();
  await f.engine.degrade('LEASE_LOST', 'DATABASE_LEASE', null, false);
  await f.engine.recoverDegraded(); await f.engine.recoverDegraded();
  assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.infrastructureRecovered, true);
  assert.equal(f.engine.recoveryStatus(f.bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
  assert.equal(f.records.filter(([type]) => type === 'ENGINE_RECOVERED_WAITING_FOR_MANUAL_START').length, 1);
  await assert.rejects(f.engine.start(), { code: 'RISK_LOCKED' });
});

test('an actual STOP or persistence failure while validation awaits cannot publish false recovery', async () => {
  for (const stop of [false, true]) {
    const f = fixture(); await f.outage(); let release;
    f.engine.financial = () => new Promise(resolve => { release = resolve; });
    const recovering = f.engine.recoverDegraded();
    while (!release) await new Promise(resolve => setImmediate(resolve));
    if (stop) await f.engine.setState('STOPPED', 'manual STOP'); else f.flags.dbBlocked = true;
    release(f.financial); await recovering;
    assert.equal(f.bot.state, stop ? 'STOPPED' : 'DEGRADED');
    assert.equal(f.records.some(([type, , , m]) => type === 'ENGINE_STATE_CHANGED' && m.reason === 'AUTO_RECOVERY'), false);
  }
});

test('a lock acquired while PAPER START prepares market prevents the RUNNING commit', async () => {
  const f = fixture('PAPER', false); f.bot.state = 'STOPPED';
  Object.assign(f.engine, { scan: async () => {}, snapshot: async () => f.bot,
    marketSubscriptionSymbols: async () => symbols, trackShutdownJob: task => task,
    binance: {}, market: { ...f.engine.market, active: false, watch: async () => {
      f.risk.state = 'RISK_LOCKED'; f.risk.riskLockReason = 'DAILY_LOSS';
    } } });
  await assert.rejects(f.engine.start(), { code: 'RISK_LOCKED' });
  assert.equal(f.bot.state, 'STOPPED');
  assert.equal(f.records.some(([type, , , m]) => type === 'ENGINE_STATE_CHANGED' && m.to === 'RUNNING'), false);
});

test('global events use the whole quorum even when a single-symbol callback detects loss or recovery', () => {
  const events = [], fresh = new Set(symbols.slice(0, 51));
  const market = new (service('market'))({}, () => {}, (...args) => events.push(args));
  market.active = true; market.connected = true; market.desiredSymbols = new Set(symbols);
  market.diagnose = symbol => ({ symbol, fresh: fresh.has(symbol), reportable: true, cause: 'TRANSPORT',
    timeframes: ['5m'], timeframeAges: {}, lastValidDataAt: Date.now() });
  market.observe();
  fresh.delete(symbols[0]); market.observe(symbols[0]);
  const lost = events.find(([state]) => state === 'GLOBAL_MARKET_STALE');
  assert.equal(lost[3].total, 100); assert.equal(lost[3].freshCount, 50); assert.equal(lost[3].symbols.length, 50);
  fresh.add(symbols[0]); market.observe(symbols[0]); market.observe(symbols[0]);
  const recovered = events.filter(([state]) => state === 'CONNECTED');
  assert.equal(recovered.length, 1); assert.equal(recovered[0][3].total, 100); assert.equal(recovered[0][3].freshCount, 51);
  assert.equal(recovered[0][3].classification, 'PARTIAL_MARKET_STALE');
  assert.equal(market.incidents.has(symbols[0]), false);
});

for (const recovered of [false, true]) test('isolated process restart preserves durable Risk/accounting and requires manual START; recovered=' + recovered, () => {
  const { spawnSync } = require('node:child_process'), path = require('node:path');
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const common = `const assert=require('node:assert/strict');
    const {service,resetModels,row,currentPolicy}=require(${JSON.stringify(path.resolve(__dirname, 'helpers'))});
    const Engine=service('engine'),cfg=require(${JSON.stringify(path.resolve(__dirname, '../src/config'))});
    const symbols=${JSON.stringify(symbols)};
    ${fixture.toString()}
    const input=JSON.parse(require('node:fs').readFileSync(0,'utf8'));`;
  const produce = spawnSync(process.execPath, ['-e', common + `
    (async()=>{const f=fixture();await f.outage();if(input.recovered)await f.engine.recoverDegraded();
      process.stdout.write(JSON.stringify({bot:f.bot.toJSON(),risk:f.risk,financial:f.financial,
        history:[{id:15,status:'CLOSED',remainingQuantity:0,netPnl:-31.956402176736}],records:f.records}));
    })().catch(e=>{console.error(e);process.exitCode=1});`], {
    env, windowsHide: true, encoding: 'utf8', timeout: 10000, input: JSON.stringify({ recovered }) });
  assert.equal(produce.status, 0, produce.stderr);
  const durable = JSON.parse(produce.stdout);
  const consume = spawnSync(process.execPath, ['-e', common + `
    (async()=>{const f=fixture();Object.assign(f.bot,input.bot);Object.assign(f.risk,input.risk);Object.assign(f.financial,input.financial);
      Object.assign(f.engine,{restoreDatabasePersistence:async()=>{},restoreCooldowns:async()=>{},
        marketSubscriptionSymbols:async()=>[],binance:{},watchRows:[]});
      try{await f.engine.initialize();assert.equal(f.bot.state,'STOPPED');
        await assert.rejects(f.engine.start(),{code:'RISK_LOCKED'});
        assert.equal(f.risk.riskLockReason,'DAILY_LOSS');assert.equal(f.financial.dailyLocked,true);
        assert.deepEqual(f.financial,input.financial);assert.equal(f.bot.paperGeneration,input.bot.paperGeneration);
        assert.equal(f.records.some(([type,,,m])=>type==='ENGINE_STATE_CHANGED'&&m.to==='RUNNING'),false);
        process.stdout.write(JSON.stringify({history:input.history,risk:f.risk,financial:f.financial,state:f.bot.state}));
      }finally{clearInterval(f.engine.reconcileTimer);}
    })().catch(e=>{console.error(e);process.exitCode=1});`], {
    env, windowsHide: true, encoding: 'utf8', timeout: 10000, input: produce.stdout });
  assert.equal(consume.status, 0, consume.stderr);
  const restored = JSON.parse(consume.stdout);
  assert.deepEqual(restored.history, durable.history); assert.deepEqual(restored.risk, durable.risk);
  assert.deepEqual(restored.financial, durable.financial); assert.equal(restored.state, 'STOPPED');
});
