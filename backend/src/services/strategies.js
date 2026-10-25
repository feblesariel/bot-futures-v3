const {randomUUID}=require('node:crypto');
const PullbackTrace=require('./pullback-trace');
const RsiState=require('./rsi-state');
const StrategySelector=require('./selector');
const {mergePolicy}=require('./policy');
const n=value=>Number(value||0);
const conditions=require('./strategy-conditions');

function opportunity({symbol,strategy,direction,regime,features,market,entry,stop,target,reasons=[],risks=[],warnings=[],quality={},now=Date.now(),policy={}}){
  const rules=policy.strategyPolicies?.[strategy],horizon=rules?.maxHoldingMinutes!=null?n(rules.maxHoldingMinutes)/60:n(rules?.timeStopHours||8);
  // A strategic proposal is not order authorization; current-price costs and
  // all modern financial/execution gates run before any entry.
  const sign=direction==='LONG'?1:direction==='SHORT'?-1:0;
  const distance=(entry-stop)*sign,rr=distance?(target-entry)*sign/distance:0;if(!(entry>0&&distance>0&&rr>0))return null;
  return {mode:market.mode,policyFingerprint:mergePolicy(policy).policyFingerprint,id:randomUUID(),symbol,settlementAsset:market.settlementAsset||policy.settlementAsset||'USDT',strategy,direction,regime:regime.name,regimeConfidence:regime.confidence,entryReference:entry,entryType:'MARKET',invalidationPrice:stop,stopPrice:stop,stopDistancePct:distance/entry*100,targetCandidates:[target],expectedRR:rr,volatility:n(features['5m'].atrPct),volatilitySuitability:quality.volatility??(features['5m'].atrPct>.08&&features['5m'].atrPct<3?85:55),liquidity:n(market.liquidityProxy||market.quoteVolume),quoteVolume:n(market.quoteVolume),topBookNotional:n(market.topBookNotional),activity:n(market.trades||market.count),liquidityQuality:Math.min(100,Math.max(0,((Math.log10(Math.max(1,n(market.quoteVolume)))-6)/3*70)+Math.min(20,Math.log10(Math.max(1,n(market.topBookNotional)))*4)+Math.min(10,Math.log10(Math.max(1,n(market.trades||market.count)))*2))),holdingHorizonHours:horizon,spread:n(market.spreadPct),spreadPct:n(market.spreadPct),funding:n(market.funding),fundingIntervalHours:n(market.fundingIntervalHours||8),fundingIntervalSource:market.fundingIntervalSource||'ESTIMATED_8H',nextFundingTime:market.nextFundingTime||null,expectedFundingImpactPct:-n(market.funding)*(direction==='LONG'?1:-1)*horizon/n(market.fundingIntervalHours||8)*100,featuresSnapshot:{...features,exchangeFilters:market.filters||[]},setupQuality:quality.setup||70,structureQuality:quality.structure||70,momentumQuality:quality.momentum||70,risks,warnings,reasons,createdAt:new Date(now).toISOString(),timestamp:now,validUntil:now+n(policy.opportunityTtlMinutes||5)*60000,status:'DETECTED'};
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
  proposal(args,evidence,extra={}){
    const op=opportunity(args);if(!op)return null;
    const result={...op,...extra,setupEvidence:evidence,exitTargetConstraint:{price:args.target,knownAt:evidence.knownAt,observedAt:args.now},featuresSnapshot:{...op.featuresSnapshot,...extra,setupEvidence:evidence,exitTargetConstraint:{price:args.target,knownAt:evidence.knownAt,observedAt:args.now}}};
    return {...result,...conditions.qualities(result,args.features)};
  }
  meanReversion(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.MEAN_REVERSION,state=this.context(symbol),range=conditions.rangeOf(f,now);
    if(!conditions.rangeValid(f,range)){state.invalidate();return {reason:'RANGE_INVALIDATED'};}
    const signal=state.evaluate({symbol,rsi:f['5m'].rsi},{...c,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000,allowLong:true,allowShort:true},now);
    if(signal.action==='NONE')return {reason:'RSI_RECOVERY_PENDING',direction:state.candidate?.direction||state.waitingSide||null,transition:signal.transition,armed:signal.armed,expired:signal.expired,strategyState:state.snapshot(f['5m'].rsi,{...c,maxExtremeTimeMs:n(c.extremeValidityMinutes)*60000},now)};
    const direction=signal.action,long=direction==='LONG',entry=f['5m'].close,position=(entry-range.low)/(range.high-range.low);
    if(long?position>.35:position<.65)return {reason:'RANGE_EXTREME_LOST'};
    const stop=long?range.low-f['15m'].atr*c.stopAtrBuffer:range.high+f['15m'].atr*c.stopAtrBuffer;
    const target=conditions.objective(f,direction,entry,stop,long?range.high:range.low,c.targetR,now);
    const meanReversionEvidence={...signal.metadata,trail:signal.metadata.requiredTrail,rsiSource:'CURRENT_5M',candleOpenTime:f['5m'].openTime};
    return {opportunity:this.proposal({symbol,strategy:'MEAN_REVERSION',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:['Precio dentro del rango cerrado de 15m y recuperación RSI vigente.']},{range:{...range},knownAt:now},{meanReversionEvidence})};
  }
  trendPullback(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.TREND_PULLBACK,direction=selected.direction,long=direction==='LONG',m=f['5m'];
    if(!conditions.context(direction,f)){this.pullbackTrace.states.delete(symbol);return {reason:'TREND_STRUCTURE_LOST'};}
    let evidence=this.pullbackTrace.observe(symbol,direction,f,now,market);
    if(evidence.stage!=='RECOVERY_CONFIRMED')return {reason:'SIGNIFICANT_PULLBACK_AND_RECOVERY_REQUIRED',setupTrace:evidence};
    if(evidence.recoveryProof)evidence={...evidence,confirmationPath:'LOCAL_RETEST_RECLAIM'};
    const entry=m.close,choice=require('./pullback-stop').choose(evidence,f,market,c,now);
    const stop=choice.stop;evidence={...evidence,stopReference:choice.reference};
    const target=conditions.objective(f,direction,entry,stop,evidence.peak,c.targetR,now);
    const op=this.proposal({symbol,strategy:'TREND_PULLBACK',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:['Tendencia alineada, retroceso significativo observado y recuperación vigente.']},evidence,{setupTrace:{...evidence,pullbackExtreme:evidence.extreme}});
    if(!op)return {reason:'STRATEGIC_PLAN_INVALID',setupTrace:evidence};
    const missing=conditions.checks(op,f,policy,now);
    if(missing.length)return {reason:missing.join('; '),setupTrace:evidence};
    const chosen=require('./pullback-objective').choose(op,f,market,policy,now);
    const economics=require('./live-fees').economicViability(chosen,policy,{mode:market.mode==='LIVE'?'LIVE':'PAPER',now});
    // An unaffordable bounce is still an OBSERVATION of the correction. Freezing
    // it in alphaPending would stop observation of the later retest/reclaim and
    // its genuine local invalidation. Only a financeable plan owns an episode.
    // No target/SL is solved backwards from the economic minimum.
    const expiresAt=evidence.significantAt+Number(policy.opportunityTtlMinutes)*60000;
    if(!(now<expiresAt))return {reason:'PULLBACK_CANDIDATE_EXPIRED',setupTrace:evidence};
    const candidateEvaluation={at:now,expiresAt,accepted:economics.accepted,reason:economics.reason||'APPROVED',
      depth:evidence.depth,recovered:(entry-evidence.extreme)*(long?1:-1),remaining:(chosen.referenceTarget-entry)*(long?1:-1),
      stopDistance:Math.abs(entry-stop),netRatio:economics.evidence?.netOutcomes?.netGainLossRatio??null};
    if(!economics.accepted)return {candidate:chosen,reason:'PULLBACK_ECONOMIC_CANDIDATE',candidateEvaluation,setupTrace:evidence};
    return {opportunity:{...chosen,validUntil:Math.min(chosen.validUntil,expiresAt)},candidateEvaluation,setupTrace:evidence};
  }
  breakout(symbol,selected,regime,f,market,policy,now){
    const c=policy.strategyPolicies.BREAKOUT,direction=selected.direction,long=direction==='LONG',m=f['5m'],s=f['15m'],range=conditions.rangeOf(f,now);
    if(!range)return {reason:'CLOSED_RANGE_UNAVAILABLE'};
    const level=long?range.high:range.low,extension=(m.close-level)*(long?1:-1)/m.atr;
    const filters={RANGE_BREAK:extension>=Math.max(.1,2*conditions.tickOf(market)/m.atr),COMPRESSION:range.compression<=c.maxCompression,VOLUME:conditions.participation(m)>=c.minVolumeRatio,EXPANSION:m.atrExpansionRatio>=conditions.breakoutExpansion(market.mode)&&m.candleRange>=m.referenceAtr,EXTENSION:extension<=c.maxExtensionAtr};
    require('./breakout-observation').breakoutObservation.filters(filters,now);
    if(Object.values(filters).some(x=>!x))return {reason:Object.keys(filters).filter(k=>!filters[k]).join('; ')};
    const entry=m.close,stop=level+(long?-1:1)*s.atr*c.stopAtrBuffer,measuredTarget=level+(long?1:-1)*(range.high-range.low);
    const target=conditions.objective(f,direction,entry,stop,measuredTarget,c.targetR,now);
    const op=this.proposal({symbol,strategy:'BREAKOUT',direction,regime,features:f,market,entry,stop,target,policy,now,reasons:['Ruptura del rango cerrado con compresión previa y expansión del ATR de 5m.']},{range:{...range},level,compression:range.compression,knownAt:now});
    if(!op)return {reason:'STRATEGIC_PLAN_INVALID'};
    const missing=conditions.checks(op,f,policy,now);
    return missing.length?{reason:missing.join('; ')}:{opportunity:op};
  }
  selectorResult(regime,features,policy){return this.selector.select({regime,features,policy});}
  preview(symbol,regime,f,market,policy={}){return require('./alpha').preview(this,symbol,regime,f,mergePolicy(policy));}
  detectDetailed(symbol,regime,f,market,rawPolicy={},now=Date.now()){return require('./alpha').detect(this,symbol,regime,f,market,rawPolicy,now);}
  detect(...args){return this.detectDetailed(...args).opportunities;}
  revalidateOpportunity(op,regime,features,policy,now=Date.now()){return require('./alpha').revalidate(op,regime,features,policy,now);}


}
const singleton=new StrategyEngine();
module.exports={StrategyEngine,detect:(...args)=>singleton.detect(...args),detectDetailed:(...args)=>singleton.detectDetailed(...args),reset:symbol=>singleton.reset(symbol),opportunity};
