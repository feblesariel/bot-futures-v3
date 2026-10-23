const clamp=(value,min,max)=>Math.max(min,Math.min(max,Number(value)||0));
const n=value=>Number(value||0);
const DEFAULT_WEIGHTS={regime:14,setup:12,structure:12,momentum:10,volume:8,liquidity:9,volatility:8,rewardRisk:12,spread:7,funding:4,correlation:4};
function economicScore(op,options){
  // The same resolver used by admission and execution owns targets, partials,
  // quantization and costs. expectedRR remains the structural opportunity.
  const result=options.economicResult || (options.policy && require('./live-fees').economicViability(op,options.policy,{mode:options.mode||op.mode||'PAPER',...options.economicContext}));
  if(result){
    const e=result.evidence||{},valid=result.accepted&&Number.isFinite(e.expectedNetTargetR);
    return {basis:'EXECUTABLE_WEIGHTED_NET_R',valid:Boolean(valid),reason:result.reason||null,
      structuralRR:op.expectedRR??null,netTargetR:valid?e.expectedNetTargetR:0,netGainLossRatio:valid?e.netOutcomes?.netGainLossRatio:0,
      entryPrice:e.expectedEntryPrice??null,targetPrice:e.targetPrice??null,initialRiskUsd:e.initialRiskUsd??null,
      quantity:e.quantity??null,partialFraction:e.exitPlan?.partialFraction??null,partialAtR:e.exitPlan?.partialAtR??null,
      grossPlanR:e.grossRiskReward??null,costsUsd:e.expectedRoundTripCostsUsd??null,feeRatePct:e.feeRatePct??null,
      mode:e.mode??options.mode??null};
  }
  // Immutable snapshots can be replayed without consulting today's policy.
  if(op.scoreEconomics)return {...op.scoreEconomics};
  if(op.localSetup?.strategyRevision===require('./live-fees').REVISION)
    return {basis:'EXECUTABLE_WEIGHTED_NET_R',valid:false,reason:'SCORE_ECONOMIC_CONTEXT_MISSING',structuralRR:op.expectedRR??null,netTargetR:0};
  return {basis:'LEGACY_STRUCTURAL_RR',valid:true,structuralRR:op.expectedRR??null,netTargetR:n(op.expectedRR)};
}
function score(opportunity,options={}){
  if(typeof options==='number')options={historicalAdjustment:options};
  const {historicalAdjustment=0,correlation=0,weights={}}=options,w=DEFAULT_WEIGHTS,f=opportunity.featuresSnapshot||opportunity.features||{},m=f['5m']||{},fundingRate=n(opportunity.funding)*(opportunity.direction==='SHORT'?-1:1),horizon=Math.max(0,n(opportunity.holdingHorizonHours||8)),interval=Math.max(1,n(opportunity.fundingIntervalHours||8)),events=Math.max(0,horizon/interval),fundingCost=fundingRate*events;
  const liquidityQuality=clamp(n(opportunity.liquidityQuality??(Math.log10(Math.max(1,n(opportunity.quoteVolume||opportunity.liquidity)))-6)/3*100),0,100);
  const economics=economicScore(opportunity,options);
  const components={regime:clamp(opportunity.regimeConfidence/100*w.regime,0,w.regime),setup:clamp(n(opportunity.setupQuality)/100*w.setup,0,w.setup),structure:clamp(n(opportunity.structureQuality)/100*w.structure,0,w.structure),momentum:clamp(n(opportunity.momentumQuality)/100*w.momentum,0,w.momentum),volume:clamp(n(opportunity.localSetup?.model===require('./scalping').MODEL?require('./strategy-conditions').participation(m):m.volumeRatio)/1.5*w.volume,0,w.volume),liquidity:clamp(liquidityQuality/100*w.liquidity,0,w.liquidity),volatility:clamp(n(opportunity.volatilitySuitability)/100*w.volatility,0,w.volatility),rewardRisk:clamp(n(opportunity.localSetup?.model===require('./scalping').MODEL?economics.netGainLossRatio:economics.netTargetR)/3*w.rewardRisk,0,w.rewardRisk),spread:clamp((1-Math.min(1,n(opportunity.spreadPct)/.12))*w.spread,0,w.spread),funding:clamp((1-Math.min(1,Math.max(0,fundingCost)*500))*w.funding,0,w.funding),correlation:-(Math.abs(correlation)>=.7?Math.min(w.correlation,Math.abs(correlation)*w.correlation):0),historicalAdjustment:clamp(historicalAdjustment,-2,2)};
  for(const key of Object.keys(components))components[key]=Number(components[key].toFixed(3));
  const base=Object.entries(components).filter(([key])=>!['correlation','historicalAdjustment'].includes(key)).reduce((sum,[,value])=>sum+value,0),finalScore=clamp(Math.round((base+components.correlation+components.historicalAdjustment)*100)/100,0,100);
  const result={...opportunity,scoreEconomics:economics,score:finalScore,scoreBreakdown:{base:Number(base.toFixed(3)),...components,finalScore,economics,fundingAnalysis:{direction:opportunity.direction,holdingHorizonHours:horizon,intervalHours:interval,intervalSource:opportunity.fundingIntervalSource||'ESTIMATED_8H',estimatedEvents:events,signedCostPct:fundingCost*100,pays:fundingCost>0,benefitCapped:true},liquidityAnalysis:{quality:liquidityQuality,source:'quote volume / top book / activity; excludes spread'}}};
  if(options.captureSnapshot!==false)result.scoreSnapshot=require('./score-snapshot').capture(result,{...options,weights:w,correlation,historicalAdjustment:components.historicalAdjustment},finalScore,result.scoreBreakdown);
  return result;
}
module.exports={score,DEFAULT_WEIGHTS};
