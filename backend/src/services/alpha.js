// Frozen causal evidence with strict current-condition revalidation.
const {mergePolicy}=require('./policy');
const {MODEL,SOURCE_COMMIT,qualities}=require('./scalping');
const conditions=require('./strategy-conditions');
const opportunityTime=require('./opportunity-time');
const methods={MEAN_REVERSION:'meanReversion',TREND_PULLBACK:'trendPullback',BREAKOUT:'breakout'};
const exitPolicy=c=>({mode:'HARD_TARGET',targetR:c.targetR,hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:c.partialAtR>0});
function observed(op,f,market,p,now){
 const price=Number(f['5m'].close),sign=op.direction==='LONG'?1:-1,since=opportunityTime.confirmationStart(op);
 return {...op,...conditions.qualities(op,f),volatility:Number(f['5m'].atrPct),entryReference:price,referenceTarget:op.referenceTarget??op.targetCandidates[0],
  confirmation:{mode:'CURRENT_CONDITIONS',conditionValidSince:since,confirmationAt:since,requiredMs:0,observedAt:f['5m'].lastUpdated},signalStage:'CONFIRMED',
  spreadPct:market.spreadPct,quoteVolume:market.quoteVolume,liquidity:market.liquidityProxy??market.quoteVolume,
  expectedRR:((op.referenceTarget??op.targetCandidates[0])-price)*sign/((price-op.stopPrice)*sign),
  featuresSnapshot:{...op.featuresSnapshot,...f,policyFingerprint:p.policyFingerprint,localSetup:op.localSetup,exitPolicy:op.exitPolicy}};
}
function checks(op,regime,f,p,now){
 const reasons=[],m=f?.['5m'],sign=op.direction==='LONG'?1:-1;
 if(!m||!Number.isFinite(m.close)||!Number.isFinite(m.lastUpdated)||now<m.lastUpdated||now-m.lastUpdated>60000)reasons.push('FEATURES_INCOMPLETE');
 if(!Number.isFinite(op.timestamp)||op.timestamp>now||!Number.isFinite(opportunityTime.confirmationStart(op))||opportunityTime.confirmationStart(op)>now||!Number.isFinite(op.validUntil)||now>=op.validUntil)reasons.push('OPPORTUNITY_TTL_REACHED');
 if(op.localSetup?.model!==MODEL||op.localSetup?.strategyRevision!==p.strategyRevision||op.localSetup?.entryContract!==require('./algorithm-contract').entryPlanConstruction)reasons.push('STRATEGY_POLICY_UPDATE_REQUIRED');
 const selected=new (require('./selector'))().select({regime,features:f,policy:p}).find(x=>x.strategy===op.strategy);
 if(regime?.name!==op.regime||!selected?.eligible||selected.direction&&selected.direction!==op.direction)reasons.push('REGIME_NO_LONGER_ELIGIBLE');
 if(!Number.isFinite(op.stopPrice)||!Number.isFinite(op.referenceTarget)||(m?.close-op.stopPrice)*sign<=0)reasons.push('STRATEGIC_PLAN_INVALID');
 if(op.strategy==='MEAN_REVERSION'){
   const e=op.meanReversionEvidence||op.featuresSnapshot?.meanReversionEvidence;
   if(!e||e.direction!==op.direction||!e.candidateId||!Number.isFinite(e.extremeRsi)||!Number.isFinite(e.requiredTrail)||e.requiredTrail<=0||!Number.isFinite(e.signalAt)||e.signalAt>now)
     reasons.push('RSI_RECOVERY_EVIDENCE_MISSING');
   else if(!Number.isFinite(m?.rsi)||m.rsi<0||m.rsi>100)reasons.push('FEATURES_INCOMPLETE');
   else if(!require('./rsi-state').recoveryReached(m.rsi,e.extremeRsi,e.requiredTrail,op.direction))reasons.push('RSI_RECOVERY_LOST');
 }
 if(!reasons.includes('FEATURES_INCOMPLETE'))reasons.push(...conditions.checks(op,f,p,now));
 const objectiveFailure=op.strategy==='TREND_PULLBACK'&&reasons.some(r=>r.startsWith('PULLBACK_OBJECTIVE_')||r==='PULLBACK_PRIOR_EXTREME_CORROBORATED'||r==='PULLBACK_CONTINUATION_OBSTRUCTED')?
  require('./pullback-objective').revalidate(op,f,p,now):null;
 return {valid:reasons.length===0,reasons,transient:reasons.length>0&&reasons.every(r=>conditions.transientCodes.has(r)),viabilityEvidence:{at:now,sourceCommit:SOURCE_COMMIT,stopNoise:conditions.stopNoise(op,f,p),...(objectiveFailure?{objective:objectiveFailure}:{})}};
}
function detect(engine,symbol,regime,f,market,rawPolicy,now){
 const p=rawPolicy===engine.normalizedPolicy?rawPolicy:mergePolicy(rawPolicy),selections=engine.selectorResult(regime,f,p),outcomes=[],opportunities=[],candidates=[];
 if(!require('./strategy-policy-update').readiness(rawPolicy).ready)return {selections:[],outcomes:[{status:'DISABLED',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'}],opportunities:[],detected:[]};
 engine.alphaPending ||= new Map();
 for(const selected of selections){
  const key=symbol+':'+selected.strategy;
  const breakout=selected.strategy==='BREAKOUT'?require('./breakout-observation').breakoutObservation:null;
  breakout?.selection(regime?.name,selected.eligible,now);
  if(!selected.eligible){engine.alphaPending.delete(key);outcomes.push({...selected,status:'DISABLED'});continue;}
  let previous=engine.alphaPending.get(key)?.raw;
  if(previous&&now>=previous.validUntil){engine.alphaPending.delete(key);previous=null;}
  const started=performance.now();
  const result=previous?{opportunity:previous}:engine[methods[selected.strategy]](symbol,selected,regime,f,market,p,now);
  if(previous)breakout?.stage('REUSED',now);
  const metrics=require('./technical-metrics').metrics;
  metrics.count((previous?'detectorReused.':'detectorInvoked.')+selected.strategy);
  metrics.observe('detector.'+selected.strategy,performance.now()-started);
  let op=result.opportunity;
  const evidence=Object.fromEntries(['transition','armed','expired','strategyState','setupTrace','candidateEvaluation'].map(k=>[k,result[k]]));
  if(!op){
    // Diagnostic candidates are deliberately separate from opportunities and
    // alphaPending. The engine persists neither as an executable episode.
    if(result.candidate){const candidate={...result.candidate,referenceTarget:result.candidate.targetCandidates[0],volatilityRegime:regime.volatility,
      localSetup:{model:MODEL,strategyRevision:p.strategyRevision,entryContract:require('./algorithm-contract').entryPlanConstruction},exitPolicy:exitPolicy(p.strategyPolicies[selected.strategy])};
      candidates.push({...observed(candidate,f,market,p,now),signalStage:'CANDIDATE'});}
    outcomes.push({...selected,status:'NO_SETUP',reason:result.reason,...evidence});continue;
  }
  if(!previous){
   op={...op,referenceTarget:op.targetCandidates[0],volatilityRegime:regime.volatility,
    localSetup:{model:MODEL,strategyRevision:p.strategyRevision,sourceCommit:SOURCE_COMMIT,entryTimeframe:'5m',structureSource:'CAUSAL_CORRECTION_OR_CLOSED_15M_RANGE',entryContract:require('./algorithm-contract').entryPlanConstruction},exitPolicy:exitPolicy(p.strategyPolicies[selected.strategy])};
  }
  const valid=checks({...op,spreadPct:market.spreadPct},regime,f,p,now);
  if(!valid.valid){
    breakout?.stage('DETECTION_INVALIDATED',now);
    if(valid.transient){op={...op,signalStage:'DETECTED',confirmation:{...op.confirmation,conditionValidSince:opportunityTime.confirmationStart(op),confirmationAt:null}};engine.alphaPending.set(key,{since:op.timestamp,raw:op});}
    else {engine.alphaPending.delete(key);if(selected.strategy==='TREND_PULLBACK'&&valid.reasons.includes('PULLBACK_LOCAL_STRUCTURE_BREACHED'))engine.pullbackTrace.states.delete(symbol);}
    outcomes.push({...selected,status:'NO_SETUP',reason:valid.reasons.join('; '),viabilityEvidence:valid.viabilityEvidence,...evidence});continue;
  }
  const raw=observed(op,f,market,p,now);raw.featuresSnapshot.signalConfirmation=raw.confirmation;
  if(!previous)breakout?.stage('CONFIRMED',now);
  engine.alphaPending.set(key,{since:raw.timestamp,raw});opportunities.push(raw);
  outcomes.push({...selected,direction:raw.direction,status:'CONFIRMED',reason:'CAUSAL_CURRENT_CONDITIONS',...evidence});
 }
 return {selections,outcomes,opportunities,detected:[],candidates};
}
function revalidate(op,regime,f,rawPolicy,now=Date.now()){
 if(!require('./strategy-policy-update').readiness(rawPolicy).ready)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'STRATEGY_POLICY_UPDATE_REQUIRED'};
 const result=checks(op,regime,f,mergePolicy(rawPolicy),now);
 return result.valid?{valid:true,opportunity:{...observed(op,f,{spreadPct:op.spreadPct,quoteVolume:op.quoteVolume,liquidityProxy:op.liquidity},mergePolicy(rawPolicy),now),signalStage:'EXECUTABLE'}}:{valid:false,status:result.reasons.some(r=>r.startsWith('RSI_RECOVERY_'))?'INVALIDATED':'REJECTED_SETUP_NO_LONGER_VALID',reason:result.reasons.join('; '),viabilityEvidence:result.viabilityEvidence};
}
function restore(record,now=Date.now()){
 const f=record.features||{},setup=f.localSetup,until=opportunityTime.millis(record.validUntil),timestamp=opportunityTime.detectedTime(record);
 if((record.status&&!require('./opportunity-lifecycle').isActiveOpportunity(record))||record.decisionHistory?.terminal||setup?.model!==MODEL||setup.strategyRevision!==require('./live-fees').REVISION||setup.entryContract!==require('./algorithm-contract').entryPlanConstruction||!record.decisionHistory?.activeInstance||!Number.isFinite(timestamp)||timestamp>now||!Number.isFinite(until)||until<=now)return null;
 return {id:record.decisionHistory.activeInstance,dbId:record.id,symbol:record.symbol,mode:record.mode,settlementAsset:record.settlementAsset,strategy:record.strategy,direction:record.direction,regime:record.regime,regimeConfidence:record.regimeConfidence,timestamp,validUntil:until,entryReference:Number(record.entryReference),stopPrice:Number(record.stopPrice),invalidationPrice:Number(record.invalidationPrice),referenceTarget:Number(record.targetPrice),targetCandidates:[Number(record.targetPrice)],localSetup:setup,featuresSnapshot:f,setupEvidence:f.setupEvidence,setupTrace:f.setupTrace,meanReversionEvidence:f.meanReversionEvidence,targetSelection:f.targetSelection,exitTargetConstraint:f.exitTargetConstraint,exitPolicy:f.exitPolicy,confirmation:{...f.signalConfirmation,confirmationAt:null},signalStage:'DETECTED',holdingHorizonHours:f.originalQualities?.holdingHorizonHours,reasons:record.reasons?.items||[],risks:record.risks?.items||[],warnings:record.warnings?.items||[],...f.originalQualities,
  // No local continuity is inferred across process downtime. A restored early
  // thesis keeps its identity/geometry/TTL but needs the classic ROC condition.
  ...(f.setupEvidence?.confirmationPath==='LOCAL_RETEST_RECLAIM'?{localRecoveryRestored:true}:{})};
}
const preview=(engine,symbol,regime,f,p)=>engine.historicalPreview(symbol,regime,f,null,p);
const volumeEvidence=m=>({raw:Number(m.volumeRatio),pace:conditions.participation(m),source:'CURRENT_5M_MIN_20_PERCENT_EXPOSURE',reliable:Number.isFinite(conditions.participation(m))});
module.exports={detect,revalidate,restore,preview,checks,qualities,exitPolicy,volumeEvidence,triggerVolume:f=>volumeEvidence(f['5m'])};
