// Explicit development cleanup. No exchange mutations. Authentication and encrypted credentials are preserved.
const net = require("node:net"),
  mysql = require("mysql2/promise"),
  db = require("../src/models"),
  cfg = require("../src/config");
const active = [
  "PENDING_ENTRY",
  "OPEN_UNPROTECTED",
  "OPEN_PROTECTED",
  "CLOSING",
  "RECONCILING",
  "MANUAL_REVIEW_REQUIRED",
];
async function main() {
  if (
    !process.argv.includes("--confirm") ||
    process.argv[process.argv.indexOf("--confirm") + 1] !== "RESET_LOCAL"
  )
    throw Error("Confirmación requerida: --confirm RESET_LOCAL");
  if (!["localhost", "127.0.0.1", "::1"].includes(cfg.db.host))
    throw Error("Sólo se permite una DB local.");
  const listening = await new Promise((resolve) => {
    const s = net.connect(cfg.port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
  if (listening) throw Error("Detenga el backend antes de limpiar la DB.");
  const connection = await mysql.createConnection({
    host: cfg.db.host,
    port: cfg.db.port,
    user: cfg.db.username,
    password: cfg.db.password,
    database: cfg.db.database,
  });
  const lock = `trading_v3_${cfg.db.database}`.slice(0, 64);
  try {
    const [lease] = await connection.query("SELECT GET_LOCK(?,0) AS acquired", [
      lock,
    ]);
    if (lease[0].acquired !== 1)
      throw Error("Existe otro proceso financiero con el lease.");
    const bot = await db.Configuration.findOne({ attributes: ["state"] });
    const states = await db.FxEngineState.findAll({
      attributes: ["mode", "state"],
    });
    if (bot?.state !== "STOPPED" || states.some((s) => s.state !== "STOPPED"))
      throw Error("Futuros y ambos contextos FX deben estar detenidos.");
    if (
      await db.Position.count({
        where: { mode: "LIVE", managedByBot: true, status: active },
      })
    )
      throw Error("Hay posiciones LIVE propias o inciertas.");
    if (
      await db.Order.count({
        where: {
          mode: "LIVE",
          status: [
            "PLANNED",
            "PENDING",
            "PENDING_SUBMISSION",
            "SUBMITTING",
            "UNKNOWN",
            "NEW",
            "PARTIALLY_FILLED",
          ],
        },
      })
    )
      throw Error("Hay órdenes Futures LIVE pendientes.");
    if (
      (await db.FxCycle.count({ where: { completedAt: null } })) ||
      (await db.FxOrder.count({ where: { mode: "LIVE", accounted: false } })) ||
      (await db.FxRebalance.count({ where: { status: "RUNNING" } }))
    )
      throw Error("Hay operaciones FX pendientes.");
    const secrets = new (require("../src/services/secrets"))(),
      hasKeys = await db.ExchangeCredential.count();
    let exchange;
    if (hasKeys) {
      const futures = new (require("../src/services/binance"))(secrets, null),
        spot = new (require("../src/services/fx/spot"))(secrets);
      const [positions, orders, spotOrders] = await Promise.all([
        futures.positions(),
        futures.openOrders(),
        spot.request("GET", "/api/v3/openOrders", {}, true, 80),
      ]);
      if (
        positions.some((p) => Number(p.positionAmt) !== 0) ||
        orders.some((o) => o.clientOrderId?.startsWith("BOTV3_")) ||
        spotOrders.some((o) => o.clientOrderId?.startsWith("fx_"))
      )
        throw Error(
          "Binance mantiene exposición u órdenes propias. No se borró nada.",
        );
      exchange = "READ_ONLY_EMPTY";
    } else {
      if (
        (await db.Position.count({ where: { mode: "LIVE" } })) ||
        (await db.Order.count({ where: { mode: "LIVE" } })) ||
        (await db.FxCycle.count({ where: { mode: "LIVE" } }))
      )
        throw Error("No hay claves para verificar evidencia LIVE existente.");
      exchange = "NO_CREDENTIALS_NO_LIVE_HISTORY";
    }
    const before = (await db.sequelize.getQueryInterface().showAllTables()).map(
        String,
      ),
      preserve = new Set([
        "users",
        "exchangecredentials",
        "telegramconfigurations",
      ]);
    await connection.query("SET FOREIGN_KEY_CHECKS=0");
    try {
      for (const table of before)
        if (!preserve.has(table.toLowerCase()))
          await connection.query("DROP TABLE " + mysql.escapeId(table));
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS=1");
    }
    const result = await require("../src/services/schema").initialize(db);
    console.log(
      JSON.stringify({
        reset: true,
        exchange,
        preserved: [...preserve],
        beforeTables: before.length,
        ...result,
      }),
    );
  } finally {
    await connection.query("SELECT RELEASE_LOCK(?)", [lock]).catch(() => {});
    await connection.end();
  }
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
