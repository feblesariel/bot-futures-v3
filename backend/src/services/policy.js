// Canonical product policy. Positions retain their effective policySnapshot.
const scalp=require('./scalping');
const SCORE_WEIGHTS=scalp.weights;
const strategyDefaults=Object.fromEntries(Object.entries(scalp.overrides).map(([name,values])=>[name,{
  enabled:true,minVolumePaceElapsedSeconds:60,confirmationMode:'PERSISTENCE',partialFraction:name==='MEAN_REVERSION'?.5:.33,
  ...(name==='TREND_PULLBACK'?{minVolumeRatio:.35}:name==='BREAKOUT'?{minVolumeRatio:.8}:{}),
  ...(name==='MEAN_REVERSION'?{overbought:58,oversold:42,dynamicEnabled:true,fixedTrail:5,shortMediumThreshold:74,shortExtremeThreshold:80,
    longMediumThreshold:26,longExtremeThreshold:20,trailMin:5,trailMed:7,trailMax:9}:{}),...values
}]));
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
  "learningConfidenceAware": true
};
defaults.strategyModel=scalp.MODEL;defaults.marginReservePct=20;defaults.positionMarginTargetPct=30;
defaults.strategyRevision=require('./live-fees').REVISION;
defaults.strategyPolicies=strategyDefaults;defaults.exitRules=strategyDefaults;defaults.scoreWeights=SCORE_WEIGHTS;
const strategyMinScore=(policy,strategy)=>Number(policy.strategyPolicies?.[strategy]?.minScore??policy.minScore);
function policyFingerprint(policy,algorithmContract=require('./algorithm-contract')){const {policyFingerprint:ignored,algorithmContract:ignoredContract,shadowFlow:ignoredShadow,...values}=policy;return require('./score-snapshot').fingerprint({policy:values,algorithmContract});}
function mergePolicy(policy={}){
  // A read never upgrades persisted policy. Missing/unknown audit markers
  // remain obsolete; only factoryPolicy or an explicit stopped update stamps it.
  const merged={...defaults,...policy,strategyModel:policy.strategyModel,strategyRevision:policy.strategyRevision,scoreWeights:SCORE_WEIGHTS,strategyPolicies:{}};
  for(const [name,value] of Object.entries(strategyDefaults)){
    const saved=policy.strategyPolicies?.[name]||policy.exitRules?.[name]||{};
    merged.strategyPolicies[name]=Object.fromEntries(Object.entries(value).map(([key,defaultValue])=>[key,Object.hasOwn(saved,key)?saved[key]:defaultValue]));
  }
  delete merged.strategyPolicies.MEAN_REVERSION.targetR;
  delete merged.strategyPolicies.MEAN_REVERSION.weakTrendAllowed;delete merged.correlationScorePenalty;
  merged.exitRules=merged.strategyPolicies;merged.algorithmContract=require('./algorithm-contract');merged.policyFingerprint=policyFingerprint(merged);return merged;
}
function factoryPolicy(){return mergePolicy({...structuredClone(defaults),...require('./risk-profiles').presets[defaults.riskProfile],reinvestmentMode:defaults.autoCompound?'AUTOMATIC':'OFF'});}
module.exports={defaults,strategyDefaults,mergePolicy,factoryPolicy,SCORE_WEIGHTS,strategyMinScore,policyFingerprint};
