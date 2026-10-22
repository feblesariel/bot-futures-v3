// Defaults for new/adopted strategies. Existing positions keep their snapshots.
// Initial experimental profiles, not fitted to historical PAPER results.
const common={partialAtR:.75,partialFraction:.35,remainingFraction:.65,targetR:1.25,breakEvenEnabled:true,breakEvenAtR:.75,breakEvenStopR:0,breakEvenAfterPartial:true,trailingAtR:0,strictHoldingLimit:true,timeStopEnabled:true,maxHoldingMinutes:180};
const plans=Object.freeze({
 TREND_PULLBACK:Object.freeze({...common}),
 MEAN_REVERSION:Object.freeze({...common,partialAtR:.60,partialFraction:.50,remainingFraction:.50,targetR:1.10,breakEvenAtR:.60,maxHoldingMinutes:60}),
 BREAKOUT:Object.freeze({...common,partialAtR:1,partialFraction:.30,remainingFraction:.70,targetR:1.75,breakEvenAtR:1,maxHoldingMinutes:120}),
});
const fields=Object.freeze(Object.keys(plans.TREND_PULLBACK));
function issues(c={}){
 const errors=[];
 for(const k of ['partialAtR','partialFraction','remainingFraction','targetR','breakEvenAtR','breakEvenStopR'])if(typeof c[k]!=='number'||!Number.isFinite(c[k]))errors.push(k+': FINITE_NUMBER_REQUIRED');
 if(!(c.partialAtR>0&&c.targetR>c.partialAtR))errors.push('targetR: MUST_EXCEED_PARTIAL');
 if(!(c.partialFraction>0&&c.partialFraction<1&&c.remainingFraction>0&&c.remainingFraction<1)||Math.abs(c.partialFraction+c.remainingFraction-1)>1e-10)errors.push('remainingFraction: PERCENTAGES_MUST_SUM_100');
 if(typeof c.breakEvenEnabled!=='boolean'||c.breakEvenAfterPartial!==true)errors.push('breakEvenAfterPartial: CONFIRMED_PARTIAL_REQUIRED');
 if(!(c.breakEvenAtR>=c.partialAtR&&c.breakEvenAtR<c.targetR&&c.breakEvenStopR>=0&&c.breakEvenStopR<c.breakEvenAtR))errors.push('breakEvenAtR: INVALID_PROTECTION_LEVEL');
 // Missing flag is the historical enabled contract. Saved new policies carry
 // an explicit boolean, and retain a valid duration even while disabled.
 if(c.trailingAtR!==0||c.strictHoldingLimit!==true||typeof c.maxHoldingMinutes!=='number'||!Number.isFinite(c.maxHoldingMinutes)||c.maxHoldingMinutes<=0||
   (c.timeStopEnabled!==undefined&&typeof c.timeStopEnabled!=='boolean'))errors.push('exit: UNSUPPORTED_MANAGEMENT_CONTRACT');
 return errors;
}
const matches=policy=>Object.keys(plans).every(name=>issues(policy?.strategyPolicies?.[name]).length===0);
module.exports={plans,fields,issues,matches};
