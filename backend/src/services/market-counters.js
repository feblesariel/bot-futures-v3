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
function watchVolatility(engine, now=Date.now()) {
  const symbols=activeWatch(engine).map(({symbol})=>{
    const regime=engine.regimes?.get(symbol);
    return {symbol,name:regime?.name||null,volatility:regime?.volatility||null,
      fresh:Boolean(engine.market?.fresh?.(symbol)&&engine.market?.timeframeFresh?.(symbol))};
  });
  const watchCount=symbols.length,classifiedWatchCount=symbols.filter(s=>s.volatility).length;
  return {asOf:new Date(now).toISOString(),watchCount,classifiedWatchCount,
    highVolatilityWatchCount:symbols.filter(s=>s.volatility==='HIGH_VOLATILITY').length,
    status:!watchCount||classifiedWatchCount<watchCount?'CALCULATING':symbols.some(s=>!s.fresh)?'STALE':'CURRENT',symbols};
}
module.exports = { marketCounters, activeWatch, watchVolatility };
