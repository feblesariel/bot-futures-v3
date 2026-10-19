// One local authority shared by scanner, selector, Alpha and final admission.
// MODEL is an internal audit/cohort identifier, never an operational selector.
const MODEL='DYNAMIC_INTRADAY_V1';
const clamp=x=>Math.max(0,Math.min(100,x));
const weights=Object.freeze({regime:15,setup:15,momentum:20,structure:20,rewardRisk:10,liquidity:10,volume:10});
const common={minScore:52,partialAtR:0,breakEvenAtR:1,breakEvenAfterPartial:false,trailingAtR:1.5,trailingAtr:1.2,
  trailingMode:'ATR',trailingTimeframe:'5m',exitMode:'HARD_TARGET',localStopBufferAtr:.2,minLocalStopAtr:.35,maxLocalStopAtr:2.5,
  maxTargetAtr5m:5,microMinBodyRatio:.25,microMinCloseLocation:.60,microMinRangeAtr:.10,
  microMaxRangeAtr:1.5,microMinVolumeRatio:.35,microMaxAgeSeconds:90,continuationMinMfeR:.5};
const overrides={
  TREND_PULLBACK:{...common,minPriorImpulseAtr:.8,minLocalPullbackAtr:.3,minPullbackDurationSeconds:0,minParticipationRatio:.25,recoveryFreshnessMinutes:12,
    targetR:1.8,timeStopMinutes:60,maxHoldingMinutes:120,continuationReviewMinutes:25,continuationGraceMinutes:30},
  MEAN_REVERSION:{...common,minScore:50,localStopBufferAtr:.25,minParticipationRatio:.20,extremeValidityMinutes:10,maxRangePositionLong:.20,minRangePositionShort:.80,
    timeStopMinutes:40,maxHoldingMinutes:90,continuationReviewMinutes:20,continuationGraceMinutes:15},
  BREAKOUT:{...common,minParticipationRatio:.25,maxCompression:1.20,minExtensionAtr:.10,maxExtensionAtr:.80,minAtrExpansionRatio:1,
    targetR:2,timeStopMinutes:40,maxHoldingMinutes:90,continuationReviewMinutes:20,continuationGraceMinutes:15},
};
function localFeatures(candles,atr,now,duration){
  const closed=candles.filter(c=>c.openTime+duration<=now),bars=closed.slice(-12);if(bars.length<12||!(atr>0))return null;
  if(bars.some((c,i)=>i>0&&c.openTime!==bars[i-1].openTime+duration))return null;
  const ranges=bars.map(c=>c.high-c.low),mean=a=>a.reduce((s,v)=>s+v,0)/a.length,prior=bars.slice(-6,-3),recent=bars.slice(-3);
  const high=Math.max(...bars.map(c=>c.high)),low=Math.min(...bars.map(c=>c.low));
  const travel=bars.slice(1).reduce((s,c,i)=>s+Math.abs(c.close-bars[i].close),0);
  return {source:'PRIOR_12_CLOSED',bars:12,lastCloseAt:bars.at(-1).openTime+duration,
    rangeLow:Math.min(...bars.map(c=>c.low)),rangeHigh:Math.max(...bars.map(c=>c.high)),
    upperTouches:bars.filter(c=>c.high>=high-.2*atr).length,lowerTouches:bars.filter(c=>c.low<=low+.2*atr).length,
    compression:mean(ranges.slice(-3))/Math.max(mean(ranges.slice(0,-3)),1e-12),efficiency:travel?Math.abs(bars.at(-1).close-bars[0].close)/travel:0,
    swingLow:Math.min(...recent.map(c=>c.low)),swingHigh:Math.max(...recent.map(c=>c.high)),
    higherLow:Math.min(...recent.map(c=>c.low))>Math.min(...prior.map(c=>c.low)),
    lowerHigh:Math.max(...recent.map(c=>c.high))<Math.max(...prior.map(c=>c.high)),
    impulseLongAtr:(Math.max(...bars.map(c=>c.high))-bars[0].close)/atr,
    impulseShortAtr:(bars[0].close-Math.min(...bars.map(c=>c.low)))/atr};
}
function context(f,policy,direction,breakoutThesis){
  const m=f?.['5mClosed'],live=f?.['5m'],s=f?.['15m'],h=f?.['1h'],four=f?.['4h'],sign=direction==='LONG'?1:-1;
  if(!m?.local||![m.ema20,m.ema50,m.ema20Slope,m.emaSeparationAtr,m.local.efficiency,s?.ema20Slope,h?.ema20,h?.ema50,h?.ema20Slope,h?.directionalEfficiency,four?.ema20,four?.ema50,four?.ema20Slope,four?.emaSeparationAtr,four?.directionalEfficiency,live?.close,live?.atr].every(Number.isFinite))return {valid:false,code:'LOCAL_CONTEXT_INCOMPLETE'};
  const c=require('./algorithm-contract'),stronglyOpposed=(four.ema20-four.ema50)*sign<0&&four.ema20Slope*sign<=-c.htfOppositionMinSlopePct&&four.emaSeparationAtr>=c.htfOppositionMinSeparationAtr&&four.directionalEfficiency>=c.htfOppositionMinEfficiency;
  const macroOpposed=h.ema20Slope*sign<-.25&&h.directionalEfficiency>=.4;
  const macroAligned=(h.ema20-h.ema50)*sign>0&&h.ema20Slope*sign>=.02&&h.directionalEfficiency>=.2;
  const localOpposed=(m.ema20-m.ema50)*sign<0&&m.ema20Slope*sign<=-.05&&m.local.efficiency>=.3;
  const localAligned=(m.ema20-m.ema50)*sign>0&&m.ema20Slope*sign>0;
  const trend=localAligned&&m.local.efficiency>=.20;
  const level=breakoutThesis?.level??(sign>0?m.local.rangeHigh:m.local.rangeLow),compression=breakoutThesis?.compression??m.local.compression;
  const bo=policy.strategyPolicies.BREAKOUT;
  // Directional price acceptance is the breakout thesis. Compression, lagging
  // ATR expansion and ROC rank it; none repeats the closed acceptance gate.
  const expansion=(live.close-level)*sign/live.atr>=bo.minExtensionAtr&&Number.isFinite(compression);
  const contrary15=s.ema20Slope*sign<=-.25&&s.directionalEfficiency>=.4;
  const primaryValid=(trend||expansion)&&!contrary15;
  return {valid:primaryValid&&!stronglyOpposed&&!macroOpposed,primaryValid,stronglyOpposed,macroOpposed,aligned4h:(four.ema20-four.ema50)*sign>0,
    kind:trend?'TREND':expansion?'EXPANSION':'UNCERTAIN',macroAligned,localOpposed,quality1h:clamp(h.directionalEfficiency*100),quality4h:clamp(four.directionalEfficiency*100),
    efficiency1h:h.directionalEfficiency,efficiency4h:four.directionalEfficiency,localEfficiency:m.local.efficiency,
    code:stronglyOpposed?'HTF_STRONGLY_OPPOSED':macroOpposed?'MACRO_EXPANSION_OPPOSED':!primaryValid?'LOCAL_DIRECTION_INVALID':'PASS'};
}
function classify(f,p){
  const m=f?.['5mClosed'],s=f?.['15m'],h=f?.['1h'];
  const percentile=tf=>Number((p.useRelativeAtr===false?tf?.atrPercentile:tf?.relativeAtrPercentile)||0);
  const volatility=Math.max(percentile(h),percentile(f?.['5m']))>=85||Math.max(Number(h?.atrPct||0),Number(f?.['5m']?.atrPct||0))>=5?'HIGH_VOLATILITY':'NORMAL';
  const contexts=['LONG','SHORT'].map(direction=>({direction,c:context(f,p,direction)})),complete=contexts.every(({c})=>c.code!=='LOCAL_CONTEXT_INCOMPLETE');
  const four=f?.['4h'],dangerousExpansion=four&&Math.abs(four.ema20Slope)>=.25&&four.emaSeparationAtr>=.4&&four.directionalEfficiency>=.35;
  // A local directional leg can coexist with a verified larger range. This is
  // one shared eligibility certificate, not a second classifier or quota.
  const selectedRange=m?.local?reversionRange(f):null;
  const absoluteHigh=Math.max(Number(h?.atrPct||0),Number(f['5m']?.atrPct||0))>=5;
  const relativeOnly=volatility==='HIGH_VOLATILITY'&&p.useRelativeAtr!==false&&!absoluteHigh&&Math.max(Number(h?.relativeAtrPercentile||0),Number(f['5m']?.relativeAtrPercentile||0))>=85;
  const dangerousMacro=Math.abs(h?.ema20Slope)>=.25&&h?.directionalEfficiency>=.4;
  const rangeContext={valid:Boolean(complete&&selectedRange?.upperTouches>=2&&selectedRange.lowerTouches>=2&&selectedRange.rangeHigh>selectedRange.rangeLow&&
    selectedRange.efficiency<=.4&&!dangerousMacro&&f['5m']?.atrExpansionRatio<=1.25&&!dangerousExpansion&&(!absoluteHigh)&&(volatility!=='HIGH_VOLATILITY'||relativeOnly)),
    relativeVolatilityOnly:relativeOnly,source:selectedRange?.rangeSource,quality:clamp(75-Number(selectedRange?.efficiency||0)*50),upperTouches:selectedRange?.upperTouches,lowerTouches:selectedRange?.lowerTouches};
  for(const {direction,c}of contexts){if(c.valid){const quality=clamp(c.localEfficiency*55+Math.min(1,m.emaSeparationAtr)*25+h.directionalEfficiency*20);return {name:direction==='LONG'?'TREND_UP':'TREND_DOWN',confidence:quality,regimeQuality:quality,volatility,directionalContext:c,rangeContext,authority:MODEL};}}
  const range=complete&&m?.local&&m.local.efficiency<=.3&&s.directionalEfficiency<=.4&&Math.abs(s.ema20Slope)<.25&&!(Math.abs(h.ema20Slope)>=.25&&h.directionalEfficiency>=.4)&&!dangerousExpansion&&f['5m'].atrExpansionRatio<=1.5;
  return {name:range?'RANGE':'UNCERTAIN',confidence:range?clamp(70-m.local.efficiency*100):0,regimeQuality:range?clamp(70-m.local.efficiency*100):0,volatility,rangeContext,authority:MODEL};
}
const meanReversionEligible=regime=>Boolean(regime?.rangeContext?.valid&&(regime.volatility!=='HIGH_VOLATILITY'||regime.rangeContext.relativeVolatilityOnly===true));
function closedReversionRange(candles,atr,now){
  const bars=candles.filter(c=>c.openTime+900000<=now).slice(-8);
  if(bars.length!==8||!(atr>0)||bars.some((c,i)=>i&&c.openTime!==bars[i-1].openTime+900000))return null;
  const low=Math.min(...bars.map(c=>c.low)),high=Math.max(...bars.map(c=>c.high));
  const travel=bars.slice(1).reduce((s,c,i)=>s+Math.abs(c.close-bars[i].close),0),efficiency=travel?Math.abs(bars.at(-1).close-bars[0].close)/travel:0;
  const lowerTouches=bars.filter(c=>c.low<=low+.2*atr).length,upperTouches=bars.filter(c=>c.high>=high-.2*atr).length;
  return {rangeLow:low,rangeHigh:high,rangeSource:'CORROBORATED_8_CLOSED_15M',lastCloseAt:bars.at(-1).openTime+900000,efficiency,lowerTouches,upperTouches,valid:high>low&&efficiency<=.4&&lowerTouches>=2&&upperTouches>=2};
}
function reversionRange(f){
  // Select by observed structure BEFORE RSI, target or cost evaluation. Never
  // switch ranges inside an armed candidate to repair its economics.
  const range=f['15m']?.closedRange;
  return range?.valid?range:{...f['5mClosed'].local,rangeSource:'PRIOR_12_CLOSED_5M'};
}
function regimeForOpportunity(regime,f,p,op){
  if(op?.strategy!=='BREAKOUT'||op.localSetup?.model!==MODEL||!Number.isFinite(op.breakoutEvidence?.level)||!Number.isFinite(op.breakoutEvidence?.compression))return regime;
  const wanted=op.direction==='LONG'?'TREND_UP':'TREND_DOWN';
  if(['TREND_UP','TREND_DOWN'].includes(regime.name)&&regime.name!==wanted)return regime;
  const c=context(f,p,op.direction,op.breakoutEvidence);if(!c.valid)return regime;
  const quality=clamp(c.localEfficiency*55+Math.min(1,f['5mClosed'].emaSeparationAtr)*25+f['1h'].directionalEfficiency*20);
  return {...regime,name:wanted,confidence:quality,regimeQuality:quality,marketRegime:regime.marketRegime??regime.name,directionalContext:c,
    frozenBreakout:{level:op.breakoutEvidence.level,compression:op.breakoutEvidence.compression,opportunityId:op.id}};
}
function microQuality(candle,f,c,strategy){
  const sign=candle.close>candle.open?1:-1,range=candle.high-candle.low,atr=f?.['5m']?.atr;
  const history=(f.microCandles||[]).filter(x=>x.closed===true&&x.closeTime===x.openTime+60000&&x.closeTime<=candle.openTime&&x.eventTime>=x.closeTime&&x.eventTime<=candle.eventTime&&x.receivedAt<=candle.receivedAt&&Number.isFinite(x.volume)&&x.volume>=0).slice(-10);
  const volumeBase=history.length>=5?history.reduce((s,x)=>s+Number(x.volume),0)/history.length:Number(f['5mClosed']?.averageVolume)/5;
  const body=range>0?Math.abs(candle.close-candle.open)/range:0,location=range>0?(sign>0?candle.close-candle.low:candle.high-candle.close)/range:0;
  const volumeRatio=volumeBase>0?candle.volume/volumeBase:null,rangeAtr=range/atr;
  const rejection=range>0&&(sign>0?Math.min(candle.open,candle.close)-candle.low:candle.high-Math.max(candle.open,candle.close))/range>=.45;
  const bodyOK=body>=c.microMinBodyRatio||(strategy==='MEAN_REVERSION'&&body>=.2&&rejection);
  // Shape proves acceptance/rejection; participation is checked once on the
  // setup. A quiet minute or small range reduces quality, not a second veto.
  return {valid:bodyOK&&location>=c.microMinCloseLocation&&rangeAtr>0&&rangeAtr<=c.microMaxRangeAtr&&Number.isFinite(candle.volume)&&candle.volume>0,
    bodyRatio:body,closeLocation:location,rangeAtr,rangeQuality:Math.min(1,rangeAtr/Math.max(c.microMinRangeAtr,1e-12)),volumeRatio,historyBars:history.length,volumeSource:history.length>=5?'PRIOR_CLOSED_1M':'PRIOR_CLOSED_5M_RATE'};
}
function marginBudget(p,portfolio){return Math.max(0,Math.min(Number(portfolio.freeCapital)-Number(portfolio.capital)*p.marginReservePct/100,Number(portfolio.capital)*p.positionMarginTargetPct/100));}
function qualityMultiplier(score,minimum){return Math.max(.4,Math.min(1,.4+.6*(score-minimum)/Math.max(1,85-minimum)));}
function structure(f,direction,after=0,now=Number(f?.['5m']?.lastUpdated)){
  const l=f?.['5mClosed']?.local,long=direction==='LONG';
  if(l&&(long?l.higherLow&&!l.lowerHigh:l.lowerHigh&&!l.higherLow))return 'CLOSED_5M_SWING';
  const bars=(f.microCandles||[]).filter(c=>c.closed===true&&c.openTime>=after&&c.closeTime===c.openTime+60000&&c.closeTime<=now&&c.eventTime>=c.closeTime&&c.eventTime<=now&&c.receivedAt>=c.closeTime&&c.receivedAt<=now).slice(-6);
  const pair=bars.slice(-2);
  if(pair.length===2&&pair[1].openTime===pair[0].openTime+60000&&(long?pair[1].low>pair[0].low&&pair[1].close>pair[0].high:pair[1].high<pair[0].high&&pair[1].close<pair[0].low))return 'CLOSED_1M_RECLAIM';
  if(bars.length<6)return null;
  if(bars.some((c,i)=>i>0&&c.openTime!==bars[i-1].openTime+60000))return null;
  const a=bars.slice(0,3),b=bars.slice(3),lo=x=>Math.min(...x.map(c=>c.low)),hi=x=>Math.max(...x.map(c=>c.high));
  return (long?lo(b)>lo(a)&&hi(b)>hi(a):hi(b)<hi(a)&&lo(b)<lo(a))?'CLOSED_1M_SWINGS':null;
}
// Maturity uses the same closed-price proof as admission, without economics.
// No second confirmation is requested after publishing the resulting plan.
function recoveryProof(strategy,direction,f,c,after,now,evidence={},openAfter=0){
  const micro=require('./micro-entry'),stub={strategy,direction,...evidence};
  return micro.closedCandles(f,after,now,true,c.microMaxAgeSeconds*1000)
    .filter(candle=>candle.openTime>=openAfter&&now-candle.closeTime<=c.microMaxAgeSeconds*1000&&micro.strategyCertificate(stub,candle,f,c,now)).at(-1)||null;
}
const provisionalRearm=(engine,symbol)=>Math.max(engine.setupRearmAt||0,engine.setupRearmBySymbol?.get(symbol)||0);
function breakoutStructure(engine,symbol,direction,f,c,p,now){
  const long=direction==='LONG',sign=long?1:-1,m=f['5m'],l=f['5mClosed'].local,micro=require('./micro-entry');
  engine.breakoutSetups ||= new Map();let state=engine.breakoutSetups.get(symbol);
  if(state&&(state.direction!==direction||now>=state.expiresAt||(m.close-state.invalidatingEdge)*sign<=0)){engine.breakoutSetups.delete(symbol);state=null;}
  if(!state){
    const level=long?l.rangeHigh:l.rangeLow;
    if((m.close-level)*sign/m.atr<c.minExtensionAtr)return {reason:'SCALP_BREAKOUT_WAITING_LEVEL',constructionState:'IMMATURE'};
    if(engine.breakoutSetups.size>=500)return {reason:'BREAKOUT_SETUP_CAPACITY',constructionState:'IMMATURE'};
    state={direction,level,rangeHigh:l.rangeHigh,rangeLow:l.rangeLow,rangeKnownAt:l.lastCloseAt,compression:l.compression,
      invalidatingEdge:long?l.rangeLow:l.rangeHigh,observedAt:now,expiresAt:now+p.opportunityTtlMinutes*60000};
    engine.breakoutSetups.set(symbol,state);
  }
  if(state.publishedAt)return {reason:'BREAKOUT_SETUP_ALREADY_PUBLISHED',constructionState:'CONSUMED'};
  state.retestRequired ||= micro.knownRange(f)>require('./algorithm-contract').breakoutOverexpansionAtr;
  // Before publication, the first tiny acceptance is still a draft. Use the
  // latest causal closed proof, never lock an infeasible first candle for 90s.
  // An observed retest instead keeps its original acceptance and own extreme.
  if(!state.retestAt)state.acceptance=recoveryProof('BREAKOUT',direction,f,c,state.rangeKnownAt,now,{breakoutEvidence:state},provisionalRearm(engine,symbol));
  if(!state.acceptance)return {reason:'BREAKOUT_WAITING_CLOSED_ACCEPTANCE',constructionState:'IMMATURE'};
  if(m.lastUpdated>state.acceptance.closeTime&&(m.close-state.level)*sign/m.atr<=c.minExtensionAtr&&!state.retestAt){state.retestAt=now;state.retestExtreme=m.close;}
  let proof=state.acceptance,anchor=long?proof.low:proof.high,path='ACCEPTANCE';
  if(state.retestAt){
    state.retestExtreme=long?Math.min(state.retestExtreme,m.close):Math.max(state.retestExtreme,m.close);
    proof=recoveryProof('BREAKOUT',direction,f,c,state.retestAt,now,{breakoutEvidence:state});
    if(!proof||proof.openTime<state.acceptance.closeTime)return {reason:'BREAKOUT_WAITING_CLOSED_RETEST_RECOVERY',constructionState:'IMMATURE'};
    anchor=long?Math.min(state.retestExtreme,proof.low):Math.max(state.retestExtreme,proof.high);path='RETEST_RECLAIM';
  }else{
    if(state.retestRequired)return {reason:'BREAKOUT_OVEREXPANDED_RETEST_REQUIRED',constructionState:'IMMATURE'};
    // A direct acceptance must expose a local invalidation at the broken edge.
    // No fallback to the distant opposite extreme of the compression.
    if((state.level-anchor)*sign<0)return {reason:'BREAKOUT_LOCAL_INVALIDATION_NOT_OBSERVED',constructionState:'IMMATURE'};
  }
  if(now-proof.closeTime>c.microMaxAgeSeconds*1000)return {reason:'BREAKOUT_WAITING_FRESH_CLOSED_ACCEPTANCE',constructionState:'IMMATURE'};
  return {anchor,proof,path,state,breakoutEvidence:{level:state.level,rangeKnownAt:state.rangeKnownAt,rangeHigh:state.rangeHigh,rangeLow:state.rangeLow,compression:state.compression,
    currentAtr:m.atr,referenceAtr:m.referenceAtr,atrExpansionRatio:m.atrExpansionRatio,stopAnchor:anchor,stopSource:path==='ACCEPTANCE'?'CLOSED_ACCEPTANCE_EXTREME':'OBSERVED_RETEST_EXTREME',
    path,acceptanceClosedAt:state.acceptance.closeTime,retestAt:state.retestAt??null,structureClosedAt:proof.closeTime}};
}
function createSignal(engine,symbol,selected,regime,f,market,p,now){
  const name=selected.strategy,c=p.strategyPolicies[name],m=f['5m'],l=f['5mClosed']?.local,long=selected.direction==='LONG';
  if(!l)return {reason:'LOCAL_CONTEXT_INCOMPLETE'};
  let direction=selected.direction,trace,meanReversionEvidence,breakoutEvidence,anchor,target,structureSource,proof,breakoutPlan,rangePlan,observation={};
  if(name==='TREND_PULLBACK'){
    const ctx=context(f,p,direction);
    if(!ctx.valid||ctx.kind!=='TREND')return {reason:'SCALP_LOCAL_TREND_REQUIRED'};
    const prior=engine.pullbackTrace.states.get(symbol);
    if(prior?.alphaRecoveryEvent&&now-prior.alphaRecoveryEvent.at>c.recoveryFreshnessMinutes*60000){engine.pullbackTrace.states.delete(symbol);return {reason:'SCALP_RECOVERY_EXPIRED',setupTrace:prior};}
    const sign=long?1:-1,near=Math.abs(m.close-m.ema20)/m.atr<=1;
    const recovery=Boolean(prior?.pullbackStartedAt&&(m.close-(prior.localHighLowBeforePullback-sign*prior.maxPullbackDepth))*sign>0);
    trace=engine.pullbackTrace.observe(symbol,direction,f,now,near,recovery);
    const stored=engine.pullbackTrace.states.get(symbol);
    if(stored.scalpDepth!==trace.maxPullbackDepth){delete stored.alphaRecoveryEvent;stored.scalpDepth=trace.maxPullbackDepth;}
    if(trace.stage==='RECOVERY_CONFIRMED'&&recovery&&trace.priceRecoveryEvent&&trace.priceRecoveryEvent.at-trace.pullbackStartedAt>=c.minPullbackDurationSeconds*1000&&!stored.alphaRecoveryEvent)stored.alphaRecoveryEvent={...trace.priceRecoveryEvent};
    let event=stored.alphaRecoveryEvent;
    if(!event||trace.maxPullbackDepth/m.atr<c.minLocalPullbackAtr)return {reason:'SCALP_PULLBACK_NOT_MATURE',setupTrace:trace};
    if(trace.maxPullbackDepth/m.atr>1.4)return {reason:'PULLBACK_CORRECTION_TOO_DEEP',setupTrace:trace};
    structureSource=structure(f,direction,trace.pullbackStartedAt,now)||'DIRECTIONAL_IMPULSE_OBSERVED_CORRECTION';
    if((long?l.impulseLongAtr:l.impulseShortAtr)<c.minPriorImpulseAtr||ctx.localOpposed)return {reason:'SCALP_IMPULSE_OR_LOCAL_STRUCTURE_MISSING',setupTrace:trace};
    anchor=trace.localHighLowBeforePullback-sign*trace.maxPullbackDepth;
    proof=recoveryProof(name,direction,f,c,trace.correctionObservedAt??trace.pullbackStartedAt,now,{},provisionalRearm(engine,symbol));
    if(!proof)return {reason:'PULLBACK_WAITING_CLOSED_RECOVERY',constructionState:'IMMATURE',setupTrace:trace};
    // Closed observations can reveal an actual extreme missed between quotes.
    if(proof.openTime>=trace.pullbackStartedAt)anchor=long?Math.min(anchor,proof.low):Math.max(anchor,proof.high);
    const observedDepth=(trace.localHighLowBeforePullback-anchor)*sign;
    if(observedDepth>stored.maxPullbackDepth){
      // Remember a real closed extreme after this certificate expires too.
      // Its own directional close proves recovery; do not demand another bar.
      stored.maxPullbackDepth=observedDepth;stored.scalpDepth=observedDepth;
      stored.closedExtremeObservedAt=proof.receivedAt;stored.closedExtremeCandleAt=proof.closeTime;
      event={at:proof.closeTime,from:anchor,to:proof.close,source:'OBSERVED_CLOSED_RECOVERY'};
      stored.alphaRecoveryEvent=event;stored.priceRecoveryEvent=event;
    }
    trace={...trace,diagnosticOnly:false,recoveryEventAt:event.at,priceRecoveryEvent:event,pullbackDurationMs:event.at-trace.pullbackStartedAt,pullbackExtreme:trace.localHighLowBeforePullback-sign*trace.maxPullbackDepth,depthAtr:trace.maxPullbackDepth/m.atr,depthTimeframe:'5m'};
    trace.pullbackExtreme=anchor;trace.maxPullbackDepth=(trace.localHighLowBeforePullback-anchor)*sign;
    if(trace.maxPullbackDepth/m.atr>1.4)return {reason:'PULLBACK_CORRECTION_TOO_DEEP',constructionState:'INVALID',setupTrace:trace};
    if(now-event.at>c.recoveryFreshnessMinutes*60000)return {reason:'SCALP_RECOVERY_EXPIRED',setupTrace:trace};
  }else if(name==='MEAN_REVERSION'){
    const state=engine.context(symbol),range=reversionRange(f),span=range.rangeHigh-range.rangeLow,position=(m.close-range.rangeLow)/span;
    if(!(range.efficiency<=.4&&range.lowerTouches>=2&&range.upperTouches>=2))return {reason:'MR_RANGE_NOT_CORROBORATED'};
    const signal=state.evaluate({symbol,rsi:m.rsi,triggerAllowed:false},{...c,requireFreshCrossing:false,maxExtremeTimeMs:c.extremeValidityMinutes*60000,allowLong:position>0&&position<=c.maxRangePositionLong,allowShort:position<1&&position>=c.minRangePositionShort},now);
    const candidate=state.candidate;if(!candidate)return {reason:'MR_WAITING_RSI_EXTREME',transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:{status:state.status,rsi:m.rsi,rangePosition:position,allowLong:position>0&&position<=c.maxRangePositionLong,allowShort:position<1&&position>=c.minRangePositionShort}};
    if(signal.armed){Object.assign(candidate,{extremePrice:m.close,rangeLow:range.rangeLow,rangeHigh:range.rangeHigh,rangeMid:(range.rangeLow+range.rangeHigh)/2,rangeSource:range.rangeSource,rangeObservedAt:now});signal.armed={...candidate};}
    if(m.close<candidate.rangeLow||m.close>candidate.rangeHigh){state.invalidate('MR_RANGE_CHANGED');return {reason:'MR_RANGE_CHANGED',transition:state.lastTransition,strategyState:{status:state.status,candidateId:candidate.candidateId,rangeLow:candidate.rangeLow,rangeHigh:candidate.rangeHigh,currentRangeLow:l.rangeLow,currentRangeHigh:l.rangeHigh,rsi:m.rsi}};}
    observation={transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:{status:state.status,candidateId:candidate.candidateId,enteredAt:candidate.enteredAt,rsi:m.rsi,extremeRsi:candidate.extremeValue,rangePosition:position,rangeLow:candidate.rangeLow,rangeHigh:candidate.rangeHigh,midpoint:candidate.rangeMid}};
    direction=candidate.direction;anchor=direction==='LONG'?candidate.rangeLow:candidate.rangeHigh;target=candidate.rangeMid;
    // The chosen range, stop and first relevant target are immutable during
    // arming too. A different later range cannot rescue the same candidate.
    if(!candidate.structuralPlan){
      const side=direction==='LONG'?1:-1,objective=require('./structural-references').cap(f,direction,anchor,target,now);
      candidate.structuralPlan={stop:anchor-side*m.atr*c.localStopBufferAtr,target:objective.price,atr5m:m.atr,objective,knownAt:now};
    }
    rangePlan=candidate.structuralPlan;target=rangePlan.target;
    meanReversionEvidence={...candidate,at:candidate.rangeArmedAt,extremeRsi:candidate.extremeValue,trail:state.trail(candidate.extremeValue,direction,c),rangePosition:position};
  }else{
    if(!Number.isFinite(l.compression)||!(l.rangeHigh>l.rangeLow))return {reason:'SCALP_COMPRESSION_CHANGED'};
    breakoutPlan=breakoutStructure(engine,symbol,direction,f,c,p,now);
    if(breakoutPlan.reason)return breakoutPlan;
    ({anchor,proof,breakoutEvidence}=breakoutPlan);structureSource=breakoutEvidence.stopSource;
  }
  const sign=direction==='LONG'?1:-1,stop=rangePlan?.stop??anchor-sign*m.atr*c.localStopBufferAtr;
  const recoveredPrice=proof?.close??m.close,stopAtr=Math.abs(recoveredPrice-stop)/m.atr,stopPct=Math.abs(recoveredPrice-stop)/recoveredPrice;
  if(name==='TREND_PULLBACK'&&(stopAtr<c.minLocalStopAtr||stopPct<.001))return {reason:'PULLBACK_RECOVERY_NOT_SEPARATED_FROM_INVALIDATION',constructionState:'IMMATURE',setupTrace:trace};
  if(name==='TREND_PULLBACK'){
    const reference=trace.priorImpulseTarget??trace.localHighLowBeforePullback,nominal=recoveredPrice+sign*c.targetR*Math.abs(recoveredPrice-stop);
    target=sign>0?Math.min(nominal,reference):Math.max(nominal,reference);
  }
  if(name==='BREAKOUT'){const measured=breakoutEvidence.level+sign*(breakoutEvidence.rangeHigh-breakoutEvidence.rangeLow),risk=Math.abs(recoveredPrice-stop);target=sign>0?Math.min(recoveredPrice+c.targetR*risk,measured):Math.max(recoveredPrice-c.targetR*risk,measured);}
  // The target is frozen once. Additional nominal R never exceeds known
  // structure or the existing travel limit, and never moves with admission.
  if(name!=='MEAN_REVERSION')target=sign>0?Math.min(target,m.close+c.maxTargetAtr5m*m.atr):Math.max(target,m.close-c.maxTargetAtr5m*m.atr);
  const structuralObjective=rangePlan?.objective??require('./structural-references').cap(f,direction,m.close,target,now);
  target=structuralObjective.price;
  if(observation.strategyState)Object.assign(observation.strategyState,{entry:m.close,stop,target,grossRR:(target-m.close)*sign/((m.close-stop)*sign),earlyEconomics:earlyEconomics({strategy:name,direction,entryReference:m.close,stopPrice:stop,referenceTarget:target},p,now)});
  const localSetup={model:MODEL,at:now,structureSource:structureSource||'LOCAL_RANGE',invalidationLevel:anchor,rangeLow:meanReversionEvidence?.rangeLow??l.rangeLow,rangeHigh:meanReversionEvidence?.rangeHigh??l.rangeHigh,rangeSource:meanReversionEvidence?.rangeSource??'PRIOR_12_CLOSED_5M',compression:l.compression,rangeClosedAt:l.lastCloseAt,
    structureClosedAt:proof?.closeTime??(structureSource==='CLOSED_5M_SWING'?l.lastCloseAt:null),
    contextRegime:regime.name,...(name==='MEAN_REVERSION'?{rangeContext:regime.rangeContext}:{}),stopBufferAtr:c.localStopBufferAtr,targetBasis:name==='MEAN_REVERSION'?'FROZEN_RANGE_MIDPOINT':'KNOWN_15M_REFERENCE_OR_PRIOR_MEASURED_MOVE',atr5m:rangePlan?.atr5m??m.atr,expectedHorizonMinutes:Math.abs(target-m.close)/m.atr*5,horizonModel:'ATR_TRAVEL_PROXY_NOT_A_FORECAST'};
  localSetup.structuralObjective=structuralObjective;
  if(proof)localSetup.recoveryPriceReference={price:proof.close,closeTime:proof.closeTime,receivedAt:proof.receivedAt};
  if(structuralObjective.capped)localSetup.targetBasis='FIRST_SIGNIFICANT_CLOSED_5M_15M_REFERENCE';
  if(name==='BREAKOUT')localSetup.breakoutLevel=breakoutEvidence.level;
  if(name==='TREND_PULLBACK'){localSetup.priorImpulseAtr=trace.priorImpulseAtr??(long?l.impulseLongAtr:l.impulseShortAtr);localSetup.targetBasis='RECOVERY_TOWARD_KNOWN_PRIOR_IMPULSE';}
  localSetup.entryPlanVersion=require('./entry-window').VERSION;
  const draft={strategy:name,direction,entryReference:m.close,stopPrice:stop,referenceTarget:target,localSetup,setupTrace:trace,meanReversionEvidence,breakoutEvidence,
    timestamp:now,validUntil:now+p.opportunityTtlMinutes*60000,spreadPct:market.spreadPct,quoteVolume:market.quoteVolume,volatility:m.atrPct};
  const recoveryBoundary=require('./structural-references').recoveryBoundary(draft);
  if(recoveryBoundary&&(m.close-recoveryBoundary.price)*sign<=0)return {reason:'PULLBACK_RECOVERY_INVALIDATED',setupTrace:trace,...observation};
  const entryWindow=require('./entry-window').evaluate(draft,f,p,now);
  if(observation.strategyState)observation.strategyState.entryWindow=entryWindow;
  // Do not manufacture a persisted Opportunity for a plan with no admissible
  // price. RSI/trace observations remain available; an existing episode below
  // is never rebuilt or retargeted when its current interval becomes empty.
  if(!entryWindow.nonempty)return {reason:entryWindow.status==='INCOMPLETE'?entryWindow.reason:'ENTRY_PLAN_NO_FEASIBLE_WINDOW',constructionState:'INFEASIBLE',entryWindow,setupTrace:trace,...observation};
  const entryRegime=name==='MEAN_REVERSION'?{...regime,name:'RANGE',confidence:regime.rangeContext?.valid?regime.rangeContext.quality:regime.confidence}:regime;
  const op=require('./strategies').opportunity({symbol,strategy:name,direction,regime:entryRegime,features:f,market,entry:m.close,stop,target,policy:p,now});
  if(!op)return {reason:'SCALP_INVALID_GEOMETRY',entryWindow,...observation};
  Object.assign(op,{setupTrace:trace,meanReversionEvidence,breakoutEvidence,localSetup,referenceTarget:target,scoreExpectedRR:Math.abs(target-m.close)/Math.abs(m.close-stop),exitPolicy:require('./alpha').exitPolicy(c,name)});
  op.featuresSnapshot.localSetup=localSetup;
  op.featuresSnapshot.entryWindow=entryWindow;
  if(breakoutPlan){
    breakoutPlan.state.publishedAt=now;
    op.validUntil=Math.min(op.validUntil,breakoutPlan.state.expiresAt);
    op.microEntry={version:1,startedAt:breakoutEvidence.rangeKnownAt,stage:breakoutPlan.path==='ACCEPTANCE'?'ACCEPTANCE_CONFIRMED':'RECLAIM_CONFIRMED',path:breakoutPlan.path,
      triggerBasis:'CLOSED_ACCEPTANCE_PRICE',candle:{...proof},triggerLevel:proof.close,retestAt:breakoutPlan.state.retestAt,retestPrice:breakoutPlan.state.retestExtreme,retestRequired:Boolean(breakoutPlan.state.retestRequired),events:[]};
  }
  return {opportunity:op,setupTrace:trace,...observation};
}
function checks(op,regime,f,p,now,v,stage='DETECTION_REVALIDATION'){
  regime=regimeForOpportunity(regime,f,p,op);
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
  const recoveryBoundary=require('./structural-references').recoveryBoundary(op);
  if(recoveryBoundary){
    const quoteProof=Number.isFinite(m.lastUpdated)&&m.lastUpdated>=Math.max(op.timestamp,op.setupTrace?.recoveryEventAt||0)&&m.lastUpdated<=now&&now-m.lastUpdated<=60000&&(m.close-recoveryBoundary.price)*sign<=0;
    const candleProof=require('./micro-entry').closedCandles(f,op.timestamp,now,false,480000).find(c=>(sign>0?c.low<=recoveryBoundary.price:c.high>=recoveryBoundary.price));
    if(quoteProof||candleProof)return {valid:false,reasons:['PULLBACK_RECOVERY_INVALIDATED'],volume:v,viabilityEvidence:{at:now,recoveryBoundary,observedPrice:m.close,quoteAt:quoteProof?m.lastUpdated:null,closedBreachAt:candleProof?.closeTime??null}};
  }
  const obstacle=require('./structural-references').nearest(f,op.direction,m.close,now);
  // A newly confirmed obstacle cannot silently retarget this episode. Wait for
  // a closed acceptance through it, or expire normally. Ignore the target's
  // own noise zone to avoid blocking on two witnesses of the same reference.
  if(obstacle&&(op.referenceTarget-obstacle.price)*sign>c.localStopBufferAtr*(e.atr5m??m.atr))reject('STRUCTURAL_TARGET_OBSTRUCTED');
  if(regime.name!==op.regime&&!(op.strategy==='MEAN_REVERSION'&&meanReversionEligible(regime)))reject(['UNCERTAIN','RANGE'].includes(regime.name)&&op.strategy!=='MEAN_REVERSION'?'SCALP_REGIME_UNCERTAIN':'SCALP_REGIME_CHANGED');
  const rr=(op.referenceTarget-m.close)*sign/((m.close-op.stopPrice)*sign),stopAtr=Math.abs(m.close-op.stopPrice)/m.atr,targetAtr=Math.abs(op.referenceTarget-m.close)/m.atr;
  if((op.referenceTarget-m.close)*sign<=0)reject('SCALP_TARGET_ALREADY_REACHED');
  const entryWindow=require('./entry-window').evaluate(op,f,p,now);
  for(const code of entryWindow.violations||[])reject(code);
  if(!entryWindow.nonempty)reject(entryWindow.status==='INCOMPLETE'?entryWindow.reason:'ENTRY_WINDOW_EMPTY');
  if(!v.reliable||v.pace<c.minParticipationRatio)reject('SCALP_PARTICIPATION_INSUFFICIENT');
  if(op.strategy==='TREND_PULLBACK'){
    const ctx=context(f,p,op.direction),t=op.setupTrace;
    if(!ctx.valid||ctx.kind!=='TREND')reject(ctx.code==='PASS'?'SCALP_LOCAL_TREND_REQUIRED':ctx.code);
    if(sign>0?l.lowerHigh&&!l.higherLow:l.higherLow&&!l.lowerHigh)reject('SCALP_LOCAL_STRUCTURE_MISSING');
    if((e.priorImpulseAtr??(sign>0?l.impulseLongAtr:l.impulseShortAtr))<c.minPriorImpulseAtr)reject('SCALP_PRIOR_IMPULSE_MISSING');
    if(!t||t.maxPullbackDepth/(e.atr5m??m.atr)<c.minLocalPullbackAtr||t.maxPullbackDepth/(e.atr5m??m.atr)>1.4||!(t.recoveryEventAt>t.pullbackStartedAt)||t.recoveryEventAt>now)reject('SCALP_PULLBACK_NOT_MATURE');
    if(t&&now-t.recoveryEventAt>c.recoveryFreshnessMinutes*60000)reject('SCALP_RECOVERY_EXPIRED');
  }else if(op.strategy==='MEAN_REVERSION'){
    const r=op.meanReversionEvidence,position=(m.close-e.rangeLow)/(e.rangeHigh-e.rangeLow);
    if(!meanReversionEligible(regime)||!r||!Number.isFinite(r.at)||r.at>now||now-(r.enteredAt??r.at)>=c.extremeValidityMinutes*60000)reject('SCALP_RANGE_CONTEXT_INVALID');
    if(!Number.isFinite(r?.extremePrice)||(r.extremePrice-e.invalidationLevel)*sign<0)reject('MR_EXTREME_BREACHED_LOCAL_ANCHOR');
    if(m.close<e.rangeLow||m.close>e.rangeHigh)reject('MR_RANGE_CHANGED');
    if(!(position>0&&position<1))reject('SCALP_RANGE_EXTREME_LOST');
  }else{
    const b=op.breakoutEvidence;
    if(b.level!==(e.breakoutLevel??e.invalidationLevel))reject('SCALP_SETUP_IDENTITY_CHANGED');
    const ctx=context(f,p,op.direction,b);
    if(!ctx.valid)reject(ctx.stronglyOpposed?'HTF_STRONGLY_OPPOSED':ctx.macroOpposed?'MACRO_EXPANSION_OPPOSED':'SCALP_LOCAL_DIRECTION_INVALID');
    if(!Number.isFinite(b.compression??e.compression))reject('SCALP_COMPRESSION_CHANGED');
    // The closed acceptance/reclaim and current trigger prove expansion.
    // ATR14/reference is lagging quality; it is not another continuation gate.
  }
  const viabilityEvidence={at:now,strategy:op.strategy,direction:op.direction,policyFingerprint:p.policyFingerprint,context:{...context(f,p,op.direction,op.strategy==='BREAKOUT'?op.breakoutEvidence:undefined),applies:op.strategy!=='MEAN_REVERSION',marketRegime:regime.marketRegime??regime.name,reference:op.strategy==='BREAKOUT'?'FROZEN_LEVEL_AND_COMPRESSION':'CURRENT_CONTEXT'},setup:{...e,stopAtr5m:stopAtr,targetAtr5m:targetAtr,volumePace:v.pace},rewardRisk:{grossRR:rr,entryReference:m.close,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,initialRiskPerUnit:(m.close-op.stopPrice)*sign,rrDenominator:(m.close-op.stopPrice)*sign,ATR5m:m.atr,ATR15m:s.atr,observedAt:now}};
  // Preserve the actual failed observation, not the last passing tick. This
  // evidence is diagnostic only; all admission thresholds above stay intact.
  if(reasons.includes('SCALP_GEOMETRY_INVALID'))viabilityEvidence.rejectionEvidence=require('./decision-observability').grossRrRejection(op,viabilityEvidence.rewardRisk,stage);
  if(reasons.includes('ENTRY_WINDOW_NET_INSUFFICIENT'))viabilityEvidence.rejectionEvidence={
    ...require('./decision-observability').grossRrRejection(op,viabilityEvidence.rewardRisk,stage),reason:'NET_RISK_REWARD_INSUFFICIENT',
    projectedFillAtRejection:entryWindow.projectedEntry,projectedFillStatus:'SHARED_ENTRY_WINDOW_PROJECTION',
    netGainLossRatio:entryWindow.netGainLossRatio,minimumNetGainLossRatio:entryWindow.minimumNetGainLossRatio};
  viabilityEvidence.earlyEconomics=earlyEconomics({...op,entryReference:m.close},p,now);
  viabilityEvidence.entryWindow=entryWindow;
  viabilityEvidence.structuralPath={obstacle,recoveryBoundary};
  return {valid:!reasons.length,reasons,rr,volume:v,viabilityEvidence};
}
// Scalar, quantity-independent diagnosis. No REST, DB, simulated fill or approval.
// This upper bound omits adverse execution; the final full-plan gate remains.
function earlyEconomics(op,p,now){
  if(require('./live-fees').criterion(p,op.strategy).kind==='NET_GAIN_LOSS'){
    const result=require('./live-fees').economicViability(op,p,{quantity:1,fillPrice:op.entryReference,now});
    const outcomes=result.evidence.netOutcomes||{};
    return {at:now,status:result.accepted?'REQUIRES_FULL_ADMISSION':'NET_OUTCOME_INSUFFICIENT_AT_REFERENCE',
      quantity:1,netGainLossRatio:outcomes.netGainLossRatio,estimatedNetTargetGainUsd:outcomes.estimatedNetTargetGainUsd,
      estimatedNetStopLossUsd:outcomes.estimatedNetStopLossUsd,breakEvenWinRatePct:outcomes.breakEvenWinRatePct,
      minimum:result.evidence.admissionCriterion?.minimum,admission:false,omits:'ENTRY_SLIPPAGE_FUNDING_DEPTH_RISK'};
  }
  const sign=op.direction==='LONG'?1:-1,entry=Number(op.entryReference),stop=Number(op.stopPrice),target=Number(op.referenceTarget??op.targetCandidates?.[0]),unit=(entry-stop)*sign;
  const c=p.strategyPolicies[op.strategy],fraction=c.partialAtR>0?Number(c.partialFraction):0,fee=Number(p.liveFeeEstimatePct)/100;
  if(!(unit>0)||![entry,stop,target,fraction,fee].every(Number.isFinite))return {at:now,status:'INVALID_INPUT',admission:false};
  const partial=entry+sign*unit*Number(c.partialAtR||0),exit=partial*fraction+target*(1-fraction),gross=(exit-entry)*sign/unit,cost=(entry+exit)*fee/unit,net=gross-cost;
  return {at:now,status:net<p.minRiskReward?'FEE_ONLY_INSUFFICIENT_AT_REFERENCE':'REQUIRES_FULL_ADMISSION',grossR:gross,feeOnlyNetR:net,feeCostR:cost,shortfallR:Math.max(0,p.minRiskReward-net),stopPct:unit/entry*100,targetPct:(target-entry)*sign/entry*100,omits:'ENTRY_SLIPPAGE_EXIT_RESERVE_FUNDING_DEPTH_RISK',admission:false};
}
function qualities(op,f,regime,c,now,v){
  const structureGood=structure(f,op.direction,op.setupTrace?.pullbackStartedAt,now)||['CLOSED_5M_SWING','CLOSED_1M_SWINGS','CLOSED_1M_RECLAIM'].includes(op.localSetup?.structureSource),pace=v.pace||0;
  const m=f['5m'],micro=op.microEntry?.candle?microQuality(op.microEntry.candle,f,c,op.strategy):null;
  const depth=op.setupTrace?.maxPullbackDepth/m.atr,ext=op.breakoutEvidence?Math.abs(m.close-op.breakoutEvidence.level)/m.atr:0;
  const setup=op.strategy==='TREND_PULLBACK'?90-Math.abs(depth-.75)*30-Math.abs(m.close-m.ema20)/m.atr*10:
    op.strategy==='BREAKOUT'?90-op.breakoutEvidence.compression/c.maxCompression*25-ext/c.maxExtensionAtr*15+Math.min(10,m.atrExpansionRatio/c.minAtrExpansionRatio*10):60+Math.abs(op.meanReversionEvidence.extremeRsi-50);
  return {setupQuality:clamp(setup),structureQuality:op.strategy==='TREND_PULLBACK'?(structureGood?85:0):80,
    momentumQuality:micro?clamp((micro.bodyRatio*40+micro.closeLocation*20)*(.7+.3*micro.rangeQuality)+Math.min(30,Math.max(0,m.roc5*(op.direction==='LONG'?1:-1))*30)+(op.microEntry.ready?10:0)):40,
    volumeQuality:clamp(pace/Math.max(c.minVolumeRatio||c.minParticipationRatio,1e-12)*40+(micro?.volumeRatio==null?0:Math.min(15,micro.volumeRatio/Math.max(c.microMinVolumeRatio,1e-12)*15))),volatilitySuitability:70};
}
module.exports={MODEL,weights,overrides,localFeatures,closedReversionRange,reversionRange,context,classify,meanReversionEligible,regimeForOpportunity,microQuality,marginBudget,qualityMultiplier,structure,createSignal,checks,qualities,earlyEconomics};
