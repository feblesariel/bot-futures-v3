const strategyDefaults={
  MEAN_REVERSION:{enabled:true,overbought:75,oversold:25,dynamicEnabled:true,fixedTrail:5,shortMediumThreshold:80,shortExtremeThreshold:85,longMediumThreshold:20,longExtremeThreshold:15,trailMin:5,trailMed:8,trailMax:10,extremeValidityMinutes:15,cooldownMinutes:30,stopAtrBuffer:.35,targetR:2,partialAtR:1,partialFraction:.5,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:2,trailingAtr:2,timeStopHours:8},
  TREND_PULLBACK:{enabled:true,pullbackAtr:1.1,recoveryRsiLong:48,recoveryRsiShort:52,minVolumeRatio:.35,stopAtrBuffer:.45,targetR:2.2,partialAtR:1.5,partialFraction:.33,breakEvenAtR:1.5,trailingMode:'SWING',trailingAtR:2,trailingAtr:2.5,timeStopHours:36},
  BREAKOUT:{enabled:true,maxCompression:1,minVolumeRatio:1.25,maxExtensionAtr:1.8,stopAtrBuffer:.6,targetR:2.3,partialAtR:1,partialFraction:.33,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:1.5,trailingAtr:2,timeStopHours:12}
};
const defaults={allocatedCapital:5000,riskProfile:'BALANCED',...require('./risk-profiles').presets.BALANCED,autoCompound:true,topN:30,watchN:8,watchMinResidenceMinutes:10,minQuoteVolume:10000000,maxSpreadPct:.12,maxFundingAbs:.002,minScore:70,symbolCooldownMinutes:30,marginMode:'ISOLATED',blacklist:[],whitelist:[],paperFeePct:.04,paperSlippagePct:.02,paperAdaptiveSlippageMaxPct:.12,liveFeeEstimatePct:.06,scanMinutes:5,minimumSampleSize:50,learningWindowTrades:500,learningHalfLifeDays:90,shadowEnabled:false,opportunityTtlMinutes:5,correlationThreshold:.7,liquidationSafetyMultiple:1.5,strategyPolicies:strategyDefaults,exitRules:strategyDefaults};
// Operational admission rule: portfolio constraints may remove at most half
// the risk the signal requested. This is not a fitted strategy threshold.
defaults.minimumEffectiveRiskFraction = 0.5;
defaults.strategyEngineVersion='3';
defaults.dynamicScoreEnabled=true;defaults.useRelativeAtr=true;
defaults.regimeMinSeparationAtr=.2;defaults.regimeMinEfficiency=.2;defaults.learningConfidenceAware=true;
const alphaDefaults={confirmationMode:'PERSISTENCE',confirmationSeconds:15,minVolumePaceElapsedSeconds:60,exitMode:'HARD_TARGET',safetyTargetR:8};
const alphaStrategies={TREND_PULLBACK:{requireStructuralSwing:true,allowEma50StructureFallback:false,minPullbackDepthAtr:.35,minPullbackDurationSeconds:30},BREAKOUT:{maxCompression:.85,minAtrExpansionRatio:1.05,minBodyToRange:.5,minCloseLocation:.7},MEAN_REVERSION:{}};
function mergePolicy(policy={}){const merged={...defaults,...policy};merged.strategyPolicies={};for(const [name,value] of Object.entries(strategyDefaults))merged.strategyPolicies[name]={...value,...(merged.strategyEngineVersion==='3.1'?{...alphaDefaults,...alphaStrategies[name]}:{}),...(policy.strategyPolicies?.[name]||policy.exitRules?.[name]||{})};delete merged.strategyPolicies.MEAN_REVERSION.weakTrendAllowed;delete merged.correlationScorePenalty;merged.exitRules=merged.strategyPolicies;return merged;}
function factoryPolicy() { return mergePolicy({...structuredClone(defaults),...require('./risk-profiles').presets[defaults.riskProfile],reinvestmentMode:defaults.autoCompound?'AUTOMATIC':'OFF'}); }
module.exports={defaults,strategyDefaults,mergePolicy,factoryPolicy};
