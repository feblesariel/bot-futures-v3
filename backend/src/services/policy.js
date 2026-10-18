// Canonical product policy. Positions retain their effective policySnapshot.
const SCORE_WEIGHTS=Object.freeze({"regime":10,"setup":15,"momentum":30,"structure":10,"rewardRisk":20,"liquidity":10,"volume":5});
const strategyDefaults={
  "TREND_PULLBACK": {
    "enabled": true,
    "pullbackAtr": 1,
    "recoveryRsiLong": 48,
    "recoveryRsiShort": 52,
    "minVolumeRatio": 0.35,
    "stopAtrBuffer": 0.45,
    "targetR": 2,
    "partialAtR": 0.8,
    "partialFraction": 0.33,
    "breakEvenAtR": 0.8,
    "breakEvenAfterPartial": true,
    "trailingMode": "SWING",
    "trailingAtR": 1.3,
    "trailingAtr": 2.5,
    "timeStopHours": 3,
    "maxHoldingHours": 8,
    "minParticipationRatio": 0.08,
    "confirmationMode": "PERSISTENCE",
    "confirmationSeconds": 15,
    "minVolumePaceElapsedSeconds": 60,
    "exitMode": "HARD_TARGET",
    "safetyTargetR": 8,
    "requireStructuralSwing": false,
    "requireLocalMomentumAlignment": false,
    "requireUnambiguousStructure": false,
    "allowEma50StructureFallback": true,
    "minPullbackDepthAtr": 0.25,
    "minPullbackDurationSeconds": 15,
    "minScore": 54,
    "recoveryFreshnessMinutes": 10
  },
  "MEAN_REVERSION": {
    "enabled": true,
    "overbought": 68,
    "oversold": 32,
    "dynamicEnabled": true,
    "fixedTrail": 5,
    "shortMediumThreshold": 74,
    "shortExtremeThreshold": 80,
    "longMediumThreshold": 26,
    "longExtremeThreshold": 20,
    "trailMin": 5,
    "trailMed": 7,
    "trailMax": 9,
    "extremeValidityMinutes": 15,
    "cooldownMinutes": 20,
    "stopAtrBuffer": 0.35,
    "partialAtR": 0.8,
    "partialFraction": 0.5,
    "breakEvenAtR": 0.8,
    "breakEvenAfterPartial": true,
    "trailingMode": "ATR",
    "trailingAtR": 1.25,
    "trailingAtr": 1.5,
    "timeStopHours": 2,
    "maxHoldingHours": 4,
    "minParticipationRatio": 0.08,
    "confirmationMode": "PERSISTENCE",
    "confirmationSeconds": 15,
    "minVolumePaceElapsedSeconds": 60,
    "exitMode": "HARD_TARGET",
    "safetyTargetR": 8,
    "minScore": 53,
    "maxRangePositionLong": 0.4,
    "minRangePositionShort": 0.6
  },
  "BREAKOUT": {
    "enabled": true,
    "maxCompression": 1.1,
    "minVolumeRatio": 0.8,
    "maxExtensionAtr": 1.5,
    "stopAtrBuffer": 0.5,
    "targetR": 2,
    "partialAtR": 0.8,
    "partialFraction": 0.33,
    "breakEvenAtR": 0.8,
    "breakEvenAfterPartial": true,
    "trailingMode": "ATR",
    "trailingAtR": 1.1,
    "trailingAtr": 1.5,
    "timeStopHours": 2,
    "maxHoldingHours": 6,
    "minParticipationRatio": 0.08,
    "confirmationMode": "PERSISTENCE",
    "confirmationSeconds": 10,
    "minVolumePaceElapsedSeconds": 60,
    "exitMode": "HARD_TARGET",
    "safetyTargetR": 8,
    "minAtrExpansionRatio": 0.9,
    "minBodyToRange": 0.4,
    "minCloseLocation": 0.6,
    "minScore": 53,
    "viabilityCloseLocation": 0.25,
    "minExtensionAtr": 0.15
  }
};
const defaults={
  "allocatedCapital": 5000,
  "riskProfile": "BALANCED",
  "maxRiskPerTradePct": 0.5,
  "maxTotalOpenRiskPct": 1.5,
  "maxDirectionalRiskPct": 1.1,
  "maxStrategyRiskPct": 0.9,
  "maxCorrelatedRiskPct": 0.9,
  "maxSymbolRiskPct": 0.5,
  "maxDailyLossPct": 2,
  "maxWeeklyLossPct": 4,
  "maxDrawdownPct": 8,
  "maxLeverage": 3,
  "maxOpenPositions": 3,
  "autoCompound": true,
  "topN": 100,
  "watchN": 25,
  "watchMinResidenceMinutes": 10,
  "minQuoteVolume": 5000000,
  "maxSpreadPct": 0.12,
  "maxFundingAbs": 0.002,
  "minScore": 52,
  "symbolCooldownMinutes": 20,
  "marginMode": "ISOLATED",
  "blacklist": [],
  "whitelist": [],
  "paperFeePct": 0.045,
  "paperSlippagePct": 0.02,
  "paperAdaptiveSlippageMaxPct": 0.12,
  "liveFeeEstimatePct": 0.06,
  "minRiskReward": 1.5,
  "scanMinutes": 3,
  "minimumSampleSize": 50,
  "learningWindowTrades": 500,
  "learningHalfLifeDays": 90,
  "opportunityTtlMinutes": 8,
  "correlationThreshold": 0.7,
  "liquidationSafetyMultiple": 1.5,
  "minimumEffectiveRiskFraction": 0.5,
  "dynamicScoreEnabled": true,
  "useRelativeAtr": true,
  "regimeMinSeparationAtr": 0.2,
  "regimeMinEfficiency": 0.2,
  "learningConfidenceAware": true,
  "regimeMinTimeframeEfficiency": 0.1
};
defaults.strategyPolicies=strategyDefaults;defaults.exitRules=strategyDefaults;defaults.scoreWeights=SCORE_WEIGHTS;
const strategyMinScore=(policy,strategy)=>Number(policy.strategyPolicies?.[strategy]?.minScore??policy.minScore);
function policyFingerprint(policy,algorithmContract=require('./algorithm-contract')){const {policyFingerprint:ignored,algorithmContract:ignoredContract,shadowFlow:ignoredShadow,...values}=policy;return require('./score-snapshot').fingerprint({policy:values,algorithmContract});}
function mergePolicy(policy={}){
  const scalp=require('./scalping'),isScalp=scalp.enabled(policy);
  const merged={...defaults,...(isScalp?{marginReservePct:20,positionMarginTargetPct:30}:{}),...policy,scoreWeights:isScalp?scalp.weights:SCORE_WEIGHTS,strategyPolicies:{}};
  for(const [name,value] of Object.entries(strategyDefaults)){
    const saved=policy.strategyPolicies?.[name]||policy.exitRules?.[name]||{};
    merged.strategyPolicies[name]={...value,...(isScalp?scalp.overrides[name]:{}),...saved};
    // An explicitly stored exit policy predating these fields must opt in.
    // Factory defaults include both; raw position snapshots are never merged.
    if(Object.hasOwn(saved,'timeStopHours')&&!Object.hasOwn(saved,'maxHoldingHours'))merged.strategyPolicies[name].maxHoldingHours=0;
    if(Object.hasOwn(saved,'breakEvenAtR')&&!Object.hasOwn(saved,'breakEvenAfterPartial'))merged.strategyPolicies[name].breakEvenAfterPartial=false;
  }
  delete merged.strategyPolicies.MEAN_REVERSION.targetR;
  delete merged.strategyPolicies.MEAN_REVERSION.weakTrendAllowed;delete merged.correlationScorePenalty;
  merged.exitRules=merged.strategyPolicies;merged.algorithmContract=require('./algorithm-contract');merged.policyFingerprint=policyFingerprint(merged);return merged;
}
function factoryPolicy(){return mergePolicy(require('./scalping').adopt({...structuredClone(defaults),...require('./risk-profiles').presets[defaults.riskProfile],reinvestmentMode:defaults.autoCompound?'AUTOMATIC':'OFF'}));}
module.exports={defaults,strategyDefaults,mergePolicy,factoryPolicy,SCORE_WEIGHTS,strategyMinScore,policyFingerprint};
