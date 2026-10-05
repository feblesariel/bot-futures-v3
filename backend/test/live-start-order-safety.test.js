const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine'), { StopReplacement } = service('stop-replacement');
const executionLedger = service('live-execution-state'), cfg = require('../src/config');

function fixture() {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const bot = row({ mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', policy: { allocatedCapital: 98 } });
  const p = row({ id: 15, mode: 'LIVE', managedByBot: true, symbol: 'FILUSDT', side: 'LONG', settlementAsset: 'USDT',
    status: 'OPEN_PROTECTED', quantity: 12.5, remainingQuantity: 8.4, entryPrice: 1.0856, leverage: 1,
    openedAt: new Date(Date.now() - 600000), thesis: { executionState: { orderStatus: 'FILLED', fillConfirmed: true,
      exposure: 'PROTECTED', protectionsConfirmed: true, entryOrderId: '39377094287', clientOrderId: 'BOTV3_15_ENTRY_31aa51f74f3a7ba22bd64' },
      commissionAccounting: { status: 'VALUED', commissions: [] },
      stopReplacement: { version: 2, state: 'NEW_STOP_CONFIRMED', clientOrderId: 'BOTV3_15_SL_REPLACE_cd687acead3ab3cd' } },
    exchangeSnapshot: { positionSide: 'BOTH' } });
  const orders = [row({ id: 58, positionId: 15, kind: 'ENTRY', status: 'FILLED', clientOrderId: p.thesis.executionState.clientOrderId,
    exchangeOrderId: '39377094287', filledQuantity: 12.5 }),
    row({ id: 61, positionId: 15, kind: 'PARTIAL', status: 'FILLED', clientOrderId: 'BOTV3_15_PARTIAL_456cae7ff65f50a0488', exchangeOrderId: '39377598586', filledQuantity: 4.1 }),
    row({ id: 62, positionId: 15, kind: 'SL_REPLACE', status: 'NEW', clientOrderId: p.thesis.stopReplacement.clientOrderId, exchangeOrderId: '2000001490416017' }),
    row({ id: 60, positionId: 15, kind: 'TP', status: 'NEW', clientOrderId: 'BOTV3_15_TP_31aa51f74f3a7ba22bd64584', exchangeOrderId: '2000001490348057' })];
  orders.forEach(o => Object.assign(o, { mode: 'LIVE', symbol: 'FILUSDT' }));
  const remotes = new Map(orders.map(o => [o.clientOrderId, { orderId: o.exchangeOrderId, clientOrderId: o.clientOrderId,
    symbol: p.symbol, status: o.status, executedQty: o.filledQuantity || 0, avgPrice: 1.0856 }]));
  const protective = [
    { ...remotes.get(orders[2].clientOrderId), type: 'STOP_MARKET', stopPrice: '1.0871', side: 'SELL', closePosition: true, workingType: 'MARK_PRICE' },
    { ...remotes.get(orders[3].clientOrderId), type: 'TAKE_PROFIT_MARKET', stopPrice: '1.1151', side: 'SELL', closePosition: true, workingType: 'MARK_PRICE' }];
  const trades = [
    { id: 1023140789, orderId: 39377094287, side: 'BUY', qty: '12.5', price: '1.0856', commission: '0.006785', commissionAsset: 'USDT', realizedPnl: 0, time: Date.now() - 590000 },
    { id: 1023161718, orderId: 39377598586, side: 'SELL', qty: '4.1', price: '1.1067', commission: '0.00226873', commissionAsset: 'USDT', realizedPnl: '.08651', time: Date.now() - 500000 }];
  const events = [], fills = [];
  resetModels({ sequelize: { authenticate: async () => {} },
    Position: { findAll: async ({ where }) => !where.status || (Array.isArray(where.status) ? where.status.includes(p.status) : where.status === p.status) ? [p] : [],
      count: async ({ where }) => Array.isArray(where.status) ? Number(where.status.includes(p.status)) : Number(where.status === p.status) },
    Order: { findAll: async ({ where }) => where.positionId ? orders : orders.filter(o => !executionLedger.terminal.includes(o.status)), update: async () => {} },
    Fill: { findOrCreate: async ({ where, defaults }) => {
      let f = fills.find(f => f.exchangeTradeId === where.exchangeTradeId);
      if (!f) { f = row({ ...where, ...defaults }); fills.push(f); } return [f];
    } }, ExchangeCredential: { count: async () => 1 },
  });
  const e = Object.create(Engine.prototype);
  Object.assign(e, { config: async () => bot, stateEpoch: 0, execution: { revision: 0, closing: new Set(), trading: noNetwork },
    events: { add: async (...args) => events.push(args) }, opportunities: new Map(), watchRows: [], reconcileTimer: true,
    binance: { account: async () => ({ assets: [] }), positions: async () => [{ symbol: p.symbol, positionAmt: '8.4',
      entryPrice: '1.0856', markPrice: '1.113', leverage: '1', positionSide: 'BOTH' }],
      openOrders: async () => protective, exchange: async () => ({ marginAsset: 'USDT', step: '.1', tick: '.0001' }),
      exchangeWithBrackets: async () => ({}), trades: async () => trades, income: async () => [],
      orderByClientId: async (_, id) => remotes.get(id) || null, allOrders: async () => [...remotes.values()], trading: noNetwork },
    market: { active: true, connected: true, snapshot: () => ({ state: 'CONNECTED', watched: ['FILUSDT'] }),
      fresh: () => true, features: () => ({}), timeframeFresh: () => false, watch: async () => {}, stop: () => assert.fail('protected stream must stay active') },
    scan: async () => { e.watchRows = [{ symbol: p.symbol }]; e.lastScan = new Date(); },
    strategies: { setCooldown() {} }, exits: { restorePaper() {}, onPrice: async () => {} },
    pendingTicks: new Map(), tickBusy: new Set(), universe: { get: () => null },
    liveReadiness: async () => { await e.reconcileLive(); return { checks: [{ code: 'ACCOUNT_TRADING', ok: true }, { code: 'RISK_UNLOCKED', ok: true }] }; },
    snapshot: async () => ({ ...e.recoveryStatus(bot), state: bot.state }),
  });
  return { e, p, bot, orders, remotes, protective, trades, events,
    cleanup: () => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); },
    pending: () => {
      const order = row({ id: 63, mode: 'LIVE', positionId: 15, symbol: p.symbol, kind: 'CLOSE', status: 'SUBMITTING',
        clientOrderId: 'BOTV3_15_CLOSE_deadbeef1234567890', exchangeOrderId: null, createdAt: new Date() }); orders.push(order); return order;
    } };
}

test('exact incident: confirmed SL replacement reconciles raw pending flag, health and START from the same evidence', async () => {
  const f = fixture();
  try {
    await new StopReplacement({ events: f.e.events }).phase(f.p, 'NEW_STOP_CONFIRMED', {}, { status: 'RECONCILING' });
    assert.equal(f.p.thesis.executionState.reconciliationPending, true);
    await f.e.reconcileLive();
    assert.equal(f.p.status, 'OPEN_PROTECTED'); assert.equal(f.p.thesis.executionState.reconciliationPending, false);
    assert.equal(f.e.recoveryStatus(f.bot).executionState, 'CONFIRMED'); assert.equal(f.e.currentLiveSafety(f.bot).blocker, null);
    assert.equal((await f.e.canResumeLiveSafely(f.e.policy(f.bot))).ready, true);
    await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
    assert.equal(f.p.remainingQuantity, 8.4); assert.equal(f.protective.length, 2);
    assert.equal(f.events.filter(([type]) => type === 'EXECUTION_INTENT_RESOLVED').length, 1);
  } finally { f.cleanup(); }
});

test('real pending lookup during START resolves after failure: returns STOPPED without entry timers, retains historical error and protections', async () => {
  const f = fixture(), pending = f.pending();
  try {
    await assert.rejects(f.e.start(true), { code: 'ORDER_UNCERTAIN' });
    assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.scanTimer, undefined);
    const blocked = f.e.recoveryStatus(f.bot);
    assert.equal(blocked.currentSafety.blocker, 'ORDER_UNCERTAIN'); assert.equal(blocked.currentSafety.orders[0].localOrderId, 63);
    assert.match(blocked.currentSafety.orders[0].clientOrderId, /…/); assert.equal(blocked.currentSafety.orders[0].lastLookup.state, 'NOT_FOUND');
    assert.ok(blocked.currentSafety.orders[0].nextRetryAt);
    f.remotes.set(pending.clientOrderId, { orderId: 'canceled-close', status: 'CANCELED', executedQty: 0, avgPrice: 0 });
    await f.e.reconcileLive(); await f.e.recoverDegraded();
    assert.equal(f.bot.state, 'STOPPED'); const resolved = f.e.recoveryStatus(f.bot);
    assert.equal(resolved.currentSafety.blocker, null); assert.equal(resolved.lastError, null);
    assert.equal(resolved.startup.lastError.code, 'ORDER_UNCERTAIN'); assert.equal(resolved.startup.resolution.state, 'RESOLVED');
    assert.equal(f.p.status, 'OPEN_PROTECTED'); assert.equal(f.p.thesis.executionState.protectionsConfirmed, true);
    assert.equal(f.e.market.active, true); assert.equal(f.e.scanTimer, undefined);
    await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
  } finally { f.cleanup(); }
});

test('uncertainty still real never clears START_FAILED, and verifying differs from blocked', async () => {
  const f = fixture(); f.pending();
  try {
    await assert.rejects(f.e.start(true), { code: 'ORDER_UNCERTAIN' }); await f.e.recoverDegraded();
    assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.currentLiveSafety(f.bot).state, 'BLOCKED');
    f.e.liveReconciliationPromise = Promise.resolve(); assert.equal(f.e.currentLiveSafety(f.bot).state, 'VERIFYING');
    f.e.liveReconciliationPromise = null;
  } finally { f.cleanup(); }
});

test('health retains an incident whose protected exposure has not confirmed its fills', () => {
  const f = fixture();
  try {
    f.e.executionIncidents = [{ positionId: 15, symbol: 'FILUSDT', status: 'OPEN_PROTECTED',
      exposure: 'PROTECTED', protectionsConfirmed: true, fillConfirmed: false, commissionValuationStatus: 'VALUED' }];
    assert.equal(f.e.currentLiveSafety(f.bot).blocker, 'EXECUTION_STATE_UNKNOWN');
  } finally { f.cleanup(); }
});

test('missing fills, missing TP, quantity mismatch and manual review do not clear pending state', async () => {
  for (const change of [f => f.trades.splice(0, 1), f => f.protective.pop(), f => { f.trades[1].qty = '3.1'; },
    f => { f.p.thesis.executionState.orderResolutionState = 'MANUAL_REVIEW_REQUIRED'; }]) {
    const f = fixture();
    try { f.p.thesis.executionState.reconciliationPending = true; change(f); await f.e.reconcileLive();
      assert.equal(f.p.thesis.executionState.reconciliationPending, true);
      assert.notEqual(f.e.currentLiveSafety(f.bot).blocker, null);
    } finally { f.cleanup(); }
  }
});

test('restart with open protected position restores subscription and permits START without a degradation timestamp', async () => {
  const f = fixture();
  try { f.p.thesis.executionState.reconciliationPending = true; await f.e.initialize();
    assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.liveRecoveryBlocker([f.p], true), null);
    await f.e.start(true); assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.p.remainingQuantity, 8.4);
  } finally { f.cleanup(); }
});

test('protected position management runs in DEGRADED before new-entry state gate', async () => {
  const f = fixture(); let managed = 0;
  try { f.bot.state = 'DEGRADED'; f.e.exits.onPrice = async symbol => { assert.equal(symbol, 'FILUSDT'); managed++; };
    await f.e.onTick('FILUSDT', { close: 1.11 }); assert.equal(managed, 1); assert.equal(f.bot.state, 'DEGRADED');
  } finally { f.cleanup(); }
});

test('running-session recovery still requires scan timers; failed-start resolution cannot override STOP during preflight', async () => {
  const f = fixture();
  try {
    assert.equal(f.e.recoveryGateBlocker(f.bot), 'RECOVERY_TIMERS_NOT_READY');
    await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
    const read = f.e.liveReadiness;
    f.e.liveReadiness = async () => { const result = await read(); await f.e.setState('STOPPED', 'operator stop'); return result; };
    await f.e.recoverDegraded(); assert.equal(f.bot.state, 'STOPPED');
    assert.equal(f.events.some(([type]) => type === 'ENGINE_START_FAILURE_RESOLVED'), false);
  } finally { f.cleanup(); }
});

test('failed-start resolution requires the management reconciliation timer and renewed lease', async () => {
  for (const change of [f => { f.e.reconcileTimer = null; }, f => {
    const read = f.e.liveReadiness;
    f.e.liveReadiness = async () => { const ready = await read(); cfg.databaseLeaseReady = false; return ready; };
  }]) {
    const f = fixture();
    try {
      await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
      change(f); await f.e.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
      assert.equal(f.events.some(([type]) => type === 'ENGINE_START_FAILURE_RESOLVED'), false);
    } finally { cfg.databaseLeaseReady = true; f.cleanup(); }
  }
});

test('a current risk/account blocker prevents failed-start resolution and the last lookup preserves safe error diagnostics', async () => {
  const f = fixture();
  try {
    await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
    f.e.liveReadiness = async () => ({ checks: [{ code: 'RISK_UNLOCKED', ok: false }] });
    await f.e.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.degradation.recoveryBlocker, 'RISK_UNLOCKED');
    f.e.binance.orderByClientId = async () => { throw Object.assign(Error('private detail'), { code: 'ETIMEDOUT' }); };
    await assert.rejects(f.e.lookupLiveIntent(f.p, f.orders[0]), { code: 'ETIMEDOUT' });
    assert.doesNotMatch(JSON.stringify([...f.e.orderLookupDiagnostics.values()]), /private detail/);
  } finally { f.cleanup(); }
});
