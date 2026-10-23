const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const scalp=service('scalping'),fees=service('live-fees'),orders=service('live-orders');
const Exit=service('exit'),Execution=service('execution'),{PortfolioRiskEngine}=service('portfolio');
const policy=()=>currentPolicy({...service('risk-profiles').presets.AGGRESSIVE,allocatedCapital:300});
const exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'}],brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
const port=(count=0)=>({mode:'LIVE',capital:300,riskBasis:300,botEquity:300,accountEquity:300,freeCapital:300-count*60,usedMargin:count*60,ownPositionCount:count,availableRisk:9,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},state:'NORMAL',multiplier:1,externalExposure:{count:0}});
function opportunity(side='LONG',strategy='TREND_PULLBACK'){
  const sign=side==='LONG'?1:-1,targetR=policy().strategyPolicies[strategy].targetR;
  return {id:'isolated',symbol:'TESTUSDT',direction:side,strategy,entryReference:100,stopPrice:100-sign*2,invalidationPrice:100-sign*2,targetCandidates:[100+sign*2*targetR],referenceTarget:100+sign*2*targetR,expectedRR:targetR,score:80,spreadPct:.01,quoteVolume:1e9,liquidity:1e9,volatility:1,volatilityRegime:'HIGH_VOLATILITY',funding:0,validUntil:Date.now()+60000,featuresSnapshot:{exchangeFilters:exchange.filters}};
}
for(const strategy of Object.keys(scalp.overrides))for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: coherent weighted economics and PAPER/LIVE admission`,()=>{
  const p=policy(),op=opportunity(side,strategy),sign=side==='LONG'?1:-1;
  // Explicit expectations for the adopted per-strategy exit profiles.
  const [fraction,targetR,weightedR]={TREND_PULLBACK:[.35,1.25,1.075],MEAN_REVERSION:[.50,1.10,.85],BREAKOUT:[.30,1.75,1.525]}[strategy];
  for(const mode of ['PAPER','LIVE']){
    const e=fees.economicViability(op,p,{mode,quantity:10,fillPrice:100,exchange});
    assert.equal(e.accepted,true,e.reason);assert.ok(Math.abs(e.evidence.grossRiskReward-weightedR)<1e-10);
    assert.equal(e.evidence.exitPlan.legs[0].quantity,10*fraction);assert.equal(e.evidence.exitPlan.legs[1].quantity,10*(1-fraction));
    assert.ok(e.evidence.netOutcomes.breakEvenWinRatePct>0&&e.evidence.netOutcomes.breakEvenWinRatePct<100);
    assert.ok(e.evidence.exitPlan.partialThenOriginalStopNetR<-.125);
    assert.ok(e.evidence.expectedNetTargetProfitUsd<20*weightedR);
    assert.equal(e.evidence.admissionCriterion.kind,'WEIGHTED_EXIT_PLAN_POSITIVE_NET');
    assert.equal(orders.initialTarget(100,100-sign*2,side,p,strategy,exchange,999),100+sign*2*targetR);
    const risk=new PortfolioRiskEngine(),plan=risk.plan(op,p,port(),[],new Map(),{...exchange,mode});
    assert.equal(plan.accepted,true,plan.reason);assert.ok(plan.riskUsd<=3);
    const admission=risk.prepareAdmissionPlan(op,plan,p,port(),[],new Map(),{...exchange,mode});
    assert.equal(admission.accepted,true,JSON.stringify(admission));assert.ok(admission.riskUsd<=3);
  }
});
test('costs can consume the plan: reject before any order transport',()=>{
  const op=opportunity();op.stopPrice=op.invalidationPrice=99.99;
  const result=fees.economicViability(op,policy(),{quantity:10,exchange});
  assert.equal(result.accepted,false);assert.equal(result.reason,'NET_RISK_REWARD_INSUFFICIENT');
});
test('quantity rounding and minimum residual are common to economics and execution',()=>{
  const op=opportunity(),e=fees.economicViability(op,policy(),{quantity:.003,exchange,fillPrice:100});
  assert.equal(e.accepted,true);assert.equal(e.evidence.exitPlan.partialQuantity,.001);
  assert.ok(Math.abs(e.evidence.exitPlan.partialFraction-1/3)<1e-12);
  assert.ok(Math.abs(e.evidence.grossRiskReward-(.75/3+1.25*2/3))<1e-9);
  assert.equal(fees.economicViability(op,policy(),{quantity:.001,exchange}).reason,'ECONOMIC_PARTIAL_QUANTITY_INVALID');
  assert.equal(fees.economicViability({...op,featuresSnapshot:{exchangeFilters:[{filterType:'LOT_SIZE',minQty:100,stepSize:100}]}},policy()).accepted,true,'unit diagnosis must not quantize a fictitious size');
  assert.equal(orders.strategyPartialQuantity({quantity:10,remainingQuantity:8,exchangeSnapshot:exchange},.5).quantity,5);
});
for(const side of ['LONG','SHORT'])test(`${side}: target uses actual fill and economics matches quantized protection`,()=>{
  const p=policy(),op=opportunity(side),fill=side==='LONG'?100.08:99.92,sign=side==='LONG'?1:-1;
  const target=orders.initialTarget(fill,op.stopPrice,side,p,op.strategy,exchange,op.referenceTarget);
  assert.ok(Math.abs((target-fill)*sign/Math.abs(fill-op.stopPrice)-1.25)<.0001);
  assert.equal(fees.economicViability(op,p,{quantity:10,fillPrice:fill,exchange}).evidence.targetPrice,target);
  const old={...p,strategyRevision:'SEPTEMBER_RULES_C54C5D7'};
  assert.equal(orders.initialTarget(fill,op.stopPrice,side,old,op.strategy,exchange,op.referenceTarget),op.referenceTarget);
});
for(const count of [0,1,2,3])test(`automatic margin with ${count} prior positions: uses available capacity without a slot quota`,()=>{
  const a=service('automatic-margin').allocate(opportunity(),policy(),port(count),[],exchange,{quantity:1.4});
  assert.equal(a.accepted,true);assert.equal(a.quantity,1.4);
  assert.equal(a.budget,port(count).freeCapital);
  assert.ok(a.projectedMargin+a.technicalBuffer<=a.budget);
  assert.equal(service('automatic-margin').allocate(opportunity(),policy(),{...port(count),freeCapital:0},[],exchange,{quantity:1.4}).accepted,false);
});
test('last slot still rejects concentration, max positions and insufficient depth',()=>{
  const p=policy(),op=opportunity(),r=new PortfolioRiskEngine();
  const positions=Array.from({length:4},(_,i)=>({symbol:'X'+i,managedByBot:true,side:'LONG',strategy:'TREND_PULLBACK',plannedRiskUsd:.1}));
  assert.equal(r.plan(op,p,port(4),positions,new Map(),exchange).reason,'REJECTED_MAX_POSITIONS');
  op.executionLiquidity={accepted:false,sizingModel:'PUBLIC_DEPTH_CAPPED_QUANTITY_V1'};assert.equal(r.plan(op,p,port(3),positions.slice(0,3),new Map(),exchange).reason,'REJECTED_EXECUTION_LIQUIDITY');
  assert.equal(p.maxRiskPerTradePct,1);assert.equal(p.maxTotalOpenRiskPct,3);assert.equal(p.maxLeverage,5);assert.equal(p.maxOpenPositions,4);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: last-slot allocation is consistent before and after costs/fill`,()=>{
  const p=policy(),op=opportunity(),r=new PortfolioRiskEngine();
  const positions=Array.from({length:3},(_,i)=>({id:i+1,symbol:'X'+i,managedByBot:true,status:'OPEN_PROTECTED',side:i%2?'SHORT':'LONG',strategy:i?'BREAKOUT':'MEAN_REVERSION',plannedRiskUsd:.05,margin:60}));
  const before=r.plan(op,p,port(3),positions,new Map(),{...exchange,mode});assert.equal(before.accepted,true,before.reason);
  assert.equal(before.sizing.marginAllocation.model,service('automatic-margin').MODEL);
  const after=r.prepareAdmissionPlan(op,before,p,port(3),positions,new Map(),{...exchange,mode});
  assert.equal(after.accepted,true,JSON.stringify(after));assert.ok(after.quantity<=before.quantity);assert.ok(after.margin<port(3).freeCapital);
});
test('HIGH is informative for both directional and RANGE strategy eligibility',()=>{
 const selector=new (service('selector'))();for(const sign of [1,-1]){
  const h={ema20:100+sign,ema50:100,ema20Slope:sign*.1,atrPercentile:99,atrPct:6};const r=service('regime').classify({'1h':h,'4h':h});assert.equal(r.volatility,'HIGH_VOLATILITY');assert.equal(selector.select({regime:r,policy:policy()}).filter(x=>x.eligible).length,2);
 }
 for(const atrPercentile of [50,99]){const h={ema20:100,ema50:100,ema20Slope:0,atrPercentile,atrPct:1},r=service('regime').classify({'1h':h,'4h':h});assert.equal(r.name,'RANGE');assert.equal(r.volatility,atrPercentile===99?'HIGH_VOLATILITY':'NORMAL');assert.equal(selector.select({regime:r,policy:policy()}).find(x=>x.strategy==='MEAN_REVERSION').eligible,true);}
});

test('explicit adoption restores entry defaults and preserves custom goals and all old snapshots',()=>{
 const old=policy();old.strategyModel='DYNAMIC_INTRADAY_V1';old.algorithmContract={entryPlanConstruction:'LOCAL_5M_EXPERIMENT'};old.strategyRevision='SEPTEMBER_RULES_C54C5D7';old.strategyPolicies.TREND_PULLBACK.pullbackAtr=.95;
 Object.assign(old.strategyPolicies.TREND_PULLBACK,{targetR:2.2,partialAtR:1.5,breakEvenAtR:1.5});const saved=structuredClone(old),next=service('strategy-policy-update').updatedPolicy(old);
 assert.deepEqual(old,saved);assert.equal(next.strategyPolicies.TREND_PULLBACK.pullbackAtr,1.1);assert.equal(next.strategyPolicies.TREND_PULLBACK.targetR,2.2);assert.equal(next.maxRiskPerTradePct,old.maxRiskPerTradePct);
 assert.equal(fees.criterion(old,'TREND_PULLBACK').kind,'SEPTEMBER_GEOMETRIC_COST_AWARE');assert.equal(next.marginReservePct,undefined);assert.equal(next.positionMarginTargetPct,undefined);
});
for(const side of ['LONG','SHORT'])test(`${side}: clock survives restart/partial and BE requires confirmed fill`,()=>{
  const manager=new Exit({},{}),p=policy(),rules=p.strategyPolicies.BREAKOUT,now=Date.now(),sign=side==='LONG'?1:-1;
  const position={mode:'PAPER',side,entryPrice:100,stopPrice:100-sign*2,quantity:10,remainingQuantity:10,entryFee:.6,policySnapshot:p,strategy:'BREAKOUT',openedAt:new Date(now),thesis:{entryFilledAt:new Date(now-120*60000).toISOString()},exitState:{}};
  assert.equal(service('stop-improvement').breakEvenEligible(position,1,rules),false);
  assert.equal(manager.holdingDue(position,rules,10,now-1),false);assert.equal(manager.holdingDue(position,rules,10,now),true);
  position.partialTaken=true;position.remainingQuantity=5;
  assert.equal(new Exit({},{}).holdingDue(position,rules,10,now),true);
  assert.equal(service('stop-improvement').breakEvenEligible(position,0,rules),true);
  const buffer=fees.breakEvenBuffer(position);assert.ok(buffer>.12);assert.ok(Number.isFinite(buffer));
  assert.equal(service('stop-improvement').improvedStop({...position,currentStop:100+sign*buffer},100-sign*.01),null);
});
for(const strategy of Object.keys(scalp.overrides))for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: real PAPER close adapter applies one strategy partial and residual TP`,async()=>{
  const p=policy(),rules=p.strategyPolicies[strategy],fraction=rules.partialFraction,remaining=10*(1-fraction),sign=side==='LONG'?1:-1,now=Date.now(),position=row({id:101,symbol:'TESTUSDT',settlementAsset:'USDT',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',strategy,side,entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*2*rules.targetR,quantity:10,remainingQuantity:10,initialRiskUsd:20,plannedRiskUsd:20,margin:100,notional:1000,fees:.45,entryFee:.45,netPnl:-.45,grossPnl:0,funding:0,fundingState:{accountingStatus:'KNOWN'},openedAt:new Date(now-1000),thesis:{entryFilledAt:new Date(now-1000).toISOString()},policySnapshot:p,exchangeSnapshot:exchange,exitState:{stopUpdates:[]}});
  const fills=[],created=[],bot=row({mode:'PAPER',state:'RUNNING',paperBalance:300});
  resetModels({Configuration:{findOne:async()=>bot},Position:{findByPk:async()=>position},Order:{create:async v=>{const o=row({id:created.length+1,...v});created.push(o);return o;},update:async()=>{}},Fill:{create:async v=>fills.push(v)}});
  const execution=new Execution(noNetwork,{add:async()=>{}},noNetwork);execution.paperTransaction=fn=>fn({LOCK:{UPDATE:'UPDATE'}});
  assert.equal(await execution.closePaper(position,100+sign*1.5,'PARTIAL_TAKE_PROFIT',fraction),true);
  assert.equal(position.remainingQuantity,remaining);assert.equal(position.initialRiskUsd,20);assert.equal(position.partialTaken,true);
  assert.equal(await execution.closePaper(position,100+sign*1.5,'PARTIAL_TAKE_PROFIT',fraction),false);
  const restarted=new Execution(noNetwork,{add:async()=>{}},noNetwork);restarted.paperTransaction=execution.paperTransaction;
  assert.equal(await restarted.closePaper(position,100+sign*1.6,'PARTIAL_TAKE_PROFIT',fraction),false);
  assert.equal(await restarted.closePaper(position,position.targetPrice,'TAKE_PROFIT',1),true);
  assert.deepEqual(fills.map(f=>f.quantity),[10*fraction,remaining]);assert.equal(position.remainingQuantity,0);assert.equal(position.status,'CLOSED');
  assert.ok(position.grossPnl<20*(fraction*.75+(1-fraction)*rules.targetR));assert.ok(position.netPnl<position.grossPnl);assert.equal(created.length,2);
});
for(const strategy of Object.keys(scalp.overrides))for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: LIVE simulated transport confirms one strategy partial and recovers its intent`,async()=>{
  const fraction=policy().strategyPolicies[strategy].partialFraction,q=10*fraction,remaining=10-q;
  const position=row({id:301,symbol:'TESTUSDT',mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED',strategy,side,quantity:10,remainingQuantity:10,partialTaken:false,policySnapshot:policy(),thesis:{},exitState:{}}),durable=[];
  resetModels({Position:{findByPk:async()=>position},Order:{findAll:async()=>durable}});
  const execution=new Execution(noNetwork,{add:async()=>{}},noNetwork);let posts=0;
  execution.binance={exchange:async()=>exchange};
  execution.order=async(_position,kind,params,identity)=>{
    assert.equal(kind,'PARTIAL');assert.equal(identity,'strategy-partial');assert.equal(params.reduceOnly,true);assert.equal(Number(params.quantity),q);posts++;
    durable.push(row({kind:'PARTIAL',status:'FILLED',filledQuantity:q,exchangeOrderId:'simulated'}));
    return {remote:{status:'FILLED',executedQty:q,orderId:'simulated'}};
  };
  await execution.closeLiveFraction(position,fraction,'PARTIAL_TAKE_PROFIT',.75);
  assert.equal(position.remainingQuantity,remaining);assert.equal(position.exitState.breakEven.eligible,true);
  assert.equal(await execution.closeLiveFraction(position,fraction,'PARTIAL_TAKE_PROFIT',.75),false);
  position.status='OPEN_PROTECTED';position.partialTaken=false;position.remainingQuantity=10;
  const restarted=new Execution(noNetwork,{add:async()=>{}},noNetwork);restarted.binance=execution.binance;restarted.order=()=>assert.fail('durable filled partial must not be sent again');
  await restarted.closeLiveFraction(position,fraction,'PARTIAL_TAKE_PROFIT',.75);
  assert.equal(position.remainingQuantity,remaining);assert.equal(posts,1);assert.equal(durable.length,1);
});
for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])test(`${mode} ${side}: TIME_STOP dispatches remaining close at exactly 180min`,async()=>{
  const now=Date.now(),sign=side==='LONG'?1:-1,p=policy(),position=row({id:201,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy:'BREAKOUT',side,entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*2.5,quantity:10,remainingQuantity:5,initialRiskUsd:20,partialTaken:true,openedAt:new Date(now-60000),thesis:{entryFilledAt:new Date(now-180*60000).toISOString()},policySnapshot:p,exitState:{breakEven:{applied:true}},highestPrice:100,lowestPrice:100});
  resetModels({Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>[position]}});
  const calls=[],manager=new Exit({closePaper:async(_p,_price,reason,fraction)=>{calls.push({reason,fraction});return true;},closeLive:async(_p,reason)=>{calls.push({reason,fraction:1});return true;}},{add:async()=>{}});
  manager.flush=async()=>{};manager.recoveryGate=async()=>false;manager.applyFunding=async p=>p;
  await manager.onPrice(position.symbol,100-sign*.1,now);
  assert.deepEqual(calls,[{reason:'TIME_STOP',fraction:1}]);assert.equal(position.remainingQuantity,5,'only confirmed execution may update exposure');
});
for(const strategy of ['TREND_PULLBACK','BREAKOUT'])for(const side of ['LONG','SHORT'])test(strategy+' '+side+': HIGH preserves valid historical detection, confirmation and PAPER/LIVE admission',()=>{
 const p=policy(),strategies=new(service('strategies').StrategyEngine)(),up=side==='LONG',now=Date.now();
 const h={ema20:up?105:95,ema50:100,ema20Slope:up?.2:-.2,atrPercentile:99,atrPct:1};
 const f={'1h':h,'4h':{...h},'5m':{close:strategy==='BREAKOUT'?(up?105.5:94.5):(up?102:98),ema20:up?101:99,
   rsi:50,roc5:up?1:-1,volumeRatio:1.3,atr:1,atrPct:.5,lastUpdated:now},
   '15m':{close:100,ema20:100,ema50:up?99:101,atr:2,recentLow:97,recentHigh:103,higherLow:up,lowerHigh:!up,compression:.7,rangeHigh:105,rangeLow:95}};
 const market={eligible:true,quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0},r=service('regime').classify(f);
 assert.equal(r.volatility,'HIGH_VOLATILITY');
 const result=strategies.detectDetailed('TESTUSDT',r,f,market,p,now),op=result.opportunities.find(x=>x.strategy===strategy);
 assert.ok(op);assert.equal(op.volatilityRegime,'HIGH_VOLATILITY');assert.equal(strategies.revalidateOpportunity(op,r,f,p,now).valid,true);
 const Engine=service('engine'),engine=Object.assign(Object.create(Engine.prototype),{strategies,
   market:{fresh:()=>true,timeframeFresh:()=>true,features:()=>f},universe:{get:()=>market}});
 for(const mode of ['PAPER','LIVE']){const checked=engine.validateOpportunity(structuredClone(op),p,mode);assert.equal(checked.valid,true,JSON.stringify({mode,...checked}));}
 market.spreadPct=p.maxSpreadPct+1;assert.equal(engine.validateOpportunity(op,p,'PAPER').status,'REJECTED_SPREAD');
 market.spreadPct=.01;market.funding=p.maxFundingAbs+1;assert.equal(engine.validateOpportunity(op,p,'LIVE').status,'REJECTED_FUNDING');
 market.funding=0;market.eligible=false;assert.equal(engine.validateOpportunity(op,p,'PAPER').valid,false);
});

for(const side of ['LONG','SHORT'])test('MEAN_REVERSION '+side+': HIGH RANGE preserves RSI reset, recovery and admission',()=>{
 const p=policy(),strategies=new(service('strategies').StrategyEngine)(),now=Date.now(),h={ema20:100,ema50:100,ema20Slope:0,atrPercentile:99,atrPct:1};
 const f={'1h':h,'4h':{...h},'5m':{close:100,rsi:50,atr:1,atrPct:1,lastUpdated:now},
   '15m':{atr:2,recentLow:97,recentHigh:103}},r=service('regime').classify(f),market={eligible:true,quoteVolume:1e9,spreadPct:.01,funding:0};
 assert.equal(r.name,'RANGE');assert.equal(r.volatility,'HIGH_VOLATILITY');
 let result;
 for(const rsi of side==='LONG'?[50,24,19,27]:[50,76,81,73]){
   f['5m'].rsi=rsi;result=strategies.detectDetailed('TESTUSDT',r,f,market,p,now);
   if(rsi!==(side==='LONG'?27:73))assert.equal(result.opportunities.length,0,'reset and recovery remain required');
 }
 const op=result.opportunities.find(x=>x.strategy==='MEAN_REVERSION');assert.ok(op);assert.equal(op.direction,side);
 assert.equal(op.volatilityRegime,'HIGH_VOLATILITY');assert.equal(strategies.revalidateOpportunity(op,r,f,p,now).valid,true);
 const Engine=service('engine'),engine=Object.assign(Object.create(Engine.prototype),{strategies,
   market:{fresh:()=>true,timeframeFresh:()=>true,features:()=>f},universe:{get:()=>market}});
 for(const mode of ['PAPER','LIVE']){const checked=engine.validateOpportunity(structuredClone(op),p,mode);assert.equal(checked.valid,true,JSON.stringify({mode,...checked}));}
});

test('HIGH never bypasses financial Risk, Score, stop-distance or market gates',()=>{
 const risk=new PortfolioRiskEngine(),p=policy();
 for(const mode of ['PAPER','LIVE'])for(const [patch,state,expected]of [
   [{spreadPct:p.maxSpreadPct+1},{},'REJECTED_SPREAD'],[{funding:p.maxFundingAbs+1},{},'REJECTED_FUNDING'],
   [{score:0},{},'REJECTED_LOW_SCORE'],[{stopPrice:80,invalidationPrice:80},{},'REJECTED_RISK'],
   [{},{state:'RISK_LOCKED'},'RISK_LOCKED']]){
   const result=risk.plan({...opportunity(),...patch},p,{...port(),...state},[],new Map(),{...exchange,mode});
   assert.equal(result.accepted,false);assert.equal(result.reason,expected);
 }
});
