const {mergePolicy}=require('./policy');
const {opportunity}=require('./strategies');
const clamp=x=>Math.max(0,Math.min(100,Number(x)||0));
const saturation=x=>clamp(100*Math.max(0,x)/(1+Math.max(0,x)));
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
 const signal=c.confirmationMode==='CANDLE_CLOSE'?(f['5mClosed']||f['5m']):f['5m'],current=volumeEvidence(signal,c,now);
 return current.reliable?{...current,source:signal===f['5mClosed']?'LAST_CLOSED_5M':'CURRENT_5M'}:f['5mClosed']?{...volumeEvidence(f['5mClosed'],c,now),source:'LAST_CLOSED_5M'}:{...current,source:'CURRENT_5M'};
}
function exitPolicy(c,strategy){
 if(strategy==='MEAN_REVERSION')return {mode:'HARD_TARGET',targetR:null,targetMethod:'RANGE_MIDPOINT',hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:false};
 const runner=c.exitMode==='PARTIAL_RUNNER'&&strategy!=='MEAN_REVERSION';
 return {mode:runner?'PARTIAL_RUNNER':'HARD_TARGET',targetR:runner?Number(c.safetyTargetR):Number(c.targetR),hardStopRequired:true,hardTargetRole:runner?'SAFETY':'FINAL',partialRequired:runner};
}
function recoveryExpired(trace,c,now){
 if(c.recoveryFreshnessMinutes==null)return false;
 const at=Number(trace?.recoveryEventAt??trace?.alphaRecoveryEvent?.at??trace?.priceRecoveryEvent?.at);
 return !Number.isFinite(at)||at<=0||at>now||now-at>Number(c.recoveryFreshnessMinutes)*60000;
}
function pullbackDistanceEvidence(m,s,c,now,entryRevalidation){
 const price=entryRevalidation?m?.close:s?.close;
 const distance=[price,s?.ema20,s?.atr].every(Number.isFinite)&&s.atr>0?Math.abs(price-s.ema20)/s.atr:null;
 return {currentExecutablePrice:m?.close??null,distancePriceReference:price??null,ema20_15m:s?.ema20??null,atr15m:s?.atr??null,
  emaDistanceAtr15m:distance,maximumEmaDistanceAtr:c?.pullbackAtr??null,
  priceSource:entryRevalidation?'CURRENT_5M_EXECUTION_REFERENCE':'CONTEXT_15M_CLOSE',
  contextReceivedAt:s?.lastUpdated??null,contextCandleOpenTime:s?.openTime??null,recomputedAt:s?.observedAt??null,evaluatedAt:now,
  emaDistanceResult:distance!==null&&distance<=c?.pullbackAtr?'PASS':'FAIL'};
}
function checks(op,regime,f,rawPolicy,now,entryRevalidation=false){
 const policy=mergePolicy(rawPolicy),c=policy.strategyPolicies[op.strategy],m=f?.['5m'],s=f?.['15m'],long=op.direction==='LONG',sign=long?1:-1,reasons=[];
 if(require('./scalping').enabled(policy))return require('./scalping').checks(op,regime,f,policy,now,triggerVolume(f,c,now),entryRevalidation?'FINAL_REVALIDATION':'DETECTION_REVALIDATION');
 const viabilityEvidence={at:now,policyFingerprint:policy.policyFingerprint,strategy:op.strategy,direction:op.direction,context:{applies:op.strategy!=='MEAN_REVERSION',efficiency1h:f?.['1h']?.directionalEfficiency,efficiency4h:f?.['4h']?.directionalEfficiency,minimumPrimaryEfficiency:Math.max(policy.regimeMinEfficiency,policy.regimeMinTimeframeEfficiency)},setup:op.strategy==='TREND_PULLBACK'?pullbackDistanceEvidence(m,s,c,now,entryRevalidation):{}};
 if(!c?.enabled||!m||!s)return {valid:false,reasons:['Features incompletas'],viabilityEvidence};
 if(![m.close,m.atr,m.rsi,m.roc5,m.ema20,s.atr,s.close,s.ema20,s.ema50,s.recentLow,s.recentHigh].every(Number.isFinite)||m.atr<=0||s.atr<=0||m.rsi<0||m.rsi>100)return {valid:false,reasons:['Features numéricas inválidas'],viabilityEvidence};
 const signal=c.confirmationMode==='CANDLE_CLOSE'?(f['5mClosed']||m):m,v=triggerVolume(f,c,now),distance=op.strategy==='TREND_PULLBACK'?viabilityEvidence.setup.emaDistanceAtr15m:Math.abs(s.close-s.ema20)/Math.max(s.atr,1e-12);
 if(!Number.isFinite(v.raw)||v.raw<0)reasons.push('Volumen observado inválido');
 if(regime.name!==op.regime||op.strategy==='MEAN_REVERSION'&&regime.volatility==='HIGH_VOLATILITY')reasons.push('Régimen o volatilidad incompatible');
 if(op.strategy!=='MEAN_REVERSION'&&regime.name!==(long?'TREND_UP':'TREND_DOWN'))reasons.push('Dirección de contexto incompatible');
 if(op.strategy!=='MEAN_REVERSION'){
  const context=require('./regime').directionalContext(f,policy,op.direction);
  Object.assign(viabilityEvidence.context,context,{minimumPrimaryEfficiency:Math.max(policy.regimeMinEfficiency,policy.regimeMinTimeframeEfficiency)});
  if(!context.valid)reasons.push(context.code);
 }
 if((m.close-op.stopPrice)*sign<=0)reasons.push('Invalidación atravesada');
 const rr=(Number(op.referenceTarget??op.targetCandidates[0])-m.close)*sign/Math.max((m.close-op.stopPrice)*sign,1e-12);
 viabilityEvidence.rewardRisk={grossRR:Number.isFinite(rr)?rr:null,entryReference:m.close,stopPrice:op.stopPrice,targetPrice:Number(op.referenceTarget??op.targetCandidates[0]),initialRiskPerUnit:(m.close-op.stopPrice)*sign,rrDenominator:Math.max((m.close-op.stopPrice)*sign,1e-12),ATR5m:m.atr,ATR15m:s.atr,observedAt:now};
 if(!Number.isFinite(rr)||rr<policy.minRiskReward)reasons.push('RR actual insuficiente');
 if(!Number.isFinite(rr)||rr<policy.minRiskReward)viabilityEvidence.rejectionEvidence=require('./decision-observability').grossRrRejection(op,viabilityEvidence.rewardRisk,entryRevalidation?'FINAL_REVALIDATION':'DETECTION_REVALIDATION');
 if(op.strategy==='TREND_PULLBACK'){
  const t=op.setupTrace||op.featuresSnapshot?.setupTrace,swing=long?s.higherLow:s.lowerHigh;
  if(viabilityEvidence)Object.assign(viabilityEvidence.setup,{pullbackDepthAtr:t?.maxPullbackDepth/s.atr,minimumDepthAtr:c.minPullbackDepthAtr,emaDistanceAtr:distance,maximumEmaDistanceAtr:c.pullbackAtr,recoveryDurationMs:t?.pullbackDurationMs,minimumRecoveryDurationMs:c.minPullbackDurationSeconds*1000,recoveryEventAt:t?.recoveryEventAt,recoveryFreshnessMs:c.recoveryFreshnessMinutes*60000,structuralSwing:Boolean(swing),roc:m.roc5,rsi:m.rsi,volumePace:v.pace});
  const depth=t?.maxPullbackDepth/s.atr;
  const localMomentumAligned=Number.isFinite(s.ema20Slope)&&s.ema20Slope*sign>0;
  const structureUnambiguous=long?s.higherLow===true&&s.lowerHigh===false:s.lowerHigh===true&&s.higherLow===false;
  Object.assign(viabilityEvidence.setup,{ema20Slope15m:s.ema20Slope,localMomentumAligned,lowerHigh:s.lowerHigh,higherLow:s.higherLow,structureUnambiguous,contextObservedAt:s.lastUpdated??null,contextCandleOpenTime:s.openTime});
  const contrarySlope=Number.isFinite(s.ema20Slope)&&s.ema20Slope*sign < -require('./algorithm-contract').pullbackContrarySlopePct;
  const contraryStructure=long?s.lowerHigh===true&&s.higherLow===false:s.lowerHigh===false&&s.higherLow===true;
  Object.assign(viabilityEvidence.setup,{contrarySlope,contraryStructure,structureRole:'QUALITY_UNLESS_CONTRARY',slopeRole:'QUALITY_UNLESS_CONTRARY'});
  if(!Number.isFinite(s.ema20Slope)||contrarySlope)reasons.push('PULLBACK_LOCAL_MOMENTUM_CONTRARY');
  if(![s.higherLow,s.lowerHigh].every(value=>typeof value==='boolean'))reasons.push('PULLBACK_STRUCTURE_FEATURES_INCOMPLETE');
  if(contraryStructure)reasons.push('PULLBACK_STRUCTURE_CONTRARY');
  if(!t?.pullbackStartedAt||!(Number.isFinite(depth)&&depth+1e-12>=c.minPullbackDepthAtr)||!(t.recoveryEventAt>t.pullbackStartedAt)||!(t.pullbackDurationMs>=c.minPullbackDurationSeconds*1000))reasons.push('Sin pullback real y recovery posteriores demostrados');
  if(recoveryExpired(t,c,now))reasons.push('Recovery de pullback vencida o timestamp inválido');
  if(distance>c.pullbackAtr||(s.close-(long?s.recentLow:s.recentHigh))*sign<=0)reasons.push('Estructura o distancia EMA inválida');
  if((m.close-m.ema20)*sign<=0||m.roc5*sign<=0)reasons.push('Recovery de momentum no vigente');
  if(!v.reliable||v.pace<c.minParticipationRatio)reasons.push('Volume pace insuficiente o todavía no fiable');
 }else if(op.strategy==='BREAKOUT'){
  if(![m.atrExpansionRatio,signal.bodyToRange,signal.closeLocation,s.compression].every(Number.isFinite))reasons.push('Faltan métricas de ruptura');
  if(!(m.atrExpansionRatio>0) || signal.bodyToRange<0 || signal.bodyToRange>1 || signal.closeLocation<0 || signal.closeLocation>1)reasons.push('Metricas de ruptura fuera de su escala fisica');
  const level=op.breakoutEvidence?.level,extension=(m.close-level)*sign/Math.max(m.atr,1e-12),location=long?signal.closeLocation:1-signal.closeLocation;
  // The adverse quarter of the candle is not a viable breakout close. The
  // existing .60 reference still grades quality; this floor adds no score penalty.
  if(location < Number(c.viabilityCloseLocation))reasons.push('Cierre de ruptura fuera del minimo viable');
  if(!(Number.isFinite(extension)&&extension+1e-12>=c.minExtensionAtr)&&(!op.microEntry||entryRevalidation))reasons.push('Extensión de ruptura inferior al mínimo viable');
  if(viabilityEvidence)viabilityEvidence.setup={level,rangeLow:s.rangeLow,rangeHigh:s.rangeHigh,knownCurrent5mRangeAtr:require("./micro-entry").knownRange(f),extensionAtr:extension,minimumExtensionAtr:c.minExtensionAtr,maximumExtensionAtr:c.maxExtensionAtr,favorableCloseLocation:location,minimumCloseLocation:c.viabilityCloseLocation,compression:s.compression,volumePace:v.pace,roc:signal.roc5};
  if(!Number.isFinite(extension)||extension>c.maxExtensionAtr||entryRevalidation&&extension<=0)reasons.push('Ruptura perdida o extensión excesiva');
  if(s.compression>c.maxCompression||s.rangeHigh<=s.rangeLow)reasons.push('Rango o compresión inválida');
  if((long?s.rangeHigh:s.rangeLow)!==level)reasons.push('Nivel de ruptura dejó de ser vigente');

  if(!v.reliable||v.pace<c.minParticipationRatio)reasons.push('Volumen de ruptura insuficiente');
  if(signal.roc5*sign<=0)reasons.push('Momentum de ruptura contrario');
 }else if(op.strategy==='MEAN_REVERSION'){
  const evidence=op.meanReversionEvidence;
  const range=s.rangeHigh-s.rangeLow,rangePosition=(m.close-s.rangeLow)/range;
  if(evidence&&(evidence.rangeLow!==s.rangeLow||evidence.rangeHigh!==s.rangeHigh))reasons.push('MR_RANGE_CHANGED');
  if((Number(op.referenceTarget??op.targetCandidates[0])-m.close)*sign<=0)reasons.push('MR_MIDPOINT_BEHIND_ENTRY');
  if((![s.rangeLow,s.rangeHigh,m.close,rangePosition].every(Number.isFinite)||!(range>0)||rangePosition<0||rangePosition>1||(long?rangePosition>c.maxRangePositionLong+1e-12:rangePosition+1e-12<c.minRangePositionShort)))reasons.push('Reversión fuera del extremo viable del rango');
  if(viabilityEvidence)viabilityEvidence.setup={rangeLow:s.rangeLow,rangeHigh:s.rangeHigh,rangePosition,price:m.close,maximumLong:c.maxRangePositionLong,minimumShort:c.minRangePositionShort,rsi:m.rsi,extremeRsi:evidence?.extremeRsi,requiredRecovery:evidence?.trail,candidateAt:evidence?.at,volumePace:v.pace};
  if(regime.name!=='RANGE'||!evidence||now-evidence.at>c.extremeValidityMinutes*60000)reasons.push('Candidato RSI no vigente');
  if(m.close<=s.rangeLow||m.close>=s.rangeHigh)reasons.push('Extremo escapó del rango');
  if(!v.reliable||v.pace<c.minParticipationRatio)reasons.push('Participación prácticamente ausente');
 }
 return {valid:!reasons.length,reasons,rr,volume:v,distance,viabilityEvidence};
}
function qualities(op,f,regime,c,now){
 if((op.localSetup||op.featuresSnapshot?.localSetup)?.model===require('./scalping').MODEL)return require('./scalping').qualities(op,f,regime,c,now,triggerVolume(f,c,now));
 const m=f['5m'],signal=c.confirmationMode==='CANDLE_CLOSE'?(f['5mClosed']||m):m,s=f['15m'],v=triggerVolume(f,c,now),long=op.direction==='LONG',sign=long?1:-1;
 const regimeQ=Number(regime.regimeQuality??regime.confidence),volume=saturation((v.pace??0)/Math.max(.1,c.minVolumeRatio||1)),volatility=clamp(100-Math.abs(Number(c.useRelativeAtr===false?m.atrPercentile:m.relativeAtrPercentile)-50));
 let setup,structure,momentum;
 if(op.strategy==='TREND_PULLBACK'){
  const t=op.setupTrace,depth=t.maxPullbackDepth/s.atr,distance=Math.abs(s.close-s.ema20)/s.atr;
  setup=clamp((100-Math.abs(depth-.8)*35)*.4+Math.min(100,t.pullbackDurationMs/1000)*.2+(100-distance/c.pullbackAtr*100)*.4);
  const clear=long?s.higherLow===true&&s.lowerHigh===false:s.lowerHigh===true&&s.higherLow===false;
  structure=clamp((clear?90:40)*.6+saturation(s.emaSeparationAtr)*.2+regimeQ*.2);
  momentum=clamp(saturation(m.roc5*sign*10)*.4+clamp((m.rsi-(long?c.recoveryRsiLong:c.recoveryRsiShort))*sign*2+50)*.3+m.directionalEfficiency*100*.2+(op.microEntry?.ready?100:0)*.1);
  if(s.ema20Slope*sign<=require('./algorithm-contract').pullbackContrarySlopePct)momentum=clamp(momentum-15);
 }else if(op.strategy==='BREAKOUT'){
  const extension=(m.close-op.breakoutEvidence.level)*sign/m.atr,location=long?signal.closeLocation:1-signal.closeLocation;
  setup=clamp((1-s.compression)*100*.5+Math.min(100,extension/.5*100)*.2+(1-extension/c.maxExtensionAtr)*100*.3);
  structure=clamp(regimeQ*.5+saturation((s.rangeHigh-s.rangeLow)/s.atr)*.5);
  momentum=clamp(clamp(signal.bodyToRange/c.minBodyToRange*50)*.3+clamp(location/c.minCloseLocation*50)*.3+saturation(signal.roc5*sign*10)*.2+clamp(m.atrExpansionRatio/c.minAtrExpansionRatio*50)*.2);
 }else{
  const e=op.meanReversionEvidence,position=(m.close-s.rangeLow)/Math.max(s.rangeHigh-s.rangeLow,1e-12),space=long?1-position:position;
  setup=clamp(Math.abs(e.extremeRsi-50)*2*.5+saturation(Math.abs(m.close-s.ema20)/s.atr)*.5);
  structure=clamp(space*100*.6+regimeQ*.4);momentum=saturation((m.rsi-e.extremeRsi)*sign/5);
 }
 return {setupQuality:setup,structureQuality:structure,momentumQuality:momentum,volumeQuality:volume,volatilitySuitability:op.strategy==='BREAKOUT'?clamp(saturation(m.atrExpansionRatio)*.6+volatility*.4):volatility};
}
function rawSignal(engine,symbol,selected,regime,f,market,policy,now,pending){
 const strategy=selected.strategy,c=policy.strategyPolicies[strategy],direction=selected.direction,m=f['5m'],s=f['15m'],long=direction==='LONG';
 if(require('./scalping').enabled(policy))return require('./scalping').createSignal(engine,symbol,selected,regime,f,market,policy,now);
 if(strategy==='MEAN_REVERSION'){
  if(pending)return {opportunity:pending.raw};
  const result=engine.meanReversion(symbol,selected,regime,f,market,policy,now);
  if(result.opportunity)result.opportunity.exitPolicy=exitPolicy(c,strategy);
  return result;
 }
 let stop,trace,evidence;
 if(strategy==='TREND_PULLBACK'){
  const near=Math.abs(s.close-s.ema20)/s.atr<=c.pullbackAtr,recovery=(m.close-m.ema20)*(long?1:-1)>0&&m.roc5*(long?1:-1)>0;
  const prior=engine.pullbackTrace.states.get(symbol),priorDepth=prior?.maxPullbackDepth||0;
  if(prior?.alphaRecoveryEvent&&recoveryExpired(prior,c,now)){
   // Discard this thesis, not its timestamp alone: continued favorable ticks
   // cannot turn an old correction into fresh recovery evidence.
   engine.pullbackTrace.states.delete(symbol);
   return {reason:'Recovery de pullback vencida o timestamp inválido',setupTrace:{...prior,recoveryEventAt:prior.alphaRecoveryEvent.at}};
  }
  trace=engine.pullbackTrace.observe(symbol,direction,f,now,near,recovery);
  const stored=engine.pullbackTrace.states.get(symbol);
  if(trace.maxPullbackDepth>priorDepth)delete stored.alphaRecoveryEvent;
  if(trace.stage==='RECOVERY_CONFIRMED'&&!stored.alphaRecoveryEvent&&now-trace.pullbackStartedAt>=c.minPullbackDurationSeconds*1000)stored.alphaRecoveryEvent={...trace.priceRecoveryEvent};
  trace.priceRecoveryEvent=stored.alphaRecoveryEvent;
  trace.pullbackExtreme=trace.localHighLowBeforePullback-(long?1:-1)*trace.maxPullbackDepth;
  trace.diagnosticOnly=false;
  if(trace.pullbackStartedAt&&trace.priceRecoveryEvent){trace.recoveryEventAt=trace.priceRecoveryEvent.at;trace.pullbackDurationMs=trace.recoveryEventAt-trace.pullbackStartedAt;trace.depthAtr=trace.maxPullbackDepth/s.atr;trace.recoveryConditions={ema20:true,roc:true,structure:long?s.higherLow:s.lowerHigh,observed:{price:m.close,ema20:m.ema20,roc5:m.roc5,rsi:m.rsi,qualityRsiReference:long?c.recoveryRsiLong:c.recoveryRsiShort,direction}};}
  stop=long?Math.min(s.recentLow-s.atr*c.stopAtrBuffer,m.close-s.atr):Math.max(s.recentHigh+s.atr*c.stopAtrBuffer,m.close+s.atr);
 }else{
  evidence={level:long?s.rangeHigh:s.rangeLow,rangeHigh:s.rangeHigh,rangeLow:s.rangeLow,compression:s.compression,currentAtr:m.atr,referenceAtr:m.referenceAtr,atrExpansionRatio:m.atrExpansionRatio};
  stop=evidence.level+(long?-1:1)*s.atr*c.stopAtrBuffer;
 }
 const exits=exitPolicy(c,strategy),target=m.close+(long?1:-1)*exits.targetR*Math.abs(m.close-stop);
 const op=opportunity({symbol,strategy,direction,regime,features:f,market,entry:m.close,stop,target,policy,now});
 if(!op)return {reason:'Invalidación/RR no admisible'};
 Object.assign(op,{setupTrace:trace,breakoutEvidence:evidence,exitPolicy:exits,referenceTarget:m.close+(long?1:-1)*c.targetR*Math.abs(m.close-stop),scoreExpectedRR:c.targetR});
 return {opportunity:op,setupTrace:trace};
}
function detect(engine,symbol,regime,f,market,rawPolicy,now){
 const policy=mergePolicy(rawPolicy),selections=engine.selectorResult(regime,f,policy),outcomes=[],opportunities=[],detected=[];
 engine.alphaPending ||= new Map();
 const prior=engine.regimeHistory.get(symbol);if(!prior||prior.name!==regime.name)engine.regimeHistory.set(symbol,{name:regime.name,from:prior?.name||null,at:now});
 for(const selected of selections){
  const key=`${symbol}:${selected.strategy}`,previous=engine.alphaPending.get(key);
  if(previous&&now>=previous.raw.validUntil){engine.alphaPending.delete(key);outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:'OPPORTUNITY_TTL_REACHED'});continue;}
  const local=require('./scalping').enabled(policy),ctx=local&&previous?require('./scalping').context(f,policy,previous.raw.direction):null;
  const waitingExpansion=local&&previous&&selected.strategy==='BREAKOUT'&&policy.strategyPolicies.BREAKOUT.enabled&&regime.name==='UNCERTAIN'&&!ctx.stronglyOpposed&&!ctx.macroOpposed;
  const waitingData=local&&previous&&policy.strategyPolicies[selected.strategy].enabled&&ctx.code==='LOCAL_CONTEXT_INCOMPLETE';
  if(!selected.eligible&&!waitingExpansion&&!waitingData){engine.alphaPending.delete(key);if(selected.strategy==='TREND_PULLBACK')engine.pullbackTrace.states.delete(symbol);if(selected.strategy==='MEAN_REVERSION'&&engine.contexts.has(symbol))engine.context(symbol).invalidate('REGIME_INCOMPATIBLE');outcomes.push({...selected,status:'DISABLED'});continue;}
  const c=policy.strategyPolicies[selected.strategy],signalFeatures=c.confirmationMode==='CANDLE_CLOSE'?{...f,'5m':f['5mClosed']}:f;
  if(!signalFeatures['5m']){outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:'Falta vela 5m cerrada'});continue;}
  const beforeCandidate=selected.strategy==='MEAN_REVERSION'?{...engine.contexts.get(symbol)?.candidate}:null;
  const result=previous&&now<previous.raw.validUntil?{opportunity:previous.raw}:rawSignal(engine,symbol,selected,regime,signalFeatures,market,policy,now,previous),op=result.opportunity;
  const observation=()=>{
   const candidate=engine.contexts.get(symbol)?.candidate;
   return {transition:result.transition,armed:result.armed,expired:result.expired,strategyState:result.strategyState,
    ...(selected.strategy==='MEAN_REVERSION'&&beforeCandidate?.candidateId&&candidate?.candidateId===beforeCandidate.candidateId&&candidate.extremeValue!==beforeCandidate.extremeValue?{extremeUpdated:{...candidate,extremePrice:signalFeatures['5m'].close}}:{})};
  };
  if(!op){engine.alphaPending.delete(key);outcomes.push({strategy:selected.strategy,status:'NO_SETUP',reason:result.reason,setupTrace:result.setupTrace,...observation()});continue;}
  if(previous&&op.strategy==='MEAN_REVERSION'){
   const state=engine.context(symbol),candidate=state.candidate,sign=op.direction==='LONG'?1:-1;
   if(candidate&&(signalFeatures['5m'].rsi-candidate.extremeValue)*sign<0){candidate.extremeValue=signalFeatures['5m'].rsi;candidate.extremeUpdatedAt=now;candidate.extremePrice=signalFeatures['5m'].close;op.meanReversionEvidence={...op.meanReversionEvidence,extremeRsi:candidate.extremeValue,extremePrice:candidate.extremePrice,extremeUpdatedAt:now};if(op.microEntry){op.microEntry.startedAt=now;op.microEntry.ready=false;delete op.microEntry.candle;delete op.microEntry.triggerLevel;delete op.microEntry.triggerCrossAt;}}
   if(candidate){candidate.currentRequiredTrail=state.trail(candidate.extremeValue,candidate.direction,c);candidate.currentDynamicLevel=state.dynamicLevel(candidate.extremeValue,candidate.direction,c);op.meanReversionEvidence.trail=candidate.currentRequiredTrail;}
  }
  const valid=checks(op,regime,signalFeatures,policy,now);
  const strategyObservation=observation();
  if(!valid.valid||now>=op.validUntil){
   if(local&&now<op.validUntil&&require('./opportunity-lifecycle').localTransient(valid.reasons,op)){
    // Admission is blocked, not the frozen thesis. No certificate may authorize
    // execution while these gates fail. Preserve its causal clock and levels.
    op.signalStage='DETECTED';op.confirmation={mode:'CLOSED_1M_STRUCTURE',conditionValidSince:previous?.since??op.timestamp,...op.confirmation,confirmationAt:null};
    op.microEntry=require('./micro-entry').advance(op,signalFeatures,policy,now);op.microEntry.ready=false;
    op.featuresSnapshot={...op.featuresSnapshot,...signalFeatures,localSetup:op.localSetup,setupTrace:op.setupTrace,breakoutEvidence:op.breakoutEvidence,meanReversionEvidence:op.meanReversionEvidence,microEntry:op.microEntry,signalConfirmation:op.confirmation,viabilityEvidence:valid.viabilityEvidence};
    op.admissionBlocked=true;op.admissionBlockers=[...valid.reasons];engine.alphaPending.set(key,{since:previous?.since??op.timestamp,raw:op});detected.push(op);
    outcomes.push({strategy:op.strategy,direction:op.direction,eligible:true,status:'WATCHING',reason:valid.reasons.join('; '),viabilityEvidence:valid.viabilityEvidence,...strategyObservation});continue;
   }
   const breakoutTransient=previous&&op.strategy==='BREAKOUT'&&now<op.validUntil&&valid.reasons.length&&valid.reasons.every(reason=>['Momentum de ruptura contrario','Volumen de ruptura insuficiente','Cierre de ruptura fuera del minimo viable'].includes(reason));
   if(breakoutTransient){op.microEntry=require('./micro-entry').advance(op,signalFeatures,policy,now);op.microEntry.ready=false;op.signalStage='DETECTED';op.confirmation={...op.confirmation,confirmationAt:null};op.featuresSnapshot={...signalFeatures,microEntry:op.microEntry,breakoutEvidence:op.breakoutEvidence,signalConfirmation:op.confirmation};engine.alphaPending.set(key,{since:now,raw:op});detected.push(op);outcomes.push({strategy:op.strategy,status:'DETECTED',reason:valid.reasons.join('; ')});continue;}
   const localOnly=now<op.validUntil&&valid.reasons.length&&valid.reasons.every(reason=>reason.startsWith('PULLBACK_'));
   if(localOnly&&previous)engine.alphaPending.set(key,{since:null,raw:{...previous.raw,signalStage:'DETECTED',confirmation:{...previous.raw.confirmation,conditionValidSince:null,confirmationAt:null},featuresSnapshot:{...signalFeatures,setupTrace:op.setupTrace,viabilityEvidence:valid.viabilityEvidence}}});
   else engine.alphaPending.delete(key);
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
function entryReasons(op,f,volume){
 if((op.localSetup||op.featuresSnapshot?.localSetup)?.model===require('./scalping').MODEL)return ['Setup local 5m/1m validado; 1h/4h como contexto.',`Estructura ${op.localSetup?.structureSource||op.featuresSnapshot.localSetup.structureSource}; participación ${Number(volume.pace||0).toFixed(2)}x.`];
 if(op.strategy==='TREND_PULLBACK')return ['Pullback real confirmado.',(op.direction==='LONG'?f['15m'].higherLow&&!f['15m'].lowerHigh:f['15m'].lowerHigh&&!f['15m'].higherLow)?(op.direction==='LONG'?'Higher Low preservado.':'Lower High preservado.'):'Estructura 15m ambigua no contraria; calidad reducida.','Recuperación de momentum confirmada.',`Participación ${Number(volume.pace||0).toFixed(2)}x; volumen ponderado en calidad.`];
 if(op.strategy==='BREAKOUT')return ['Compresión y ruptura de rango confirmadas.',`Expansión ATR temporal ${f['5m'].atrExpansionRatio.toFixed(2)}x.`,`Cuerpo ${(f['5m'].bodyToRange*100).toFixed(0)}%; calidad de cierre ponderada en Score.`];
 return ['Extremo RSI observado; recuperación RSI descriptiva.','Rechazo 1m cerrado y ruptura del trigger de precio confirmados.','Régimen RANGE y target midpoint vigentes.'];
}
function revalidate(op,regime,f,policy,now=Date.now()){
 // Entry uses the current 5m execution reference against unchanged hydrated 15m indicators.
 const result=checks(op,regime,f,policy,now,true);
 const micro=require('./micro-entry').validate(op,f,policy,now);
 if(!micro.valid)result.reasons.push(micro.reason);
 if(op.confirmation?.mode==='CANDLE_CLOSE'&&!(op.confirmation.candleClosedAt<=now))result.reasons.push('La vela de confirmación actual no cerró');
 if(!op.confirmation?.confirmationAt||op.signalStage==='DETECTED')result.reasons.push('Señal aún no confirmada');
 if(now>=op.validUntil)result.reasons.push('Señal vencida');
 if(result.reasons.length)return {valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:result.reasons.join('; '),viabilityEvidence:result.viabilityEvidence};
 const telemetry=strategyTelemetry(op,f,result.volume,now);
 const copy={...op,microEntry:micro.state,entryReference:f['5m'].close,regimeConfidence:regime.regimeQuality??regime.confidence,volatility:f['5m'].atrPct,stopDistancePct:Math.abs(f['5m'].close-op.stopPrice)/f['5m'].close*100,expectedRR:(op.targetCandidates[0]-f['5m'].close)*(op.direction==='LONG'?1:-1)/Math.abs(f['5m'].close-op.stopPrice),scoreExpectedRR:result.rr,signalStage:'EXECUTABLE',featuresSnapshot:{...f,microEntry:micro.state,strategyTelemetry:telemetry,telemetryStages:{...op.featuresSnapshot?.telemetryStages,final:telemetry},exchangeFilters:op.featuresSnapshot?.exchangeFilters||[],policyFingerprint:op.policyFingerprint,setupTrace:op.setupTrace,signalConfirmation:{...op.confirmation,stage:'EXECUTABLE'},breakoutEvidence:op.breakoutEvidence,meanReversionEvidence:op.meanReversionEvidence,exitPolicy:op.exitPolicy},revalidation:{at:now,volume:result.volume,rr:result.rr}};
 if(result.viabilityEvidence){
  copy.featuresSnapshot.viabilityEvidence=result.viabilityEvidence;copy.revalidation.viabilityEvidence=result.viabilityEvidence;
  if(copy.meanReversionEvidence){copy.meanReversionEvidence={...copy.meanReversionEvidence,rangePosition:result.viabilityEvidence.setup.rangePosition,currentRangeObservedAt:now};copy.featuresSnapshot.meanReversionEvidence=copy.meanReversionEvidence;}
 }
 Object.assign(copy,policy.dynamicScoreEnabled===false?{setupQuality:70,structureQuality:70,momentumQuality:70,volumeQuality:70,volatilitySuitability:70}:qualities(copy,f,regime,{...mergePolicy(policy).strategyPolicies[op.strategy],useRelativeAtr:policy.useRelativeAtr},now));
 if(op.localSetup||op.featuresSnapshot?.localSetup)copy.featuresSnapshot.localSetup=op.localSetup||op.featuresSnapshot.localSetup;
 const reasonFeatures=mergePolicy(policy).strategyPolicies[op.strategy].confirmationMode==='CANDLE_CLOSE'?{...f,'5m':f['5mClosed']||f['5m']}:f;
 copy.reasons=entryReasons(copy,reasonFeatures,result.volume);
 return {valid:true,opportunity:copy};
}
function preview(engine,symbol,regime,f,policy){
 const local=require('./scalping').enabled(policy),s=local?{...f['5mClosed'],...f['5mClosed']?.local}:f['15m'],m=f['5m'],trace=engine.pullbackTrace.states.get(symbol),selections=engine.selectorResult(regime,f,policy);
 let proximity=0;
 for(const item of selections.filter(x=>x.eligible)){
  if(item.strategy==='TREND_PULLBACK')proximity=Math.max(proximity,clamp((1-Math.min(1,Math.abs(s.close-s.ema20)/s.atr))*45+(trace?.pullbackStartedAt?30:0)+((item.direction==='LONG'?s.higherLow:s.lowerHigh)?25:0)));
  if(item.strategy==='BREAKOUT')proximity=Math.max(proximity,clamp((1-s.compression)*50+Math.min(25,m.atrExpansionRatio*12.5)+m.bodyToRange*25));
  if(item.strategy==='MEAN_REVERSION')proximity=Math.max(proximity,clamp(Math.abs(m.rsi-50)*2));
 }
 return {selections,proximity};
}
module.exports={detect,revalidate,volumeEvidence,triggerVolume,exitPolicy,qualities,preview,recoveryExpired};
