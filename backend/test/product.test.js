const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { fixture, memory } = require("./fx-fixture"),
  FxEngine = require("../src/services/fx/engine"),
  { policy } = require("../src/services/fx/policy");
const {
  consolidate,
  activityMessage,
} = require("../src/services/product-overview");

test("QA notification disable does not send and a strict connection test reports disabled instead of success", async () => {
  const original = process.env.DISABLE_NOTIFICATIONS;
  const cryptoPath = require.resolve("../src/utils/crypto");
  const originalCrypto = require.cache[cryptoPath];
  require.cache[cryptoPath] = {
    exports: {
      decrypt: () =>
        assert.fail("Disabled notifications must not decrypt credentials"),
    },
  };
  process.env.DISABLE_NOTIFICATIONS = "true";
  try {
    const service = new (require("../src/services/telegram"))();
    assert.deepEqual(await service.send("QA"), { ok: false, disabled: true });
    await assert.rejects(service.send("QA", { strict: true }), {
      code: "TELEGRAM_DISABLED_BY_SERVER",
    });
  } finally {
    if (originalCrypto) require.cache[cryptoPath] = originalCrypto;
    else delete require.cache[cryptoPath];
    if (original == null) delete process.env.DISABLE_NOTIFICATIONS;
    else process.env.DISABLE_NOTIFICATIONS = original;
  }
});

test("global activity translates actual Futures events without exposing strategy or lifecycle codes", () => {
  assert.equal(
    activityMessage({
      type: "ENGINE_STATE_CHANGED",
      metadata: { to: "STOPPED" },
    }),
    "Futuros se detuvo",
  );
  assert.equal(
    activityMessage({
      type: "ENGINE_DEGRADATION_ESCALATED",
      metadata: { to: "DEGRADED" },
    }),
    "Futuros necesita atención",
  );
  assert.equal(
    activityMessage({
      type: "POSITION_OPENED",
      message: "PAPER BTCUSDT LONG · MEAN_REVERSION",
    }),
    "Futuros abrió BTCUSDT LONG",
  );
  assert.equal(
    activityMessage({
      type: "POSITION_CLOSED",
      message: "ETHUSDT STOP_LOSS · -1.20",
    }),
    "Futuros cerró ETHUSDT",
  );
});
test("global portfolio counts equity once, isolates real/simulated and values USDC without assuming a peg", () => {
  const f = {
      mode: "LIVE",
      settlementAsset: "USDC",
      capital: {
        botEquity: 100,
        allocatedCapital: 90,
        cashFreeCapital: 70,
        reservedMargin: 30,
        netPnl: 10,
        dayNet: 1,
      },
    },
    x = {
      mode: "LIVE",
      authorizedCapital: 100,
      inventory: {
        rates: { USDC: 0.999 },
        equityUSDT: 105,
        availableUSDT: 80,
        reservedUSDT: 25,
        valuationComplete: true,
      },
      statistics: { dailyCapitalResultUSDT: 2 },
      accounting: { totalCapitalResultUSDT: 5 },
    };
  const c = consolidate(f, x);
  assert.equal(c.totals.LIVE.equity, 204.9);
  assert.equal(c.totals.LIVE.reserved, 54.97);
  assert.equal(c.totals.LIVE.available, 149.93);
  assert.equal(c.totals.LIVE.pnlTotal, 14.99);
  x.mode = "PAPER";
  const split = consolidate(f, x);
  assert.equal(split.totals.PAPER.equity, 105);
  assert.equal(split.totals.LIVE.equity, 99.9);
  assert.equal(split.mixedContexts, true);
  x.inventory.rates.USDC = null;
  assert.equal(consolidate(f, x).totals.LIVE.equity, null);
  assert.equal(
    consolidate({ ...f, error: { code: "UNAVAILABLE" } }, x).totals.LIVE.equity,
    null,
  );
});
for (const [asset, amount] of [
  ["USDT", 100],
  ["USDC", 100],
  ["ARS", 10000],
])
  test(
    "FX native funding " +
      asset +
      " previews and bootstraps once without private APIs",
    async () => {
      const f = fixture(),
        mem = memory();
      await mem.seed();
      const engine = new FxEngine(mem.db, null, {
        market: f.market,
        adapter: { health: { private: "NOT_CHECKED" } },
      });
      engine.p = f.p;
      engine.schedule = () => {};
      engine.executor.sleep = async () => {};
      await engine.save({
        policy: { fundingAsset: asset, fundingAmount: amount },
      });
      const preview = await engine.preview();
      assert.equal(preview.ready, true, JSON.stringify(preview.checks));
      assert.equal(preview.funding.asset, asset);
      assert.equal(preview.funding.amount, amount);
      await engine.start({
        confirm: true,
        revision: preview.revision,
        capitalUSDT: preview.capitalUSDT,
      });
      assert.equal(
        (await engine.store.get("EngineState", "PAPER")).bootstrapState,
        "READY",
      );
      const initial = [...mem.tables.LedgerEvent.values()].filter(
        (e) => e.type === "CAPITAL_AUTHORIZED",
      );
      assert.equal(initial.length, 1);
      assert.equal(initial[0].asset, asset);
      assert.equal(Number(initial[0].deltaOwned), amount);
      assert.ok((await engine.inventory()).items.every((i) => i.owned > 0));
      assert.ok(
        [...mem.tables.Order.values()].every(
          (o) => o.exchangeOrderId.length <= 64 && o.accounted,
        ),
      );
      await engine.stop();
      await engine.initialize();
      await engine.stop();
      const p2 = await engine.preview();
      await engine.start({
        confirm: true,
        revision: p2.revision,
        capitalUSDT: p2.capitalUSDT,
      });
      assert.equal(
        [...mem.tables.LedgerEvent.values()].filter(
          (e) => e.type === "CAPITAL_AUTHORIZED",
        ).length,
        1,
      );
      await engine.shutdown();
    },
  );
test("bootstrap limit is independent of rebalance economics and reports costs/alternatives without relaxing either", async () => {
  const f = fixture(),
    mem = memory();
  await mem.seed();
  const engine = new FxEngine(mem.db, null, {
    market: f.market,
    adapter: { health: { private: "NOT_CHECKED" } },
  });
  engine.p = policy({
    ...f.p,
    maxBootstrapCostBps: 40,
    maxRebalanceCostBps: 0,
  });
  f.graph.paths = (from, to) => [
    [
      f.graph.edges
        .get(from)
        .find((e) => e.to === to && e.symbol === "USDCUSDT"),
    ],
  ];
  const inventory = { rates: { ARS: 0.01, USDT: 1, USDC: 1, BTC: 2 } },
    plan = { from: "USDT", to: "USDC", amountUSDT: 33 };
  assert.ok(
    engine.quoteConversion(plan, inventory, engine.p, { bootstrap: true })
      .costBps <= 40,
  );
  assert.throws(
    () => engine.quoteConversion(plan, inventory, engine.p),
    (e) =>
      e.code === "FX_REBALANCE_COST_GUARD" &&
      e.details.estimatedCostBps > 0 &&
      e.details.maximumCostBps === 0,
  );
  engine.p = policy({ ...engine.p, maxBootstrapCostBps: 0 });
  assert.throws(
    () =>
      engine.quoteConversion(plan, inventory, engine.p, { bootstrap: true }),
    { code: "FX_BOOTSTRAP_COST_GUARD" },
  );
  await engine.shutdown();
});
test("quiet unrelated bridge cannot block healthy core routes, while a necessary stale market does", () => {
  const f = fixture(),
    Market = require("../src/services/fx/market"),
    market = new Market({}, { now: () => f.now });
  market.graph = f.graph;
  market.p = f.p;
  market.views = () => f.books;
  f.books.get("BTCARS").at = f.now - 6000;
  assert.equal(market.snapshot(f.p).healthy, true);
  for (const name of ["USDTARS", "USDCARS", "BTCARS"])
    f.books.get(name).at = f.now - 6000;
  assert.equal(market.snapshot(f.p).healthy, false);
  market.stop();
});
test("idle maintenance does not acquire the financial PLAY lock for a read", async () => {
  const f = fixture(),
    mem = memory();
  await mem.seed();
  const engine = new FxEngine(mem.db, null, {
    market: f.market,
    adapter: { health: { private: "NOT_CHECKED" } },
  });
  engine.p = f.p;
  engine.schedule = () => {};
  let resolve;
  engine.incomplete = () =>
    new Promise((r) => {
      resolve = r;
    });
  const work = engine.maintenance();
  await new Promise((r) => setImmediate(r));
  assert.equal(engine.busy, false);
  resolve([]);
  await work;
  assert.equal(engine.busy, false);
  await engine.shutdown();
});
test("restart reconciles already completed legs without unnecessary unwind or another submit", async () => {
  const f = fixture(),
    mem = memory();
  await mem.seed();
  const engine = new FxEngine(mem.db, null, {
    market: f.market,
    adapter: { health: { private: "NOT_CHECKED" } },
  });
  engine.p = f.p;
  engine.executor.sleep = async () => {};
  await engine.store.fund("PAPER", 100);
  const route = {
      assets: ["USDT", "ARS"],
      legs: [f.graph.edges.get("USDT").find((e) => e.to === "ARS")],
    },
    c = await engine.store.reserveCycle({
      id: "restart-full-leg",
      mode: "PAPER",
      kind: "BOOTSTRAP",
      route,
      policy: f.p,
      valuation: { USDT: 1, USDC: 1, ARS: 0.01 },
      startAsset: "USDT",
      startAmount: 33,
      requestKey: "restart-full-leg",
    });
  await engine.executor.leg(c, route.legs[0], 33, 0, false);
  await c.update({ status: "RECOVERY_REQUIRED" });
  const orders = mem.tables.Order.size;
  await engine.executor.restart("PAPER");
  assert.equal(c.status, "COMPLETED");
  assert.equal(mem.tables.Order.size, orders);
  assert.equal(
    Number((await engine.store.get("Inventory", "PAPER:ARS")).reserved),
    0,
  );
  await engine.shutdown();
});
