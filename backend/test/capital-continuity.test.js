const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Engine = service('engine');
const { AccountingService, periodKeys } = service('accounting');
const { PortfolioRiskEngine } = service('portfolio');
const { mergePolicy } = service('policy');
const cfg = require('../src/config');
const near = (actual, expected) => assert.ok(Math.abs(Number(actual) - expected) < 1e-9, `${actual} vs ${expected}`);

// Only in-memory persistence and synthetic read responses. All trading methods
// throw; actual accounting, risk, readiness, START, STOP and initialize run here.
function fixture({ net = 0, reinvestmentMode = 'AUTOMATIC', wallet = 200, dailyStart = 98 + net, margin = 0 } = {}) {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const policy = mergePolicy({ allocatedCapital: 98, reinvestmentMode });
  const bot = row({ singletonKey: 1, mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', policy, revision: 3, paperGeneration: 1 });
  const ledger = row({ id: 1, accountKey: 'LIVE:USDT', initialEquity: 98, lastEquity: 98 + net,
    peakEquity: Math.max(98, 98 + net), dailyStartEquity: dailyStart, weeklyStartEquity: 98,
    dailyLocked: false, weeklyLocked: false, manualReinvestedProfit: 0, ...periodKeys() });
  ledger.reload = async () => ledger;
  const riskRecord = row({ baseEquity: 98, peakEquity: ledger.peakEquity, state: 'NORMAL' });
  const history = net ? [row({ id: 1, mode: 'LIVE', settlementAsset: 'USDT', managedByBot: true, strategy: 'TREND_PULLBACK',
    symbol: 'CLOSEDUSDT', status: 'CLOSED', openedAt: new Date(0), closedAt: new Date(1),
    grossPnl: net + .15, fees: .1, funding: -.05, netPnl: net, policySnapshot: policy, thesis: {} })] : [];
  const views = margin ? [{ id: 2, mode: 'LIVE', settlementAsset: 'USDT', managedByBot: true,
    symbol: 'OPENUSDT', strategy: 'TREND_PULLBACK', side: 'LONG', status: 'OPEN_PROTECTED', entryPrice: 100,
    remainingQuantity: margin / 100, leverage: 1, margin, unrealizedPnl: 0, plannedRiskUsd: .1 }] : [];
  history.push(...views.map(p => row({ ...p, netPnl: 0, grossPnl: 0, fees: 0, funding: 0, openedAt: new Date(), thesis: {} })));
  const matches = (p, where) => !where.status || (Array.isArray(where.status) ? where.status.includes(p.status) : p.status === where.status);
  resetModels({
    sequelize: { authenticate: async () => {}, transaction: async (options, work) => (work || options)({ LOCK: { UPDATE: 'UPDATE' } }) },
    Configuration: { findOrCreate: async () => [bot] },
    Position: { findAll: async ({ where }) => history.filter(p => matches(p, where)), count: async ({ where }) => history.filter(p => matches(p, where)).length },
    FinancialAccount: { findOne: async () => ({ id: ledger.id }), findOrCreate: async () => [ledger] },
    RiskState: { findOrCreate: async () => [riskRecord] },
    Order: { findAll: async () => [] }, ExchangeCredential: { count: async () => 1 },
  });
  const events = [], engines = [];
  function engine() {
    const e = Object.create(Engine.prototype);
    Object.assign(e, { accounting: new AccountingService(), portfolio: new PortfolioRiskEngine(),
      execution: { closing: new Set(), revision: 0 }, stateEpoch: 0, opportunities: new Map(),
      binance: { account: async () => ({ assets: [{ asset: 'USDT', walletBalance: wallet, marginBalance: wallet, availableBalance: wallet - margin }] }),
        privateDiagnostic: async () => ({ canTrade: true, positionMode: 'ONE_WAY', multiAssetsMargin: false,
          assets: [{ asset: 'USDT' }], exchangeSample: { tick: .01, step: .001, brackets: 1 } }),
        exchangeWithBrackets: async () => ({}), trading: noNetwork },
      events: { add: async (...args) => events.push(args) }, watchRows: [{ symbol: 'TESTUSDT' }], scan: async () => {},
      strategies: { setCooldown() {} }, exits: { restorePaper() {} },
      market: { active: false, connected: false, fresh: () => true, features: () => ({}),
        watch: async () => { e.market.active = true; e.market.connected = true; },
        stop: () => { e.market.active = false; e.market.connected = false; },
        snapshot: () => ({ state: e.market.connected ? 'CONNECTED' : 'DISCONNECTED', watched: ['TESTUSDT'] }) },
      reconcileLiveOnce: async () => { e.lastReconciliation = new Date(); e.liveAccount = { updatedAt: e.lastReconciliation }; return e.liveAccount; },
      snapshot: async () => {
        const financial = await e.financial(bot, views, { positionViews: views });
        return { state: bot.state, policy: bot.policy, capital: await e.portfolio.state('LIVE', e.policy(bot), financial, views) };
      },
    });
    engines.push(e); return e;
  }
  return { bot, ledger, history, views, policy, events, engine,
    cleanup: () => engines.forEach(e => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); }) };
}

test('98 allocated and 98 equity: real LIVE preflight and PLAY keep the financial baseline', async () => {
  const f = fixture(), e = f.engine();
  try { const result = await e.start(true); assert.equal(result.state, 'RUNNING'); near(result.capital.botEquity, 98);
    near(result.capital.authorizedCapital, 98); near(result.capital.riskBasis, 98); near(f.ledger.initialEquity, 98);
  } finally { f.cleanup(); }
});

test('98 to 95: STOP/PLAY preserves net loss, commissions, funding, initial equity and generation', async () => {
  const f = fixture({ net: -3 }), e = f.engine(), financialKeys = ['initialEquity', 'peakEquity', 'dailyStartEquity', 'weeklyStartEquity', 'manualReinvestedProfit'];
  const before = Object.fromEntries(financialKeys.map(k => [k, f.ledger[k]])), history = f.history.map(p => p.toJSON());
  try {
    for (let i = 0; i < 2; i++) {
      await e.start(true); const stopped = await e.stop(), resumed = await e.start(true);
      for (const cut of [stopped, resumed]) {
        near(cut.capital.botEquity, 95); near(cut.capital.realizedBotEquity, 95); near(cut.capital.capital, 95);
        near(cut.capital.authorizedCapital, 98); near(cut.capital.netPnl, -3); near(cut.capital.feesAccumulated, .1);
        near(cut.capital.fundingAccumulated, -.05); near(cut.capital.availableCapital, 95);
      }
    }
    assert.deepEqual(Object.fromEntries(financialKeys.map(k => [k, f.ledger[k]])), before);
    assert.deepEqual(f.history.map(p => p.toJSON()), history); assert.equal(f.bot.paperGeneration, 1);
  } finally { f.cleanup(); }
});

test('0.50% uses 95: all own risk budgets and sizing share the accounting basis, not allocation or wallet', async () => {
  const f = fixture({ net: -3 }), e = f.engine();
  try {
    const { capital } = await e.snapshot(); near(capital.riskBasis, 95);
    const op = { symbol: 'TESTUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90,
      entryReference: 100, stopPrice: 98, invalidationPrice: 98, targetCandidates: [104.4], expectedRR: 2.2,
      volatility: 1, spreadPct: .02, funding: 0, validUntil: 2000 };
    const plan = e.portfolio.plan(op, f.policy, capital, [], new Map(), { filters: [
      { filterType: 'MARKET_LOT_SIZE', stepSize: '.001', minQty: '.001', maxQty: '100' },
      { filterType: 'MIN_NOTIONAL', notional: '5' }] }, 1000);
    assert.equal(plan.accepted, true); near(plan.sizing.riskBeforeMultipliersUsd, .475);
    for (const [key, field] of [['MAX_RISK_PER_TRADE', 'maxRiskPerTradePct'], ['MAX_TOTAL_OPEN_RISK', 'maxTotalOpenRiskPct'],
      ['MAX_DIRECTIONAL_RISK', 'maxDirectionalRiskPct'], ['MAX_STRATEGY_RISK', 'maxStrategyRiskPct'],
      ['MAX_CORRELATED_RISK', 'maxCorrelatedRiskPct'], ['MAX_SYMBOL_RISK', 'maxSymbolRiskPct']]) {
      near(plan.sizing.budgets[key], 95 * f.policy[field] / 100);
    }
    assert.ok(plan.riskUsd <= .475); near(plan.quantity, .237); near(plan.notional, 23.7); assert.equal(plan.leverage, 1);
  } finally { f.cleanup(); }
});

for (const [mode, expected] of [['AUTOMATIC', 105], ['OFF', 98]]) {
  test(`98 to 105 with reinvestment ${mode}: STOP/PLAY preserves equity and the existing authorization policy`, async () => {
    const f = fixture({ net: 7, reinvestmentMode: mode }), e = f.engine();
    try { await e.start(true); await e.stop(); const { capital } = await e.start(true);
      near(capital.botEquity, 105); near(capital.authorizedCapital, expected); near(capital.capital, expected);
      near(capital.riskBasis, expected); near(f.ledger.initialEquity, 98);
    } finally { f.cleanup(); }
  });
}

test('95 equity with 20 reserved margin yields 75 available, without lowering equity or risk basis to 75', async () => {
  const f = fixture({ net: -3, margin: 20 }), e = f.engine();
  try { const { capital } = await e.snapshot(); near(capital.botEquity, 95); near(capital.capital, 95);
    near(capital.riskBasis, 95); near(capital.reservedMargin, 20); near(capital.cashFreeCapital, 75); near(capital.availableCapital, 75);
    near(capital.availableRisk, 95 * f.policy.maxTotalOpenRiskPct / 100 - .1);
  } finally { f.cleanup(); }
});

test('new backend runtime initializes then PLAY recovers persisted equity, fees, funding and risk baselines', async () => {
  const f = fixture({ net: -3 }), original = f.engine();
  try { const before = await original.start(true); await original.stop(); const restarted = f.engine();
    await restarted.initialize(); assert.equal(f.bot.state, 'STOPPED'); const after = await restarted.start(true);
    for (const field of ['initialEquity', 'botEquity', 'realizedBotEquity', 'netPnl', 'feesAccumulated', 'fundingAccumulated',
      'reservedMargin', 'availableCapital', 'riskBasis', 'peakBotEquity', 'dailyStartBotEquity', 'weeklyStartBotEquity']) {
      near(after.capital[field], before.capital[field]);
    }
    assert.equal(f.bot.paperGeneration, 1);
  } finally { f.cleanup(); }
});

test('restart with an existing position restores financial reserves and available margin from its remaining exposure', async () => {
  const f = fixture({ net: -3, margin: 20 }), original = f.engine();
  try {
    const before = await original.snapshot(), restarted = f.engine(); await restarted.initialize();
    const after = await restarted.snapshot();
    for (const field of ['botEquity', 'netPnl', 'feesAccumulated', 'fundingAccumulated', 'reservedMargin', 'availableCapital', 'riskBasis']) {
      near(after.capital[field], before.capital[field]);
    }
    near(after.capital.reservedMargin, 20); near(after.capital.availableCapital, 75);
    near(f.views[0].remainingQuantity, .2); near(f.ledger.initialEquity, 98);
  } finally { f.cleanup(); }
});

test('existing LIVE allocation preflight blocks a Binance account of 95 despite own operating capital of 95', async () => {
  const f = fixture({ net: -3, wallet: 95 }), e = f.engine();
  try { const readiness = await e.liveReadiness(e.policy(f.bot)); near(readiness.capital.capital, 95);
    const gate = readiness.checks.find(c => c.code === 'ALLOCATED_CAPITAL'); assert.equal(gate.ok, false);
    near(gate.details.allocatedCapital, 98); near(gate.details.requestedAvailable, 98);
    await assert.rejects(e.start(true), { code: 'LIVE_PREFLIGHT_FAILED' }); assert.equal(f.bot.state, 'STOPPED');
    near((await e.snapshot()).capital.botEquity, 95);
  } finally { f.cleanup(); }
});

test('same-day 98 to 95 hits the Moderate daily limit: STOP/PLAY/restart do not clear the loss or lock', async () => {
  const f = fixture({ net: -3, dailyStart: 98 }), e = f.engine();
  try {
    const { capital } = await e.snapshot(); near(capital.dailyLossPct, 3 / 98 * 100);
    near(capital.weeklyLossPct, 3 / 98 * 100); near(capital.drawdownPct, 3 / 98 * 100);
    assert.equal(capital.riskLockReason, 'DAILY_LOSS'); assert.equal(f.ledger.dailyLocked, true);
    await e.stop(); await assert.rejects(e.start(true), { code: 'LIVE_PREFLIGHT_FAILED' });
    const restarted = f.engine(); await restarted.initialize(); await assert.rejects(restarted.start(true), { code: 'LIVE_PREFLIGHT_FAILED' });
    near(f.ledger.dailyStartEquity, 98); assert.equal(f.ledger.dailyLocked, true); near(f.ledger.lastEquity, 95);
  } finally { f.cleanup(); }
});
