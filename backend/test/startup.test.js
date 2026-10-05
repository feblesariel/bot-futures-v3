const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const jwt = require("jsonwebtoken");

test("startup initializes one engine, holds ownership and exposes current status", async () => {
  const calls = { initialize: 0, shutdown: 0, notifications: 0 };
  const futures = {
    mode: "PAPER",
    state: "STOPPED",
    settlementAsset: 'USDT',
    paperInitialEquity: 1000,
    paperBalance: 1000,
    revision: 1,
    policy: require('../src/services/policy').mergePolicy({ allocatedCapital: 1000 }),
    async update(values) { Object.assign(this, values); },
    market: { state: "CONNECTED" },
    capital: { botEquity: 1000 },
  };
  const cfg = {
    port: 0,
    db: { host: "unused", database: "test" },
    sessionSecret: "test-secret-only",
    frontendUrl: "http://localhost",
  };
  const db = {
    sequelize: { authenticate: async () => {}, close: async () => {}, transaction: async work => work({}) },
    User: { findOne: async () => ({id:1,email:'qa@example.test',passwordHash:await require('bcryptjs').hash('qa-password',4)}) },
    Event: { findAll: async () => [] },
    ExchangeCredential: { findOne: async () => null },
    // Configuration must not mutate existing financial rows or query them to
    // forbid a profile-only change. Any such access fails the integration test.
    Position: new Proxy({}, { get() { throw Error('Profile save touched positions'); } }),
    Order: new Proxy({}, { get() { throw Error('Profile save touched orders'); } }),
    Fill: new Proxy({}, { get() { throw Error('Profile save touched fills'); } }),
  };
  class Engine {
    constructor() {
      this.market = { snapshot: () => futures.market };
      this.closeAll = { busy: false };
    }
    async initialize() {
      calls.initialize++;
    }
    async config() {
      return futures;
    }
    async snapshot() {
      return futures;
    }
    recoveryStatus() {
      return {};
    }
    reconciliationStatus() {
      return { state: 'BLOCKED', reason: 'POSITION_UNPROTECTED', blocker: 'POSITION_UNPROTECTED',
        startedAt: '2026-10-05T11:48:06.118Z', lastAttemptAt: '2026-10-05T11:48:06.118Z',
        lastError: null, retryAt: '2026-10-05T11:48:36.118Z', resolvedAt: null };
    }
    validatePolicy(policy, options) {
      require('../src/services/policy-validation').validateRiskPolicy(policy, options);
    }
    async shutdown() {
      calls.shutdown++;
    }
  }
  class Lease {
    constructor(options, name, onChange) {
      this.onChange = onChange;
    }
    async start() {
      this.onChange(true);
    }
    async stop() {}
    snapshot() {
      return { status: "HELD" };
    }
  }
  const loaded = [];
  const localRequire = (name) => {
    loaded.push(name);
    if (name === "./models") return db;
    if (name === "./config") return cfg;
    if (name === "pino")
      return Object.assign(() => ({ info() {}, warn() {}, error() {}, fatal() {} }), { multistream() {}, destination() {} });
    if (name === './services/runtime-safety') return { ...require('../src/services/runtime-safety'), journal: () => ({ last: () => null, record() {} }) };
    if (name === "./services/engine") return Engine;
    if (name === "./services/schema") return {verify: async () => {}};
    if (name === "./services/session") return require("../src/services/session");
    if (name === "./services/database-lease") return Lease;
    if (name === "./services/connection-diagnostics") return { configure() {} };
    if (name === "./services/operational-notifications")
      return class {
        start() {
          calls.notifications++;
        }
        stop() {}
      };
    if (name === "./services/dashboard")
      return require("../src/services/dashboard");
    if (name === "./services/product") return { PRODUCT_DISPLAY_NAME: "Test" };
    if (['./services/policy', './services/policy-context', './services/risk-profiles'].includes(name))
      return require('../src/' + name.slice(2));
    if (
      [
        "./services/events",
        "./services/secrets",
        "./services/binance",
        "./services/telegram",
      ].includes(name)
    )
      return class {};
    if (name.startsWith("./services/")) return {};
    return require(name);
  };
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../src/server.js"), "utf8"),
    {
      require: localRequire,
      module,
      __dirname: path.join(__dirname, "../src"),
      process: { env: {}, on() {}, uptime: () => 0 },
      console: { log() {} },
      setTimeout,
      clearTimeout,
    },
  );
  const runtime = await module.exports();
  try {
    assert.equal(calls.initialize, 1);
    assert.equal(calls.notifications, 1);
    if (!runtime.server.listening)
      await new Promise((resolve) => runtime.server.once("listening", resolve));
    const url = `http://127.0.0.1:${runtime.server.address().port}`;
    const login=await fetch(url+'/api/login',{method:'POST',headers:{'content-type':'application/json','x-requested-with':'TradingBotV3'},body:JSON.stringify({username:'qa@example.test',password:'qa-password'})});
    assert.equal(login.status,200);
    assert.equal((await login.json()).token,undefined);
    const cookie=login.headers.get('set-cookie');
    assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Strict/i);
    assert.equal(jwt.verify(decodeURIComponent(cookie.split(';')[0].split('=')[1]),cfg.sessionSecret).id,1);
    const headers = {
      cookie: cookie.split(';')[0],
    };
    const writeHeaders = { ...headers, 'content-type': 'application/json', 'x-requested-with': 'TradingBotV3' };
    const saveProfile = name => fetch(url + '/api/config', { method: 'PUT', headers: writeHeaders, body: JSON.stringify({ revision: futures.revision, applyRiskProfile: name }) });
    for (const state of ['RUNNING', 'PAUSED']) {
      futures.state = state;
      const rejected = await saveProfile('AGGRESSIVE');
      assert.equal(rejected.status, 409); assert.equal((await rejected.json()).code, 'ENGINE_MUST_STOP');
      assert.equal(futures.policy.riskProfile, 'BALANCED'); assert.equal(futures.revision, 1);
    }
    futures.state = 'STOPPED';
    for (const name of ['AGGRESSIVE', 'BALANCED']) {
      const saved = await saveProfile(name);
      assert.equal(saved.status, 200); assert.equal((await saved.json()).policy.riskProfile, name);
      assert.equal(futures.policy.riskProfile, name); assert.equal(futures.paperBalance, 1000);
    }
    assert.equal(futures.revision, 3);
    const health = await fetch(url + "/health");
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.db, 'CONNECTED');
    assert.equal(healthBody.backend, 'ALIVE');
    assert.ok(Date.parse(healthBody.processStartedAt));
    assert.equal(healthBody.uptimeSeconds, 0);
    assert.equal(healthBody.reconciliation.blocker, 'POSITION_UNPROTECTED');
    assert.ok(Date.parse(healthBody.reconciliation.lastAttemptAt));
    futures.state = 'RUNNING'; futures.systemHealth = 'DEGRADED';
    futures.decisionPersistence = { state: 'DEGRADED', incidents: [{ operation: 'OBSERVE_DETECTION', symbol: 'ETHUSDT', dbCode: 'ER_LOCK_DEADLOCK' }] };
    const persistenceHealth = await (await fetch(url + '/health')).json();
    assert.equal(persistenceHealth.db, 'CONNECTED');
    assert.equal(persistenceHealth.systemHealth, 'DEGRADED');
    assert.equal(persistenceHealth.decisionPersistence.incidents[0].dbCode, 'ER_LOCK_DEADLOCK');
    const overview = await fetch(url + "/api/overview", { headers });
    assert.equal(overview.status, 200);
    const body = await overview.json();
    assert.equal(body.system.state, 'ATTENTION');
    assert.equal(body.system.marketData, "CONNECTED");
    assert.equal(body.system.credentials.credentialsConfigured, false);
    assert.equal((await fetch(url+'/api/session')).status,401);
    assert.equal((await fetch(url+'/api/logout',{method:'POST',headers})).status,403);
    const logout=await fetch(url+'/api/logout',{method:'POST',headers:{...headers,'x-requested-with':'TradingBotV3'}});
    assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie'),/Expires=/);
  } finally {
    await runtime.shutdown("TEST");
    runtime.server.closeAllConnections();
  }
  assert.equal(calls.shutdown, 1);
});
