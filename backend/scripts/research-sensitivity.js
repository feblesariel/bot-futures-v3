const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/models');
const Binance = require('../src/services/binance');
const Secrets = require('../src/services/secrets');
const { ResearchService, simulate, metrics, walkForward } = require('../src/services/research');
const { mergePolicy } = require('../src/services/policy');
(async () => {
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  const policy = mergePolicy(bot.policy), publicClient = new Binance(new Secrets(), { add: async () => {} });
  for (const method of ['submit', 'configure', 'cancel', 'assertTrading']) publicClient[method] = async () => { throw Error('RESEARCH_WRITE_GUARD'); };
  const research = new ResearchService(publicClient);
  const recent = await db.Position.findOne({ where: { mode: 'PAPER', strategy: 'TREND_PULLBACK' }, order: [['id', 'DESC']] });
  const symbol = recent?.symbol || `BTC${bot.settlementAsset}`;
  const to = Date.now(), day = 86400000, evaluationFrom = to - 7 * day, split = to - 3 * day;
  console.log(`Research public history: ${symbol}; 21 days + 10 days warm-up; production configuration remains unchanged.`);
  const [rows, funding] = await Promise.all([research.candles(symbol, to - 31 * day, to), research.funding(symbol, to - 31 * day, to)]);
  const variants = [];
  for (const strategy of ['TREND_PULLBACK', 'MEAN_REVERSION', 'BREAKOUT']) variants.push({ strategy, parameter: 'BASELINE', value: null, policy });
  for (const [strategy, parameter, lower, higher] of [
    ['TREND_PULLBACK', 'pullbackAtr', .9, 1.3],
    ['TREND_PULLBACK', 'recoveryRsiLong', 46, 50],
    ['TREND_PULLBACK', 'stopAtrBuffer', .35, .55],
    ['MEAN_REVERSION', 'overbought', 73, 77],
    ['BREAKOUT', 'minVolumeRatio', 1.1, 1.4],
  ]) for (const value of [lower, higher]) {
    const next = structuredClone(policy); next.strategyPolicies[strategy][parameter] = value;
    variants.push({ strategy, parameter, currentValue: policy.strategyPolicies[strategy][parameter], value, policy: next });
  }
  const results = [];
  for (const variant of variants) {
    const result = simulate(symbol, rows, variant.policy, variant.strategy, evaluationFrom, funding);
    const inSample = simulate(symbol, rows.filter(t => Number(t.openTime) < split), variant.policy, variant.strategy, evaluationFrom, funding).metrics;
    const outOfSample = simulate(symbol, rows, variant.policy, variant.strategy, split, funding).metrics;
    results.push({ strategy: variant.strategy, parameter: variant.parameter, currentValue: variant.currentValue, candidateValue: variant.value, metrics: result.metrics, inSample, outOfSample, confidence: outOfSample.trades < 30 ? 'INSUFFICIENT DATA' : 'WEAK' });
    console.log(JSON.stringify({ strategy: variant.strategy, parameter: variant.parameter, value: variant.value, trades: result.metrics.trades, expectancyR: result.metrics.expectancyR, oosTrades: outOfSample.trades }));
    await new Promise(resolve => setImmediate(resolve));
  }
  const walk = walkForward(symbol, rows, policy, 'AUTO', { trainDays: 7, testDays: 3, stepDays: 3 }, funding);
  const artifact = { generatedAt: new Date().toISOString(), symbol, settlementAsset: bot.settlementAsset, candles: rows.length, resolution: '1m', evaluationFrom: new Date(evaluationFrom), split: new Date(split), to: new Date(to), fundingEvents: funding.length, results, walkForward: walk, productionConfigChanged: false, configurationsEvaluated: variants.length, limitations: ['Research infers intrabar order from 1m OHLC; stop wins ambiguous SL/TP same-bar.', 'Spread/liquidity are research assumptions, not historical order-book reconstruction.', 'Risk portfolio research is a post-simulation filter, not a shared event-driven multi-symbol wallet.', 'The local sensitivity is descriptive; the holdout was inspected across variants and is not independent validation for promotion.', 'No statistically reliable tuning recommendation is made from fewer than 30 OOS trades.'] };
  const dir = path.resolve(__dirname, '../../reports'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'sensitivity-results.json'), JSON.stringify(artifact, null, 2));
  console.log(JSON.stringify({ report: 'reports/sensitivity-results.json', variants: results.length, windows: walk.windows.length, aggregateOos: walk.aggregateOos, warnings: walk.warnings }, null, 2));
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => db.sequelize.close());
