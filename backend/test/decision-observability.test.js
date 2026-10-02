const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const db = require('../src/models');
const { Op } = require('sequelize');
const { StrategyEngine } = service('strategies');
const { mergePolicy } = service('policy');
const Engine = service('engine');
const lifecycle = service('opportunity-lifecycle');
const observation = service('decision-observability');
const view = service('decision-view');
const at = Date.UTC(2026, 9, 1, 7, 30);
const market = { eligible: true, settlementAsset: 'USDT', quoteVolume: 1e9, spreadPct: .01, funding: 0 };
const range = { name: 'RANGE', confidence: 25, volatility: 'NORMAL' }, trend = { name: 'TREND_UP', confidence: 80, volatility: 'NORMAL' };
function policy(strategy = 'MEAN_REVERSION') {
  return mergePolicy({ strategyEngineVersion: '3.1', strategyPolicies: Object.fromEntries(['MEAN_REVERSION', 'TREND_PULLBACK', 'BREAKOUT'].map(name => [name, { enabled: name === strategy }])) });
}
function features(rsi = 55) {
  const f = { close: 101.2, open: 100, high: 102, low: 99, ema20: 101.1, ema50: 99, atr: 2, atrPct: 1, atrPercentile: 50, relativeAtrPercentile: 50, emaSeparationAtr: 1.05, directionalEfficiency: .8, rsi, roc5: .3, volumeRatio: 1, volumeRatioRaw: 1, openTime: at - 60000, rangeHigh: 101, rangeLow: 95, recentLow: 99, recentHigh: 103, higherLow: true, lowerHigh: false, compression: .6, atrExpansionRatio: 1.3, bodyToRange: .8, closeLocation: .9, returns: [] };
  return { '5m': { ...f, ema20: 100.9 }, '15m': { ...f }, '1h': { ...f }, '4h': { ...f } };
}
function persistence(p = policy()) {
  const records = [], events = [], bot = { mode: 'LIVE', settlementAsset: 'USDT', policy: p };
  resetModels({ Opportunity: {
    findOne: async () => null,
    findOrCreate: async ({ where, defaults }) => { const old = records.find(item => item.opportunityKey === where.opportunityKey); if (old) return [old, false]; const item = row({ id: records.length + 1, ...defaults }); records.push(item); return [item, true]; },
    findByPk: async id => records.find(item => item.id === id),
    findAll: async () => records,
  } });
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { config: async () => bot, policy: () => p, cycleId: 'fixture', strategies: new StrategyEngine(), events: { add: async (...args) => events.push(args) }, telegram: noNetwork });
  return { engine, records, events, bot, p };
}
function mrDetected(engine = new StrategyEngine(), p = policy()) {
  const f = features(30); f['15m'].rangeHigh = 110;
  for (const [rsi, offset] of [[30, 0], [24.9, 1000], [24.46, 2000]]) { f['5m'].rsi = rsi; engine.detectDetailed('LINKUSDT', range, f, market, p, at + offset); }
  f['5m'].rsi = 31.82;
  const result = engine.detectDetailed('LINKUSDT', range, f, market, p, at + 3000);
  return { engine, p, f, result, op: result.detected[0] };
}
for (const status of ['DETECTED', 'WATCHING', 'READY']) test(`${status} is active even before maintenance audits a reached TTL`, () => assert.equal(lifecycle.isActiveOpportunity({ status, validUntil: new Date(0) }), true));
for (const status of ['EXECUTED', 'REJECTED', 'REJECTED_LOW_SCORE', 'EXPIRED', 'INVALIDATED', 'COOLDOWN']) test(`${status} is terminal, never active`, () => assert.equal(lifecycle.isActiveOpportunity({ status }), false));

test('dashboard dataset and paginated active decisions use the same lifecycle predicate and scope', async () => {
  const data = ['DETECTED', 'WATCHING', 'READY', 'EXPIRED', 'EXECUTED'].map((status, index) => row({ id: index + 1, status, mode: 'LIVE', settlementAsset: 'USDT' })), queries = [];
  const select = where => data.filter(item => where.status.includes(item.status));
  resetModels({ Opportunity: { findAll: async query => { queries.push(query.where); return select(query.where); }, count: async ({ where }) => select(where).length } });
  const bot = { mode: 'LIVE', settlementAsset: 'USDT' }, dashboard = await view.activeDecisions(bot), page = await view.opportunitiesPage(bot);
  assert.equal(dashboard.total, 3); assert.equal(page.total, dashboard.total); assert.deepEqual(page.rows.map(item => item.id), dashboard.rows.map(item => item.id));
  assert.deepEqual(queries[0], queries[1]); assert.equal(queries[0].validUntil, undefined);
});
test('MR recovery creates persisted confirmation start and exact lost-condition evidence, then auditable expiry', async () => {
  const x = persistence(), detected = mrDetected(x.engine.strategies, x.p);
  await x.engine.persistOpportunity(detected.op, 'DETECTED');
  const before = observation.capture(x.engine.strategies, 'LINKUSDT');
  detected.f['5m'].rsi = 28.9;
  const result = x.engine.strategies.detectDetailed('LINKUSDT', range, detected.f, market, x.p, at + 4000);
  x.engine.observeDetection(before, result, 'LINKUSDT', detected.f, x.p, at + 4000);
  await Promise.all([...x.engine.observationJobs]);
  const record = x.records[0], reset = record.decisionHistory.lifecycle.find(item => item.type === 'CONFIRMATION_RESET');
  assert.equal(reset.code, 'RSI_RECOVERY_LOST');
  assert.deepEqual(reset.evidence.failures[0], { code: 'RSI_RECOVERY_LOST', reason: 'Recovery RSI perdió su trail', previousValue: 31.82, currentValue: 28.9, requiredValue: 29.46, threshold: 5 });
  assert.ok(record.decisionHistory.lifecycle.some(item => item.type === 'CONFIRMATION_STARTED'));
  assert.equal(record.status, 'INVALIDATED'); // Lost UUID ends its observation, without changing detector state.
  assert.match(record.decisionHistory.terminal.reason, /Confirmación perdida/);
  assert.equal(x.engine.strategies.alphaPending.size, 0);
  // A fresh independent signal can still expire normally.
  const next = { ...detected.op, id: 'fresh-expiry', timestamp: at + 5000, validUntil: at + 10000 };
  const expiring = await x.engine.persistOpportunity(next, 'DETECTED');
  await x.engine.expireOpportunities(x.bot, detected.op.validUntil + 1);
  assert.equal(record.status, 'INVALIDATED'); assert.equal(expiring.status, 'EXPIRED');
  assert.match(view.detail(expiring).conclusion, /no consiguió confirmación dentro del tiempo permitido/);
  const expiry = expiring.decisionHistory.lifecycle.find(item => item.type === 'OPPORTUNITY_EXPIRED');
  assert.equal(expiry.evidence.thresholdMinutes, x.p.opportunityTtlMinutes); assert.equal(expiry.evidence.previousStatus, 'DETECTED');
});
test('confirmation confirmed, status transitions and score are recorded once across identical ticks', async () => {
  const x = persistence(), detected = mrDetected(x.engine.strategies, x.p);
  await x.engine.persistOpportunity(detected.op, 'DETECTED');
  const raw = x.engine.strategies.detectDetailed('LINKUSDT', range, detected.f, market, x.p, at + 18000).opportunities[0];
  assert.ok(raw); const op = { ...raw, score: 61.59, scoreBreakdown: { setup: 7 } };
  for (let i = 0; i < 12; i++) await x.engine.persistOpportunity(op, 'WATCHING');
  const history = x.records[0].decisionHistory;
  assert.equal(history.lifecycle.filter(item => item.type === 'CONFIRMATION_CONFIRMED').length, 1);
  assert.equal(history.lifecycle.filter(item => item.type === 'SCORE_CALCULATED').length, 1);
  assert.deepEqual(history.items.map(item => item.status), ['DETECTED', 'WATCHING']);
  assert.equal(history.policySnapshot.minScore, x.p.minScore);
});
test('TP uses existing trace and persists exact momentum reset without changing returned signals', () => {
  const p = policy('TREND_PULLBACK'), engine = new StrategyEngine(), f = features();
  for (const [price, offset, roc] of [[102, 0, .3], [100.5, 30000, -.2], [101.2, 90000, .3]]) {
    for (const frame of Object.values(f)) frame.close = price; f['5m'].roc5 = roc;
    engine.detectDetailed('TESTUSDT', trend, f, market, p, at + offset);
  }
  const before = observation.capture(engine, 'TESTUSDT'); assert.equal(before.pending.size, 1);
  const events = observation.initialEvents([...before.pending.values()][0], at + 90000);
  assert.ok(events.some(item => item.type === 'PULLBACK_OBSERVED')); assert.ok(events.some(item => item.type === 'MOMENTUM_RECOVERED'));
  f['5m'].roc5 = -.1; const result = engine.detectDetailed('TESTUSDT', trend, f, market, p, at + 90001);
  assert.equal(result.opportunities.length, 0);
  const reset = observation.confirmationChanges(before, engine, result, 'TESTUSDT', f, p, at + 90001)[0];
  assert.equal(reset.event.code, 'MOMENTUM_LOST'); assert.equal(reset.event.evidence.failures[0].currentValue.roc5, -.1);
});
test('BO records actual range/ATR/volume evidence and exact ATR condition loss', () => {
  const p = policy('BREAKOUT'), engine = new StrategyEngine(), f = features();
  const result = engine.detectDetailed('TESTUSDT', trend, f, market, p, at);
  const events = observation.initialEvents(result.detected[0], at); assert.equal(events.find(item => item.type === 'BREAKOUT_DETECTED').evidence.compression, .6);
  const before = observation.capture(engine, 'TESTUSDT'); f['5m'].atrExpansionRatio = .9;
  const after = engine.detectDetailed('TESTUSDT', trend, f, market, p, at + 1);
  const reset = observation.confirmationChanges(before, engine, after, 'TESTUSDT', f, p, at + 1)[0].event;
  assert.equal(reset.code, 'ATR_EXPANSION_LOST'); assert.equal(reset.evidence.failures[0].threshold, p.strategyPolicies.BREAKOUT.minAtrExpansionRatio);
});
test('reset caused by selector ineligibility preserves actual selector reason', () => {
  const x = mrDetected(), before = observation.capture(x.engine, 'LINKUSDT');
  const result = x.engine.detectDetailed('LINKUSDT', trend, x.f, market, x.p, at + 4000);
  const reset = observation.confirmationChanges(before, x.engine, result, 'LINKUSDT', x.f, x.p, at + 4000)[0].event;
  assert.equal(reset.code, 'REGIME_NO_LONGER_ELIGIBLE'); assert.match(reset.reason, /tendencia direccional/);
});
test('duplicate reset produces one history event and leaves pipeline state unchanged', async () => {
  const x = persistence(), record = row({ id: 1, status: 'DETECTED', decisionHistory: { items: [] } }); x.records.push(record);
  const event = { key: 'reset:one', type: 'CONFIRMATION_RESET', code: 'FRESHNESS_LOST' };
  for (let i = 0; i < 10; i++) x.engine.observeOpportunity({ dbId: 1 }, event);
  await Promise.all([...x.engine.observationJobs]);
  assert.equal(record.decisionHistory.lifecycle.length, 1); assert.equal(record.status, 'DETECTED');
});
test('expiry never overwrites an executed opportunity and preserves old history', async () => {
  const x = persistence(), old = { status: 'DETECTED', at: '2026-01-01' };
  const executed = row({ id: 1, status: 'EXECUTED', validUntil: new Date(0), decisionHistory: { items: [old] } }), watching = row({ id: 2, status: 'WATCHING', validUntil: new Date(0), features: { signalConfirmation: { confirmationAt: 1 } }, decisionHistory: { items: [old] } });
  x.records.push(executed, watching); await x.engine.expireOpportunities(x.bot, at);
  assert.equal(executed.status, 'EXECUTED'); assert.deepEqual(watching.decisionHistory.items[0], old); assert.match(watching.decisionHistory.terminal.reason, /antes de la ejecución/);
});

test('expiration of older opportunities never invents a missing confirmation result', async () => {
  const x = persistence(), legacy = row({ id: 1, status: 'DETECTED', validUntil: new Date(0), decisionHistory: { items: [] } });
  x.records.push(legacy); await x.engine.expireOpportunities(x.bot, at);
  const result = view.detail(legacy);
  assert.match(result.conclusion, /No disponible la evidencia histórica de confirmación/);
  assert.doesNotMatch(result.conclusion, /no consiguió confirmación/);
});
test('historical missing evidence stays missing, score never implies a passed filter', () => {
  const result = view.detail({ id: 1, status: 'REJECTED_SETUP_NO_LONGER_VALID', score: '61.59', decisionHistory: { items: [{ status: 'WATCHING', at: new Date(at) }] } }, [{ id: 55, status: 'REJECTED_SETUP_NO_LONGER_VALID', reasons: { items: ['La confirmación vigente desapareció o se reinició.'] } }]);
  assert.equal(result.policyValues, null); assert.equal(result.scoreMin, null); assert.ok(result.missingEvidence.length);
  assert.equal(result.checklist.find(item => item.key === 'score').state, 'NOT_EVALUATED'); assert.equal(result.checklist.find(item => item.key === 'risk').state, 'NOT_EVALUATED');
  assert.match(result.conclusion, /confirmación vigente desapareció/);
});
test('historical pages are bounded and filters retain terminal codes', async () => {
  const queries = []; resetModels({ Opportunity: { count: async () => 41, findAll: async q => { queries.push(q); return [row({ id: 4, status: 'EXPIRED' })]; } } });
  const bot = { mode: 'LIVE', settlementAsset: 'USDT' }, result = await view.opportunitiesPage(bot, { status: 'expired', page: 2, pageSize: 20 });
  assert.equal(result.pages, 3); assert.equal(queries[0].offset, 20); assert.equal(queries[0].limit, 20); assert.equal(queries[0].where.status, 'EXPIRED');
  assert.equal(view.queryWhere(bot, { status: 'executed' }).status, 'EXECUTED'); assert.ok(view.queryWhere(bot, { status: 'discarded' }).status[Op.notIn].includes('READY'));
  assert.deepEqual(view.queryWhere(bot, { status: 'all' }), { mode: 'LIVE', settlementAsset: 'USDT' }); assert.throws(() => view.queryWhere(bot, { status: 'invented' }), /inválido/);
});
test('uncertain execution is never described as proof of no position or no fill', () => {
  const result = view.detail({ status: 'REJECTED_EXECUTION', decisionHistory: {} });
  assert.match(result.conclusion, /incidencia de ejecución/); assert.doesNotMatch(result.conclusion, /No se abrió posición/);
});
test('RSI dynamic trail changes and signal are observed only at significant transitions', async () => {
  const x = persistence(), f = features(30); f['15m'].rangeHigh = 110;
  for (const [rsi, offset] of [[30, 0], [24.9, 1000], [20, 2000], [20, 3000], [14, 4000], [14, 5000], [24, 6000]]) {
    const before = observation.capture(x.engine.strategies, 'TESTUSDT'); f['5m'].rsi = rsi;
    const result = x.engine.strategies.detectDetailed('TESTUSDT', range, f, market, x.p, at + offset);
    x.engine.observeDetection(before, result, 'TESTUSDT', f, x.p, at + offset);
  }
  const trails = x.events.filter(([type]) => type === 'RSI_TRAIL_CHANGED');
  assert.deepEqual(trails.map(item => [item[3].previousValue, item[3].currentValue]), [[5, 8], [8, 10]]);
  const signal = x.events.find(([type]) => type === 'RSI_SIGNAL_TRIGGERED')[3];
  assert.equal(signal.extremeRsi, 14); assert.equal(signal.currentRsi, 24); assert.equal(signal.requiredTrail, 10); assert.equal(signal.recovery, 10);
});
test('V3 baseline gains RSI evidence without modifying stop, target or setup quality', () => {
  const p = mergePolicy({ strategyEngineVersion: '3' }), x = persistence(p), f = features(30); f['15m'].rangeHigh = 110;
  for (const [rsi, offset] of [[30, 0], [24.9, 1000], [24.46, 2000]]) { f['5m'].rsi = rsi; x.engine.strategies.detectDetailed('TESTUSDT', range, f, market, p, at + offset); }
  const before = observation.capture(x.engine.strategies, 'TESTUSDT'); f['5m'].rsi = 31.82;
  const result = x.engine.strategies.detectDetailed('TESTUSDT', range, f, market, p, at + 3000), op = result.opportunities.find(item => item.strategy === 'MEAN_REVERSION');
  const financial = { entry: op.entryReference, stop: op.stopPrice, target: op.targetCandidates, quality: op.setupQuality, momentum: op.momentumQuality };
  x.engine.observeDetection(before, result, 'TESTUSDT', f, p, at + 3000);
  assert.deepEqual({ entry: op.entryReference, stop: op.stopPrice, target: op.targetCandidates, quality: op.setupQuality, momentum: op.momentumQuality }, financial);
  assert.equal(op.featuresSnapshot.meanReversionEvidence.extremeRsi, 24.46); assert.equal(x.events.filter(([type]) => type === 'RSI_SIGNAL_TRIGGERED').length, 1);
});
test('context invalidation records a terminal explanation without overwriting executed records', async () => {
  const x = persistence(), candidate = mrDetected(x.engine.strategies, x.p);
  await x.engine.persistOpportunity(candidate.op, 'DETECTED');
  await x.engine.invalidateOpportunities({ mode: 'LIVE', settlementAsset: 'USDT' }, 'ENGINE_VERSION_CHANGED', 'Cambió la versión del motor.');
  assert.equal(x.records[0].status, 'INVALIDATED'); assert.equal(x.records[0].decisionHistory.terminal.code, 'ENGINE_VERSION_CHANGED');
  assert.ok(x.records[0].decisionHistory.lifecycle.some(item => item.type === 'OPPORTUNITY_INVALIDATED'));
});
test('expiration from the execution validation path also preserves TTL evidence', async () => {
  const x = persistence(), candidate = mrDetected(x.engine.strategies, x.p);
  await x.engine.persistOpportunity(candidate.op, 'DETECTED');
  await x.engine.finalizeOpportunity(candidate.op, 'EXPIRED', {}, null, 'La oportunidad venció.');
  const event = x.records[0].decisionHistory.lifecycle.find(item => item.type === 'OPPORTUNITY_EXPIRED');
  assert.ok(event.evidence.expiredAt); assert.ok(event.evidence.validUntil); assert.equal(event.evidence.thresholdMinutes, x.p.opportunityTtlMinutes);
});
test('new instance of a deduplicated thesis does not inherit old checklist approvals', () => {
  const old = { instance: 'old', type: 'SCORE_APPROVED', checks: ['score'] };
  const data = { status: 'DETECTED', score: 80, portfolio: { plan: { accepted: false } }, decisionHistory: { activeInstance: 'new', lifecycle: [old] } };
  assert.equal(view.checklist(data, [old]).find(item => item.key === 'score').state, 'NOT_EVALUATED');
  const result = view.detail(data); assert.equal(result.score, null); assert.equal(result.allocation, null); assert.equal(result.checklist.find(item => item.key === 'risk').state, 'NOT_EVALUATED');
});
test('baseline repeated raw signals keep one creation and one initial score per thesis', () => {
  let history = {};
  for (let i = 0; i < 20; i++) history = lifecycle.appendLifecycle(history, observation.initialEvents({ id: String(i), strategyEngineVersion: '3', timestamp: at + i, score: 80 }, at + i));
  assert.equal(history.lifecycle.filter(item => item.type === 'OPPORTUNITY_CREATED').length, 1);
  assert.equal(history.lifecycle.filter(item => item.type === 'SCORE_CALCULATED').length, 1);
});
test('baseline varying recovery ticks do not create repeated trace milestones', () => {
  let history = {};
  for (let i = 0; i < 20; i++) history = lifecycle.appendLifecycle(history, observation.initialEvents({ id: String(i), strategyEngineVersion: '3', timestamp: at + i, setupTrace: { trendDetectedAt: at, candidateAt: at + 1, pullbackStartedAt: at + 2, priceRecoveryEvent: { at: at + i + 3 } } }, at + i));
  assert.equal(history.lifecycle.filter(item => item.type === 'MOMENTUM_RECOVERED').length, 1);
  assert.equal(history.lifecycle.length, 5);
});
test('only evaluated allocation plans are exposed, not an earlier global portfolio snapshot', () => {
  assert.equal(view.detail({ status: 'DETECTED', portfolio: { portfolio: { freeCapital: 100 } } }).allocation, null);
  const data = { status: 'REJECTED_INSUFFICIENT_CAPITAL', portfolio: { portfolio: { freeCapital: 1 }, plan: { accepted: false, reason: 'REJECTED_INSUFFICIENT_CAPITAL' } } };
  const result = view.detail(data); assert.equal(result.allocation.plan.accepted, false); assert.equal(result.checklist.find(item => item.key === 'capital').state, 'FAIL');
});
