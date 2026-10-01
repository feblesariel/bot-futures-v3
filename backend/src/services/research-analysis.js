const { createHash } = require('node:crypto');
const { mergePolicy } = require('./policy');
const n = x => Number(x ?? 0);
const buckets = ['<70', '70–74', '75–79', '80–84', '85–89', '90+'];
function scoreBucket(score) { return score >= 90 ? '90+' : score >= 85 ? '85–89' : score >= 80 ? '80–84' : score >= 75 ? '75–79' : score >= 70 ? '70–74' : '<70'; }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function configurationFingerprint(policy) {
  return createHash('sha256').update(JSON.stringify(canonical(mergePolicy(policy)))).digest('hex');
}
function outcomeAnalysis(trades, initialCapital) {
  const summarize = items => {
    const wins = items.filter(t => n(t.netPnl) > 0), loss = items.reduce((s,t)=>s+Math.max(0,-n(t.netPnl)),0), profit=wins.reduce((s,t)=>s+n(t.netPnl),0);
    let curve=initialCapital,peak=curve,dd=0;
    for(const t of [...items].sort((a,b)=>a.exitAt-b.exitAt)){curve+=n(t.netPnl);peak=Math.max(peak,curve);dd=Math.max(dd,peak-curve);}
    const average=field=>{const observed=items.filter(t=>t[field]!=null&&Number.isFinite(Number(t[field])));return observed.length?observed.reduce((sum,t)=>sum+Number(t[field]),0)/observed.length:null;};
    return { count:items.length,sample:items.length,averageWinner:wins.length?profit/wins.length:null,averageLoser:items.filter(t=>n(t.netPnl)<0).length?-loss/items.filter(t=>n(t.netPnl)<0).length:null,winRate:items.length?wins.length/items.length*100:null,expectancyR:average('r'),netExpectancy:average('netPnl'),profitFactor:loss?profit/loss:null,closedTradeDrawdownUsd:dd,averageMae:average('mae'),averageMfe:average('mfe'),evidence:items.length<30?'INSUFFICIENT_DATA':'DESCRIPTIVE_ONLY' };
  };
  const group = (key) => Object.fromEntries([...new Set(trades.map(key))].map(k=>[k,summarize(trades.filter(t=>key(t)===k))]));
  return { scoreBuckets:Object.fromEntries(buckets.map(b=>[b,summarize(trades.filter(t=>scoreBucket(t.score)===b))])),
    versions:group(t=>t.strategyEngineVersion||t.opportunity?.strategyEngineVersion||'3'),strategies:group(t=>t.strategy),regimes:group(t=>t.regime),regimeTransition:group(t=>t.opportunity?.regimeTransition?.from ? (t.opportunity.regimeTransition.minutesSinceChange<=30?'CHANGE_OBSERVED_WITHIN_30M':'OLDER_CHANGE') : 'NO_PRIOR_REGIME_OBSERVED'),
    excursions:{source:'OBSERVED_PRICES_OR_CONSERVATIVE_OHLC',observedTrades:trades.filter(t=>t.excursion).length,reached:Object.fromEntries([1,1.5,2,3,4].map(level=>[level,trades.filter(t=>t.excursion?.maxMfeR>=level).length])),averageGivebackR:trades.some(t=>t.excursion?.givebackR!=null)?trades.filter(t=>t.excursion?.givebackR!=null).reduce((sum,t)=>sum+t.excursion.givebackR,0)/trades.filter(t=>t.excursion?.givebackR!=null).length:null,timings:trades.filter(t=>t.excursion).map(t=>({symbol:t.symbol,source:t.excursion.source,maeBeforeWinnerR:t.excursion.maeBeforeWinnerR,givebackR:t.excursion.givebackR,...t.excursion.timings,maeBeforePositiveR:t.excursion.maeBeforePositiveR,maxMfeR:t.excursion.maxMfeR,maxMaeR:t.excursion.maxMaeR}))},
    exits:{ reachedOneR:trades.filter(t=>t.reachedOneR || t.reason==='TAKE_PROFIT').length,
      reachedOneRThenTarget:trades.filter(t=>(t.reachedOneR || t.reason==='TAKE_PROFIT') && t.reason==='TAKE_PROFIT').length,
      breakEvenExits:trades.filter(t=>t.reason==='BREAK_EVEN').length,trailingExits:trades.filter(t=>t.reason==='TRAILING_STOP').length,
      partialTrades:trades.filter(t=>t.partial).length,returnedInsideBreakoutRange:trades.filter(t=>t.returnedInsideRange).length,byReason:group(t=>t.reason) },
    caveats:['Buckets describen únicamente operaciones admitidas/cerradas, con sesgo de selección; no calibran probabilidades.', 'DD por bucket es de cierres y no DD mark-to-market de una cartera independiente.', 'MFE/MAE y cruces R dependen de la fuente observada; OHLC1m no prueba orden intraminuto, ni ticks prueban un camino continuo.', 'BE antes de target requiere contrafactual por simulación; un cierre BE aislado no demuestra un target posterior.'] };
}
// Panel captured independently from Active Watch, over the SAME observation
// times and volume universe. This measures recall relative to Top50, not to all
// Binance contracts. Incomplete panels must never report zero missed setups.
function scannerRecall(panel) {
  const observations=Array.isArray(panel?.observations)?panel.observations:[];
  if(!observations.length || new Set(observations.map(o=>o?.timestamp)).size!==observations.length || observations.some(o=>!o?.complete || !Number.isFinite(o.timestamp) || !Number.isInteger(o.eligibleCount) || o.eligibleCount<1 || !Array.isArray(o.rows) || o.rows.length<Math.min(50,o.eligibleCount) || new Set(o.rows.map(r=>r?.symbol)).size!==o.rows.length || o.rows.some(r=>!r?.symbol || !Number.isFinite(r.quoteVolume) || r.quoteVolume<0 || !Number.isFinite(r.analysisMs) || r.analysisMs<0 || !Number.isInteger(r.relevantSetups) || r.relevantSetups<0))) return {status:'INSUFFICIENT_DATA',reason:'Se necesita un panel completo Top50 por timestamp único, con volumen, setups relevantes y tiempo de análisis.'};
  return {status:'DESCRIPTIVE_ONLY',referenceTopN:50,observations:observations.length,rows:[20,30,50].map(topN=>{
    let relevant=0,captured=0,analysisMs=0,contracts=0;
    for(const o of observations){const ranked=[...o.rows].sort((a,b)=>b.quoteVolume-a.quoteVolume||a.symbol.localeCompare(b.symbol)).slice(0,50);relevant+=ranked.reduce((s,r)=>s+r.relevantSetups,0);const selected=ranked.slice(0,topN);captured+=selected.reduce((s,r)=>s+r.relevantSetups,0);analysisMs+=selected.reduce((s,r)=>s+r.analysisMs,0);contracts+=selected.length;}
    return {topN,relevant,captured,missed:relevant-captured,recall:relevant?captured/relevant:null,analysisMs,contractsAnalyzed:contracts};
  }),caveat:'Requiere lifecycle independiente completo sobre Top50; un preview aislado no equivale a un setup disparado. Costo suma tiempos medidos, no latencia total de escaneo concurrente.'};
}
function promotionEvidence(runs, challenger, policy, mode, settlementAsset) {
  const evaluated=mergePolicy({...policy,minScore:challenger.minScore,strategyPolicies:challenger.strategyPolicies,scoringWeights:challenger.scoringWeights || {},settlementAsset});
  const fingerprint=configurationFingerprint(evaluated), minimum=n(policy.minimumSampleSize || 50);
  const match=runs.find(run=>run.mode===mode && run.settlementAsset===settlementAsset && run.parameters?.configurationFingerprint===fingerprint && run.parameters?.options?.configVersion===challenger.version && run.parameters?.options?.evaluationKind==='CHALLENGER' && run.metrics?.sharedWalkForward?.aggregateOos?.trades>=minimum && run.metrics.sharedWalkForward.windows.length>=3 && !run.metrics.sharedWalkForward.warnings?.length);
  return { eligible:Boolean(match),backtestId:match?.id || null,minimumSampleSize:minimum,configurationFingerprint:fingerprint,
    reasons:match?[]:[`Se requiere walk-forward OOS del Challenger exacto, al menos 3 ventanas, ${minimum} cierres OOS y sin advertencias de evidencia. Shadow hard SL/TP es diagnóstico complementario.`] };
}
module.exports={scoreBucket,outcomeAnalysis,scannerRecall,configurationFingerprint,promotionEvidence};
