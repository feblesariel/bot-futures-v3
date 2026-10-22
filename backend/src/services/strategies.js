const {randomUUID}=require('node:crypto');
const PullbackTrace=require('./pullback-trace');
const RsiState=require('./rsi-state');
const StrategySelector=require('./selector');
const {mergePolicy}=require('./policy');
const n=value=>Number(value||0);

function opportunity({symbol,strategy,direction,regime,features,market,entry,stop,target,reasons=[],risks=[],warnings=[],quality={},now=Date.now(),policy={}}){
  const rules=policy.strategyPolicies?.[strategy],horizon=rules?.maxHoldingMinutes!=null?n(rules.maxHoldingMinutes)/60:n(rules?.timeStopHours||8);
  // A strategic proposal is not order authorization; current-price costs and
  // all modern financial/execution gates run before any entry.
  const sign=direction==='LONG'?1:direction==='SHORT'?-1:0;
  const distance=(entry-stop)*sign,rr=distance?(target-entry)*sign/distance:0;if(!(entry>0&&distance>0&&rr>0))return null;
  return {policyFingerprint:mergePolicy(policy).policyFingerprint,id:randomUUID(),symbol,settlementAsset:market.settlementAsset||policy.settlementAsset||'USDT',strategy,direction,regime:regime.name,regimeConfidence:regime.confidence,entryReference:entry,entryType:'MARKET',invalidationPrice:stop,stopPrice:stop,stopDistancePct:distance/entry*100,targetCandidates:[target],expectedRR:rr,volatility:n(features['5m'].atrPct),volatilitySuitability:quality.volatility??(features['5m'].atrPct>.08&&features['5m'].atrPct<3?85:55),liquidity:n(market.liquidityProxy||market.quoteVolume),quoteVolume:n(market.quoteVolume),topBookNotional:n(market.topBookNotional),activity:n(market.trades||market.count),liquidityQuality:Math.min(100,Math.max(0,((Math.log10(Math.max(1,n(market.quoteVolume)))-6)/3*70)+Math.min(20,Math.log10(Math.max(1,n(market.topBookNotional)))*4)+Math.min(10,Math.log10(Math.max(1,n(market.trades||market.count)))*2))),holdingHorizonHours:horizon,spread:n(market.spreadPct),spreadPct:n(market.spreadPct),funding:n(market.funding),fundingIntervalHours:n(market.fundingIntervalHours||8),fundingIntervalSource:market.fundingIntervalSource||'ESTIMATED_8H',nextFundingTime:market.nextFundingTime||null,expectedFundingImpactPct:-n(market.funding)*(direction==='LONG'?1:-1)*horizon/n(market.fundingIntervalHours||8)*100,featuresSnapshot:{...features,exchangeFilters:market.filters||[]},setupQuality:quality.setup||70,structureQuality:quality.structure||70,momentumQuality:quality.momentum||70,risks,warnings,reasons,createdAt:new Date(now).toISOString(),timestamp:now,validUntil:now+n(policy.opportunityTtlMinutes||5)*60000,status:'DETECTED'};
}

class StrategyEngine{
  constructor(){this.contexts=new Map();this.selector=new StrategySelector();this.pullbackTrace=new PullbackTrace();this.regimeHistory=new Map();}
  context(symbol){if(!this.contexts.has(symbol))this.contexts.set(symbol,new RsiState());return this.contexts.get(symbol);}
  reset(symbol){if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.contexts.delete(symbol);this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else {this.contexts.clear();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  invalidate(symbol){if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.context(symbol).invalidate();this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else{for(const state of this.contexts.values())state.invalidate();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  suspend(symbol,now=Date.now()){
    const saved=[...this.alphaPending||[]].filter(([,v])=>(!symbol||v.raw.symbol===symbol)&&v.raw.localSetup?.model===require('./scalping').MODEL&&v.raw.validUntil>now);
    const contexts=new Map(saved.map(([,v])=>[v.raw.symbol,{state:this.contexts.has(v.raw.symbol)?structuredClone({...this.contexts.get(v.raw.symbol)}):null,trace:this.pullbackTrace.states.get(v.raw.symbol),regime:this.regimeHistory.get(v.raw.symbol)}]));
    this.invalidate(symbol);
    for(const [name,v]of contexts){if(v.state)Object.assign(this.context(name),v.state);if(v.trace)this.pullbackTrace.states.set(name,v.trace);if(v.regime)this.regimeHistory.set(name,v.regime);}
    for(const [key,v]of saved){
      const op=v.raw;op.signalStage='DETECTED';op.confirmation={...op.confirmation,confirmationAt:null};
      this.alphaPending.set(key,v);
    }
  }
  setCooldown(symbol,closedAt,minutes){const until=new Date(closedAt).getTime()+n(minutes)*60000;if(until>Date.now())this.context(symbol).setCooldown(until);}
  historicalPreview(symbol,regime,f,market,policy={}){const selections=this.selectorResult(regime,f,policy),m=f['5m'],s=f['15m'];let proximity=0;for(const item of selections.filter(x=>x.eligible)){if(item.strategy==='MEAN_REVERSION'){const c=policy.strategyPolicies.MEAN_REVERSION,zone=Math.min(Math.abs(m.rsi-c.overbought),Math.abs(m.rsi-c.oversold));proximity=Math.max(proximity,Math.max(0,100-zone*5));}if(item.strategy==='TREND_PULLBACK'){const distance=Math.abs(s.close-s.ema20)/Math.max(s.atr,1e-12);proximity=Math.max(proximity,Math.max(0,100-distance*45));}if(item.strategy==='BREAKOUT'){const level=regime.name==='TREND_UP'?s.rangeHigh:s.rangeLow,distance=Math.abs(m.close-level)/Math.max(m.atr,1e-12);proximity=Math.max(proximity,Math.max(0,100-distance*35));}}return {selections,proximity};}
  meanReversion(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.MEAN_REVERSION,state=this.context(symbol),signal=state.evaluate({symbol,rsi:f['5m'].rsi},{overbought:c.overbought,oversold:c.oversold,shortMediumThreshold:c.shortMediumThreshold,shortExtremeThreshold:c.shortExtremeThreshold,longMediumThreshold:c.longMediumThreshold,longExtremeThreshold:c.longExtremeThreshold,dynamicEnabled:c.dynamicEnabled,fixedTrail:c.fixedTrail,trailMin:c.trailMin,trailMed:c.trailMed,trailMax:c.trailMax,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000,allowLong:true,allowShort:true},now);
    if(signal.action==='NONE')return {reason:`RSI ${n(f['5m'].rsi).toFixed(1)} · estado ${state.status}.`,direction:state.candidate?.direction||state.waitingSide||null,transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:state.snapshot(f['5m'].rsi,{...c,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000},now)};
    const direction=signal.action,entry=f['5m'].close,atr=f['15m'].atr,buffer=atr*n(c.stopAtrBuffer),structure=direction==='LONG'?f['15m'].recentLow:f['15m'].recentHigh,stop=direction==='LONG'?Math.min(structure-buffer,entry-atr):Math.max(structure+buffer,entry+atr),target=direction==='LONG'?entry+n(c.targetR)*Math.abs(entry-stop):entry-n(c.targetR)*Math.abs(entry-stop);
    const meanReversionEvidence={...signal.metadata,trail:signal.metadata.requiredTrail,rsiSource:'CURRENT_5M',candleOpenTime:f['5m'].openTime};
    return {opportunity:{...opportunity({symbol,strategy:'MEAN_REVERSION',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:[`RSI revirtió ${signal.metadata.actualPullback.toFixed(1)} puntos desde ${signal.metadata.extremeRsi.toFixed(1)}.`,`Candidato ${signal.metadata.candidateId}.`],risks:['La reversión puede fallar si el rango se transforma en tendencia.'],quality:{setup:82,structure:70,momentum:Math.min(100,60+signal.metadata.actualPullback*4)}}),meanReversionEvidence,featuresSnapshot:{...f,meanReversionEvidence,exchangeFilters:market.filters||[]}}};
  }
  trendPullback(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.TREND_PULLBACK,direction=selected.direction,m=f['5m'],s=f['15m'],long=direction==='LONG',structure=long?(s.close>s.recentLow&&(s.higherLow||s.close>s.ema50)):(s.close<s.recentHigh&&(s.lowerHigh||s.close<s.ema50)),distance=Math.abs(s.close-s.ema20)/Math.max(s.atr,1e-12),pullback=distance<=n(c.pullbackAtr),recovery=long?(m.close>m.ema20&&m.roc5>0&&m.rsi>=n(c.recoveryRsiLong)):(m.close<m.ema20&&m.roc5<0&&m.rsi<=n(c.recoveryRsiShort)),volume=m.volumeRatio>=n(c.minVolumeRatio),missing=[];
    let setupTrace=this.pullbackTrace.observe(symbol,direction,f,now,pullback,recovery);
    if(c.requirePriorPullback&&!setupTrace.pullbackStartedAt)missing.push('sin pullback previo observado');
    if(c.requireHigherLow&&!(long?s.higherLow:s.lowerHigh))missing.push('swing de continuidad no confirmado');
    if(c.allowEma50Fallback===false&&!(long?s.higherLow:s.lowerHigh))missing.push('fallback EMA50 deshabilitado');
    if(!structure)missing.push('estructura 15m no preserva la tendencia');if(!pullback)missing.push('precio demasiado lejos de EMA20 15m');if(!recovery)missing.push('momentum 5m aún no recuperó dirección');if(!volume)missing.push('actividad de volumen insuficiente');if(missing.length)return {reason:missing.join('; '),setupTrace};
    setupTrace=this.pullbackTrace.triggered(symbol,f,now);
    const entry=m.close,buffer=s.atr*n(c.stopAtrBuffer),swing=long?s.recentLow:s.recentHigh,stop=long?Math.min(swing-buffer,entry-s.atr):Math.max(swing+buffer,entry+s.atr),target=long?entry+n(c.targetR)*Math.abs(entry-stop):entry-n(c.targetR)*Math.abs(entry-stop);
    return {setupTrace,opportunity:{...opportunity({symbol,strategy:'TREND_PULLBACK',direction,regime,features:{...f,setupTrace},market,entry,stop,target,policy,now,reasons:['Tendencia 1h/4h alineada.',`Pullback 15m a ${distance.toFixed(2)} ATR de EMA20 preservó estructura.`,`Momentum 5m recuperó ${direction}.`],risks:['Una ruptura del swing de invalidación cancela la tesis.'],quality:{setup:85,structure:88,momentum:75+Math.min(20,Math.abs(m.roc5)*10)}}),setupTrace}};
  }
  breakout(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.BREAKOUT,direction=selected.direction,m=f['5m'],s=f['15m'],long=direction==='LONG',level=long?s.rangeHigh:s.rangeLow,broke=long?m.close>level:m.close<level,extension=Math.abs(m.close-level)/Math.max(m.atr,1e-12),expanded=m.atrPct>=f['1h'].atrPct*.45,missing=[];
    // Observe the existing comparisons, including their order, without adding gates.
    require('./breakout-observation').breakoutObservation.filters({RANGE_BREAK:broke,COMPRESSION:!(s.compression>n(c.maxCompression)),VOLUME:!(m.volumeRatio<n(c.minVolumeRatio)),EXPANSION:expanded,EXTENSION:!(extension>n(c.maxExtensionAtr))},now);
    if(!broke)missing.push('nivel 15m aún no fue superado');if(s.compression>n(c.maxCompression))missing.push('sin compresión previa suficiente');if(m.volumeRatio<n(c.minVolumeRatio))missing.push('ruptura sin volumen');if(!expanded)missing.push('sin expansión de volatilidad');if(extension>n(c.maxExtensionAtr))missing.push('ruptura demasiado extendida');if(missing.length)return {reason:missing.join('; ')};
    const entry=m.close,stop=long?level-s.atr*n(c.stopAtrBuffer):level+s.atr*n(c.stopAtrBuffer),target=long?entry+n(c.targetR)*Math.abs(entry-stop):entry-n(c.targetR)*Math.abs(entry-stop);
    return {opportunity:opportunity({symbol,strategy:'BREAKOUT',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:['Ruptura de rango 15m a favor de tendencia.',`Volumen ${m.volumeRatio.toFixed(2)}x y expansión de ATR confirmados.`,`Extensión ${extension.toFixed(2)} ATR: no se persigue una ruptura tardía.`],risks:['Una falsa ruptura puede regresar dentro del rango.'],quality:{setup:88,structure:90,momentum:80,volatility:85}})};
  }
  selectorResult(regime,features,policy){return this.selector.select({regime,features,policy});}
  preview(symbol,regime,f,market,policy={}){return require('./alpha').preview(this,symbol,regime,f,mergePolicy(policy));}
  detectDetailed(symbol,regime,f,market,rawPolicy={},now=Date.now()){return require('./alpha').detect(this,symbol,regime,f,market,rawPolicy,now);}
  detect(...args){return this.detectDetailed(...args).opportunities;}
  revalidateOpportunity(op,regime,features,policy,now=Date.now()){return require('./alpha').revalidate(op,regime,features,policy,now);}


}
const singleton=new StrategyEngine();
module.exports={StrategyEngine,detect:(...args)=>singleton.detect(...args),detectDetailed:(...args)=>singleton.detectDetailed(...args),reset:symbol=>singleton.reset(symbol),opportunity};
