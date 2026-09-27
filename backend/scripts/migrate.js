const db = require("../src/models");
const { DataTypes } = require("sequelize");
const { defaults, mergePolicy } = require("../src/services/policy");
(async () => {
  await db.sequelize.authenticate();
  const qi = db.sequelize.getQueryInterface();
  const tables = new Set(
    (await qi.showAllTables()).map((x) => String(x).toLowerCase()),
  );
  for (const model of Object.values(db).filter(
    (x) => typeof x?.getTableName === "function",
  )) {
    const table = model.getTableName();
    if (!tables.has(String(table).toLowerCase())) {
      await qi.createTable(table, model.getAttributes());
      continue;
    }
    const columns = await qi.describeTable(table);
    for (const [name, attribute] of Object.entries(model.getAttributes())) {
      if (columns[name]) continue;
      await qi.addColumn(table, name, attribute);
      console.log(`Added missing ${table}.${name}`);
    }
    if (
      table !== "Configurations" &&
      columns.policy &&
      !model.getAttributes().policy &&
      columns.policy.allowNull === false
    ) {
      await qi.changeColumn(table, "policy", {
        type: DataTypes.JSON,
        allowNull: true,
      });
      console.log(
        `Made legacy ${table}.policy nullable without deleting its data`,
      );
    }
  }
  const candleIndexes = await qi.showIndex(db.CandleCache.getTableName());
  if (
    !candleIndexes.some((index) => index.name === "candle_symbol_interval_time")
  )
    await qi.addIndex(
      db.CandleCache.getTableName(),
      ["symbol", "interval", "openTime"],
      { name: "candle_symbol_interval_time", unique: true },
    );
  for (const [model, fields, name, unique = false] of [
    [db.Opportunity, ["status", "createdAt"], "opportunity_status_created"],
    [db.Opportunity, ["status", "validUntil"], "opportunity_status_expiry"],
    [db.Decision, ["status", "createdAt"], "decision_status_created"],
    [db.Decision, ["createdAt", "opportunityId"], "decision_time_opportunity"],
    [db.Position, ["mode", "status", "symbol"], "position_mode_status_symbol"],
    [db.Position, ["mode", "status", "closedAt"], "position_mode_status_closed"],
    [db.MarketSnapshot, ["cycleId", "symbol"], "market_cycle_symbol"],
    [db.MarketSnapshot, ["createdAt"], "market_created"],
    [db.Event, ["createdAt"], "event_created"],
    [db.Fill, ["positionId", "executedAt"], "fill_position_time"],
    [
      db.Fill,
      ["mode", "symbol", "exchangeTradeId", "positionId"],
      "fill_live_trade_identity",
      true,
    ],
  ]) {
    const indexes = await qi.showIndex(model.getTableName());
    if (!indexes.some((index) => index.name === name))
      await qi.addIndex(model.getTableName(), fields, { name, unique });
  }
  const had008 = Boolean(
    await db.SchemaMigration.findByPk("008-v3-operational-indexes"),
  );
  const had009 = Boolean(
    await db.SchemaMigration.findByPk("009-v3-settlement-onboarding"),
  );
  await db.SchemaMigration.findOrCreate({
    where: { name: "001-v3-autonomous" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "002-v3-json-columns" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "003-v3-legacy-json-repair" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "004-v3-capital-base" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "005-v3-policy-cooldown" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "006-v3-completeness-hardening" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "007-v3-opportunity-market-context" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "008-v3-operational-indexes" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "009-v3-settlement-onboarding" },
  });
  const [bot, botCreated] = await db.Configuration.findOrCreate({
    where: { singletonKey: 1 },
    defaults: {
      mode: "PAPER",
      state: "STOPPED",
      settlementAsset: "USDT",
      onboardingCompleted: false,
      paperBalance: defaults.allocatedCapital,
      policy: defaults,
    },
  });
  const policy = mergePolicy(
    bot.policy?.allocatedCapital ? bot.policy : defaults,
  );
  const champion = bot.champion?.version
    ? {
        scoringWeights: {},
        strategyPolicies: policy.strategyPolicies,
        ...bot.champion,
      }
    : {
        version: "v3.2",
        minScore: policy.minScore,
        scoringWeights: {},
        strategyPolicies: policy.strategyPolicies,
      };
  if (
    JSON.stringify(policy) !== JSON.stringify(bot.policy) ||
    !bot.champion?.strategyPolicies
  )
    await bot.update({ policy, champion });
  if (!botCreated && had008 && !had009 && !bot.onboardingCompleted)
    await bot.update({ onboardingCompleted: true });
  // Historical rows predate the explicit field. The runtime universe never
  // trusts the suffix; this one-time migration only labels already persisted
  // Binance contract names for reporting.
  for (const model of [
    db.Position,
    db.Opportunity,
    db.Decision,
    db.MarketSnapshot,
    db.BacktestRun,
  ])
    await model.update(
      { settlementAsset: "USDC" },
      { where: { symbol: { [require("sequelize").Op.like]: "%USDC" } } },
    );
  console.log("V3 migrations 001-009 applied; existing data preserved.");
})()
  .catch((error) => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
