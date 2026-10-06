const {randomUUID}=require('node:crypto');
const PullbackTrace=require('./pullback-trace');
const RsiState=require('./rsi-state');
const StrategySelector=require('./selector');
const {mergePolicy}=require('./policy');
const n=value=>Number(value||0);

function opportunity({symbol,strategy,direction,regime,features,market,entry,stop,target,reasons=[],risks=[],warnings=[],quality={},now=Date.now(),policy={}}){
  const distance=Math.abs(entry-stop),rr=distance?Math.abs(target-entry)/distance:0;if(!(entry>0&&distance>0&&rr>1))return null;
  return {strategyEngineVersion:policy.strategyEngineVersion||mergePolicy(policy).strategyEngineVersion,id:randomUUID(),symbol,settlementAsset:market.settlementAsset||policy.settlementAsset||'USDT',strategy,direction,regime:regime.name,regimeConfidence:regime.confidence,entryReference:entry,entryType:'MARKET',invalidationPrice:stop,stopPrice:stop,stopDistancePct:distance/entry*100,targetCandidates:[target],expectedRR:rr,volatility:n(features['5m'].atrPct),volatilitySuitability:quality.volatility??(features['5m'].atrPct>.08&&features['5m'].atrPct<3?85:55),liquidity:n(market.liquidityProxy||market.quoteVolume),quoteVolume:n(market.quoteVolume),topBookNotional:n(market.topBookNotional),activity:n(market.trades||market.count),liquidityQuality:Math.min(100,Math.max(0,((Math.log10(Math.max(1,n(market.quoteVolume)))-6)/3*70)+Math.min(20,Math.log10(Math.max(1,n(market.topBookNotional)))*4)+Math.min(10,Math.log10(Math.max(1,n(market.trades||market.count)))*2))),holdingHorizonHours:n(policy.strategyPolicies?.[strategy]?.timeStopHours||8),spread:n(market.spreadPct),spreadPct:n(market.spreadPct),funding:n(market.funding),fundingIntervalHours:n(market.fundingIntervalHours||8),fundingIntervalSource:market.fundingIntervalSource||'ESTIMATED_8H',nextFundingTime:market.nextFundingTime||null,expectedFundingImpactPct:-n(market.funding)*(direction==='LONG'?1:-1)*n(policy.strategyPolicies?.[strategy]?.timeStopHours||8)/n(market.fundingIntervalHours||8)*100,featuresSnapshot:{...features,exchangeFilters:market.filters||[]},setupQuality:quality.setup||70,structureQuality:quality.structure||70,momentumQuality:quality.momentum||70,risks,warnings,reasons,createdAt:new Date(now).toISOString(),timestamp:now,validUntil:now+n(policy.opportunityTtlMinutes||5)*60000,status:'DETECTED'};
}

class StrategyEngine{
  constructor(){this.contexts=new Map();this.selector=new StrategySelector();this.pullbackTrace=new PullbackTrace();this.regimeHistory=new Map();}
  context(symbol){if(!this.contexts.has(symbol))this.contexts.set(symbol,new RsiState());return this.contexts.get(symbol);}
  reset(symbol){if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.contexts.delete(symbol);this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else {this.contexts.clear();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  invalidate(symbol){if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.context(symbol).invalidate();this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else{for(const state of this.contexts.values())state.invalidate();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  setCooldown(symbol,closedAt,minutes){const until=new Date(closedAt).getTime()+n(minutes)*60000;if(until>Date.now())this.context(symbol).setCooldown(until);}
  selectorResult(regime,features,policy){return this.selector.select({regime,features,policy});}
  preview(symbol,regime,f,market,policy={}){return require('./alpha').preview(this,symbol,regime,f,mergePolicy(policy));}
  detectDetailed(symbol,regime,f,market,rawPolicy={},now=Date.now()){return require('./alpha').detect(this,symbol,regime,f,market,mergePolicy(rawPolicy),now);}
  detect(...args){return this.detectDetailed(...args).opportunities;}
  revalidateOpportunity(op,regime,features,policy,now=Date.now()){return require('./alpha').revalidate(op,regime,features,mergePolicy(policy),now);}
  meanReversion(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.MEAN_REVERSION,state=this.context(symbol),signal=state.evaluate({symbol,rsi:f['5m'].rsi,triggerAllowed:Number.isFinite(f['5m'].open)&&(f['5m'].close-f['5m'].open)*(state.candidate?.direction==='LONG'?1:-1)>0},{overbought:c.overbought,oversold:c.oversold,shortMediumThreshold:c.shortMediumThreshold,shortExtremeThreshold:c.shortExtremeThreshold,longMediumThreshold:c.longMediumThreshold,longExtremeThreshold:c.longExtremeThreshold,dynamicEnabled:c.dynamicEnabled,fixedTrail:c.fixedTrail,trailMin:c.trailMin,trailMed:c.trailMed,trailMax:c.trailMax,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000,allowLong:true,allowShort:true},now);
    if(signal.action==='NONE')return {reason:`RSI ${n(f['5m'].rsi).toFixed(1)} · estado ${state.status}.`,direction:state.candidate?.direction||state.waitingSide||null,transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:state.snapshot(f['5m'].rsi,{...c,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000},now)};
    const direction=signal.action,entry=f['5m'].close,atr=f['15m'].atr,buffer=atr*n(c.stopAtrBuffer),structure=direction==='LONG'?f['15m'].recentLow:f['15m'].recentHigh,stop=direction==='LONG'?Math.min(structure-buffer,entry-atr):Math.max(structure+buffer,entry+atr),target=direction==='LONG'?Math.min(entry+n(c.targetR)*Math.abs(entry-stop),f['15m'].rangeHigh-buffer):Math.max(entry-n(c.targetR)*Math.abs(entry-stop),f['15m'].rangeLow+buffer);
    return {opportunity:opportunity({symbol,strategy:'MEAN_REVERSION',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:[`RSI revirtió ${signal.metadata.actualPullback.toFixed(1)} puntos desde ${signal.metadata.extremeRsi.toFixed(1)}.`,`Candidato ${signal.metadata.candidateId}.`],risks:['La reversión puede fallar si el rango se transforma en tendencia.'],quality:{setup:82,structure:70,momentum:Math.min(100,60+signal.metadata.actualPullback*4)}})};
  }

}
const singleton=new StrategyEngine();
module.exports={StrategyEngine,detect:(...args)=>singleton.detect(...args),detectDetailed:(...args)=>singleton.detectDetailed(...args),reset:symbol=>singleton.reset(symbol),opportunity};
