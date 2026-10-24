
async function initialize(db) {
  const qi = db.sequelize.getQueryInterface(),
    existing = new Set(
      (await qi.showAllTables()).map((t) => String(t).toLowerCase()),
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
  const policy = require('./policy').mergePolicy({
    ...require("./policy").factoryPolicy('PAPER'),
    allocatedCapital: 0,
  });
  await db.Configuration.findOrCreate({
    where: { singletonKey: 1 },
    defaults: {
      mode: "PAPER",
      state: "STOPPED",
      policy,
      environmentPolicies: require('./shared-strategy-policy').initial(policy),
      paperBalance: 0,
    },
  });
  return { tables: models.length };
}
async function verify(db) {
  const qi=db.sequelize.getQueryInterface(), tables=new Set((await qi.showAllTables()).map(x=>String(x).toLowerCase()));
  for(const model of Object.values(db).filter(x=>typeof x?.getTableName==='function')) {
    const name=model.getTableName();
    if(!tables.has(name.toLowerCase())) throw Object.assign(Error('Falta '+name+'. '+(name==='TelemetrySnapshots'?'Es telemetría, pero el contrato de arranque exige la tabla. Revise una actualización de esquema autorizada por separado.':'Revise la inicialización autorizada de la DB.')),{code:'SCHEMA_TABLE_MISSING',table:name,telemetryOnly:name==='TelemetrySnapshots'});
    const columns=await qi.describeTable(name);
    if(Object.keys(model.getAttributes()).some(key=>!columns[key])) throw Error('Esquema incompatible en '+name+'. Revise la inicialización de la DB.');
  }
}
module.exports = { initialize, verify };
