// Internal objective selection for ONE Trend Pullback strategy/configuration.
// A failed first reference is never skipped in search of a better financial R.
const refs=require('./structural-references');
const VERSION='RETURN_FIRST_INDEPENDENT_CONTINUATION_V1';
const RETURN='PRIOR_EXTREME',CONTINUATION='CORROBORATED_CONTINUATION';
const sign=op=>op.direction==='LONG'?1:-1;
const epsilon=(...prices)=>Number.EPSILON*Math.max(Number.MIN_VALUE,...prices.map(price=>Math.abs(price)))*16;
const selection=op=>op.targetSelection||op.featuresSnapshot?.targetSelection||op.features?.targetSelection;
const isContinuation=op=>op.strategy==='TREND_PULLBACK'&&selection(op)?.basis===CONTINUATION;
const evidence=op=>op.setupEvidence||op.featuresSnapshot?.setupEvidence;
function validReference(r,now){
 return r?.source===refs.CONTINUATION_VERSION&&Object.hasOwn(refs.durations,r.timeframe)&&
   ['RESISTANCE','SUPPORT'].includes(r.side)&&[r.price,r.pivotAt,r.knownAt,r.atrAtConfirmation,r.prominenceAtr,r.tests].every(Number.isFinite)&&
   r.price>0&&r.atrAtConfirmation>0&&r.pivotAt<r.knownAt&&r.knownAt<=now&&r.prominenceAtr>=.5&&(r.tests>=2||r.prominenceAtr>=1.5)&&
   (r.brokenAt==null||Number.isFinite(r.brokenAt)&&r.brokenAt>r.knownAt&&r.brokenAt<=now);
}
function frozenProof(op,target,now,tick){
 const choice=selection(op),e=evidence(op),r=choice?.reference,q=sign(op);
 return choice?.version===VERSION&&validReference(r,now)&&!r.brokenAt&&r.timeframe!=='5m'&&Number.isFinite(choice.selectedAt)&&choice.selectedAt<=now&&
  r.knownAt<e?.peakAt&&r.knownAt<choice.selectedAt&&q*(target-e.peak)>0&&q*(r.price-target)>=-epsilon(r.price,target)&&Math.abs(target-r.price)<=tick+epsilon(r.price,target);
}
function context(f,now){
 const references=[],closedAt={};
 for(const [tf,duration]of Object.entries(refs.durations)){
  const frame=f?.[tf==='5m'?'5mClosed':tf],structure=frame?.continuationStructure;
  if(structure?.version!==refs.CONTINUATION_VERSION||structure.timeframe!==tf||structure.valid!==true||
    !Number.isFinite(structure.lastClosedAt)||structure.lastClosedAt>now||now-structure.lastClosedAt>=duration||
    !Array.isArray(structure.references))return {valid:false,reason:'PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE',timeframe:tf};
  // Missing proof is not interpreted as an empty, unobstructed market.
  if(structure.references.some(r=>r.timeframe!==tf||!validReference(r,now)))return {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_INVALID',timeframe:tf};
  references.push(...structure.references);closedAt[tf]=structure.lastClosedAt;
 }
 return {valid:true,references,closedAt};
}
function ordered(op,references,entry){
 const q=sign(op);
 return references.filter(r=>q*(r.price-entry)>0)
   .sort((a,b)=>q*(a.price-b.price)||refs.durations[a.timeframe]-refs.durations[b.timeframe]||a.knownAt-b.knownAt);
}
function peakObstacle(op,references){
 const e=evidence(op);
 return references.find(r=>Math.abs(r.price-e.peak)<=.2*r.atrAtConfirmation);
}
function assessment(result){
 return {accepted:result.accepted,reason:result.reason||'APPROVED',netGainLossRatio:result.evidence?.netOutcomes?.netGainLossRatio??null,
  projectedEntry:result.evidence?.expectedEntryPrice??null,target:result.evidence?.targetPrice??null};
}
function attach(op,choice,target=op.referenceTarget??op.targetCandidates[0],constraint=op.exitTargetConstraint){
 return {...op,targetSelection:choice,referenceTarget:target,targetCandidates:[target],
  expectedRR:sign(op)*(target-op.entryReference)/(sign(op)*(op.entryReference-op.stopPrice)),exitTargetConstraint:constraint,
  featuresSnapshot:{...op.featuresSnapshot,targetSelection:choice,exitTargetConstraint:constraint}};
}
function protection(op,economic,p,exchange={}){
 if(!isContinuation(op))return p.strategyModel===require('./scalping').MODEL&&op.strategy==='TREND_PULLBACK'&&sign(op)*(economic?.targetPrice-evidence(op)?.peak)>epsilon(economic?.targetPrice,evidence(op)?.peak)?
  {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_INVALID'}:{valid:true};
 const e=evidence(op),q=sign(op),rules=p.strategyPolicies?.TREND_PULLBACK,plan=economic?.exitPlan;
 const entry=economic?.expectedEntryPrice,unit=q*(entry-op.stopPrice);
 const tick=Number(exchange.tick||exchange.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize||op.featuresSnapshot?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize||selection(op)?.tickSize)||0;
 if(!frozenProof(op,economic?.targetPrice,economic?.at,tick))return {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_INVALID'};
 const noise=Math.max(2*tick,entry*Number(op.spreadPct)/100);
 const partial=plan?.partialPrice,be=plan?.costAdjustedBreakEvenPrice;
 const trigger=entry+q*unit*Number(rules?.breakEvenAtR),target=economic?.targetPrice;
 const valid=rules?.breakEvenEnabled===true&&rules.breakEvenAfterPartial===true&&
  [e?.peak,entry,unit,partial,be,trigger,target,noise].every(Number.isFinite)&&unit>0&&noise>=0&&
  q*(e.peak-partial)>noise&&q*(e.peak-trigger)>noise&&q*(e.peak-be)>noise&&q*(trigger-be)>noise&&q*(target-e.peak)>noise;
 return {valid,reason:valid?null:'PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED',previousExtreme:e?.peak,
  partialPrice:partial,protectionTrigger:trigger,protectedStop:be,noise,entry,target};
}
function choose(op,f,market,p,now){
 const mode=market.mode==='LIVE'?'LIVE':'PAPER',fees=require('./live-fees');
 // A unit/fraction estimate chooses the objective; actual quantities, fills,
 // costs, Score and Risk are independently checked by normal final admission.
 const a=fees.economicViability(op,p,{mode,now});
 const base={version:VERSION,basis:RETURN,selectedAt:op.timestamp,tickSize:market.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize??null,returnAssessment:assessment(a)};
 if(a.accepted)return attach(op,{...base,status:'SELECTED'});
 const reject=(reason,extra={})=>attach(op,{...base,status:'NO_ADMISSIBLE_TARGET',continuationAssessment:{accepted:false,reason,...extra}});
 // Invalid cost evidence cannot be repaired by offering a different target.
 if(!['ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','ECONOMIC_TARGET_ALREADY_REACHED','NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR'].includes(a.reason))
  return reject('PULLBACK_RETURN_EVIDENCE_INVALID');
 const ctx=context(f,now);if(!ctx.valid)return reject(ctx.reason,{timeframe:ctx.timeframe});
 const e=evidence(op),q=sign(op),blocker=peakObstacle(op,ctx.references);
 if(blocker)return reject('PULLBACK_PRIOR_EXTREME_CORROBORATED',{obstacle:blocker});
 const ahead=ordered(op,ctx.references,op.entryReference),first=ahead[0];
 if(!first)return reject('PULLBACK_CONTINUATION_REFERENCE_MISSING');
 if(q*(first.price-e.peak)<=0)return reject('PULLBACK_CONTINUATION_OBSTRUCTED',{obstacle:first});
 // The first price zone is authoritative. A later/farther zone is never tried
 // if the first lacks independent proof, exceeds the exit cap or fails net R.
 const reference=ahead.find(r=>r.price===first.price&&r.side===(q>0?'RESISTANCE':'SUPPORT')&&!r.brokenAt&&r.timeframe!=='5m'&&r.knownAt<e.peakAt);
 if(!reference)return reject('PULLBACK_CONTINUATION_NOT_INDEPENDENT',{obstacle:first});
 if(q*(reference.price-op.entryReference)>q*(op.entryReference-op.stopPrice)*p.strategyPolicies.TREND_PULLBACK.targetR)
  return reject('PULLBACK_CONTINUATION_BEYOND_EXIT_CAP',{reference});
 const legacy=refs.nearest(f,op.direction,op.entryReference,now);
 if(legacy&&q*(reference.price-legacy.price)>0)return reject('PULLBACK_CONTINUATION_OBSTRUCTED',{obstacle:legacy});
 const choice={...base,basis:CONTINUATION,status:'SELECTED',reference:{...reference},contexts:ctx.closedAt};
 const candidate=attach(op,choice,reference.price,{price:reference.price,knownAt:reference.knownAt,observedAt:now});
 const b=fees.economicViability(candidate,p,{mode,now});
 if(!b.accepted)return reject(b.reason,{...assessment(b),reference});
 return attach(candidate,{...choice,continuationAssessment:assessment(b)});
}
function revalidate(op,f,p,now){
 if(!isContinuation(op))return op.strategy==='TREND_PULLBACK'&&sign(op)*((op.referenceTarget??op.targetCandidates?.[0])-evidence(op)?.peak)>epsilon(op.referenceTarget??op.targetCandidates?.[0],evidence(op)?.peak)?
  {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_INVALID'}:{valid:true};
 const choice=selection(op),r=choice.reference,q=sign(op),target=op.referenceTarget??op.targetCandidates?.[0];
 const tick=Number(op.featuresSnapshot?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize||choice.tickSize)||0;
 if(!frozenProof(op,target,now,tick))
  return {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_INVALID'};
 const ctx=context(f,now);if(!ctx.valid)return ctx;
 const matching=ctx.references.find(current=>!current.brokenAt&&current.timeframe===r.timeframe&&current.side===r.side&&current.price===r.price&&current.knownAt>=r.knownAt);
 if(!matching)return {valid:false,reason:'PULLBACK_OBJECTIVE_REFERENCE_LOST'};
 const blocker=peakObstacle(op,ctx.references);
 if(blocker)return {valid:false,reason:'PULLBACK_PRIOR_EXTREME_CORROBORATED',obstacle:blocker};
 const first=ordered(op,ctx.references,f['5m'].close).find(current=>q*(target-current.price)>epsilon(target,current.price));
 if(first)return {valid:false,reason:'PULLBACK_CONTINUATION_OBSTRUCTED',obstacle:first};
 // Existing 5m/15m references remain authoritative, including legacy turns.
 const legacy=refs.nearest(f,op.direction,f['5m'].close,now);
 if(legacy&&q*(target-legacy.price)>0)return {valid:false,reason:'PULLBACK_CONTINUATION_OBSTRUCTED',obstacle:legacy};
 return {valid:true};
}
module.exports={VERSION,RETURN,CONTINUATION,choose,revalidate,protection,isContinuation,selection,context};
