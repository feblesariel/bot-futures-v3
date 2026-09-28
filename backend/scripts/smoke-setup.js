// Fresh source-only installation: never provision the operator's database/env.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { createTestAdminConnection, createIsolatedTestDatabase, cleanupIsolatedTestDatabase } = require('./test-database');
const repo = path.resolve(__dirname, '../..');

async function run(args, cwd, env) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(Error(`Setup smoke command failed (${code}).`)));
  });
}

(async () => {
  const admin = await createTestAdminConnection();
  let resource, fixture, server;
  try {
    resource = await createIsolatedTestDatabase(admin, 'setup');
    const tempRoot = path.join(repo, '.tmp');
    fs.mkdirSync(tempRoot, { recursive: true });
    fixture = fs.mkdtempSync(path.join(tempRoot, 'setup-'));
    for (const name of ['package.json', '.gitignore', 'README.md', 'scripts', 'docs',
      'backend/package.json', 'backend/package-lock.json', 'backend/.env.example', 'backend/src', 'backend/scripts',
      'frontend/package.json', 'frontend/package-lock.json', 'frontend/index.html', 'frontend/vite.config.js', 'frontend/src', 'frontend/public']) {
      const source = path.join(repo, name);
      if (fs.existsSync(source)) fs.cpSync(source, path.join(fixture, name), { recursive: true });
    }
    assert.ok(!fs.existsSync(path.join(fixture, 'backend/.env')));
    assert.ok(!fs.existsSync(path.join(fixture, 'frontend/dist')));
    assert.ok(!fs.existsSync(path.join(fixture, 'backend/node_modules')));
    const env = { ...process.env, DOTENV_CONFIG_PATH: path.join(fixture, 'backend/.env'),
      SETUP_NON_INTERACTIVE: '1', SETUP_APP_DB_USER: resource.user,
      // The temporary account is provisioned for localhost only.
      DB_HOST: 'localhost', DB_PORT: String(admin.config.port), DB_NAME: resource.database,
      DB_USER: resource.user, DB_PASSWORD: resource.password,
      SETUP_MYSQL_ADMIN_USER: process.env.TEST_DB_ADMIN_USER || 'root',
      SETUP_MYSQL_ADMIN_PASSWORD: process.env.TEST_DB_ADMIN_PASSWORD ?? 'root',
      SETUP_ADMIN_EMAIL: 'setup-smoke@local.test', SETUP_ADMIN_PASSWORD: randomBytes(24).toString('base64url'),
      LIVE_AUTONOMOUS_ENABLED: 'false', PORT: '3320' };
    const npm = process.env.npm_execpath;
    if (!npm || !fs.existsSync(npm)) throw Error('Run this test through npm run smoke:setup.');
    await run([npm, 'run', 'setup'], fixture, env);
    const envBefore = fs.readFileSync(env.DOTENV_CONFIG_PATH);
    const connection = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT), user: resource.user, password: resource.password, database: resource.database });
    try {
      const [usersBefore] = await connection.query('SELECT id,passwordHash FROM Users');
      await run([npm, 'run', 'setup'], fixture, env);
      assert.deepEqual(fs.readFileSync(env.DOTENV_CONFIG_PATH), envBefore, 'repeated setup preserves secrets/config');
      const [usersAfter] = await connection.query('SELECT id,passwordHash FROM Users');
      assert.deepEqual(usersAfter, usersBefore, 'repeated setup preserves login');
    } finally { await connection.end(); }
    await run([npm, 'run', 'migrate'], fixture, env);
    await run([npm, 'run', 'doctor'], fixture, env);
    await run([npm, 'run', 'smoke'], fixture, env);
    // Use the actual npm start command in the clean installation.
    server = spawn(process.execPath, [npm, 'start'], { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    server.stdout.on('data', chunk => process.stdout.write(chunk));
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    const base = 'http://127.0.0.1:3320';
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (await fetch(base + '/health').then(r => r.ok).catch(() => false)) { ready = true; break; }
      if (server.exitCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, 'npm start /health');
    const html = await fetch(base + '/').then(r => r.text());
    assert.match(html, /id="root"/);
    const deepLink = await fetch(base + '/markets');
    assert.equal(deepLink.status, 200);
    assert.match(await deepLink.text(), /id="root"/);
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: env.SETUP_ADMIN_EMAIL, password: env.SETUP_ADMIN_PASSWORD }) });
    assert.equal(login.status, 200);
    const auth = await login.json(); assert.ok(auth.token);
    const dashboard = await fetch(base + '/api/dashboard?mode=PAPER', { headers: { Authorization: `Bearer ${auth.token}` } });
    assert.equal(dashboard.status, 200);
    console.log('PASS: clean source-only setup, repeatable setup, migrate, doctor, smoke, npm start, health, login, React root/deep link, authenticated dashboard.');
  } finally {
    if (server?.exitCode === null) {
      // npm may leave its server child alive on Windows; stop via the test-only
      // HTTP shutdown endpoint is not part of the product, so track the child
      // pid directly instead (no process-wide kill).
      if (process.platform === 'win32') {
        await new Promise(resolve => { const kill = spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); kill.once('error', resolve); kill.once('exit', resolve); });
      } else server.kill('SIGTERM');
      if (server.exitCode === null) await new Promise(resolve => server.once('exit', resolve));
    }
    try { if (resource) await cleanupIsolatedTestDatabase(admin, resource); }
    finally {
      await admin.end();
      // Only this invocation's exact mkdtemp directory, never the repo/temp root.
      if (fixture && path.dirname(fixture) === path.join(repo, '.tmp') && path.basename(fixture).startsWith('setup-')) fs.rmSync(fixture, { recursive: true, force: true });
    }
  }
})().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
