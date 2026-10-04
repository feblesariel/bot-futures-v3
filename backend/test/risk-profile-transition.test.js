const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine'), ExitManager = service('exit'), Execution = service('execution');
const { PortfolioRiskEngine } = service('portfolio');
const { mergePolicy } = service('policy'), { applyPreset } = service('risk-profiles');
const events = { async add() {} };
const policy = profile => applyPreset(mergePolicy({ allocatedCapital: 10000 }), profile);
const op = { symbol: 'NEWUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90, entryReference: 100, stopPrice: 98, invalidationPrice: 98, targetCandidates: [104.4], expectedRR: 2.2, spreadPct: .02, funding: 0, volatility: 1, validUntil: Date.now() + 60000 };
const exchange = { filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '.001', minQty: '.001', maxQty: '10000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] };

function fixture(profile = 'BALANCED', risks = [20, 20, 20]) {
  const bot = row({ mode: 'PAPER', settlementAsset: 'USDT', state: 'RUNNING', revision: 1, policy: policy(profile), paperBalance: 10000 });
  const positions = risks.map((risk, i) => row({ id: i + 1, symbol: `OLD${i}USDT`, mode: 'PAPER', settlementAsset: 'USDT', status: 'OPEN_PROTECTED', managedByBot: true, strategy: 'TREND_PULLBACK', side: 'LONG', entryPrice: 100, quantity: risk / 2, remainingQuantity: risk / 2, notional: risk * 50, margin: risk * 50 / 3, leverage: 3, initialRiskUsd: risk, plannedRiskUsd: risk, stopPrice: 98, currentStop: 98, targetPrice: 104.4, openedAt: new Date(), highestPrice: 100, lowestPrice: 100, policySnapshot: structuredClone(bot.policy), thesis: {}, exitState: {} }));
  const fills = [], orders = [], watched = [], closes = [];
  resetModels({
    sequelize: { authenticate: async () => {}, transaction: async work => work({ LOCK: { UPDATE: 'UPDATE' } }) },
    Configuration: { findOne: async () => bot },
    RiskState: { findOrCreate: async () => [row({ baseEquity: 10000, peakEquity: 10000, state: 'NORMAL' })] },
    Position: { findAll: async ({ where }) => positions.filter(p => where.status === 'CLOSED' ? false : !where.symbol || p.symbol === where.symbol), findByPk: async id => positions.find(p => p.id === id), count: async ({ where }) => positions.filter(p => !where.symbol || p.symbol === where.symbol).length, create: async values => { const p = row({ id: positions.length + 1, ...structuredClone(values) }); positions.push(p); return p; } },
    Order: { create: async values => { const order = { id: orders.length + 1, ...values }; orders.push(order); return order; }, update: async () => {} },
    Fill: { create: async values => fills.push(values) },
  });
  const exitExecution = new Execution(noNetwork, events, noNetwork);
  exitExecution.closePaper = async (p, price, reason, fraction) => { closes.push({ id: p.id, reason, fraction }); await p.update({ partialTaken: fraction < 1, remainingQuantity: p.remainingQuantity * (1 - fraction) }); };
  const exits = new ExitManager(exitExecution, events);
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { config: async () => bot, events, exits, binance: {}, opportunities: new Map(), stateEpoch: 0, execution: {}, market: { connected: true, watch: async symbols => watched.push(symbols), fresh: () => true, features: () => ({ '5m': {} }), stop: () => assert.fail('positions must remain subscribed') }, scan: async () => {}, snapshot: async () => ({ state: bot.state }), watchRows: [], restoreCooldowns: async () => {} });
  const risk = new PortfolioRiskEngine();
  const state = () => risk.state('PAPER', engine.policy(bot), { capital: 10000, accountEquity: 10000, botEquity: 10000, initialEquity: 10000, accountAvailable: 10000, peakBotEquity: 10000 }, positions);
  const plan = async (candidate = op) => risk.plan(candidate, engine.policy(bot), await state(), positions, new Map(), exchange);
  const save = async profile => { engine.validatePolicy(policy(profile)); await bot.update({ policy: policy(profile), revision: bot.revision + 1 }); };
  return { bot, positions, watched, fills, orders, closes, exits, engine, state, plan, save };
}
const financialSnapshot = p => structuredClone(Object.fromEntries(['entryPrice', 'quantity', 'remainingQuantity', 'notional', 'margin', 'leverage', 'initialRiskUsd', 'plannedRiskUsd', 'stopPrice', 'currentStop', 'targetPrice', 'policySnapshot'].map(key => [key, p[key]])));

test('Moderado STOP → Agresivo PLAY preserves three positions and admits a fourth under the new preset', async () => {
  const f = fixture(), before = f.positions.map(financialSnapshot);
  try {
    await f.engine.stop(); assert.equal(f.bot.state, 'STOPPED');
    await f.save('AGGRESSIVE'); await f.engine.start();
    assert.equal(f.bot.state, 'RUNNING'); assert.deepEqual(f.positions.map(financialSnapshot), before);
    assert.deepEqual(f.watched.at(-1), f.positions.map(p => p.symbol));
    assert.equal((await f.state()).openRisk, 60); assert.equal((await f.state()).availableRisk, 240);
    const plan = await f.plan(); assert.equal(plan.accepted, true); assert.equal(plan.sizing.maxRiskPerTradePct, 1);
    const execution = new Execution(noNetwork, events, { async send() {} });
    const opened = await execution.open(op, plan, f.engine.policy(f.bot), 'PAPER', exchange);
    assert.equal(opened.policySnapshot.riskProfile, 'AGGRESSIVE'); assert.equal(opened.policySnapshot.maxLeverage, 5);
    assert.equal(opened.quantity, plan.quantity); assert.equal(opened.leverage, plan.leverage);
    assert.deepEqual(f.positions.slice(0, 3).map(financialSnapshot), before);
    assert.equal(f.fills.length, 1); assert.equal(f.orders.length, 3);
  } finally { clearInterval(f.engine.scanTimer); }
});

test('Agresivo STOP → Moderado PLAY leaves over-budget positions protected and blocks new entries', async () => {
  const f = fixture('AGGRESSIVE', [60, 60, 60]), before = f.positions.map(financialSnapshot);
  try {
    await f.engine.stop(); await f.save('BALANCED'); await f.engine.start();
    const state = await f.state(); assert.equal(f.bot.state, 'RUNNING'); assert.equal(state.openRisk, 180);
    assert.equal(state.riskLockReason, 'MAX_V3_OPEN_RISK'); assert.equal((await f.plan()).reason, 'RISK_LOCKED');
    for (const p of f.positions) await f.exits.onPrice(p.symbol, 100.2);
    assert.deepEqual(f.positions.map(financialSnapshot), before); assert.equal(f.closes.length, 0);
    assert.equal(f.exits.checkpoints.size, 3); assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0);
  } finally { clearInterval(f.engine.scanTimer); }
});

test('changing profile alone never adjusts stops or targets, including while PAUSED/STOPPED', async () => {
  const f = fixture(), before = f.positions.map(financialSnapshot);
  await f.engine.pause(); assert.equal(f.bot.state, 'PAUSED');
  await f.engine.stop(); await f.save('AGGRESSIVE');
  assert.deepEqual(f.positions.map(financialSnapshot), before); assert.equal(f.orders.length, 0); assert.equal(f.closes.length, 0);
});

test('ExitManager uses persisted entry partial/BE/trailing/time-stop rules despite conflicting global rules', async () => {
  const f = fixture(), p = f.positions[0];
  await f.engine.stop(); await f.save('AGGRESSIVE');
  f.bot.policy.strategyPolicies.TREND_PULLBACK = { partialAtR: .1, partialFraction: .9, breakEvenAtR: .1, trailingAtR: .1, trailingMode: 'R_BASED', timeStopHours: .001 };
  await f.exits.onPrice(p.symbol, 101, Date.now() + 10000); assert.equal(f.closes.length, 0); assert.equal(p.currentStop, 98);
  await f.exits.onPrice(p.symbol, 103, Date.now() + 11000);
  assert.equal(f.closes[0].fraction, .33); assert.equal(f.closes[0].reason, 'PARTIAL_TAKE_PROFIT');
  assert.equal(p.currentStop, 100.09); assert.equal(p.policySnapshot.riskProfile, 'BALANCED');
  const timed = f.positions[1]; timed.openedAt = new Date(Date.now() - 37 * 3600000);
  await f.exits.onPrice(timed.symbol, 100.1); assert.equal(f.closes.at(-1).reason, 'TIME_STOP');
  f.bot.policy.strategyPolicies.TREND_PULLBACK.trailingAtR = 100;
  await f.exits.onPrice(p.symbol, 104, Date.now(), { '15m': { atr: 1, recentLow: 103.5 } });
  assert.equal(p.currentStop, 103.25); assert.equal(p.exitState.stopUpdates.at(-1).reason, 'SWING_TRAILING');
});

test('restart restores each original entry policy independently of current global profile', async () => {
  const f = fixture(), before = f.positions.map(financialSnapshot);
  await f.engine.stop(); await f.save('AGGRESSIVE');
  // Reload persisted JSON into fresh model instances; discard ExitManager runtime.
  const reloaded = f.positions.map(p => row(JSON.parse(JSON.stringify(p.toJSON()))));
  f.positions.splice(0, 3, ...reloaded);
  f.engine.exits = new ExitManager(f.exits.execution, events);
  try {
    await f.engine.initialize(); assert.equal(f.bot.state, 'STOPPED');
    assert.deepEqual(f.positions.map(financialSnapshot), before);
    assert.equal(f.engine.exits.recovered.size, 3);
    const now=Date.now();
    f.positions[0].exitState={...f.positions[0].exitState,lastObservedAt:new Date(now-1000).toISOString(),lastObservedPrice:100};
    await f.engine.exits.onPrice(f.positions[0].symbol, 100.1,now,null,null,{openTime:Math.floor(now/300000)*300000,low:100,high:100.1});
    assert.equal(f.positions[0].exitState.recovery.status, 'RESUMED'); assert.equal(f.closes.length, 0);
    assert.equal(f.fills.length, 0); assert.equal(f.bot.policy.riskProfile, 'AGGRESSIVE');
  } finally { clearInterval(f.engine.reconcileTimer); }
});

test('restrictive direction/strategy/correlation budgets apply to the candidate, not automatic portfolio liquidation', async () => {
  for (const [field, expected] of [['maxDirectionalRiskPct', 'MAX_DIRECTIONAL_RISK'], ['maxStrategyRiskPct', 'MAX_STRATEGY_RISK'], ['maxCorrelatedRiskPct', 'MAX_CORRELATED_RISK']]) {
    const f = fixture('AGGRESSIVE', [60, 60]);
    await f.engine.stop(); await f.save('BALANCED');
    // Isolate each admission budget without changing production presets.
    Object.assign(f.bot.policy, { maxDirectionalRiskPct: 3, maxStrategyRiskPct: 3, maxCorrelatedRiskPct: 3, [field]: .9 });
    const before = f.positions.map(financialSnapshot), rejected = await f.plan();
    assert.equal(rejected.accepted, false); assert.equal(rejected.sizing.bindingConstraint, expected);
    const other = await f.plan({ ...op, direction: 'SHORT', strategy: 'BREAKOUT', stopPrice: 102, invalidationPrice: 102, targetCandidates: [95.6] });
    assert.equal(other.accepted, true); assert.deepEqual(f.positions.map(financialSnapshot), before);
  }
});
