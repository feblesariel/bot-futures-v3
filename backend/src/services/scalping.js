// September trading philosophy adapted to local 5m structure, one authority.
// MODEL is internal cohort metadata, never a strategy selector.
const MODEL='DYNAMIC_INTRADAY_V1';
const SOURCE_COMMIT='c54c5d7b0117cb97e7cda32bd8d743147acf516b';
const n=value=>Number(value||0);
const clamp=x=>Math.max(0,Math.min(100,Number(x)||0));
const weights=Object.freeze({regime:14,setup:12,structure:12,momentum:10,volume:8,liquidity:9,volatility:8,rewardRisk:12,spread:7,funding:4,correlation:4});
const profitPlans=require('./strategy-profit-plan').plans;
const overrides={
  MEAN_REVERSION:{enabled:true,setupTimeframe:'5m',minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',overbought:75,oversold:25,dynamicEnabled:true,fixedTrail:5,shortMediumThreshold:80,shortExtremeThreshold:85,longMediumThreshold:20,longExtremeThreshold:15,trailMin:5,trailMed:8,trailMax:10,extremeValidityMinutes:15,cooldownMinutes:30,stopAtrBuffer:.35,trailingMode:'ATR',trailingAtr:2,timeStopHours:8,...profitPlans.MEAN_REVERSION},
  TREND_PULLBACK:{enabled:true,setupTimeframe:'5m',minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',pullbackAtr:1.1,recoveryRsiLong:48,recoveryRsiShort:52,minVolumeRatio:.35,stopAtrBuffer:.45,trailingMode:'SWING',trailingAtr:2.5,timeStopHours:36,...profitPlans.TREND_PULLBACK},
  BREAKOUT:{enabled:true,setupTimeframe:'5m',minScore:70,confirmationMode:'CURRENT_CONDITIONS',exitMode:'HARD_TARGET',maxCompression:1.2,minVolumeRatio:1.2,maxExtensionAtr:.5,stopAtrBuffer:.35,trailingMode:'ATR',trailingAtr:2,timeStopHours:12,...profitPlans.BREAKOUT}
};
function localFeatures(candles,atr,now,duration){
  const setup=require('./intraday-setup');
  return setup.summary(candles,atr,now,duration)??{operating:setup.summary(candles,atr,now,duration,setup.rules.operatingBars)};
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
  return {...require('./intraday-setup').local(f),rangeSource:'PRIOR_16_CLOSED_5M'};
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
function classify(f){
  const m=f?.['5m'],s=require('./intraday-setup').local(f),operating=require('./intraday-setup').operating(f),h=f?.['1h'];
  const bullish=m?.ema20>m?.ema50&&m?.ema20Slope>0,bearish=m?.ema20<m?.ema50&&m?.ema20Slope<0;
  const range=Boolean(s?.valid&&!(m?.atrExpansionRatio>require('./intraday-setup').rules.maxExpansion&&m?.directionalEfficiency>.6));
  const name=bullish?'TREND_UP':bearish?'TREND_DOWN':range?'RANGE':'UNCERTAIN';
  const confidence=bullish||bearish?Math.min(95,65+Math.abs(m.ema20Slope)*15):range?65:40;
  const high=h?.atrPercentile>=85||h?.atrPct>=5,low=h?.atrPercentile<=20;
  return {name,confidence,regimeQuality:confidence,authority:MODEL,operatingTimeframe:'5m',
    volatility:high?'HIGH_VOLATILITY':low?'LOW_VOLATILITY':'NORMAL',
    rangeContext:{valid:range,quality:range?65:0},pullbackContext:{direction:require('./intraday-setup').historicalDirection(f)},consolidationContext:{valid:Boolean(operating?.consolidated&&operating.compression<=overrides.BREAKOUT.maxCompression),quality:65},
    evidence:['Dirección EMA20/50 y pendiente 5m; rango corroborado en 16 cierres 5m.','1h/15m sólo oposición fuerte; 4h informativo.']};
}
function context(f,p,direction,strategy){return ['TREND_PULLBACK','MEAN_REVERSION'].includes(strategy)?{valid:true,code:'STRATEGY_CONTEXT_AUTHORITY'}:require('./intraday-setup').opposition(f,direction);}
const meanReversionEligible=r=>Boolean(r?.rangeContext?.valid);
const regimeForOpportunity=r=>r;
function createSignal(engine,symbol,selected,regime,f,market,p,now){
  const setup=require('./intraday-setup'),strategy=selected.strategy,c=p.strategyPolicies[strategy],m=f['5m'],s=strategy==='MEAN_REVERSION'?setup.local(f,now):setup.operating(f,now);
  if(!m||(strategy!=='TREND_PULLBACK'&&!s)||![m.close,m.atr,m.lastUpdated].every(Number.isFinite)||!(m.close>0&&m.atr>0)||m.lastUpdated>now||now-m.lastUpdated>60000)return {reason:'FEATURES_INCOMPLETE'};
  let direction=selected.direction,stop,target,quality,reasons,observation={},meanReversionEvidence,breakoutEvidence,entryEvidence,exitTargetConstraint;
  if(strategy==='MEAN_REVERSION'){
    const state=engine.context(symbol),config={...c,maxExtremeTimeMs:c.extremeValidityMinutes*60000,allowLong:true,allowShort:true};
    const signal=state.evaluate({symbol,rsi:m.rsi},config,now);
    observation={transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:state.snapshot(m.rsi,config,now)};
    // Freeze the local box when the original RSI candidate arms. Updating the
    // range after its trail would select geometry using later information.
    if(signal.armed)state.intradayRange={...s};
    if(signal.action==='NONE')return {reason:signal.reason,...observation};
    direction=signal.action;const long=direction==='LONG',range=state.intradayRange;
    if(!range?.valid||range.lastCloseAt>now)return {reason:'MR_ORIGINAL_RANGE_UNAVAILABLE',...observation};
    if(!range.edgeObserved)return {reason:'MR_RSI_EXTREME_NOT_AT_RANGE_EDGE',...observation};
    if(!(m.close>range.rangeLow&&m.close<range.rangeHigh))return {reason:'MR_RANGE_INVALIDATED',...observation};
    if((long?m.close>=(range.rangeHigh+range.rangeLow)/2:m.close<=(range.rangeHigh+range.rangeLow)/2))return {reason:'MR_RECOVERY_PAST_RANGE_MIDPOINT',...observation};
    stop=(long?range.rangeLow:range.rangeHigh)+(long?-1:1)*m.atr*c.stopAtrBuffer;
    target=m.close+(long?1:-1)*c.targetR*Math.abs(m.close-stop);
    const boundary={price:long?range.rangeHigh:range.rangeLow,knownAt:range.lastCloseAt,observedAt:now,source:'FROZEN_LOCAL_RANGE',timeframe:'5m'};
    const reference=require('./strategy-profit-plan').targetConstraint(f,direction,m.close,now);
    exitTargetConstraint=reference&&(long?reference.price<boundary.price:reference.price>boundary.price)?reference:boundary;
    target=long?Math.min(target,exitTargetConstraint.price):Math.max(target,exitTargetConstraint.price);
    quality={setup:82,structure:70,momentum:Math.min(100,60+signal.metadata.actualPullback*4)};
    meanReversionEvidence={...signal.metadata,at:signal.metadata.signalAt,rangeLow:range.rangeLow,rangeHigh:range.rangeHigh,rangeKnownAt:range.lastCloseAt};
    entryEvidence={mode:'RSI_TRAIL',confirmationAt:now};
    reasons=['Rango corroborado de 16 cierres 5m.','Recuperación dinámica RSI desde el extremo observado; sin segunda confirmación.'];
  }else if(strategy==='TREND_PULLBACK'){
    const result=setup.pullback(engine,symbol,direction,f,c,now);if(result.reason)return result;
    stop=result.stop;entryEvidence=result.evidence;
    target=m.close+(direction==='LONG'?1:-1)*c.targetR*Math.abs(m.close-stop);
    quality={setup:85,structure:88,momentum:75+Math.min(20,Math.abs(m.roc5||0)*10)};
    reasons=['Tendencia y estructura 1h/4h y 15m.','Recuperación 1m cerrada y precio posterior válido.'];
  }else{
    const result=setup.breakout(engine,symbol,f,c,now);if(result.reason)return result;
    direction=result.direction;const opposition=context(f,p,direction);if(!opposition.valid)return {reason:opposition.code};
    stop=result.stop;breakoutEvidence=result.evidence;entryEvidence=breakoutEvidence;
    target=m.close+(direction==='LONG'?1:-1)*c.targetR*Math.abs(m.close-stop);
    const sign=direction==='LONG'?1:-1,projection=breakoutEvidence.level+sign*(breakoutEvidence.rangeHigh-breakoutEvidence.rangeLow);
    const reference=require('./strategy-profit-plan').targetConstraint(f,direction,m.close,now);
    exitTargetConstraint={price:projection,knownAt:breakoutEvidence.structureKnownAt,observedAt:now,source:'FROZEN_12_5M_RANGE_PROJECTION',timeframe:'5m'};
    if(reference&&(reference.price-projection)*sign<0)exitTargetConstraint=reference;
    if((target-exitTargetConstraint.price)*sign>0)return {reason:'BREAKOUT_TARGET_NO_STRUCTURAL_ROOM'};
    quality={setup:88,structure:90,momentum:80,volatility:85};
    reasons=['Consolidación de 12 cierres 5m, excluida la vela de ruptura.','Cruce observado y aceptación de 15s o retest recuperado.'];
  }
  const op=require('./strategies').opportunity({symbol,strategy,direction,regime,features:f,market,entry:m.close,stop,target,quality,reasons,policy:p,now});
  if(!op)return {reason:'STRATEGIC_PLAN_INVALID',...observation};
  Object.assign(op,{volatilityRegime:regime.volatility,referenceTarget:target,localSetup:{model:MODEL,strategyRevision:p.strategyRevision,sourceCommit:SOURCE_COMMIT,entryContract:require('./algorithm-contract').entryPlanConstruction,structureSource:'CLOSED_5M',entryTimeframe:'5m',confirmation:entryEvidence},meanReversionEvidence,breakoutEvidence,exitTargetConstraint,
    exitPolicy:{mode:'HARD_TARGET',targetR:c.targetR,hardStopRequired:true,hardTargetRole:'FINAL',partialRequired:c.partialAtR>0}});
  op.featuresSnapshot={...op.featuresSnapshot,volatilityRegime:regime.volatility,originalQualities:{...qualities(op),holdingHorizonHours:op.holdingHorizonHours},localSetup:op.localSetup,meanReversionEvidence,breakoutEvidence,exitTargetConstraint,exitPolicy:op.exitPolicy};
  return {opportunity:op,...observation};
}
// Final checks preserve eligibility, frozen levels and fresh executable price;
// they do not repeat the detector or add a closed 1m certificate.
function checks(op,regime,f,p,now,v){
  const reasons=[],m=f?.['5m'],sign=op.direction==='LONG'?1:-1;
  if(!m||!Number.isFinite(m.close)||!Number.isFinite(m.lastUpdated)||m.lastUpdated>now||now-m.lastUpdated>60000)reasons.push('FEATURES_INCOMPLETE');
  if(![op.timestamp,op.validUntil,op.stopPrice,op.referenceTarget].every(Number.isFinite)||!(op.stopPrice>0&&op.referenceTarget>0))reasons.push('STRATEGIC_PLAN_INVALID');
  if(op.timestamp>now||now>=op.validUntil)reasons.push('OPPORTUNITY_TTL_REACHED');
  if(op.localSetup?.strategyRevision!==p.strategyRevision||op.localSetup?.entryTimeframe!=='5m'||op.localSetup?.entryContract!==require('./algorithm-contract').entryPlanConstruction)reasons.push('STRATEGY_POLICY_UPDATE_REQUIRED');
  const selection=new (require('./selector'))().select({regime,features:f,policy:p}).find(x=>x.strategy===op.strategy);
  if(!selection?.eligible||(selection.direction&&selection.direction!==op.direction)||!context(f,p,op.direction,op.strategy).valid)reasons.push('REGIME_NO_LONGER_ELIGIBLE');
  if((m?.close-op.stopPrice)*sign<=0)reasons.push('SCALP_STOP_INVALIDATED');
  // A causally observed stop breach cannot be resurrected by a later quote.
  // This consumes existing cached observations, not a new confirmation/REST.
  const crossed=require('./micro-entry').closedCandles(f,op.timestamp,now,false,480000).some(c=>sign>0?c.low<=op.stopPrice:c.high>=op.stopPrice);
  if(crossed&&!reasons.includes('SCALP_STOP_INVALIDATED'))reasons.push('SCALP_STOP_INVALIDATED');
  if((op.referenceTarget-m?.close)*sign<=0)reasons.push('SCALP_TARGET_ALREADY_REACHED');
  const evidence=op.localSetup?.confirmation,atr=m?.atr;
  const milestone=op.strategy==='TREND_PULLBACK'?evidence?.recoveryAt:op.strategy==='BREAKOUT'?evidence?.breakAt:op.meanReversionEvidence?.enteredAt;
  if(!evidence||![evidence.confirmationAt,milestone].every(Number.isFinite)||evidence.confirmationAt>op.timestamp||
    !(evidence.confirmationAt>milestone)||m?.lastUpdated<evidence.confirmationAt||
    op.strategy==='BREAKOUT'&&!(evidence.structureKnownAt<=milestone))reasons.push('SETUP_CONFIRMATION_INVALID');
  if(op.strategy==='TREND_PULLBACK'&&evidence&&evidence.mode!=='HISTORICAL_CURRENT_CONDITIONS')reasons.push('SETUP_CONFIRMATION_INVALID');
  if(op.strategy==='TREND_PULLBACK'){
    const current=require('./intraday-setup').historicalPullback(f,p.strategyPolicies.TREND_PULLBACK,op.direction);
    if(current.reason)reasons.push(current.reason);
  }
  if(op.strategy==='BREAKOUT'&&evidence){
    if(!op.exitTargetConstraint||!(op.exitTargetConstraint.knownAt<=op.timestamp&&op.exitTargetConstraint.observedAt<=op.timestamp))reasons.push('STRATEGIC_PLAN_INVALID');
    if(evidence.mode==='DIRECT'&&evidence.confirmationAt-evidence.breakAt<require('./intraday-setup').rules.acceptanceMs||evidence.mode==='RETEST'&&!(evidence.retestAt>evidence.breakAt&&evidence.confirmationAt>evidence.retestAt))reasons.push('SETUP_CONFIRMATION_INVALID');
    if(evidence.mode==='DIRECT'&&now-evidence.breakAt>90000)reasons.push('BREAKOUT_DIRECT_ENTRY_EXPIRED');
    const extension=(m?.close-evidence.level)*sign/atr;
    if(extension>p.strategyPolicies.BREAKOUT.maxExtensionAtr)reasons.push('BREAKOUT_DIRECT_ENTRY_EXPIRED');
    else if(extension<require('./intraday-setup').rules.minBreakoutAtr)reasons.push('INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW');
  }
  const risk=(m?.close-op.stopPrice)*sign,rr=(op.referenceTarget-m?.close)*sign/risk;
  return {valid:!reasons.length,reasons,transient:reasons.length>0&&reasons.every(code=>code==='INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW'),rr,volume:v,viabilityEvidence:{at:now,strategy:op.strategy,sourceCommit:SOURCE_COMMIT,
    rewardRisk:{grossRR:rr,entryReference:m?.close,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,initialRiskPerUnit:risk,observedAt:now}}};
}
function qualities(op){return {setupQuality:op.setupQuality,structureQuality:op.structureQuality,momentumQuality:op.momentumQuality,volatilitySuitability:op.volatilitySuitability};}
module.exports={MODEL,SOURCE_COMMIT,weights,overrides,localFeatures,closedReversionRange,reversionRange,context,classify,meanReversionEligible,regimeForOpportunity,marginAllocation,marginBudget,qualityMultiplier,createSignal,checks,qualities};
