// Offline sensitivity of observed ORIGINAL scalar plans. No .env, DB, network,
// ticks, reconstructed structural anchors, new targets or simulated fills.
const audit=require('./audited-entry-plans.cjs'),window=require('../src/services/entry-window');
function run(){
  const policy=require('../src/services/policy').factoryPolicy();delete policy.strategyRevision;const thresholds=[1.5,1.35,1.25,1.15];
  const rows=audit.rows.filter(r=>[r.entry,r.stop,r.target,r.atr5m].every(x=>Number.isFinite(x)&&x>0)).map(r=>{
    const op={strategy:r.strategy,direction:r.direction,entryReference:r.entry,stopPrice:r.stop,referenceTarget:r.target,
      breakoutEvidence:{level:r.anchor}},f={'5m':{close:r.entry,atr:r.atr5m}};
    const variants=window.sensitivity(op,f,policy,0,thresholds,{partialEvidence:true});
    const sign=r.direction==='LONG'?1:-1,risk=(r.entry-r.stop)*sign;
    const stopNetLossR=1+(policy.liveFeeEstimatePct/100*(r.entry+r.stop)+policy.paperSlippagePct/100*r.stop)/risk;
    return {id:r.id,symbol:r.symbol,strategy:r.strategy,stopNetLossR,variants:variants.map(v=>({minimumNetR:v.minimumNetR,
      grossR:v.grossR,netRUpperBound:v.netR,intervalNonempty:v.nonempty,referencePass:v.current,
      economicBoundPass:v.grossR>=policy.minRiskReward&&v.netR>=v.minimumNetR,lower:v.lower,upper:v.upper,
      conditionalBreakEvenWinRate:stopNetLossR/(stopNetLossR+v.netR),admission:false,analysisOnly:true}))};
  });
  const scenarios=thresholds.map((minimum,i)=>{const passing=rows.filter(r=>r.variants[i].economicBoundPass),current=rows.filter(r=>r.variants[i].referencePass);
    return {minimumNetR:minimum,minimumGrossR:1.5,known:rows.length,economicBoundPass:passing.length,
      geometryAndCostBoundAtReference:current.length,nonemptyIntervals:rows.filter(r=>r.variants[i].intervalNonempty).length,
      priceCandidates:current.map(r=>r.id),nonemptyIds:rows.filter(r=>r.variants[i].intervalNonempty).map(r=>r.id),
      illustrativeBreakEvenLoss1R:1/(1+minimum),illustrativeBreakEvenLoss1_2R:1.2/(1.2+minimum),
      conditionalWinRateRange:passing.length?[Math.min(...passing.map(r=>r.variants[i].conditionalBreakEvenWinRate)),Math.max(...passing.map(r=>r.variants[i].conditionalBreakEvenWinRate))]:null};});
  return {kind:'ORIGINAL_FROZEN_PLANS_OPTIMISTIC_SENSITIVITY_NOT_REPLAY',episodes:audit.rows.length,known:rows.length,
    unknown:audit.rows.filter(r=>!rows.some(x=>x.id===r.id)).map(r=>r.id),policyChanged:false,minimumProductiveNetR:policy.minRiskReward,
    scenarios,rows,executions:null,pnl:null,frequencyPerDay:null,
    limitations:['UNKNOWN_INITIAL_SPREAD_VOLUME_VOLATILITY_USE_COST_LOWER_BOUND_NOT_OBSERVATIONS','ENTRY_SLIPPAGE_ZERO_OPTIMISTIC_BOUND',
      'EXIT_RESERVE_MINIMUM_ONLY','NO_5M_EMA_OR_MICRO_CERTIFICATE','NO_DEPTH_RISK_OR_EXECUTION','NO_NEW_COMPRESSION_STOP_RECONSTRUCTION',
      'CANDIDATES_NOT_UNIQUE_EXECUTABLE_TRADES','WIN_RATE_FORMULA_TWO_OUTCOME_PATH_ONLY_NOT_EXPECTANCY']};
}
module.exports={run};
if(require.main===module)console.log(JSON.stringify(run(),null,2));
