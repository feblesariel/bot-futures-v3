// Versioned entry contract. Open positions retain their own management snapshots.
const MODEL='CAUSAL_STRATEGIES_V1';
const SOURCE_COMMIT=null; // Uncommitted model: runtime version supplies the deployed Git identity.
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
const overrides=Object.fromEntries(Object.entries(historical).map(([name,rules])=>[name,{...rules,setupTimeframe:'5m',minScore:require('./shared-strategy-parameters').minScores[name],confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',...plans[name]}]));
function qualityMultiplier(score,minimum){return Math.max(.4,Math.min(1,.4+.6*(score-minimum)/Math.max(1,85-minimum)));}

const meanReversionEligible=r=>r?.name==='RANGE';
const regimeForOpportunity=r=>r;
const context=()=>({valid:true,code:'HISTORICAL_STRATEGY_CONTEXT'});
const qualities=op=>Object.fromEntries(['setupQuality','structureQuality','momentumQuality','volatilitySuitability'].map(k=>[k,op[k]]));
module.exports={MODEL,SOURCE_COMMIT,weights,overrides,qualityMultiplier,meanReversionEligible,regimeForOpportunity,context,qualities};
