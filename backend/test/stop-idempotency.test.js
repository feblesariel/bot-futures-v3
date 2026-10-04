const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const ExitManager = service('exit'), Execution = service('execution');
const { StopReplacement } = service('stop-replacement');
const { projectPositionHistory } = service('position-history');

function fixture(overrides = {}) {
  const now = Date.now(), events = [], writes = { position: 0, order: 0, reads: 0 };
  const stored = {
    id: 10, symbol: 'ZAMAUSDT', mode: 'PAPER', managedByBot: true, status: 'OPEN_PROTECTED',
    strategy: 'MEAN_REVERSION', side: 'LONG', entryPrice: '0.090404632403',
    stopPrice: '0.089423101254', currentStop: '0.089423101254', targetPrice: '0.2',
    quantity: 100, remainingQuantity: 50, partialTaken: true, highestPrice: .090404632403,
    lowestPrice: .090404632403, mfe: 0, mae: 0, openedAt: new Date(now),
    policySnapshot: { paperFeePct: .045, strategyPolicies: { MEAN_REVERSION: { breakEvenAtR: 1 } } },
    exchangeSnapshot: { filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00001000' }] },
    thesis: {}, exitState: {}, ...overrides,
  };
  const read = () => {
    const p = row(structuredClone(stored));
    p.update = async (values, options) => {
      if (!values.exitState?.recovery) assert.equal(options?.transaction?.LOCK.UPDATE, 'UPDATE', 'stop/checkpoint writes occur in a transaction');
      writes.position++;
      const persisted = structuredClone(values);
      // Reproduce the incident: DECIMAL(30,12) rounds the float, JSON does not.
      if ('currentStop' in persisted) persisted.currentStop = Number(values.currentStop).toFixed(12);
      Object.assign(stored, persisted); Object.assign(p, structuredClone(persisted)); return p;
    };
    return p;
  };
  let transactions = Promise.resolve();
  resetModels({
    sequelize: { transaction: work => {
      const turn = transactions.then(() => work({ LOCK: { UPDATE: 'UPDATE' } }));
      transactions = turn.catch(() => {}); return turn;
    } },
    Configuration: { findOne: async () => ({ mode: 'PAPER' }) },
    Position: { findAll: async () => [read()], findByPk: async (_id, options) => {
      if (options) assert.equal(options.lock, 'UPDATE'); writes.reads++; return read();
    } },
    Order: { update: async (_values, options) => { assert.ok(options.transaction); writes.order++; } },
  });
  const eventService = { add: async (...args) => events.push(args) };
  const execution = new Execution(noNetwork, eventService, noNetwork);
  execution.closePaper = async () => assert.fail('No fills or closes in stop tests');
  return { now, stored, read, events, writes, eventService, execution, manager: new ExitManager(execution, eventService) };
}

test('ZAMA DECIMAL/JSON regression: BE emits once and 100 subsequent ticks write nothing', async () => {
  const f = fixture();
  await f.manager.onPrice('ZAMAUSDT', .0915, f.now);
  assert.equal(Number(f.stored.currentStop), .09049);
  assert.equal(f.stored.exitState.breakEven.applied, true);
  assert.equal(f.events.filter(e => e[0] === 'STOP_UPDATED').length, 1);
  const writes = { ...f.writes };
  for (let i = 1; i <= 100; i++) await f.manager.onPrice('ZAMAUSDT', .0915, f.now + i);
  assert.equal(f.writes.position, writes.position); assert.equal(f.writes.order, 1);
  assert.equal(f.stored.exitState.stopUpdates.length, 1); assert.equal(f.events.length, 1);
});

test('restart honors persisted BE, including old stopUpdates without the new marker', async () => {
  const f = fixture({ currentStop: '0.090485996572', exitState: { stopUpdates: [{ price: .09048599657216268, reason: 'BREAK_EVEN', at: new Date().toISOString() }] } });
  const restarted = new ExitManager(f.execution, f.eventService);
  restarted.restorePaper([f.read()]);
  await restarted.onPrice('ZAMAUSDT', .0915, f.now);
  await restarted.onPrice('ZAMAUSDT', .0915, f.now + 1000);
  assert.equal(f.stored.currentStop, '0.090485996572');
  assert.equal(f.writes.order, 0); assert.equal(f.events.filter(e => e[0] === 'STOP_UPDATED').length, 0);
  assert.equal(f.stored.exitState.stopUpdates.length, 1);
});

test('same tick and worse stops cause no reads, updates, order changes or audit events', async () => {
  const f = fixture({ currentStop: '0.090490000000' });
  for (const value of [.09049000000000001, .090491, .09048]) assert.equal(await f.manager.updatePaperStop(f.read(), value, 'ATR_TRAILING'), false);
  assert.deepEqual(f.writes, { position: 0, order: 0, reads: 0 }); assert.equal(f.events.length, 0);
});

for (const side of ['LONG', 'SHORT']) test(`${side} trailing improves exactly one tick once`, async () => {
  const f = fixture({ side, currentStop: '0.090500000000' });
  const next = side === 'LONG' ? .09051 : .09049;
  assert.equal(await f.manager.updatePaperStop(f.read(), next, 'ATR_TRAILING'), true);
  assert.equal(await f.manager.updatePaperStop(f.read(), next + (side === 'LONG' ? 1e-13 : -1e-13), 'ATR_TRAILING'), false);
  assert.equal(await f.manager.updatePaperStop(f.read(), .09050, 'ATR_TRAILING'), false);
  assert.equal(f.writes.position, 1); assert.equal(f.writes.order, 1); assert.equal(f.events.length, 1);
});

test('concurrent stale callbacks across managers re-read the locked position and emit one BE', async () => {
  const f = fixture();
  const other = new ExitManager(new Execution(noNetwork, f.eventService, noNetwork), f.eventService);
  const stale = Array.from({ length: 100 }, () => f.read());
  const results = await Promise.all(stale.map((p, i) => (i % 2 ? f.manager : other).updatePaperStop(p, .09048599657216268, 'BREAK_EVEN')));
  assert.equal(results.filter(Boolean).length, 1); assert.equal(f.writes.position, 1);
  assert.equal(f.writes.order, 1); assert.equal(f.events.length, 1);
});

test('a checkpoint cannot overwrite a concurrently persisted BE and unchanged flush writes nothing', async () => {
  const f = fixture();
  f.manager.checkpoints.set(10, { values: { highestPrice: .0915 }, observation: { lastObservedPrice: .0915, lastObservedAt: new Date(f.now).toISOString() }, at: f.now });
  await Promise.all([f.manager.updatePaperStop(f.read(), .09048599657216268, 'BREAK_EVEN'), f.manager.flush(f.read())]);
  assert.equal(f.stored.exitState.stopUpdates.length, 1); assert.equal(f.stored.exitState.breakEven.applied, true);
  const writes = f.writes.position; await f.manager.flush(f.read()); assert.equal(f.writes.position, writes);
});

test('closed positions cannot acquire a new protection from a stale callback', async () => {
  const f = fixture(), stale = f.read(); f.stored.status = 'CLOSED';
  assert.equal(await f.manager.updatePaperStop(stale, .09049, 'BREAK_EVEN'), false);
  assert.equal(f.writes.position, 0); assert.equal(f.events.length, 0);
});

test('historical projection presents one real tick change while preserving all 538 recorded updates', () => {
  const f = fixture();
  f.stored.exitState.stopUpdates = Array.from({ length: 538 }, (_, i) => ({ reason: 'BREAK_EVEN', price: .09048599657216268, at: new Date(f.now + i * 250).toISOString() }));
  const result = projectPositionHistory(f.stored);
  assert.equal(result.managementTimeline.filter(e => e.type === 'BREAK_EVEN_ACTIVATED').length, 1);
  assert.equal(result.stopEvolution.updates.length, 1); assert.equal(f.stored.exitState.stopUpdates.length, 538);
  assert.equal(projectPositionHistory(f.stored).managementTimeline.find(e => e.type === 'BREAK_EVEN_ACTIVATED').id, result.managementTimeline.find(e => e.type === 'BREAK_EVEN_ACTIVATED').id);
});

test('LIVE same tick is a no-op before cancel, order writes or safety replacement phases', async () => {
  resetModels({});
  const p = row({ symbol: 'TESTUSDT', side: 'LONG', currentStop: 100, exitState: {}, thesis: {} });
  const controller = new StopReplacement({ binance: { exchange: async () => ({ tick: '0.1' }) }, events: noNetwork });
  assert.equal(await controller.replace(p, 100.000000001, 'ATR_TRAILING'), false);
  p.exitState = { stopUpdates: [{ reason: 'BREAK_EVEN', price: 100 }] };
  assert.equal(await controller.replace(p, 101, 'BREAK_EVEN'), false);
});
