const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Exit = service('exit'), Execution = service('execution'), Engine = service('engine');

function fixture(saved = {}) {
  const now = Date.now(), events = [], fills = [], orders = [], bot = row({ mode: 'PAPER', state: 'RUNNING', settlementAsset: 'USDT', paperBalance: 1000, policy: {} });
  const position = row({ id: 1, mode: 'PAPER', symbol: 'TESTUSDT', managedByBot: true, status: 'OPEN_PROTECTED', side: 'LONG', strategy: 'TREND_PULLBACK', entryPrice: 100, quantity: 10, remainingQuantity: 5,
    partialTaken: true, stopPrice: 95, currentStop: 101, targetPrice: 115, margin: 250, notional: 500, highestPrice: 108, lowestPrice: 99, mfe: 80, mae: 10, fees: 0, grossPnl: 0, netPnl: 0,
    policySnapshot: { paperFeePct: 0, paperSlippagePct: 0, paperAdaptiveSlippageMaxPct: 0, strategyEngineVersion: '3.1', strategyPolicies: { TREND_PULLBACK: { timeStopHours: 36 } } },
    openedAt: new Date(now - 3600000), updatedAt: new Date(now - 600000), thesis: {}, exitState: { partialTaken: true, stopUpdates: [{ reason: 'ATR_TRAILING', price: 101 }], excursion: { maxMfeR: 1.6, maxMaeR: .2, reachedR: {}, timings: {}, source: 'OBSERVED_PRICES' } },
    fundingState: { nextFundingTime: now - 600000, intervalHours: 4, rate: .001 }, ...saved });
  resetModels({ sequelize: { transaction: work => work({ LOCK: { UPDATE: 'UPDATE' } }) }, Configuration: { findOne: async () => bot },
    Position: { findAll: async () => position.status === 'OPEN_PROTECTED' ? [position] : [], findByPk: async () => position },
    Order: { update: async () => {}, create: async v => { const order = { id: orders.length + 1, ...v }; orders.push(order); return order; } },
    Fill: { create: async v => fills.push(v) } });
  const eventService = { add: async (...args) => events.push(args) }, execution = new Execution(noNetwork, eventService, noNetwork), exits = new Exit(execution, eventService);
  return { now, bot, position, events, execution, exits, fills, orders };
}

test('engine restart restores persisted PAPER positions and subscriptions before fresh prices', async () => {
  const f = fixture(); const watched = [];
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { config: async () => f.bot, setState: async state => f.bot.update({ state }), restoreCooldowns: async () => {}, exits: f.exits,
    binance: {}, events: { add: async (...args) => f.events.push(args) }, market: { watch: async symbols => watched.push(...symbols) } });
  try { await engine.initialize(); assert.equal(f.bot.state, 'STOPPED'); assert.deepEqual(watched, ['TESTUSDT']); assert.ok(f.exits.recovered.has(1));
    assert.equal(f.position.currentStop, 101); assert.equal(f.position.remainingQuantity, 5); assert.equal(f.position.partialTaken, true);
    assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
  } finally { clearInterval(engine.reconcileTimer); }
});

test('first fresh price is only a baseline; missed funding/fills/accounting are not inferred', async () => {
  const f = fixture(); f.exits.restorePaper([f.position]);
  await f.exits.onPrice('TESTUSDT', 105, f.now);
  assert.equal(f.position.exitState.recovery.status, 'RESUMED'); assert.ok(f.position.fundingState.nextFundingTime > f.now);
  assert.equal(f.position.currentStop, 101); assert.equal(f.position.partialTaken, true); assert.equal(f.fills.length, 0); assert.equal(f.bot.paperBalance, 1000);
  await f.exits.onPrice('TESTUSDT', 106, f.now + 1000);
  assert.equal(f.position.exitState.lastObservedPrice, 106); assert.equal(f.fills.length, 0); assert.equal(f.position.highestPrice, 108);
  const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await again.onPrice('TESTUSDT', 106, f.now + 2000);
  assert.equal(f.bot.paperBalance, 1000); assert.equal(f.fills.length, 0);
});

for (const price of [99, 116]) test(`restart beyond a persisted level (${price}) preserves exposure for review`, async () => {
  const f = fixture(); f.exits.restorePaper([f.position]);
  await f.exits.onPrice('TESTUSDT', price, f.now); await f.exits.onPrice('TESTUSDT', price, f.now + 1000);
  assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.position.status, 'OPEN_PROTECTED');
  assert.equal(f.position.remainingQuantity, 5); assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
  const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await again.onPrice('TESTUSDT', 105, f.now + 2000);
  assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.fills.length, 0);
});

test('a newly observed stop crossing after recovery produces one current fill and one accounting debit', async () => {
  const f = fixture(); f.exits.restorePaper([f.position]); await f.exits.onPrice('TESTUSDT', 105, f.now);
  await f.exits.onPrice('TESTUSDT', 100, f.now + 1000); const balance = f.bot.paperBalance;
  await f.exits.onPrice('TESTUSDT', 100, f.now + 2000);
  assert.equal(f.position.status, 'CLOSED'); assert.equal(f.fills.length, 1); assert.equal(f.orders.length, 1); assert.equal(f.bot.paperBalance, balance);
});
