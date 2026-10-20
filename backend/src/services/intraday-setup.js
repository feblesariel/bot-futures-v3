// One setup/confirmation authority. Only cached, observed 5m data are consumed.
// Provisional quotes are bounded per symbol/strategy and never survive a gap.
const rules=Object.freeze({bars:16,operatingBars:12,maxRecoveryExtensionAtr:.5,minBreakoutAtr:.1,acceptanceMs:15000,
  rangeEfficiency:.4,maxExpansion:1.5,maxAnchorDistanceAtr:1.5});
function summary(candles,atr,now,duration,count=rules.bars){
  const bars=candles.filter(c=>c.openTime+duration<=now).slice(-count);
  if(bars.length!==count||!(atr>0)||bars.some((c,i)=>i&&c.openTime!==bars[i-1].openTime+duration)||now-(bars.at(-1).openTime+duration)>=duration)return null;
  const high=Math.max(...bars.map(c=>c.high)),low=Math.min(...bars.map(c=>c.low)),recent=bars.slice(-3),prior=bars.slice(-6,-3);
  const mean=a=>a.reduce((s,x)=>s+x,0)/a.length,ranges=bars.map(c=>c.high-c.low);
  const travel=bars.slice(1).reduce((s,c,i)=>s+Math.abs(c.close-bars[i].close),0);
  const efficiency=travel?Math.abs(bars.at(-1).close-bars[0].close)/travel:0;
  const upperTouches=bars.filter(c=>c.high>=high-.2*atr).length,lowerTouches=bars.filter(c=>c.low<=low+.2*atr).length;
  function historicalDirection(f){
 const h=f?.['1h'],four=f?.['4h'];if(!h||!four)return null;
 if(h.ema20>h.ema50&&four.ema20>four.ema50&&h.ema20Slope>0&&four.ema20Slope>0)return 'LONG';
 if(h.ema20<h.ema50&&four.ema20<four.ema50&&h.ema20Slope<0&&four.ema20Slope<0)return 'SHORT';
 return null;
}
function historicalPullback(f,c,direction){
 const m=f['5m'],s=f['15m'],long=direction==='LONG';
 if(!m||historicalDirection(f)!==direction||!s||![s.atr,s.close,s.ema20,s.ema50,s.recentLow,s.recentHigh].every(Number.isFinite)||!(s.atr>0))return {reason:'PULLBACK_CONTEXT_INCOMPLETE'};
 const structure=long?s.close>s.recentLow&&(s.higherLow||s.close>s.ema50):s.close<s.recentHigh&&(s.lowerHigh||s.close<s.ema50);
 if(!structure||Math.abs(s.close-s.ema20)/s.atr>c.pullbackAtr)return {reason:'PULLBACK_15M_STRUCTURE_OR_PROXIMITY'};
 if(!(long?m.close>m.ema20&&m.roc5>0&&m.rsi>=c.recoveryRsiLong:m.close<m.ema20&&m.roc5<0&&m.rsi<=c.recoveryRsiShort))return {reason:'PULLBACK_MOMENTUM_NOT_RECOVERED'};
 if(!(m.volumeRatio>=c.minVolumeRatio))return {reason:'PULLBACK_PARTICIPATION_INSUFFICIENT'};
 return {stop:long?Math.min(s.recentLow-s.atr*c.stopAtrBuffer,m.close-s.atr):Math.max(s.recentHigh+s.atr*c.stopAtrBuffer,m.close+s.atr)};
}
function pullback(engine,symbol,direction,f,c,now){
 const result=historicalPullback(f,c,direction);if(result.reason)return result;
 const m=f['5m'];
 // Bootstrap quotes are not a historical entry. No additional market pattern
 // is demanded: evaluate the same original conditions on the next fresh quote.
 engine.intradayObservations ||=new Map();const key=symbol+':TREND_PULLBACK';
 let first=engine.intradayObservations.get(key);
 if(!first){first={firstAt:m.lastUpdated};engine.intradayObservations.set(key,first);return {reason:'PULLBACK_WAIT_FRESH_OBSERVED_PRICE'};}
 if(!(m.lastUpdated>first.firstAt))return {reason:'PULLBACK_WAIT_FRESH_OBSERVED_PRICE'};
 return {...result,evidence:{mode:'HISTORICAL_CURRENT_CONDITIONS',recoveryAt:first.firstAt,confirmationAt:m.lastUpdated,participation:m.volumeRatio}};
}
function breakout(engine,symbol,f,c,now){
  const m=f['5m'],s=operating(f,now),key=symbol+':BREAKOUT';
  if(!s)return {reason:'BREAKOUT_CLOSED_RANGE_INCOMPLETE'};
  engine.intradayObservations ||= new Map();
  let state=engine.intradayObservations.get(key);
  if(state?.direction&&now-state.firstAt>90000)state.directExpired=true;
  const distinct=state?.direction&&s.lastCloseAt-state.firstAt>=rules.operatingBars*300000&&s.consolidated&&s.compression<=c.maxCompression&&(s.rangeHigh!==state.rangeHigh||s.rangeLow!==state.rangeLow);
  if(state&&(now-state.updatedAt>60000||distinct||!state.direction&&(now-state.startedAt>=300000||state.structureKnownAt!==s.lastCloseAt)))state=null;
  if(!state){
    if(!s.consolidated||!(s.compression<=c.maxCompression))return {reason:'BREAKOUT_NO_CONSOLIDATION'};
    state={startedAt:now,updatedAt:now,lastAt:m.lastUpdated,lastPrice:m.close,rangeHigh:s.rangeHigh,rangeLow:s.rangeLow,
      structureKnownAt:s.lastCloseAt,compression:s.compression,upperAnchor:s.upperAnchor,lowerAnchor:s.lowerAnchor};
    engine.intradayObservations.set(key,state);
    // A price already outside at initialization is context, not a new break.
    return {reason:'BREAKOUT_WAIT_NEW_OBSERVED_CROSS'};
  }
  if(m.lastUpdated<=state.lastAt)return {reason:'BREAKOUT_WAIT_NEW_QUOTE'};
  if(!state.direction){
    const inside=state.lastPrice>=state.rangeLow&&state.lastPrice<=state.rangeHigh;
    const direction=inside?(m.close>state.rangeHigh?'LONG':m.close<state.rangeLow?'SHORT':null):null;
    state.lastAt=m.lastUpdated;state.lastPrice=m.close;state.updatedAt=now;
    if(!direction)return {reason:'BREAKOUT_WAIT_NEW_OBSERVED_CROSS'};
    const sign=direction==='LONG'?1:-1,level=sign>0?state.rangeHigh:state.rangeLow;
    Object.assign(state,{direction,level,firstAt:m.lastUpdated,anchor:sign>0?state.upperAnchor:state.lowerAnchor,
      originalAtr:m.atr,retest:false,extreme:level});
  }
  const sign=state.direction==='LONG'?1:-1,extension=(m.close-state.level)*sign/m.atr;
  const invalidation=state.anchor??(sign>0?state.rangeLow:state.rangeHigh);
  if((m.close-invalidation)*sign<=0){engine.intradayObservations.delete(key);return {reason:'BREAKOUT_LOCAL_INVALIDATION'};}
  state.updatedAt=now;state.lastAt=m.lastUpdated;state.lastPrice=m.close;
  if(extension<=0){state.retest=true;state.extreme=sign>0?Math.min(state.extreme,m.close):Math.max(state.extreme,m.close);state.retestAt=m.lastUpdated;}
  if(extension>c.maxExtensionAtr)state.directExpired=true;
  if(!state.retest&&(state.directExpired||m.lastUpdated-state.firstAt>90000))return {reason:'BREAKOUT_DIRECT_ENTRY_EXPIRED'};
  if(extension<rules.minBreakoutAtr||extension>c.maxExtensionAtr)return {reason:'BREAKOUT_PRICE_OUTSIDE_WINDOW'};
  if(state.retest?!(m.lastUpdated>state.retestAt):m.lastUpdated-state.firstAt<rules.acceptanceMs)return {reason:'BREAKOUT_WAIT_ACCEPTANCE'};
  const volume=participation(m);
  if(volume==null||volume<c.minVolumeRatio)return {reason:'BREAKOUT_PARTICIPATION_INSUFFICIENT'};
  const anchor=state.retest?state.extreme:state.anchor;
  if(!Number.isFinite(anchor))return {reason:'BREAKOUT_LOCAL_INVALIDATION_NOT_OBSERVED'};
  return {direction:state.direction,stop:anchor-sign*m.atr*c.stopAtrBuffer,
    evidence:{mode:state.retest?'RETEST':'DIRECT',level:state.level,rangeLow:state.rangeLow,rangeHigh:state.rangeHigh,
      structureKnownAt:state.structureKnownAt,compression:state.compression,extensionAtr:extension,
      breakAt:state.firstAt,confirmationAt:m.lastUpdated,retestAt:state.retestAt,pathId:`${state.level}:${state.retest?state.retestAt:state.firstAt}`,directValidUntil:state.firstAt+90000,anchor,participation:volume}};
}
module.exports={rules,summary,local,operating,opposition,participation,historicalDirection,historicalPullback,pullback,breakout};
