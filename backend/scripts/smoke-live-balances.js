const assert = require('node:assert/strict');
const db = require('../src/models');
const Engine = require('../src/services/engine');
const { PortfolioRiskEngine } = require('../src/services/portfolio');
const { financialMetrics } = require('../src/services/accounting');
const { mergePolicy } = require('../src/services/policy');
const { isExternal, externalPositionExposure } = require('../src/services/external-exposure');
const { validateAllocation } = require('../src/services/environment');

(async () => {
  if (process.env.ISOLATED_SMOKE !== '1' || !db.sequelize.config.database.startsWith('v3_finance_smoke_')) throw Error('Disposable database required');
  const risk = new PortfolioRiskEngine();
  const policy = { ...mergePolicy({ allocatedCapital: 7 }), settlementAsset: 'USDC' };
  const financial = (equity, available, allocated, margin = 0) => financialMetrics({ accountEquity: equity, accountAvailable: available, allocatedCapital: allocated, initialEquity: allocated, peakEquity: allocated, dailyStartEquity: allocated, weeklyStartEquity: allocated, usedMargin: margin, settlementAsset: 'USDC' });
  const external = (overrides = {}) => {
    const position = { mode: 'LIVE', settlementAsset: 'USDC', symbol: 'SOLUSDC', side: 'LONG', strategy: 'IMPORTED', managedByBot: false, quantity: 19.98, remainingQuantity: 19.98, entryPrice: 102.5, margin: 999, notional: 1998, plannedRiskUsd: 99.9, ...overrides };
    position.exchangeSnapshot = overrides.exchangeSnapshot || { markPrice: 100, unrealizedPnl: (100 - position.entryPrice) * position.remainingQuantity, liquidationPrice: 50, protectionSource: 'BINANCE' };
    return position;
  };
  const observed = await risk.state('LIVE', policy, financial(1198.79, 7.22, 7), [external()]);
  assert.equal(observed.openRisk, 0); assert.equal(observed.v3OpenRisk, 0); assert.equal(observed.longRisk, 0); assert.deepEqual(observed.strategyRisk, {});
  assert.equal(observed.netPnl, 0); assert.equal(observed.unrealizedPnl, 0); assert.equal(observed.accountEquity, 1198.79); assert.equal(observed.accountAvailable, 7.22); assert.equal(observed.freeCapital, 7);
  assert.equal(observed.riskMetrics.limits.maxOpenRisk, .105); assert.equal(observed.externalExposure.estimatedRisk, 99.9); assert.equal(observed.riskLockReason, 'EXTERNAL_EXPOSURE');
  validateAllocation(7, 7.22); assert.throws(() => validateAllocation(10, 7.22), e => e.code === 'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
  const roomyPolicy = { ...policy, allocatedCapital: 1000 };
  const smallExternal = external({ quantity: 4, remainingQuantity: 4, notional: 400, margin: 200, plannedRiskUsd: 20 });
  const roomy = await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), [smallExternal]);
  assert.equal(roomy.state, 'NORMAL'); assert.equal(roomy.freeCapital, 1000); assert.equal(roomy.openRisk, 0); assert.equal(roomy.externalExposure.estimatedRisk, 20);
  const empty = await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), []); assert.equal(empty.state, 'NORMAL');
  const insufficient = await risk.state('LIVE', { ...roomyPolicy, allocatedCapital: 1500 }, financial(10000, 1250, 1500), [smallExternal]); assert.equal(insufficient.riskLockReason, 'INSUFFICIENT_BINANCE_AVAILABLE');
  const op = { symbol: 'ETHUSDC', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90, entryReference: 100, stopPrice: 98, invalidationPrice: 98, expectedRR: 2.2, spreadPct: .01, funding: 0, validUntil: Date.now() + 60000 };
  const exchange = { filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '.01', minQty: '.01', maxQty: '100000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] };
  const plan = risk.plan(op, roomyPolicy, roomy, [smallExternal], new Map(), exchange);
  assert.equal(plan.accepted, true, JSON.stringify(plan)); assert.equal(plan.exposure.correlatedRisk, 0); assert.equal(plan.exposure.externalCorrelatedRisk, 20); assert.equal(plan.exposure.pairs[0].external, true);
  assert.equal(risk.plan({ ...op, symbol: 'SOLUSDC' }, policy, observed, [external()], new Map(), exchange).riskLockReason, 'EXTERNAL_POSITION_CONFLICT');
  const many = [smallExternal, smallExternal, smallExternal].map((p,i) => ({ ...p, symbol: `EXT${i}USDC` }));
  assert.equal(risk.plan(op, { ...roomyPolicy, maxOpenPositions: 1 }, await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), many), many, new Map(), exchange).accepted, true, 'External positions do not consume max V3 positions');
  const manyState = await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), many);
  assert.equal(risk.validatePostFill({ opportunity: op, fillPrice: 100, quantity: 2, leverage: 1, policy: { ...roomyPolicy, maxOpenPositions: 1 }, portfolio: manyState, positions: many, featureMap: new Map(), exchange }).accepted, true, 'Post-fill max positions also excludes external positions');
  const directional = external({ quantity: 23, remainingQuantity: 23, notional: 2300, plannedRiskUsd: 115 });
  const dirState = await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), [directional]);
  assert.equal(dirState.state, 'NORMAL'); assert.equal(risk.plan(op, roomyPolicy, dirState, [directional], new Map(), exchange).riskLockReason, 'DIRECTIONAL_EXPOSURE');
  const correlated = external({ quantity: 19, remainingQuantity: 19, notional: 1900, plannedRiskUsd: 95 });
  const corrState = await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), [correlated]);
  assert.equal(risk.plan(op, roomyPolicy, corrState, [correlated], new Map(), exchange).riskLockReason, 'CORRELATED_EXTERNAL_EXPOSURE');
  const own = { symbol: 'OWNUSDC', settlementAsset: 'USDC', managedByBot: true, strategy: 'BREAKOUT', side: 'SHORT', plannedRiskUsd: 15, margin: 50 };
  assert.equal((await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000, 50), [own])).riskLockReason, 'MAX_V3_OPEN_RISK');
  // Binance available is already net of used margin. Do not subtract it twice,
  // nor compare the original allocation to available after a V3 fill.
  assert.equal((await risk.state('LIVE', { ...roomyPolicy, maxTotalOpenRiskPct: 10 }, financial(10000, 50, 1000, 950), [{ ...own, margin: 950, plannedRiskUsd: 1 }])).state, 'NORMAL');
  const protectedExternal = external({ quantity: 4, remainingQuantity: 4, entryPrice: 99, notional: 400, currentStop: 98, exchangeSnapshot: { markPrice: 100, unrealizedPnl: 4, protectionSource: 'BINANCE', slOrderId: 'verified', liquidationPrice: 50 } });
  assert.equal(externalPositionExposure(protectedExternal).estimatedRisk, 8); assert.equal(externalPositionExposure(protectedExternal).riskSource, 'VERIFIED_BINANCE_STOP');
  assert.equal(externalPositionExposure({ ...protectedExternal, currentStop: 101 }).unsafe, true);
  assert.equal(externalPositionExposure({ ...protectedExternal, quantity: 'invalid', remainingQuantity: 'invalid' }).unsafe, true);
  const nearLiquidation = { ...protectedExternal, exchangeSnapshot: { ...protectedExternal.exchangeSnapshot, liquidationPrice: 99 } };
  assert.equal((await risk.state('LIVE', roomyPolicy, financial(10000, 1250, 1000), [nearLiquidation])).riskLockReason, 'EXTERNAL_EXPOSURE');
  const post = risk.validatePostFill({ opportunity: op, fillPrice: 100, quantity: 2, leverage: 1, policy: roomyPolicy, portfolio: { ...roomy, externalExposure: { ...roomy.externalExposure, accountRisk: 149, limits: { totalRisk: 150, directionalRisk: 110, correlatedRisk: 90 } } }, positions: [smallExternal], featureMap: new Map(), exchange });
  assert.equal(post.accepted, false); assert.ok(post.violations.includes('EXTERNAL_EXPOSURE'));
  // Run the actual readiness/reconciliation/snapshot path with a read-only
  // adapter. Every possible financial mutation throws, including mock START.
  let remote = [], accountEquity = 10000, available = 1250, writes = 0;
  const adapter = {
    filters: new Map(), account: async () => ({ assets: [{ asset: 'USDC', marginBalance: accountEquity, walletBalance: accountEquity, availableBalance: available }], positions: [] }),
    positions: async () => remote,
    exchange: async symbol => ({ symbol, marginAsset: 'USDC', tick: '.01', step: '.01' }), openOrders: async () => [],
    trades: async () => [], income: async () => [],
    privateDiagnostic: async () => ({ canTrade: true, positionMode: 'ONE_WAY', multiAssetsMargin: false, assets: [{ asset: 'USDC', accountEquity, availableBalance: available }], exchangeSample: { tick: '.01', step: '.01', brackets: 1 } })
  };
  for (const method of ['submit','cancel','configure','place','setLeverage','setMarginMode']) adapter[method] = async () => { writes++; throw Error('Read-only validation cannot mutate Binance'); };
  const engine = new Engine(adapter, { add: async () => {} }, { send: async () => {} });
  let readiness = await engine.liveReadiness(roomyPolicy);
  assert.equal(readiness.checks.filter(c => c.code !== 'SERVER_ENABLED').every(c => c.ok), true, JSON.stringify(readiness.checks));
  assert.equal(readiness.checks.find(c => c.code === 'ALLOCATED_CAPITAL').details.riskLockReason, null);
  remote = [{ symbol: 'SOLUSDC', positionSide: 'BOTH', positionAmt: '4', entryPrice: '102.5', markPrice: '100', unRealizedProfit: '-10', notional: '400', leverage: '2', marginType: 'isolated', isolatedWallet: '200', liquidationPrice: '50' }];
  readiness = await engine.liveReadiness(roomyPolicy);
  assert.equal(readiness.checks.filter(c => c.code !== 'SERVER_ENABLED').every(c => c.ok), true, JSON.stringify(readiness.checks));
  assert.equal(readiness.capital.openRisk, 0); assert.equal(readiness.capital.netPnl, 0); assert.equal(readiness.capital.unrealizedPnl, 0);
  const imported = await db.Position.findOne({ where: { mode: 'LIVE', managedByBot: false, symbol: 'SOLUSDC' } });
  assert.equal(imported.status, 'OPEN_UNPROTECTED'); assert.equal(Number(imported.initialRiskUsd), 0); assert.equal(engine.positionView(imported).currentR, null);
  accountEquity = 1198.79; available = 7.22; remote[0] = { ...remote[0], positionAmt: '19.98', unRealizedProfit: '-49.95', notional: '1998', isolatedWallet: '999' };
  readiness = await engine.liveReadiness(policy);
  assert.equal(readiness.capital.riskLockReason, 'EXTERNAL_EXPOSURE'); assert.equal(readiness.capital.openRisk, 0);
  assert.equal(readiness.checks.find(c => c.code === 'ALLOCATED_CAPITAL').ok, true); assert.equal(readiness.checks.find(c => c.code === 'EXTERNAL_POSITIONS').status, 'BLOCKED');
  readiness = await engine.liveReadiness({ ...policy, allocatedCapital: 10 });
  assert.equal(readiness.capital.riskLockReason, 'INSUFFICIENT_BINANCE_AVAILABLE'); assert.equal(readiness.checks.find(c => c.code === 'ALLOCATED_CAPITAL').ok, false);
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  await bot.update({ mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDC', policy, onboardingCompleted: true });
  // In-memory flag ONLY for this disposable mock; no real adapter/credentials,
  // no env change. Financial preflight must fail before STARTING or any order.
  const cfg = require('../src/config'), previousFlag = cfg.liveEnabled;
  try {
    cfg.liveEnabled = true;
    await assert.rejects(engine.start(true), error => error.code === 'LIVE_PREFLIGHT_FAILED' && error.riskLockReason === 'EXTERNAL_EXPOSURE' && error.expectedGuard === true);
    await bot.reload(); assert.equal(bot.state, 'STOPPED', 'A financial guard is not a technical DEGRADED state');
  } finally { cfg.liveEnabled = previousFlag; }
  await db.ExchangeCredential.create({ status: 'TEST_FIXTURE_ONLY', apiKeyMasked: 'fixture' });
  await db.Position.destroy({ where: { mode: 'LIVE', managedByBot: false } });
  try {
    await engine.initialize();
    const recovered = await engine.snapshot();
    assert.equal(recovered.capital.openRisk, 0); assert.equal(recovered.capital.riskLockReason, 'EXTERNAL_EXPOSURE');
    assert.equal(recovered.capital.externalExposure.count, 1, 'External position recovered before the first periodic timer');
    assert.equal(recovered.positions[0].external, true); assert.equal(recovered.positions[0].currentR, null);
  } finally { clearInterval(engine.reconcileTimer); engine.market.stop(); }
  assert.equal(writes, 0); assert.equal(isExternal(imported), true);
  console.log(JSON.stringify({ result: 'PASS', observed: { accountEquity: observed.accountEquity, binanceAvailable: observed.accountAvailable, allocatedV3: observed.allocatedCapital, availableV3: observed.freeCapital, v3OpenRisk: observed.openRisk, ownRiskLimit: observed.riskMetrics.limits.maxOpenRisk, externalEstimatedRisk: observed.externalExposure.estimatedRisk, externalAccountLimit: observed.externalExposure.limits.totalRisk, pnlV3: observed.netPnl + observed.unrealizedPnl, reason: observed.riskLockReason }, noExternal: 'NORMAL', compatibleExternal: 'NORMAL + accepted different symbol', insufficientAvailable: insufficient.riskLockReason, conflict: 'EXTERNAL_POSITION_CONFLICT', direction: 'DIRECTIONAL_EXPOSURE', correlation: 'CORRELATED_EXTERNAL_EXPOSURE', postFill: post.violations, actualReadiness: 'PASS (SERVER_ENABLED intentionally pending)', startBlockedWithoutDegradation: true, externalRecoveredBeforeTimer: true, financialMutations: writes }, null, 2));
})().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => db.sequelize.close());
