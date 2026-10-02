const fs = require("fs");
const path = require("path");
const h = require("./setup-helpers");

const results = [];
function report(label, ok, detail = "") {
  results.push(ok);
  console.log(
    `${label.padEnd(17, ".")} ${ok ? "OK" : "FAIL"}${detail ? ` — ${detail}` : ""}`,
  );
}

async function main() {
  report("Node.js", h.nodeOk(), process.version);
  const exists = fs.existsSync(h.envPath);
  report(".env", exists, exists ? "backend/.env" : "Run npm run setup");
  const env = exists ? h.readEnv() : {};
  const master = env.APP_MASTER_KEY || "";
  report(
    "APP_MASTER_KEY",
    Buffer.from(master, "base64").length === 32 &&
      master !== "base64_32_byte_key_here",
  );
  report(
    "SESSION_SECRET",
    Boolean(
      env.SESSION_SECRET &&
        env.SESSION_SECRET.length >= 32 &&
        env.SESSION_SECRET !== "replace_with_long_random_secret",
    ),
  );
  const port = Number(env.PORT || 3003);
  report(
    "Port config",
    Number.isInteger(port) && port > 0 && port <= 65535,
    String(port),
  );
  report(
    "DB user",
    Boolean(env.DB_USER && env.DB_USER.toLowerCase() !== "root"),
    env.DB_USER?.toLowerCase() === "root"
      ? "Use npm run setup to create a dedicated user"
      : "Application account",
  );

  let mysql;
  try {
    mysql = h.mysql();
  } catch {
    report("MySQL driver", false, "Run npm run setup");
  }
  if (mysql && env.DB_HOST && env.DB_PORT && env.DB_USER && env.DB_PASSWORD) {
    const base = {
      host: env.DB_HOST,
      port: Number(env.DB_PORT),
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      connectTimeout: 5000,
    };
    try {
      const c = await mysql.createConnection(base);
      await c.query("SELECT 1");
      await c.end();
      report("MySQL", true);
    } catch (error) {
      report("MySQL", false, h.mysqlError(error));
    }
    if (env.DB_NAME) {
      try {
        const c = await mysql.createConnection({
          ...base,
          database: env.DB_NAME,
        });
        report("Database", true, env.DB_NAME);
        const [tables] = await c.query(
          "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
          [env.DB_NAME],
        );
        const names = new Set(
          tables.map((row) => String(row.TABLE_NAME).toLowerCase()),
        );
        if (names.has("users")) {
          const [owners] = await c.query("SELECT COUNT(*) AS total FROM Users");
          report(
            "Application user",
            Number(owners[0].total) > 0,
            Number(owners[0].total) > 0
              ? "Access configured"
              : "Run npm run setup to create the application owner; no existing credentials were replaced",
          );
        }
        for (const [key, value] of Object.entries(env))
          process.env[key] = String(value);
        const models = require("../backend/src/models");
        const required = Object.values(models)
          .filter((x) => typeof x?.getTableName === "function")
          .map((x) => x.getTableName());
        const missing = required.filter(
          (name) => !names.has(String(name).toLowerCase()),
        );
        let migrated = false;
        if (names.has("schemamigrations")) {
          const [applied] = await c.query(
            "SELECT name FROM SchemaMigrations WHERE name = ?",
            ["001-trading-bot-v3"],
          );
          migrated = applied.length === 1;
        }
        const [columns] = await c.query(
          "SELECT TABLE_NAME,COLUMN_NAME,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?",
          [env.DB_NAME],
        );
        const byTable = new Map();
        for (const row of columns) {
          const key = row.TABLE_NAME.toLowerCase();
          if (!byTable.has(key)) byTable.set(key, new Set());
          byTable.get(key).add(row.COLUMN_NAME.toLowerCase());
        }
        const missingColumns = Object.values(models)
          .filter((x) => typeof x?.getTableName === "function")
          .flatMap((model) =>
            Object.keys(model.getAttributes())
              .filter(
                (name) =>
                  !byTable
                    .get(String(model.getTableName()).toLowerCase())
                    ?.has(name.toLowerCase()),
              )
              .map((name) => `${model.getTableName()}.${name}`),
          );
        report(
          "Migrations",
          missing.length === 0 && missingColumns.length === 0 && migrated,
          missing.length
            ? `Missing tables: ${missing.join(", ")}`
            : missingColumns.length
              ? `Missing columns: ${missingColumns.join(", ")}`
              : migrated
                ? "Baseline actual aplicada"
                : "Run npm run migrate",
        );
        const paperBalanceColumn = columns.find(
          (row) =>
            row.TABLE_NAME.toLowerCase() === "configurations" &&
            row.COLUMN_NAME.toLowerCase() === "paperbalance",
        );
        report(
          "PAPER SQL default",
          paperBalanceColumn?.COLUMN_DEFAULT != null &&
            Number(paperBalanceColumn.COLUMN_DEFAULT) === 0,
          "Zero initial balance; each area defines its capital",
        );
        await c.end();
      } catch (error) {
        report("Database", false, h.mysqlError(error));
        report("Migrations", false, "Database unavailable");
      }
    } else {
      report("Database", false, "DB_NAME missing");
      report("Migrations", false, "Database unavailable");
    }
  } else {
    report("MySQL", false, "Database configuration or mysql2 missing");
    report("Database", false);
    report("Migrations", false);
  }

  const index = path.join(h.frontend, "dist", "index.html");
  report(
    "Frontend build",
    fs.existsSync(index),
    fs.existsSync(index) ? "frontend/dist" : "Run npm run build",
  );
  const ready = results.every(Boolean);
  console.log(
    ready
      ? "\nSystem ready. Run npm start."
      : "\nSystem needs attention. Run npm run setup or review the failures above.",
  );
  if (!ready) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Doctor failed: ${error.message}`);
  process.exitCode = 1;
});
