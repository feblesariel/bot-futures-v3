// Historical detector defaults; the active detectors live in strategies.js.
const MODEL='HISTORICAL_C54C5D7';
const SOURCE_COMMIT='c54c5d7b0117cb97e7cda32bd8d743147acf516b';
const weights={"regime":14,"setup":12,"structure":12,"momentum":10,"volume":8,"liquidity":9,"volatility":8,"rewardRisk":12,"spread":7,"funding":4,"correlation":4};
const historical={
  "MEAN_REVERSION": {
    "enabled": true,
    "overbought": 75,
    "oversold": 25,
    "dynamicEnabled": true,
    "fixedTrail": 5,
    "shortMediumThreshold": 80,
    "shortExtremeThreshold": 85,
    "longMediumThreshold": 20,
    "longExtremeThreshold": 15,
    "trailMin": 5,
    "trailMed": 8,
    "trailMax": 10,
    "extremeValidityMinutes": 15,
    "cooldownMinutes": 30,
    "stopAtrBuffer": 0.35,
    "trailingMode": "ATR",
    "trailingAtr": 2,
    "timeStopHours": 8
  },
  "TREND_PULLBACK": {
    "enabled": true,
    "pullbackAtr": 1.1,
    "recoveryRsiLong": 48,
    "recoveryRsiShort": 52,
    "minVolumeRatio": 0.35,
    "stopAtrBuffer": 0.45,
    "trailingMode": "SWING",
    "trailingAtr": 2.5,
    "timeStopHours": 36
  },
  "BREAKOUT": {
    "enabled": true,
    "maxCompression": 1,
    "minVolumeRatio": 1.25,
    "maxExtensionAtr": 1.8,
    "stopAtrBuffer": 0.6,
    "trailingMode": "ATR",
    "trailingAtr": 2,
    "timeStopHours": 12
  }
};
const plans=require('./strategy-profit-plan').plans;
const overrides=Object.fromEntries(Object.entries(historical).map(([name,rules])=>[name,{...rules,setupTimeframe:'5m',minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',...plans[name]}]));
function marginAllocation(p,portfolio,positionCount=portfolio.ownPositionCount){
  const count=Number.isFinite(Number(positionCount))?Number(positionCount):0;
  const dynamic=p.strategyRevision===require('./live-fees').REVISION;
  const lastSlot=dynamic&&count+1>=Number(p.maxOpenPositions);
  // Preserve a cost-based operating cushion even when no future slot remains.
  const fee=Math.max(Number(p.liveFeeEstimatePct||0),Number(p.paperFeePct||0));
  const operatingPct=Number(p.maxLeverage)*(2*fee+Number(p.paperSlippagePct||0)+Number(p.paperAdaptiveSlippageMaxPct||0));
  const reserveFraction=lastSlot?Math.min(1,operatingPct/100):Math.max(Number(p.marginReservePct)/100,dynamic?operatingPct/100:0);
  const targetFraction=lastSlot?1:Number(p.positionMarginTargetPct)/100;
  const budget=Math.max(0,Math.min(Number(portfolio.freeCapital)-Number(portfolio.capital)*reserveFraction,Number(portfolio.capital)*targetFraction));
  return {budget,reserveFraction,targetFraction,operatingPct,lastSlot,ownPositionCount:count,slotsAfterEntry:Math.max(0,Number(p.maxOpenPositions)-count-1)};
}
function marginBudget(p,portfolio,positionCount){return marginAllocation(p,portfolio,positionCount).budget;}
function qualityMultiplier(score,minimum){return Math.max(.4,Math.min(1,.4+.6*(score-minimum)/Math.max(1,85-minimum)));}

const meanReversionEligible=r=>r?.name==='RANGE';
const regimeForOpportunity=r=>r;
const context=()=>({valid:true,code:'HISTORICAL_STRATEGY_CONTEXT'});
const qualities=op=>Object.fromEntries(['setupQuality','structureQuality','momentumQuality','volatilitySuitability'].map(k=>[k,op[k]]));
module.exports={MODEL,SOURCE_COMMIT,weights,overrides,marginAllocation,marginBudget,qualityMultiplier,meanReversionEligible,regimeForOpportunity,context,qualities};
