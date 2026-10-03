const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { activityMessage } = require("../src/services/dashboard");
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
