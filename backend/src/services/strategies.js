const {randomUUID}=require('node:crypto');
const PullbackTrace=require('./pullback-trace');
const RsiState=require('./rsi-state');
const StrategySelector=require('./selector');
const {mergePolicy}=require('./policy');
const n=value=>Number(value||0);

function opportunity({symbol,strategy,direction,regime,features,market,entry,stop,target,reasons=[],risks=[],warnings=[],quality={},now=Date.now(),policy={}}){
  const rules=policy.strategyPolicies?.[strategy],horizon=require('./scalping').enabled(policy)?n(rules?.maxHoldingMinutes)/60:n(rules?.timeStopHours||8);
  const distance=Math.abs(entry-stop),rr=distance?Math.abs(target-entry)/distance:0;if(!(entry>0&&distance>0&&rr>1))return null;
  return {policyFingerprint:mergePolicy(policy).policyFingerprint,id:randomUUID(),symbol,settlementAsset:market.settlementAsset||policy.settlementAsset||'USDT',strategy,direction,regime:regime.name,regimeConfidence:regime.confidence,entryReference:entry,entryType:'MARKET',invalidationPrice:stop,stopPrice:stop,stopDistancePct:distance/entry*100,targetCandidates:[target],expectedRR:rr,volatility:n(features['5m'].atrPct),volatilitySuitability:quality.volatility??(features['5m'].atrPct>.08&&features['5m'].atrPct<3?85:55),liquidity:n(market.liquidityProxy||market.quoteVolume),quoteVolume:n(market.quoteVolume),topBookNotional:n(market.topBookNotional),activity:n(market.trades||market.count),liquidityQuality:Math.min(100,Math.max(0,((Math.log10(Math.max(1,n(market.quoteVolume)))-6)/3*70)+Math.min(20,Math.log10(Math.max(1,n(market.topBookNotional)))*4)+Math.min(10,Math.log10(Math.max(1,n(market.trades||market.count)))*2))),holdingHorizonHours:horizon,spread:n(market.spreadPct),spreadPct:n(market.spreadPct),funding:n(market.funding),fundingIntervalHours:n(market.fundingIntervalHours||8),fundingIntervalSource:market.fundingIntervalSource||'ESTIMATED_8H',nextFundingTime:market.nextFundingTime||null,expectedFundingImpactPct:-n(market.funding)*(direction==='LONG'?1:-1)*horizon/n(market.fundingIntervalHours||8)*100,featuresSnapshot:{...features,exchangeFilters:market.filters||[]},setupQuality:quality.setup||70,structureQuality:quality.structure||70,momentumQuality:quality.momentum||70,risks,warnings,reasons,createdAt:new Date(now).toISOString(),timestamp:now,validUntil:now+n(policy.opportunityTtlMinutes||8)*60000,status:'DETECTED'};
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
      if(op.microEntry){Object.assign(op.microEntry,{ready:false,rearmAt:now,reason:'POST_GAP_NEW_MICRO_CERTIFICATE_REQUIRED'});delete op.microEntry.candle;delete op.microEntry.triggerLevel;delete op.microEntry.triggerCrossAt;}
      this.alphaPending.set(key,v);
    }
  }
  setCooldown(symbol,closedAt,minutes){const until=new Date(closedAt).getTime()+n(minutes)*60000;if(until>Date.now())this.context(symbol).setCooldown(until);}
  selectorResult(regime,features,policy){return this.selector.select({regime,features,policy});}
  preview(symbol,regime,f,market,policy={}){return require('./alpha').preview(this,symbol,regime,f,mergePolicy(policy));}
  detectDetailed(symbol,regime,f,market,rawPolicy={},now=Date.now()){return require('./alpha').detect(this,symbol,regime,f,market,mergePolicy(rawPolicy),now);}
  detect(...args){return this.detectDetailed(...args).opportunities;}
  revalidateOpportunity(op,regime,features,policy,now=Date.now()){return require('./alpha').revalidate(op,regime,features,mergePolicy(policy),now);}
  meanReversion(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.MEAN_REVERSION,state=this.context(symbol);
    const span=f['15m'].rangeHigh-f['15m'].rangeLow,position=(f['5m'].close-f['15m'].rangeLow)/span;
    const signal=state.evaluate({symbol,rsi:f['5m'].rsi,triggerAllowed:false},{...c,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000,allowLong:span>0&&position>0&&position<=c.maxRangePositionLong,allowShort:span>0&&position<1&&position>=c.minRangePositionShort},now);
    const candidate=state.candidate;
    if(!candidate)return {reason:'MR_WAITING_RSI_EXTREME',transition:signal.transition,armed:signal.armed,expired:signal.expired};
    if(signal.armed){Object.assign(candidate,{extremePrice:f['5m'].close,rangeLow:f['15m'].rangeLow,rangeHigh:f['15m'].rangeHigh,rangeMid:(f['15m'].rangeLow+f['15m'].rangeHigh)/2,rangePosition:position,rangeObservedAt:now,rangeSource:'PRIOR_20_CLOSED_15M',rangeFeatureObservedAt:f['15m'].observedAt??null});signal.armed={...candidate};}
    if(candidate.rangeLow!==f['15m'].rangeLow||candidate.rangeHigh!==f['15m'].rangeHigh){state.invalidate('MR_RANGE_CHANGED');return {reason:'MR_RANGE_CHANGED',transition:state.lastTransition};}
    const direction=candidate.direction,entry=f['5m'].close,atr=f['15m'].atr,buffer=atr*n(c.stopAtrBuffer),structure=direction==='LONG'?f['15m'].recentLow:f['15m'].recentHigh;
    const stop=direction==='LONG'?Math.min(structure-buffer,entry-atr):Math.max(structure+buffer,entry+atr),target=candidate.rangeMid;
    if((target-entry)*(direction==='LONG'?1:-1)<=0)return {reason:'MR_MIDPOINT_BEHIND_ENTRY',transition:signal.transition,armed:signal.armed};
    const op=opportunity({symbol,strategy:'MEAN_REVERSION',direction,regime,features:f,market,entry,stop,target,policy,now});
    if(op)op.meanReversionEvidence={at:candidate.enteredAt,extremeAt:candidate.enteredAt,extremePrice:candidate.extremePrice??entry,extremeRsi:candidate.extremeValue,trail:candidate.currentRequiredTrail,candidateId:candidate.candidateId,rangeLow:candidate.rangeLow,rangeHigh:candidate.rangeHigh,rangeMid:target,rangeObservedAt:candidate.rangeObservedAt,rangeSource:candidate.rangeSource,rangeFeatureObservedAt:candidate.rangeFeatureObservedAt,rangePosition:(entry-candidate.rangeLow)/(candidate.rangeHigh-candidate.rangeLow)};
    return {opportunity:op,transition:signal.transition,armed:signal.armed};
  }

}
const singleton=new StrategyEngine();
module.exports={StrategyEngine,detect:(...args)=>singleton.detect(...args),detectDetailed:(...args)=>singleton.detectDetailed(...args),reset:symbol=>singleton.reset(symbol),opportunity};
