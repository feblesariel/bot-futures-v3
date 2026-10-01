const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine');
const Market = service('market');
const db = require('../src/models');
const cfg = require('../src/config');

function fixture(mode = 'LIVE') {
  Object.assign(cfg, { databaseLeaseReady: true, liveEnabled: true, recycleMs: 0 });
  const bot = row({ state: 'RUNNING', mode, settlementAsset: 'USDT' });
  const records = [];
  let state = 'CONNECTED', positions = [], unresolvedOrders = 0, reconciliations = 0;
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, {
    config: async () => bot, binance: noNetwork,
    events: { add: async (...args) => records.push(args) }, strategies: { invalidate() {} },
    market: { snapshot: () => ({ state, watched: ['TESTUSDT'], retryAfterMs: 0 }), fresh: () => true, features: () => ({}) },
    scanTimer: 1, reconcileTimer: 2, lastScan: new Date(), watchRows: [{ symbol: 'TESTUSDT' }],
    execution: { lock: false, closing: new Set() }, policy: () => ({ scanMinutes: 5 }), validatePolicy() {},
    financial: async () => ({}), portfolio: { state: async () => ({ state: 'NORMAL' }) },
    stateEpoch: 0, degradation: null, marketDegradePromise: Promise.resolve(),
    recoveryBusy: false, marketRecoveryBusy: false, accountingWarnings: [], executionIncidents: [],
    reconcileLive: async () => {
      reconciliations++;
      engine.lastReconciliation = new Date();
      engine.lastMismatchEventAt = null;
      engine.liveAccount = { updatedAt: engine.lastReconciliation };
      return engine.liveAccount;
    },
  });
  resetModels({ sequelize: { authenticate: async () => {} },
    Position: { findAll: async () => positions }, Order: { count: async () => unresolvedOrders } });
  return { bot, engine, records, setPositions: p => { positions = p; },
    setOrders: n => { unresolvedOrders = n; }, reconciliations: () => reconciliations,
    async stale() { state = 'STALE'; engine.onMarketStatus('STALE', 'TESTUSDT'); await engine.marketDegradePromise; },
    async fresh() { state = 'CONNECTED'; await engine.recoverMarket(); },
  };
}

const protectedPosition = () => ({ id: 1, symbol: 'TESTUSDT', managedByBot: true, status: 'OPEN_PROTECTED',
  remainingQuantity: 1, exchangeSnapshot: { protectionSource: 'BINANCE', slOrderId: 'sl', tpOrderId: 'tp', lastSync: Date.now() + 1000 },
  thesis: { executionState: { exposure: 'PROTECTED', protectionsConfirmed: true, fillConfirmed: true },
    commissionAccounting: { status: 'VALUED' } } });

test('LIVE stale resumes only after a new safe reconciliation and clears recovery flags', async () => {
  const f = fixture(); f.setPositions([protectedPosition()]);
  await f.stale();
  assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.recoveryStatus(f.bot).recoveryState, 'AUTO_RECOVERY_PENDING');
  assert.equal(f.engine.recoveryStatus(f.bot).requiresManualStart, false);
  await f.fresh();
  assert.equal(f.reconciliations(), 1);
  assert.equal(f.bot.state, 'RUNNING');
  const health = f.engine.recoveryStatus(f.bot);
  assert.equal(health.degradedReason, null); assert.equal(health.recoveryPending, false);
  assert.equal(health.infrastructureRecovered, true); assert.equal(health.requiresManualStart, false);
  assert.equal(f.engine.marketRecoveryPending, false); assert.equal(f.engine.recoveryBusy, false);
});

test('LIVE recovery uses the production reconciliation with read-only Binance doubles', async () => {
  const f = fixture(), p = row({ ...protectedPosition(), side: 'LONG', quantity: 1 }); f.setPositions([p]);
  f.engine.reconcileLive = Engine.prototype.reconcileLive;
  f.engine.binance = new Proxy({
    account: async () => ({ positions: [], assets: [] }),
    positions: async () => [{ symbol: 'TESTUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100', positionSide: 'BOTH' }],
    exchange: async () => ({ marginAsset: 'USDT', step: .01 }),
    openOrders: async () => ['STOP_MARKET', 'TAKE_PROFIT_MARKET'].map((type, index) => ({
      symbol: 'TESTUSDT', type, side: 'SELL', positionSide: 'BOTH', status: 'NEW', closePosition: true,
      stopPrice: index ? '110' : '90', clientOrderId: `BOTV3_1_${index ? 'TP' : 'SL'}`, orderId: index + 1,
    })),
  }, { get: (target, key) => key in target ? target[key] : noNetwork[key] });
  f.engine.syncLiveAccounting = async () => ({});
  await f.stale(); await f.fresh();
  assert.equal(f.bot.state, 'RUNNING');
  assert.equal(p.exchangeSnapshot.protectionSource, 'BINANCE');
  assert.ok(p.exchangeSnapshot.lastSync >= new Date(f.engine.lastRecoveryAt).getTime() - 1000);
  assert.equal(f.engine.liveReconciliationPromise, null);
});

test('LIVE production reconciliation detects loss of protection after reconnect', async () => {
  const f = fixture(), p = row({ ...protectedPosition(), side: 'LONG', quantity: 1 }); f.setPositions([p]);
  f.engine.reconcileLive = Engine.prototype.reconcileLive;
  f.engine.binance = new Proxy({
    account: async () => ({ positions: [], assets: [] }),
    positions: async () => [{ symbol: 'TESTUSDT', positionAmt: '1', entryPrice: '100', markPrice: '100' }],
    exchange: async () => ({ marginAsset: 'USDT', step: .01 }), openOrders: async () => [],
  }, { get: (target, key) => key in target ? target[key] : noNetwork[key] });
  f.engine.syncLiveAccounting = async () => ({});
  await f.stale(); await f.fresh();
  assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.reason, 'POSITION_UNPROTECTED');
  assert.equal(f.engine.degradation.requiresManualStart, true);
});

test('LIVE repeats a temporarily blocked recovery and rechecks guards inside the transition queue', async () => {
  const f = fixture(); await f.stale(); const setState = f.engine.setState;
  f.engine.setState = async function(value, message, metadata) {
    if (value === 'RUNNING') this.execution.lock = true;
    return setState.call(this, value, message, metadata);
  };
  await f.fresh(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.marketRecoveryPending, true);
  assert.equal(f.engine.recoveryStatus(f.bot).recoveryPending, true);
  f.engine.execution.lock = false; f.engine.setState = setState;
  await f.fresh(); assert.equal(f.bot.state, 'RUNNING');
  assert.equal(f.engine.recoveryStatus(f.bot).recoveryPending, false);
});

test('LIVE ORDER_UNCERTAIN during market recovery requires intervention and cannot be overwritten by another stale', async () => {
  const f = fixture(); await f.stale();
  await f.engine.fail(Object.assign(Error('uncertain order'), { code: 'ORDER_UNCERTAIN' }), 'EXECUTION');
  await f.fresh();
  assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.recoveryStatus(f.bot).degradedReason, 'EXECUTION_STATE_UNKNOWN');
  assert.equal(f.engine.recoveryStatus(f.bot).requiresManualStart, true);
  await f.stale();
  assert.equal(f.engine.degradation.reason, 'EXECUTION_STATE_UNKNOWN');
  assert.equal(f.records.filter(([type]) => type === 'ENGINE_DEGRADATION_ESCALATED').length, 1);
});

for (const reason of ['ORDER_UNCERTAIN', 'RECONCILING', 'MANUAL_REVIEW_REQUIRED', 'BINANCE_FILL_UNKNOWN',
  'TRANSIENT_DATABASE_ERROR', 'PUBLIC_REST_UNAVAILABLE', 'TRANSIENT_CONNECTIVITY_ERROR', 'UNKNOWN_FAILURE']) {
  test(`LIVE allowlist rejects ${reason} even if auto recovery was requested`, async () => {
    const f = fixture();
    await f.engine.degrade(reason, 'MARKET_WS', null, true);
    await f.engine.recoverDegraded();
    assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.autoRecoverable, false);
    assert.equal(f.engine.recoveryStatus(f.bot).requiresManualStart, true);
    assert.equal(f.reconciliations(), 0);
  });
}

test('LIVE allowlist is exactly MARKET_WS_STALE and requires the market component', async () => {
  assert.deepEqual(Engine.LIVE_AUTO_RECOVERY_REASONS, ['MARKET_WS_STALE']);
  const f = fixture(); await f.engine.degrade('MARKET_WS_STALE', 'EXECUTION', null, true);
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.autoRecoverable, false);
});

test('LIVE allowlisted reason cannot authorize recovery when created from STOPPED', async () => {
  const f = fixture(); f.bot.state = 'STOPPED';
  await f.engine.setState('DEGRADED', 'startup incident', { reason: 'MARKET_WS_STALE', component: 'MARKET_WS', autoRecoverable: true });
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.requiresManualStart, true);
});

test('LIVE cannot hide an uncertain order code behind the allowlisted market reason', async () => {
  const f = fixture(); await f.engine.degrade('MARKET_WS_STALE', 'MARKET_WS', 'ORDER_UNCERTAIN', true);
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.requiresManualStart, true);
});

for (const guard of ['lease', 'ownership', 'lostLeasePending', 'serverDisabled', 'executionBusy', 'decisionBusy',
  'scanBusy', 'manualAction', 'closeAll', 'reconciliationBusy', 'marketFrameStale', 'scanExpired']) {
  test(`LIVE market recovery cannot resume with ${guard}`, async () => {
    const f = fixture(); await f.stale();
    if (guard === 'lease') cfg.databaseLeaseReady = false;
    if (guard === 'ownership') f.engine.databaseBlocked = true;
    if (guard === 'lostLeasePending') f.engine.leaseLossPending = true;
    if (guard === 'serverDisabled') cfg.liveEnabled = false;
    if (guard === 'executionBusy') f.engine.execution.lock = true;
    if (guard === 'decisionBusy') f.engine.decisionBusy = true;
    if (guard === 'scanBusy') f.engine.scanPromise = Promise.resolve();
    if (guard === 'manualAction') f.engine.manualPositionActions = 1;
    if (guard === 'closeAll') f.engine.closeAll = { busy: true };
    if (guard === 'reconciliationBusy') f.engine.liveReconciliationPromise = Promise.resolve();
    if (guard === 'marketFrameStale') f.engine.market.features = () => null;
    if (guard === 'scanExpired') f.engine.lastScan = new Date(0);
    await f.fresh(); assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.infrastructureRecovered, false);
  });
}

for (const status of ['OPEN_UNPROTECTED', 'RECONCILING', 'MANUAL_REVIEW_REQUIRED', 'PENDING_ENTRY']) {
  test(`LIVE own ${status} blocks resume and escalates to manual`, async () => {
    const f = fixture(); await f.stale(); f.setPositions([{ ...protectedPosition(), status }]);
    await f.fresh(); assert.equal(f.bot.state, 'DEGRADED');
    assert.equal(f.engine.degradation.requiresManualStart, true); assert.equal(f.reconciliations(), 0);
  });
}

test('LIVE unresolved durable order blocks resume even without an active position', async () => {
  const f = fixture(); await f.stale(); f.setOrders(1); await f.fresh();
  assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.reason, 'ORDER_UNCERTAIN');
});

test('LIVE refuses an unresolved order discovered during reconciliation', async () => {
  const f = fixture(); await f.stale(); const reconcile = f.engine.reconcileLive;
  f.engine.reconcileLive = async () => { const result = await reconcile(); f.setOrders(1); return result; };
  await f.fresh(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.reason, 'ORDER_UNCERTAIN'); assert.equal(f.engine.degradation.requiresManualStart, true);
});

for (const scenario of ['unknownFill', 'criticalAccounting', 'unknownExecution', 'exposureMismatch', 'missingProtectionEvidence',
  'mismatch', 'missingReconciliation', 'staleReconciliation', 'riskLocked', 'unknownRisk']) {
  test(`LIVE recovery fails closed for ${scenario}`, async () => {
    const f = fixture(); await f.stale();
    if (scenario === 'unknownFill') f.engine.accountingWarnings = [{ valuationStatus: 'FILL_UNKNOWN' }];
    if (scenario === 'criticalAccounting') f.engine.accountingWarnings = [{ valuationStatus: 'INVALID' }];
    if (scenario === 'unknownExecution') f.engine.executionIncidents = [{ status: 'OPEN_PROTECTED', exposure: 'UNKNOWN' }];
    if (scenario === 'exposureMismatch') f.setPositions([{ ...protectedPosition(), exchangeSnapshot: { ownershipConflict: true } }]);
    if (scenario === 'missingProtectionEvidence') f.setPositions([{ ...protectedPosition(), exchangeSnapshot: {} }]);
    if (scenario === 'mismatch') { const reconcile = f.engine.reconcileLive; f.engine.reconcileLive = async () => {
      const result = await reconcile(); f.engine.lastMismatchEventAt = Date.now(); return result;
    }; }
    if (scenario === 'missingReconciliation') f.engine.reconcileLive = async () => undefined;
    if (scenario === 'staleReconciliation') f.engine.reconcileLive = async () => {
      f.engine.lastReconciliation = new Date(0); return { updatedAt: new Date(0) };
    };
    if (scenario === 'riskLocked') f.engine.portfolio.state = async () => ({ state: 'RISK_LOCKED' });
    if (scenario === 'unknownRisk') f.engine.portfolio.state = async () => ({ state: 'UNKNOWN' });
    await f.fresh(); assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.engine.degradation.infrastructureRecovered, false);
  });
}

test('known pending commission valuation with safe financial reserve does not become a critical block', async () => {
  const f = fixture(); await f.stale(); f.engine.accountingWarnings = [{ valuationStatus: 'PENDING', exposure: 'PROTECTED' }];
  await f.fresh(); assert.equal(f.bot.state, 'RUNNING');
});

for (const interruption of ['STOP', 'PAUSE', 'leaseLoss', 'manualIncident', 'contextChange', 'staleAgain']) {
  test(`LIVE recovery cannot undo ${interruption} during validation`, async () => {
    const f = fixture(); await f.stale();
    f.engine.financial = async () => {
      if (interruption === 'STOP') await f.engine.setState('STOPPED', 'operator');
      if (interruption === 'PAUSE') await f.engine.setState('PAUSED', 'operator');
      if (interruption === 'leaseLoss') { cfg.databaseLeaseReady = false; await f.engine.onLeaseChange(false, 'ECONNRESET'); }
      if (interruption === 'manualIncident') await f.engine.fail(Object.assign(Error('unknown'), { code: 'ORDER_UNCERTAIN' }), 'EXECUTION');
      if (interruption === 'contextChange') f.bot.settlementAsset = 'USDC';
      if (interruption === 'staleAgain') f.engine.market.features = () => null;
      return {};
    };
    await f.fresh(); assert.notEqual(f.bot.state, 'RUNNING');
  });
}

test('LIVE validation exceptions cannot leave an unsafe stale eligible for resume', async () => {
  const f = fixture(); await f.stale();
  f.engine.financial = async () => { throw Object.assign(Error('accounting invalid'), { code: 'LIVE_ACCOUNTING_INVALID' }); };
  await f.fresh(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.reason, 'LIVE_ACCOUNTING_INVALID'); assert.equal(f.engine.degradation.requiresManualStart, true);
});

test('critical database failure during LIVE validation escalates and never resumes', async () => {
  const f = fixture(); await f.stale();
  db.sequelize.authenticate = async () => { throw Object.assign(Error('database schema unavailable'), { code: 'ER_NO_SUCH_TABLE' }); };
  await f.fresh(); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.engine.degradation.autoRecoverable, false); assert.equal(f.engine.degradation.requiresManualStart, true);
  assert.equal(f.reconciliations(), 0);
});

test('START endpoint refuses an active auto recovery before any LIVE preflight or network call', async () => {
  const f = fixture(); await f.stale();
  f.engine.livePreflight = () => assert.fail('START cannot bypass recovery');
  await assert.rejects(f.engine.start(true), { code: 'AUTO_RECOVERY_PENDING', status: 409 });
  assert.equal(f.bot.state, 'DEGRADED');
});

test('PAPER retains transient database recovery without LIVE reconciliation', async () => {
  const f = fixture('PAPER');
  await f.engine.degrade('TRANSIENT_DATABASE_ERROR', 'DATABASE', 'ER_LOCK_DEADLOCK', true);
  await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.reconciliations(), 0);
});

function marketFixture(engine) {
  const sockets = new Set(), callbacks = new Map(), statuses = [];
  const market = new Market({ candlesWs: (symbol, _interval, callback) => {
    const socket = {}; sockets.add(socket); callbacks.set(symbol, callback);
    return () => sockets.delete(socket);
  } }, () => {}, (state, reason) => { statuses.push([state, reason]); engine?.onMarketStatus(state, reason); });
  market.hydrate = async symbol => {
    market.books.set(symbol, { '5m': [] });
    market.frameUpdated.set(symbol, Object.fromEntries(['5m', '15m', '1h', '4h'].map(frame => [frame, Date.now()])));
  };
  market.features = symbol => market.timeframeFresh(symbol) ? {} : null;
  const frame = { openTime: Date.now(), open: 100, high: 101, low: 99, close: 100, volume: 10 };
  return { market, sockets, callbacks, statuses, tick: symbol => callbacks.get(symbol)(frame) };
}

test('multiple LIVE WS cycles recover an isolated stale without latched flags or duplicate timers/sockets', async () => {
  const f = fixture(), m = marketFixture(f.engine); cfg.recycleMs = 3600000;
  f.engine.market = m.market;
  const symbols = ['BTCUSDT', 'ETHUSDT', 'QNTUSDT']; f.engine.watchRows = symbols.map(symbol => ({ symbol }));
  try {
    await m.market.watch(symbols); symbols.forEach(m.tick);
    const watchdog = m.market.watchdog, recycle = m.market.recycle;
    const scanTimer = f.engine.scanTimer, reconcileTimer = f.engine.reconcileTimer;
    for (let cycle = 0; cycle < 4; cycle++) {
      const retired = m.callbacks.get('QNTUSDT');
      m.market.last.set('QNTUSDT', Date.now() - cfg.staleMs - 1);
      await m.market.check(); await f.engine.marketDegradePromise;
      assert.equal(f.bot.state, 'DEGRADED');
      retired({ openTime: Date.now() + 5000, close: 999 });
      assert.equal(m.market.last.has('QNTUSDT'), false);
      m.tick('QNTUSDT'); await f.engine.recoverMarket();
      assert.equal(f.bot.state, 'DEGRADED'); // Every required stream must recover.
      symbols.forEach(m.tick); await f.engine.recoverMarket();
      assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.engine.degradation, null);
      assert.equal(f.engine.recoveryStatus(f.bot).recoveryPending, false);
      assert.equal(f.engine.marketRecoveryPending, false);
      assert.equal(m.sockets.size, symbols.length); assert.equal(m.market.streams.size, symbols.length);
      assert.equal(m.market.subscriptions.size, symbols.length);
      assert.equal(m.market.watchdog, watchdog); assert.equal(m.market.recycle, recycle);
      assert.equal(f.engine.scanTimer, scanTimer); assert.equal(f.engine.reconcileTimer, reconcileTimer);
      await m.market.watch(symbols); assert.equal(m.sockets.size, symbols.length);
    }
    assert.equal(m.market.reconnects, 4);
    assert.equal(m.statuses.filter(([state, symbol]) => state === 'STALE' && symbol === 'QNTUSDT').length, 4);
    assert.equal(f.records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 8);
  } finally { m.market.stop(); }
  assert.equal(m.sockets.size, 0);
});

test('retired Active Watch callbacks cannot resurrect freshness or interfere with a re-added symbol', async () => {
  fixture(); const m = marketFixture();
  try {
    await m.market.watch(['BTCUSDT', 'QNTUSDT']); m.tick('BTCUSDT'); m.tick('QNTUSDT');
    const retired = m.callbacks.get('QNTUSDT');
    await m.market.watch(['BTCUSDT']); retired({ openTime: Date.now(), close: 100 });
    assert.equal(m.market.last.has('QNTUSDT'), false);
    m.market.frameUpdated.get('QNTUSDT')['5m'] = 0;
    await m.market.watch(['BTCUSDT', 'QNTUSDT']);
    retired({ openTime: Date.now() + 5000, close: 999 });
    assert.equal(m.market.last.has('QNTUSDT'), false);
    await m.market.check(); assert.equal(m.market.reconnects, 0);
    m.tick('QNTUSDT'); assert.equal(m.market.fresh('QNTUSDT'), true);
    assert.equal(m.sockets.size, 2);
  } finally { m.market.stop(); }
});
