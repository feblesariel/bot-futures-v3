const {mergePolicy}=require('./policy');
const clamp=x=>Math.max(0,Math.min(100,Number(x)||0));
function strategyTelemetry(op,f,volume,now){
 const m=f['5m'],s=f['15m'];
 return {observedAt:now,sourceTimeframe:'5m/15m',featureObservedAt:m.observedAt??null,structureObservedAt:s.observedAt??null,
  freshnessMs:Number.isFinite(m.observedAt)?now-m.observedAt:null,EMA20Slope5m:m.ema20Slope??null,
  distanceEMA20_5m:m.atr>0?(m.close-m.ema20)/m.atr:null,volumePace:volume.pace,
  knownCurrent5mRangeAtr:require('./micro-entry').knownRange(f),hlLhMarginAtr15m:(op.direction==='LONG'?s.higherLowMarginAtr:s.lowerHighMarginAtr)??null};
}
function volumeEvidence(m,c,now){
 const fraction=Math.max(0,Math.min(1,(now-m.openTime)/300000)),raw=Number(m.volumeRatioRaw??m.volumeRatio);
 const reliable=fraction>=1||(now-m.openTime)/1000>=Number(c.minVolumePaceElapsedSeconds??60);
 return {raw,elapsedFraction:fraction,reliable,pace:reliable?(fraction>=1?raw:raw/Math.max(fraction,.01)):null};
}
function triggerVolume(f,c,now){
 const signal=f['5m'],current=volumeEvidence(signal,c,now);
 return current.reliable?{...current,source:signal===f['5mClosed']?'LAST_CLOSED_5M':'CURRENT_5M'}:f['5mClosed']?{...volumeEvidence(f['5mClosed'],c,now),source:'LAST_CLOSED_5M'}:{...current,source:'CURRENT_5M'};
}
function exitPolicy(c,strategy){
 if(strategy==='MEAN_REVERSION')return {mode:'HARD_TARGET',targetR:null,targetMethod:'FIRST_SIGNIFICANT_REFERENCE_OR_RANGE_MIDPOINT',hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:false};
 return {mode:'HARD_TARGET',targetR:Number(c.targetR),hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:false};
}
function recoveryExpired(trace,c,now){
 if(c.recoveryFreshnessMinutes==null)return false;
 const at=Number(trace?.recoveryEventAt??trace?.alphaRecoveryEvent?.at??trace?.priceRecoveryEvent?.at);
 return !Number.isFinite(at)||at<=0||at>now||now-at>Number(c.recoveryFreshnessMinutes)*60000;
}
function checks(op,regime,f,rawPolicy,now,entryRevalidation=false){
 const policy=mergePolicy(rawPolicy),c=policy.strategyPolicies[op.strategy];
 const status=require('./strategy-policy-update').readiness(rawPolicy);
 if(!status.ready)return {valid:false,reasons:[status.code]};
 return require('./scalping').checks(op,regime,f,policy,now,triggerVolume(f,c,now),entryRevalidation?'FINAL_REVALIDATION':'DETECTION_REVALIDATION');
}
function qualities(op,f,regime,c,now){return require('./scalping').qualities(op,f,regime,c,now,triggerVolume(f,c,now));}
function rawSignal(engine,symbol,selected,regime,f,market,policy,now){return require('./scalping').createSignal(engine,symbol,selected,regime,f,market,policy,now);}
function detect(engine,symbol,regime,f,market,rawPolicy,now){
 const policy=mergePolicy(rawPolicy);
 if(!require('./strategy-policy-update').readiness(rawPolicy).ready)return {selections:[],outcomes:[{status:'DISABLED',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'}],opportunities:[],detected:[]};
 const selections=engine.selectorResult(regime,f,policy),outcomes=[],opportunities=[],detected=[];
 engine.alphaPending ||= new Map();
 const prior=engine.regimeHistory.get(symbol);if(!prior||prior.name!==regime.name)engine.regimeHistory.set(symbol,{name:regime.name,from:prior?.name||null,at:now});
 for(const selected of selections){
  const key=`${symbol}:${selected.strategy}`,previous=engine.alphaPending.get(key);
  if(previous&&now>=previous.raw.validUntil){engine.alphaPending.delete(key);outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:'OPPORTUNITY_TTL_REACHED'});continue;}
  const ctx=previous?require('./scalping').context(f,policy,previous.raw.direction,previous.raw.strategy==='BREAKOUT'?previous.raw.breakoutEvidence:undefined):null;
  const waitingExpansion=previous&&selected.strategy!=='MEAN_REVERSION'&&policy.strategyPolicies[selected.strategy].enabled&&['UNCERTAIN','RANGE'].includes(regime.name)&&!ctx.stronglyOpposed&&!ctx.macroOpposed&&!(selected.strategy==='TREND_PULLBACK'&&ctx.localOpposed);
  const waitingData=previous&&policy.strategyPolicies[selected.strategy].enabled&&ctx.code==='LOCAL_CONTEXT_INCOMPLETE';
  if(!selected.eligible&&!waitingExpansion&&!waitingData){
   engine.alphaPending.delete(key);if(selected.strategy==='TREND_PULLBACK')engine.pullbackTrace.states.delete(symbol);
   if(selected.strategy==='MEAN_REVERSION'&&policy.strategyPolicies.MEAN_REVERSION.enabled&&Number.isFinite(f['5m']?.rsi)){
    const state=engine.context(symbol),c=policy.strategyPolicies.MEAN_REVERSION;
    if(state.candidate)state.invalidate('REGIME_INCOMPATIBLE');
    // Observing an RSI crossing is not range eligibility or permission to arm.
    // Avoid requiring that two independent events occur on the same tick.
    state.evaluate({rsi:f['5m'].rsi,triggerAllowed:false},{...c,maxExtremeTimeMs:c.extremeValidityMinutes*60000,allowLong:false,allowShort:false},now);
   }
   outcomes.push({...selected,status:'DISABLED'});continue;
  }
  const c=policy.strategyPolicies[selected.strategy],signalFeatures=f;
  if(!signalFeatures['5m']){outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:'Falta vela 5m cerrada'});continue;}
  const beforeCandidate=selected.strategy==='MEAN_REVERSION'?{...engine.contexts.get(symbol)?.candidate}:null;
  const result=previous&&now<previous.raw.validUntil?{opportunity:previous.raw}:rawSignal(engine,symbol,selected,regime,signalFeatures,market,policy,now,previous),op=result.opportunity;
  const observation=()=>{
   const candidate=engine.contexts.get(symbol)?.candidate;
   return {transition:result.transition,armed:result.armed,expired:result.expired,strategyState:result.strategyState,
    ...(selected.strategy==='MEAN_REVERSION'&&beforeCandidate?.candidateId&&candidate?.candidateId===beforeCandidate.candidateId&&candidate.extremeValue!==beforeCandidate.extremeValue?{extremeUpdated:{...candidate,extremePrice:signalFeatures['5m'].close}}:{})};
  };
  if(!op){engine.alphaPending.delete(key);outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:result.reason,constructionState:result.constructionState,entryWindow:result.entryWindow,setupTrace:result.setupTrace,...observation()});continue;}
  // Cost inputs may change while a thesis waits or after restart. Reuse the
  // existing market observation; never turn missing values into zero costs.
  Object.assign(op,{spreadPct:market.spreadPct,quoteVolume:market.quoteVolume,liquidity:market.liquidityProxy??market.quoteVolume,volatility:signalFeatures['5m'].atrPct});
  if(previous&&op.strategy==='MEAN_REVERSION'){
   const state=engine.context(symbol),candidate=state.candidate,sign=op.direction==='LONG'?1:-1;
   if(candidate&&(signalFeatures['5m'].rsi-candidate.extremeValue)*sign<0){candidate.extremeValue=signalFeatures['5m'].rsi;candidate.extremeUpdatedAt=now;candidate.extremePrice=signalFeatures['5m'].close;op.meanReversionEvidence={...op.meanReversionEvidence,extremeRsi:candidate.extremeValue,extremePrice:candidate.extremePrice,extremeUpdatedAt:now};}
   if(candidate){candidate.currentRequiredTrail=state.trail(candidate.extremeValue,candidate.direction,c);candidate.currentDynamicLevel=state.dynamicLevel(candidate.extremeValue,candidate.direction,c);op.meanReversionEvidence.trail=candidate.currentRequiredTrail;}
  }
  const valid=checks(op,regime,signalFeatures,policy,now);
  const strategyObservation=observation();
  if(!valid.valid||now>=op.validUntil){
   if(now<op.validUntil&&require('./opportunity-lifecycle').localTransient(valid.reasons,op)){
    // Admission is blocked, not the frozen thesis. No certificate may authorize
    // execution while these gates fail. Preserve its causal clock and levels.
    op.signalStage='DETECTED';op.confirmation={mode:'CLOSED_1M_STRUCTURE',conditionValidSince:previous?.since??op.timestamp,...op.confirmation,confirmationAt:null};
    op.microEntry=require('./micro-entry').advance(op,signalFeatures,policy,now);op.microEntry.ready=false;
    op.featuresSnapshot={...op.featuresSnapshot,...signalFeatures,localSetup:op.localSetup,setupTrace:op.setupTrace,breakoutEvidence:op.breakoutEvidence,meanReversionEvidence:op.meanReversionEvidence,microEntry:op.microEntry,signalConfirmation:op.confirmation,viabilityEvidence:valid.viabilityEvidence};
    op.admissionBlocked=true;op.admissionBlockers=[...valid.reasons];engine.alphaPending.set(key,{since:previous?.since??op.timestamp,raw:op});detected.push(op);
    outcomes.push({strategy:op.strategy,direction:op.direction,eligible:true,status:'WATCHING',reason:valid.reasons.join('; '),viabilityEvidence:valid.viabilityEvidence,...strategyObservation});continue;
   }
   engine.alphaPending.delete(key);
   if(op.strategy==='MEAN_REVERSION'){
    engine.context(symbol).invalidate('MR_SETUP_INVALIDATED');
    if(strategyObservation.strategyState)strategyObservation.strategyState={...strategyObservation.strategyState,status:engine.context(symbol).status,candidateResetReason:'MR_SETUP_INVALIDATED'};
   }
   outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:now>=op.validUntil?'OPPORTUNITY_TTL_REACHED':valid.reasons.join('; '),setupTrace:op.setupTrace,viabilityEvidence:valid.viabilityEvidence,...strategyObservation});continue;
  }
  const same=previous&&now<previous.raw.validUntil&&previous.raw.direction===op.direction&&previous.raw.breakoutEvidence?.level===op.breakoutEvidence?.level;
  const since=same&&previous.since!=null?previous.since:now,raw={...op,dbId:same?previous.raw.dbId:undefined,id:same?previous.raw.id:op.id,createdAt:same?previous.raw.createdAt:op.createdAt,validUntil:same?previous.raw.validUntil:op.validUntil};
  if(valid.viabilityEvidence&&raw.meanReversionEvidence)raw.meanReversionEvidence={...raw.meanReversionEvidence,rangePosition:valid.viabilityEvidence.setup.rangePosition,currentRangeObservedAt:now};
  raw.microEntry=require('./micro-entry').advance(raw,signalFeatures,policy,now);
  raw.admissionBlocked=false;
  raw.admissionBlockers=[];
  const confirmed=raw.microEntry.ready===true;
  raw.policyFingerprint=policy.policyFingerprint;raw.signalStage=confirmed?'CONFIRMED':'DETECTED';
  raw.confirmation={mode:'CLOSED_1M_STRUCTURE',conditionValidSince:since,confirmationAt:confirmed?(same&&previous.raw.confirmation?.confirmationAt||now):null,requiredMs:0,candleClosedAt:raw.microEntry.candle?.closeTime??null};
  if(!confirmed)detected.push(raw);
  if(raw.setupTrace){raw.setupTrace.stage='RECOVERY_CONFIRMED';raw.setupTrace.confirmationAt=raw.confirmation.confirmationAt;}
  const telemetry=strategyTelemetry(raw,signalFeatures,valid.volume,now),oldStages=raw.featuresSnapshot?.telemetryStages||{};
  raw.featuresSnapshot={...signalFeatures,microEntry:raw.microEntry,strategyTelemetry:telemetry,telemetryStages:{detection:oldStages.detection||telemetry,...(confirmed?{confirmation:telemetry}:oldStages.confirmation?{confirmation:oldStages.confirmation}:{})},exchangeFilters:market.filters||[],'5m':{...signalFeatures['5m'],volumePaceNormalized:valid.volume.pace,volumePaceReliable:valid.volume.reliable,volumePaceSource:valid.volume.source},policyFingerprint:policy.policyFingerprint,setupTrace:raw.setupTrace,signalConfirmation:{...raw.confirmation,stage:raw.signalStage},breakoutEvidence:raw.breakoutEvidence,meanReversionEvidence:raw.meanReversionEvidence,exitPolicy:raw.exitPolicy,...(valid.viabilityEvidence?{viabilityEvidence:valid.viabilityEvidence}: {})};
  Object.assign(raw,policy.dynamicScoreEnabled===false?{setupQuality:70,structureQuality:70,momentumQuality:70,volumeQuality:70,volatilitySuitability:70}:qualities(raw,signalFeatures,regime,{...c,useRelativeAtr:policy.useRelativeAtr},now));
  if(raw.localSetup)raw.featuresSnapshot.localSetup=raw.localSetup;
  raw.reasons=entryReasons(raw,signalFeatures,valid.volume);
  raw.regimeTransition={...engine.regimeHistory.get(symbol),minutesSinceChange:(now-engine.regimeHistory.get(symbol).at)/60000};
  engine.alphaPending.set(key,{since,raw});outcomes.push({strategy:raw.strategy,direction:raw.direction,status:confirmed?'CONFIRMED':'DETECTED',reason:confirmed?'Confirmación completa':'Esperando persistencia de las condiciones',setupTrace:raw.setupTrace,...strategyObservation});
  if(confirmed)opportunities.push(raw);
 }
 return {selections,outcomes,opportunities,detected};
}
function entryReasons(op,f,volume){return ['Setup local 5m/1m validado; 1h/4h como contexto.',`Estructura ${op.localSetup?.structureSource||op.featuresSnapshot?.localSetup?.structureSource}; participación ${Number(volume.pace||0).toFixed(2)}x.`];}
function revalidate(op,regime,f,policy,now=Date.now()){
 if(!require('./strategy-policy-update').readiness(policy).ready)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'};
 regime=require('./scalping').regimeForOpportunity(regime,f,policy,op);
 // Entry uses the current 5m execution reference against unchanged hydrated 15m indicators.
 const result=checks(op,regime,f,policy,now,true);
 const micro=require('./micro-entry').validate(op,f,policy,now);
 if(!micro.valid)result.reasons.push(micro.reason);
 if(op.confirmation?.mode==='CANDLE_CLOSE'&&!(op.confirmation.candleClosedAt<=now))result.reasons.push('La vela de confirmación actual no cerró');
 if(!op.confirmation?.confirmationAt||op.signalStage==='DETECTED')result.reasons.push('Señal aún no confirmada');
 if(now>=op.validUntil)result.reasons.push('Señal vencida');
 if(result.reasons.length)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:result.reasons.join('; '),viabilityEvidence:result.viabilityEvidence};
 const telemetry=strategyTelemetry(op,f,result.volume,now);
 const copy={...op,microEntry:micro.state,entryReference:f['5m'].close,regimeConfidence:op.strategy==='MEAN_REVERSION'&&regime.rangeContext?.valid?regime.rangeContext.quality:regime.regimeQuality??regime.confidence,volatility:f['5m'].atrPct,stopDistancePct:Math.abs(f['5m'].close-op.stopPrice)/f['5m'].close*100,expectedRR:(op.targetCandidates[0]-f['5m'].close)*(op.direction==='LONG'?1:-1)/Math.abs(f['5m'].close-op.stopPrice),scoreExpectedRR:result.rr,signalStage:'EXECUTABLE',featuresSnapshot:{...f,microEntry:micro.state,strategyTelemetry:telemetry,telemetryStages:{...op.featuresSnapshot?.telemetryStages,final:telemetry},exchangeFilters:op.featuresSnapshot?.exchangeFilters||[],policyFingerprint:op.policyFingerprint,setupTrace:op.setupTrace,signalConfirmation:{...op.confirmation,stage:'EXECUTABLE'},breakoutEvidence:op.breakoutEvidence,meanReversionEvidence:op.meanReversionEvidence,exitPolicy:op.exitPolicy},revalidation:{at:now,volume:result.volume,rr:result.rr}};
 if(result.viabilityEvidence){
  copy.featuresSnapshot.viabilityEvidence=result.viabilityEvidence;copy.revalidation.viabilityEvidence=result.viabilityEvidence;
  if(copy.meanReversionEvidence){copy.meanReversionEvidence={...copy.meanReversionEvidence,rangePosition:result.viabilityEvidence.setup.rangePosition,currentRangeObservedAt:now};copy.featuresSnapshot.meanReversionEvidence=copy.meanReversionEvidence;}
 }
 Object.assign(copy,policy.dynamicScoreEnabled===false?{setupQuality:70,structureQuality:70,momentumQuality:70,volumeQuality:70,volatilitySuitability:70}:qualities(copy,f,regime,{...mergePolicy(policy).strategyPolicies[op.strategy],useRelativeAtr:policy.useRelativeAtr},now));
 if(op.localSetup||op.featuresSnapshot?.localSetup)copy.featuresSnapshot.localSetup=op.localSetup||op.featuresSnapshot.localSetup;
 copy.reasons=entryReasons(copy,f,result.volume);
 return {valid:true,opportunity:copy};
}
function preview(engine,symbol,regime,f,policy){
 const s={...f['5mClosed'],...f['5mClosed']?.local},m=f['5m'],trace=engine.pullbackTrace.states.get(symbol),selections=engine.selectorResult(regime,f,policy);
 let proximity=0;
 for(const item of selections.filter(x=>x.eligible)){
  if(item.strategy==='TREND_PULLBACK')proximity=Math.max(proximity,clamp((1-Math.min(1,Math.abs(s.close-s.ema20)/s.atr))*45+(trace?.pullbackStartedAt?30:0)+((item.direction==='LONG'?s.higherLow:s.lowerHigh)?25:0)));
  if(item.strategy==='BREAKOUT'){
   const edge=item.direction==='LONG'?s.rangeHigh:s.rangeLow,distance=Math.abs(m.close-edge)/Math.max(m.atr,1e-12);
   proximity=Math.max(proximity,clamp(60*(1-Math.min(1,distance))+20*Math.max(0,1-s.compression/2)+Math.min(20,Number(m.volumePaceNormalized||0)*10)));
  }
  if(item.strategy==='MEAN_REVERSION'){
   const range=require('./scalping').reversionRange(f),span=range.rangeHigh-range.rangeLow,location=(m.close-range.rangeLow)/span;
   const edgeDistance=Math.min(Math.abs(location),Math.abs(1-location));
   proximity=Math.max(proximity,clamp(80*(1-Math.min(1,edgeDistance/.5))+Math.min(20,Math.abs(m.rsi-50))));
  }
 }
 return {selections,proximity};
}
module.exports={detect,revalidate,volumeEvidence,triggerVolume,exitPolicy,qualities,preview,recoveryExpired};
