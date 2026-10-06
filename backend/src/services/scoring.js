const clamp=(x,a=0,b=100)=>Math.max(a,Math.min(b,Number(x)||0));
const {SCORE_WEIGHTS}=require('./policy');
const DEFAULT_WEIGHTS=SCORE_WEIGHTS['3.2'];
function score(op,options={}) {
  if(typeof options==='number')options={historicalAdjustment:options};
  const weights=SCORE_WEIGHTS[op.strategyEngineVersion]||DEFAULT_WEIGHTS;
  const horizon=Math.max(0,Number(op.holdingHorizonHours||8)), interval=Math.max(1,Number(op.fundingIntervalHours||8));
  const fundingCost=Number(op.funding||0)*(op.direction==='SHORT'?-1:1)*horizon/interval;
  const liquidity=clamp(op.liquidityQuality??((Math.log10(Math.max(1,Number(op.quoteVolume||op.liquidity||0)))-6)/3*100));
  const spreadQuality=clamp(100*(1-Number(op.spreadPct||0)/.12));
  const fundingQuality=clamp(100*(1-Math.max(0,fundingCost)*500));
  const qualities={
    regime:clamp(op.regimeConfidence)*.85+clamp(op.volatilitySuitability)*.15,
    setup:clamp(op.setupQuality),momentum:clamp(op.momentumQuality),structure:clamp(op.structureQuality),
    rewardRisk:clamp(Number(op.scoreExpectedRR??op.expectedRR)/3*100),
    liquidity:liquidity*.5+spreadQuality*.3+fundingQuality*.2,
    volume:clamp(op.volumeQuality),
  };
  const components=Object.fromEntries(Object.entries(weights).map(([key,weight])=>[key,Number((qualities[key]*weight/100).toFixed(3))]));
  const base=Object.values(components).reduce((a,b)=>a+b,0),historicalAdjustment=clamp(options.historicalAdjustment||0,-2,2);
  const finalScore=Number(clamp(base+historicalAdjustment).toFixed(2));
  const scoreBreakdown={version:op.strategyEngineVersion==='3.1'?'QUALITY_2':'QUALITY_3_EXPERIMENTAL',base:Number(base.toFixed(3)),...components,historicalAdjustment,finalScore,weights,
    componentSources:{regime:'CONTEXT_85_VOLATILITY_15',setup:'OBSERVED_SETUP',momentum:'TRIGGER_QUALITY',structure:'SWING_STRUCTURE',rewardRisk:'CURRENT_RR_SCALE_3',liquidity:'LIQUIDITY_50_SPREAD_30_FUNDING_20',volume:'PARTICIPATION_QUALITY'},
    fundingAnalysis:{direction:op.direction,holdingHorizonHours:horizon,intervalHours:interval,intervalSource:op.fundingIntervalSource||'ESTIMATED_8H',estimatedEvents:horizon/interval,signedCostPct:fundingCost*100,pays:fundingCost>0,benefitCapped:true},
    liquidityAnalysis:{quality:liquidity,spreadQuality,fundingQuality,source:'Liquidity and expected execution costs'},
  };
  const result={...op,score:finalScore,scoreBreakdown};
  if(options.captureSnapshot!==false)result.scoreSnapshot=require('./score-snapshot').capture(op,{...options,weights,correlation:0,historicalAdjustment},finalScore,scoreBreakdown);
  return result;
}
module.exports={score,DEFAULT_WEIGHTS};
