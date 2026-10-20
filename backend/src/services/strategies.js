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
  clearProvisional(symbol){if(symbol){this.breakoutSetups?.delete(symbol);for(const key of this.intradayObservations?.keys()||[])if(key.startsWith(symbol+':'))this.intradayObservations.delete(key);}else {this.breakoutSetups?.clear();this.intradayObservations?.clear();}}
  reset(symbol){this.clearProvisional(symbol);if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.contexts.delete(symbol);this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else {this.contexts.clear();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  invalidate(symbol){this.clearProvisional(symbol);if(this.alphaPending){for(const key of this.alphaPending.keys())if(!symbol||key.startsWith(symbol+':'))this.alphaPending.delete(key);}if(symbol){this.context(symbol).invalidate();this.pullbackTrace.states.delete(symbol);this.regimeHistory.delete(symbol);}else{for(const state of this.contexts.values())state.invalidate();this.pullbackTrace.clear();this.regimeHistory.clear();}}
  suspend(symbol,now=Date.now()){
    if(symbol)(this.setupRearmBySymbol ||= new Map()).set(symbol,now);
    else{this.setupRearmAt=now;this.setupRearmBySymbol?.clear();}
    if(symbol)this.breakoutSetups?.delete(symbol);else this.breakoutSetups?.clear();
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
  detectDetailed(symbol,regime,f,market,rawPolicy={},now=Date.now()){return require('./alpha').detect(this,symbol,regime,f,market,rawPolicy,now);}
  detect(...args){return this.detectDetailed(...args).opportunities;}
  revalidateOpportunity(op,regime,features,policy,now=Date.now()){return require('./alpha').revalidate(op,regime,features,policy,now);}


}
const singleton=new StrategyEngine();
module.exports={StrategyEngine,detect:(...args)=>singleton.detect(...args),detectDetailed:(...args)=>singleton.detectDetailed(...args),reset:symbol=>singleton.reset(symbol),opportunity};
