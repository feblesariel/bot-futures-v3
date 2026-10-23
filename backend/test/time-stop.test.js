const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const Exit=service('exit'),{recoveryLevels,possibleTriggers}=service('paper-recovery');
const {projectPositionHistory}=service('position-history'),adapter=service('strategy-policy-update');
const names=['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'],start=Date.UTC(2026,9,21,12);
function position(strategy='TREND_PULLBACK',mode='PAPER',side='LONG'){
 const sign=side==='LONG'?1:-1;
 return row({id:1,symbol:'TESTUSDT',mode,side,strategy,managedByBot:true,status:'OPEN_PROTECTED',entryPrice:100,
  stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*2.5,quantity:10,remainingQuantity:10,
  partialTaken:false,openedAt:new Date(start),thesis:{entryFilledAt:new Date(start).toISOString()},
  policySnapshot:currentPolicy({strategyPolicies:{[strategy]:{timeStopEnabled:false}}}),exitState:{},highestPrice:100,lowestPrice:100});
}
for(const strategy of names)test(strategy+': independent configured deadline, save/reload and immutable historical snapshot',()=>{
 const original=currentPolicy(),opened=JSON.parse(JSON.stringify(original)),before=structuredClone(original);
 for(const [name,rules] of Object.entries(original.strategyPolicies)){assert.equal(rules.timeStopEnabled,true);assert.equal(rules.maxHoldingMinutes,{TREND_PULLBACK:180,MEAN_REVERSION:60,BREAKOUT:120}[name]);}
 const saved=adapter.updatedPolicy(original,{strategyPolicies:{[strategy]:{timeStopEnabled:false,maxHoldingMinutes:240}}});
 const loaded=service('policy').mergePolicy(JSON.parse(JSON.stringify(saved)));
 assert.equal(loaded.strategyPolicies[strategy].timeStopEnabled,false);assert.equal(loaded.strategyPolicies[strategy].maxHoldingMinutes,240);
 for(const name of names.filter(n=>n!==strategy))assert.deepEqual(loaded.strategyPolicies[name],original.strategyPolicies[name]);
 assert.deepEqual(original,before);assert.deepEqual(opened,before);
 const p=position(strategy);p.policySnapshot=opened;
 assert.equal(new Exit({}).timeStopDue(p,opened.strategyPolicies[strategy],0,start+180*60000),true);
 const enabled=adapter.updatedPolicy(loaded,{strategyPolicies:{[strategy]:{timeStopEnabled:true}}});
 p.policySnapshot=enabled;
 assert.equal(new Exit({}).timeStopDue(p,enabled.strategyPolicies[strategy],0,start+240*60000-1),false);
 assert.equal(new Exit({}).timeStopDue(p,enabled.strategyPolicies[strategy],0,start+240*60000),true);
});
test('saved policies require an explicit boolean and a positive finite duration, even while disabled',()=>{
 for(const timeStopEnabled of [null,0,'false'])assert.throws(()=>adapter.updatedPolicy(currentPolicy(),{strategyPolicies:{BREAKOUT:{timeStopEnabled}}}),{code:'INVALID_POLICY'});
 for(const maxHoldingMinutes of [0,null,-1,NaN,Infinity])for(const timeStopEnabled of [true,false])
  assert.throws(()=>adapter.updatedPolicy(currentPolicy(),{strategyPolicies:{BREAKOUT:{timeStopEnabled,maxHoldingMinutes}}}),{code:'INVALID_POLICY'});
});
test('missing flag preserves already adopted policies and historical time rules without rewriting them',()=>{
 const policy=currentPolicy();for(const rules of Object.values(policy.strategyPolicies))delete rules.timeStopEnabled;
 const before=structuredClone(policy);assert.equal(adapter.readiness(policy).ready,true);
 const p=position();p.policySnapshot=policy;const rules=policy.strategyPolicies[p.strategy];
 assert.equal(new Exit({}).timeStopDue(p,rules,2,start+180*60000),true);
 assert.deepEqual(policy,before,'readiness and management never add the missing flag');
 delete rules.maxHoldingMinutes;delete rules.strictHoldingLimit;rules.timeStopHours=36;
 assert.equal(new Exit({}).timeStopDue(p,rules,0,start+36*3600000+1),true);
 assert.equal(new Exit({}).timeStopDue(p,rules,1,start+36*3600000+1),false);
 assert.equal(before.strategyPolicies.BREAKOUT.timeStopEnabled,undefined);
});
for(const strategy of names)test(strategy+': disabled survives restart beyond3h, no deadline/countdown, all protection levels remain',()=>{
 const p=position(strategy),before=JSON.stringify(p),rules=p.policySnapshot.strategyPolicies[strategy];
 for(const hours of [3,4,48,720]){
  const restarted=JSON.parse(JSON.stringify(p)),manager=new Exit({});
  for(const r of [-1,0,2]){
   assert.equal(manager.holdingDue(restarted,rules,r,start+hours*3600000),false);
   assert.equal(manager.timeStopDue(restarted,rules,r,start+hours*3600000),false);
  }
  const time=projectPositionHistory(restarted,[],[],[],new Date(start+hours*3600000)).managementState.timeStop;
  assert.equal(time.state,'DISABLED');assert.equal(time.enabled,false);assert.equal(time.expiresAt,null);assert.equal(time.remainingMs,null);
  const kinds=recoveryLevels(restarted).map(l=>l.kind);
  for(const kind of ['SL','TP','PARTIAL','BREAK_EVEN'])assert.ok(kinds.includes(kind));
  assert.ok(!kinds.some(k=>k.includes('TIME')));
  assert.ok(possibleTriggers(restarted,{low:97,high:103},start+hours*3600000).some(l=>l.kind==='SL'));
  assert.ok(possibleTriggers(restarted,{low:97,high:103},start+hours*3600000).some(l=>l.kind==='TP'));
 }
 assert.equal(JSON.stringify(p),before);
});
test('configured deadline has no legacy stagnation fallback; recovery follows exact fill boundary',()=>{
 const p=position(),rules=p.policySnapshot.strategyPolicies[p.strategy];Object.assign(rules,{timeStopEnabled:true,maxHoldingMinutes:2880,timeStopHours:1});
 const manager=new Exit({});assert.equal(manager.timeStopDue(p,rules,0,start+24*3600000),false);
 assert.equal(manager.timeStopDue(p,rules,2,start+48*3600000),true);
 const levels=recoveryLevels(p);assert.ok(!levels.some(l=>l.kind==='TIME_STOP'));
 assert.equal(Date.parse(levels.find(l=>l.kind==='MAX_HOLDING_TIME').at),start+48*3600000);
 assert.ok(possibleTriggers(p,{low:100,high:100},start+48*3600000).some(l=>l.kind==='MAX_HOLDING_TIME'));
 for(const value of [0,null]){rules.maxHoldingMinutes=value;assert.equal(manager.timeStopDue(p,rules,0,start+100*3600000),false);}
});
// Actual manager dispatch with instrumented DB/transport, never a real order.
for(const strategy of names)for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])
test(`${strategy} ${mode} ${side}: no timed close after48h; partial, BE and hard protection still dispatch`,async()=>{
 const p=position(strategy,mode,side),sign=side==='LONG'?1:-1,now=start+48*3600000,calls=[],rules=p.policySnapshot.strategyPolicies[strategy];
 p.targetPrice=100+sign*2*rules.targetR;
 resetModels({Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>[p],findByPk:async()=>p}});
 const execution={
  closePaper:async(_p,_price,reason,fraction)=>{calls.push({reason,fraction});if(reason==='PARTIAL_TAKE_PROFIT'){p.partialTaken=true;p.remainingQuantity=10*(1-fraction);}return true;},
  closeLive:async(_p,reason)=>{calls.push({reason});return true;},
  closeLiveFraction:async(_p,fraction,reason)=>{calls.push({reason,fraction});p.partialTaken=true;p.remainingQuantity=10*(1-fraction);},
  replaceLiveStop:async(_p,price,reason)=>{calls.push({reason});p.currentStop=price;p.exitState.breakEven={applied:true};}};
 const manager=new Exit(execution,{add:async()=>{}});
 manager.flush=async()=>{};manager.recoveryGate=async()=>false;manager.applyFunding=async p=>p;
 manager.retainBreakEven=async()=>{};manager.observePartial=async()=>{};
 manager.updatePaperStop=async(_p,price,reason)=>{calls.push({reason});p.currentStop=price;p.exitState.breakEven={applied:true};p.exitState.stopUpdates=[{reason,price}];};
 p.thesis.liveFeeEstimate={ratePct:.06};p.entryFee=.45;
 await manager.onPrice(p.symbol,100-sign*.1,now);assert.deepEqual(calls,[]);
 if(mode==='PAPER'){
  manager.markObservation=()=>({price:p.stopPrice,eventTime:now+1,receivedAt:now+1});
  await manager.onPrice(p.symbol,p.stopPrice,now+1);assert.equal(calls.at(-1).reason,'STOP_LOSS');
  calls.length=0;manager.markObservation=()=>null;
 }
 await manager.onPrice(p.symbol,100+sign*(2*rules.partialAtR+.01),now+1);
 assert.equal(calls[0].reason,'PARTIAL_TAKE_PROFIT');assert.equal(calls[0].fraction,rules.partialFraction);
 assert.equal(calls[1].reason,'BREAK_EVEN');assert.ok(!calls.some(c=>c.reason==='TIME_STOP'));
 if(mode==='PAPER'){
  manager.markObservation=()=>({price:p.targetPrice,eventTime:now+2,receivedAt:now+2});
  await manager.onPrice(p.symbol,p.targetPrice,now+2);assert.equal(calls.at(-1).reason,'TAKE_PROFIT');
  manager.markObservation=()=>({price:p.currentStop-sign*.1,eventTime:now+3,receivedAt:now+3});
  await manager.onPrice(p.symbol,p.currentStop-sign*.1,now+3);assert.equal(calls.at(-1).reason,'BREAK_EVEN');
 }
 assert.equal(p.policySnapshot.strategyPolicies[strategy].timeStopEnabled,false);
});
test('real entry adapter freezes the two configured time fields; later edits do not reach the position',async()=>{
 const policy=currentPolicy({strategyPolicies:{BREAKOUT:{timeStopEnabled:false,maxHoldingMinutes:240}}});
 let captured;resetModels({Position:{count:async()=>0,create:async values=>(captured=row(values))},Configuration:{findOne:async()=>({paperGeneration:1})}});
 const execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);
 execution.exclusive=fn=>fn();execution.openPaper=async()=>{};
 const op={symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',entryReference:100,stopPrice:98,invalidationPrice:98,
  exitTargetConstraint:{price:106,knownAt:0,observedAt:Date.now()},referenceTarget:106,targetCandidates:[106],funding:0,spreadPct:.01,volatility:1,featuresSnapshot:{},
  localSetup:{model:service('scalping').MODEL,strategyRevision:policy.strategyRevision}};
 await execution.open(op,{quantity:10,notional:1000,margin:500,leverage:2,riskUsd:20},policy,'PAPER',{tick:'0.01',step:'0.1'});
 policy.strategyPolicies.BREAKOUT.timeStopEnabled=true;policy.strategyPolicies.BREAKOUT.maxHoldingMinutes=5;
 const restored=JSON.parse(JSON.stringify(captured));
 assert.equal(restored.policySnapshot.strategyPolicies.BREAKOUT.timeStopEnabled,false);
 assert.equal(restored.policySnapshot.strategyPolicies.BREAKOUT.maxHoldingMinutes,240);
});
