function activeWatch(engine) {
  return engine.market?.streams
    ? engine.watchRows.filter(row => engine.market.streams.has(row.symbol))
    : engine.watchRows;
}
function marketCounters(engine, opportunitiesInEvaluation = null) {
  return {
    universe: Number(engine.universe.total || 0),
    eligible: engine.universe.rows.filter(row => row.eligible).length,
    analyzed: Number(engine.lastAnalyzedCount || 0),
    activeWatch: activeWatch(engine).length,
    opportunitiesInEvaluation,
    lastScan: engine.lastScan || null,
    cycleId: engine.cycleId || null,
  };
}
module.exports = { marketCounters, activeWatch };
