const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const db = require('../src/models');
const Events = require('../src/services/events');
const Engine = require('../src/services/engine');
const { calculate } = require('../src/services/features');
const { classify } = require('../src/services/regime');
const { StrategyEngine, opportunity } = require('../src/services/strategies');
const scoring = require('../src/services/scoring');
const { mergePolicy } = require('../src/services/policy');

const symbols = ['TSTSOLUSDT', 'TSTBTCUSDT', 'TSTETHUSDT', 'TSTXRPUSDT', 'TSTBADUSDT'];
const active = ['PENDING_ENTRY', 'OPEN_UNPROTECTED', 'OPEN_PROTECTED', 'CLOSING', 'RECONCILING'];
const exchange = symbol => ({
  symbol,
  eligible: true,
  quoteVolume: 2e9,
  liquidityProxy: 2e12,
  spreadPct: 0.01,
  funding: 0.0001,
  nextFundingTime: Date.now() + 3600000,
  filters: [
    { filterType: 'PRICE_FILTER', tickSize: '0.01' },
    { filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000000' },
    { filterType: 'MIN_NOTIONAL', notional: '5' }
  ],
  brackets: [{ notionalFloor: 0, notionalCap: 10000000, initialLeverage: 20, maintMarginRatio: 0.005 }]
});

function candles({ trend = 0.08, base = 100, volume = 1000, count = 120 } = {}) {
  const rows = [];
  let close = base;
  for (let index = 0; index < count; index += 1) {
    const previous = close;
    close = previous + trend + Math.sin(index / 4) * 0.035;
    rows.push({
      openTime: 1700000000000 + index * 300000,
      open: previous,
      high: Math.max(previous, close) + 0.22,
      low: Math.min(previous, close) - 0.22,
      close,
      volume: index === count - 1 ? volume * 1.8 : volume * (1 + Math.sin(index / 7) * 0.08)
    });
  }
  return rows;
}

function baseFeatures() {
  const frame = calculate(candles());
  return {
    '5m': { ...frame, close: 101.2, ema20: 100.8, ema50: 100.1, rsi: 58, roc5: 0.6, volumeRatio: 1.8, atr: 0.7, atrPct: 0.7, recentLow: 99.5, recentHigh: 101.3, rangeLow: 98.8, rangeHigh: 102, compression: 0.7 },
    '15m': { ...frame, close: 100.4, ema20: 100.2, ema50: 99.4, rsi: 53, roc5: 0.1, atr: 0.8, atrPct: 0.8, recentLow: 98.9, recentHigh: 101.7, rangeLow: 98.5, rangeHigh: 102, higherLow: true, lowerHigh: false, compression: 0.75 },
    '1h': { ...frame, close: 104, ema20: 102, ema50: 99, ema20Slope: 0.35, ema50Slope: 0.16, atr: 1.1, atrPct: 1.05, atrPercentile: 55 },
    '4h': { ...frame, close: 108, ema20: 104, ema50: 98, ema20Slope: 0.28, ema50Slope: 0.12, atr: 2.2, atrPct: 2.04, atrPercentile: 58 }
  };
}

function market(symbol) {
  return { ...exchange(symbol), bid: 101.19, ask: 101.21, topBookNotional: 2e6 };
}

function candidate(symbol, strategy, direction, scoreHint, features = baseFeatures()) {
  const entry = 100;
  const stop = direction === 'LONG' ? 98 : 102;
  const target = direction === 'LONG' ? 104.6 : 95.4;
  const item = opportunity({
    symbol,
    strategy,
    direction,
    regime: { name: direction === 'LONG' ? 'TREND_UP' : 'TREND_DOWN', confidence: 88 },
    features,
    market: market(symbol),
    entry,
    stop,
    target,
    policy: mergePolicy({ opportunityTtlMinutes: 10 }),
    reasons: [`Fixture autónomo ${strategy}.`],
    risks: ['El setup puede invalidarse en el Stop Loss estructural.'],
    quality: { setup: scoreHint, structure: scoreHint, momentum: scoreHint, volatility: 85 }
  });
  return scoring.score(item);
}

async function cleanup() {
  const positions = await db.Position.findAll({ where: { symbol: symbols } });
  const ids = positions.map(position => position.id);
  if (ids.length) {
    await db.Fill.destroy({ where: { positionId: ids } });
    await db.Order.destroy({ where: { positionId: ids } });
  }
  await db.Decision.destroy({ where: { symbol: symbols } });
  await db.Opportunity.destroy({ where: { symbol: symbols } });
  await db.Position.destroy({ where: { symbol: symbols } });
}

async function main() {
  if (process.env.SMOKE_ALLOW_PAPER_DB !== '1') throw Error('Use only an isolated PAPER database (SMOKE_ALLOW_PAPER_DB=1).');
  await db.sequelize.authenticate();
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  assert(bot, 'migrations/configuration required');
  assert.equal(bot.mode, 'PAPER');
  const original = { state: bot.state, policy: bot.policy, paperBalance: bot.paperBalance };
  const events = new Events();
  const fakeBinance = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : key === 'filters' ? new Map() : async () => { throw Error(`PAPER called private Binance method ${String(key)}`); } });
  const telegram = { send: async () => ({ ok: false, disabled: true }) };
  const engine = new Engine(fakeBinance, events, telegram);
  const report = { pipeline: {}, ranking: {}, exits: {}, multiPosition: {}, postFillRisk: {} };
  try {
    await cleanup();
    const policy = mergePolicy({
      ...bot.policy,
      allocatedCapital: 5000,
      maxOpenPositions: 1,
      maxRiskPerTradePct: 0.5,
      maxTotalOpenRiskPct: 1.5,
      maxDirectionalRiskPct: 1.1,
      maxStrategyRiskPct: 0.9,
      maxCorrelatedRiskPct: 0.9,
      maxSymbolRiskPct: 0.5,
      minScore: 60,
      symbolCooldownMinutes: 0,
      paperSlippagePct: 0.02,
      paperAdaptiveSlippageMaxPct: 0.02
    });
    await bot.update({ state: 'RUNNING', policy, paperBalance: 5000 });

    const computed = calculate(candles());
    assert(computed.rsi > 0 && computed.atr > 0 && computed.ema20 > 0);
    const trendFeatures = baseFeatures();
    const regime = classify(trendFeatures);
    assert.equal(regime.name, 'TREND_UP');
    const strategy = new StrategyEngine();
    const detected = strategy.detectDetailed('TSTSOLUSDT', regime, trendFeatures, market('TSTSOLUSDT'), policy);
    assert(detected.opportunities.some(item => item.strategy === 'TREND_PULLBACK'));
    const uncertain = strategy.detectDetailed('TSTBADUSDT', { name: 'UNCERTAIN', confidence: 30, volatility: 'NORMAL' }, trendFeatures, market('TSTBADUSDT'), policy);
    assert.equal(uncertain.opportunities.length, 0);
    report.pipeline = {
      featureEngine: { rsi: computed.rsi, atr: computed.atr, ema20: computed.ema20 },
      regime,
      selectedStrategies: detected.selections,
      detected: detected.opportunities.map(item => ({ strategy: item.strategy, direction: item.direction, stop: item.stopPrice, target: item.targetCandidates[0] })),
      noTrade: uncertain.outcomes
    };

    engine.market.lock = false;
    engine.market.fresh = () => true;
    engine.market.timeframeFresh = () => true;
    const candidates = [
      candidate('TSTSOLUSDT', 'TREND_PULLBACK', 'LONG', 82),
      candidate('TSTBTCUSDT', 'BREAKOUT', 'LONG', 98),
      candidate('TSTETHUSDT', 'MEAN_REVERSION', 'SHORT', 76)
    ];
    engine.universe.rows = candidates.map(item => market(item.symbol));
    for (const item of candidates) {
      const features = item.featuresSnapshot;
      engine.features.set(item.symbol, features);
      engine.regimes.set(item.symbol, { name: item.regime, confidence: item.regimeConfidence });
      engine.market.books.set(item.symbol, { '5m': [{ close: item.entryReference }] });
      await engine.persistOpportunity(item, 'WATCHING');
      engine.opportunities.set(item.id, item);
    }
    await engine.decide();
    const opened = await db.Position.findAll({ where: { symbol: symbols, status: 'OPEN_PROTECTED' } });
    const diagnosticDecisions = await db.Decision.findAll({ where: { symbol: candidates.map(item => item.symbol) }, order: [['id', 'ASC']] });
    assert.equal(opened.length, 1, JSON.stringify(diagnosticDecisions.map(item => ({ symbol: item.symbol, status: item.status, reasons: item.reasons }))));
    assert.equal(opened[0].symbol, 'TSTBTCUSDT');
    const rankDecisions = await db.Decision.findAll({ where: { symbol: candidates.map(item => item.symbol) }, order: [['id', 'ASC']] });
    assert(rankDecisions.some(item => item.status === 'EXECUTED' && item.symbol === 'TSTBTCUSDT'));
    assert(rankDecisions.filter(item => item.symbol !== 'TSTBTCUSDT').every(item => item.status === 'REJECTED_EXPOSURE'));
    report.ranking = {
      input: candidates.map(item => ({ symbol: item.symbol, score: item.score })),
      selected: opened[0].symbol,
      decisions: rankDecisions.map(item => ({ symbol: item.symbol, status: item.status, reasons: item.reasons.items }))
    };

    const position = opened[0];
    const entry = Number(position.entryPrice);
    const riskUnit = Math.abs(entry - Number(position.stopPrice));
    await engine.exits.onPrice(position.symbol, entry + riskUnit * 1.6);
    await position.reload();
    assert.equal(position.status, 'OPEN_PROTECTED');
    assert.equal(position.partialTaken, true);
    assert(Number(position.remainingQuantity) < Number(position.quantity));
    const stopAfterPartial = Number(position.currentStop);
    assert(stopAfterPartial >= entry);
    await engine.exits.onPrice(position.symbol, Number(position.targetPrice) * 1.001);
    await position.reload();
    assert.equal(position.status, 'CLOSED');
    assert(Number.isFinite(Number(position.realizedR)));
    assert(Number(position.mfe) > 0);
    report.exits = {
      partialTaken: position.partialTaken,
      breakEvenStop: stopAfterPartial,
      closeReason: position.closeReason,
      netPnl: Number(position.netPnl),
      realizedR: Number(position.realizedR),
      mfe: Number(position.mfe),
      mae: Number(position.mae),
      fills: await db.Fill.count({ where: { positionId: position.id } })
    };

    const multiPolicy = mergePolicy({ ...policy, maxOpenPositions: 3, maxTotalOpenRiskPct: 2, maxDirectionalRiskPct: 1.5, maxStrategyRiskPct: 1, maxCorrelatedRiskPct: 1.2 });
    await bot.update({ policy: multiPolicy, state: 'RUNNING' });
    const multi = [
      candidate('TSTSOLUSDT', 'TREND_PULLBACK', 'LONG', 95),
      candidate('TSTETHUSDT', 'MEAN_REVERSION', 'SHORT', 94),
      candidate('TSTXRPUSDT', 'BREAKOUT', 'LONG', 93)
    ];
    engine.universe.rows = multi.map(item => market(item.symbol));
    for (let index = 0; index < multi.length; index += 1) {
      const item = multi[index];
      const returns = Array.from({ length: 60 }, (_, i) => ({ time: i*3600000+1, value: Math.sin(i * (index + 1) * 0.7) / 100 }));
      item.featuresSnapshot['1h'].returns = returns;
      item.features = item.featuresSnapshot;
      engine.features.set(item.symbol, item.featuresSnapshot);
      engine.regimes.set(item.symbol, { name: item.regime, confidence: item.regimeConfidence });
      engine.market.books.set(item.symbol, { '5m': [{ close: item.entryReference }] });
      await engine.persistOpportunity(item, 'WATCHING');
      engine.opportunities.set(item.id, item);
    }
    await engine.decide();
    const multiOpened = await db.Position.findAll({ where: { symbol: multi.map(item => item.symbol), status: 'OPEN_PROTECTED' } });
    const multiDecisions = await db.Decision.findAll({ where: { symbol: multi.map(item => item.symbol) }, order: [['id', 'DESC']], limit: 12 });
    assert.equal(multiOpened.length, 3, JSON.stringify(multiDecisions.map(item => ({symbol:item.symbol,status:item.status,reasons:item.reasons,proposal:item.proposal}))));
    const aggregateRisk = multiOpened.reduce((sum, item) => sum + Number(item.plannedRiskUsd), 0);
    assert(aggregateRisk <= 5000 * multiPolicy.maxTotalOpenRiskPct / 100 + 1e-8);
    report.multiPosition = { count: multiOpened.length, symbols: multiOpened.map(item => item.symbol), aggregateRisk };
    for (const item of multiOpened) await engine.execution.closePaper(item, Number(item.entryPrice), 'SMOKE_CLEANUP');

    const strictPolicy = mergePolicy({ ...policy, paperSlippagePct: 2, paperAdaptiveSlippageMaxPct: 0, maxOpenPositions: 3 });
    await bot.update({ policy: strictPolicy, state: 'RUNNING' });
    const bad = candidate('TSTBADUSDT', 'BREAKOUT', 'LONG', 100);
    engine.universe.rows = [market(bad.symbol)];
    engine.features.set(bad.symbol, bad.featuresSnapshot);
    engine.regimes.set(bad.symbol, { name: bad.regime, confidence: bad.regimeConfidence });
    engine.market.books.set(bad.symbol, { '5m': [{ close: bad.entryReference }] });
    await engine.persistOpportunity(bad, 'WATCHING');
    await engine.decide(bad);
    const rejected = await db.Decision.findOne({ where: { symbol: bad.symbol }, order: [['id', 'DESC']] });
    assert.equal(rejected.status, 'REJECTED_POST_FILL_RISK');
    assert.equal(await db.Position.count({ where: { symbol: bad.symbol, status: active } }), 0);
    report.postFillRisk = { status: rejected.status, reasons: rejected.reasons.items, positionCreated: false };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await cleanup();
    await bot.update(original);
    engine.market.stop();
    await db.sequelize.close();
  }
}

main().catch(error => {
  console.error('Autonomous smoke failed:', error.stack || error.message);
  process.exitCode = 1;
});
