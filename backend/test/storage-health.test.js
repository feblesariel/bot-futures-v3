const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels } = require('./helpers');
const { StorageHealth } = service('storage-health');
const GiB = 1024 ** 3;
test('local datadir probe uses metadata only, warnings are bounded and critical space blocks entries', async () => {
  let now = 1000000, free = 30 * GiB, queries = 0, probes = 0;
  const logs = [], monitor = new StorageHealth({ now: () => now, logger: { warn: (...args) => logs.push(args) },
    statfs: async () => { probes++; return { bsize: 1, blocks: 240 * GiB, bavail: free }; } });
  await monitor.initialize({ query: async sql => { queries++; assert.equal(sql, 'SELECT @@datadir AS datadir'); return [{ datadir: 'C:/mysql/data' }]; } }, { host: 'localhost' });
  try {
    assert.equal(monitor.snapshot().state, 'OK');
    free = 15 * GiB; now += 30000; await monitor.check(true);
    assert.equal(monitor.snapshot().state, 'WARNING'); assert.equal(monitor.snapshot().blockNewEntries, false);
    free = 4 * GiB; now += 30000; await monitor.check(true);
    assert.equal(monitor.snapshot().state, 'CRITICAL'); assert.equal(monitor.snapshot().blockNewEntries, true);
    for (let i = 0; i < 1000; i++) await monitor.check();
    assert.equal(queries, 1); assert.equal(probes, 3); assert.equal(logs.length, 2);
    assert.equal(monitor.snapshot().fastGrowth, true);
    now += 61000; assert.equal(monitor.snapshot().blockNewEntries, true); assert.equal(monitor.snapshot().state, 'UNKNOWN');
    assert.equal(monitor.snapshot().protectionRequiresBackendAndDatabase, true);
  } finally { monitor.stop(); }
});
test('measurement errors and remote unmapped databases fail closed for new entries only', async () => {
  const monitor = new StorageHealth({ statfs: async () => { throw Error('unavailable'); } });
  await monitor.initialize({ query: async () => { throw Error('No query allowed'); } }, { host: 'remote.example' });
  try { assert.equal(monitor.snapshot().blockNewEntries, true); assert.equal(monitor.snapshot().reason, 'REMOTE_DB_STORAGE_PATH_REQUIRED'); }
  finally { monitor.stop(); }
});
test('protected Windows datadir resolves its actual mounted volume once without changing permissions', async () => {
  let resolutions = 0, probes = 0;
  const volume = '\\\\?\\Volume{isolated}\\', monitor = new StorageHealth({
    resolveVolume: async directory => { resolutions++; assert.match(directory, /mysql/); return volume; },
    statfs: async directory => { probes++; if (directory !== volume) throw Object.assign(Error('protected'), { code: 'EPERM' });
      return { bsize: 1, blocks: 240 * GiB, bavail: 30 * GiB }; } });
  await monitor.initialize({}, { storagePath: 'C:/mysql/data' });
  try {
    assert.equal(monitor.snapshot().state, 'OK'); assert.equal(monitor.snapshot().volumePath, volume);
    await monitor.check(true); assert.equal(resolutions, 1); assert.equal(probes, 3);
  } finally { monitor.stop(); }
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
  const rows = systemStatusRows({ storage: { state: 'CRITICAL', blockNewEntries: true, freeBytes: 4 * GiB } }, false);
  const row = rows.find(x => x.label === 'Disco MySQL');
  assert.equal(row.tone, 'warn'); assert.equal(row.text, 'Entradas bloqueadas'); assert.match(row.detail, /backend y base de datos disponibles/);
});

test('high growth reports the whole C: volume, never MySQL directory growth, with unchanged protections', async () => {
  let now=1000000,free=153*GiB;const logs=[];
  const monitor=new StorageHealth({now:()=>now,logger:{warn:(...args)=>logs.push(args)},
    statfs:async()=>({bsize:1,blocks:240*GiB,bavail:free})});
  await monitor.initialize({}, {storagePath:'C:/mysql/data'});
  try {
    now+=60000;free-=GiB/10;await monitor.check(true);
    assert.equal(monitor.snapshot().reason,'VOLUME_GROWTH_HIGH');assert.equal(monitor.snapshot().growthScope,'WHOLE_VOLUME');
    assert.equal(monitor.snapshot().blockNewEntries,false);assert.equal(logs.length,1);
    assert.match(logs[0][1],/volumen C: completo/);assert.match(logs[0][1],/No atribuye el crecimiento a MySQL/);
    const {systemStatusRows}=await import('../../frontend/src/system-status.mjs');
    const detail=systemStatusRows({storage:monitor.snapshot()}).find(r=>r.label==='Disco MySQL').detail;
    assert.match(detail,/volumen completo/);assert.match(detail,/otros procesos/);
  }finally{monitor.stop();}
});
