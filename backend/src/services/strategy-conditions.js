// One causal contract shared by detectors and final admission.
const clamp=(x,a=0,b=100)=>Math.max(a,Math.min(b,x));
const sign=d=>d==='LONG'?1:-1;
const constants=Object.freeze({minimumCorrectionAtr5:.5,minimumCorrectionAtr15:.2,minimumCorrectionTicks:8,recoveryAtr5:.25,recoveryDepthFraction:.2,maximumCorrectionAtr5:3,maximumExtensionAtr5:1.8,breakoutExpansion:require('./shared-strategy-parameters').breakoutExpansion,minimumVolumeExposure:.2});
const breakoutExpansion=()=>constants.breakoutExpansion;
function participation(m){
 const elapsed=Number.isFinite(m.elapsedFraction)?clamp(m.elapsedFraction,0,1):clamp((m.observedAt-m.openTime)/(m.candleDurationMs||300000),0,1);
 return Number.isFinite(elapsed)&&Number.isFinite(m.volumeRatio)?m.volumeRatio/Math.max(constants.minimumVolumeExposure,elapsed):NaN;
}
function tickOf(market){return Number(market?.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize)||0;}
function context(direction,f){
 const q=sign(direction),s=f['15m'];
 return ['1h','4h'].every(tf=>{const m=f[tf];return m&&q*(m.ema20-m.ema50)>0&&q*m.ema20Slope>0;})&&s&&Number.isFinite(s.ema20)&&typeof s.higherLow==='boolean'&&typeof s.lowerHigh==='boolean'&&q*(s.close-s.ema50)>0&&q*s.ema20Slope>=0&&
  (direction==='LONG'?s.higherLow||!s.lowerHigh:s.lowerHigh||!s.higherLow);
}
function rangeOf(f,now){const r=f['15m']?.closedRange;return r&&r.knownAt<=now&&r.high>r.low?r:null;}
function rangeValid(f,r){const m=f['5m'],s=f['15m'];return Boolean(r&&m.close>r.low&&m.close<r.high&&r.high-r.low>=2*s.atr&&m.atrExpansionRatio<=1.5);}
function stopNoise(op,f,p){
 const m=f?.['5m'],s=f?.['15m'],c=p.strategyPolicies?.[op.strategy],e=op.setupEvidence||op.featuresSnapshot?.setupEvidence,q=sign(op.direction);
 const tick=tickOf({filters:op.featuresSnapshot?.exchangeFilters}),spreadPct=Number(op.spreadPct);
 const atr=op.strategy==='TREND_PULLBACK'?m?.atr:s?.atr;
 if(!c||!m||!Number.isFinite(atr)||atr<=0||!Number.isFinite(m.atr)||m.atr<=0||!Number.isFinite(c.stopAtrBuffer)||c.stopAtrBuffer<0||!Number.isFinite(spreadPct)||spreadPct<0)return {valid:false,reason:'FEATURES_INCOMPLETE'};
 const spread=m.close*spreadPct/100,buffer=Math.max(c.stopAtrBuffer*atr,2*tick,spread);
 // Reapply the existing construction's minimum distance with CURRENT noise.
 // Neither the frozen structural anchor nor its SL/TP is moved.
 const recovery=op.strategy==='TREND_PULLBACK'?Math.max(constants.recoveryAtr5*m.atr,e?.stopReference?.basis==='CONFIRMED_RETEST'?0:constants.recoveryDepthFraction*Number(e?.depth),3*tick,spread):
   op.strategy==='BREAKOUT'?Math.max(.1*m.atr,2*tick):0;
 const distance=q*(m.close-op.stopPrice),minimum=buffer+recovery;
 const valid=Number.isFinite(distance)&&Number.isFinite(minimum)&&distance>0&&distance+Number.EPSILON*Math.max(1,Math.abs(m.close),Math.abs(op.stopPrice))*8>=minimum;
 return {valid,reason:valid?null:'FROZEN_STOP_NOISE_INSUFFICIENT',distance,minimum,buffer,recovery,atr,atrTimeframe:op.strategy==='TREND_PULLBACK'?'5m':'15m',tick,spread,stop:op.stopPrice,price:m.close};
}
function checks(op,f,p,now){
 const m=f?.['5m'],s=f?.['15m'],q=sign(op.direction),c=p.strategyPolicies[op.strategy],e=op.setupEvidence||op.featuresSnapshot?.setupEvidence,reasons=[];
 if(!m||!s||![m.close,m.atr,m.rsi,m.roc5,m.ema20,s.atr].every(Number.isFinite)||!(m.atr>0&&s.atr>0&&m.rsi>=0&&m.rsi<=100))return ['FEATURES_INCOMPLETE'];
 if(!e||e.knownAt>now||!Number.isFinite(e.knownAt))return ['SETUP_EVIDENCE_MISSING'];
 const obstruction=require('./structural-references').nearest(f,op.direction,m.close,now);
 if(obstruction&&(op.referenceTarget-obstruction.price)*q>0)reasons.push('STRUCTURAL_TARGET_OBSTRUCTED');
 if(op.strategy==='TREND_PULLBACK'){
  if(!require('./pullback-stop').valid(op,c))reasons.push('SETUP_EVIDENCE_MISSING');
  if(!['peak','extreme','depth','minimumDepth','minimumRecovery','atr5m','peakAt','extremeAt','recoveryAt'].every(k=>Number.isFinite(e[k]))||!(e.minimumDepth>0&&e.minimumRecovery>0&&e.atr5m>0)||e.recoveryAt>e.knownAt||Math.abs(e.depth-q*(e.peak-e.extreme))>1e-8)return ['SETUP_EVIDENCE_MISSING'];
  if(!context(op.direction,f))reasons.push('TREND_STRUCTURE_LOST');
  if(!(e.depth>=e.minimumDepth&&e.extremeAt>e.peakAt&&e.recoveryAt>e.extremeAt))reasons.push('PULLBACK_EVIDENCE_INVALID');
  if(q*(m.close-e.extreme)<=0)reasons.push('PULLBACK_EXTREME_BREACHED');
  else if(q*(m.close-e.extreme)<e.minimumRecovery)reasons.push('PULLBACK_RECOVERY_LOST');
  if(Math.abs(s.close-s.ema20)/s.atr>c.pullbackAtr)reasons.push('EMA_PROXIMITY_LOST');
  let localRecovery=null;
  if(e.confirmationPath==='LOCAL_RETEST_RECLAIM'){
   const tick=tickOf({filters:op.featuresSnapshot?.exchangeFilters}),noise=Math.max(2*tick,m.close*(Number(op.spreadPct)||0)/100);
   localRecovery=require('./pullback-recovery').check(e,m,now,noise);
   if(op.localRecoveryRestored)localRecovery={...localRecovery,valid:false};
   // A broken observed higher low/lower high is terminal even if ROC later
   // turns positive. Frozen evidence cannot resurrect that microstructure.
   if(['SETUP_EVIDENCE_MISSING','PULLBACK_LOCAL_STRUCTURE_BREACHED','PULLBACK_RECOVERY_LOST'].includes(localRecovery.reason))reasons.push(localRecovery.reason);
  }
  const local= e.confirmationPath==='LOCAL_RETEST_RECLAIM'&&!op.localRecoveryRestored;
  const momentum=local?localRecovery?.valid:
    q*(m.close-m.ema20)>0&&(q*m.roc5>0||localRecovery?.valid)&&(q>0?m.rsi>=c.recoveryRsiLong:m.rsi<=c.recoveryRsiShort);
  if(!momentum)reasons.push('CONTINUATION_MOMENTUM_LOST');
  if(q*(m.close-m.ema20)>constants.maximumExtensionAtr5*m.atr||q*(m.close-e.peak)>=0)reasons.push('ENTRY_OVEREXTENDED');
  if(!(participation(m)>=c.minVolumeRatio))reasons.push('PARTICIPATION_INSUFFICIENT');
  const objective=require('./pullback-objective').revalidate(op,f,p,now);
  if(!objective.valid)reasons.push(objective.reason);
 }else if(op.strategy==='MEAN_REVERSION'){
  if(!e.range||!['high','low','knownAt'].every(k=>Number.isFinite(e.range[k]))||e.range.knownAt>e.knownAt)return ['SETUP_EVIDENCE_MISSING'];
  if(!rangeValid(f,e.range))reasons.push('RANGE_INVALIDATED');
  const position=(m.close-e.range.low)/(e.range.high-e.range.low);
  if(q>0?position>.5:position<.5)reasons.push('RANGE_RECOVERY_EXHAUSTED');
 }else if(op.strategy==='BREAKOUT'){
  if(!['open','closeLocation','candleRange','referenceAtr','atrExpansionRatio'].every(k=>Number.isFinite(m[k])))return ['FEATURES_INCOMPLETE'];
  if(!e.range||!['high','low','knownAt'].every(k=>Number.isFinite(e.range[k]))||!(e.range.high>e.range.low)||e.range.knownAt>e.knownAt||!Number.isFinite(e.level)||e.level!==(q>0?e.range.high:e.range.low)||!Number.isFinite(e.compression)||e.compression>c.maxCompression)return ['SETUP_EVIDENCE_MISSING'];
  const extension=q*(m.close-e.level)/m.atr;
  if(extension<=0)reasons.push('BREAKOUT_LEVEL_LOST');
  if(extension>c.maxExtensionAtr)reasons.push('ENTRY_OVEREXTENDED');
  if(!(m.atrExpansionRatio>=breakoutExpansion(op.mode)&&m.candleRange>=m.referenceAtr))reasons.push('BREAKOUT_EXPANSION_LOST');
  if(q*(m.close-m.open)<.2*m.atr||q*m.roc5<=0||q*(m.close-m.ema20)<=0||(q>0?m.closeLocation<.65:m.closeLocation>.35))reasons.push('CONTINUATION_MOMENTUM_LOST');
  if(!(participation(m)>=c.minVolumeRatio))reasons.push('PARTICIPATION_INSUFFICIENT');
 }
 const noise=stopNoise(op,f,p);if(!noise.valid)reasons.push(noise.reason);
 return reasons;
}
function qualities(op,f){
 const m=f['5m'],s=f['15m'],e=op.setupEvidence||op.featuresSnapshot?.setupEvidence,q=sign(op.direction),volume=participation(m);
 if(!e)return {setupQuality:0,structureQuality:0,momentumQuality:0};
 const volatilitySuitability=m.atrPct>.08&&m.atrPct<3?85:m.atrPct<5?55:15;
 const momentum=clamp(45+25*clamp(q*m.roc5/(100*m.atr/m.close),0,1)+15*clamp(q*(m.rsi-50)/15,0,1)+15*clamp(volume/1.5,0,1));
 if(op.strategy==='TREND_PULLBACK'){
  const recovery=q*(m.close-e.extreme),extension=q*(m.close-m.ema20)/m.atr;
  return {volatilitySuitability,setupQuality:clamp(40+25*clamp(e.depth/(2*e.minimumDepth),0,1)+20*clamp(recovery/(2*e.minimumRecovery),0,1)+15*(1-clamp(extension/constants.maximumExtensionAtr5,0,1))),
   structureQuality:clamp(40+20*Number(q*(s.ema20-s.ema50)>0)+20*Number(q>0?s.higherLow:s.lowerHigh)+20*clamp(q*s.ema20Slope/.25,0,1)),momentumQuality:momentum};
 }
 if(op.strategy==='MEAN_REVERSION'){
  const position=(m.close-e.range.low)/(e.range.high-e.range.low),edge=q>0?1-position:position;
  return {volatilitySuitability,setupQuality:clamp(45+35*edge+20*clamp((op.meanReversionEvidence||op.featuresSnapshot?.meanReversionEvidence)?.actualPullback/10,0,1)),structureQuality:clamp(55+25*clamp((e.range.high-e.range.low)/(4*s.atr),0,1)+20*(1-clamp(m.atrExpansionRatio/1.5,0,1))),momentumQuality:momentum};
 }
 return {volatilitySuitability,setupQuality:clamp(45+25*clamp(m.atrExpansionRatio/2,0,1)+30*clamp(volume/2,0,1)),structureQuality:clamp(60+40*(1-clamp(e.compression,0,1))),momentumQuality:momentum};
}
function objective(f,direction,entry,stop,price,targetR,now){
 const q=sign(direction),ceiling=entry+q*Math.abs(entry-stop)*targetR;
 return require('./structural-references').cap(f,direction,entry,q>0?Math.min(price,ceiling):Math.max(price,ceiling),now).price;
}
const transientCodes=new Set(['FROZEN_STOP_NOISE_INSUFFICIENT','STRUCTURAL_TARGET_OBSTRUCTED','PULLBACK_RECOVERY_LOST','EMA_PROXIMITY_LOST','CONTINUATION_MOMENTUM_LOST','PARTICIPATION_INSUFFICIENT','BREAKOUT_EXPANSION_LOST','RSI_RECOVERY_LOST']);
transientCodes.add('PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE');
module.exports={constants,breakoutExpansion,participation,tickOf,context,rangeOf,rangeValid,stopNoise,checks,qualities,objective,transientCodes};
