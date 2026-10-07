const legacyStrategyDefaults={
  MEAN_REVERSION:{enabled:true,overbought:75,oversold:25,dynamicEnabled:true,fixedTrail:5,shortMediumThreshold:80,shortExtremeThreshold:85,longMediumThreshold:20,longExtremeThreshold:15,trailMin:5,trailMed:8,trailMax:10,extremeValidityMinutes:15,cooldownMinutes:30,stopAtrBuffer:.35,targetR:2,partialAtR:1,partialFraction:.5,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:2,trailingAtr:2,timeStopHours:8},
  TREND_PULLBACK:{enabled:true,pullbackAtr:1.1,recoveryRsiLong:48,recoveryRsiShort:52,minVolumeRatio:.35,stopAtrBuffer:.45,targetR:2.2,partialAtR:1.5,partialFraction:.33,breakEvenAtR:1.5,trailingMode:'SWING',trailingAtR:2,trailingAtr:2.5,timeStopHours:36},
  BREAKOUT:{enabled:true,maxCompression:.85,minVolumeRatio:1.25,maxExtensionAtr:1.8,stopAtrBuffer:.6,targetR:2.3,partialAtR:1,partialFraction:.33,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:1.5,trailingAtr:2,timeStopHours:12}
};
const defaults={allocatedCapital:5000,riskProfile:'BALANCED',...require('./risk-profiles').presets.BALANCED,autoCompound:true,topN:75,watchN:15,watchMinResidenceMinutes:10,minQuoteVolume:5000000,maxSpreadPct:.12,maxFundingAbs:.002,minScore:55,symbolCooldownMinutes:20,marginMode:'ISOLATED',blacklist:[],whitelist:[],paperFeePct:.045,paperSlippagePct:.02,paperAdaptiveSlippageMaxPct:.12,liveFeeEstimatePct:.06,scanMinutes:3,minimumSampleSize:50,learningWindowTrades:500,learningHalfLifeDays:90,opportunityTtlMinutes:5,correlationThreshold:.7,liquidationSafetyMultiple:1.5};
// Operational admission rule: portfolio constraints may remove at most half
// the risk the signal requested. This is not a fitted strategy threshold.
defaults.minimumEffectiveRiskFraction = 0.5;
defaults.strategyEngineVersion='3.2';
defaults.dynamicScoreEnabled=true;defaults.useRelativeAtr=true;
defaults.regimeMinSeparationAtr=.2;defaults.regimeMinEfficiency=.2;defaults.learningConfidenceAware=true;
const proDefaults={minParticipationRatio:.1,confirmationMode:'PERSISTENCE',confirmationSeconds:15,minVolumePaceElapsedSeconds:60,exitMode:'HARD_TARGET',safetyTargetR:8};
const proStrategies={TREND_PULLBACK:{requireStructuralSwing:true,allowEma50StructureFallback:false,minPullbackDepthAtr:.35,minPullbackDurationSeconds:30},BREAKOUT:{maxCompression:.85,minAtrExpansionRatio:1.05,minBodyToRange:.5,minCloseLocation:.7},MEAN_REVERSION:{}};
const SCORE_WEIGHTS=Object.freeze({
  '3.1':Object.freeze({regime:15,setup:20,momentum:20,structure:15,rewardRisk:15,liquidity:10,volume:5}),
  '3.2':Object.freeze({regime:10,setup:15,momentum:30,structure:10,rewardRisk:20,liquidity:10,volume:5}),
  '3.3':Object.freeze({regime:10,setup:15,momentum:30,structure:10,rewardRisk:20,liquidity:10,volume:5}),
});
const legacyStrategies=Object.fromEntries(Object.entries(legacyStrategyDefaults).map(([name,value])=>[name,{...value,...proDefaults,...proStrategies[name]}]));
const strategyDefaults={
  TREND_PULLBACK:{...legacyStrategies.TREND_PULLBACK,minScore:58,confirmationSeconds:10,minParticipationRatio:.08,minPullbackDurationSeconds:20,recoveryFreshnessMinutes:10,recoveryRsiLong:47,recoveryRsiShort:53,minVolumeRatio:.30,targetR:2,partialAtR:1.25,breakEvenAtR:1.25,trailingAtR:1.75,timeStopHours:24},
  MEAN_REVERSION:{...legacyStrategies.MEAN_REVERSION,minScore:55,confirmationSeconds:10,minParticipationRatio:.08,overbought:70,oversold:30,shortMediumThreshold:75,shortExtremeThreshold:80,longMediumThreshold:25,longExtremeThreshold:20,fixedTrail:4,trailMin:4,trailMed:6,trailMax:8,cooldownMinutes:20,targetR:1.6,partialAtR:.8,breakEvenAtR:.8,trailingAtR:1.25,trailingAtr:1.5,timeStopHours:6},
  BREAKOUT:{...legacyStrategies.BREAKOUT,minScore:55,confirmationSeconds:10,minParticipationRatio:.08,maxCompression:.95,minVolumeRatio:1,minAtrExpansionRatio:.90,minBodyToRange:.40,minCloseLocation:.60,viabilityCloseLocation:.25,stopAtrBuffer:.50,targetR:2,partialAtR:.8,breakEvenAtR:.8,trailingAtR:1.25,trailingAtr:1.75,timeStopHours:8},
};
defaults.strategyPolicies=strategyDefaults;defaults.exitRules=strategyDefaults;defaults.scoreWeights=SCORE_WEIGHTS['3.2'];
const experimentalStrategies={
  TREND_PULLBACK:{...strategyDefaults.TREND_PULLBACK,minScore:60,confirmationSeconds:15,minPullbackDepthAtr:.40,pullbackAtr:1,minPullbackDurationSeconds:30,recoveryRsiLong:48,recoveryRsiShort:52,minVolumeRatio:.35},
  MEAN_REVERSION:{...strategyDefaults.MEAN_REVERSION,minScore:58,confirmationSeconds:15,overbought:72,oversold:28,shortMediumThreshold:77,shortExtremeThreshold:82,longMediumThreshold:23,longExtremeThreshold:18,fixedTrail:5,trailMin:5,trailMed:7,trailMax:9,maxRangePositionLong:.35,minRangePositionShort:.65},
  BREAKOUT:{...strategyDefaults.BREAKOUT,minScore:58,minExtensionAtr:.15},
};
const historicalDefaults={...defaults};
defaults.strategyEngineVersion='3.3';defaults.regimeMinTimeframeEfficiency=.10;
defaults.strategyPolicies=experimentalStrategies;defaults.exitRules=experimentalStrategies;defaults.scoreWeights=SCORE_WEIGHTS['3.3'];
const isProVersion=version=>Object.hasOwn(SCORE_WEIGHTS,version);
const strategyMinScore=(policy,strategy)=>Number(policy.strategyPolicies?.[strategy]?.minScore??policy.minScore);
function policyFingerprint(policy){const {policyFingerprint:ignored,...values}=policy;return require('./score-snapshot').fingerprint(values);}
function mergePolicy(policy={}){
  // 3.3 is the current configuration. Stored policies and position snapshots
  // keep their original version until configuration is explicitly saved.
  const version=policy.strategyEngineVersion==='3'?'3.1':policy.strategyEngineVersion??defaults.strategyEngineVersion;
  const legacy=version==='3.1',experimental=version==='3.3',base=legacy?{...historicalDefaults,topN:50,watchN:10,minScore:60,scanMinutes:5,symbolCooldownMinutes:30}:experimental?defaults:historicalDefaults;
  const merged={...base,...policy,strategyEngineVersion:version,scoreWeights:SCORE_WEIGHTS[version]};
  merged.strategyPolicies={};
  for(const [name,value] of Object.entries(legacy?legacyStrategies:experimental?experimentalStrategies:strategyDefaults))merged.strategyPolicies[name]={...value,...(policy.strategyPolicies?.[name]||policy.exitRules?.[name]||{})};
  delete merged.strategyPolicies.MEAN_REVERSION.weakTrendAllowed;delete merged.correlationScorePenalty;
  merged.exitRules=merged.strategyPolicies;merged.policyFingerprint=policyFingerprint(merged);return merged;
}
function factoryPolicy(version=defaults.strategyEngineVersion) { return mergePolicy({...structuredClone(version==='3.3'?defaults:historicalDefaults),strategyEngineVersion:version,strategyPolicies:structuredClone(version==='3.3'?experimentalStrategies:version==='3.1'?legacyStrategies:strategyDefaults),...require('./risk-profiles').presets[defaults.riskProfile],reinvestmentMode:defaults.autoCompound?'AUTOMATIC':'OFF'}); }
const strategyPresetFields=Object.freeze(['strategyEngineVersion','minScore','regimeMinSeparationAtr','regimeMinEfficiency','regimeMinTimeframeEfficiency','dynamicScoreEnabled','useRelativeAtr','strategyPolicies']);
function strategyPreset(version='3.3') { const policy=factoryPolicy(version);return structuredClone(Object.fromEntries(strategyPresetFields.filter(key=>policy[key]!==undefined).map(key=>[key,policy[key]]))); }
module.exports={defaults,strategyDefaults:experimentalStrategies,mergePolicy,factoryPolicy,strategyPreset,SCORE_WEIGHTS,isProVersion,strategyMinScore,policyFingerprint};
