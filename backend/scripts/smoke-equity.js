const assert = require('node:assert/strict');
const db = require('../src/models');
const { AccountingService, initializePaper, financialMetrics, positionMetrics, transferPaperSettlement } = require('../src/services/accounting');
const { PortfolioRiskEngine } = require('../src/services/portfolio');
const { mergePolicy } = require('../src/services/policy');
const LearningEngine = require('../src/services/learning');

(async () => {
  if (!String(db.sequelize.config.database).startsWith('v3_finance_smoke_')) throw Error('This integration test requires a disposable v3_finance_smoke_ database.');
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  const accounting = new AccountingService(), risk = new PortfolioRiskEngine();
  const policy = mergePolicy({ allocatedCapital: 1500, maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3, maxDailyLossPct: 3, maxWeeklyLossPct: 6, maxDrawdownPct: 12 });
  await bot.update({ mode: 'PAPER', state: 'STOPPED', settlementAsset: 'USDC', policy, onboardingCompleted: true });
  const reset = async initial => { await bot.update({ policy: { ...policy, allocatedCapital: initial } }); await db.sequelize.transaction(t => initializePaper(bot, initial, t, true)); };
  const snapshot = async () => { const financial = await accounting.snapshot(bot, { accountEquity: Number(bot.paperBalance), accountAvailable: Number(bot.paperBalance) }, []); return risk.state('PAPER', bot.policy, financial, []); };
  const trade = async net => { await db.Position.create({ mode: 'PAPER', settlementAsset: 'USDC', paperGeneration: bot.paperGeneration, managedByBot: true, symbol: 'FIXTUREUSDC', strategy: 'TREND_PULLBACK', side: 'LONG', status: 'CLOSED', netPnl: net, closedAt: new Date(), openedAt: new Date() }); await bot.update({ paperBalance: Number(bot.paperBalance) + net }); };
  const results = {};
  for (const initial of [1500, 500]) {
    await reset(initial); const s = await snapshot();
    assert.equal(Number(bot.paperInitialEquity), initial); assert.equal(s.accountEquity, initial); assert.equal(s.botEquity, initial); assert.equal(s.freeCapital, initial); assert.equal(s.drawdownPct, 0); assert.equal(s.dayNet, 0); assert.equal(s.weekNet, 0); assert.equal(s.state, 'NORMAL');
    results[`firstRun${initial}`] = { equity: s.accountEquity, allocated: s.allocatedCapital, botEquity: s.botEquity, available: s.freeCapital, drawdown: s.drawdownPct, risk: s.state, openRiskLimit: s.riskMetrics.limits.maxOpenRisk, dailyLossLimit: s.riskMetrics.dailyLossLimit };
  }
  await reset(1500); await trade(100); const gain = await snapshot(); await bot.update({ policy: { ...bot.policy, allocatedCapital: 1000 } }); const smaller = await snapshot();
  assert.equal(smaller.botEquity, 1600); assert.equal(smaller.accountEquity, 1600); assert.equal(smaller.drawdownPct, gain.drawdownPct); assert.equal(smaller.dayNet, 100); assert.equal(smaller.freeCapital, 1000); results.afterProfitAllocation = 'PASS';
  const marked = financialMetrics({ accountEquity: 1625, accountAvailable: 1625, allocatedCapital: 1000, initialEquity: 1500, netPnl: 100, unrealizedPnl: 25, peakEquity: 1625, dailyStartEquity: 1500, weeklyStartEquity: 1500 });
  const report = await new LearningEngine().report('PAPER', marked);
  assert.equal(report.startingEquity, 1500); assert.equal(report.endingEquity, 1625); assert.equal(report.financialDailyPnl, 125); assert.equal(report.today.netPnl, 100); assert.equal(report.botDrawdownPct, 0); results.markToMarketDailyReport = 'PASS';
  await db.sequelize.transaction(async t => { await bot.update({ settlementAsset: 'USDT' }, { transaction: t }); await transferPaperSettlement(bot, 'USDC', t); });
  const changedAsset = await snapshot(); assert.equal(changedAsset.botEquity, 1600); assert.equal(changedAsset.dayNet, 100); assert.equal(changedAsset.drawdownPct, 0);
  await db.sequelize.transaction(async t => { await bot.update({ settlementAsset: 'USDC' }, { transaction: t }); await transferPaperSettlement(bot, 'USDT', t); });
  assert.equal((await snapshot()).botEquity, 1600); results.paperSettlementContinuity = 'PASS';
  await reset(1500); await trade(-30); const loss = await snapshot(); await bot.update({ policy: { ...bot.policy, allocatedCapital: 1000 } }); const lossSmaller = await snapshot(); assert.equal(lossSmaller.botEquity, 1470); assert.equal(lossSmaller.drawdownPct, loss.drawdownPct); assert.equal(lossSmaller.state, 'NORMAL'); results.afterLossAllocation = 'PASS';
  await reset(1500); await trade(-44); assert.equal((await snapshot()).state, 'NORMAL'); await trade(-1); assert.equal((await snapshot()).riskLockReason, 'DAILY_LOSS'); results.dailyBoundary = 'PASS';
  await reset(1500); await bot.update({ policy: { ...bot.policy, maxDailyLossPct: 20, maxWeeklyLossPct: 6 } }); await trade(-90); assert.equal((await snapshot()).riskLockReason, 'WEEKLY_LOSS'); results.weeklyBoundary = 'PASS';
  await reset(1500); await bot.update({ policy: { ...bot.policy, maxDailyLossPct: 30, maxWeeklyLossPct: 40 } }); await trade(-180); assert.equal((await snapshot()).riskLockReason, 'MAX_DRAWDOWN'); await bot.reload(); assert.equal((await snapshot()).riskLockReason, 'MAX_DRAWDOWN'); results.restart = 'PASS';
  await bot.update({ policy: { ...policy, allocatedCapital: 1000 } });
  await db.sequelize.transaction(t => initializePaper(bot, 3000, t, true));
  const largerWallet = await snapshot();
  assert.equal(largerWallet.accountEquity, 3000); assert.equal(largerWallet.botEquity, 1000); assert.equal(largerWallet.initialEquity, 1000); assert.equal(largerWallet.availableCapital, 1000); assert.equal(largerWallet.drawdownPct, 0); assert.equal(largerWallet.state, 'NORMAL'); results.paperAccount3kAllocation1k = 'PASS';
  for (const asset of ['USDT', 'USDC']) {
    const previous = bot.settlementAsset;
    await db.sequelize.transaction(async t => { await bot.update({ settlementAsset: asset }, { transaction: t }); await transferPaperSettlement(bot, previous, t); });
    const moved = await snapshot(); assert.equal(moved.accountEquity, 3000); assert.equal(moved.botEquity, 1000); assert.equal(moved.drawdownPct, 0); assert.equal(moved.dailyPnl, 0);
  }
  results.separateAccountBotSettlementContinuity = 'PASS';
  const live = financialMetrics({ accountEquity: 10000, accountAvailable: 8700, allocatedCapital: 2000, initialEquity: 2000, peakEquity: 2000, dailyStartEquity: 2000, weeklyStartEquity: 2000 }); assert.equal(live.botEquity, 2000); assert.equal(live.drawdownPct, 0); assert.equal(live.freeCapital, 2000); results.live10kAllocation2k = live;
  const liveBot = { ...bot.toJSON(), mode: 'LIVE', settlementAsset: 'USDC', policy: { ...policy, allocatedCapital: 2000 } };
  const actualLiveLedger = await accounting.snapshot(liveBot, { accountEquity: 10000, accountAvailable: 8700 }, []);
  assert.equal(actualLiveLedger.initialEquity, 2000); assert.equal(actualLiveLedger.botEquity, 2000); assert.equal(actualLiveLedger.drawdownPct, 0); assert.equal(actualLiveLedger.dailyPnl, 0);
  const externalOnly = await accounting.snapshot(liveBot, { accountEquity: 9000, accountAvailable: 7700 }, [{ settlementAsset: 'USDC', managedByBot: false, strategy: 'IMPORTED', margin: 500, unrealizedPnl: -1000 }]);
  assert.equal(externalOnly.botEquity, 2000); assert.equal(externalOnly.drawdownPct, 0); assert.equal(externalOnly.usedMargin, 0); assert.equal(externalOnly.availableCapital, 2000);
  await db.Position.create({ mode: 'LIVE', settlementAsset: 'USDC', managedByBot: true, symbol: 'MOCKUSDC', strategy: 'TREND_PULLBACK', side: 'LONG', status: 'CLOSED', netPnl: 100, closedAt: new Date(), openedAt: new Date() });
  liveBot.policy.allocatedCapital = 1000;
  const liveAfterAllocation = await accounting.snapshot(liveBot, { accountEquity: 9100, accountAvailable: 7800 }, []);
  assert.equal(liveAfterAllocation.botEquity, 2100); assert.equal(liveAfterAllocation.dailyPnl, 100); assert.equal(liveAfterAllocation.availableCapital, 1000); assert.equal(liveAfterAllocation.drawdownPct, 0); results.persistedLiveLedgerAndExternalOwnership = 'PASS';
  const imported = positionMetrics({ mode: 'LIVE', side: 'LONG', entryPrice: 120.96, remainingQuantity: 20.64, margin: 1248, initialRiskUsd: 100, netPnl: 0, exchangeSnapshot: { markPrice: 122, unrealizedPnl: 21.4656 } }); assert.equal(imported.unrealizedPnl, 21.4656); results.livePnl = 'PASS';
  console.log(JSON.stringify({ status: 'PASS', ...results }, null, 2));
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => db.sequelize.close());
