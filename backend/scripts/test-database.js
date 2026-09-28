// Test-only ownership registry: never discover/drop databases by prefix alone.
const mysql = require('mysql2/promise');
const { randomBytes } = require('node:crypto');
const owned = new WeakMap();
const databasePattern = /^v3_finance_smoke_(?:first_run_)?\d{13}_[a-f0-9]{6}$/;
const userPattern = /^v3test_[a-f0-9]{10}$/;

async function createTestAdminConnection() {
  // Test provisioning must also work before an application .env exists.
  const env = require('../../scripts/setup-helpers').readEnv();
  return mysql.createConnection({
    host: process.env.DB_HOST || env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || env.DB_PORT || 3306),
    user: process.env.TEST_DB_ADMIN_USER || 'root',
    password: process.env.TEST_DB_ADMIN_PASSWORD ?? 'root',
    connectTimeout: 5000,
  });
}

async function cleanupIsolatedTestDatabase(admin, resource) {
  const state = owned.get(resource);
  if (!state || state.admin !== admin || !databasePattern.test(resource.database) || !userPattern.test(resource.user)) {
    throw Error('Refusing cleanup: database/user not created by this test invocation.');
  }
  const failures = [];
  if (state.databaseCreated) {
    try { await admin.query(`DROP DATABASE ${mysql.escapeId(resource.database)}`); state.databaseCreated = false; }
    catch (error) { failures.push(`database cleanup (${error.code || 'FAILED'})`); }
  }
  if (state.userCreated) {
    try { await admin.query('DROP USER ?@?', [resource.user, 'localhost']); state.userCreated = false; }
    catch (error) { failures.push(`test user cleanup (${error.code || 'FAILED'})`); }
  }
  if (failures.length) throw Error(failures.join('; '));
}

async function createIsolatedTestDatabase(admin, test = '') {
  if (test && !/^[a-z-]+$/.test(test)) throw Error('Invalid isolated test name');
  const resource = Object.freeze({
    database: `v3_finance_smoke_${test === 'first-run' ? 'first_run_' : ''}${Date.now()}_${randomBytes(3).toString('hex')}`,
    user: `v3test_${randomBytes(5).toString('hex')}`,
    password: randomBytes(24).toString('base64url'),
  });
  const state = { admin, databaseCreated: false, userCreated: false };
  owned.set(resource, state);
  try {
    // No IF NOT EXISTS: collisions must fail without adopting another resource.
    await admin.query(`CREATE DATABASE ${mysql.escapeId(resource.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    state.databaseCreated = true;
    await admin.query('CREATE USER ?@? IDENTIFIED BY ?', [resource.user, 'localhost', resource.password]);
    state.userCreated = true;
    await admin.query(`GRANT ALL PRIVILEGES ON ${mysql.escapeId(resource.database)}.* TO ?@?`, [resource.user, 'localhost']);
    return resource;
  } catch (error) {
    try { await cleanupIsolatedTestDatabase(admin, resource); }
    catch (cleanupError) { throw Error(`Test provisioning failed (${error.code || 'FAILED'}); ${cleanupError.message}`); }
    throw Error(`Test provisioning failed (${error.code || 'FAILED'}).`);
  }
}

module.exports = { createTestAdminConnection, createIsolatedTestDatabase, cleanupIsolatedTestDatabase };
