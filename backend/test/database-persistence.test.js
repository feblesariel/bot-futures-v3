const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, currentPolicy } = require('./helpers');
const { DatabasePersistenceHealth } = service('database-persistence-health');
const Engine = service('engine'), Exit = service('exit');
const dbError = () => Object.assign(Error('prepared statements exhausted'), { name: 'SequelizeDatabaseError',
  original: { code: 'ER_MAX_PREPARED_STMT_COUNT_REACHED' } });
function fixture() {
  let now = Date.parse('2026-10-21T02:00:00Z'), failRead = false;
  const events = [], positions = [], commits = [];
  const bot = row({ id: 1, mode: 'PAPER', settlementAsset: 'USDT', state: 'RUNNING', policy: currentPolicy() });
  const match = (e, where) => Object.entries(where).every(([key, value]) => key === 'metadata'
    ? Object.entries(value).every(([k,v]) => e.metadata?.[k] === v) : e[key] === value);
  const Event = {
    findOne: async ({ where, order }) => {
      const rows = events.filter(e => match(e, where)); return order ? rows.at(-1) || null : rows[0] || null;
    },
    findByPk: async id => { if (failRead) { failRead = false; throw Object.assign(Error('lost readback'), { code: 'ECONNRESET' }); } return events.find(e => e.id === id); },
    create: async value => { const event = row({ ...value, id: events.length + 1, createdAt: new Date(now) }); events.push(event); return event; },
  };
  const sequelize = { transaction: async work => {
    const before = events.length, state = bot.state, after = [];
    try { const result = await work({ LOCK: { UPDATE: 'UPDATE' }, afterCommit: fn => after.push(fn) });
      commits.push(events.length); for (const fn of after) await fn(); return result;
    } catch (error) { events.splice(before); bot.state = state; throw error; }
  } };
  resetModels({ sequelize, Configuration: { findOne: async () => bot }, Event,
    Position: { findAll: async () => positions, findByPk: async id => positions.find(p => p.id === id) } });
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { logger: { error() {}, info() {}, warn() {} }, lastConfirmedBot: bot,
    entryAdmissions: new Map(), opportunities: new Map(), pendingTicks: new Map(),
    config: async () => bot, execution: { recoverPaperPending: async () => {} },
    exits: { persistenceInterrupted() {}, reconcilePersistence: async () => true, flushAll: async () => {}, observeCandle() {} },
    events: { add: (type,message,level,metadata) => Event.create({ type,message,level,metadata,mode:'PAPER' }) },
    degrade: async () => { bot.state = 'DEGRADED'; }, market: {} });
  engine.databasePersistence().now = () => now;
  return { engine, bot, sequelize, events, positions, commits, Event,
    advance: n => now += n, now: () => now, loseRead: () => failRead = true };
}
test('one SELECT cannot recover: two durable write/read probes, cooldown and reconciliation are mandatory', async () => {
  const f = fixture(), health = f.engine.databasePersistence(); let reconciled = false;
  f.engine.exits.reconcilePersistence = async () => reconciled;
  await f.engine.fail(dbError());
  await assert.rejects(f.engine.start(), { code: 'DB_PERSISTENCE_BLOCKED' });
  assert.equal(await f.engine.recoverDatabasePersistence(), false); assert.equal(f.commits.length, 0);
  f.advance(2000); assert.equal(await f.engine.recoverDatabasePersistence(), false);
  assert.equal(health.incident.proofs, 1); assert.equal(health.blocked, true);
  f.advance(3000); assert.equal(await f.engine.recoverDatabasePersistence(), false);
  assert.equal(health.incident.proofs, 2); assert.equal(health.writeReady, true); assert.equal(health.blocked, true);
  const probes = f.events.filter(e => e.type === 'DB_PERSISTENCE_CHECK').length;
  reconciled = true; f.advance(10000); assert.equal(await f.engine.recoverDatabasePersistence(), true);
  assert.equal(health.blocked, false); assert.equal(f.bot.state, 'DEGRADED');
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_CHECK').length, probes);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_RECOVERED').length, 1);
  assert.equal(f.events.filter(e => e.type === 'ENGINE_RECOVERED_WAITING_FOR_MANUAL_START').length, 0);
});
test('1000 repeated failures block entries/ticks and persist one ENGINE_ERROR, with bounded retry rate', async () => {
  const f = fixture(); let observations = 0;
  f.engine.exits.observeCandle = () => observations++;
  for (let i = 0; i < 1000; i++) { await f.engine.fail(dbError()); await f.engine.onTick('TESTUSDT', { close: 100, eventTime: f.now() }); }
  assert.equal(f.events.filter(e => e.type === 'ENGINE_ERROR').length, 1);
  assert.equal(observations, 1000); assert.equal(f.engine.pendingTicks.size, 1);
  assert.equal(f.engine.databasePersistence().incident.failures, 1000);
  assert.equal(f.engine.databasePersistence().canProbe(), false);
  assert.equal(await f.engine.decide({}), undefined);
  await assert.rejects(f.engine.prepareEntryAdmission({ thesis: {}, mode: 'PAPER' }, {}, {}), { admissionReason: 'DB_PERSISTENCE_BLOCKED' });
});
test('lost acknowledgement and restart retain critical evidence without duplicate recovery events', async () => {
  const f = fixture(); await f.engine.fail(dbError()); f.advance(2000); f.loseRead();
  assert.equal(await f.engine.recoverDatabasePersistence(), false);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_CHECK').length, 1, 'write was committed before readback disconnected');
  const oldId = f.engine.databasePersistence().incident.id;
  f.engine.dbPersistence = null;
  assert.equal(await f.engine.restoreDatabasePersistence(f.bot), true);
  const health = f.engine.databasePersistence(); health.now = f.now;
  health.incident.nextAttemptAt = f.now();
  assert.equal(health.incident.id, oldId);
  assert.equal(await f.engine.recoverDatabasePersistence(), false);
  f.advance(3000); assert.equal(await f.engine.recoverDatabasePersistence(), true);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_CHECK').length, 2);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_INCIDENT').length, 1);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_RECOVERED').length, 1);
  assert.equal(await f.engine.restoreDatabasePersistence(f.bot), false);
  f.engine.dbPersistence = null;
  assert.equal(await f.engine.restoreDatabasePersistence(f.bot), true, 'a fresh pool must prove current writes, even for an earlier resolved incident');
  const fresh = f.engine.databasePersistence(); fresh.now = f.now; fresh.incident.nextAttemptAt = f.now();
  assert.equal(await f.engine.recoverDatabasePersistence(), false);
  f.advance(3000); assert.equal(await f.engine.recoverDatabasePersistence(), true);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_CHECK').length, 2);
  assert.equal(f.events.filter(e => e.type === 'DB_PERSISTENCE_RECOVERED').length, 1);
});
test('a fresh memory checkpoint cannot hide failed durable PAPER management; no fill is reconstructed', async () => {
  const f = fixture(), durableAt = new Date(f.now() - 120000).toISOString();
  const p = row({ id: 7, symbol: 'TESTUSDT', mode: 'PAPER', status: 'OPEN_PROTECTED', managedByBot: true,
    quantity: 10, remainingQuantity: 10, openedAt: new Date(f.now() - 3600000), thesis: {},
    exitState: { lastObservedAt: durableAt, lastObservedPrice: 100 }, fundingState: {} });
  f.positions.push(p);
  const execution = { paperTransaction: work => f.sequelize.transaction(work), paperStopRecovery: new Map() };
  const exits = new Exit(execution, f.engine.events); exits.trackPosition(p, f.now());
  exits.checkpoints.set(p.id, { observation: { lastObservedAt: new Date(f.now()).toISOString() }, values: {}, at: f.now() });
  exits.persistenceInterrupted(dbError(), { id: 'incident', since: durableAt, lastFailureAt: new Date(f.now()).toISOString(), code: 'ECONNRESET' });
  let assessedAt;
  exits.paperRecovery.assess = async position => { assessedAt = position.exitState.lastObservedAt; return { safe: false, reason: 'DOWNTIME_LEVEL_POSSIBLE', fillsInferred: false }; };
  assert.equal(await exits.recoveryGate(p, 101, f.now(), {}), true);
  assert.equal(assessedAt, durableAt); assert.equal(p.exitState.lastObservedAt, durableAt);
  assert.equal(p.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED');
  assert.equal(p.exitState.operationalIntegrity.status, 'REVIEW_REQUIRED');
  assert.equal(p.quantity, 10); assert.equal(p.remainingQuantity, 10); assert.equal(p.status, 'OPEN_PROTECTED');
  assert.equal(f.events.filter(e => e.type === 'PAPER_PERSISTENCE_GAP').length, 1);
  f.advance(61000); await exits.recoveryGate(p, 101, f.now(), {});
  assert.equal(f.events.filter(e => e.type === 'PAPER_PERSISTENCE_GAP').length, 1);
});
test('checkpoint acknowledgement waits for transaction commit; rollback cannot advance durable coverage', async () => {
  const f = fixture(), before = new Date(f.now() - 30000).toISOString(), after = new Date(f.now()).toISOString();
  const p = row({ id: 1, mode: 'PAPER', symbol: 'TESTUSDT', status: 'OPEN_PROTECTED', managedByBot: true,
    remainingQuantity: 10, openedAt: new Date(before), thesis: {}, exitState: { lastObservedAt: before, lastObservedPrice: 100 } });
  const latest = row(structuredClone({ ...p, update: undefined, set: undefined, toJSON: undefined })); f.positions.push(latest);
  let fail = true;
  const execution = { paperTransaction: async work => {
    const callbacks = []; await work({ LOCK: { UPDATE: 'UPDATE' }, afterCommit: fn => callbacks.push(fn) });
    if (fail) throw Object.assign(Error('commit lost'), { code: 'ECONNRESET' });
    for (const fn of callbacks) await fn();
  } };
  const exits = new Exit(execution, f.engine.events); exits.trackPosition(p, f.now());
  const point = { values: {}, observation: { lastObservedAt: after, lastObservedPrice: 101 }, at: 1 }; exits.checkpoints.set(1, point);
  await assert.rejects(exits.flush(p), /commit lost/);
  assert.equal(point.at, 1); assert.equal(exits.durableObservations.get(1), before); assert.equal(p.exitState.lastObservedAt, before);
  fail = false; await exits.flush(p); assert.equal(exits.durableObservations.get(1), after); assert.equal(p.exitState.lastObservedAt, after);
});
test('historical gap projection selects only intersecting PAPER positions and never changes results', () => {
  const positions = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, mode: 'PAPER', symbol: 'T' + i,
    openedAt: '2026-10-20T22:00:00Z', closedAt: i < 6 ? '2026-10-21T01:00:00Z' : '2026-10-21T05:00:00Z', netPnl: String(i) }));
  const original = JSON.stringify(positions), events = Array.from({ length: 6096 }, (_, i) => ({ id: i,
    type: 'ENGINE_ERROR', createdAt: new Date(Date.parse('2026-10-21T02:43:20Z') + i * 380),
    metadata: { error: { code: 'ER_MAX_PREPARED_STMT_COUNT_REACHED' } } }));
  const integrity = service('paper-integrity').assess(positions, events);
  assert.deepEqual(integrity.affectedPositions.map(p => p.positionId), [7,8,9,10]);
  assert.equal(integrity.windows.length, 1); assert.equal(integrity.windows[0].events, 6096);
  assert.equal(integrity.measurementValid, false); assert.equal(integrity.fillsInferred, false);
  assert.equal(JSON.stringify(positions), original);
});
test('a new failure during recovery invalidates every earlier proof', async () => {
  let now = 0; const health = new DatabasePersistenceHealth({ now: () => now }); health.failure(dbError()); now = 2000;
  await health.verify(async () => {}, async () => true); assert.equal(health.incident.proofs, 1);
  health.failure(dbError()); assert.equal(health.incident.proofs, 0); assert.equal(health.writeReady, false);
  now += 10000; assert.equal(await health.verify(async () => {}, async () => true), false);
  assert.equal(health.blocked, true);
});
