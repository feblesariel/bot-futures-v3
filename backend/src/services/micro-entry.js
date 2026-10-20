// Structural certificates are part of one persisted Opportunity episode.
// Only exchange-confirmed closed candles observed by the shared stream qualify.
const MINUTE = 60000;
const {breakoutOverexpansionAtr}=require('./algorithm-contract');
const certificateAfter=state=>Math.max(state.startedAt,state.retestAt||0,state.rearmAt||0);
function requireRetest(state,range,now){
  state.knownCurrent5mRangeAtr=range;state.retestRequired=true;state.ready=false;
  state.reason='BREAKOUT_OVEREXPANDED_RETEST_REQUIRED';
  delete state.candle;delete state.triggerLevel;delete state.triggerCrossAt;
  if(state.stage!=='WAITING_RETEST'){state.stage='WAITING_RETEST';(state.events||=[]).push({stage:state.stage,at:now});}
  return state;
}
const signOf = op => op.direction === 'LONG' ? 1 : -1;
// The only strategy-specific certificate authority. Shape is shared; the
// actual recovery/rejection/acceptance has exactly one causal proof.
function historicalMicroQuality(candle,f,c,strategy){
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
function strategyCertificate(op,candle,f,rules,now){
  const sign=signOf(op),quality=historicalMicroQuality(candle,f,rules,op.strategy);
  if(!quality.valid||(candle.close-candle.open)*sign<=0)return false;
  if(op.strategy==='BREAKOUT')return (candle.close-op.breakoutEvidence.level)*sign>0;
  if(op.strategy==='MEAN_REVERSION'){
    const e=op.localSetup||op.featuresSnapshot?.localSetup,span=e?.rangeHigh-e?.rangeLow;
    if(!(span>0))return false;
    const edge=sign>0?e.rangeLow+span*rules.maxRangePositionLong:e.rangeLow+span*rules.minRangePositionShort;
    return candle.close>e.rangeLow&&candle.close<e.rangeHigh&&(sign>0?candle.low<=edge&&candle.close>candle.low:candle.high>=edge&&candle.close<candle.high);
  }
  const prior=closedCandles(f,0,now,false,15*MINUTE).filter(x=>x.closeTime<=candle.openTime&&x.eventTime<=candle.eventTime&&x.receivedAt<=candle.receivedAt).sort((a,b)=>a.openTime-b.openTime);
  const previous=prior.at(-1);
  if(!previous||previous.closeTime!==candle.openTime)return false;
  const breakPrevious=(candle.close-(sign>0?previous.high:previous.low))*sign>0;
  const history=prior.slice(-60);
  let reclaim=false;
  if(history.length>=9&&history.every((b,i)=>!i||b.openTime===history[i-1].openTime+MINUTE)){
    let ema=history.slice(0,9).reduce((sum,b)=>sum+b.close,0)/9;for(const b of history.slice(9))ema+=.2*(b.close-ema);
    const next=ema+.2*(candle.close-ema);
    reclaim=(previous.close-ema)*sign<=0&&(candle.close-next)*sign>0;
  }
  return breakPrevious||reclaim;
}
function knownRange(f) {
  const m = f?.['5m'];
  return Number.isFinite(m?.atr) && m.atr > 0 && Number.isFinite(m.high) && Number.isFinite(m.low) && m.high>=m.low ? (m.high-m.low)/m.atr : null;
}
function closedCandles(f, after, now, closeAfter=false,maxAge=MINUTE*2) {
  return (f?.microCandles || []).filter(c => c.closed === true && (closeAfter?c.closeTime>after:c.openTime>=after) && c.closeTime === c.openTime+MINUTE && c.closeTime <= now &&
    c.eventTime >= c.closeTime && c.eventTime <= now && c.receivedAt>=c.closeTime && c.receivedAt <= now && now-c.receivedAt <= maxAge &&
    [c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v)&&v>0) && c.high>=Math.max(c.open,c.close) && c.low<=Math.min(c.open,c.close));
}
function advance(op, f, policy, now) {
  const sign=signOf(op),price=f['5m'].close,range=knownRange(f),c=policy.strategyPolicies[op.strategy];
  const scalp=require('./scalping'),maxAge=c.microMaxAgeSeconds*1000;
  const entryWindow=require('./entry-window'),window=entryWindow.evaluate(op,f,policy,now);
  const postClosePrice=candle=>Number.isFinite(f['5m'].lastUpdated)&&f['5m'].lastUpdated>candle.closeTime&&f['5m'].lastUpdated<=now&&now-f['5m'].lastUpdated<=MINUTE;
  const structureKnown=candle=>op.strategy!=='TREND_PULLBACK'||candle.closeTime>=Number(op.localSetup?.structureClosedAt||0);
  const eligible=(data,after)=>closedCandles(data,after,now,true).filter(candle=>candle.openTime>=(state.rearmAt||0)&&structureKnown(candle)&&now-candle.receivedAt<=maxAge&&now-candle.closeTime<=maxAge&&strategyCertificate(op,candle,f,c,now)&&entryWindow.triggerFits(candle,op.direction,window));
  const rangeAt=op.breakoutEvidence?.rangeKnownAt;
  const start=op.strategy==='TREND_PULLBACK'?(op.setupTrace.correctionObservedAt??op.setupTrace.recoveryEventAt):op.strategy==='MEAN_REVERSION'?op.meanReversionEvidence.at:
    Number.isFinite(rangeAt)&&rangeAt<=op.timestamp?rangeAt:op.timestamp;
  const state=structuredClone(op.microEntry || {version:1,startedAt:start,stage:op.strategy==='BREAKOUT'?'WAITING_ACCEPTANCE':op.strategy==='TREND_PULLBACK'?'WAITING_MICRO_CONTINUATION':'WAITING_REVERSAL',events:[]});
  state.certificateBoundary=state.rearmAt?'OPEN_AFTER_REARM_CLOSE_AFTER_CAUSAL_MILESTONE':'CLOSE_AFTER_CAUSAL_MILESTONE';
  // An observed close is the accepted price. A later current price must exceed
  // it; a wick high/low is not a second mandatory continuation confirmation.
  if(state.triggerBasis!=='CLOSED_ACCEPTANCE_PRICE'){
    delete state.candle;delete state.triggerLevel;delete state.triggerCrossAt;
    state.ready=false;state.triggerBasis='CLOSED_ACCEPTANCE_PRICE';
  }
  if(!op.microEntry)state.events.push({stage:state.stage,at:now});
  const event=(stage,evidence={})=>{if(state.stage!==stage){state.stage=stage;state.events.push({stage,at:now,...evidence});}};
  // Re-select a newly observed close after an expired certificate, in this episode.
  if(state.candle&&!eligible({microCandles:[state.candle]},certificateAfter(state)).length){delete state.candle;delete state.triggerLevel;delete state.triggerCrossAt;state.ready=false;}
  state.knownCurrent5mRangeAtr=range;
  if(op.strategy==='BREAKOUT') {
    const level=op.breakoutEvidence.level,extension=(price-level)*sign/f['5m'].atr;
    if(range===null){state.ready=false;state.reason='KNOWN_CURRENT_5M_RANGE_UNAVAILABLE';return state;}
    if(range>breakoutOverexpansionAtr&&!state.retestAt)requireRetest(state,range,now);
    // The closing observation that publishes an acceptance is not a later
    // return to the level. Only a subsequent observed quote can prove retest.
    const laterQuote=f['5m'].lastUpdated>Math.max(op.timestamp,state.candle?.closeTime||0);
    if(extension<=c.minExtensionAtr&&!state.retestAt&&laterQuote){state.retestAt=now;state.retestPrice=price;state.retestExtensionAtr=extension;delete state.candle;delete state.triggerLevel;delete state.triggerCrossAt;event('WAITING_RECLAIM',{price,extension});}
    const after=certificateAfter(state);
    for(const candle of eligible(f,after)) {
      if((candle.close-candle.open)*sign<=0 || (candle.close-level)*sign<=0)continue;
      if(state.candle)break;
      state.candle={...candle};state.brokenLevel=level;state.closeDistanceFromLevel=(candle.close-level)*sign;state.closeDistanceAtr5m=state.closeDistanceFromLevel/f['5m'].atr;
      if(state.retestAt){state.triggerLevel=entryWindow.triggerPrice(candle,op.direction);state.path='RETEST_RECLAIM';event('RECLAIM_CONFIRMED');}
      else if(!state.retestRequired){state.triggerLevel=entryWindow.triggerPrice(candle,op.direction);state.path='ACCEPTANCE';event('ACCEPTANCE_CONFIRMED');}
      else delete state.candle;
    }
    state.ready=Boolean(state.candle && postClosePrice(state.candle) && now>state.candle.closeTime && (!state.retestRequired||state.retestAt) && (price-state.triggerLevel)*sign>0);
    if(state.ready){
      state.triggerCrossAt ||= f['5m'].lastUpdated;
      if(!state.events.some(e=>e.stage==='BREAKOUT_TRIGGER_CONFIRMED'&&e.candleClosedAt===state.candle.closeTime))
        state.events.push({stage:'BREAKOUT_TRIGGER_CONFIRMED',at:state.triggerCrossAt,candleClosedAt:state.candle.closeTime});
    }
  } else {
    for(const candle of eligible(f,certificateAfter(state))) {
      if(!state.candle&&(candle.close-candle.open)*sign>0){state.candle={...candle};state.triggerLevel=entryWindow.triggerPrice(candle,op.direction);event(op.strategy==='TREND_PULLBACK'?'MICRO_CONTINUATION_SELECTED':'PRICE_REJECTION_CONFIRMED');break;}
    }
    state.ready=Boolean(state.candle&&postClosePrice(state.candle)&&now>state.candle.closeTime&&(price-state.triggerLevel)*sign>0);
    if(state.ready){state.triggerCrossAt ||= f['5m'].lastUpdated;event(op.strategy==='TREND_PULLBACK'?'MICRO_CONTINUATION_CONFIRMED':'REVERSAL_CONFIRMED');}
  }
  state.observedAt=now;state.freshnessMs=state.candle?now-state.candle.receivedAt:null;
  if(state.candle&&now<=state.candle.closeTime)state.ready=false;
  if(f.microQuality?.fresh===false){state.ready=false;state.reason='MICRO_STREAM_STALE';}
  // A previously selected certificate must remain fresh, even after restart.
  if(state.candle && (state.candle.closeTime>now || now-state.candle.receivedAt>maxAge || state.candle.receivedAt>now)) {state.ready=false;state.reason='MICRO_CANDLE_STALE';}
  return state;
}
function validate(op,f,policy,now) {
  if(!op.microEntry)return {valid:false,reason:'MICRO_CONFIRMATION_MISSING'};
  const state=structuredClone(op.microEntry),candle=state.candle,sign=signOf(op),price=f['5m'].close;
  state.observedAt=now;state.freshnessMs=candle?now-candle.receivedAt:null;
  const range=knownRange(f);state.knownCurrent5mRangeAtr=range;
  if(op.strategy==='BREAKOUT'&&range>breakoutOverexpansionAtr&&!state.retestAt){requireRetest(state,range,now);op.microEntry=state;if(op.featuresSnapshot)op.featuresSnapshot.microEntry=state;return {valid:false,reason:state.reason,state};}
  if(!candle||!closedCandles({microCandles:[candle]},certificateAfter(state),now,true).filter(c=>c.openTime>=(state.rearmAt||0)).length||f.microQuality?.fresh===false)return {valid:false,reason:'MICRO_CANDLE_STALE_OR_MISSING',state};
  if(op.strategy==='TREND_PULLBACK'&&candle.closeTime<Number(op.localSetup?.structureClosedAt||0))return {valid:false,reason:'MICRO_CERTIFICATE_BEFORE_STRUCTURE',state};
  if(now-candle.receivedAt>policy.strategyPolicies[op.strategy].microMaxAgeSeconds*1000||now-candle.closeTime>policy.strategyPolicies[op.strategy].microMaxAgeSeconds*1000||!(state.triggerCrossAt>candle.closeTime&&state.triggerCrossAt<=now)||!strategyCertificate(op,candle,f,policy.strategyPolicies[op.strategy],now))return {valid:false,reason:'SCALP_MICRO_QUALITY_OR_AGE',state};
  if((candle.close-candle.open)*sign<=0)return {valid:false,reason:'MICRO_CANDLE_DIRECTION_INVALID',state};
  if(op.strategy==='BREAKOUT'&&range===null)return {valid:false,reason:'KNOWN_CURRENT_5M_RANGE_UNAVAILABLE',state};
  if(op.strategy==='BREAKOUT'&&state.retestRequired&&!state.retestAt)return {valid:false,reason:'BREAKOUT_OVEREXPANDED_RETEST_REQUIRED',state};
  if(op.strategy==='BREAKOUT'&&(candle.close-op.breakoutEvidence.level)*sign<=0)return {valid:false,reason:'MICRO_ACCEPTANCE_INVALID',state};
  if(!Number.isFinite(f['5m'].lastUpdated)||f['5m'].lastUpdated<=candle.closeTime||f['5m'].lastUpdated>now||now-f['5m'].lastUpdated>MINUTE)return {valid:false,reason:'SCALP_TRIGGER_PRICE_NOT_POST_CLOSE',state};
  if(state.triggerLevel!==require('./entry-window').triggerPrice(candle,op.direction,state.triggerBasis||'HIGH_LOW'))return {valid:false,reason:'MICRO_TRIGGER_INVALID',state};
  const crossed=(price-state.triggerLevel)*sign>0;
  const entryWindow=require('./entry-window'),window=entryWindow.evaluate(op,f,policy,now);
  if(!entryWindow.triggerFits(candle,op.direction,window,state.triggerBasis||'HIGH_LOW'))return {valid:false,reason:'ENTRY_WINDOW_TRIGGER_OUTSIDE',state};
  return {valid:crossed,reason:'MICRO_TRIGGER_NOT_CROSSED',state};
}
function restore(record, now=Date.now()) {
  const f=record.features||{},micro=f.microEntry;
  if(f.localSetup?.model!==require('./scalping').MODEL)return null;
  if(f.localSetup?.entryPlanVersion!==require('./entry-window').VERSION)return null;
  if(!micro||micro.version!==1||!Number.isFinite(micro.startedAt)||micro.startedAt>now||!record.decisionHistory?.activeInstance||!Number.isFinite(new Date(record.validUntil).getTime())||new Date(record.validUntil).getTime()<=now)return null;
  // Preserve the structural thesis, discard its transient micro certificate.
  // A new closed candle must OPEN after recovery; no downtime cross is inferred.
  const state=structuredClone(micro);state.ready=false;state.restoredAt=now;state.rearmAt=now;
  delete state.candle;delete state.triggerLevel;delete state.triggerCrossAt;
  state.stage=record.strategy==='BREAKOUT'?(state.retestAt?'WAITING_RECLAIM':state.retestRequired?'WAITING_RETEST':'WAITING_ACCEPTANCE'):record.strategy==='TREND_PULLBACK'?'WAITING_MICRO_CONTINUATION':'WAITING_REVERSAL';
  state.reason='POST_RESTART_NEW_MICRO_CERTIFICATE_REQUIRED';
  (state.events||=[]).push({stage:state.stage,at:now,reason:state.reason});
  return {id:record.decisionHistory.activeInstance,dbId:record.id,symbol:record.symbol,settlementAsset:record.settlementAsset,strategy:record.strategy,direction:record.direction,regime:record.regime,regimeConfidence:record.regimeConfidence,
    createdAt:new Date(record.detectedAt).toISOString(),timestamp:new Date(record.detectedAt).getTime(),validUntil:new Date(record.validUntil).getTime(),entryReference:Number(record.entryReference),stopPrice:Number(record.stopPrice),invalidationPrice:Number(record.invalidationPrice),targetCandidates:[Number(record.targetPrice)],referenceTarget:Number(record.targetPrice),
    spreadPct:record.spreadPct==null?undefined:Number(record.spreadPct),liquidity:record.liquidity==null?undefined:Number(record.liquidity),volatility:record.volatility==null?undefined:Number(record.volatility),
    featuresSnapshot:f,localSetup:f.localSetup,setupTrace:f.setupTrace,breakoutEvidence:f.breakoutEvidence,meanReversionEvidence:f.meanReversionEvidence,exitPolicy:f.exitPolicy,microEntry:state,signalStage:'DETECTED',confirmation:{...f.signalConfirmation,confirmationAt:null},reasons:record.reasons?.items||[],risks:record.risks?.items||[],warnings:record.warnings?.items||[]};
}
function fillEvidence(op,at){
  if(op.localSetup?.strategyRevision===require('./live-fees').REVISION)return {sourceCommit:op.localSetup.sourceCommit,confirmation:op.confirmation,fillObservedAt:at,entryReference:op.entryReference,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,confirmationSource:'OBSERVED_5M_CONDITIONS'};
  const state=op.microEntry,candle=state?.candle;if(!state)return null;
  const common={stage:state.stage,knownCurrent5mRangeAtr:knownRange(op.featuresSnapshot),observedAt:state.observedAt,freshnessMs:state.freshnessMs,triggerCrossAt:state.triggerCrossAt??null,candle:candle??null};
  if(op.strategy==='TREND_PULLBACK')return {...op.featuresSnapshot?.strategyTelemetry,...common,recoveryAt:state.startedAt,microTriggerLevel:state.triggerLevel,recoveryToMicroSeconds:candle?(candle.closeTime-state.startedAt)/1000:null,recoveryToFillSeconds:(at-state.startedAt)/1000,telemetryStages:op.featuresSnapshot?.telemetryStages};
  if(op.strategy==='BREAKOUT')return {...common,brokenLevel:op.breakoutEvidence.level,acceptanceCandle:state.retestAt?null:candle,retestAt:state.retestAt??null,retestPrice:state.retestPrice??null,retestExtensionAtr:state.retestExtensionAtr??null,reclaimCandle:state.retestAt?candle:null,reclaimTriggerLevel:state.triggerLevel??null,closeDistanceFromLevel:state.closeDistanceFromLevel,closeDistanceAtr5m:state.closeDistanceAtr5m,retestRequired:state.retestRequired===true};
  return {...common,...op.meanReversionEvidence,reversalTrigger:state.triggerLevel};
}
module.exports={advance,validate,restore,knownRange,closedCandles,fillEvidence,strategyCertificate};
