const {mergePolicy}=require('./policy');
const clamp=x=>Math.max(0,Math.min(100,Number(x)||0));
function volumeEvidence(m){const raw=Number(m.volumeRatio);return {raw,pace:raw,reliable:Number.isFinite(raw),source:'OBSERVED_5M_RAW'};}
function triggerVolume(f){return volumeEvidence(f['5m']);}
function exitPolicy(c){return {mode:'HARD_TARGET',targetR:c.targetR,hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:c.partialAtR>0};}
function checks(op,regime,f,p,now){return require('./scalping').checks(op,regime,f,p,now,triggerVolume(f));}
function qualities(op){return require('./scalping').qualities(op);}
function observed(op,f,market,p,now){
 const m=f['5m'],price=m.close,sign=op.direction==='LONG'?1:-1;
 return {...op,entryReference:price,scoreExpectedRR:(op.referenceTarget-price)*sign/((price-op.stopPrice)*sign),expectedRR:(op.referenceTarget-price)*sign/((price-op.stopPrice)*sign),
  stopDistancePct:Math.abs(price-op.stopPrice)/price*100,volatility:m.atrPct,spreadPct:market.spreadPct,quoteVolume:market.quoteVolume,liquidity:market.liquidityProxy??market.quoteVolume,
  signalStage:'CONFIRMED',confirmation:{mode:'CURRENT_CONDITIONS',conditionValidSince:op.timestamp,confirmationAt:op.timestamp,requiredMs:0,observedAt:m.lastUpdated},
  featuresSnapshot:{...f,volatilityRegime:op.volatilityRegime,originalQualities:{...qualities(op),holdingHorizonHours:op.holdingHorizonHours},exchangeFilters:market.filters||op.featuresSnapshot?.exchangeFilters||[],localSetup:op.localSetup,meanReversionEvidence:op.meanReversionEvidence,breakoutEvidence:op.breakoutEvidence,exitTargetConstraint:op.exitTargetConstraint,exitPolicy:op.exitPolicy,policyFingerprint:p.policyFingerprint},
  revalidation:{at:now,source:'FRESH_PRICE_FROZEN_SEPTEMBER_PLAN'}};
}
function detect(engine,symbol,regime,f,market,rawPolicy,now){
 const p=mergePolicy(rawPolicy),selections=engine.selectorResult(regime,f,p),outcomes=[],opportunities=[];
 if(!require('./strategy-policy-update').readiness(rawPolicy).ready)return {selections:[],outcomes:[{status:'DISABLED',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'}],opportunities:[],detected:[]};
 engine.alphaPending ||= new Map();
 const prior=engine.regimeHistory.get(symbol);if(!prior||prior.name!==regime.name)engine.regimeHistory.set(symbol,{name:regime.name,from:prior?.name||null,at:now});
 for(const selected of selections){
  const key=symbol+':'+selected.strategy,previous=engine.alphaPending.get(key)?.raw;
  if(!selected.eligible){engine.alphaPending.delete(key);engine.intradayObservations?.delete(key);outcomes.push({...selected,status:'DISABLED'});continue;}
  if(previous&&now>=previous.validUntil){engine.alphaPending.delete(key);outcomes.push({...selected,status:'NO_SETUP',reason:'OPPORTUNITY_TTL_REACHED'});continue;}
  const result=previous?{opportunity:previous}:require('./scalping').createSignal(engine,symbol,selected,regime,f,market,p,now),op=result.opportunity;
  const evidence={transition:result.transition,armed:result.armed,expired:result.expired,strategyState:result.strategyState};
  if(!op){outcomes.push({...selected,status:'NO_SETUP',reason:result.reason,...evidence});continue;}
  const valid=checks(op,regime,f,p,now);
  if(!valid.valid){if(!valid.transient){engine.alphaPending.delete(key);if(valid.reasons.includes('BREAKOUT_DIRECT_ENTRY_EXPIRED')){const state=engine.intradayObservations?.get(key);if(state)state.directExpired=true;}}outcomes.push({...selected,status:valid.transient?'WATCHING':'NO_SETUP',reason:valid.reasons.join('; '),viabilityEvidence:valid.viabilityEvidence,...evidence});continue;}
  const raw=observed({...op,volatilityRegime:regime.volatility},f,market,p,now);raw.featuresSnapshot.signalConfirmation=raw.confirmation;raw.featuresSnapshot.viabilityEvidence=valid.viabilityEvidence;
  engine.alphaPending.set(key,{since:raw.timestamp,raw});opportunities.push(raw);
  outcomes.push({...selected,direction:raw.direction,status:'CONFIRMED',reason:'Condiciones originales observadas en 5m.',...evidence});
 }
 return {selections,outcomes,opportunities,detected:[]};
}
function revalidate(op,regime,f,rawPolicy,now=Date.now()){
 if(!require('./strategy-policy-update').readiness(rawPolicy).ready)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'};
 const p=mergePolicy(rawPolicy),result=checks(op,regime,f,p,now);
 if(!op.confirmation?.confirmationAt||op.confirmation.confirmationAt>now||op.confirmation.mode!=='CURRENT_CONDITIONS')result.reasons.push('SETUP_CONFIRMATION_INVALID');
 if(result.reasons.length)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:result.reasons.join('; '),viabilityEvidence:result.viabilityEvidence};
 const market={spreadPct:op.spreadPct,quoteVolume:op.quoteVolume,liquidityProxy:op.liquidity};
 const copy=observed({...op,volatilityRegime:regime.volatility},f,market,p,now);copy.signalStage='EXECUTABLE';copy.featuresSnapshot.signalConfirmation={...copy.confirmation,stage:'EXECUTABLE'};copy.featuresSnapshot.viabilityEvidence=result.viabilityEvidence;
 return {valid:true,opportunity:copy};
}
function restore(record,now=Date.now()){
 const f=record.features||{},setup=f.localSetup,until=record.validUntil==null?NaN:new Date(record.validUntil).getTime(),timestamp=record.detectedAt==null?NaN:new Date(record.detectedAt).getTime();
 if(setup?.strategyRevision!==require('./live-fees').REVISION||setup.entryTimeframe!=='5m'||setup.entryContract!==require('./algorithm-contract').entryPlanConstruction||!record.decisionHistory?.activeInstance||!Number.isFinite(timestamp)||timestamp>now||!Number.isFinite(until)||until<=now)return null;
 // Recover fixed levels and identity, never a price/fill inferred during downtime.
 return {id:record.decisionHistory.activeInstance,dbId:record.id,symbol:record.symbol,settlementAsset:record.settlementAsset,strategy:record.strategy,direction:record.direction,regime:record.regime,regimeConfidence:record.regimeConfidence,
  createdAt:new Date(timestamp).toISOString(),timestamp,validUntil:until,entryReference:Number(record.entryReference),stopPrice:Number(record.stopPrice),invalidationPrice:Number(record.invalidationPrice),targetCandidates:[Number(record.targetPrice)],referenceTarget:Number(record.targetPrice),
  holdingHorizonHours:f.originalQualities?.holdingHorizonHours,policyFingerprint:f.policyFingerprint,
  setupQuality:f.originalQualities?.setupQuality??70,structureQuality:f.originalQualities?.structureQuality??70,momentumQuality:f.originalQualities?.momentumQuality??70,volatilitySuitability:f.originalQualities?.volatilitySuitability??70,
  featuresSnapshot:f,localSetup:setup,meanReversionEvidence:f.meanReversionEvidence,breakoutEvidence:f.breakoutEvidence,exitTargetConstraint:f.exitTargetConstraint,exitPolicy:f.exitPolicy,signalStage:'DETECTED',confirmation:{...f.signalConfirmation,confirmationAt:null},reasons:record.reasons?.items||[],risks:record.risks?.items||[],warnings:record.warnings?.items||[]};
}
function preview(engine,symbol,regime,f,policy){
 const s={...f['5mClosed'],...f['5mClosed']?.local},m=f['5m'],trace=engine.pullbackTrace.states.get(symbol),selections=engine.selectorResult(regime,f,policy);
 let proximity=0;
 for(const item of selections.filter(x=>x.eligible)){
  if(item.strategy==='TREND_PULLBACK')proximity=Math.max(proximity,clamp((1-Math.min(1,Math.abs(s.close-s.ema20)/s.atr))*45+(trace?.pullbackStartedAt?30:0)+((item.direction==='LONG'?s.higherLow:s.lowerHigh)?25:0)));
  if(item.strategy==='BREAKOUT'){
   const box=require('./intraday-setup').operating(f)||s;
   const edge=item.direction==='LONG'?box.rangeHigh:item.direction==='SHORT'?box.rangeLow:Math.abs(m.close-box.rangeHigh)<Math.abs(m.close-box.rangeLow)?box.rangeHigh:box.rangeLow,distance=Math.abs(m.close-edge)/Math.max(m.atr,1e-12);
   proximity=Math.max(proximity,clamp(60*(1-Math.min(1,distance))+20*Math.max(0,1-box.compression/2)+Math.min(20,Number(m.volumePaceNormalized||0)*10)));
  }
  if(item.strategy==='MEAN_REVERSION'){
   const range=require('./scalping').reversionRange(f),span=range.rangeHigh-range.rangeLow,location=(m.close-range.rangeLow)/span;
   const edgeDistance=Math.min(Math.abs(location),Math.abs(1-location));
   proximity=Math.max(proximity,clamp(80*(1-Math.min(1,edgeDistance/.5))+Math.min(20,Math.abs(m.rsi-50))));
  }
 }
 return {selections,proximity};
}
module.exports={detect,revalidate,restore,volumeEvidence,triggerVolume,exitPolicy,qualities,preview};
