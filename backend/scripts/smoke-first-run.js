const assert = require("assert/strict");
const db = require("../src/models");

const base = process.env.SMOKE_BASE_URL || "http://127.0.0.1:3314";
const username = process.env.SMOKE_ADMIN_EMAIL;
const password = process.env.SMOKE_ADMIN_PASSWORD;
if (!username || !password)
  throw Error(
    "Set SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD for the disposable first-run database.",
  );

async function request(path, { token, method = "GET", body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  return { response, payload };
}

(async () => {
  if (!String(db.sequelize.config.database).includes("first_run"))
    throw Error(
      "Refusing to run first-run smoke outside a disposable first_run database.",
    );
  const login = await request("/api/login", {
    method: "POST",
    body: { username, password },
  });
  assert.equal(login.response.status, 200);
  assert(login.payload.token);
  const token = login.payload.token;

  const initialConfig = (await request("/api/config", { token })).payload;
  const initialDashboard = (await request("/api/dashboard", { token })).payload;
  assert.equal(initialConfig.mode, "PAPER");
  assert.equal(initialConfig.state, "STOPPED");
  assert.equal(initialConfig.settlementAsset, "USDT");
  assert.equal(initialConfig.onboardingCompleted, false);
  assert.deepEqual(initialDashboard.positions, []);
  assert.deepEqual(initialDashboard.opportunities, []);
  assert.equal(initialDashboard.market.state, "NOT_INITIALIZED");
  assert(initialDashboard.capital && initialDashboard.connections);
  const beforeOnboardingStart = await request('/api/engine/start', { token, method: 'POST', body: {} });
  assert.equal(beforeOnboardingStart.response.status, 409);
  assert.equal(beforeOnboardingStart.payload.code, 'ONBOARDING_REQUIRED');
  // Return the fixture to a normal stopped state after the deliberately rejected request.
  await db.Configuration.update({ state: 'STOPPED' }, { where: { singletonKey: 1 } });

  const firstRun = await request("/api/config", {
    token,
    method: "PUT",
    body: {
      mode: "PAPER",
      settlementAsset: "USDC",
      onboardingCompleted: true,
      policy: { ...initialConfig.policy, allocatedCapital: 1500, maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3, maxDailyLossPct: 3, maxDrawdownPct: 12 },
    },
  });
  assert.equal(firstRun.response.status, 200, JSON.stringify(firstRun.payload));
  const initialized = (await request('/api/dashboard', { token })).payload;
  assert.equal(Number(initialized.paperInitialEquity), 1500);
  assert.equal(initialized.capital.accountEquity, 1500);
  assert.equal(initialized.capital.botEquity, 1500);
  assert.equal(initialized.capital.freeCapital, 1500);
  assert.equal(initialized.capital.state, 'NORMAL');
  assert.equal(initialized.capital.drawdownPct, 0);
  assert.equal(initialized.capital.riskMetrics.dailyLossLimit, 45);
  assert.equal(initialized.capital.riskMetrics.limits.maxOpenRisk, 45);
  const silentReset = await request('/api/config', { token, method: 'PUT', body: { policy: { ...firstRun.payload.policy, allocatedCapital: 500 } } });
  assert.equal(silentReset.response.status,409);
  assert.equal(silentReset.payload.code,'PAPER_CAPITAL_REQUIRES_RESET');
  assert.equal((await request('/api/dashboard',{token})).payload.capital.accountEquity,1500);
  const usdcScanner = (await request("/api/scanner", { token })).payload;
  assert(
    usdcScanner.rows.length > 0,
    "Public Binance scan must return USDC contracts",
  );
  assert(
    usdcScanner.rows.every(
      (row) => row.quoteAsset === "USDC" && row.marginAsset === "USDC",
    ),
  );
  const usdcSymbols = new Set(usdcScanner.rows.map((row) => row.symbol));
  assert(usdcScanner.watchlist.every((row) => usdcSymbols.has(row.symbol)));

  await db.Configuration.update(
    { state: "RUNNING" },
    { where: { singletonKey: 1 } },
  );
  const runningChange = await request("/api/config", {
    token,
    method: "PUT",
    body: { settlementAsset: "USDT", policy: firstRun.payload.policy },
  });
  assert.equal(runningChange.response.status, 409);
  assert.equal(
    runningChange.payload.code,
    "ENGINE_MUST_STOP_FOR_SETTLEMENT_CHANGE",
  );
  await db.Configuration.update(
    { state: "STOPPED" },
    { where: { singletonKey: 1 } },
  );

  const position = await db.Position.create({
    mode: "PAPER",
    symbol: "BTCUSDC",
    settlementAsset: "USDC",
    side: "LONG",
    strategy: "TREND_PULLBACK",
    status: "OPEN_PROTECTED",
    entryPrice: 100,
    quantity: 1,
    remainingQuantity: 1,
    stopPrice: 98,
    currentStop: 98,
    targetPrice: 104,
    openedAt: new Date(),
  });
  const positionChange = await request("/api/config", {
    token,
    method: "PUT",
    body: { settlementAsset: "USDT", policy: firstRun.payload.policy },
  });
  assert.equal(positionChange.response.status, 409);
  assert.equal(
    positionChange.payload.code,
    "OPEN_POSITIONS_BLOCK_SETTLEMENT_CHANGE",
  );
  await position.destroy();

  const stale = await db.Opportunity.create({
    opportunityKey: `smoke-usdc-${Date.now()}`,
    symbol: "BTCUSDC",
    settlementAsset: "USDC",
    strategy: "BREAKOUT",
    direction: "LONG",
    regime: "TREND_UP",
    status: "READY",
    validUntil: new Date(Date.now() + 60000),
    detectedAt: new Date(),
  });
  const safeChange = await request("/api/config", {
    token,
    method: "PUT",
    body: {
      settlementAsset: "USDT",
      onboardingCompleted: true,
      policy: firstRun.payload.policy,
    },
  });
  assert.equal(
    safeChange.response.status,
    200,
    JSON.stringify(safeChange.payload),
  );
  await stale.reload();
  assert.equal(stale.status, "INVALIDATED");
  const afterCurrencyChange = (await request('/api/dashboard', { token })).payload;
  assert.equal(afterCurrencyChange.capital.botEquity, 1500);
  assert.equal(afterCurrencyChange.capital.accountEquity, 1500);
  assert.equal(afterCurrencyChange.capital.drawdownPct, 0);
  assert.equal(afterCurrencyChange.capital.riskState, 'NORMAL');
  const usdtScanner = (await request("/api/scanner", { token })).payload;
  assert(
    usdtScanner.rows.length > 0,
    "Public Binance scan must return USDT contracts",
  );
  assert(
    usdtScanner.rows.every(
      (row) => row.quoteAsset === "USDT" && row.marginAsset === "USDT",
    ),
  );
  assert(
    usdtScanner.watchlist.every((row) =>
      usdtScanner.rows.some((market) => market.symbol === row.symbol),
    ),
  );

  const invalidSession = await request("/api/dashboard", {
    token: "invalid-session",
  });
  assert.equal(invalidSession.response.status, 401);
  const finalConfig = (await request("/api/config", { token })).payload;
  assert.equal(finalConfig.onboardingCompleted, true);
  assert.equal(finalConfig.settlementAsset, "USDT");

  console.log(
    JSON.stringify(
      {
        firstRun: "PASS",
        initialCapital: initialized.capital,
        bootstrap: {
          positions: 0,
          opportunities: 0,
          market: "NOT_INITIALIZED",
          capital: "DEFAULTED",
        },
        usdc: {
          discovered: usdcScanner.rows.length,
          activeWatch: usdcScanner.watchlist.length,
        },
        usdt: {
          discovered: usdtScanner.rows.length,
          activeWatch: usdtScanner.watchlist.length,
        },
        blockedWhileRunning: runningChange.payload.message,
        blockedWithPosition: positionChange.payload.message,
        staleOpportunity: stale.status,
        sessionExpiry: "401 handled",
      },
      null,
      2,
    ),
  );
})()
  .catch((error) => {
    console.error("FAIL first-run smoke:", error);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
