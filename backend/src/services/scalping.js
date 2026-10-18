// One local authority shared by scanner, selector, Alpha and final admission.
// Missing model markers keep persisted pre-scalping policies/snapshots unchanged.
const MODEL='LOCAL_SCALP_V1';
const enabled=p=>p?.strategyModel===MODEL;
const clamp=x=>Math.max(0,Math.min(100,x));
const weights=Object.freeze({regime:15,setup:15,momentum:20,structure:20,rewardRisk:10,liquidity:10,volume:10});
const common={minScore:62,partialAtR:0,breakEvenAtR:1,breakEvenAfterPartial:false,trailingAtR:1.3,trailingAtr:1,
  trailingMode:'ATR',trailingTimeframe:'5m',exitMode:'HARD_TARGET',localStopBufferAtr:.15,minLocalStopAtr:.35,maxLocalStopAtr:1.25,
  maxTargetAtr5m:3,microMinBodyRatio:.35,microMinCloseLocation:.65,microMinRangeAtr:.10,
  microMaxRangeAtr:1.2,microMinVolumeRatio:.5,microMaxAgeSeconds:90,continuationMinMfeR:.5};
const overrides={
  TREND_PULLBACK:{...common,minLocalPullbackAtr:.5,minPullbackDurationSeconds:90,minParticipationRatio:.5,recoveryFreshnessMinutes:4,
    targetR:2.25,timeStopMinutes:20,maxHoldingMinutes:45,continuationReviewMinutes:12},
  MEAN_REVERSION:{...common,minScore:60,minParticipationRatio:.35,extremeValidityMinutes:8,maxRangePositionLong:.3,minRangePositionShort:.7,
    timeStopMinutes:15,maxHoldingMinutes:30,continuationReviewMinutes:8},
  BREAKOUT:{...common,minParticipationRatio:.4,maxCompression:.9,minExtensionAtr:.15,maxExtensionAtr:.8,minAtrExpansionRatio:1.05,
    targetR:2.25,timeStopMinutes:15,maxHoldingMinutes:30,continuationReviewMinutes:10},
};
function adopt(policy){return {...policy,strategyModel:MODEL,marginReservePct:20,positionMarginTargetPct:30,
  strategyPolicies:Object.fromEntries(Object.entries(policy.strategyPolicies).map(([name,c])=>[name,{...c,...overrides[name]}]))};}
function localFeatures(candles,atr,now,duration){
  const closed=candles.filter(c=>c.openTime+duration<=now),bars=closed.slice(-8);if(bars.length<8||!(atr>0))return null;
  if(bars.some((c,i)=>i>0&&c.openTime!==bars[i-1].openTime+duration))return null;
  const ranges=bars.map(c=>c.high-c.low),mean=a=>a.reduce((s,v)=>s+v,0)/a.length,prior=bars.slice(-6,-3),recent=bars.slice(-3);
  const travel=bars.slice(1).reduce((s,c,i)=>s+Math.abs(c.close-bars[i].close),0);
  return {source:'PRIOR_8_CLOSED',bars:8,lastCloseAt:bars.at(-1).openTime+duration,
    rangeLow:Math.min(...bars.map(c=>c.low)),rangeHigh:Math.max(...bars.map(c=>c.high)),
    compression:mean(ranges.slice(-3))/Math.max(mean(ranges.slice(0,5)),1e-12),efficiency:travel?Math.abs(bars.at(-1).close-bars[0].close)/travel:0,
    swingLow:Math.min(...recent.map(c=>c.low)),swingHigh:Math.max(...recent.map(c=>c.high)),
    higherLow:Math.min(...recent.map(c=>c.low))>Math.min(...prior.map(c=>c.low)),
    lowerHigh:Math.max(...recent.map(c=>c.high))<Math.max(...prior.map(c=>c.high)),
    impulseLongAtr:(Math.max(...bars.map(c=>c.high))-bars[0].close)/atr,
    impulseShortAtr:(bars[0].close-Math.min(...bars.map(c=>c.low)))/atr};
}
function context(f,policy,direction){
  const m=f?.['5mClosed'],live=f?.['5m'],s=f?.['15m'],h=f?.['1h'],four=f?.['4h'],sign=direction==='LONG'?1:-1;
  if(!m?.local||![m.ema20,m.ema50,m.ema20Slope,m.emaSeparationAtr,m.local.efficiency,s?.ema20Slope,h?.ema20Slope,h?.directionalEfficiency,four?.ema20,four?.ema50,four?.ema20Slope,four?.emaSeparationAtr,four?.directionalEfficiency,live?.close,live?.atr].every(Number.isFinite))return {valid:false,code:'LOCAL_CONTEXT_INCOMPLETE'};
  const c=require('./algorithm-contract'),stronglyOpposed=(four.ema20-four.ema50)*sign<0&&four.ema20Slope*sign<=-c.htfOppositionMinSlopePct&&four.emaSeparationAtr>=c.htfOppositionMinSeparationAtr&&four.directionalEfficiency>=c.htfOppositionMinEfficiency;
  const macroOpposed=h.ema20Slope*sign<-.25&&h.directionalEfficiency>=.4;
  const trend=(m.ema20-m.ema50)*sign>0&&m.ema20Slope*sign>=.05&&m.emaSeparationAtr>=.15&&m.local.efficiency>=.3;
  const level=sign>0?m.local.rangeHigh:m.local.rangeLow;
  const bo=policy.strategyPolicies.BREAKOUT;
  const expansion=(live.close-level)*sign/live.atr>=bo.minExtensionAtr&&m.local.compression<=bo.maxCompression&&live.roc5*sign>0&&live.volumePaceReliable===true&&live.volumePaceNormalized>=bo.minParticipationRatio;
  const primaryValid=(trend||expansion)&&s.ema20Slope*sign>=-.05;
  return {valid:primaryValid&&!stronglyOpposed&&!macroOpposed,primaryValid,stronglyOpposed,macroOpposed,aligned4h:(four.ema20-four.ema50)*sign>0,
    kind:trend?'TREND':expansion?'EXPANSION':'UNCERTAIN',quality1h:clamp(h.directionalEfficiency*100),quality4h:clamp(four.directionalEfficiency*100),
    efficiency1h:h.directionalEfficiency,efficiency4h:four.directionalEfficiency,localEfficiency:m.local.efficiency,
    code:stronglyOpposed?'HTF_STRONGLY_OPPOSED':macroOpposed?'MACRO_EXPANSION_OPPOSED':!primaryValid?'LOCAL_DIRECTION_INVALID':'PASS'};
}
function classify(f,p){
  const m=f?.['5mClosed'],s=f?.['15m'],h=f?.['1h'];
  const percentile=tf=>Number((p.useRelativeAtr===false?tf?.atrPercentile:tf?.relativeAtrPercentile)||0);
  const volatility=Math.max(percentile(h),percentile(f?.['5m']))>=85||Math.max(Number(h?.atrPct||0),Number(f?.['5m']?.atrPct||0))>=5?'HIGH_VOLATILITY':'NORMAL';
  for(const direction of ['LONG','SHORT']){const c=context(f,p,direction);if(c.valid){const quality=clamp(c.localEfficiency*55+Math.min(1,m.emaSeparationAtr)*25+h.directionalEfficiency*20);return {name:direction==='LONG'?'TREND_UP':'TREND_DOWN',confidence:quality,regimeQuality:quality,volatility,directionalContext:c,authority:MODEL};}}
  const four=f?.['4h'],dangerousExpansion=four&&Math.abs(four.ema20Slope)>=.25&&four.emaSeparationAtr>=.4&&four.directionalEfficiency>=.35;
  const range=m?.local&&m.local.efficiency<=.25&&s.directionalEfficiency<=.3&&Math.abs(s.ema20Slope)<.25&&h.directionalEfficiency<.4&&!dangerousExpansion;
  return {name:range?'RANGE':'UNCERTAIN',confidence:range?clamp(70-m.local.efficiency*100):0,regimeQuality:range?clamp(70-m.local.efficiency*100):0,volatility,authority:MODEL};
}
function microQuality(candle,f,c,strategy){
  const sign=candle.close>candle.open?1:-1,range=candle.high-candle.low,atr=f?.['5m']?.atr;
  const history=(f.microCandles||[]).filter(x=>x.closed===true&&x.closeTime===x.openTime+60000&&x.closeTime<=candle.openTime&&x.eventTime>=x.closeTime&&x.eventTime<=candle.eventTime&&x.receivedAt<=candle.receivedAt&&Number.isFinite(x.volume)&&x.volume>=0).slice(-10);
  const volumeBase=history.length>=5?history.reduce((s,x)=>s+Number(x.volume),0)/history.length:Number(f['5mClosed']?.averageVolume)/5;
  const body=range>0?Math.abs(candle.close-candle.open)/range:0,location=range>0?(sign>0?candle.close-candle.low:candle.high-candle.close)/range:0;
  const volumeRatio=volumeBase>0?candle.volume/volumeBase:null,rangeAtr=range/atr;
  const rejection=range>0&&(sign>0?Math.min(candle.open,candle.close)-candle.low:candle.high-Math.max(candle.open,candle.close))/range>=.45;
  const bodyOK=body>=c.microMinBodyRatio||(strategy==='MEAN_REVERSION'&&body>=.2&&rejection);
  return {valid:bodyOK&&location>=c.microMinCloseLocation&&rangeAtr>=c.microMinRangeAtr&&rangeAtr<=c.microMaxRangeAtr&&volumeRatio!==null&&volumeRatio>=c.microMinVolumeRatio,
    bodyRatio:body,closeLocation:location,rangeAtr,volumeRatio,historyBars:history.length,volumeSource:history.length>=5?'PRIOR_CLOSED_1M':'PRIOR_CLOSED_5M_RATE'};
}
function marginBudget(p,portfolio){return Math.max(0,Math.min(Number(portfolio.freeCapital)-Number(portfolio.capital)*p.marginReservePct/100,Number(portfolio.capital)*p.positionMarginTargetPct/100));}
function qualityMultiplier(score,minimum){return Math.max(.4,Math.min(1,.4+.6*(score-minimum)/Math.max(1,85-minimum)));}
function structure(f,direction,after=0,now=Number(f?.['5m']?.lastUpdated)){
  const l=f?.['5mClosed']?.local,long=direction==='LONG';
  if(l&&(long?l.higherLow&&!l.lowerHigh:l.lowerHigh&&!l.higherLow))return 'CLOSED_5M_SWING';
  const bars=(f.microCandles||[]).filter(c=>c.closed===true&&c.openTime>=after&&c.closeTime===c.openTime+60000&&c.closeTime<=now&&c.eventTime>=c.closeTime&&c.eventTime<=now&&c.receivedAt>=c.closeTime&&c.receivedAt<=now).slice(-6);
  if(bars.length<6)return null;
  if(bars.some((c,i)=>i>0&&c.openTime!==bars[i-1].openTime+60000))return null;
  const a=bars.slice(0,3),b=bars.slice(3),lo=x=>Math.min(...x.map(c=>c.low)),hi=x=>Math.max(...x.map(c=>c.high));
  return (long?lo(b)>lo(a)&&hi(b)>hi(a):hi(b)<hi(a)&&lo(b)<lo(a))?'CLOSED_1M_SWINGS':null;
}
function createSignal(engine,symbol,selected,regime,f,market,p,now){
  const name=selected.strategy,c=p.strategyPolicies[name],m=f['5m'],l=f['5mClosed']?.local,long=selected.direction==='LONG';
  if(!l)return {reason:'LOCAL_CONTEXT_INCOMPLETE'};
  let direction=selected.direction,trace,meanReversionEvidence,breakoutEvidence,anchor,target,structureSource,observation={};
  if(name==='TREND_PULLBACK'){
    const ctx=context(f,p,direction);
    if(!ctx.valid||ctx.kind!=='TREND')return {reason:'SCALP_LOCAL_TREND_REQUIRED'};
    const prior=engine.pullbackTrace.states.get(symbol);
    if(prior?.alphaRecoveryEvent&&now-prior.alphaRecoveryEvent.at>c.recoveryFreshnessMinutes*60000){engine.pullbackTrace.states.delete(symbol);return {reason:'SCALP_RECOVERY_EXPIRED',setupTrace:prior};}
    const sign=long?1:-1,near=Math.abs(m.close-m.ema20)/m.atr<=1,recovery=(m.close-m.ema20)*sign>0&&m.roc5*sign>0;
    trace=engine.pullbackTrace.observe(symbol,direction,f,now,near,recovery);
    const stored=engine.pullbackTrace.states.get(symbol);
    if(stored.scalpDepth!==trace.maxPullbackDepth){delete stored.alphaRecoveryEvent;stored.scalpDepth=trace.maxPullbackDepth;}
    if(trace.stage==='RECOVERY_CONFIRMED'&&recovery&&trace.priceRecoveryEvent&&trace.priceRecoveryEvent.at-trace.pullbackStartedAt>=c.minPullbackDurationSeconds*1000&&!stored.alphaRecoveryEvent)stored.alphaRecoveryEvent={...trace.priceRecoveryEvent};
    const event=stored.alphaRecoveryEvent;
    if(!event||trace.maxPullbackDepth/m.atr<c.minLocalPullbackAtr)return {reason:'SCALP_PULLBACK_NOT_MATURE',setupTrace:trace};
    structureSource=structure(f,direction,trace.pullbackStartedAt,now);
    if(!structureSource||(long?l.impulseLongAtr:l.impulseShortAtr)<1.5)return {reason:'SCALP_IMPULSE_OR_LOCAL_STRUCTURE_MISSING',setupTrace:trace};
    anchor=trace.localHighLowBeforePullback-sign*trace.maxPullbackDepth;
    trace={...trace,diagnosticOnly:false,recoveryEventAt:event.at,priceRecoveryEvent:event,pullbackDurationMs:event.at-trace.pullbackStartedAt,pullbackExtreme:anchor,depthAtr:trace.maxPullbackDepth/m.atr,depthTimeframe:'5m'};
    if(now-event.at>c.recoveryFreshnessMinutes*60000)return {reason:'SCALP_RECOVERY_EXPIRED',setupTrace:trace};
  }else if(name==='MEAN_REVERSION'){
    const state=engine.context(symbol),span=l.rangeHigh-l.rangeLow,position=(m.close-l.rangeLow)/span;
    const signal=state.evaluate({symbol,rsi:m.rsi,triggerAllowed:false},{...c,maxExtremeTimeMs:c.extremeValidityMinutes*60000,allowLong:position>0&&position<=c.maxRangePositionLong,allowShort:position<1&&position>=c.minRangePositionShort},now);
    const candidate=state.candidate;if(!candidate)return {reason:'MR_WAITING_RSI_EXTREME',transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:{status:state.status,rsi:m.rsi,rangePosition:position,allowLong:position>0&&position<=c.maxRangePositionLong,allowShort:position<1&&position>=c.minRangePositionShort}};
    if(signal.armed){Object.assign(candidate,{extremePrice:m.close,rangeLow:l.rangeLow,rangeHigh:l.rangeHigh,rangeMid:(l.rangeLow+l.rangeHigh)/2,rangeSource:'PRIOR_8_CLOSED_5M',rangeObservedAt:now});signal.armed={...candidate};}
    if(candidate.rangeLow!==l.rangeLow||candidate.rangeHigh!==l.rangeHigh){state.invalidate('MR_RANGE_CHANGED');return {reason:'MR_RANGE_CHANGED',transition:state.lastTransition,strategyState:{status:state.status,candidateId:candidate.candidateId,rangeLow:candidate.rangeLow,rangeHigh:candidate.rangeHigh,currentRangeLow:l.rangeLow,currentRangeHigh:l.rangeHigh,rsi:m.rsi}};}
    observation={transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:{status:state.status,candidateId:candidate.candidateId,enteredAt:candidate.enteredAt,rsi:m.rsi,extremeRsi:candidate.extremeValue,rangePosition:position,rangeLow:candidate.rangeLow,rangeHigh:candidate.rangeHigh,midpoint:candidate.rangeMid}};
    direction=candidate.direction;anchor=direction==='LONG'?Math.min(candidate.extremePrice,l.swingLow):Math.max(candidate.extremePrice,l.swingHigh);target=candidate.rangeMid;
    meanReversionEvidence={...candidate,at:candidate.extremeUpdatedAt,extremeRsi:candidate.extremeValue,trail:state.trail(candidate.extremeValue,direction,c),rangePosition:position};
  }else{
    const sign=long?1:-1,level=long?l.rangeHigh:l.rangeLow;
    if((m.close-level)*sign/m.atr<c.minExtensionAtr)return {reason:'SCALP_BREAKOUT_WAITING_LEVEL'};
    anchor=level;breakoutEvidence={level,rangeHigh:l.rangeHigh,rangeLow:l.rangeLow,compression:l.compression,currentAtr:m.atr,referenceAtr:m.referenceAtr,atrExpansionRatio:m.atrExpansionRatio};
  }
  const sign=direction==='LONG'?1:-1,stop=anchor-sign*m.atr*c.localStopBufferAtr;
  if(name==='TREND_PULLBACK')target=sign>0?Math.min(m.close+c.targetR*(m.close-stop),l.rangeHigh):Math.max(m.close-c.targetR*(stop-m.close),l.rangeLow);
  if(name==='BREAKOUT'){const measured=anchor+sign*(l.rangeHigh-l.rangeLow),risk=Math.abs(m.close-stop);target=sign>0?Math.min(m.close+c.targetR*risk,measured):Math.max(m.close-c.targetR*risk,measured);}
  // The target is frozen once. Additional nominal R never exceeds known
  // structure or the existing travel limit, and never moves with admission.
  if(name!=='MEAN_REVERSION')target=sign>0?Math.min(target,m.close+c.maxTargetAtr5m*m.atr):Math.max(target,m.close-c.maxTargetAtr5m*m.atr);
  if(observation.strategyState)Object.assign(observation.strategyState,{entry:m.close,stop,target,grossRR:(target-m.close)*sign/((m.close-stop)*sign),earlyEconomics:earlyEconomics({strategy:name,direction,entryReference:m.close,stopPrice:stop,referenceTarget:target},p,now)});
  const op=require('./strategies').opportunity({symbol,strategy:name,direction,regime,features:f,market,entry:m.close,stop,target,policy:p,now});
  if(!op)return {reason:'SCALP_INVALID_GEOMETRY',...observation};
  const localSetup={model:MODEL,at:now,structureSource:structureSource||'LOCAL_RANGE',invalidationLevel:anchor,rangeLow:l.rangeLow,rangeHigh:l.rangeHigh,rangeSource:'PRIOR_8_CLOSED_5M',rangeClosedAt:l.lastCloseAt,
    structureClosedAt:structureSource==='CLOSED_5M_SWING'?l.lastCloseAt:structureSource==='CLOSED_1M_SWINGS'?Math.max(0,...(f.microCandles||[]).filter(c=>c.closed&&c.closeTime<=now&&c.receivedAt<=now).map(c=>c.closeTime)):null,
    stopBufferAtr:c.localStopBufferAtr,atr5m:m.atr,expectedHorizonMinutes:Math.abs(target-m.close)/m.atr*5,horizonModel:'ATR_TRAVEL_PROXY_NOT_A_FORECAST'};
  Object.assign(op,{setupTrace:trace,meanReversionEvidence,breakoutEvidence,localSetup,referenceTarget:target,scoreExpectedRR:Math.abs(target-m.close)/Math.abs(m.close-stop),exitPolicy:require('./alpha').exitPolicy(c,name)});
  op.featuresSnapshot.localSetup=localSetup;
  return {opportunity:op,setupTrace:trace,...observation};
}
function checks(op,regime,f,p,now,v,stage='DETECTION_REVALIDATION'){
  const c=p.strategyPolicies[op.strategy],m=f?.['5m'],s=f?.['15m'],l=f?.['5mClosed']?.local,e=op.localSetup||op.featuresSnapshot?.localSetup,sign=op.direction==='LONG'?1:-1,reasons=[];
  const reject=x=>reasons.push(x);
  if(Number.isFinite(m?.close)&&Number.isFinite(op.stopPrice)&&(m.close-op.stopPrice)*sign<=0)return {valid:false,reasons:['SCALP_STOP_INVALIDATED'],volume:v};
  // An observed CLOSED minute wholly after creation can prove a missed stop
  // touch, even if the current quote has recovered. Never use a pre-thesis wick.
  const crossed=require('./micro-entry').closedCandles(f,op.timestamp,now,false,480000).find(c=>(sign>0?c.low<=op.stopPrice:c.high>=op.stopPrice));
  if(crossed)return {valid:false,reasons:['SCALP_STOP_INVALIDATED'],volume:v,viabilityEvidence:{at:now,stopInvalidation:{source:'OBSERVED_CLOSED_1M_AFTER_CREATION',openTime:crossed.openTime,closeTime:crossed.closeTime,receivedAt:crossed.receivedAt,low:crossed.low,high:crossed.high,stop:op.stopPrice}}};
  if(!c?.enabled||!l||!e||![m?.close,m?.atr,s?.atr,op.stopPrice,op.referenceTarget].every(Number.isFinite)||!(m.atr>0))return {valid:false,reasons:['SCALP_CONTEXT_INCOMPLETE'],volume:v};
  if(!Number.isFinite(m.lastUpdated)||now-m.lastUpdated<0||now-m.lastUpdated>60000||!Number.isFinite(s.lastUpdated)||now-s.lastUpdated<0||now-s.lastUpdated>300000)reject('SCALP_CONTEXT_STALE');
  if(!Number.isFinite(l.lastCloseAt)||l.lastCloseAt>now||now-l.lastCloseAt>360000)reject('SCALP_CLOSED_LOCAL_WINDOW_STALE');
  if(regime.name!==op.regime)reject(regime.name==='UNCERTAIN'&&op.strategy==='BREAKOUT'?'SCALP_REGIME_UNCERTAIN':'SCALP_REGIME_CHANGED');
  const rr=(op.referenceTarget-m.close)*sign/((m.close-op.stopPrice)*sign),stopAtr=Math.abs(m.close-op.stopPrice)/m.atr,targetAtr=Math.abs(op.referenceTarget-m.close)/m.atr;
  if((op.referenceTarget-m.close)*sign<=0)reject('SCALP_TARGET_ALREADY_REACHED');
  if(rr<p.minRiskReward||!Number.isFinite(rr))reject('SCALP_GEOMETRY_INVALID');
  if(stopAtr<c.minLocalStopAtr||stopAtr>c.maxLocalStopAtr)reject('SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON');
  if(targetAtr>c.maxTargetAtr5m)reject('SCALP_TARGET_TOO_DISTANT');
  if(!v.reliable||v.pace<c.minParticipationRatio)reject('SCALP_PARTICIPATION_INSUFFICIENT');
  if(op.strategy==='TREND_PULLBACK'){
    const ctx=context(f,p,op.direction),t=op.setupTrace;
    if(!ctx.valid||ctx.kind!=='TREND')reject(ctx.code==='PASS'?'SCALP_LOCAL_TREND_REQUIRED':ctx.code);
    if(!structure(f,op.direction,t?.pullbackStartedAt,now))reject('SCALP_LOCAL_STRUCTURE_MISSING');
    if((sign>0?l.impulseLongAtr:l.impulseShortAtr)<1.5)reject('SCALP_PRIOR_IMPULSE_MISSING');
    if(!t||t.maxPullbackDepth/(e.atr5m??m.atr)<c.minLocalPullbackAtr||t.pullbackDurationMs<c.minPullbackDurationSeconds*1000||!(t.recoveryEventAt>t.pullbackStartedAt)||t.recoveryEventAt>now)reject('SCALP_PULLBACK_NOT_MATURE');
    if(t&&now-t.recoveryEventAt>c.recoveryFreshnessMinutes*60000)reject('SCALP_RECOVERY_EXPIRED');
    if((m.close-m.ema20)*sign<=0||m.roc5*sign<=0||Math.abs(m.close-m.ema20)/m.atr>1)reject('SCALP_RECOVERY_OR_EXTENSION_INVALID');
  }else if(op.strategy==='MEAN_REVERSION'){
    const r=op.meanReversionEvidence,position=(m.close-e.rangeLow)/(e.rangeHigh-e.rangeLow);
    if(regime.name!=='RANGE'||regime.volatility==='HIGH_VOLATILITY'||!r||!Number.isFinite(r.at)||r.at>now||now-(r.enteredAt??r.at)>=c.extremeValidityMinutes*60000)reject('SCALP_RANGE_CONTEXT_INVALID');
    if(!Number.isFinite(r?.extremePrice)||(r.extremePrice-e.invalidationLevel)*sign<0)reject('MR_EXTREME_BREACHED_LOCAL_ANCHOR');
    if(l.rangeLow!==e.rangeLow||l.rangeHigh!==e.rangeHigh)reject('MR_RANGE_CHANGED');
    if(!(position>0&&position<1)||(sign>0?position>c.maxRangePositionLong:position<c.minRangePositionShort))reject('SCALP_RANGE_EXTREME_LOST');
  }else{
    const b=op.breakoutEvidence,ext=(m.close-b.level)*sign/m.atr;
    const ctx=context(f,p,op.direction);
    if(!ctx.valid)reject(ctx.stronglyOpposed?'HTF_STRONGLY_OPPOSED':ctx.macroOpposed?'MACRO_EXPANSION_OPPOSED':'SCALP_LOCAL_DIRECTION_INVALID');
    if(l.rangeHigh!==e.rangeHigh||l.rangeLow!==e.rangeLow||l.compression>c.maxCompression)reject('SCALP_COMPRESSION_CHANGED');
    if(ext<c.minExtensionAtr||ext>c.maxExtensionAtr||m.roc5*sign<=0||m.atrExpansionRatio<c.minAtrExpansionRatio)reject('SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID');
  }
  const viabilityEvidence={at:now,strategy:op.strategy,direction:op.direction,policyFingerprint:p.policyFingerprint,context:{...context(f,p,op.direction),applies:op.strategy!=='MEAN_REVERSION'},setup:{...e,stopAtr5m:stopAtr,targetAtr5m:targetAtr,volumePace:v.pace},rewardRisk:{grossRR:rr,entryReference:m.close,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,initialRiskPerUnit:(m.close-op.stopPrice)*sign,rrDenominator:(m.close-op.stopPrice)*sign,ATR5m:m.atr,ATR15m:s.atr,observedAt:now}};
  // Preserve the actual failed observation, not the last passing tick. This
  // evidence is diagnostic only; all admission thresholds above stay intact.
  if(reasons.includes('SCALP_GEOMETRY_INVALID'))viabilityEvidence.rejectionEvidence=require('./decision-observability').grossRrRejection(op,viabilityEvidence.rewardRisk,stage);
  viabilityEvidence.earlyEconomics=earlyEconomics({...op,entryReference:m.close},p,now);
  if(viabilityEvidence.earlyEconomics.status==='FEE_ONLY_INSUFFICIENT_AT_REFERENCE')reject('SCALP_FEE_ONLY_INSUFFICIENT');
  return {valid:!reasons.length,reasons,rr,volume:v,viabilityEvidence};
}
// Scalar, quantity-independent diagnosis. No REST, DB, simulated fill or approval.
// This upper bound omits adverse execution; the final full-plan gate remains.
function earlyEconomics(op,p,now){
  const sign=op.direction==='LONG'?1:-1,entry=Number(op.entryReference),stop=Number(op.stopPrice),target=Number(op.referenceTarget??op.targetCandidates?.[0]),unit=(entry-stop)*sign;
  const c=p.strategyPolicies[op.strategy],fraction=c.partialAtR>0?Number(c.partialFraction):0,fee=Number(p.liveFeeEstimatePct)/100;
  if(!(unit>0)||![entry,stop,target,fraction,fee].every(Number.isFinite))return {at:now,status:'INVALID_INPUT',admission:false};
  const partial=entry+sign*unit*Number(c.partialAtR||0),exit=partial*fraction+target*(1-fraction),gross=(exit-entry)*sign/unit,cost=(entry+exit)*fee/unit,net=gross-cost;
  return {at:now,status:net<p.minRiskReward?'FEE_ONLY_INSUFFICIENT_AT_REFERENCE':'REQUIRES_FULL_ADMISSION',grossR:gross,feeOnlyNetR:net,feeCostR:cost,shortfallR:Math.max(0,p.minRiskReward-net),stopPct:unit/entry*100,targetPct:(target-entry)*sign/entry*100,omits:'ENTRY_SLIPPAGE_EXIT_RESERVE_FUNDING_DEPTH_RISK',admission:false};
}
function qualities(op,f,regime,c,now,v){
  const structureGood=structure(f,op.direction,op.setupTrace?.pullbackStartedAt,now),pace=v.pace||0;
  const m=f['5m'],micro=op.microEntry?.candle?microQuality(op.microEntry.candle,f,c,op.strategy):null;
  const depth=op.setupTrace?.maxPullbackDepth/m.atr,ext=op.breakoutEvidence?Math.abs(m.close-op.breakoutEvidence.level)/m.atr:0;
  const setup=op.strategy==='TREND_PULLBACK'?90-Math.abs(depth-.75)*30-Math.abs(m.close-m.ema20)/m.atr*10:
    op.strategy==='BREAKOUT'?100-f['5mClosed'].local.compression/c.maxCompression*35-ext/c.maxExtensionAtr*20:60+Math.abs(op.meanReversionEvidence.extremeRsi-50);
  return {setupQuality:clamp(setup),structureQuality:op.strategy==='TREND_PULLBACK'?(structureGood?85:0):80,
    momentumQuality:micro?clamp(micro.bodyRatio*40+micro.closeLocation*20+Math.min(30,Math.abs(m.roc5)*30)+(op.microEntry.ready?10:0)):40,
    volumeQuality:clamp(pace/Math.max(c.minVolumeRatio||c.minParticipationRatio,1e-12)*55),volatilitySuitability:70};
}
module.exports={MODEL,enabled,weights,overrides,adopt,localFeatures,context,classify,microQuality,marginBudget,qualityMultiplier,structure,createSignal,checks,qualities,earlyEconomics};
