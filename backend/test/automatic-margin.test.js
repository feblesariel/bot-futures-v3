const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const auto=service('automatic-margin'),{PortfolioRiskEngine}=service('portfolio');
const policy=()=>currentPolicy({...service('risk-profiles').presets.AGGRESSIVE,allocatedCapital:300});
const exchange={step:'0.001',tick:'0.0001',filters:[{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},
  {filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'MIN_NOTIONAL',notional:'5'}],
  brackets:[{notionalFloor:0,notionalCap:100000,initialLeverage:5,maintMarginRatio:.005}]};
const portfolio=(free=300)=>({mode:'LIVE',capital:300,botEquity:300,accountEquity:300,riskBasis:300,freeCapital:free,
  usedMargin:300-free,accountAvailable:free,availableRisk:9,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},
  state:'NORMAL',multiplier:1,externalExposure:{count:0}});
function opportunity(side='LONG',strategy='TREND_PULLBACK'){
  const sign=side==='LONG'?1:-1,targetR=policy().strategyPolicies[strategy].targetR;
  return {id:'margin-test',symbol:'TESTUSDT',strategy,direction:side,entryReference:100,
    stopPrice:100-sign*2,invalidationPrice:100-sign*2,referenceTarget:100+sign*2*targetR,
    exitTargetConstraint:{price:100+sign*2*targetR,knownAt:0,observedAt:Date.now()},targetCandidates:[100+sign*2*targetR],expectedRR:targetR,score:80,spreadPct:.01,
    quoteVolume:1e9,liquidity:1e9,volatility:1,funding:0,validUntil:Date.now()+60000};
}
function existing(count,p){return Array.from({length:count},(_,i)=>({id:i+1,symbol:'OLD'+i,managedByBot:true,
  status:'OPEN_PROTECTED',strategy:i%2?'BREAKOUT':'MEAN_REVERSION',side:i%2?'SHORT':'LONG',entryPrice:100,
  currentPrice:100,currentStop:i%2?102:98,targetPrice:i%2?96.5:102.2,remainingQuantity:.5,
  margin:60,plannedRiskUsd:1,policySnapshot:p,thesis:{opportunity:{spreadPct:.01,quoteVolume:1e9,volatility:1}}}));}
function funded(allocation){
  assert.equal(allocation.accepted,true,JSON.stringify(allocation));
  assert.ok(allocation.projectedMargin+allocation.technicalBuffer+allocation.existingOperatingCosts<=allocation.available+1e-8);
}

for(const mode of ['PAPER','LIVE'])for(const count of [0,1,2,3])test(`${mode}: entry ${count+1}, actual existing exposure/costs and final fill stay within capacity`,()=>{
  const p=policy(),op=opportunity(),positions=existing(count,p),port=portfolio(300-count*60),r=new PortfolioRiskEngine();
  Object.assign(port,{mode,openRisk:count,availableRisk:9-count,longRisk:Math.ceil(count/2),shortRisk:Math.floor(count/2),
    strategyRisk:{MEAN_REVERSION:Math.ceil(count/2),BREAKOUT:Math.floor(count/2)}});
  const before=r.plan(op,p,port,positions,new Map(),{...exchange,mode});assert.equal(before.accepted,true,before.reason);
  funded(before.sizing.marginAllocation);
  const after=r.prepareAdmissionPlan(op,before,p,port,positions,new Map(),{...exchange,mode});assert.equal(after.accepted,true,JSON.stringify(after));
  funded(after.sizing.marginAllocation);assert.ok(after.quantity<=before.quantity);
  assert.ok(after.riskUsd<=after.sizing.requestedRiskUsd+1e-8);assert.ok(after.riskUsd<=3);
  assert.ok(after.riskUsd+port.openRisk<=9);assert.ok(after.sizing.marginAllocation.existingOperatingCosts>0||count===0);
  const fill=after.sizing.marginAllocation.fillPrice,fee=fill*after.quantity*after.sizing.estimatedEntryCost.feeRatePct/100;
  const checked=r.validatePostFill({op,plan:after,fillPrice:fill,quantity:after.quantity,leverage:after.leverage,
    policy:p,portfolio:port,positions,featureMap:new Map(),exchange,entryCommission:fee});
  assert.equal(checked.accepted,true,JSON.stringify(checked));
});

test('free capital above the former 30% quota finances risk quantity at 1x without inflating notional',()=>{
  const a=auto.allocate(opportunity(),policy(),portfolio(),[],exchange,{quantity:2.5});funded(a);
  assert.equal(a.quantity,2.5);assert.equal(a.leverage,1);assert.equal(a.margin,250);assert.ok(a.margin>300*.3);
  const richer=auto.allocate(opportunity(),policy(),{...portfolio(),capital:3000,freeCapital:3000,accountAvailable:3000,usedMargin:0},[],exchange,{quantity:2.5});
  assert.equal(richer.quantity,a.quantity);assert.equal(richer.technicalBuffer,a.technicalBuffer,'no reserve on idle capital');
});

for(const free of [100,60,30,1,0])test(`limited free capital ${free}: reduce at allowed leverage or reject`,()=>{
  const a=auto.allocate(opportunity(),policy(),portfolio(free),[],exchange,{quantity:2.5});
  if(free===0){assert.equal(a.accepted,false);return;}
  funded(a);assert.ok(a.quantity<=2.5);assert.ok(a.leverage<=5);
  if(free>=60)assert.equal(a.quantity,2.5);else assert.ok(a.quantity<2.5);
  if(a.quantity===2.5&&a.leverage>1)
    assert.ok(a.quantity*100/(a.leverage-1)+a.technicalBuffer>a.budget,'lower integer leverage cannot finance this quantity');
});

test('Risk rejects an unusably small residual rather than admitting a dust position',()=>{
  const r=new PortfolioRiskEngine(),plan=r.plan(opportunity(),policy(),portfolio(1),[],new Map(),exchange);
  assert.equal(plan.accepted,false);assert.equal(plan.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');
});

test('actual Binance availability and unavailable funds are hard bounds',()=>{
  const a=auto.allocate(opportunity(),policy(),{...portfolio(),accountAvailable:20},[],exchange,{quantity:2.5});funded(a);
  assert.equal(a.available,20);assert.ok(a.quantity<2.5);
  assert.equal(auto.allocate(opportunity(),policy(),{...portfolio(),accountAvailable:0},[],exchange,{quantity:2.5}).accepted,false);
  assert.equal(auto.allocate(opportunity(),policy(),{...portfolio(),accountAvailable:NaN},[],exchange,{quantity:2.5}).accepted,false);
});

test('fees, slippage and quoted debit funding dynamically fund only the exposure',()=>{
  const p=policy(),op=opportunity(),now=Date.now(),base=auto.allocate(op,p,portfolio(45),[],exchange,{quantity:2.5,now});
  const costly=auto.allocate({...op,spreadPct:.1,volatility:3,funding:.001,nextFundingTime:now+60000,fundingIntervalHours:8},
    {...p,liveFeeEstimatePct:.12,paperSlippagePct:.1},portfolio(45),[],exchange,{quantity:2.5,now});
  funded(base);funded(costly);assert.ok(costly.technicalCostPerQty>base.technicalCostPerQty);assert.ok(costly.quantity<base.quantity);
  const debit=auto.costContext({...op,funding:.001,nextFundingTime:now+60000,fundingIntervalHours:8},p,portfolio(),[],exchange,{now});
  const credit=auto.costContext({...op,funding:-.001,nextFundingTime:now+60000,fundingIntervalHours:8},p,portfolio(),[],exchange,{now});
  assert.ok(debit.exitCostPerQty>credit.exitCostPerQty);assert.ok(credit.exitCostPerQty>0,'funding credits cannot finance an order');
  const accountFee=auto.costContext(op,p,portfolio(),[],{...exchange,accountCapabilities:{feeEstimate:{ratePct:.2}}});
  assert.ok(accountFee.entryDebitPerQty>base.entryDebitPerQty);
});

for(const side of ['LONG','SHORT'])test(`${side}: adverse entry slippage is funded once and post-fill costs still reject an unfunded execution`,()=>{
  const p=policy(),op=opportunity(side),fill=side==='LONG'?100.1:99.9;
  const a=auto.allocate(op,p,portfolio(),[],exchange,{quantity:1,fillPrice:fill});funded(a);
  assert.ok(Math.abs(a.entryDebitPerQty-(fill*auto.feeRate(p,exchange)/100+.1))<1e-9);
  const r=new PortfolioRiskEngine(),checked=r.validatePostFill({op,fillPrice:100,quantity:1,leverage:1,entryCommission:.06,
    policy:p,portfolio:portfolio(100.06),positions:[],featureMap:new Map(),exchange});
  assert.equal(checked.accepted,false);assert.ok(checked.violations.includes('OPERATING_CAPITAL_COSTS'));
});

test('Binance leverage brackets, notional caps and liquidation safety cannot be exceeded',()=>{
  const p=policy(),op=opportunity();
  const a=auto.allocate(op,p,portfolio(30),[],{...exchange,brackets:[{notionalFloor:0,notionalCap:100000,initialLeverage:2,maintMarginRatio:.005}]},{quantity:2.5});
  funded(a);assert.equal(a.leverage,2);assert.ok(a.quantity<.6);
  const capped=auto.allocate(op,p,portfolio(),[],{...exchange,brackets:[{notionalFloor:0,notionalCap:100,initialLeverage:5,maintMarginRatio:.005}]},{quantity:2.5});
  funded(capped);assert.ok(capped.quantity*100<100);
  const wide=auto.allocate({...op,stopPrice:85,invalidationPrice:85},p,portfolio(10),[],exchange,{quantity:2.5});
  funded(wide);assert.ok(.15*p.liquidationSafetyMultiple<1/wide.leverage-.005);assert.ok(wide.leverage<5);
  assert.equal(auto.allocate(op,{...p,maxLeverage:Infinity},portfolio(),[],exchange,{quantity:2.5}).accepted,false);
});

test('legacy margin JSON is ignored on read and on normal saves without mutating historical snapshots or Risk',()=>{
  const p=policy(),legacy={...p,marginReservePct:20,positionMarginTargetPct:30},snapshot=structuredClone(legacy);
  const normalized=service('policy').mergePolicy(legacy);assert.deepEqual(legacy,snapshot);
  for(const key of service('policy').retiredMarginFields)assert.equal(normalized[key],undefined);
  assert.equal(service('strategy-policy-update').readiness(normalized).ready,true);
  const patch={marginReservePct:95,positionMarginTargetPct:1};
  assert.doesNotThrow(()=>service('policy-context').validatePolicyPayload({policy:patch},legacy,'PAPER'));
  const saved=service('strategy-policy-update').updatedPolicy(legacy,patch);
  for(const key of service('risk-profiles').controlledFields)assert.equal(saved[key],p[key]);
  for(const key of service('policy').retiredMarginFields){assert.equal(saved[key],undefined);assert.equal(service('policy-context').fields[key],undefined);}
  const args=[opportunity(),normalized,portfolio(),[],exchange,{quantity:2.5}];
  assert.deepEqual(auto.allocate(...args),auto.allocate(args[0],{...normalized,...patch},...args.slice(2)));
});

test('position count, concentration, aggregate Risk and Risk locks remain authoritative',()=>{
  const p=policy(),op=opportunity(),r=new PortfolioRiskEngine();
  assert.equal(r.plan(op,p,portfolio(60),existing(4,p),new Map(),exchange).reason,'REJECTED_MAX_POSITIONS');
  assert.equal(r.plan(op,p,portfolio(),[{...existing(1,p)[0],symbol:op.symbol}],new Map(),exchange).reason,'REJECTED_SYMBOL_CONCENTRATION');
  assert.equal(r.plan(op,p,{...portfolio(),state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS'},[],new Map(),exchange).reason,'RISK_LOCKED');
  assert.equal(r.plan(op,p,{...portfolio(),availableRisk:0,openRisk:9},[],new Map(),exchange).accepted,false);
  for(const field of ['longRisk','strategyRisk']){
    const port=portfolio();port[field]=field==='longRisk'?6.6:{TREND_PULLBACK:5.4};
    assert.equal(r.plan(op,p,port,[],new Map(),exchange).accepted,false,field);
  }
});
