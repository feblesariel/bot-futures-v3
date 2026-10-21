const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Sequelize, DataTypes } = require('sequelize');
const { service, resetModels, currentPolicy } = require('./helpers');
const persistence = service('record-persistence');
const life = service('opportunity-lifecycle');
const Engine = service('engine');
function memoryModel(name) {
  // Real Sequelize instances/query generator, deliberately no real connection.
  const sql = [], sequelize = new Sequelize('isolated', 'none', 'none', { dialect: 'mysql', logging: false });
  const queries = [];
  sequelize.query = async (query, options) => { queries.push(query); return [options.instance, 1]; };
  sequelize.transaction = async work => {
    const committed = [], transaction = { afterCommit: fn => committed.push(fn) };
    const result = await work(transaction); for (const fn of committed) await fn(); return result;
  };
  const model = sequelize.define(name, { status: DataTypes.STRING, score: DataTypes.DECIMAL(8,3),
    quantity: DataTypes.DECIMAL(30,12), currentStop: DataTypes.DECIMAL(30,12),
    features: DataTypes.JSON, decisionHistory: DataTypes.JSON, thesis: DataTypes.JSON,
    scoreBreakdown: DataTypes.JSON, portfolio: DataTypes.JSON, finalizedAt: DataTypes.DATE,
    policySnapshot: DataTypes.JSON, exitState: DataTypes.JSON, positionId: DataTypes.INTEGER,
    symbol: DataTypes.STRING, strategy: DataTypes.STRING, direction: DataTypes.STRING, regime: DataTypes.STRING,
    detectedAt: DataTypes.DATE, validUntil: DataTypes.DATE, opportunityKey: DataTypes.STRING });
  persistence.install(model);
  const update = sequelize.getQueryInterface().update;
  sequelize.getQueryInterface().update = async (...args) => {
    const start = queries.length, result = await update.apply(sequelize.getQueryInterface(), args);
    const emitted = queries.slice(start);
    sql.push({ text: emitted.map(q => q.query).join(';'), bytes: emitted.reduce((n,q) => n + Buffer.byteLength(q.query) + Buffer.byteLength(JSON.stringify(q.bind)), 0),
      payloadBytes: emitted.reduce((n,q) => n + Buffer.byteLength(JSON.stringify(q.bind)), 0),
      fields: Object.keys(args[2]), transaction: args[4]?.transaction, statements: emitted });
    return result;
  };
  return { model, sql, queries, build: values => model.build({ id: 1, ...values }, { isNewRecord: false, raw: true }) };
}
test('1000 market refreshes retain original large evidence and produce zero UPDATEs', async () => {
  const f = memoryModel('Opportunity'), policy = currentPolicy(), now = Date.now();
  const heavy = { archive: 'x'.repeat(2 * 1024 * 1024), '5m': { close: 100, lastUpdated: now } };
  const op = { id: 'signal', symbol: 'TESTUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', regime: 'TREND_UP',
    score: 80, scoreBreakdown: {}, timestamp: now, validUntil: now + 600000, featuresSnapshot: heavy };
  const history = life.appendLifecycle(life.appendStatus({ activeInstance: op.id,
    episode: { structure: life.episodeStructure(op) }, policySnapshot: life.policyEvidence(policy, op.strategy) }, 'WATCHING', new Date(now).toISOString()),
    service('decision-observability').initialEvents(op, new Date(now).toISOString()));
  const record = f.build({ status: 'WATCHING', score: 80, features: heavy, decisionHistory: history,
    detectedAt: new Date(now), validUntil: new Date(op.validUntil), opportunityKey: 'episode', strategy: op.strategy });
  record.reload = async () => record;
  resetModels({ Opportunity: { max: async () => 1, findByPk: async () => record } });
  const engine = Object.create(Engine.prototype), bot = { mode: 'PAPER', settlementAsset: 'USDT', accountingPeriod: { generation: 1 } };
  Object.assign(engine, { measurementContext: async () => bot, policy: () => policy });
  let baselineWrites = 0, baselinePayloadBytes = 0;
  const original = JSON.stringify(record.features);
  for (let i = 0; i < 1000; i++) {
    const observed = { ...op, entryReference: 100 + i / 10000, featuresSnapshot: { ...heavy, observedAt: now + i } };
    // Replay the old refresh's complete feature replacement in a counting sink.
    baselineWrites++; baselinePayloadBytes += Buffer.byteLength(JSON.stringify({ features: observed.featuresSnapshot }));
    await engine.persistOpportunityEpisode(observed, 'WATCHING', bot);
  }
  assert.equal(f.sql.length, 0);
  assert.equal(JSON.stringify(record.features), original);
  await engine.updateOpportunityRecord(record, current => ({ status: 'READY', decisionHistory: life.appendStatus(current.decisionHistory, 'READY', new Date().toISOString()) }));
  assert.equal(f.sql.length, 1); assert.equal(record.status, 'READY');
  assert.ok(!f.sql[0].fields.includes('features')); assert.ok(f.sql[0].payloadBytes < 2000);
  const restarted = f.build(JSON.parse(JSON.stringify(record.toJSON())));
  assert.equal(restarted.status, 'READY'); assert.equal(JSON.stringify(restarted.features), original);
  console.log(JSON.stringify({ scenario: '1000 unchanged strategy observations', baselineWrites, baselinePayloadBytes,
    optimizedMarketWrites: 0, immediateTransitionWrites: f.sql.length, transitionStatementBytes: f.sql[0].bytes, transitionValueBytes: f.sql[0].payloadBytes }));
});
test('Position writes JSON deltas, excludes snapshots and keeps immediate critical values after reload', async () => {
  const f = memoryModel('Position'), snapshot = { original: 'x'.repeat(2 * 1024 * 1024) };
  const record = f.build({ status: 'OPEN_PROTECTED', quantity: '10.000000000000', currentStop: '99.000000000000',
    thesis: { opportunity: snapshot, executionState: { exposure: 'PROTECTED' } }, policySnapshot: snapshot,
    exitState: { breakEven: { eligible: false }, events: [{ type: 'ENTRY' }] } });
  for (let i = 0; i < 1000; i++) await record.update({ status: 'OPEN_PROTECTED', quantity: 10 });
  assert.equal(f.sql.length, 0);
  class TransactionOwner { constructor() { this.id = 'isolated-lock-owner'; } }
  const transaction = new TransactionOwner();
  // Reproduce callers setting an overlay before update; compare with durable previous values.
  record.set({ currentStop: 100 });
  await record.update({ currentStop: 100, exitState: { breakEven: { eligible: true }, events: [{ type: 'ENTRY' }, { type: 'PARTIAL_CONFIRMED' }] } }, { transaction });
  assert.equal(f.sql.length, 1); assert.equal(f.sql[0].transaction, transaction);
  assert.ok(f.sql[0].text.includes('JSON_SET')); assert.ok(!f.sql[0].text.includes('breakEven'));
  assert.ok(f.sql[0].statements.some(q => q.bind.some(v => typeof v === 'string' && v.includes('breakEven'))));
  assert.ok(!f.sql[0].fields.includes('thesis')); assert.ok(!f.sql[0].fields.includes('policySnapshot'));
  assert.ok(f.sql[0].payloadBytes < 2000); assert.equal(record.exitState.breakEven.eligible, true);
  assert.equal(record.changed('exitState'), false); assert.equal(record.currentStop, 100);
  const restarted = f.build(JSON.parse(JSON.stringify(record.toJSON())));
  assert.deepEqual(restarted.policySnapshot, snapshot); assert.deepEqual(restarted.thesis.opportunity, snapshot);
  assert.equal(restarted.exitState.events.at(-1).type, 'PARTIAL_CONFIRMED');
  await record.update({ status: 'CLOSED', quantity: 0 });
  assert.equal(f.sql.length, 2); assert.equal(record.status, 'CLOSED');
});
test('JSON patch keeps types, appends history and removes only requested paths', () => {
  const f = memoryModel('Patch'), before = { keep: { blob: 'immutable' }, path: { old: 1, active: false }, list: [1] };
  const after = { keep: before.keep, path: { active: true, empty: null }, list: [1, { value: 'quoted\'\\value' }] };
  const delta = persistence.jsonDelta(before, after);
  assert.deepEqual(delta.remove, ['$.' + '"path"."old"']);
  assert.equal(delta.set.length, 3);
  const record = f.build({ exitState: before });
  const [expression] = persistence.statements(record, f.model.getTableName(), { exitState: after }, { id: 1 });
  assert.ok(expression.query.includes('JSON_REMOVE')); assert.ok(expression.query.includes('CAST('));
  assert.ok(!expression.query.includes('immutable')); assert.ok(!expression.query.includes('list'));
  assert.ok(expression.bind.some(v => typeof v === 'string' && v.includes('list')));
  assert.equal(persistence.changes({ constructor: f.model, _previousDataValues: { quantity: '999999999999999999.000000000001' } },
    { quantity: '999999999999999999.000000000002' }).quantity, '999999999999999999.000000000002');
});
test('failed critical SQL leaves ordinary retryable JSON, not SQL expressions', async () => {
  const f = memoryModel('Failure'), record = f.build({ thesis: { state: 'OLD' } });
  const update = f.model.sequelize.getQueryInterface().update;
  f.model.sequelize.getQueryInterface().update = async () => { throw Error('isolated failure'); };
  await assert.rejects(record.update({ thesis: { state: 'NEW' } }), /isolated failure/);
  assert.deepEqual(record.thesis, { state: 'NEW' }); assert.equal(record.changed('thesis'), true);
  f.model.sequelize.getQueryInterface().update = update;
  await record.update({ thesis: { state: 'NEW' } }); assert.equal(f.sql.length, 1);
  assert.equal(record.changed('thesis'), false);
});
test('explicitly dirty in-place critical JSON is still written and never converted into a self assignment', async () => {
  const f = memoryModel('Dirty'), record = f.build({ thesis: { state: 'OLD' } });
  record.thesis.state = 'NEW'; record.changed('thesis', true);
  await record.update({ thesis: record.thesis });
  assert.equal(f.sql.length, 1); assert.ok(!f.sql[0].text.includes('JSON_SET'));
  assert.deepEqual(record.thesis, { state: 'NEW' });
});
test('final revalidation retries cannot grow unbounded snapshots; existing history is retained', () => {
  let history = { lifecycle: [{ key: 'old', type: 'LEGACY_EVIDENCE', evidence: { retained: true } }] };
  for (let i = 0; i < 1000; i++) history = life.appendLifecycle(history, [{ key: String(i), instance: 'signal', type: 'SCORE_RECALCULATED',
    at: new Date(i * 31000).toISOString(), evidence: { phase: 'FINAL_REVALIDATION', score: i, snapshotId: String(i), snapshot: { input: 'x'.repeat(4096) } } }]);
  assert.equal(history.lifecycle.length, 13); assert.equal(history.lifecycle[0].evidence.retained, true);
  assert.ok(Buffer.byteLength(JSON.stringify(history)) < 60000);
});
test('equivalent optional events enqueue once while terminal changes remain immediate', async () => {
  let reads = 0, writes = 0;
  const record = { id: 1, status: 'WATCHING', decisionHistory: {}, async reload() {}, async update(v) { writes++; Object.assign(this, v); } };
  resetModels({ Opportunity: { findByPk: async () => { reads++; return record; } } });
  const engine = Object.create(Engine.prototype);
  for (let i = 0; i < 1000; i++) engine.observeOpportunity({ id: 'same', dbId: 1 }, { key: 'confirmation', type: 'CONFIRMATION_CONFIRMED', at: new Date().toISOString() });
  await Promise.all([...engine.observationJobs]);
  assert.equal(reads, 1); assert.equal(writes, 1);
  await engine.updateOpportunityRecord(record, () => ({ status: 'EXECUTED', positionId: 7 }));
  assert.equal(record.positionId, 7); assert.equal(record.status, 'EXECUTED'); assert.equal(writes, 2);
});
test('terminal persists the final execution score after sampling is exhausted and preserves original evidence', async () => {
  const f = memoryModel('Terminal'), original = { originalIndicators: { close: 100, rsi: 48 } };
  const record = f.build({ status: 'WATCHING', features: original, decisionHistory: { activeInstance: 'signal',
    lifecycle: Array.from({ length: 12 }, (_, i) => ({ key: String(i), instance: 'signal', type: 'SCORE_RECALCULATED' })) } });
  record.reload = async () => record;
  resetModels({ Opportunity: { findByPk: async () => record } });
  const engine = Object.create(Engine.prototype); engine.opportunities = new Map();
  const snapshot = { id: 'actual-entry', input: { featuresSnapshot: { close: 101, rsi: 51 } }, score: 85 };
  await engine.finalizeOpportunity({ id: 'signal', dbId: 1, score: 85, scoreSnapshot: snapshot }, 'EXECUTED', {}, 7);
  assert.equal(f.sql.length, 1); assert.equal(record.status, 'EXECUTED'); assert.equal(record.positionId, 7);
  assert.deepEqual(record.features, original);
  assert.deepEqual(record.decisionHistory.lifecycle.at(-1).evidence.finalScoreSnapshot, snapshot);
});
test('repeated transient rejection retains initial indicators and records its evidence once', async () => {
  const f = memoryModel('Transient'), original = { close: 100, viabilityEvidence: { source: 'DETECTION' } };
  const record = f.build({ status: 'WATCHING', features: original, validUntil: new Date(Date.now() + 600000),
    decisionHistory: { activeInstance: 'signal', lifecycle: [] } });
  record.reload = async () => record;
  resetModels({ Opportunity: { findByPk: async () => record } });
  const engine = Object.create(Engine.prototype); engine.opportunities = new Map();
  for (let i = 0; i < 1000; i++) await engine.finalizeOpportunity({ id: 'signal', dbId: 1, localSetup: {},
    featuresSnapshot: { viabilityEvidence: { at: i, source: 'REVALIDATION' } } }, 'REJECTED_SETUP_NO_LONGER_VALID', {}, null, 'same reason', { transient: true });
  assert.equal(f.sql.length, 1); assert.deepEqual(record.features, original);
  assert.equal(record.decisionHistory.lifecycle[0].evidence.viabilityEvidence.source, 'REVALIDATION');
  assert.equal(record.status, 'WATCHING');
});
