// Offline sizing/economics experiment, not a market replay or a return forecast.
// CLI replaces all model/config access before importing production services.
function run(){
 const x=require('./scalping-fixture'),{PortfolioRiskEngine}=require('../src/services/portfolio'),risk=new PortfolioRiskEngine();
 const economic=require('../src/services/live-fees').economicViability,scalp=require('../src/services/scalping');
 const returns=Array.from({length:30},(_,i)=>({time:x.now-i*3600000,value:Math.sin(i)*.01}));
 const profile=x.policy(),limits={trade:3,total:9,direction:6.6,strategy:5.4,correlation:5.4};
 const output=[];
 function series(label,{sides=['LONG'],scores=[62],stops=[1],strategies=['TREND_PULLBACK'],maxLeverage=5,bracket=5,maintenance=.005,step='.0001'}={}){
  const p=structuredClone(profile),port=x.portfolio(),positions=[],features=new Map();p.maxLeverage=maxLeverage;
  const exchange={...structuredClone(x.exchange),mode:'LIVE'};exchange.brackets[0].initialLeverage=bracket;exchange.brackets[0].maintMarginRatio=maintenance;exchange.filters[0].stepSize=step;
  for(let i=0;i<sides.length;i++){
   const side=sides[i],sign=side==='LONG'?1:-1,stop=stops[i%stops.length]/100*100,strategy=strategies[i%strategies.length],score=scores[i%scores.length],symbol='OFFLINE'+i+'USDT';
   const op={symbol,strategy,direction:side,entryReference:100,stopPrice:100-sign*stop,invalidationPrice:100-sign*stop,referenceTarget:100+sign*stop*2,targetCandidates:[100+sign*stop*2],expectedRR:2,scoreExpectedRR:2,score,spreadPct:.01,quoteVolume:1e8,funding:0,volatility:.5,validUntil:x.now+60000};
   features.set(symbol,{'1h':{returns}});
   let plan=risk.plan(op,p,port,positions,features,exchange,x.now);
   if(plan.accepted)plan=risk.prepareAdmissionPlan(op,plan,p,port,positions,features,exchange);
   const economics=economic(op,p,{quantity:plan.quantity||1,now:x.now});
   const record={case:label,position:i+1,side,strategy,score,stopPct:stops[i%stops.length],accepted:plan.accepted&&economics.accepted,reason:!plan.accepted?plan.reason:!economics.accepted?economics.reason:plan.sizing.bindingConstraint,
    notional:plan.notional??null,margin:plan.margin??null,leverage:plan.leverage??null,risk:plan.riskUsd??null,maxRisk:port.riskBasis*p.maxRiskPerTradePct/100,availableBefore:port.freeCapital,availableAfter:port.freeCapital-(plan.accepted&&economics.accepted?plan.margin+plan.notional*p.liveFeeEstimatePct/100:0),netTargetR:economics.evidence.expectedNetTargetR,netGainLossRatio:economics.evidence.netOutcomes?.netGainLossRatio};
   output.push(record);
   if(record.accepted){
    positions.push({id:i+1,symbol,managedByBot:true,status:'OPEN_PROTECTED',strategy,side,margin:plan.margin,plannedRiskUsd:plan.riskUsd,notional:plan.notional});
    port.usedMargin+=plan.margin;port.freeCapital=record.availableAfter;port.openRisk+=plan.riskUsd;port.availableRisk=limits.total-port.openRisk;port.ownPositionCount=positions.length;
    if(side==='LONG')port.longRisk+=plan.riskUsd;else port.shortRisk+=plan.riskUsd;port.strategyRisk[strategy]=(port.strategyRisk[strategy]||0)+plan.riskUsd;
    // Known admission commission reduces the next risk basis; no PnL simulated.
    const fee=plan.notional*p.liveFeeEstimatePct/100;port.capital-=fee;port.botEquity-=fee;port.accountEquity-=fee;port.riskBasis-=fee;
   }
  }
 }
 series('four_mixed',{sides:['LONG','SHORT','LONG','SHORT','LONG'],scores:[53],stops:[1],strategies:['TREND_PULLBACK','BREAKOUT','TREND_PULLBACK','BREAKOUT']});
 series('four_correlated_long',{sides:['LONG','LONG','LONG','LONG'],scores:[62],stops:[1],strategies:['TREND_PULLBACK','BREAKOUT']});
 series('narrow_all_long',{sides:['LONG','LONG','LONG','LONG'],scores:[62],stops:[.5],strategies:['TREND_PULLBACK','BREAKOUT']});
 series('high_quality_correlated',{sides:['LONG','LONG','LONG','LONG'],scores:[85],stops:[1],strategies:['TREND_PULLBACK','BREAKOUT']});
 for(const score of [61,62,75,85])for(const stop of [.2,.42,1,2.54])series('quality_stop',{scores:[score],stops:[stop]});
 for(let maxLeverage=1;maxLeverage<=5;maxLeverage++)series('eligible_leverage_'+maxLeverage,{scores:[75],stops:[1],maxLeverage});
 series('bracket_2x',{scores:[85],stops:[.5],bracket:2});
 series('coarse_lot',{scores:[62],stops:[1],step:'1'});
 series('unsafe_liquidation',{scores:[75],stops:[.42],maintenance:.195});
 const examples=['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'].map(name=>{
  const p=x.policy(),f=x.frames(name),engine=new(require('../src/services/strategies').StrategyEngine)();let op,at=x.now;
  const tick=(price,elapsed,rsi)=>{at=x.now+elapsed;f['5m'].close=price;if(rsi!=null)f['5m'].rsi=rsi;
    for(const tf of ['5m','15m','1h','4h','5mClosed'])f[tf].lastUpdated=at;
    const result=engine.detectDetailed('EXAMPLEUSDT',require('../src/services/regime').classify(f,p),f,x.market,p,at);op=result.detected.find(o=>o.strategy===name);};
  if(name==='TREND_PULLBACK'){tick(101,0);tick(99.8,30000);tick(99.9,60000);f['5m'].close=100.2;x.certificate(f,x.now+180000);tick(100.2,150000);}
  else if(name==='MEAN_REVERSION'){tick(98.5,0,50);tick(98.5,1000,28);}else {x.certificate(f,x.now,'LONG',100.3);tick(100.4,0);}
  if(!op)throw Error('Current detector did not produce the synthetic plan: '+name);op.score=75;
  let plan=risk.plan(op,p,x.portfolio(),[],new Map(),{...x.exchange,mode:'LIVE'},x.now);if(plan.accepted)plan=risk.prepareAdmissionPlan(op,plan,p,x.portfolio(),[],new Map(),{...x.exchange,mode:'LIVE'});
  const outcome=economic(op,p,{quantity:plan.quantity||1,now:x.now}),e=outcome.evidence;
  return {strategy:name,accepted:plan.accepted&&outcome.accepted,reason:!plan.accepted?plan.reason:outcome.reason??null,economicsAccepted:outcome.accepted,netGainLossRatio:e.netOutcomes.netGainLossRatio,admission:'NOT_SIMULATED_NO_DEPTH_OR_CURRENT_CERTIFICATE',entry:op.entryReference,stop:op.stopPrice,target:op.referenceTarget,notional:plan.notional,margin:plan.margin,leverage:plan.leverage,risk:plan.riskUsd,fees:e.expectedEntryFeeUsd+e.expectedExitFeeUsd,slippage:e.expectedExitSlippageUsd,grossRR:e.grossRiskReward,netRR:e.expectedNetTargetR,atrTravelProxyMinutes:Math.abs(op.referenceTarget-op.entryReference)/f['5m'].atr*5};
 });
 const fixedLegacy=[{case:'BCH same notional, not a new admission',notional:253.11828,risk:1.06256},{case:'WAL same notional, not a new admission',notional:190.30,risk:1.07},{case:'TRUTH same notional, not a new admission',notional:41.174868,risk:1.046892}].map(r=>{const leverage=Math.ceil(r.notional/scalp.marginBudget(profile,x.portfolio()));return {...r,leverage,margin:r.notional/leverage,capitalFreeBeforeFees:300-r.notional/leverage};});
 return {kind:'OFFLINE_CONSTRAINT_SCENARIOS_NOT_BACKTEST',assumptions:{capital:300,profile:'AGGRESSIVE',limits,depth:'NOT_SIMULATED',feesPct:profile.liveFeeEstimatePct,slippage:'CURRENT_PROXY',funding:'UNKNOWN',returnPath:'NONE'},fixedLegacy,examples,scenarios:output};
}
module.exports={run};
if(require.main===module){require('../test/helpers');console.log(JSON.stringify(run(),null,2));}
