const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const Engine = service('engine'), lifecycle = service('opportunity-lifecycle');
const Monitor = service('decision-persistence-health');

function fixture() {
  const records = [], decisions = [], logs = [], bot = { mode: 'PAPER', settlementAsset: 'USDT', paperGeneration: 3 };
  const matches = (record, where) => Object.entries(where).every(([key, value]) => Array.isArray(value) ? value.includes(record[key]) : value === record[key]);
  let inserts = 0, updates = 0;
  const model = {
    findOne: async ({ where }) => [...records].reverse().find(item => matches(item, where)) || null,
    findAll: async ({ where }) => records.filter(item => matches(item, where)),
    findByPk: async id => records.find(item => item.id === id) || null,
    findOrCreate: async ({ where, defaults }) => {
      const existing = records.find(item => item.opportunityKey === where.opportunityKey);
      if (existing) return [existing, false];
      const result = row({ id: records.length + 1, ...defaults,
        async update(values) { updates++; Object.assign(this, values); return this; }, async reload() { return this; } });
      records.push(result); inserts++; return [result, true];
    },
  };
  resetModels({ Opportunity: model, Decision: { findOne: async () => decisions.at(-1), create: async values => { decisions.push(values); return values; } } });
  const logger = Object.fromEntries(['error', 'warn', 'info'].map(level => [level, data => logs.push({ level, ...data })]));
  const engine = () => {
    const result = Object.create(Engine.prototype);
    Object.assign(result, { config: async () => bot, policy: () => ({ strategyEngineVersion: '3.1', minScore: 60, opportunityTtlMinutes: 5 }),
      cycleId: 'scan-1', opportunities: new Map(), events: { add: async () => {} }, logger,
      strategies: { alphaPending: new Map(), contexts: new Map(), pullbackTrace: { states: new Map() } } });
    return result;
  };
  const e = engine(), now = Date.now();
  const signal = (id, score = undefined, extra = {}) => ({ id, strategyEngineVersion: '3.1', symbol: 'PONSUSDT', strategy: 'BREAKOUT', direction: 'SHORT', regime: 'TREND_DOWN', score,
    timestamp: now, createdAt: new Date(now).toISOString(), validUntil: now + 300000, invalidationPrice: .415,
    breakoutEvidence: { level: .4121, rangeLow: .4121, rangeHigh: .4285 }, regimeTransition: { at: now - 1000, from: null },
    featuresSnapshot: { exchangeFilters: [{ filterType: 'PRICE_FILTER', tickSize: '0.0001' }], '5m': { close: .412, atr: .002 }, '15m': { rangeLow: .4121, rangeHigh: .4285 } }, ...extra });
  const observe = async (previous, price = .4121, extraFeatures = {}, reason = 'Ruptura perdida o extensión excesiva', observedAt = now + 1000) => {
    const result = await e.observeDetection({ pending: new Map(previous ? [['PONSUSDT:BREAKOUT', previous]] : []), candidate: null },
      { outcomes: [{ strategy: 'BREAKOUT', eligible: true, direction: 'SHORT', status: 'NO_SETUP', reason }], opportunities: [] },
      'PONSUSDT', { '5m': { close: price, atr: .002 }, '15m': { rangeLow: .4121, rangeHigh: .4285 }, ...extraFeatures }, { strategyPolicies: { BREAKOUT: { maxExtensionAtr: 1.8 } } }, observedAt, bot);
    await Promise.all([...e.observationJobs || []]); return result;
  };
  return { e, engine, signal, observe, model, records, decisions, logs, bot, now, counts: () => ({ inserts, updates }) };
}

test('A/B/D/I: same breakout loses confirmation, rearms with new UUID/cycle and scores without a new row or renewed TTL', async () => {
  const f = fixture(), a = f.signal('A', 61); a.confirmation = { conditionValidSince: f.now, requiredMs: 15000 };
  const record = await f.e.persistOpportunity(a, 'WATCHING'), detected = record.detectedAt, expiry = record.validUntil;
  await f.observe(a);
  assert.equal(record.status, 'DETECTED'); assert.equal(record.finalizedAt, undefined);
  assert.equal(record.decisionHistory.episode.resetComplete, undefined);
  for (const [i, score] of [64, 62, 65].entries()) {
    const b = f.signal('B' + i, score, { timestamp: f.now + 20000, createdAt: new Date(f.now + 20000).toISOString(), validUntil: f.now + 320000 });
    b.setupQuality = score; b.scoreSnapshot = service('score-snapshot').capture(b, {}, score, {});
    f.e.cycleId = 'scan-' + (i + 2); await f.e.persistOpportunity(b, 'WATCHING');
    assert.equal(b.dbId, a.dbId); assert.equal(b.validUntil, f.now + 300000);
  }
  assert.equal(f.records.length, 1); assert.equal(record.detectedAt, detected); assert.equal(record.validUntil, expiry);
  assert.equal(record.cycleId, 'scan-1'); assert.equal(record.score, 65);
  assert.equal(record.decisionHistory.lifecycle.filter(item => item.type === 'OPPORTUNITY_CREATED').length, 1);
  assert.ok(record.decisionHistory.lifecycle.filter(item => item.type === 'SCORE_RECALCULATED').length >= 3);
});

test('C: 100 concurrent callbacks for the same structure serialize to one persisted Opportunity', async () => {
  const f = fixture();
  await Promise.all(Array.from({ length: 100 }, (_, i) => f.e.persistOpportunity(f.signal('uuid-' + i, 61 + i % 4), 'WATCHING')));
  assert.equal(f.counts().inserts, 1); assert.equal(f.records.length, 1); assert.equal(f.e.opportunityPersistence.size, 0);
});

test('real Breakout detector confirmation loss and rearm preserve DB identity and original runtime TTL', async () => {
  const f = fixture(), e = f.e, p = service('policy').mergePolicy({ strategyPolicies: { TREND_PULLBACK: { enabled: false }, MEAN_REVERSION: { enabled: false } } });
  e.strategies = new (service('strategies').StrategyEngine)(); e.policy = () => p;
  const regime = { name: 'TREND_UP', confidence: 85, regimeQuality: 80, volatility: 'NORMAL' };
  const context = { close: 101.2, open: 100, high: 102, low: 99, ema20: 101.1, ema50: 99, ema20Slope: .3, atr: 2, atrPct: 1, atrPercentile: 50, relativeAtrPercentile: 50, emaSeparationAtr: 1.05, directionalEfficiency: .8, rsi: 55, roc5: .3, volumeRatio: 1, volumeRatioRaw: 1, openTime: f.now - 60000, rangeHigh: 101, rangeLow: 95, recentLow: 99, recentHigh: 103, higherLow: true, lowerHigh: false, compression: .6, atrExpansionRatio: 1.3, currentAtr: 2, referenceAtr: 2 / 1.3, bodyToRange: .8, closeLocation: .9, returns: [] };
  const features = Object.fromEntries(['5m', '15m', '1h', '4h'].map(frame => [frame, { ...context }]));
  const market = { settlementAsset: 'USDT', quoteVolume: 1e9, liquidityProxy: 1e9, spreadPct: .01, funding: 0, filters: [{ filterType: 'PRICE_FILTER', tickSize: '.01' }] };
  const evaluate = async at => {
    const before = service('decision-observability').capture(e.strategies, 'TESTUSDT');
    const result = e.strategies.detectDetailed('TESTUSDT', regime, features, market, p, at);
    assert.equal(await e.observeDetection(before, result, 'TESTUSDT', features, p, at, f.bot), true);
    for (const detected of result.detected || []) await e.persistOpportunity(detected, 'DETECTED');
    for (const raw of result.opportunities) await e.persistOpportunity(service('scoring').score(raw), 'WATCHING');
    await Promise.all([...e.observationJobs || []]); return result;
  };
  const a = (await evaluate(f.now)).detected[0]; assert.ok(a);
  await evaluate(f.now + 15000); assert.equal(f.records[0].status, 'WATCHING');
  features['5m'].close = 101; await evaluate(f.now + 20000);
  assert.equal(f.records[0].status, 'DETECTED');
  features['5m'].close = 101.2; const b = (await evaluate(f.now + 25000)).detected[0];
  assert.notEqual(b.id, a.id); assert.equal(b.dbId, a.dbId);
  features['5m'].volumeRatioRaw = 1.1; await evaluate(f.now + 40000);
  assert.equal(f.records.length, 1); assert.equal(b.validUntil, f.now + 300000);
  assert.equal(e.strategies.alphaPending.get('TESTUSDT:BREAKOUT').raw.validUntil, f.now + 300000);
  assert.ok(f.records[0].decisionHistory.lifecycle.some(event => event.type === 'SIGNAL_REARMED'));
});

test('E: cooldown is one terminal admission result; 100 new UUIDs do not create repeated Opportunities or Decisions', async () => {
  const f = fixture(), a = f.signal('A', 64);
  await f.e.persistOpportunity(a, 'WATCHING'); await f.e.rejectOpportunity(a, 'COOLDOWN', 'Contrato en espera 30 min tras el cierre.');
  await f.observe(null);
  for (let i = 0; i < 100; i++) { const op = f.signal('retry-' + i, 63); await f.e.persistOpportunity(op, 'WATCHING'); assert.equal(op.lifecycleTerminal, true); }
  assert.equal(f.records.length, 1); assert.equal(f.records[0].status, 'COOLDOWN'); assert.equal(f.decisions.length, 1);
});

test('F: extension loss, intrabar return, momentum and volume loss remain transient; stop breach is structural', () => {
  const f = fixture(), op = f.signal('A');
  assert.equal(lifecycle.transientReset({ code: 'BREAKOUT_RETURNED_INSIDE_RANGE' }), true);
  assert.equal(lifecycle.transientRejection('Ruptura perdida o extensión excesiva; Volumen de ruptura insuficiente', op), true);
  assert.equal(lifecycle.transientRejection('Invalidación atravesada', op), false);
  assert.equal(lifecycle.episodeResetReason(op, f.e.strategies, { outcomes: [{ strategy: 'BREAKOUT' }] }, { '5m': { close: .4122 }, '15m': { rangeLow: .4121, rangeHigh: .4285 } }), null);
});

test('G: a stop breach invalidates the existing episode and records a genuine structural reset', async () => {
  const f = fixture(), a = f.signal('A'); a.confirmation = { conditionValidSince: f.now, requiredMs: 15000 };
  const record = await f.e.persistOpportunity(a, 'DETECTED');
  await f.observe(a, .416, {}, 'Invalidación atravesada');
  assert.equal(record.status, 'INVALIDATED'); assert.equal(record.decisionHistory.episode.resetCode, 'STRUCTURE_INVALIDATED');
});

test('H: a new range/level creates a new episode, whereas same tick floats and a process timestamp do not', async () => {
  const f = fixture(), a = f.signal('A'); await f.e.persistOpportunity(a, 'DETECTED');
  const b = f.signal('B', 64, { breakoutEvidence: { level: .41210000000000004, rangeLow: .41210000000000004, rangeHigh: .42850000000000005 }, regimeTransition: { at: f.now + 10000, from: null } });
  await f.e.persistOpportunity(b, 'WATCHING'); assert.equal(f.records.length, 1);
  const c = f.signal('C', 65, { breakoutEvidence: { level: .4119, rangeLow: .4119, rangeHigh: .4285 } });
  await f.e.persistOpportunity(c, 'DETECTED'); assert.equal(f.records.length, 2); assert.equal(f.records[0].status, 'INVALIDATED');
});

test('J: expiry does not revive, and an old intrabar reset marker never authorizes another same-structure row', async () => {
  const f = fixture(), a = f.signal('A'); const record = await f.e.persistOpportunity(a, 'DETECTED');
  await f.e.finalizeOpportunity(a, 'EXPIRED', {}, null, 'TTL');
  record.decisionHistory.episode = { ...record.decisionHistory.episode, resetComplete: true, resetCode: 'BREAKOUT_RETURNED_INSIDE_RANGE', resetAt: new Date().toISOString() };
  const b = f.signal('B', 65); await f.e.persistOpportunity(b, 'WATCHING');
  assert.equal(b.lifecycleTerminal, true); assert.equal(f.records.length, 1); assert.equal(record.status, 'EXPIRED');
});

test('a 5m closed candle inside the range after detection proves a reset; an older candle cannot', async () => {
  const f = fixture(), a = f.signal('A'); const record = await f.e.persistOpportunity(a, 'DETECTED');
  const old = { '5mClosed': { openTime: f.now - 600000, close: .4122 } };
  await f.observe(null, .4122, old); assert.equal(record.status, 'DETECTED');
  await f.observe(null, .4122, { '5mClosed': { openTime: f.now - 200000, close: .4122 } });
  assert.equal(record.status, 'DETECTED'); // A future close is not evidence.
  await f.observe(null, .4122, { '5mClosed': { openTime: f.now - 200000, close: .4122 } }, undefined, f.now + 100001);
  assert.equal(record.status, 'INVALIDATED'); assert.equal(record.decisionHistory.episode.resetCode, 'BREAKOUT_CLOSED_INSIDE_RANGE');
  assert.ok(record.decisionHistory.episode.resetEvidence.closedAt > f.now);
  await f.e.persistOpportunity(f.signal('B'), 'DETECTED'); assert.equal(f.records.length, 2);
});

test('K: a fresh engine reuses the same persisted episode after restart despite a new regime initialization timestamp', async () => {
  const f = fixture(), a = f.signal('A'); await f.e.persistOpportunity(a, 'WATCHING');
  const restarted = f.engine(), b = f.signal('B', 65, { regimeTransition: { at: f.now + 10000, from: null } });
  await restarted.persistOpportunity(b, 'WATCHING'); assert.equal(b.dbId, a.dbId); assert.equal(f.records.length, 1);
});

test('L: failed commit acknowledgement retains root error and deterministic key, then recovery finds the committed row', async () => {
  const f = fixture(), create = f.model.findOrCreate; let first = true;
  const cause = Object.assign(new Error('Connection lost after commit'), { name: 'SequelizeConnectionError', original: { code: 'ECONNRESET', sqlState: '08S01' } });
  f.model.findOrCreate = async args => { const result = await create(args); if (first) { first = false; throw cause; } return result; };
  await assert.rejects(f.e.persistOpportunity(f.signal('A'), 'DETECTED'), error => error === cause);
  assert.equal(f.e.persistenceHealth().snapshot().state, 'DEGRADED');
  assert.equal(f.logs[0].error.name, 'SequelizeConnectionError'); assert.equal(f.logs[0].dbCode, 'ECONNRESET'); assert.ok(f.logs[0].error.stack);
  const b = f.signal('B'); await f.e.persistOpportunity(b, 'DETECTED'); assert.equal(f.records.length, 1); assert.equal(b.dbId, 1);
  assert.equal(f.e.persistenceHealth().snapshot().state, 'CONFIRMED'); assert.ok(f.logs.some(log => log.type === 'DECISION_PERSISTENCE_RECOVERED'));
});

test('M: two concurrent creators use the same DB-unique key even without sharing a process queue', async () => {
  const f = fixture(), other = f.engine();
  await Promise.all([f.e.persistOpportunity(f.signal('A'), 'DETECTED'), other.persistOpportunity(f.signal('B'), 'DETECTED')]);
  assert.equal(f.counts().inserts, 1); assert.equal(f.records.length, 1);
  assert.equal(lifecycle.episodeKey(f.bot, f.signal('uuid-A', 61)), lifecycle.episodeKey(f.bot, f.signal('uuid-B', 65)));
  const noFilters = f.signal('uuid-C', 62); noFilters.featuresSnapshot.exchangeFilters = [];
  assert.equal(lifecycle.episodeKey(f.bot, f.signal('uuid-A')), lifecycle.episodeKey(f.bot, noFilters), 'numeric/string serialization and optional filters do not change an identical structural price');
});

test('stale deleted-generation cache is evicted before reload: zero writes, no artificial persistence incident', async () => {
  const f = fixture(), stale = row({ ...f.signal('old'), id: 3, mode: 'PAPER', settlementAsset: 'USDT', status: 'EXPIRED', decisionHistory: { episode: { structure: {} } },
    reload: async () => { throw Object.assign(new Error('Instance could not be reloaded because it does not exist anymore (find call returned null)'), { name: 'SequelizeInstanceError' }); } });
  f.e.opportunityEpisodeRecords = new Map([['old-generation', stale]]);
  assert.equal(await f.observe(null), true); assert.equal(f.e.opportunityEpisodeRecords.size, 0);
  assert.equal(f.counts().updates, 0); assert.equal(f.logs.length, 0);
});

test('unavailable lifecycle read blocks that observation and preserves cache/root diagnostics until that operation recovers', async () => {
  const f = fixture(), select = f.model.findAll;
  f.model.findAll = async () => { throw Object.assign(new Error('Deadlock found when trying to get lock'), { name: 'SequelizeDatabaseError', original: { code: 'ER_LOCK_DEADLOCK' } }); };
  assert.equal(await f.observe(null), false); assert.equal(f.e.persistenceHealth().snapshot().state, 'DEGRADED');
  assert.equal(f.logs[0].dbCode, 'ER_LOCK_DEADLOCK'); assert.equal(f.logs[0].retryable, true);
  assert.equal(f.records.length, 0); f.model.findAll = select; assert.equal(await f.observe(null), true);
  assert.equal(f.e.persistenceHealth().snapshot().state, 'CONFIRMED');
});

test('context cleanup drains persistence queues and clears deleted-generation episode and Decision caches', async () => {
  const f = fixture(), e = f.e;
  Object.assign(e, { market: { stop() {}, books: new Map(), frameUpdated: new Map() }, pendingTicks: new Map(), tickBusy: new Set(),
    execution: { closing: new Set() }, exits: { flushAll: async () => {} }, universe: { clear() {} }, watchResidence: new Map(),
    features: new Map(), regimes: new Map(), diagnosticSlots: new Map(), journalSlots: new Map() });
  e.strategies.reset = () => {};
  for (const name of ['opportunityEpisodeRecords', 'proDecisionSignatures', 'proDecisionCounts']) e[name] = new Map([['old', {}]]);
  let drained = false; e.opportunityWrites = new Map([['old', new Promise(resolve => setTimeout(() => { drained = true; resolve(); }, 10))]]);
  await e.clearContext(); assert.equal(drained, true);
  for (const name of ['opportunityEpisodeRecords', 'opportunityWrites', 'proDecisionSignatures', 'proDecisionCounts']) assert.equal(e[name].size, 0);
});

test('logging counts equivalent failures without repeated stacks; isolated optional error warns, recurring error degrades, recovery clears only its scope', async () => {
  let now = 1000; const logs = [], monitor = new Monitor(Object.fromEntries(['error', 'warn', 'info'].map(level => [level, data => logs.push(data)])), () => now);
  const context = { mode: 'PAPER', symbol: 'ETHUSDT', operation: 'APPEND_LIFECYCLE' }, error = new Error('Telemetry write failed');
  monitor.failure(error, context, false); assert.equal(monitor.snapshot().state, 'WARNING');
  for (let i = 0; i < 100; i++) monitor.failure(error, context, false);
  assert.equal(monitor.snapshot().state, 'DEGRADED'); assert.equal(logs.filter(log => log.error?.stack).length, 1); assert.equal(logs.length, 2);
  monitor.success({ ...context, symbol: 'BTCUSDT' }); assert.equal(monitor.snapshot().state, 'DEGRADED');
  now += 30000; monitor.failure(error, context, false); assert.equal(logs.at(-1).failures, 102);
  monitor.success(context); assert.equal(monitor.snapshot().state, 'CONFIRMED'); assert.equal(logs.at(-1).failures, 102);
});
