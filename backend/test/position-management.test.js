const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const {projectPositionHistory}=service('position-history'),Exit=service('exit');
const at=Date.UTC(2026,9,20,2,50,53,392);
function position(side='LONG',strategy='TREND_PULLBACK'){
  const sign=side==='LONG'?1:-1,policy=currentPolicy();
  // Existing positions keep the previously adopted common management snapshot.
  for(const rules of Object.values(policy.strategyPolicies))Object.assign(rules,{partialAtR:.75,breakEvenAtR:.75,targetR:1.25,partialFraction:.5,remainingFraction:.5,maxHoldingMinutes:180});
  return {id:1,symbol:'TESTUSDT',mode:'PAPER',strategy,side,status:'OPEN_PROTECTED',managedByBot:true,
    entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*2.5,
    quantity:10,remainingQuantity:10,notional:1000,margin:500,leverage:2,initialRiskUsd:20,
    partialTaken:false,openedAt:new Date(at+1000).toISOString(),policySnapshot:policy,
    exchangeSnapshot:{tick:'0.01',step:'0.1',filters:[{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1'}]},
    thesis:{entryFilledAt:new Date(at).toISOString(),initialExecution:{entryPrice:100,quantity:10,notional:1000,margin:500,leverage:2,riskUsd:20}},
    exitState:{stopUpdates:[]}};
}
const project=(p,orders=[],fills=[],now=at+60000)=>projectPositionHistory(p,orders,fills,[],new Date(now));

for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${strategy}: 180min fill deadline matches actual ExitManager, including restart and reductions`,()=>{
  const p=position('LONG',strategy),rules=p.policySnapshot.strategyPolicies[strategy],exit=new Exit({});
  const before=structuredClone(p),m=project(p).managementState;
  assert.equal(m.timeStop.minutes,180);assert.equal(m.timeStop.hours,3);assert.equal(m.timeStop.strict,true);
  assert.equal(m.timeStop.source,'maxHoldingMinutes');assert.equal(Date.parse(m.timeStop.expiresAt),at+180*60000);
  assert.equal(m.timeStop.remainingMs,179*60000);assert.equal(m.timeStop.state,'PENDING');
  for(const r of [-1,0,2]){
    assert.equal(exit.timeStopDue(p,rules,r,at+180*60000-1),false);
    assert.equal(exit.timeStopDue(p,rules,r,at+180*60000),true);
  }
  const recovered={...structuredClone(p),remainingQuantity:5,partialTaken:true,currentStop:100.2};
  assert.equal(project(recovered).managementState.timeStop.expiresAt,m.timeStop.expiresAt);
  assert.equal(project(recovered,[],[],at+180*60000).managementState.timeStop.state,'DUE');
  assert.deepEqual(p,before,'projection never persists or rewrites the snapshot');
});

test('historical hour snapshots retain their conditional36h rule; minute fields and explicit zero take precedence',()=>{
  const p=position(),rules={timeStopHours:36,partialAtR:1,partialFraction:.33,breakEvenAtR:1,trailingAtR:2,targetR:2.2};
  p.policySnapshot={exitRules:{TREND_PULLBACK:rules}};
  const m=project(p).managementState,start=Date.parse(p.openedAt),exit=new Exit({});
  assert.equal(m.timeStop.minutes,2160);assert.equal(m.timeStop.kind,'STAGNATION');assert.equal(m.timeStop.strict,false);
  assert.equal(Date.parse(m.timeStop.expiresAt),start+36*3600000);assert.equal(m.partial.triggerR,1);assert.equal(m.target.triggerR,2.2);
  assert.equal(project(p,[],[],start+36*3600000+1).managementState.timeStop.state,'ELIGIBLE_IF_BELOW_0_25R');
  assert.equal(exit.timeStopDue(p,rules,0,start+36*3600000+1),true);assert.equal(exit.timeStopDue(p,rules,1,start+36*3600000+1),false);
  rules.timeStopMinutes=15;assert.equal(project(p).managementState.timeStop.minutes,15);
  rules.timeStopMinutes=0;assert.equal(project(p).managementState.timeStop.state,'DISABLED');
  rules.maxHoldingHours=2;assert.equal(project(p).managementState.timeStop.minutes,120);
});

for(const side of ['LONG','SHORT'])test(`${side}: partial uses initial R and lot units; final target describes the actual residual`,()=>{
  const p=position(side),sign=side==='LONG'?1:-1,m=project(p).managementState;
  assert.equal(m.partial.state,'PENDING');assert.equal(m.partial.price,100+sign*1.5);
  assert.equal(m.partial.triggerR,.75);assert.equal(m.partial.plannedQuantity,5);assert.equal(m.partial.actualQuantity,null);
  assert.equal(m.target.triggerR,1.25);assert.equal(m.target.effectiveR,1.25);assert.equal(m.target.plannedQuantity,5);
  assert.equal(m.target.remainingQuantity,10);assert.equal(m.target.currentPrice,p.targetPrice);
  assert.equal(m.breakEven.state,'PENDING');assert.equal(m.breakEven.requiresPartialConfirmation,true);assert.equal(m.breakEven.partialConfirmed,false);
  assert.equal(m.trailing.state,'DISABLED');
});

test('CRV recorded geometry: first admissible tick, half-lot rounding and nominal versus effective final R',()=>{
  const p=position();Object.assign(p,{entryPrice:.369735928627,stopPrice:.3611,currentStop:.3611,targetPrice:.3805,quantity:5632.7,remainingQuantity:5632.7});
  p.thesis.initialExecution={entryPrice:p.entryPrice,quantity:p.quantity};p.exchangeSnapshot={tick:'0.000100',step:'0.1'};
  p.thesis.opportunity={targetCandidates:[.3762]};
  const m=project(p).managementState;
  assert.equal(m.partial.price,.3763);assert.equal(m.partial.plannedQuantity,2816.3);assert.equal(m.target.plannedQuantity,2816.4);
  assert.ok(Math.abs(m.target.effectiveR-1.246428940988048)<1e-10);assert.equal(m.target.currentPrice,.3805);
  assert.equal(m.target.initialPrice,.3805);assert.equal(m.target.changed,false,'pre-fill proposal is not a target modification');
});

test('unfilled orders do not confirm a partial or BE; in-flight fills stay separate from the committed milestone',()=>{
  const p=position();p.exitState.breakEven={eligible:true};
  const order={id:2,kind:'PARTIAL',status:'NEW',filledQuantity:0,quantity:5};
  assert.ok(!project(p,[order]).riskEvolution.reasons.includes('PARTIAL_EXIT'));
  let m=project(p,[order]).managementState;
  assert.equal(m.partial.state,'EXECUTING');assert.equal(m.breakEven.eligible,false);assert.equal(m.breakEven.state,'PENDING');
  m=project(p,[{...order,status:'PARTIALLY_FILLED',filledQuantity:2}]).managementState;
  assert.equal(m.partial.state,'PARTIAL');assert.equal(m.partial.actualQuantity,2);assert.equal(m.breakEven.partialConfirmed,false);
  assert.equal(m.breakEven.eligible,false);
});

test('confirmed partial, pending BE, applied BE and final TP survive recovery without duplicate quantities',()=>{
  const p=position();p.remainingQuantity=5;p.partialTaken=true;p.exitState.breakEven={eligible:true};
  const order={id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5,averagePrice:101.5};
  const fill={id:12,orderId:2,side:'SELL',quantity:5,price:101.5,commission:0,commissionAsset:'USDT',executedAt:new Date(at+1000)};
  let m=project(p,[order,order],[fill,fill]).managementState;
  assert.equal(m.partial.state,'COMPLETED');assert.equal(m.partial.actualQuantity,5);assert.equal(m.partial.actualPct,50);
  assert.equal(m.target.remainingQuantity,5);assert.equal(m.target.plannedQuantity,5);assert.equal(m.breakEven.state,'PENDING');assert.equal(m.breakEven.eligible,true);
  const overview=project({...p,Orders:[order]}).managementState;
  assert.deepEqual(overview.partial,m.partial,'overview and detail share the execution evidence projection');
  p.currentStop=100.2;p.exitState.stopUpdates=[{at:new Date(at+2000).toISOString(),price:100.2,reason:'BREAK_EVEN'}];
  m=project(structuredClone(p),[order],[fill]).managementState;assert.equal(m.breakEven.state,'ACTIVE');
  p.status='CLOSED';p.closeReason='TAKE_PROFIT';p.remainingQuantity=0;
  const final={id:3,kind:'CLOSE',status:'FILLED',filledQuantity:5};
  m=project(p,[order,final]).managementState;assert.equal(m.target.state,'TRIGGERED');assert.equal(m.target.actualQuantity,5);
  assert.equal(m.target.remainingQuantity,0);assert.equal(m.breakEven.state,'ACTIVATED');assert.equal(m.timeStop.state,'NOT_TRIGGERED');
  p.closeReason='TIME_STOP';assert.equal(project(p).managementState.timeStop.state,'TRIGGERED');
});

test('missing snapshot and filter data stay unavailable, without factory defaults or fictitious sizes',()=>{
  const p=position();p.policySnapshot={};p.exchangeSnapshot={};
  const m=project(p).managementState;
  for(const k of ['partial','breakEven','trailing','timeStop'])assert.equal(m[k].state,'UNAVAILABLE');
  assert.equal(m.partial.price,null);assert.equal(m.timeStop.expiresAt,null);assert.equal(m.target.triggerR,null);
  p.policySnapshot=currentPolicy();const missingLot=project(p).managementState;
  assert.equal(missingLot.partial.plannedQuantity,null);assert.equal(missingLot.target.plannedQuantity,null);
});

test('protection state follows active order evidence regardless of row ordering and never revives an unprotected stop',()=>{
 const p=position(),orders=[{id:3,kind:'SL_REPLACE',status:'NEW',stopPrice:100.2},{id:1,kind:'SL',status:'CANCELED',stopPrice:98}];p.currentStop=100.2;
 assert.equal(project(p,orders).managementState.stop.state,'PROTECTED');assert.equal(project(p,orders).managementState.stop.orderStatus,'NEW');
 p.status='OPEN_UNPROTECTED';p.currentStop=null;assert.equal(project(p,orders).managementState.stop.currentPrice,null);assert.equal(project(p,orders).managementState.stop.state,'UNPROTECTED');
});

test('partial, final TP and STOP expose cancelled, rejected, submitting and partial-fill evidence without promoting BE',()=>{
 for(const [status,expected,filled]of [['CANCELED','CANCELED',0],['REJECTED','FAILED',0],['SUBMITTING','EXECUTING',0],['PARTIALLY_FILLED','PARTIAL',2]]){
  const p=position(),before=structuredClone(p),orders=[{id:2,kind:'PARTIAL',status,filledQuantity:filled},{id:3,kind:'TP',status,filledQuantity:filled,stopPrice:102.5}];
  const m=project(p,orders).managementState;assert.equal(m.partial.state,expected);assert.equal(m.target.state,expected);assert.equal(m.breakEven.partialConfirmed,false);assert.notEqual(m.breakEven.state,'ACTIVE');assert.deepEqual(p,before);
 }
 for(const [status,expected]of [['CANCELED','CANCELED'],['REJECTED','FAILED']])assert.equal(project(position(),[{id:1,kind:'SL',status,stopPrice:98}]).managementState.stop.state,expected);
});
