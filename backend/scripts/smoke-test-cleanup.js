const assert = require('node:assert/strict');
const { createTestAdminConnection, createIsolatedTestDatabase, cleanupIsolatedTestDatabase } = require('./test-database');

(async () => {
  const admin = await createTestAdminConnection();
  try {
    // Partial provisioning failure must also clean the database already created.
    const queries = [];
    const fake = { query: async sql => {
      queries.push(sql);
      if (sql.startsWith('CREATE USER')) throw Object.assign(Error('fixture failure'), { code: 'FIXTURE_FAILURE' });
      return [[]];
    } };
    await assert.rejects(createIsolatedTestDatabase(fake, 'cleanup'), /FIXTURE_FAILURE/);
    assert.ok(queries.some(sql => sql.startsWith('DROP DATABASE')));
    assert.ok(!queries.some(sql => sql.startsWith('DROP USER')));
    for (const fail of [false, true]) {
      const resource = await createIsolatedTestDatabase(admin, 'cleanup');
      try {
        if (fail) throw Error('controlled test failure');
        const [rows] = await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [resource.database]);
        assert.equal(rows.length, 1);
      } catch (error) { assert.equal(error.message, 'controlled test failure'); }
      finally { await cleanupIsolatedTestDatabase(admin, resource); }
      const [databases] = await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [resource.database]);
      const [users] = await admin.query('SELECT User FROM mysql.user WHERE User = ? AND Host = ?', [resource.user, 'localhost']);
      assert.equal(databases.length, 0);
      assert.equal(users.length, 0);
      await cleanupIsolatedTestDatabase(admin, resource); // idempotent
      await assert.rejects(cleanupIsolatedTestDatabase(admin, { ...resource }), /Refusing cleanup/);
    }
    console.log('PASS: cleanup on success, test failure, provisioning failure; idempotent; unowned resources refused.');
  } finally { await admin.end(); }
})().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
