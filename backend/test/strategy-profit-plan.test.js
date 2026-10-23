const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const fees=service('live-fees'),orders=service('live-orders'),plans=service('strategy-profit-plan');
const at=Date.UTC(2026,9,20,12),exchange={tick:'0.01',step:'0.1',filters:[{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1'},{filterType:'PRICE_FILTER',tickSize:'0.01'}]};
const policy=()=>currentPolicy({...service('risk-profiles').presets.AGGRESSIVE,allocatedCapital:300});
function op(side='LONG',strategy='MEAN_REVERSION'){
  const sign=side==='LONG'?1:-1,r=policy().strategyPolicies[strategy].targetR;
  return {id:'isolated',strategy,symbol:'TESTUSDT',direction:side,entryReference:100,stopPrice:100-sign*2,invalidationPrice:100-sign*2,
    exitTargetConstraint:{price:100+sign*2*r,knownAt:at-1,observedAt:at},referenceTarget:100+sign*2*r,targetCandidates:[100+sign*2*r],expectedRR:r,score:85,spreadPct:.01,volatility:1,quoteVolume:1e9,liquidity:1e9,funding:0,
    timestamp:at,validUntil:at+300000,featuresSnapshot:{exchangeFilters:exchange.filters}};
}
// Immutable old positions must retain the old economic/exit contract.
function legacyPolicy(){const p=policy();p.strategyModel='HISTORICAL_C54C5D7';Object.assign(p.strategyPolicies.MEAN_REVERSION,{partialFraction:.5,remainingFraction:.5,targetR:1.1});return p;}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
for(const side of ['LONG','SHORT'])test(`${side}: significant MR reference caps actual-fill target through economics, Risk and both admissions`,()=>{
  const p=legacyPolicy(),o=op(side),sign=side==='LONG'?1:-1;
  o.exitTargetConstraint={price:100+sign*1.805,knownAt:at-60000,observedAt:at};
  const expected=100+sign*1.8;
  for(const mode of ['PAPER','LIVE']){
    const economic=fees.economicViability(o,p,{mode,fillPrice:100,quantity:10,exchange,now:at});
    assert.equal(economic.accepted,true,economic.reason);assert.equal(economic.evidence.targetPrice,expected);
    // 50% at 0.60R and 50% at the constrained 0.90R = 0.75R gross.
    near(economic.evidence.grossRiskReward,.75);assert.equal(economic.evidence.exitPlan.legs[0].quantity,5);
    const r=new(service('portfolio').PortfolioRiskEngine)(),port={mode,capital:300,riskBasis:300,botEquity:300,accountEquity:300,freeCapital:300,usedMargin:0,ownPositionCount:0,availableRisk:9,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},state:'NORMAL',multiplier:1,externalExposure:{count:0}};
    const market={...exchange,brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}],mode};
    const fresh={...o,validUntil:Date.now()+60000};
    const initial=r.plan(fresh,p,port,[],new Map(),market);assert.equal(initial.accepted,true,initial.reason);
    const admission=r.prepareAdmissionPlan(fresh,initial,p,port,[],new Map(),market);assert.equal(admission.accepted,true,admission.reason);
    assert.ok(admission.riskUsd<=3);assert.ok((economic.evidence.targetPrice-o.exitTargetConstraint.price)*sign<=0);
  }
});
for(const side of ['LONG','SHORT'])test(`${side}: an obstacle before the partial is rejected, never rescued by another SL or target`,()=>{
  const o=op(side),before=structuredClone(o),sign=side==='LONG'?1:-1;
  o.exitTargetConstraint={price:100+sign*1.19,knownAt:at-1,observedAt:at};
  const result=fees.economicViability(o,legacyPolicy(),{quantity:10,fillPrice:100,exchange,now:at});
  assert.equal(result.accepted,false);assert.equal(result.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
  assert.equal(result.evidence.rejectionCause,'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL');assert.ok(result.evidence.targetMinusPartial<0);
  assert.equal(o.stopPrice,before.stopPrice);assert.equal(o.referenceTarget,before.referenceTarget);
  assert.ok(Number.isNaN(orders.initialTarget(100,o.stopPrice,side,policy(),'MEAN_REVERSION',exchange,o.referenceTarget,{price:101,knownAt:at+1,observedAt:at})));
});

test('MR freezes known corroborated references and restores exact geometry',()=>{
 const p=policy(),engine=new(service('strategies').StrategyEngine)(),f=require('../test-support/causal-fixture').frames('LONG',at),regime={name:'RANGE',confidence:90};
 f['15m'].closedRange={low:96,high:112,knownAt:at-60000,compression:.5};
 f['15m'].structuralReferences=[{side:'RESISTANCE',price:100.8,knownAt:at-60000},{side:'RESISTANCE',price:97.2,knownAt:at+60000}];
 const tick=(rsi,now)=>{f['5m'].close=97;f['5m'].rsi=rsi;for(const frame of Object.values(f)){frame.lastUpdated=now;frame.observedAt=now;}return engine.detect('TESTUSDT',regime,f,{quoteVolume:1e9,spreadPct:.01,filters:exchange.filters},p,now);};
 tick(35,at);tick(24,at+1);tick(20,at+2);const o=tick(30,at+3)[0];assert.ok(o);assert.equal(o.referenceTarget,100.8);
 f['15m'].structuralReferences=[{side:'RESISTANCE',price:99.5,knownAt:at+4}];
 assert.equal(tick(30,at+5).length,0,'a new obstacle blocks admission without moving the target');f['15m'].structuralReferences=[];const again=tick(30,at+6)[0];assert.equal(again.id,o.id);assert.equal(again.referenceTarget,100.8);
 const restored=service('alpha').restore({id:1,symbol:o.symbol,strategy:o.strategy,direction:o.direction,regime:o.regime,features:again.featuresSnapshot,entryReference:o.entryReference,stopPrice:o.stopPrice,invalidationPrice:o.stopPrice,targetPrice:o.referenceTarget,detectedAt:new Date(o.timestamp),validUntil:new Date(o.validUntil),decisionHistory:{activeInstance:o.id}},at+7);
 assert.equal(restored.exitTargetConstraint.price,100.8);assert.deepEqual(restored.setupEvidence,o.setupEvidence);
 assert.equal(orders.initialTarget(97,restored.stopPrice,'LONG',p,'MEAN_REVERSION',exchange,restored.referenceTarget,restored.exitTargetConstraint),100.8);
});

for(const strategy of Object.keys(plans.plans))test(`${strategy}: two exact lot legs account for fees/slippage, original stop and cost-adjusted BE`,()=>{
  const p=policy(),o=op('LONG',strategy),r=fees.economicViability(o,p,{quantity:10,fillPrice:100,exchange,now:at});assert.equal(r.accepted,true);
  const e=r.evidence,legs=e.exitPlan.legs,entryFee=100*10*.0006,exitFee=legs.reduce((s,l)=>s+l.quantity*l.price*.0006,0),slip=legs.reduce((s,l)=>s+l.slippage.value,0);
  near(e.expectedNetTargetProfitUsd,e.grossTargetProfitUsd-entryFee-exitFee-slip);
  near(legs.reduce((s,l)=>s+l.quantity,0),10);assert.ok(e.exitPlan.partialThenOriginalStopNetR<0);
  assert.ok(e.exitPlan.partialThenProtectedBreakEvenNetR>e.exitPlan.partialThenEntryNetR);
  assert.ok(e.exitPlan.partialThenProtectedBreakEvenNetR<e.exitPlan.partialThenBreakEvenGrossR+.01);
  const small=fees.economicViability(o,p,{quantity:.1,fillPrice:100,exchange,now:at});assert.equal(small.reason,'ECONOMIC_PARTIAL_QUANTITY_INVALID');
});

for(const [strategy,events]of [['TREND_PULLBACK',3],['MEAN_REVERSION',1],['BREAKOUT',2]])test(strategy+': quoted funding respects the configured horizon without inventing future credits',()=>{
  const p=legacyPolicy(),o=op('LONG',strategy);o.nextFundingTime=at+60000;o.fundingIntervalHours=1;o.funding=.001;
  const r=fees.economicViability(o,p,{quantity:10,fillPrice:100,exchange,now:at});assert.equal(r.accepted,true);
  assert.equal(r.evidence.expectedFundingCostUsd,events);assert.equal(r.evidence.fundingReserve.events,events);
  const plain=fees.economicViability({...o,nextFundingTime:null},p,{quantity:10,fillPrice:100,exchange,now:at});
  near(plain.evidence.expectedNetTargetProfitUsd-r.evidence.expectedNetTargetProfitUsd,events);
  near(r.evidence.netOutcomes.estimatedNetStopLossUsd-plain.evidence.netOutcomes.estimatedNetStopLossUsd,events);
  assert.equal(plain.evidence.fundingStatus,'UNKNOWN');
  assert.equal(fees.economicViability({...o,funding:-.001},p,{quantity:10,fillPrice:100,exchange,now:at}).evidence.expectedFundingCostUsd,0);
});

test('valid saved50/50 snapshots remain ready and are never silently upgraded to new defaults',()=>{
  const old=policy();for(const rules of Object.values(old.strategyPolicies))Object.assign(rules,{partialAtR:.75,breakEvenAtR:.75,targetR:1.25,partialFraction:.5,remainingFraction:.5,maxHoldingMinutes:180});
  old.strategyPolicies.TREND_PULLBACK.pullbackAtr=.9;old.strategyPolicies.MEAN_REVERSION.trailMed=9;
  const before=structuredClone(old),api=service('strategy-policy-update');assert.equal(api.readiness(old).updateRequired,false);
  assert.equal(service('policy').mergePolicy(old).strategyPolicies.TREND_PULLBACK.targetR,1.25);
  const next=api.updatedPolicy(old);assert.equal(api.readiness(next).ready,true);
  for(const name of Object.keys(plans.plans))for(const [key,value] of Object.entries(old.strategyPolicies[name]))if(!plans.fields.includes(key))assert.equal(next.strategyPolicies[name][key],value);
  assert.deepEqual(old,before);assert.equal(old.strategyPolicies.MEAN_REVERSION.trailMed,9);
  assert.equal(orders.initialTarget(100,98,'LONG',old,'TREND_PULLBACK',exchange,102.5,{price:102.5,knownAt:0,observedAt:at}),102.5);
  assert.equal(next.maxRiskPerTradePct,old.maxRiskPerTradePct);assert.equal(next.allocatedCapital,old.allocatedCapital);
});

test('unconfirmed or invalid LIVE partial never unlocks BE or records an invented reduction',async()=>{
  const p=policy(),position=row({id:7,managedByBot:true,mode:'LIVE',symbol:'TESTUSDT',strategy:'BREAKOUT',status:'OPEN_PROTECTED',side:'LONG',quantity:10,remainingQuantity:10,partialTaken:false,policySnapshot:p,thesis:{},exitState:{}});
  const durable=[];resetModels({Position:{findByPk:async()=>position},Order:{findAll:async()=>durable}});
  const execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);execution.binance={exchange:async()=>exchange};let posts=0;
  execution.order=async()=>{posts++;durable.push({kind:'PARTIAL',status:'NEW',filledQuantity:0});return {remote:{status:'NEW',executedQty:0}};};
  await assert.rejects(execution.closeLiveFraction(position,.3,'PARTIAL_TAKE_PROFIT',.75),/no confirmada/);
  assert.equal(position.partialTaken,false);assert.equal(position.remainingQuantity,10);assert.equal(position.exitState.breakEven,undefined);
  assert.equal(await execution.closeLiveFraction(position,.3,'PARTIAL_TAKE_PROFIT',.75),false);assert.equal(posts,1);
  const restarted=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);restarted.binance=noNetwork;
  assert.equal(await restarted.closeLiveFraction(position,.3,'PARTIAL_TAKE_PROFIT',.75),false);
  durable[0].status='NOT_SENT';
  position.quantity=position.remainingQuantity=.1;
  await assert.rejects(execution.closeLiveFraction(position,.3,'PARTIAL_TAKE_PROFIT',.75));assert.equal(posts,1);
});

for(const strategy of Object.keys(plans.plans))for(const side of ['LONG','SHORT'])for(const reason of ['STOP_LOSS','BREAK_EVEN'])test(`${strategy} ${side}: real PAPER partial then ${reason} keeps initial R and reconciles all fees`,async()=>{
  const p=policy(),rules=p.strategyPolicies[strategy],sign=side==='LONG'?1:-1,entryFee=.45;
  const position=row({id:9,symbol:'TESTUSDT',settlementAsset:'USDT',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',strategy,side,entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,
    targetPrice:100+sign*2*rules.targetR,quantity:10,remainingQuantity:10,initialRiskUsd:20,plannedRiskUsd:20,margin:100,notional:1000,entryFee,fees:entryFee,netPnl:-entryFee,grossPnl:0,funding:0,
    fundingState:{accountingStatus:'KNOWN'},partialTaken:false,policySnapshot:p,thesis:{entryFilledAt:new Date().toISOString()},exitState:{},exchangeSnapshot:exchange});
  const fills=[],created=[],bot=row({paperBalance:300});
  resetModels({Configuration:{findOne:async()=>bot},Position:{findByPk:async()=>position},Order:{create:async v=>{const order=row({id:created.length+1,...v});created.push(order);return order;},update:async()=>{}},Fill:{create:async v=>fills.push(v)}});
  const execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);execution.paperTransaction=fn=>fn({LOCK:{UPDATE:'UPDATE'}});
  assert.equal(service('stop-improvement').breakEvenEligible(position,1,rules),false);
  await execution.closePaper(position,100+sign*2*rules.partialAtR,'PARTIAL_TAKE_PROFIT',rules.partialFraction);
  assert.equal(service('stop-improvement').breakEvenEligible(position,0,rules),true);assert.equal(fills.length,1);
  const exit=reason==='STOP_LOSS'?position.stopPrice:100+sign*fees.breakEvenBuffer(position);
  await execution.closePaper(position,exit,reason,1);
  near(fills.reduce((s,f)=>s+f.quantity,0),10);assert.equal(position.remainingQuantity,0);assert.equal(position.initialRiskUsd,20);
  near(position.fees,entryFee+fills.reduce((s,f)=>s+f.commission,0));
  near(position.netPnl,fills.reduce((s,f)=>s+f.realizedPnl-f.commission,0)-entryFee);
  assert.equal(position.closeReason,reason);assert.equal(created.length,2);
});
