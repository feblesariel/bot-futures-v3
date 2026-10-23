const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels } = require('./helpers');
const { StorageHealth } = service('storage-health');
const GiB = 1024 ** 3, interval = 5 * 60 * 1000;

async function fixture(t, overrides = {}) {
  const sample = { now: 1000000, free: 50 * GiB, total: 100 * GiB, probes: 0, ...overrides }, logs = [];
  const logger = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (metadata, message) => logs.push({ level, metadata, message })]));
  const monitor = new StorageHealth({ now: () => sample.now, logger, statfs: async () => {
    sample.probes++;
    if (sample.error) throw sample.error;
    return { bsize: 1, blocks: sample.total, bavail: sample.free };
  } });
  t.after(() => monitor.stop());
  // No database argument or access is needed, including for the default path.
  await monitor.initialize();
  return { sample, monitor, logs, async measure(free = sample.free) {
    sample.free = free; sample.now += interval; return monitor.check(true);
  } };
}

test('sufficient space stays silent, including sudden occupancy changes and small volumes', async t => {
  const { monitor, logs, measure } = await fixture(t);
  await measure(49.8 * GiB); await measure(20 * GiB);
  assert.equal(monitor.snapshot().state, 'OK'); assert.equal(logs.length, 0);
  const small = await fixture(t, { total: 8 * GiB, free: 2 * GiB });
  assert.equal(small.monitor.snapshot().state, 'OK'); assert.equal(small.logs.length, 0);
  assert.equal(monitor.snapshot().path, require('node:path').resolve(__dirname, '..'));
});

test('exact 10%/5% thresholds, immediate critical priority and recovery between levels', async t => {
  const { monitor, measure, logs } = await fixture(t);
  for (const [percent, state, blocked] of [[10, 'WARNING', false], [9, 'WARNING', false],
    [5, 'CRITICAL', true], [4, 'CRITICAL', true], [5.1, 'WARNING', false], [10.1, 'OK', false]]) {
    const result = await measure(percent * GiB);
    assert.equal(result.state, state); assert.equal(result.blockNewEntries, blocked);
  }
  assert.deepEqual(logs.map(x => x.metadata.type), ['STORAGE_WARNING', 'STORAGE_CRITICAL', 'STORAGE_RECOVERED']);
  assert.equal(logs[1].level, 'error');
  assert.equal(monitor.snapshot().protectionRequiresBackendAndDatabase, true);
});

test('critical space on startup alerts immediately, without a confirmation window', async t => {
  const { logs, monitor } = await fixture(t, { free: 5 * GiB });
  assert.equal(monitor.snapshot().state, 'CRITICAL'); assert.equal(logs.length, 1);
  assert.equal(logs[0].metadata.type, 'STORAGE_CRITICAL'); assert.equal(logs[0].level, 'error');
});

test('capacity episodes do not repeat over time or oscillate around either boundary', async t => {
  const { monitor, measure, logs } = await fixture(t);
  await measure(10 * GiB);
  for (let i = 0; i < 12; i++) await measure((i % 2 ? 10.1 : 9.9) * GiB);
  assert.equal(logs.length, 2); // One warning and one recovery, even across an hour.
  assert.equal(monitor.snapshot().state, 'OK');
  await measure(5 * GiB);
  for (let i = 0; i < 12; i++) await measure((i % 2 ? 5.1 : 4.9) * GiB);
  assert.equal(logs.filter(x => x.metadata.type === 'STORAGE_CRITICAL').length, 1);
  await measure(10.5 * GiB); await measure(11 * GiB); await measure(10 * GiB);
  assert.equal(logs.filter(x => x.metadata.type === 'STORAGE_WARNING').length, 1);
  await measure(11.1 * GiB); await measure(10 * GiB);
  assert.equal(logs.filter(x => x.metadata.type === 'STORAGE_WARNING').length, 2);
});

test('read failure is UNKNOWN, deduplicated and automatically recovered, never disk full', async t => {
  const { sample, monitor, measure, logs } = await fixture(t, { error: Object.assign(Error('offline'), { code: 'EIO' }) });
  assert.equal(monitor.snapshot().state, 'UNKNOWN'); assert.equal(monitor.snapshot().reason, 'EIO');
  assert.equal(monitor.snapshot().blockNewEntries, true); assert.equal(monitor.snapshot().freeBytes, undefined);
  for (let i = 0; i < 4; i++) await measure();
  assert.deepEqual(logs.map(x => x.metadata.type), ['STORAGE_MONITOR_ERROR']);
  sample.error = null; await measure();
  assert.equal(monitor.snapshot().state, 'OK');
  assert.deepEqual(logs.map(x => x.metadata.type), ['STORAGE_MONITOR_ERROR', 'STORAGE_MONITOR_RECOVERED']);
  sample.error = Error('offline'); await measure();
  assert.equal(logs.at(-1).metadata.type, 'STORAGE_MONITOR_ERROR');
});

test('invalid disk readings stay unknown rather than reporting a capacity condition', async t => {
  for (const overrides of [{ total: 0 }, { total: Infinity }, { free: -1 }, { free: NaN }, { free: 101 * GiB }]) {
    const { monitor, logs } = await fixture(t, overrides);
    assert.equal(monitor.snapshot().reason, 'STORAGE_MEASUREMENT_INVALID');
    assert.equal(monitor.snapshot().state, 'UNKNOWN'); assert.equal(logs[0].metadata.type, 'STORAGE_MONITOR_ERROR');
  }
});

test('five-minute timer and admissions share one cached asynchronous probe; stop cancels it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sample, monitor, logs } = await fixture(t);
  sample.now += interval - 1; t.mock.timers.tick(interval - 1);
  await Promise.all(Array.from({ length: 1000 }, () => monitor.check(true)));
  assert.equal(sample.probes, 1);
  sample.now++; t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sample.probes, 2);
  sample.now += interval; t.mock.timers.tick(interval);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sample.probes, 3); assert.equal(logs.length, 0);
  monitor.stop(); sample.now += interval; t.mock.timers.tick(interval);
  assert.equal(sample.probes, 3);
  sample.now += interval + 1;
  assert.equal(monitor.snapshot().state, 'UNKNOWN');
  assert.equal(monitor.snapshot().reason, 'STORAGE_CHECK_STALE');
});

test('slow filesystem I/O does not block the event loop and concurrent calls coalesce', async t => {
  let resolveProbe, probes = 0;
  const monitor = new StorageHealth({ statfs: () => {
    probes++; return new Promise(resolve => { resolveProbe = resolve; });
  } });
  t.after(() => monitor.stop());
  const initialized = monitor.initialize(), admissions = Array.from({ length: 50 }, () => monitor.check(true));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 1); assert.equal(monitor.snapshot().state, 'UNKNOWN');
  resolveProbe({ bsize: 1, blocks: 100, bavail: 50 });
  await Promise.all([initialized, ...admissions]); assert.equal(probes, 1);
  assert.equal(monitor.snapshot().state, 'OK');
});

test('protected Windows path resolves its actual mounted volume once without changing permissions', async t => {
  let now = 1000000, resolutions = 0, probes = 0;
  const volume = "\\\\?\\Volume{isolated}\\", monitor = new StorageHealth({
    now: () => now,
    resolveVolume: async directory => { resolutions++; assert.match(directory, /mysql/); return volume; },
    statfs: async directory => { probes++; if (directory !== volume) throw Object.assign(Error('protected'), { code: 'EPERM' });
      return { bsize: 1, blocks: 240 * GiB, bavail: 30 * GiB }; } });
  t.after(() => monitor.stop());
  await monitor.initialize({ storagePath: 'C:/mysql/data' });
  assert.equal(monitor.snapshot().state, 'OK'); assert.equal(monitor.snapshot().volumePath, volume);
  now += interval; await monitor.check(true);
  assert.equal(resolutions, 1); assert.equal(probes, 3);
});

for (const mode of ['PAPER', 'LIVE']) test(mode + ': storage guard rejects before DB, Risk or orders; healthy storage reaches existing admission checks', async () => {
  resetModels({});
  const engine = Object.create(service('engine').prototype), position = { mode, thesis: {} };
  engine.storageHealth = { check: async () => ({ blockNewEntries: true }) };
  await assert.rejects(engine.prepareEntryAdmission(position, {}, {}), error => error.postNotSent && error.admissionReason === 'MYSQL_STORAGE_UNSAFE');
  engine.storageHealth.check = async () => ({ blockNewEntries: false });
  await assert.rejects(engine.prepareEntryAdmission(position, {}, {}), error => error.admissionReason === 'ADMISSION_MISSING');
});

test('frontend exposes low-space and unavailable protection warnings without claiming PAPER protection', async () => {
  const { systemStatusRows } = await import('../../frontend/src/system-status.mjs');
  for (const storage of [{ state: 'CRITICAL', blockNewEntries: true, freeBytes: 4 * GiB },
    { state: 'UNKNOWN', blockNewEntries: true }]) {
    const row = systemStatusRows({ storage }, false).find(x => x.label === 'Almacenamiento');
    assert.equal(row.tone, 'warn'); assert.equal(row.text, 'Entradas bloqueadas');
    assert.match(row.detail, /backend y base de datos disponibles/); assert.doesNotMatch(row.detail, /crecimiento/i);
  }
});
