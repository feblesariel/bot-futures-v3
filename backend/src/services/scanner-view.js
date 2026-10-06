// Read-only projection of scores already persisted by the broad scan.
// This module never calls priority(), choose(), hydrate() or scan().
const completed = new WeakMap();
function projectRows(view, analyzed = []) {
  const evaluations = new Map(analyzed.map(row => [row.symbol, row]));
  const watched = new Set(view.watchlist.map(row => row.symbol));
  const numeric = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
  return view.rows.map(row => {
    const evaluation = evaluations.get(row.symbol);
    return { ...row, score: numeric(evaluation?.watchPriorityScore),
      confidence: numeric(evaluation?.confidence), activeWatch: watched.has(row.symbol) };
  }).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity)
    || (b.confidence ?? -Infinity) - (a.confidence ?? -Infinity) || a.symbol.localeCompare(b.symbol));
}

function capture(engine) {
  return {
    last: engine.lastScan,
    cycleId: engine.cycleId || null,
    inProgress: Boolean(engine.scanPromise),
    referenceScales: require('./scanner').WATCH_REFERENCE_SCALES,
    rows: engine.universe.rows,
    counters: require('./market-counters').marketCounters(engine),
    diagnostics: engine.scanDiagnostics?.cycleId===engine.cycleId ? engine.scanDiagnostics : engine.universe.diagnostics || null,
    regimes: Object.fromEntries(engine.regimes),
    watchlist: require('./market-counters').activeWatch(engine).map(item => ({
      symbol: item.symbol,
      watchPriorityScore: item.watchPriorityScore,
      breakdown: item.watchPriorityBreakdown,
    })),
  };
}

async function scannerView(engine, bot, marketSnapshots) {
  const view = capture(engine), universeUpdated = engine.universe.last;
  if (!view.cycleId) return { ...view, rows: projectRows(view), analyzed: [] };
  const key = `${bot.mode}:${bot.settlementAsset}:${view.cycleId}:${universeUpdated}`;
  const cached = completed.get(engine);
  let analyzed;
  if (!view.inProgress && cached?.key === key) {
    analyzed = cached.analyzed;
  } else {
    const snapshots = await marketSnapshots.findAll({
      where: { mode: bot.mode, settlementAsset: bot.settlementAsset, cycleId: view.cycleId },
      attributes: ['symbol', 'cycleId', 'watchPriorityScore', 'watchPriorityBreakdown', 'confidence', 'outcome'],
      raw: true,
    });
    analyzed = snapshots.filter(item => item.cycleId === view.cycleId).map(item => ({
      symbol: item.symbol,
      cycleId: item.cycleId,
      watchPriorityScore: item.watchPriorityScore == null ? null : Number(item.watchPriorityScore),
      confidence: item.outcome?.regimeEvidence?.confidence ?? item.confidence,
      breakdown: item.watchPriorityBreakdown,
    }));
    if (!view.inProgress) completed.set(engine, { key, analyzed });
  }
  // A new cycle or environment can start while the SELECT is in flight.
  // Never attach previous-cycle scores to its newly refreshed universe.
  if (engine.cycleId !== view.cycleId || engine.universe.last !== universeUpdated) {
    const current = capture(engine);
    return { ...current, rows: projectRows(current), analyzed: [] };
  }
  return { ...view, rows: projectRows(view, analyzed), analyzed };
}

module.exports = { scannerView, projectRows };
