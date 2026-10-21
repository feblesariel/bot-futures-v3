// Explicit, bounded integration run. Starts its own disposable mysqld with an
// empty datadir and a randomly allocated localhost port. Never loads .env/models.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const { Sequelize, DataTypes } = require('sequelize');
const persistence = require('../src/services/record-persistence');
const databaseOptions = require('../src/services/database-options');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const binary = process.env.TRADING_V3_TEST_MYSQLD || 'C:/Program Files/MySQL/MySQL Server 8.0/bin/mysqld.exe';
async function availablePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trading-v3-mysql-test-'));
  await fs.writeFile(path.join(directory, '.fixture-owned'), 'prepared-statements-integration');
  const datadir = path.join(directory, 'data'); await fs.mkdir(datadir);
  const port = await availablePort(), basedir = path.dirname(path.dirname(binary));
  const common = ['--no-defaults', '--basedir=' + basedir, '--datadir=' + datadir,
    '--innodb-buffer-pool-size=32M', '--innodb-redo-log-capacity=32M', '--mysqlx=OFF', '--skip-log-bin'];
  let server, admin, sequelize, connection;
  let serverExited;
  try {
    const initialize = spawn(binary, [...common, '--initialize-insecure', '--log-error=' + path.join(directory, 'initialize.log')], { windowsHide: true, stdio: 'ignore' });
    const initialized = await new Promise((resolve, reject) => { initialize.once('error', reject); initialize.once('exit', resolve); });
    assert.equal(initialized, 0, 'isolated mysqld initialization failed: ' + await fs.readFile(path.join(directory, 'initialize.log'), 'utf8'));
    server = spawn(binary, [...common, '--bind-address=127.0.0.1', '--port=' + port,
      '--log-error=' + path.join(directory, 'server.log')], { windowsHide: true, stdio: 'ignore' });
    serverExited = new Promise(resolve => server.once('exit', resolve));
    for (let i = 0; i < 120; i++) {
      try { admin = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: '', connectTimeout: 500 }); break; }
      catch (error) { if (server.exitCode != null) throw Error(await fs.readFile(path.join(directory, 'server.log'), 'utf8')); await sleep(250); }
    }
    assert.ok(admin, 'isolated server did not start');
    const [[identity]] = await admin.query('SELECT @@datadir datadir,@@port port');
    assert.equal(path.resolve(identity.datadir), path.resolve(datadir)); assert.equal(identity.port, port);
    await admin.query('CREATE DATABASE incident_fixture');
    sequelize = new Sequelize('incident_fixture', 'root', '', { host: '127.0.0.1', port, dialect: 'mysql', logging: false, ...databaseOptions });
    const Position = sequelize.define('Position', { status: DataTypes.STRING, quantity: DataTypes.DECIMAL(30,12),
      currentStop: DataTypes.DECIMAL(30,12), thesis: DataTypes.JSON, policySnapshot: DataTypes.JSON,
      exitState: DataTypes.JSON, note: DataTypes.STRING });
    const CriticalEvent = sequelize.define('CriticalEvent', { eventKey: { type: DataTypes.STRING, unique: true }, evidence: DataTypes.JSON });
    const MarketSnapshot = sequelize.define('MarketSnapshot', { quoteVolume: DataTypes.DECIMAL(30,4),
      spreadPct: DataTypes.DECIMAL(12,6), funding: DataTypes.DECIMAL(12,8), watchPriorityScore: DataTypes.DECIMAL(8,3), outcome: DataTypes.JSON });
    persistence.install(Position); await sequelize.sync();
    const originalQuery = sequelize.query.bind(sequelize), updates = [];
    sequelize.query = async (sql, options) => {
      if (typeof sql === 'object' && sql.query.startsWith('UPDATE')) updates.push({ text: sql.query, bind: sql.bind });
      return originalQuery(sql, options);
    };
    const snapshot = { original: 'x'.repeat(256 * 1024) };
    const previousTexts = new Set();
    const generator = sequelize.getQueryInterface().queryGenerator;
    for (let i = 1; i <= 1000; i++) previousTexts.add(generator.updateQuery('Positions', { exitState: Sequelize.literal(
      'JSON_SET(`exitState`,' + sequelize.escape('$.observed.price') + ',CAST(' + sequelize.escape(JSON.stringify(i)) + ' AS JSON))') },
      { id: 1 }, {}, Position.rawAttributes).query);
    assert.equal(previousTexts.size, 1000);
    let position = await Position.create({ status: 'OPEN_PROTECTED', quantity: 10, currentStop: 99,
      thesis: snapshot, policySnapshot: snapshot, exitState: { observed: { price: 100, at: 'initial' }, list: [1], old: true } });
    for (let i = 1; i <= 1000; i++) await position.update({ currentStop: 99 + i / 100000,
      exitState: { ...position.exitState, observed: { price: 100 + i / 10000, at: 'observation-' + i } } });
    const valueVariants = new Set(updates.map(q => q.text)).size;
    assert.equal(valueVariants, 2); assert.equal(updates.length, 2000);
    assert.ok(updates.every(q => !q.text.includes('observation-') && !q.text.includes('observed')));
    assert.ok(updates.some(q => q.bind.some(v => typeof v === 'string' && v.includes('observation-1000') && JSON.parse(v).set.some(([path]) => path === '$."observed"."at"'))));
    assert.ok(updates.every(q => !q.bind.includes(JSON.stringify(snapshot))));
    assert.ok(updates.every(q => !q.bind.some(v => typeof v === 'string' && v.includes('x'.repeat(1024)))));
    const afterValues = updates.length;
    for (let i = 0; i < 1000; i++) await position.update({ quantity: 10, currentStop: position.currentStop, exitState: structuredClone(position.exitState) });
    assert.equal(updates.length, afterValues);
    const unchangedUpdates = updates.length - afterValues;
    await position.update({ status: 'CLOSED' }); await position.reload(); assert.equal(position.status, 'CLOSED');
    assert.deepEqual(position.policySnapshot, snapshot); assert.deepEqual(position.thesis, snapshot);
    const specialKey = 'quoted"\\.\' ; DROP TABLE Positions; --';
    const typed = { ...position.exitState, [specialKey]: { nil: null, yes: true, no: false, number: 1.23456789,
      list: [null, true, 12, 'text', { a: 1 }] }, list: [1, ...Array.from({ length: 40 }, (_, i) => i)] };
    delete typed.old;
    await position.update({ exitState: typed }); await position.reload(); assert.deepEqual(position.exitState, typed);
    assert.ok(updates.every(q => !q.text.includes('DROP TABLE')));
    // Every scalar subset and arbitrarily many paths reuse the same templates.
    for (let i = 0; i < 100; i++) {
      const next = { ['key-' + i]: i, data: [i, null] };
      await position.update({ ...(i % 2 ? { quantity: i } : { note: String(i) }), exitState: next });
    }
    assert.equal(new Set(updates.map(q => q.text)).size, 2);
    await position.update({ exitState: null }); await position.reload(); assert.equal(position.exitState, null);
    for (const value of [[], [1, null, { a: true }], 1.2, false, 'root string', { restored: true }]) {
      await position.update({ exitState: value }); await position.reload(); assert.deepEqual(position.exitState, value);
    }
    assert.equal(new Set(updates.map(q => q.text)).size, 3);
    const durable = position.toJSON();
    let calls = 0;
    sequelize.query = async (sql, options) => {
      if (sql?.query?.startsWith('UPDATE') && ++calls === 2) throw Object.assign(Error('injected connection loss'), { code: 'ECONNRESET' });
      return originalQuery(sql, options);
    };
    await assert.rejects(position.update({ status: 'FAILED', exitState: { different: true } }), /injected/);
    sequelize.query = originalQuery; await position.reload();
    assert.equal(position.status, durable.status); assert.deepEqual(position.exitState, durable.exitState);
    // A disconnect after commit leaves a durable event, retry/restart finds it.
    const writeCritical = () => sequelize.transaction(async transaction => {
      const locked = await Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
      const [event] = await CriticalEvent.findOrCreate({ where: { eventKey: 'critical:1' }, defaults: { evidence: { confirmed: true } }, transaction });
      await locked.update({ status: 'CONFIRMED', exitState: { eventId: event.id } }, { transaction });
    });
    await writeCritical();
    const leases = await Promise.all(Array.from({ length: 8 }, () => sequelize.connectionManager.getConnection()));
    assert.ok(leases.every(c => c.config.maxPreparedStatements === 256));
    const beforeClose = Number((await admin.query("SHOW GLOBAL STATUS LIKE 'Com_stmt_close'"))[0][0].Value);
    for (let i = 0; i < 3200; i++) await new Promise((resolve, reject) => leases[i % 8].execute(`SELECT ? value /* fixture-${i} */`, [i], error => error ? reject(error) : resolve()));
    connection = leases[0];
    for (let i = 0; i < 600; i++) await new Promise((resolve, reject) => connection.execute(`SELECT ? value /* eviction-${i} */`, [i], error => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => connection.query('SELECT 1', error => error ? reject(error) : resolve()));
    const counts = leases.map(c => c._statements.size); assert.ok(counts.every(n => n === 256));
    const current = Number((await admin.query("SHOW GLOBAL STATUS LIKE 'Prepared_stmt_count'"))[0][0].Value);
    const closes = Number((await admin.query("SHOW GLOBAL STATUS LIKE 'Com_stmt_close'"))[0][0].Value) - beforeClose;
    assert.ok(current <= 8 * 256); assert.ok(closes > 0);
    for (const lease of leases) await sequelize.connectionManager.releaseConnection(lease);
    await sequelize.connectionManager.destroyConnection(connection); connection = null;
    await writeCritical();
    assert.equal(await CriticalEvent.count(), 1);
    position = await Position.findByPk(position.id); assert.equal(position.status, 'CONFIRMED');
    assert.equal(position.exitState.eventId, (await CriticalEvent.findOne()).id);
    const rawSnapshot = { quoteVolume: '12345.67890123', spreadPct: '0.123456789', funding: '0.000123456789', watchPriorityScore: '74.1234567', outcome: { retained: true } };
    const writeSnapshot = data => sequelize.transaction(async transaction => {
      const snapshot = await MarketSnapshot.create(data, { transaction });
      const warnings = await sequelize.query('SHOW WARNINGS', { transaction, type: Sequelize.QueryTypes.SELECT });
      return { snapshot, warnings };
    });
    const priorSnapshot = await writeSnapshot(rawSnapshot);
    assert.ok(priorSnapshot.warnings.some(w => Number(w.Code) === 1265));
    const normalized = require('../src/services/market-snapshot-persistence').record(rawSnapshot);
    const correctedSnapshot = await writeSnapshot(normalized);
    assert.equal(correctedSnapshot.warnings.length, 0); await correctedSnapshot.snapshot.reload();
    assert.deepEqual(correctedSnapshot.snapshot.outcome.storagePrecision.original,
      Object.fromEntries(Object.entries(rawSnapshot).filter(([key]) => key !== 'outcome')));
    assert.equal(correctedSnapshot.snapshot.outcome.retained, true);
    // Exercise the exact notification JSON comparison against real MySQL.
    for (const value of [true, false]) await sequelize.transaction(async transaction => {
      const bind = { document: JSON.stringify({ recoveryPending: value }) };
      const [old] = await sequelize.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(CAST($document AS JSON),'$.recoveryPending'))=TRUE matched", { bind, transaction, type: Sequelize.QueryTypes.SELECT });
      const warnings = await sequelize.query('SHOW WARNINGS', { transaction, type: Sequelize.QueryTypes.SELECT });
      assert.ok(warnings.some(w => Number(w.Code) === 1292));
      const [correct] = await sequelize.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(CAST($document AS JSON),'$.recoveryPending'))=$expected matched", { bind: { ...bind, expected: 'true' }, transaction, type: Sequelize.QueryTypes.SELECT });
      assert.equal(correct.matched, value ? 1 : 0);
      assert.equal((await sequelize.query('SHOW WARNINGS', { transaction, type: Sequelize.QueryTypes.SELECT })).length, 0);
      if (value) assert.equal(old.matched, 0, 'old boolean comparison missed true JSON values');
    });
    console.log(JSON.stringify({ mysql: 'isolated', valueChanges: 1000, beforeValueSqlVariants: previousTexts.size,
      afterSqlVariants: valueVariants, unchangedUpdates,
      allJsonShapes: 3, poolConnections: 8, effectiveCache: 256, cachedPerConnection: counts,
      serverPreparedCount: current, evictionsClosed: closes, atomicRollback: true, criticalEventsAfterReconnect: 1,
      snapshotWarningsBefore: priorSnapshot.warnings.length, snapshotWarningsAfter: correctedSnapshot.warnings.length, jsonBooleanWarningsAfter: 0 }));
  } finally {
    await sequelize?.close().catch(() => {});
    if (admin) { try { await admin.query('SHUTDOWN'); } catch {} await admin.end().catch(() => {}); }
    if (server) {
      const stopped = await Promise.race([serverExited.then(() => true), sleep(10000).then(() => false)]);
      if (!stopped) { server.kill(); await serverExited; }
    }
    const absolute = path.resolve(directory), prefix = path.resolve(os.tmpdir()) + path.sep + 'trading-v3-mysql-test-';
    if (!absolute.startsWith(prefix) || await fs.readFile(path.join(absolute, '.fixture-owned'), 'utf8') !== 'prepared-statements-integration')
      throw Error('Refusing cleanup outside the owned isolated fixture');
    await fs.rm(absolute, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
