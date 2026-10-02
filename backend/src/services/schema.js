const NAME = "001-trading-bot-v3";
async function initialize(db) {
  const qi = db.sequelize.getQueryInterface(),
    existing = new Set(
      (await qi.showAllTables()).map((t) => String(t).toLowerCase()),
    );
  if (
    existing.has("schemamigrations") &&
    !(await db.SchemaMigration.findByPk(NAME))
  )
    throw Error(
      "La base corresponde al esquema anterior. Detenga ambos servicios y use npm run db:reset-local -- --confirm RESET_LOCAL después de revisar seguridad.",
    );
  const models = Object.values(db).filter(
    (m) => typeof m?.getTableName === "function",
  );
  for (const model of models) {
    const table = model.getTableName();
    if (!existing.has(table.toLowerCase()))
      await qi.createTable(table, model.getAttributes());
    else {
      const columns = await qi.describeTable(table);
      for (const field of Object.keys(model.getAttributes()))
        if (!columns[field])
          throw Error(
            `Esquema incompatible: ${table}.${field}. No se modificó silenciosamente.`,
          );
    }
  }
  const extra = [
    ["Position", ["mode", "status", "symbol"]],
    ["Position", ["mode", "status", "closedAt"]],
    ["Opportunity", ["mode", "status", "validUntil"]],
    ["Opportunity", ["mode", "detectedAt", "id"]],
    ["Decision", ["mode", "createdAt", "opportunityId"]],
    ["MarketSnapshot", ["mode", "cycleId", "symbol"]],
    ["MarketSnapshot", ["createdAt"]],
    ["Event", ["mode", "createdAt"]],
    ["Fill", ["positionId", "executedAt"]],
    ["Fill", ["mode", "symbol", "exchangeTradeId", "positionId"], true],
  ];
  for (const model of models) {
    const table = model.getTableName(),
      indexes = await qi.showIndex(table);
    const wanted = [
      ...(model.options.indexes || []),
      ...extra
        .filter(([name]) => db[name] === model)
        .map(([name, fields, unique = false]) => ({
          fields,
          unique,
          name: "idx_" + table.toLowerCase() + "_" + fields.join("_"),
        })),
    ];
    for (const index of wanted)
      if (!indexes.some((i) => i.name === index.name))
        await qi.addIndex(table, index.fields, index);
  }
  const policy = {
    ...require("./policy").factoryPolicy(),
    allocatedCapital: 0,
  };
  await db.Configuration.findOrCreate({
    where: { singletonKey: 1 },
    defaults: {
      mode: "PAPER",
      state: "STOPPED",
      policy,
      environmentPolicies: {},
      paperBalance: 0,
    },
  });
  for (const mode of ["PAPER", "LIVE"]) {
    await db.FxConfiguration.findOrCreate({
      where: { mode },
      defaults: { policy: require("./fx/policy").defaults },
    });
    await db.FxEngineState.findOrCreate({
      where: { mode },
      defaults: { selected: mode === "PAPER" },
    });
  }
  await db.SchemaMigration.findOrCreate({ where: { name: NAME } });
  return { baseline: NAME, tables: models.length };
}
module.exports = { NAME, initialize };
