// One current exit contract. Historical positions keep their own snapshot;
// these values are adopted explicitly, never merged into persisted exposure.
const common={partialAtR:.75,breakEvenAtR:.75,breakEvenAfterPartial:true,trailingAtR:0,maxHoldingMinutes:180,strictHoldingLimit:true};
const plans=Object.freeze({
  TREND_PULLBACK:Object.freeze({...common,partialFraction:.4,targetR:1.75}),
  MEAN_REVERSION:Object.freeze({...common,partialFraction:.5,targetR:1.5}),
  BREAKOUT:Object.freeze({...common,partialFraction:.3,targetR:2}),
});
const fields=Object.freeze(Object.keys(plans.TREND_PULLBACK));
const matches=policy=>Object.entries(plans).every(([name,values])=>fields.every(key=>policy?.strategyPolicies?.[name]?.[key]===values[key]));
function targetConstraint(features,direction,entry,now){
  const reference=require('./structural-references').nearest(features,direction,entry,now);
  return reference?{price:reference.price,knownAt:reference.knownAt,observedAt:now,side:reference.side,source:reference.source,timeframe:reference.timeframe,tests:reference.tests,prominenceAtr:reference.prominenceAtr}:null;
}
module.exports={plans,fields,matches,targetConstraint};
