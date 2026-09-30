// Read-only projection of scores already persisted by the broad scan.
// This module never calls priority(), choose(), hydrate() or scan().
const completed = new WeakMap();

function capture(engine) {
  return {
    last: engine.lastScan,
    cycleId: engine.cycleId || null,
    inProgress: Boolean(engine.scanPromise),
    referenceScales: require('./scanner').WATCH_REFERENCE_SCALES,
    rows: engine.universe.rows.slice(0, 100),
    regimes: Object.fromEntries(engine.regimes),
    watchlist: engine.watchRows.map(item => ({
      symbol: item.symbol,
      watchPriorityScore: item.watchPriorityScore,
      breakdown: item.watchPriorityBreakdown,
    })),
  };
}

async function scannerView(engine, bot, marketSnapshots) {
  const view = capture(engine), universeUpdated = engine.universe.last;
  if (!view.cycleId) return { ...view, analyzed: [] };
  const key = `${bot.mode}:${bot.settlementAsset}:${view.cycleId}:${universeUpdated}`;
  const cached = completed.get(engine);
  let analyzed;
  if (!view.inProgress && cached?.key === key) {
    analyzed = cached.analyzed;
  } else {
    const snapshots = await marketSnapshots.findAll({
      where: { mode: bot.mode, settlementAsset: bot.settlementAsset, cycleId: view.cycleId },
      attributes: ['symbol', 'cycleId', 'watchPriorityScore', 'watchPriorityBreakdown'],
      raw: true,
    });
    analyzed = snapshots.filter(item => item.cycleId === view.cycleId).map(item => ({
      symbol: item.symbol,
      cycleId: item.cycleId,
      watchPriorityScore: item.watchPriorityScore == null ? null : Number(item.watchPriorityScore),
      breakdown: item.watchPriorityBreakdown,
    }));
    if (!view.inProgress) completed.set(engine, { key, analyzed });
  }
  // A new cycle or environment can start while the SELECT is in flight.
  // Never attach previous-cycle scores to its newly refreshed universe.
  if (engine.cycleId !== view.cycleId || engine.universe.last !== universeUpdated) {
    return { ...capture(engine), analyzed: [] };
  }
  return { ...view, analyzed };
}

module.exports = { scannerView };
