const assert = require("node:assert/strict");
const base = process.env.SMOKE_BASE_URL || "http://localhost:3003";
async function main() {
  if (
    process.env.SMOKE_ALLOW_PAPER_DB !== "1" ||
    !process.env.SMOKE_ADMIN_EMAIL ||
    !process.env.SMOKE_ADMIN_PASSWORD
  )
    throw Error("Requires explicit isolated PAPER test credentials.");
  const login = await (
    await fetch(base + "/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: process.env.SMOKE_ADMIN_EMAIL,
        password: process.env.SMOKE_ADMIN_PASSWORD,
      }),
    })
  ).json();
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${login.token}`,
  };
  const call = async (path, method = "GET", body) => {
    const response = await fetch(base + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok)
      throw Error(result.message || `${path}: ${response.status}`);
    return result;
  };
  const phase = process.argv[2];
  if (phase === "create") {
    let dashboard = await call("/api/dashboard");
    assert.equal(dashboard.mode, "PAPER");
    if (dashboard.state !== "RUNNING") {
      await call("/api/engine/start", "POST", {});
      dashboard = await call("/api/dashboard");
    }
    assert.equal(dashboard.state, "RUNNING");
    assert.ok(dashboard.market.watched.length, "Active Watch is empty");
    let symbol, position;
    for (const candidate of dashboard.market.watched) {
      try {
        await call("/api/paper/test-opportunity", "POST", {
          symbol: candidate,
          direction: "LONG",
        });
        symbol = candidate;
        position = (await call("/api/positions")).find(
          (p) => p.symbol === candidate && p.status === "OPEN_PROTECTED",
        );
        if (position) break;
      } catch (error) {
        if (!/espera|cooldown|mínimos|máximos|riesgo|presupuesto/i.test(error.message)) throw error;
      }
    }
    assert.ok(
      position,
      "No Active Watch symbol was available outside cooldown",
    );
    const stopped = await call("/api/engine/stop", "POST", {});
    assert.equal(stopped.state, "STOPPED");
    assert.ok(stopped.market.watched.includes(symbol));
    console.log(
      JSON.stringify({
        phase,
        positionId: position.id,
        symbol,
        position: position.status,
        bot: stopped.state,
        marketWatched: stopped.market.watched,
      }),
    );
    return;
  }
  const dashboard = await call("/api/dashboard");
  assert.equal(dashboard.mode, "PAPER");
  assert.equal(dashboard.state, "STOPPED");
  const position = (await call("/api/positions")).find(
    (p) => p.status === "OPEN_PROTECTED",
  );
  assert.ok(position);
  assert.ok(dashboard.market.watched.includes(position.symbol));
  if (phase === "verify") {
    console.log(
      JSON.stringify({
        phase,
        positionId: position.id,
        symbol: position.symbol,
        position: position.status,
        bot: dashboard.state,
        marketWatched: dashboard.market.watched,
      }),
    );
    return;
  }
  if (phase === "close") {
    let fresh = false;
    for (let i = 0; i < 90; i++) {
      const d = await call("/api/dashboard");
      if (
        d.market.lastUpdates[position.symbol] &&
        Date.now() - d.market.lastUpdates[position.symbol] < 30000
      ) {
        fresh = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.ok(
      fresh,
      `WS did not deliver a fresh ${position.symbol} update after restart`,
    );
    await call(`/api/positions/${position.id}/close`, "POST", {});
    const history = await call("/api/history");
    assert.ok(
      history.some((p) => p.id === position.id && p.status === "CLOSED"),
    );
    console.log(
      JSON.stringify({
        phase,
        positionId: position.id,
        closed: true,
        netPnl: Number(history.find((p) => p.id === position.id).netPnl),
      }),
    );
    return;
  }
  throw Error("Use create, verify or close phase.");
}
main().catch((error) => {
  console.error("Restart PAPER smoke failed:", error.message);
  process.exitCode = 1;
});
