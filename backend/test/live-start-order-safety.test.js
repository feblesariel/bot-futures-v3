const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine'), { StopReplacement } = service('stop-replacement');
const executionLedger = service('live-execution-state'), cfg = require('../src/config');

const { fixture } = require('../test-support/live-resilience-fixture');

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
