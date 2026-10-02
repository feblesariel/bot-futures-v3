const { Op, QueryTypes } = require("sequelize");
async function history(db, bot, fxMode, query = {}) {
  const area = ["FUTURES", "FX"].includes(query.area) ? query.area : "ALL",
    page = Math.max(1, parseInt(query.page) || 1),
    pageSize = Math.min(50, Math.max(1, parseInt(query.pageSize) || 20)),
    parts = [];
  if (area !== "FX")
    parts.push(
      "SELECT 'FUTURES' AS area,CAST(id AS CHAR) AS id,closedAt AS at FROM Positions WHERE mode=:mode AND settlementAsset=:asset AND managedByBot=1 AND status='CLOSED'" +
        (bot.mode === "PAPER" ? " AND paperGeneration=:generation" : ""),
    );
  if (area !== "FUTURES")
    parts.push(
      "SELECT 'FX' AS area,id,completedAt AS at FROM FxCycles WHERE mode=:fxMode AND completedAt IS NOT NULL",
    );
  const sql = parts.join(" UNION ALL "),
    replacements = {
      mode: bot.mode,
      asset: bot.settlementAsset,
      generation: bot.paperGeneration,
      fxMode,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    };
  const [{ total }] = await db.sequelize.query(
    "SELECT COUNT(*) AS total FROM (" + sql + ") AS combined",
    { replacements, type: QueryTypes.SELECT },
  );
  const keys = await db.sequelize.query(
    "SELECT * FROM (" +
      sql +
      ") AS combined ORDER BY at DESC,area,id DESC LIMIT :limit OFFSET :offset",
    { replacements, type: QueryTypes.SELECT },
  );
  const ids = (a) => keys.filter((k) => k.area === a).map((k) => k.id),
    rows = new Map();
  for (const [name, kind, fields] of [
    [
      "Position",
      "FUTURES",
      [
        "id",
        "mode",
        "symbol",
        "side",
        "settlementAsset",
        "margin",
        "netPnl",
        "closedAt",
      ],
    ],
    [
      "FxCycle",
      "FX",
      [
        "id",
        "mode",
        "route",
        "kind",
        "startAsset",
        "startAmount",
        "actual",
        "expected",
        "status",
        "completedAt",
        "durationMs",
      ],
    ],
  ])
    if (ids(kind).length)
      for (const row of await db[name].findAll({
        where: { id: { [Op.in]: ids(kind) } },
        attributes: fields,
      }))
        rows.set(kind + row.id, { area: kind, ...row.toJSON() });
  return {
    rows: keys.map((k) => rows.get(k.area + k.id)).filter(Boolean),
    page,
    pageSize,
    total: Number(total),
    pages: Math.max(1, Math.ceil(Number(total) / pageSize)),
  };
}
module.exports = { history };
