const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const Engine = service('engine'), Health = service('live-reconciliation-health'), cfg = require('../src/config');

test('health preserves concrete mismatch, retry, resolution and sanitized error codes', () => {
  const health = new Health({ retryMs: 30000 }); health.begin();
  health.finish([{ reason: 'POSITION_UNPROTECTED', positionId: 14, symbol: 'BEAMXUSDT', stopConfirmed: false }]);
  const blocked = health.snapshot(); assert.equal(blocked.blocker, 'POSITION_UNPROTECTED');
  assert.ok(Date.parse(blocked.lastAttemptAt)); assert.ok(Date.parse(blocked.retryAt));
  health.begin(); health.fail(Object.assign(Error('secret=private'), { code: 'unsafe secret=private' }));
  assert.deepEqual(health.snapshot().lastError, { code: 'RECONCILIATION_FAILED' });
  assert.doesNotMatch(JSON.stringify(health.snapshot()), /private/);
  health.begin(); health.finish(); assert.equal(health.snapshot().blocker, null);
  assert.equal(health.snapshot().state, 'CONFIRMED'); assert.equal(health.snapshot().reason, null); assert.ok(health.snapshot().resolvedAt);
});

test('stalled promise reports timeout without releasing the execution gate or starting another pass', async () => {
  const e = Object.create(Engine.prototype); let release, calls = 0, timedOut = 0;
  e.execution = { closing: new Set() };
  e.liveReconciliationHealth = new Health({ timeoutMs: 5, onTimeout: () => { timedOut++; } });
  e.reconcileLiveOnce = async () => { calls++; await new Promise(resolve => { release = resolve; }); return {}; };
  const first = e.reconcileLive();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(e.reconciliationStatus().blocker, 'RECONCILIATION_TIMEOUT');
  assert.equal(e.reconciliationStatus().state, 'MANUAL_REVIEW_REQUIRED'); assert.equal(timedOut, 1);
  assert.equal(e.execution.reconciling, true);
  const second = e.reconcileLive(); assert.equal(calls, 1);
  release(); await Promise.all([first, second]);
  assert.equal(e.execution.reconciling, false); assert.equal(e.reconciliationStatus().state, 'CONFIRMED');
});

test('failed pass clears mutex, exposes Binance error and allows the next retry', async () => {
  const e = Object.create(Engine.prototype); e.execution = { closing: new Set() };
  e.reconcileLiveOnce = async () => { throw Object.assign(Error('read timeout'), { code: 'ETIMEDOUT' }); };
  await assert.rejects(e.reconcileLive(), { code: 'ETIMEDOUT' });
  assert.equal(e.execution.reconciling, false); assert.equal(e.liveReconciliationPromise, null);
  assert.equal(e.reconciliationStatus().blocker, 'ETIMEDOUT');
  assert.equal(e.reconciliationStatus().state, 'RETRY_WAIT');
  e.reconcileLiveOnce = async () => ({}); await e.reconcileLive();
  assert.equal(e.reconciliationStatus().state, 'CONFIRMED');
});

test('historical TP race: stale exposure conflicting with terminal fills blocks action, then flat confirms closure', async () => {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const bot = row({ state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy: {} }), events = [];
  const p = row({ id: 14, mode: 'LIVE', managedByBot: true, symbol: 'BEAMXUSDT', side: 'LONG',
    status: 'OPEN_PROTECTED', quantity: 2417, remainingQuantity: 1620, thesis: { commissionAccounting: { status: 'VALUED', commissions: [] } }, exchangeSnapshot: {} });
  resetModels({ Order: { findAll: async () => [] }, Position: { findAll: async () => [p] } });
  let remote = [{ symbol: p.symbol, positionAmt: '1620', entryPrice: '.002591', markPrice: '.00274', leverage: '3' }];
  const e = Object.create(Engine.prototype);
  Object.assign(e, { execution: { closing: new Set(), revision: 1, flattenUnprotected:()=>assert.fail('terminal fills and stale exposure cannot authorize another close') }, config: async () => bot, policy: () => ({}),
    stateEpoch: 0, events: { add: async (...args) => events.push(args) },
    binance: { account: async () => ({ assets: [] }), positions: async () => remote, openOrders: async () => [],
      exchange: async () => ({ marginAsset: 'USDT', step: '1', tick: '.000001' }) },
    syncLiveAccounting: async () => ({ trades: [{ side: 'BUY', qty: '2417' }, { side: 'SELL', qty: '797' }, { side: 'SELL', qty: '1620' }],
      intents: [], commissionAccounting: { status: 'VALUED' }, lastTradeAt: new Date('2026-10-05T11:48:01.066Z'), exitReason: 'TAKE_PROFIT' }),
    positionClosed: async () => {},
  });
  await e.reconcileLive(); assert.equal(bot.state, 'RECONCILING');
  assert.equal(e.reconciliationStatus(bot).blocker, 'LIVE_EXPOSURE_EVIDENCE_MISMATCH');
  const mismatch = events.find(([type]) => type === 'LIVE_RECONCILIATION_MISMATCH');
  assert.equal(mismatch[3].blockers[0].positionId, 14);
  assert.equal(mismatch[3].blockers[0].binanceQuantity, 1620);
  assert.equal(mismatch[3].blockers[0].ownedFillQuantity, 0);
  remote = []; await e.reconcileLive(); assert.equal(p.status, 'CLOSED');
  assert.equal(p.thesis.executionState.orderResolutionState, 'CLOSE_CONFIRMED');
  assert.equal(e.reconciliationHealth().snapshot().state, 'CONFIRMED');
  assert.equal(e.lastMismatchEventAt, null);
});

test('a real orphan protection on a flat contract stays blocked while LIVE cleanup is disabled', async () => {
  cfg.liveEnabled = false; cfg.databaseLeaseReady = true;
  const bot = row({ state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy: {} });
  const p = row({ id: 14, managedByBot: true, symbol: 'BEAMXUSDT', side: 'LONG', quantity: 10,
    status: 'OPEN_PROTECTED', thesis: {}, exchangeSnapshot: {} });
  const orphan = { symbol: p.symbol, orderId: 'owned-stop', clientOrderId: 'BOTV3_14_SL_REPLACE_orphan', status: 'NEW' };
  resetModels({ Order: { findAll: async () => [] }, Position: { findAll: async () => [p] } });
  const e = Object.create(Engine.prototype);
  Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}), stateEpoch: 0,
    events: { add: async () => {} }, binance: { account: async () => ({}), positions: async () => [],
      openOrders: async () => [orphan], cancel: async () => assert.fail('disabled LIVE must not cancel') },
    syncLiveAccounting: async () => ({ trades: [{ side: 'BUY', qty: 10 }, { side: 'SELL', qty: 10 }],
      intents: [], commissionAccounting: { status: 'VALUED' } }) });
  await e.reconcileLive(); assert.equal(p.status, 'RECONCILING');
  assert.equal(bot.state, 'RECONCILING');
  assert.equal(e.reconciliationStatus(bot).blocker, 'LIVE_ORPHAN_PROTECTION_PENDING');
  assert.deepEqual(e.reconciliationStatus(bot).blockers[0].clientOrderIds, [orphan.clientOrderId]);
});

test('engine watchdog changes a stalled reconciliation to manual DEGRADED without releasing the gate', async () => {
  cfg.databaseLeaseReady = true;
  const bot = row({ state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy: {} });
  const e = Object.create(Engine.prototype); let release;
  Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}),
    stateEpoch: 0, events: { add: async () => {} },
    reconcileLiveOnce: async () => { await new Promise(resolve => { release = resolve; }); return {}; } });
  e.reconciliationHealth().timeoutMs = 5;
  const pass = e.reconcileLive(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(bot.state, 'DEGRADED'); assert.equal(e.degradation.reason, 'RECONCILIATION_TIMEOUT');
  assert.equal(e.degradation.requiresManualStart, true); assert.equal(e.execution.reconciling, true);
  release(); await pass; assert.equal(e.execution.reconciling, false);
  assert.equal(bot.state, 'DEGRADED');
});

test('a delayed watchdog notification cannot degrade a completed pass', async () => {
  const bot = row({ state: 'RUNNING', mode: 'LIVE', policy: {} }); let release, report;
  const e = Object.create(Engine.prototype);
  Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}), stateEpoch: 0,
    events: { add: async () => new Promise(resolve => { report = resolve; }) },
    reconcileLiveOnce: async () => { await new Promise(resolve => { release = resolve; }); return {}; } });
  e.reconciliationHealth().timeoutMs = 5;
  const pass = e.reconcileLive(); await new Promise(resolve => setTimeout(resolve, 20));
  release(); await pass; report(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(bot.state, 'RUNNING'); assert.equal(e.degradation, undefined);
});
