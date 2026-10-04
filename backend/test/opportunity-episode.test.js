const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const Engine = service('engine');
const lifecycle = service('opportunity-lifecycle');

function fixture() {
  const records = [], bot = { mode: 'PAPER', settlementAsset: 'USDT' };
  const matches = (record, where) => Object.entries(where).every(([key, value]) => Array.isArray(value) ? value.includes(record[key]) : record[key] === value);
  resetModels({ Opportunity: {
    findOne: async ({ where }) => [...records].reverse().find(record => matches(record, where)) || null,
    findByPk: async id => records.find(record => record.id === id),
    findAll: async ({ where }) => records.filter(record => matches(record, where)),
    findOrCreate: async ({ defaults }) => {
      const record = row({ id: records.length + 1, ...defaults, async reload() { return this; } });
      records.push(record);
      return [record, true];
    },
  } });
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, {
    config: async () => bot, policy: () => ({ strategyEngineVersion: '3.1', minScore: 70 }),
    cycleId: 'scan-1', opportunities: new Map(), events: { add: async () => {} },
    strategies: { alphaPending: new Map(), pullbackTrace: { states: new Map() }, contexts: new Map() },
  });
  const now = Date.now(), trace = { direction: 'LONG', trendDetectedAt: now - 10000, pullbackStartedAt: now - 5000 };
  engine.strategies.pullbackTrace.states.set('NIGHTUSDT', trace);
  const signal = (id, score, setupTrace = trace) => ({ id, symbol: 'NIGHTUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', regime: 'TREND_UP', score, setupTrace: { ...setupTrace }, timestamp: now, validUntil: now + 300000, invalidationPrice: 9, featuresSnapshot: { setupTrace: { ...setupTrace } } });
  const observe = async (before, reason, price = 10) => {
    await engine.observeDetection({ pending: new Map(before ? [['NIGHTUSDT:TREND_PULLBACK', before]] : []) }, { outcomes: [{ strategy: 'TREND_PULLBACK', direction: 'LONG', status: 'NO_SETUP', reason }], opportunities: [] }, 'NIGHTUSDT', { '5m': { close: price } }, {}, now + 1000, bot);
    await Promise.all([...engine.observationJobs || []]);
  };
  return { engine, records, signal, observe, trace, bot };
}

test('NIGHTUSDT TP LONG: A, transient reset, B and score updates share one episode; structural reset then C creates exactly two', async () => {
  const f = fixture(), a = f.signal('A', 61);
  const first = await f.engine.persistOpportunity(a, 'WATCHING');
  const initialAt = first.detectedAt, initialExpiry = first.validUntil;
  await f.observe(a, 'Recovery de momentum no vigente');
  assert.equal(first.status, 'DETECTED');
  assert.equal(first.finalizedAt, undefined);
  const b = f.signal('B');
  f.engine.cycleId = 'scan-2';
  await f.engine.persistOpportunity(b, 'DETECTED');
  b.score = 62;
  await f.engine.persistOpportunity(b, 'WATCHING');
  await f.engine.persistOpportunity(b, 'WATCHING');
  assert.equal(b.dbId, first.id);
  assert.equal(f.records.length, 1);
  assert.equal(first.score, 62);
  assert.equal(first.detectedAt, initialAt);
  assert.equal(first.validUntil, initialExpiry);
  assert.equal(first.cycleId, 'scan-1');
  assert.equal(first.decisionHistory.lifecycle.filter(e => e.type === 'OPPORTUNITY_CREATED').length, 1);
  assert.equal(first.decisionHistory.lifecycle.filter(e => e.type === 'SIGNAL_REARMED').length, 1);
  assert.deepEqual([...new Set(first.decisionHistory.lifecycle.map(e => e.instance))], ['A', 'B']);
  await f.engine.finalizeOpportunity(a, 'INVALIDATED', {}, null, 'Observación tardía de A');
  assert.equal(first.status, 'WATCHING');
  await f.observe(b, 'Invalidación atravesada', 8);
  assert.equal(first.status, 'INVALIDATED');
  assert.equal(first.decisionHistory.episode.resetComplete, true);
  const nextTrace = { ...f.trace, trendDetectedAt: f.trace.trendDetectedAt + 20000, pullbackStartedAt: f.trace.pullbackStartedAt + 20000 };
  f.engine.strategies.pullbackTrace.states.set('NIGHTUSDT', nextTrace);
  const c = f.signal('C', 63, nextTrace);
  await f.engine.persistOpportunity(c, 'WATCHING');
  assert.equal(f.records.length, 2);
  assert.notEqual(c.dbId, a.dbId);
  assert.match(first.opportunityKey, /:episode:/);
  assert.equal(first.opportunityKey.includes(':signal:'), false);
});

test('LIVE sort-memory regression selects only IDs while sorting and then loads complete evidence by PK',async()=>{
  const f=fixture(),model=require('../src/models').Opportunity,find=model.findOne;let sorts=0;
  model.findOne=async options=>{if(options.order){assert.deepEqual(options.attributes,['id']);sorts++;}return find(options);};
  await f.engine.persistOpportunity(f.signal('A',61),'WATCHING');
  await f.engine.persistOpportunity(f.signal('A',62),'WATCHING');
  assert.ok(sorts>=2);assert.equal(f.records.length,1);assert.equal(f.records[0].score,62);
});

test('concurrent persistence is context-scoped, terminal episodes cannot resurrect without a real reset', async () => {
  const f = fixture(), a = f.signal('A'), b = f.signal('B');
  await Promise.all([f.engine.persistOpportunity(a, 'DETECTED'), f.engine.persistOpportunity(b, 'DETECTED')]);
  assert.equal(f.records.length, 1);
  await f.engine.finalizeOpportunity(b, 'EXECUTED', {}, 7, 'Ejecutada');
  const duplicate = f.signal('new-signal-same-structure', 80);
  await f.engine.persistOpportunity(duplicate, 'WATCHING');
  assert.equal(duplicate.lifecycleTerminal, true);
  assert.equal(f.records.length, 1);
  const other = { ...f.signal('other-context'), settlementAsset: 'USDC' };
  await f.engine.persistOpportunity(other, 'DETECTED');
  assert.equal(f.records.length, 2);
  assert.notEqual(lifecycle.identity(f.bot, a), lifecycle.identity(f.bot, other));
});

test('re-arm cannot replace an episode already handed off to execution or erase its position ownership', async () => {
  const f = fixture(), a = f.signal('A', 80);
  const record = await f.engine.persistOpportunity(a, 'READY');
  f.engine.opportunityHandoffs = new Set(['A']);
  const b = f.signal('B', 81);
  await f.engine.persistOpportunity(b, 'WATCHING');
  assert.equal(record.decisionHistory.activeInstance, 'A');
  assert.equal(record.status, 'READY');
  assert.equal(b.lifecycleTerminal, true);
  await f.observe(a, 'Recovery de momentum no vigente');
  assert.equal(record.status, 'READY');
  await f.engine.finalizeOpportunity(a, 'EXECUTED', {}, 42, 'Ejecutada');
  assert.equal(record.status, 'EXECUTED');
  assert.equal(record.positionId, 42);
  assert.equal(f.records.length, 1);
});

test('strategy episode boundaries use pullback trace, breakout range and RSI reset, not a time deduplication window', () => {
  const f = fixture(), result = { outcomes: [{ strategy: 'BREAKOUT', eligible: true }] };
  const breakout = { symbol: 'NIGHTUSDT', strategy: 'BREAKOUT', direction: 'LONG', features: { breakoutEvidence: { level: 10, rangeHigh: 10, rangeLow: 5 } } };
  assert.equal(lifecycle.episodeResetReason(breakout, f.engine.strategies, result, { '5m': { close: 11 }, '15m': { rangeHigh: 10, rangeLow: 5 } }), null);
  assert.equal(lifecycle.episodeResetReason(breakout, f.engine.strategies, result, { '5m': { close: 9 }, '15m': { rangeHigh: 10, rangeLow: 5 } }), null, 'intrabar return only resets confirmation');
  f.engine.strategies.contexts.set('NIGHTUSDT', { status: 'WAITING_RESET' });
  assert.equal(lifecycle.episodeResetReason({ symbol: 'NIGHTUSDT', strategy: 'MEAN_REVERSION', direction: 'LONG' }, f.engine.strategies, { outcomes: [] }, {}), 'RSI_CANDIDATE_RESET');
  assert.equal(lifecycle.transientRejection('Recovery de momentum no vigente; Volume pace insuficiente o todavía no fiable', f.signal('A')), true);
  assert.equal(lifecycle.transientRejection('Invalidación atravesada; Recovery de momentum no vigente', f.signal('A')), false);
});

test('terminal episode ignores later confirmation noise while retaining earlier delayed evidence',async()=>{
 const f=fixture(),op=f.signal('A',70),record=await f.engine.persistOpportunity(op,'READY');
 await f.engine.finalizeOpportunity(op,'EXECUTED',{},42,'Ejecutada');
 const terminal=new Date(record.finalizedAt).getTime();
 f.engine.observeOpportunity(op,{key:'late-reset',type:'CONFIRMATION_RESET',at:new Date(terminal+1000).toISOString()});
 f.engine.observeOpportunity(op,{key:'earlier-evidence',type:'CONFIRMATION_CONFIRMED',at:new Date(terminal-1).toISOString()});
 await Promise.all([...f.engine.observationJobs]);
 assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('late-reset')),false);
 assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('earlier-evidence')),true);
 assert.equal(record.status,'EXECUTED');assert.equal(record.positionId,42);
});
