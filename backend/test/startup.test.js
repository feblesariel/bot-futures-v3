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
    sequelize: { authenticate: async () => {}, close: async () => {} },
    SchemaMigration: { findByPk: async () => ({}) },
    User: { findOne: async () => ({id:1,email:'qa@example.test',passwordHash:await require('bcryptjs').hash('qa-password',4)}) },
    Event: { findAll: async () => [] },
    ExchangeCredential: { findOne: async () => null },
  };
  class Engine {
    constructor() {
      this.market = { snapshot: () => futures.market };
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
      return () => ({ info() {}, warn() {}, error() {}, fatal() {} });
    if (name === "./services/engine") return Engine;
    if (name === "./services/market-making/engine")
      return {
        MarketMaker: class {
          async initialize() {}
          async shutdown() {}
          snapshot() {
            return {
              mode: "SHADOW",
              state: "STOPPED",
              health: { public: "STOPPED" },
            };
          }
        },
      };
    if (name === "./services/market-making/routes")
      return require("../src/services/market-making/routes");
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
    },
  );
  const runtime = await module.exports();
  try {
    assert.equal(calls.initialize, 1);
    assert.equal(calls.notifications, 1);
    if (!runtime.server.listening)
      await new Promise((resolve) => runtime.server.once("listening", resolve));
    const url = `http://127.0.0.1:${runtime.server.address().port}`;
    const login=await fetch(url+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'qa@example.test',password:'qa-password'})});
    assert.equal(login.status,200);
    assert.equal(jwt.verify((await login.json()).token,cfg.sessionSecret).id,1);
    const headers = {
      authorization: `Bearer ${jwt.sign({ id: 1 }, cfg.sessionSecret)}`,
    };
    const health = await fetch(url + "/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).db, "CONNECTED");
    const overview = await fetch(url + "/api/overview", { headers });
    assert.equal(overview.status, 200);
    const body = await overview.json();
    assert.equal(body.system.marketData, "CONNECTED");
    assert.equal(body.system.credentials.credentialsConfigured, false);
  } finally {
    await runtime.shutdown("TEST");
    runtime.server.closeAllConnections();
  }
  assert.equal(calls.shutdown, 1);
});
