const assert = require("node:assert/strict");
const base = process.env.SMOKE_BASE_URL || "http://localhost:3003";
async function call(path, token, options = {}) {
  const response = await fetch(base + path, {
    ...options,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
  });
  const body = await response.json();
  if (!response.ok)
    throw Error(
      `${path}: ${body.code || response.status} ${body.message || ""}`,
    );
  return body;
}
async function main() {
  if (
    process.env.SMOKE_ALLOW_PAPER_DB !== "1" ||
    !process.env.SMOKE_ADMIN_EMAIL ||
    !process.env.SMOKE_ADMIN_PASSWORD
  )
    throw Error(
      "Requires explicit SMOKE_ALLOW_PAPER_DB=1 and isolated test login.",
    );
  const response = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: process.env.SMOKE_ADMIN_EMAIL,
      password: process.env.SMOKE_ADMIN_PASSWORD,
    }),
  });
  const { token } = await response.json();
  assert.ok(token);
  let before = await call("/api/dashboard", token);
  assert.equal(before.mode, "PAPER");
  const startedHere = before.state !== "RUNNING";
  if (startedHere) {
    await call("/api/engine/start", token, { method: "POST", body: "{}" });
    before = await call("/api/dashboard", token);
  }
  assert.equal(before.state, "RUNNING");
  assert.equal(before.market.state, "CONNECTED");
  const watched = before.market.watched;
  assert.ok(
    watched.length >= 2,
    "Active Watch needs at least two autonomous symbols",
  );
  const opened = [];
  const rejectedFixtures = [];
  for (const direction of ['LONG', 'SHORT']) {
    let symbol;
    for (const candidate of watched.filter(s => !opened.some(p => p.symbol === s))) {
      try {
        await call("/api/paper/test-opportunity", token, { method: "POST", body: JSON.stringify({ symbol: candidate, direction }) });
        symbol = candidate; break;
      } catch (error) {
        if (!/PAPER_TEST_REJECTED/.test(error.message)) throw error;
        rejectedFixtures.push({ symbol: candidate, direction, reason: error.message });
      }
    }
    assert.ok(symbol, `No watched symbol had an eligible ${direction} test size: ${JSON.stringify(rejectedFixtures)}`);
    const positions = await call("/api/positions", token);
    const position = positions.find(
      (p) =>
        p.symbol === symbol &&
        p.side === direction &&
        p.status === "OPEN_PROTECTED",
    );
    assert.ok(position, `${symbol} ${direction} protected`);
    for (const field of [
      "entryPrice",
      "quantity",
      "notional",
      "margin",
      "stopPrice",
      "targetPrice",
    ])
      assert.ok(Number(position[field]) > 0, `${symbol}.${field}`);
    opened.push({
      id: position.id,
      symbol,
      direction,
      status: position.status,
      entry: Number(position.entryPrice),
      quantity: Number(position.quantity),
    });
  }
  const { rows: decisions } = await call("/api/decisions?pageSize=100&outcome=EXECUTED", token);
  for (const item of opened)
    assert.ok(
      decisions.some(
        (d) => d.positionId === item.id && d.status === "EXECUTED",
      ),
    );
  for (const item of opened)
    await call(`/api/positions/${item.id}/close`, token, {
      method: "POST",
      body: "{}",
    });
  const history = await call("/api/history", token);
  for (const item of opened) {
    const closed = history.find((p) => p.id === item.id);
    assert.equal(closed?.status, "CLOSED");
    assert.ok(Number(closed.fees) > 0);
    assert.ok(Number.isFinite(Number(closed.netPnl)));
  }
  if (startedHere)
    await call("/api/engine/stop", token, { method: "POST", body: "{}" });
  console.log(
    JSON.stringify(
      {
        market: "CONNECTED, real Binance WS candles",
        watched,
        rejectedFixtures,
        opened,
        closed: opened.map((item) => ({
          id: item.id,
          netPnl: Number(history.find((p) => p.id === item.id).netPnl),
        })),
        historyRows: history.length,
        stoppedAfterSmoke: startedHere,
      },
      null,
      2,
    ),
  );
}
main().catch((error) => {
  console.error("Live market PAPER API smoke failed:", error.message);
  process.exitCode = 1;
});
