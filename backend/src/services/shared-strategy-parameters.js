// Common strategy/admission defaults. Mode differences belong to execution,
// market/account evidence and effective costs, never to these parameters.
module.exports=Object.freeze({
 version:'UNIFIED_CAUSAL_ADMISSION_V2',minRiskReward:1.2,
 minimumEffectiveRiskFraction:.15,breakoutExpansion:1.05,
 minScores:Object.freeze({TREND_PULLBACK:70,MEAN_REVERSION:68,BREAKOUT:70}),
});
