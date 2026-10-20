// Entry rules recovered from c54c5d7 (2026-09-28), one operational authority.
// MODEL is internal cohort metadata, never a strategy selector.
const MODEL='DYNAMIC_INTRADAY_V1';
const SOURCE_COMMIT='c54c5d7b0117cb97e7cda32bd8d743147acf516b';
const n=value=>Number(value||0);
const clamp=x=>Math.max(0,Math.min(100,Number(x)||0));
const weights=Object.freeze({regime:14,setup:12,structure:12,momentum:10,volume:8,liquidity:9,volatility:8,rewardRisk:12,spread:7,funding:4,correlation:4});
const management={targetR:1.25,partialAtR:.75,partialFraction:.5,breakEvenAtR:.75,breakEvenAfterPartial:true,trailingAtR:0,maxHoldingMinutes:180,strictHoldingLimit:true};
const overrides={
  MEAN_REVERSION:{enabled:true,minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',overbought:75,oversold:25,dynamicEnabled:true,fixedTrail:5,shortMediumThreshold:80,shortExtremeThreshold:85,longMediumThreshold:20,longExtremeThreshold:15,trailMin:5,trailMed:8,trailMax:10,extremeValidityMinutes:15,cooldownMinutes:30,stopAtrBuffer:.35,targetR:2,partialAtR:1,partialFraction:.5,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:2,trailingAtr:2,timeStopHours:8,...management},
  TREND_PULLBACK:{enabled:true,minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',pullbackAtr:1.1,recoveryRsiLong:48,recoveryRsiShort:52,minVolumeRatio:.35,stopAtrBuffer:.45,targetR:2.2,partialAtR:1.5,partialFraction:.33,breakEvenAtR:1.5,trailingMode:'SWING',trailingAtR:2,trailingAtr:2.5,timeStopHours:36,...management},
  BREAKOUT:{enabled:true,minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',maxCompression:1,minVolumeRatio:1.25,maxExtensionAtr:1.8,stopAtrBuffer:.6,targetR:2.3,partialAtR:1,partialFraction:.33,breakEvenAtR:1,trailingMode:'ATR',trailingAtR:1.5,trailingAtr:2,timeStopHours:12,...management}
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
  return range?.valid?range:{...f['5mClosed']?.local,rangeSource:'PRIOR_12_CLOSED_5M'};
}
// One allocation authority for initial sizing, cost reservation and post-fill.
function marginAllocation(p,portfolio,positionCount=portfolio.ownPositionCount){
  const count=Number.isFinite(Number(positionCount))?Number(positionCount):0;
  const dynamic=p.strategyRevision===require('./live-fees').REVISION;
  const lastSlot=dynamic&&count+1>=Number(p.maxOpenPositions);
  // Preserve a cost-based operating cushion even when no future slot remains.
  const fee=Math.max(Number(p.liveFeeEstimatePct||0),Number(p.paperFeePct||0));
  const operatingPct=Number(p.maxLeverage)*(2*fee+Number(p.paperSlippagePct||0)+Number(p.paperAdaptiveSlippageMaxPct||0));
  const reserveFraction=lastSlot?Math.min(1,operatingPct/100):Math.max(Number(p.marginReservePct)/100,dynamic?operatingPct/100:0);
  const targetFraction=lastSlot?1:Number(p.positionMarginTargetPct)/100;
  const budget=Math.max(0,Math.min(Number(portfolio.freeCapital)-Number(portfolio.capital)*reserveFraction,Number(portfolio.capital)*targetFraction));
  return {budget,reserveFraction,targetFraction,operatingPct,lastSlot,ownPositionCount:count,slotsAfterEntry:Math.max(0,Number(p.maxOpenPositions)-count-1)};
}
function marginBudget(p,portfolio,positionCount){return marginAllocation(p,portfolio,positionCount).budget;}
function qualityMultiplier(score,minimum){return Math.max(.4,Math.min(1,.4+.6*(score-minimum)/Math.max(1,85-minimum)));}
function historicalRegime(f){const h=f['1h'],four=f['4h'];if(!h||!four)return {name:'UNCERTAIN',confidence:0,evidence:['Faltan timeframes de contexto.']};const bullish=h.ema20>h.ema50&&four.ema20>four.ema50&&h.ema20Slope>0&&four.ema20Slope>0;const bearish=h.ema20<h.ema50&&four.ema20<four.ema50&&h.ema20Slope<0&&four.ema20Slope<0;const highVol=h.atrPercentile>=85||h.atrPct>=5;const lowVol=h.atrPercentile<=20;let name='UNCERTAIN',confidence=40,evidence=[];if(bullish||bearish){name=bullish?'TREND_UP':'TREND_DOWN';confidence=Math.min(95,60+Math.round(Math.abs(h.ema20Slope)*15+Math.abs(four.ema20Slope)*10));evidence.push(`EMA 20/50 alineadas en 1h y 4h (${name==='TREND_UP'?'alcistas':'bajistas'}).`,'Pendiente EMA del contexto confirma dirección.');}else if(Math.abs(h.ema20Slope)<.25&&Math.abs(four.ema20Slope)<.5){name='RANGE';confidence=65;evidence.push('Pendientes EMA débiles en 1h y 4h; sin tendencia alineada.');}else evidence.push('Timeframes sin alineación suficiente; no se fuerza operación.');if(highVol)evidence.push('Volatilidad alta: ATR relativo o percentil elevado.');if(lowVol)evidence.push('Volatilidad baja: ATR en percentil bajo.');return {name,confidence,volatility:highVol?'HIGH_VOLATILITY':lowVol?'LOW_VOLATILITY':'NORMAL',evidence};}
function classify(f){
  const r=historicalRegime(f);
  return {...r,regimeQuality:r.confidence,authority:MODEL,rangeContext:{valid:r.name==='RANGE',quality:r.confidence}};
}
function context(f,p,direction){
  if(!f?.['1h']||!f?.['4h'])return {valid:false,code:'LOCAL_CONTEXT_INCOMPLETE'};
  const r=classify(f),wanted=direction==='LONG'?'TREND_UP':'TREND_DOWN';
  return {valid:r.name===wanted,code:r.name===wanted?'PASS':'CONTEXT_DIRECTION_LOST'};
}
const meanReversionEligible=r=>r?.name==='RANGE';
const regimeForOpportunity=r=>r;
function createSignal(engine,symbol,selected,regime,f,market,p,now){
  const strategy=selected.strategy,c=p.strategyPolicies[strategy],m=f['5m'],s=f['15m'];
  if(!m||!s||![m.close,m.atr,s.atr].every(Number.isFinite)||!(m.close>0&&m.atr>0&&s.atr>0))return {reason:'FEATURES_INCOMPLETE'};
  let direction=selected.direction,stop,target,quality,reasons,observation={},meanReversionEvidence,breakoutEvidence;
  if(strategy==='MEAN_REVERSION'){
    const state=engine.context(symbol),config={...c,maxExtremeTimeMs:c.extremeValidityMinutes*60000,allowLong:true,allowShort:true};
    const signal=state.evaluate({symbol,rsi:m.rsi},config,now);
    observation={transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:state.snapshot(m.rsi,config,now)};
    if(signal.action==='NONE')return {reason:signal.reason,...observation};
    direction=signal.action;const long=direction==='LONG';
    stop=long?Math.min(s.recentLow-s.atr*c.stopAtrBuffer,m.close-s.atr):Math.max(s.recentHigh+s.atr*c.stopAtrBuffer,m.close+s.atr);
    target=m.close+(long?1:-1)*c.targetR*Math.abs(m.close-stop);
    quality={setup:82,structure:70,momentum:Math.min(100,60+signal.metadata.actualPullback*4)};
    meanReversionEvidence={...signal.metadata,at:signal.metadata.signalAt};
    reasons=['Rango compatible con reversi\u00f3n a la media.','Recuperaci\u00f3n del RSI desde su extremo observado.'];
  }else if(strategy==='TREND_PULLBACK'){
    const long=direction==='LONG',structure=long?s.close>s.recentLow&&(s.higherLow||s.close>s.ema50):s.close<s.recentHigh&&(s.lowerHigh||s.close<s.ema50);
    const distance=Math.abs(s.close-s.ema20)/Math.max(s.atr,1e-12),recovery=long?m.close>m.ema20&&m.roc5>0&&m.rsi>=c.recoveryRsiLong:m.close<m.ema20&&m.roc5<0&&m.rsi<=c.recoveryRsiShort;
    const missing=[];
    if(!structure)missing.push('estructura 15m no preserva la tendencia');
    if(!(distance<=c.pullbackAtr))missing.push('precio demasiado lejos de EMA20 15m');
    if(!recovery)missing.push('momentum 5m a\u00fan no recuper\u00f3 direcci\u00f3n');
    if(!(m.volumeRatio>=c.minVolumeRatio))missing.push('actividad de volumen insuficiente');
    if(missing.length)return {reason:missing.join('; ')};
    stop=long?Math.min(s.recentLow-s.atr*c.stopAtrBuffer,m.close-s.atr):Math.max(s.recentHigh+s.atr*c.stopAtrBuffer,m.close+s.atr);
    target=m.close+(long?1:-1)*c.targetR*Math.abs(m.close-stop);
    quality={setup:85,structure:88,momentum:75+Math.min(20,Math.abs(m.roc5)*10)};
    reasons=['Tendencia 1h/4h alineada.','Precio pr\u00f3ximo a EMA20 15m y estructura preservada.','Momentum 5m recuperado.'];
  }else{
    const long=direction==='LONG',level=long?s.rangeHigh:s.rangeLow,extension=Math.abs(m.close-level)/Math.max(m.atr,1e-12),missing=[];
    if(!(long?m.close>level:m.close<level))missing.push('sin ruptura del rango 15m');
    if(!(s.compression<=c.maxCompression))missing.push('sin compresi\u00f3n suficiente');
    if(!(m.volumeRatio>=c.minVolumeRatio))missing.push('volumen de ruptura insuficiente');
    if(!(m.atrPct>=f['1h'].atrPct*.45))missing.push('sin expansi\u00f3n de volatilidad');
    if(!(extension<=c.maxExtensionAtr))missing.push('ruptura demasiado extendida');
    if(missing.length)return {reason:missing.join('; ')};
    stop=level+(long?-1:1)*s.atr*c.stopAtrBuffer;
    target=m.close+(long?1:-1)*c.targetR*Math.abs(m.close-stop);
    breakoutEvidence={level,rangeHigh:s.rangeHigh,rangeLow:s.rangeLow,compression:s.compression,extensionAtr:extension,observedAt:now};
    quality={setup:88,structure:90,momentum:80,volatility:85};
    reasons=['Ruptura del rango histórico 15m a favor del contexto.','Compresión, volumen y expansión válidos.'];
  }
  const op=require('./strategies').opportunity({symbol,strategy,direction,regime,features:f,market,entry:m.close,stop,target,quality,reasons,policy:p,now});
  if(!op)return {reason:'STRATEGIC_PLAN_INVALID',...observation};
  Object.assign(op,{volatilityRegime:regime.volatility,referenceTarget:target,localSetup:{model:MODEL,strategyRevision:p.strategyRevision,sourceCommit:SOURCE_COMMIT,structureSource:'SEPTEMBER_15M'},meanReversionEvidence,breakoutEvidence,
    exitPolicy:{mode:'HARD_TARGET',targetR:c.targetR,hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:c.partialAtR>0}});
  op.featuresSnapshot={...op.featuresSnapshot,volatilityRegime:regime.volatility,originalQualities:{...qualities(op),holdingHorizonHours:op.holdingHorizonHours},localSetup:op.localSetup,meanReversionEvidence,breakoutEvidence,exitPolicy:op.exitPolicy};
  return {opportunity:op,...observation};
}
// Final checks preserve eligibility, frozen levels and fresh executable price;
// they do not repeat the detector or add a closed 1m certificate.
function checks(op,regime,f,p,now,v){
  const reasons=[],m=f?.['5m'],sign=op.direction==='LONG'?1:-1;
  if(!m||!Number.isFinite(m.close)||!Number.isFinite(m.lastUpdated)||m.lastUpdated>now||now-m.lastUpdated>60000)reasons.push('FEATURES_INCOMPLETE');
  if(![op.timestamp,op.validUntil,op.stopPrice,op.referenceTarget].every(Number.isFinite)||!(op.stopPrice>0&&op.referenceTarget>0))reasons.push('STRATEGIC_PLAN_INVALID');
  if(op.timestamp>now||now>=op.validUntil)reasons.push('OPPORTUNITY_TTL_REACHED');
  if(op.localSetup?.strategyRevision!==p.strategyRevision)reasons.push('STRATEGY_POLICY_UPDATE_REQUIRED');
  const selection=new (require('./selector'))().select({regime,features:f,policy:p}).find(x=>x.strategy===op.strategy);
  if(regime.name!==op.regime||!selection?.eligible||(selection.direction&&selection.direction!==op.direction))reasons.push('REGIME_NO_LONGER_ELIGIBLE');
  if((m?.close-op.stopPrice)*sign<=0)reasons.push('SCALP_STOP_INVALIDATED');
  // A causally observed stop breach cannot be resurrected by a later quote.
  // This consumes existing cached observations, not a new confirmation/REST.
  const crossed=require('./micro-entry').closedCandles(f,op.timestamp,now,false,480000).some(c=>sign>0?c.low<=op.stopPrice:c.high>=op.stopPrice);
  if(crossed&&!reasons.includes('SCALP_STOP_INVALIDATED'))reasons.push('SCALP_STOP_INVALIDATED');
  if((op.referenceTarget-m?.close)*sign<=0)reasons.push('SCALP_TARGET_ALREADY_REACHED');
  const risk=(m?.close-op.stopPrice)*sign,rr=(op.referenceTarget-m?.close)*sign/risk;
  return {valid:!reasons.length,reasons,rr,volume:v,viabilityEvidence:{at:now,strategy:op.strategy,sourceCommit:SOURCE_COMMIT,
    rewardRisk:{grossRR:rr,entryReference:m?.close,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,initialRiskPerUnit:risk,observedAt:now}}};
}
function qualities(op){return {setupQuality:op.setupQuality,structureQuality:op.structureQuality,momentumQuality:op.momentumQuality,volatilitySuitability:op.volatilitySuitability};}
module.exports={MODEL,SOURCE_COMMIT,weights,overrides,localFeatures,closedReversionRange,reversionRange,context,classify,meanReversionEligible,regimeForOpportunity,marginAllocation,marginBudget,qualityMultiplier,createSignal,checks,qualities};
