const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const Engine = service('engine');
const db = require('../src/models');
const cfg = require('../src/config');
const Activity=service('engine-activity');

function activityFixture(){
 const now=Date.UTC(2026,8,30,10),bot={state:'RUNNING',mode:'PAPER',settlementAsset:'USDT'},policy={maxOpenPositions:4};
 const engine={market:{active:true,fresh:()=>true},watchRows:Array.from({length:8},()=>({})),analysisBusy:new Set(),scanTimer:1,nextScanAt:now+120000};
 const market={state:'CONNECTED'},risk={state:'NORMAL'},projection=new Activity();
 cfg.databaseLeaseReady=true;
 return {now,bot,policy,engine,market,risk,read:(positions=[],at=now)=>projection.read(engine,bot,policy,positions,market,risk,at)};
}
const activityPosition=id=>({id,symbol:'TESTUSDT',mode:'PAPER',settlementAsset:'USDT',managedByBot:true,status:'OPEN_PROTECTED'});

test('engine activity reports real scan stages, consolidated analysis and scheduled waiting',()=>{
 const f=activityFixture();f.engine.scanPromise=Promise.resolve();
 assert.equal(f.read().type,'SCANNING');assert.equal(f.read().message,'Actualizando mercados elegibles');
 f.engine.scanActivity='ACTIVE_WATCH';assert.equal(f.read().message,'Actualizando Active Watch · 8 mercados');
 f.engine.scanPromise=null;f.engine.analysisBusy.add('NEARUSDT');const analyzing=f.read();
 assert.equal(analyzing.type,'ANALYZING');assert.equal(analyzing.symbol,null);assert.match(analyzing.message,/8 mercados/);
 f.engine.analysisBusy.clear();const waiting=f.read();assert.equal(waiting.type,'WAITING_NEXT_SCAN');assert.match(waiting.detail,/~2 min/);
 assert.equal(waiting.nextActionAt,new Date(f.engine.nextScanAt).toISOString());assert.equal(Date.parse(waiting.validUntil)-f.now,15000);
 f.engine.scanTimer=null;assert.equal(f.read().nextActionAt,null);assert.equal(f.read().detail,null);
});
test('rapid opportunity symbols are debounced for three seconds, then only the actual stable symbol is shown',()=>{
 const f=activityFixture();f.engine.decisionBusy=true;
 for(const [index,symbol] of ['BTCUSDT','ETHUSDT','NEARUSDT','PUMPUSDT'].entries()){
  f.engine.evaluatingOpportunity={symbol,since:f.now+index*100};const value=f.read([],f.now+index*100+50);
  assert.equal(value.type,'EVALUATING_OPPORTUNITY');assert.equal(value.symbol,null);assert.equal(value.message,'Evaluando oportunidades');
 }
 const stable=f.read([],f.now+3300);assert.equal(stable.symbol,'PUMPUSDT');assert.equal(stable.message,'Evaluando oportunidad en PUMPUSDT');
 f.engine.decisionBusy=false;assert.equal(f.read([],f.now+3301).type,'WAITING_NEXT_SCAN'); // Ended work is never kept as current.
});
test('position limit immediately overrides scans and evaluations, counting only own active context',()=>{
 const f=activityFixture(),positions=[1,2,3,4].map(activityPosition);f.engine.decisionBusy=true;f.engine.evaluatingOpportunity={symbol:'BTCUSDT',since:f.now-5000};
 assert.equal(f.read([],f.now).type,'EVALUATING_OPPORTUNITY');
 const capped=f.read(positions,f.now+1);assert.equal(capped.type,'POSITION_LIMIT_REACHED');assert.match(capped.detail,/Gestionando 4 posiciones/);assert.doesNotMatch(capped.message,/Evaluando|Analizando/);
 f.engine.scanPromise=Promise.resolve();assert.equal(f.read(positions,f.now+2).type,'POSITION_LIMIT_REACHED');
 const foreign=[{...positions[0],managedByBot:false},{...positions[0],mode:'LIVE'},{...positions[0],settlementAsset:'USDC'},{...positions[0],strategy:'IMPORTED'}];
 assert.equal(f.read(foreign).type,'EVALUATING_OPPORTUNITY');
});
test('PAUSED and STOPPED override current work immediately and management claims require real fresh protected streams',()=>{
 const f=activityFixture(),positions=[activityPosition(1)];f.engine.scanPromise=Promise.resolve();assert.equal(f.read().type,'SCANNING');
 f.bot.state='PAUSED';assert.equal(f.read(positions,f.now+1).type,'PAUSED');assert.match(f.read(positions).detail,/continúan gestionándose/);
 f.engine.market.fresh=()=>false;assert.doesNotMatch(f.read(positions).detail,/continúan gestionándose/);
 f.bot.state='STOPPED';const stopped=f.read([],f.now+2);assert.equal(stopped.type,'STOPPED');assert.match(stopped.detail,/Market Data conectado/);assert.equal(stopped.nextActionAt,null);
 f.market.state='DISCONNECTED';assert.equal(f.read().detail,null);
});
test('DEGRADED, lease loss and reconciliation take immediate priority over normal activity and capacity',()=>{
 const f=activityFixture(),positions=[1,2,3,4].map(activityPosition);f.engine.scanPromise=Promise.resolve();assert.equal(f.read().type,'SCANNING');
 f.bot.state='DEGRADED';assert.equal(f.read(positions,f.now+1).type,'DEGRADED');
 f.bot.state='RECONCILING';assert.equal(f.read(positions,f.now+2).type,'RECONCILING');
 f.bot.state='RUNNING';f.engine.liveReconciliationPromise=Promise.resolve();assert.equal(f.read(positions,f.now+3).type,'RECONCILING');
 f.engine.liveReconciliationPromise=null;f.market.state='STALE';assert.equal(f.read(positions,f.now+4).type,'DEGRADED');
 f.market.state='CONNECTED';cfg.databaseLeaseReady=false;
 try{assert.equal(f.read(positions,f.now+5).type,'DEGRADED');}finally{cfg.databaseLeaseReady=true;}
});
test('blocked risk never presents normal entry analysis, and protected management is projected separately',()=>{
 const f=activityFixture();f.engine.scanPromise=Promise.resolve();f.risk.state='RISK_LOCKED';f.risk.reason='Límite diario alcanzado';
 const locked=f.read();assert.equal(locked.type,'RISK_LOCKED');assert.equal(locked.detail,'Límite diario alcanzado');
 f.risk.state='NORMAL';f.engine.scanPromise=null;assert.equal(f.read([activityPosition(1)]).type,'MANAGING_POSITIONS');
});

function fixture() {
  cfg.databaseLeaseReady = true;
  const bot = row({ state: 'RUNNING', mode: 'PAPER', settlementAsset: 'USDT', onboardingCompleted: true, policy: {} });
  const records = [];
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, {
    config: async () => bot, events: { add: async (...args) => records.push(args) },
    market: { snapshot: () => ({ state: 'CONNECTED', watched: ['TESTUSDT'], retryAfterMs: 0 }), fresh: () => true, features: () => ({ '5m': {} }) },
    scanTimer: 1, reconcileTimer: 1, lastScan: new Date(), watchRows: [{ symbol: 'TESTUSDT' }],
    execution: { lock: false, closing: new Set() },
    policy: () => ({ scanMinutes: 5 }), validatePolicy: () => {},
    financial: async () => ({ initialEquity: 100 }), portfolio: { state: async () => ({ state: 'NORMAL' }) },
    stateEpoch: 0, degradation: null, marketDegradePromise: Promise.resolve(),
    recoveryBusy: false, marketRecoveryBusy: false,
  });
  resetModels({ sequelize: { authenticate: async () => {} }, Position: { findAll: async () => [] } });
  return { engine, bot, records };
}

test('WS stale recovers automatically, with deduplicated transitions and no stale callback regression', async () => {
  const { engine, bot, records } = fixture();
  let state = 'STALE';
  engine.market.snapshot = () => ({ state, watched: ['TESTUSDT'], retryAfterMs: 0 });
  engine.strategies = { invalidate: () => {} };
  engine.onMarketStatus('STALE', 'TESTUSDT');
  await engine.marketDegradePromise;
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.recoveryStatus(bot).degradedReason, 'MARKET_WS_STALE');
  state = 'CONNECTED';
  await engine.recoverMarket();
  assert.equal(bot.state, 'RUNNING');
  assert.equal(engine.recoveryStatus(bot).degradedReason, null);
  engine.onMarketStatus('RECONNECTING', 'old callback');
  await engine.marketDegradePromise;
  assert.equal(bot.state, 'RUNNING');
  assert.equal(records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 2);
});

test('temporary DB deadlock recovers; unknown engine failure waits for manual START', async () => {
  const { engine, bot } = fixture();
  await engine.fail(Object.assign(Error('Deadlock found when trying to get lock; try restarting transaction'), { code: 'ER_LOCK_DEADLOCK' }));
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.degradation.autoRecoverable, true);
  await engine.recoverDegraded();
  assert.equal(bot.state, 'RUNNING');
  await engine.fail(Object.assign(Error('uncertain execution'), { code: 'UNCERTAIN_ORDER' }));
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.recoveryStatus(bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
});

test('lease loss blocks recovery after reacquisition and reports the manual policy', async () => {
  const { engine, bot, records } = fixture();
  cfg.databaseLeaseReady = false;
  await engine.onLeaseChange(false, 'ECONNRESET');
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.recoveryStatus(bot).leaseStatus, 'LOST');
  cfg.databaseLeaseReady = true;
  await engine.onLeaseChange(true, 'DATABASE_LEASE_ACQUIRED');
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.recoveryStatus(bot).manualStartReason, 'LEASE_LOST');
  assert.equal(engine.recoveryStatus(bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
  assert.equal(records.filter(([type]) => type === 'ENGINE_RECOVERED_WAITING_FOR_MANUAL_START').length, 1);
});

test('lease loss overrides an existing auto-recoverable degradation', async () => {
  const { engine, bot } = fixture();
  await engine.degrade('MARKET_WS_STALE', 'MARKET_WS', null, true);
  cfg.databaseLeaseReady = false;
  await engine.onLeaseChange(false, 'ECONNRESET');
  cfg.databaseLeaseReady = true;
  await engine.onLeaseChange(true, 'DATABASE_LEASE_ACQUIRED');
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  assert.equal(engine.recoveryStatus(bot).manualStartReason, 'LEASE_LOST');
});

test('queued old recovery cannot undo an explicit STOP', async () => {
  const { engine, bot } = fixture();
  await engine.degrade('MARKET_WS_STALE', 'MARKET_WS', null, true);
  const old = engine.degradation;
  await engine.setState('STOPPED', 'operator stop');
  await engine.setState('RUNNING', 'old callback', { expectedFrom: 'DEGRADED', expectedIncident: old });
  assert.equal(bot.state, 'STOPPED');
});

test('uncertain position and stale scanner prevent automatic recovery', async () => {
  const { engine, bot } = fixture();
  await engine.degrade('TRANSIENT_DATABASE_ERROR', 'DATABASE', 'ER_LOCK_DEADLOCK', true);
  db.Position.findAll = async () => [{ managedByBot: true, status: 'RECONCILING' }];
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  db.Position.findAll = async () => [];
  engine.lastScan = new Date(0);
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
});

test('DEGRADED ticks manage open positions but do not evaluate entries', async () => {
  const { engine, bot } = fixture();
  bot.state = 'DEGRADED';
  let exits = 0;
  Object.assign(engine, {
    pendingTicks: new Map(), tickBusy: new Set(), exits: { onPrice: async () => { exits++; } },
    shadow: { onPrice: async () => {} }, universe: { get: () => null },
  });
  engine.market.timeframeFresh = () => false;
  engine.market.books = new Map();
  await engine.onTick('TESTUSDT', { close: 100 });
  assert.equal(exits, 1);
  assert.equal(engine.tickBusy.size, 0);
});

test('temporary public REST scanner failure waits for a successful new scan', async () => {
  const { engine, bot } = fixture();
  await engine.fail(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' }), 'SCANNER');
  assert.equal(engine.degradation.reason, 'PUBLIC_REST_UNAVAILABLE');
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  engine.lastScan = new Date(Date.now() + 1);
  await engine.recoverDegraded();
  assert.equal(bot.state, 'RUNNING');
});

test('temporary DB failure remains degraded while lease or market is unavailable', async () => {
  const { engine, bot } = fixture();
  await engine.fail(Object.assign(Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }));
  cfg.databaseLeaseReady = false;
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
  cfg.databaseLeaseReady = true;
  engine.market.snapshot = () => ({ state: 'STALE', watched: ['TESTUSDT'], retryAfterMs: 10 });
  await engine.recoverDegraded();
  assert.equal(bot.state, 'DEGRADED');
});

test('manual START after lease recovery reaches RUNNING without duplicate scan timer', async () => {
  const { engine, bot, records } = fixture();
  await engine.degrade('LEASE_LOST', 'DATABASE_LEASE', 'ECONNRESET', false);
  engine.degradation.infrastructureRecovered = true;
  let scans = 0, watches = 0;
  Object.assign(engine, {
    scan: async () => { scans++; }, watchRows: [{ symbol: 'TESTUSDT' }],
    market: { connected: true, fresh: () => true, features: () => ({ '5m': {} }), watch: async () => { watches++; } },
    telegram: { send: async () => {} }, universe: { rows: [] }, shadow: { open: new Map() },
    snapshot: async () => ({ state: bot.state }),
  });
  engine.scanTimer = setInterval(() => {}, 100000);
  const oldTimer = engine.scanTimer;
  try {
    const result = await engine.start();
    assert.equal(result.state, 'RUNNING');
    assert.equal(bot.state, 'RUNNING');
    assert.equal(scans, 1);
    assert.equal(watches, 1);
    assert.notEqual(engine.scanTimer, oldTimer);
    assert.equal(records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 3);
  } finally { clearInterval(oldTimer); clearInterval(engine.scanTimer); }
});

test('MarketService watch keeps one socket and one watchdog for the same symbols', async () => {
  const Market = service('market');
  let sockets = 0;
  const market = new Market({ candlesWs: () => { sockets++; return () => {}; } }, () => {}, () => {});
  market.hydrate = async symbol => { market.books.set(symbol, {}); market.frameUpdated.set(symbol, {}); };
  try {
    await market.watch(['TESTUSDT']);
    const watchdog = market.watchdog;
    await market.watch(['TESTUSDT']);
    assert.equal(sockets, 1);
    assert.equal(market.streams.size, 1);
    assert.equal(market.watchdog, watchdog);
  } finally { market.stop(); }
});

test('watchdog degrades when a required HTF is stale despite fresh 5m ticks', async () => {
  const Market = service('market');
  const statuses = [];
  const market = new Market({}, () => {}, (state, reason) => statuses.push([state, reason]));
  market.active = true;
  market.streams.set('TESTUSDT', () => {});
  market.last.set('TESTUSDT', Date.now());
  market.frameUpdated.set('TESTUSDT', { '5m': Date.now(), '15m': 0, '1h': Date.now(), '4h': Date.now() });
  market.reconnect = async () => {};
  await market.check();
  assert.deepEqual(statuses, [['STALE', 'TESTUSDT']]);
});

test('restart restores each persisted open PAPER position once and keeps one maintenance timer', async () => {
  const { engine, bot, records } = fixture();
  bot.state = 'DEGRADED';
  const positions = [1, 2, 3].map(id => ({ id, symbol: `P${id}USDT` }));
  db.Position.findAll = async () => positions;
  let watched = [];
  engine.shadow = { load: async () => {}, open: new Map() };
  engine.restoreCooldowns = async () => {};
  engine.binance = { exchange: async () => ({}) };
  engine.market.watch = async symbols => { watched = symbols; };
  try {
    await engine.initialize();
    const firstTimer = engine.reconcileTimer;
    await engine.initialize();
    assert.deepEqual(watched, ['P1USDT', 'P2USDT', 'P3USDT']);
    assert.equal(bot.state, 'STOPPED');
    assert.notEqual(engine.reconcileTimer, firstTimer);
    assert.equal(records.filter(([type]) => type === 'PAPER_RECOVERED').length, 2);
  } finally { clearInterval(engine.reconcileTimer); }
});
