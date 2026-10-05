const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine'), cfg = require('../src/config');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function fixture() {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const bot = row({ mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', revision: 3, policy: { allocatedCapital: 98 } });
  const positions = [], orders = [], events = [], e = Object.create(Engine.prototype);
  resetModels({ sequelize: { authenticate: async () => {} }, Position: { findAll: async () => positions,
    count: async ({ where }) => positions.filter(p => Array.isArray(where.status) ? where.status.includes(p.status) : where.status === p.status).length },
    Order: { findAll: async () => orders }, ExchangeCredential: { count: async () => 1 } });
  Object.assign(e, { config: async () => bot, stateEpoch: 0, execution: { closing: new Set(), revision: 0 },
    policy: () => ({ scanMinutes: 5, marginMode: 'ISOLATED', watchN: 1 }), validatePolicy: () => {},
    events: { add: async (...args) => events.push(args) }, binance: { exchangeWithBrackets: async () => ({}), submit: noNetwork },
    watchRows: [{ symbol: 'TESTUSDT' }], scan: async () => {}, snapshot: async () => ({ state: bot.state }),
    market: { active: false, connected: false, fresh: () => true, features: () => ({}),
      snapshot: () => ({ state: e.market.connected ? 'CONNECTED' : 'DISCONNECTED', watched: ['TESTUSDT'] }),
      watch: async () => { e.market.active = true; e.market.connected = true; },
      stop: () => { e.market.active = false; e.market.connected = false; } },
    reconcileLiveOnce: async () => { e.lastReconciliation = new Date(); e.liveAccount = { updatedAt: e.lastReconciliation }; return e.liveAccount; },
    liveReadiness: async () => { await e.reconcileLive(); return { ready: true, checks: [{ code: 'ACCOUNT_TRADING', ok: true }, { code: 'RISK_UNLOCKED', ok: true }] }; },
    expireOpportunities: async () => {}, pruneDiagnostics: async () => {},
  });
  const cleanup = () => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); };
  return { e, bot, positions, orders, events, cleanup };
}

test('exact incident: periodic reconciliation overlaps market initialization; one PLAY continues to RUNNING', async () => {
  const f = fixture(), pass = deferred(), reachedWait = deferred(); let pending, start;
  const reconcile = f.e.reconcileLiveOnce;
  f.e.market.watch = async () => {
    f.e.market.connected = true;
    f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); };
    pending = f.e.reconcileLive();
  };
  const wait = f.e.waitForLiveStartReconciliation;
  f.e.waitForLiveStartReconciliation = async function(...args) {
    if (this.liveReconciliationPromise) reachedWait.resolve();
    return wait.apply(this, args);
  };
  try {
    start = f.e.start(true); await reachedWait.promise;
    assert.equal(f.bot.state, 'STARTING'); assert.equal(f.e.startAttempt.phase, 'WAITING_FOR_RECONCILIATION');
    pass.resolve(); await pending; await start;
    assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.e.execution.revision, 0);
    assert.ok(f.events.some(([type]) => type === 'ENGINE_START_RECONCILIATION_WAIT'));
    assert.ok(!f.events.some(([type]) => type === 'ENGINE_DEGRADED'));
  } finally { pass.resolve(); await start?.catch(() => {}); f.cleanup(); }
});

test('immediate PLAY during restart reconciliation and PLAY five seconds later both start safely', async () => {
  for (const immediate of [true, false]) {
    const f = fixture(), pass = deferred(), entered = deferred();
    const reconcile = f.e.reconcileLiveOnce;
    f.e.reconcileLiveOnce = async () => { entered.resolve(); await pass.promise; return reconcile(); };
    const pending = f.e.reconcileLive(); await entered.promise;
    try {
      if (!immediate) { pass.resolve(); await pending; await new Promise(resolve => setTimeout(resolve, 5000)); }
      const start = f.e.start(true);
      if (immediate) { await new Promise(resolve => setImmediate(resolve)); assert.equal(f.e.starting, true); pass.resolve(); }
      await start; assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.e.degradation, null);
      assert.equal(f.e.execution.revision, 0); assert.equal(f.orders.length, 0);
    } finally { pass.resolve(); f.cleanup(); }
  }
});

test('bounded wait before preflight returns a retryable 409 without DEGRADED or clearing the gate', async () => {
  const f = fixture(), pass = deferred(); const reconcile = f.e.reconcileLiveOnce;
  f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); };
  const pending = f.e.reconcileLive();
  f.e.waitForLiveStartReconciliation = function() { return Engine.prototype.waitForLiveStartReconciliation.call(this, 5); };
  try {
    await assert.rejects(f.e.start(true), { code: 'RECONCILIATION_IN_PROGRESS', status: 409 });
    assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.degradation, undefined);
    assert.equal(f.e.execution.reconciling, true); assert.equal(f.e.starting, false);
    assert.equal(f.e.startAttempt.state, 'RETRY_REQUIRED'); assert.equal(f.e.market.connected, false);
    pass.resolve(); await pending; await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
  } finally { pass.resolve(); f.cleanup(); }
});

test('bounded wait after STARTING restores STOPPED, cleans its market and installs no scan timer', async () => {
  const f = fixture(), pass = deferred(); let pending; const reconcile = f.e.reconcileLiveOnce;
  f.e.market.watch = async () => { f.e.market.active = true; f.e.market.connected = true;
    f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); }; pending = f.e.reconcileLive(); };
  f.e.waitForLiveStartReconciliation = function() { return Engine.prototype.waitForLiveStartReconciliation.call(this, 5); };
  try {
    await assert.rejects(f.e.start(true), { code: 'RECONCILIATION_IN_PROGRESS' });
    assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.market.active, false); assert.equal(f.e.scanTimer, undefined);
    assert.ok(!f.events.some(([type]) => type === 'ENGINE_DEGRADED'));
    pass.resolve(); await pending;
  } finally { pass.resolve(); f.cleanup(); }
});

test('maintenance leaves reconciliation ownership with START while still doing other maintenance', async () => {
  const f = fixture(); let reconciles = 0, maintenance = 0;
  f.e.starting = true; f.e.reconcileLive = async () => { reconciles++; };
  f.e.expireOpportunities = async () => { maintenance++; };
  try { await f.e.performMaintenance(); assert.equal(reconciles, 0); assert.equal(maintenance, 1); }
  finally { f.cleanup(); }
});

for (const invariant of ['fill', 'intent', 'review', 'risk', 'lease', 'revision', 'market']) test(`START still refuses a real ${invariant} blocker`, async () => {
  const f = fixture();
  if (invariant === 'fill') f.e.accountingWarnings = [{ valuationStatus: 'FILL_UNKNOWN' }];
  if (invariant === 'intent') f.orders.push({ positionId: 2, kind: 'ENTRY', status: 'SUBMITTING' });
  if (invariant === 'review') f.positions.push({ managedByBot: true, status: 'MANUAL_REVIEW_REQUIRED' });
  if (invariant === 'risk') f.e.liveReadiness = async () => ({ checks: [{ code: 'RISK_UNLOCKED', ok: false }] });
  if (invariant === 'lease') cfg.databaseLeaseReady = false;
  if (invariant === 'revision') f.e.market.watch = async () => { f.e.market.connected = true; f.e.execution.revision++; };
  if (invariant === 'market') f.e.market.fresh = () => false;
  try { await assert.rejects(f.e.start(true)); assert.notEqual(f.bot.state, 'RUNNING'); }
  finally { f.cleanup(); }
});

test('STOP during the final check is never overwritten by a delayed START', async () => {
  const f = fixture(); const preflight = f.e.livePreflight; let calls = 0;
  f.e.livePreflight = async function(...args) { await preflight.apply(this, args);
    if (++calls === 2) await this.setState('STOPPED', 'operator stop'); };
  try { await f.e.start(true); assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.scanTimer, undefined); }
  finally { f.cleanup(); }
});

test('a policy guard that fails after market initialization also restores a clean prior state', async () => {
  const f = fixture(), readiness = f.e.liveReadiness;
  f.e.liveReadiness = async () => {
    const result = await readiness();
    if (f.e.market.connected) result.checks.push({ code: 'RISK_UNLOCKED', ok: false, message: 'Risk locked' });
    return result;
  };
  try {
    await assert.rejects(f.e.start(true), { code: 'LIVE_PREFLIGHT_FAILED', status: 409 });
    assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.degradation, undefined);
    assert.equal(f.e.market.active, false); assert.equal(f.e.scanTimer, undefined);
  } finally { f.cleanup(); }
});
