function activeWatch(engine) {
  return engine.market?.streams
    ? engine.watchRows.filter(row => engine.market.streams.has(row.symbol) && (engine.market.fresh ? engine.market.fresh(row.symbol) && engine.market.timeframeFresh(row.symbol) : true))
    : engine.watchRows;
}
function marketCounters(engine, opportunitiesInEvaluation = null) {
  const observed=activeWatch(engine),eligible=engine.universe.rows.filter(row=>row.eligible),
    scope=require('./scanner-scope').settings(engine.analysisBot?.policy||{}).activeScope,
    target=scope==='ALL_ELIGIBLE'?eligible.length:Math.min(eligible.length,Number(engine.analysisBot?.policy?.watchN)||engine.watchRows.length),
    observedSymbols=new Set(observed.map(row=>row.symbol)),
    covered=observed.length>=target&&(scope!=='ALL_ELIGIBLE'||eligible.every(row=>observedSymbols.has(row.symbol)));
  return {
    universe: Number(engine.universe.total || 0),
    eligible: engine.universe.rows.filter(row => row.eligible).length,
    analyzed: Number(engine.lastAnalyzedCount || 0),
    activeWatch: observed.length,
    target,
    requested: engine.watchRows.length,
    subscribed: engine.watchRows.filter(row=>engine.market?.streams.has(row.symbol)&&engine.market.transport?.(row.symbol)?.subscribed!==false).length,
    fresh: observed.length,
    evaluated: engine.watchRows.filter(row=>engine.evaluatedSymbols?.has(row.symbol)&&Date.now()-engine.evaluatedSymbols.get(row.symbol)<60000).length,
    stale: engine.watchRows.length-observed.length,
    websocketConnections: engine.binance?.sharedStreams?.snapshot().connections ?? engine.market?.snapshot?.().sharedStreams?.connections ?? null,
    coverage: covered&&observed.length===engine.watchRows.length?'COMPLETE':'INCOMPLETE',
    opportunitiesInEvaluation,
    lastScan: engine.lastScan || null,
    cycleId: engine.cycleId || null,
  };
}
function watchVolatility(engine, now=Date.now()) {
  const observed=engine.market?.streams?engine.watchRows.filter(row=>engine.market.streams.has(row.symbol)):engine.watchRows;
  const symbols=observed.map(({symbol})=>{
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
