const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { createTestAdminConnection, createIsolatedTestDatabase, cleanupIsolatedTestDatabase } = require('./test-database');
const fs = require('node:fs');

async function run(script, env, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', x => { output += x; process.stdout.write(x); });
    child.stderr.on('data', x => { output += x; process.stderr.write(x); });
    child.on('error', reject);
    child.on('exit', code => {
      const dir = path.resolve(__dirname, '../../reports/validation'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${Date.now()}-${path.basename(script, '.js')}${args.length ? '-'+args.join('-') : ''}.log`), `exitCode=${code}\n${output}`);
      code === 0 ? resolve(output) : reject(Error(`${path.basename(script)} failed (${code})`));
    });
  });
}

(async () => {
  const tests = process.argv.slice(2).length ? process.argv.slice(2) : ['equity', 'autonomous', 'risk', 'shadow', 'paper'];
  const admin = await createTestAdminConnection();
  try {
    for (const test of tests) {
      if (!/^[a-z-]+$/.test(test)) throw Error('Invalid isolated test name');
      const resource = await createIsolatedTestDatabase(admin, test);
      const { database, user, password } = resource;
      try {
      const env = { DB_HOST: admin.config.host, DB_PORT: String(admin.config.port), DB_NAME: database, DB_USER: user, DB_PASSWORD: password, APP_MASTER_KEY: randomBytes(32).toString('base64'), SESSION_SECRET: randomBytes(48).toString('base64url'), LIVE_AUTONOMOUS_ENABLED: 'false', SMOKE_ALLOW_PAPER_DB: '1', ISOLATED_SMOKE: '1' };
      if (['first-run','backtest'].includes(test)) Object.assign(env, { SMOKE_PRISTINE: '1', SMOKE_ADMIN_EMAIL: 'finance-smoke@local.test', SMOKE_ADMIN_PASSWORD: randomBytes(24).toString('base64url'), PORT: '3318', SMOKE_BASE_URL: 'http://127.0.0.1:3318' });
      if (['visual','visual-first-run','visual-live'].includes(test)) Object.assign(env, { SMOKE_ADMIN_EMAIL: 'visual-smoke@local.test', SMOKE_ADMIN_PASSWORD: randomBytes(24).toString('base64url'), PORT: '3319', SMOKE_BASE_URL: 'http://127.0.0.1:3319' });
      if (test === 'visual-live') Object.assign(env, { SMOKE_EXTERNAL_CASE: 'observed' });
      if (test === 'visual-first-run') Object.assign(env,{SMOKE_PRISTINE:'1',SMOKE_UI_FIRST_RUN:'1'});
      await run('backend/scripts/migrate.js', env);
      // Each integration starts in a correctly initialized, independent wallet.
      await run('backend/scripts/init-smoke-account.js', env);
      console.log(`Isolated ${test}: ${database}`);
      if (['first-run','backtest'].includes(test)) {
        const launch = () => { const child = spawn(process.execPath, ['backend/src/server.js'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); child.stdout.on('data', x => process.stdout.write(x)); child.stderr.on('data', x => process.stderr.write(x)); return child; };
        let server = launch();
        try {
          let ready = false;
          for (let i = 0; i < 60; i++) { if (await fetch(`${env.SMOKE_BASE_URL}/health`).then(r => r.ok).catch(() => false)) { ready = true; break; } await new Promise(r => setTimeout(r, 500)); }
          if (!ready) throw Error('Isolated API server failed to start');
          if(test==='backtest') {
            const auth=await fetch(`${env.SMOKE_BASE_URL}/api/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:env.SMOKE_ADMIN_EMAIL,password:env.SMOKE_ADMIN_PASSWORD})}).then(r=>r.json());
            const configured=await fetch(`${env.SMOKE_BASE_URL}/api/config`,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:`Bearer ${auth.token}`},body:JSON.stringify({mode:'PAPER',settlementAsset:'USDT',onboardingCompleted:true,policy:{allocatedCapital:1500}})});
            if(!configured.ok)throw Error('Backtest account initialization failed');
            await run('backend/scripts/smoke-backtest-api.js',env);continue;
          }
          await run('backend/scripts/smoke-first-run.js', env);
          await run('backend/scripts/smoke-api.js', env);
          // Technical lifecycle fixtures must not race spontaneous entries.
          const login = await fetch(`${env.SMOKE_BASE_URL}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: env.SMOKE_ADMIN_EMAIL, password: env.SMOKE_ADMIN_PASSWORD }) }).then(r => r.json());
          const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` };
          const config = await fetch(`${env.SMOKE_BASE_URL}/api/config`, { headers }).then(r => r.json());
          const strategyPolicies = Object.fromEntries(Object.entries(config.policy.strategyPolicies).map(([key, value]) => [key, { ...value, enabled: false }]));
          // Technical fixtures need headroom below the independent per-symbol cap.
          // Keep the trade/open risk hard maxima; never alter production configuration.
          const configured = await fetch(`${env.SMOKE_BASE_URL}/api/config`, { method: 'PUT', headers, body: JSON.stringify({ policy: { ...config.policy, strategyPolicies, symbolCooldownMinutes: 0, maxSymbolRiskPct: config.policy.maxRiskPerTradePct, maxStrategyRiskPct: config.policy.maxTotalOpenRiskPct } }) });
          if (!configured.ok) throw Error('Could not configure isolated lifecycle fixtures');
          await run('backend/scripts/smoke-paper-api.js', env);
          await run('backend/scripts/smoke-restart-paper.js', env, ['create']);
          const exited = new Promise(r => server.once('exit', r)); server.kill(); await exited;
          server = launch();
          for (let i = 0; i < 90; i++) { if (await fetch(`${env.SMOKE_BASE_URL}/health`).then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 500)); }
          await run('backend/scripts/smoke-restart-paper.js', env, ['verify']);
          await run('backend/scripts/smoke-restart-paper.js', env, ['close']);
          const restored = await fetch(`${env.SMOKE_BASE_URL}/api/config`, { method: 'PUT', headers, body: JSON.stringify({ policy: config.policy }) });
          if (!restored.ok) throw Error('Could not restore native strategies before public Research test');
          await run('backend/scripts/smoke-backtest-api.js', env);
        } finally { if (server.exitCode === null) { const exited = new Promise(r => server.once('exit', r)); server.kill(); await exited; } }
      } else await run(`backend/scripts/smoke-${test}.js`, env);
      } finally {
        await cleanupIsolatedTestDatabase(admin, resource);
        console.log(`Cleaned isolated database/user: ${database}`);
      }
    }
  } finally { await admin.end(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
