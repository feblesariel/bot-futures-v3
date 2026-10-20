// One setup/confirmation authority. Only cached, observed 5m data are consumed.
// Provisional quotes are bounded per symbol/strategy and never survive a gap.
const rules=Object.freeze({bars:16,minImpulseAtr:.8,minCorrectionAtr:.3,maxCorrectionAtr:1.2,
  recoveryAtr:.1,maxRecoveryExtensionAtr:.8,minBreakoutAtr:.1,acceptanceMs:3000,
  rangeEfficiency:.4,maxExpansion:1.5,maxAnchorDistanceAtr:1.5});
function summary(candles,atr,now,duration){
  const bars=candles.filter(c=>c.openTime+duration<=now).slice(-rules.bars);
  if(bars.length!==rules.bars||!(atr>0)||bars.some((c,i)=>i&&c.openTime!==bars[i-1].openTime+duration)||now-(bars.at(-1).openTime+duration)>=duration)return null;
  const high=Math.max(...bars.map(c=>c.high)),low=Math.min(...bars.map(c=>c.low)),recent=bars.slice(-3),prior=bars.slice(-6,-3);
  const mean=a=>a.reduce((s,x)=>s+x,0)/a.length,ranges=bars.map(c=>c.high-c.low);
  const travel=bars.slice(1).reduce((s,c,i)=>s+Math.abs(c.close-bars[i].close),0);
  const efficiency=travel?Math.abs(bars.at(-1).close-bars[0].close)/travel:0;
  const upperTouches=bars.filter(c=>c.high>=high-.2*atr).length,lowerTouches=bars.filter(c=>c.low<=low+.2*atr).length;
  function pullback(long){
    // Latest confirmed local turn, followed by an observed correction. The
    // impulse precedes its extreme; no unordered high/low reconstruction.
    for(let i=bars.length-2;i>=2;i--){
      const peak=long?bars[i].high:bars[i].low;
      if(!(long?peak>=bars[i-1].high&&peak>bars[i+1].high:peak<=bars[i-1].low&&peak<bars[i+1].low))continue;
      const before=bars.slice(0,i),after=bars.slice(i+1);
      if(long?after.some(c=>c.high>peak):after.some(c=>c.low<peak))continue;
      const origin=long?Math.min(...before.map(c=>c.low)):Math.max(...before.map(c=>c.high));
      const extreme=long?Math.min(...after.map(c=>c.low)):Math.max(...after.map(c=>c.high));
      return {peak,origin,extreme,peakAt:bars[i].openTime+duration,correctionAt:after[0].openTime,
        impulseAtr:Math.abs(peak-origin)/atr};
    }
    return null;
  }
  return {source:'PRIOR_16_CLOSED_5M',bars:rules.bars,lastCloseAt:bars.at(-1).openTime+duration,
    rangeLow:low,rangeHigh:high,upperTouches,lowerTouches,efficiency,
    valid:high>low&&efficiency<=rules.rangeEfficiency&&upperTouches>=2&&lowerTouches>=2,
    compression:mean(ranges.slice(-3))/Math.max(mean(ranges.slice(0,-3)),1e-12),
    // A direct breakout needs an actual recent candle at its broken edge.
    // The most recent candle elsewhere in the box is not that reference.
    upperAnchor:recent.slice().reverse().find(c=>c.high>=high-.2*atr&&c.low<high&&high-c.low<=rules.maxAnchorDistanceAtr*atr)?.low??null,
    lowerAnchor:recent.slice().reverse().find(c=>c.low<=low+.2*atr&&c.high>low&&c.high-low<=rules.maxAnchorDistanceAtr*atr)?.high??null,
    swingLow:Math.min(...recent.map(c=>c.low)),swingHigh:Math.max(...recent.map(c=>c.high)),
    higherLow:Math.min(...recent.map(c=>c.low))>Math.min(...prior.map(c=>c.low)),
    lowerHigh:Math.max(...recent.map(c=>c.high))<Math.max(...prior.map(c=>c.high)),
    lastBar:{...bars.at(-1)},pullbackLong:pullback(true),pullbackShort:pullback(false)};
}
function local(f,now=f?.['5m']?.observedAt??f?.['5m']?.lastUpdated??Date.now()){
  const s=f?.['5m']?.local;
  return s?.source==='PRIOR_16_CLOSED_5M'&&s.bars===rules.bars&&Number.isFinite(s.lastCloseAt)&&s.lastCloseAt<=now&&now-s.lastCloseAt<300000?s:null;
}
function opposition(f,direction){
  const sign=direction==='LONG'?1:-1,contract=require('./algorithm-contract');
  for(const timeframe of ['15m','1h']){
    const h=f?.[timeframe];if(!h)continue;
    // Neutral/weak/disagreeing averages are context, not a veto. Opposing
    // direction, slope, separation AND efficiency must corroborate danger.
    if((h.ema20-h.ema50)*sign<0&&h.ema20Slope*sign<=-contract.htfOppositionMinSlopePct&&
      Math.abs(h.ema20-h.ema50)/h.atr>=contract.htfOppositionMinSeparationAtr&&
      h.directionalEfficiency>=contract.htfOppositionMinEfficiency)return {valid:false,code:'STRONG_CONTEXT_OPPOSITION',timeframe};
  }
  return {valid:true,code:'PASS'};
}
function participation(m){
  const pace=Number(m?.volumePaceNormalized);
  return m?.volumePaceReliable&&Number.isFinite(pace)?pace:null;
}
function observe(engine,key,m,now,identity){
  engine.intradayObservations ||= new Map();
  // Expiry is not renewed by ticks, and storage follows existing Watch resets.
  let state=engine.intradayObservations.get(key);
  if(!state||state.identity!==identity||now-state.startedAt>=300000||now-state.updatedAt>60000){
    state={identity,startedAt:now,updatedAt:now,firstAt:m.lastUpdated,firstPrice:m.close};
    engine.intradayObservations.set(key,state);
  }
  return state;
}
function pullback(engine,symbol,direction,f,c,now){
  const m=f['5m'],s=local(f,now),long=direction==='LONG',sign=long?1:-1,pattern=long?s?.pullbackLong:s?.pullbackShort;
  if(!pattern||pattern.impulseAtr<rules.minImpulseAtr)return {reason:'PULLBACK_IMPULSE_NOT_OBSERVED'};
  const extreme=long?Math.min(pattern.extreme,m.low??m.close):Math.max(pattern.extreme,m.high??m.close);
  const depth=(pattern.peak-extreme)*sign/m.atr,recovery=(m.close-extreme)*sign/m.atr;
  const key=symbol+':TREND_PULLBACK';
  if(depth<rules.minCorrectionAtr||depth>rules.maxCorrectionAtr){engine.intradayObservations?.delete(key);return {reason:'PULLBACK_CORRECTION_OUTSIDE_BAND'};}
  if(Math.abs(extreme-m.ema20)/m.atr>c.pullbackAtr||recovery>rules.maxRecoveryExtensionAtr)return {reason:'PULLBACK_PRICE_EXTENDED'};
  if(recovery<rules.recoveryAtr||(m.close-s.lastBar.close)*sign<=0){engine.intradayObservations?.delete(key);return {reason:'PULLBACK_RECOVERY_NOT_OBSERVED'};}
  const volume=participation(m);
  if(volume==null||volume<c.minVolumeRatio)return {reason:'PULLBACK_PARTICIPATION_INSUFFICIENT'};
  const state=observe(engine,key,m,now,`${direction}:${pattern.peakAt}:${extreme}`);
  if(m.lastUpdated<=state.firstAt||(m.close-state.firstPrice)*sign<0)return {reason:'PULLBACK_WAIT_POST_RECOVERY_QUOTE'};
  state.updatedAt=now;
  return {stop:extreme-sign*m.atr*c.stopAtrBuffer,evidence:{mode:'RECOVERY_5M',direction,extreme,depthAtr:depth,
    impulseAtr:pattern.impulseAtr,peak:pattern.peak,peakAt:pattern.peakAt,correctionAt:pattern.correctionAt,structureKnownAt:s.lastCloseAt,
    recoveryAt:state.firstAt,confirmationAt:m.lastUpdated,recoveryPrice:state.firstPrice,participation:volume}};
}
function breakout(engine,symbol,f,c,now){
  const m=f['5m'],s=local(f,now),key=symbol+':BREAKOUT';
  if(!s)return {reason:'BREAKOUT_CLOSED_RANGE_INCOMPLETE'};
  let state=engine.intradayObservations?.get(key);
  if(state&&(now-state.startedAt>=300000||now-state.updatedAt>60000)){
    engine.intradayObservations.delete(key);state=null;
  }
  if(!state){
    if(!(s.compression<=c.maxCompression)||!(s.rangeHigh>s.rangeLow))return {reason:'BREAKOUT_NO_CONSOLIDATION'};
    const direction=m.close>s.rangeHigh?'LONG':m.close<s.rangeLow?'SHORT':null;
    if(!direction)return {reason:'BREAKOUT_LEVEL_NOT_BROKEN'};
    const sign=direction==='LONG'?1:-1,level=sign>0?s.rangeHigh:s.rangeLow;
    const extension=(m.close-level)*sign/m.atr;
    if(extension<rules.minBreakoutAtr||extension>c.maxExtensionAtr)return {reason:'BREAKOUT_EXTENSION_OUTSIDE_BAND'};
    const volume=participation(m);
    if(volume==null||volume<c.minVolumeRatio)return {reason:'BREAKOUT_PARTICIPATION_INSUFFICIENT'};
    state=observe(engine,key,m,now,`${direction}:${s.lastCloseAt}`);
    // The last CLOSED candle at the edge, not the opposite side of the entire
    // compression, supplies a real local invalidation for direct breakouts.
    Object.assign(state,{direction,level,rangeHigh:s.rangeHigh,rangeLow:s.rangeLow,structureKnownAt:s.lastCloseAt,
      compression:s.compression,anchor:sign>0?s.upperAnchor:s.lowerAnchor,
      originalAtr:m.atr,retest:false,extreme:level});
  }
  const sign=state.direction==='LONG'?1:-1,extension=(m.close-state.level)*sign/m.atr;
  const invalidation=state.anchor??(sign>0?state.rangeLow:state.rangeHigh);
  if((m.close-invalidation)*sign<=0){engine.intradayObservations.delete(key);return {reason:'BREAKOUT_LOCAL_INVALIDATION'};}
  if(m.lastUpdated<=state.firstAt)return {reason:'BREAKOUT_WAIT_POST_BREAK_QUOTE'};
  state.updatedAt=now;
  if(extension<=.1){state.retest=true;state.extreme=sign>0?Math.min(state.extreme,m.close):Math.max(state.extreme,m.close);state.retestAt=m.lastUpdated;}
  if(extension<rules.minBreakoutAtr||extension>c.maxExtensionAtr)return {reason:'BREAKOUT_PRICE_OUTSIDE_WINDOW'};
  if(m.lastUpdated-state.firstAt<rules.acceptanceMs||state.retest&&m.lastUpdated<=state.retestAt)return {reason:'BREAKOUT_WAIT_ACCEPTANCE'};
  const volume=participation(m);
  if(volume==null||volume<c.minVolumeRatio)return {reason:'BREAKOUT_PARTICIPATION_INSUFFICIENT'};
  // An observed retest can define its own invalidation only when its excursion
  // is not inside ordinary noise. Otherwise retain the real closed-bar anchor.
  const retestDepth=Math.abs(state.level-state.extreme)/state.originalAtr;
  const anchor=state.retest&&retestDepth>=.2?state.extreme:state.anchor;
  if(!Number.isFinite(anchor))return {reason:'BREAKOUT_LOCAL_INVALIDATION_NOT_OBSERVED'};
  return {direction:state.direction,stop:anchor-sign*m.atr*c.stopAtrBuffer,
    evidence:{mode:state.retest?'RETEST':'DIRECT',level:state.level,rangeLow:state.rangeLow,rangeHigh:state.rangeHigh,
      structureKnownAt:state.structureKnownAt,compression:state.compression,extensionAtr:extension,
      breakAt:state.firstAt,confirmationAt:m.lastUpdated,anchor,participation:volume}};
}
module.exports={rules,summary,local,opposition,participation,pullback,breakout};
