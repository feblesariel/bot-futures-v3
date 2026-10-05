const {test}=require('node:test');
const assert=require('node:assert/strict');
const {row,resetModels,service}=require('./helpers');
const Execution=service('execution'),{StopReplacement,active}=service('stop-replacement');
function fixture(options={}){
  const p=row({id:7,mode:'LIVE',managedByBot:true,symbol:'BNBUSDT',side:'LONG',status:'OPEN_PROTECTED',quantity:1,remainingQuantity:1,entryPrice:100,stopPrice:90,currentStop:90,thesis:{orderNamespace:'fixture'},exitState:{},exchangeSnapshot:{slOrderId:'old'}});
  const old={symbol:p.symbol,clientOrderId:'BOTV3_7_SL_original',orderId:'old',status:'NEW',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',closePosition:true,stopPrice:'90.0',workingType:'MARK_PRICE',algo:true};
  const orders=[row({mode:'LIVE',positionId:p.id,kind:'SL',clientOrderId:old.clientOrderId,status:'NEW'})],events=[],posts=[],cancels=[];
  let remotePosition={symbol:p.symbol,positionSide:'BOTH',positionAmt:'1',entryPrice:'100'};
  const remote=new Map([[old.clientOrderId,old]]),trades=[];
  const matches=(o,w)=>Object.entries(w||{}).every(([k,v])=>typeof v==='object'||o[k]===v);
  resetModels({Position:{findByPk:async()=>p,findAll:async()=>[p]},Order:{
    findAll:async({where}={})=>orders.filter(o=>matches(o,where)),findOne:async({where})=>orders.find(o=>matches(o,where)),
    findOrCreate:async({where,defaults})=>{const existing=orders.find(o=>matches(o,where));if(existing)return[existing,false];const o=row({...defaults,...where});orders.push(o);return[o,true];},
    update:async(values,{where})=>{for(const o of orders.filter(o=>matches(o,where)))await o.update(values);}
  }});
  const b={assertTrading:async()=>{},assertPositionExposure:async()=>{},get:async()=>({}),signedTime:async()=>Date.now(),qPrice:async(_s,v)=>Number(v).toFixed(1),exchange:async()=>({tick:'0.1',filters:[{filterType:'PRICE_FILTER',minPrice:'0.1',maxPrice:'1000'}]}),markPrice:async()=>({markPrice:'110'}),positions:async()=>remotePosition?[remotePosition]:[],openOrders:async()=>[...remote.values()].filter(o=>o.status==='NEW'),
    safetyLookup:async(_s,id)=>remote.get(id)||null,
    safetyCancel:async o=>{cancels.push(o.clientOrderId);if(options.cancelError)throw Object.assign(Error('cancel'),{code:options.cancelError});remote.set(o.clientOrderId,{...o,status:'CANCELED'});if(options.cancelTimeout)throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});},
    safetyWrite:async(params,_p,purpose)=>{posts.push(params);assert.equal(orders.find(o=>o.clientOrderId===params.newClientOrderId).status,'SUBMITTING');
      if(purpose==='SL'){
        assert.equal(remote.get(old.clientOrderId).status,'CANCELED');assert.equal(p.status,'OPEN_UNPROTECTED');assert.equal(p.currentStop,null);
        assert.equal(p.thesis.executionState.protectionsConfirmed,false);assert.equal(p.thesis.executionState.exposure,'UNPROTECTED');
        if(options.rejectStop)throw Object.assign(Error('rejected'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-2021});
        const o={...old,...params,clientOrderId:params.newClientOrderId,orderId:'new'};
        if(!options.stopAbsent)remote.set(o.clientOrderId,o);
        if(options.stopTimeout||options.stopAbsent)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});return o;
      }
      assert.equal(params.reduceOnly,true);assert.equal(params.positionSide,'BOTH');assert.equal(params.quantity,'1');
      if(options.closeAbsent)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});
      const o={...params,clientOrderId:params.newClientOrderId,orderId:'close',status:'FILLED',executedQty:'1',avgPrice:'108'};remote.set(o.clientOrderId,o);remotePosition=null;trades.push({id:1,symbol:p.symbol,orderId:'close',side:'SELL',qty:'1'});
      if(options.closeTimeout)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});return o;
    },
    safetyRead:async method=>method==='futuresPositionRisk'?(remotePosition?[remotePosition]:[]):method==='futuresUserTrades'?trades:method==='futuresAllOrders'?[...remote.values()].filter(o=>o.orderId==='close'):method==='futuresOpenOrders'?[]:[...remote.values()].filter(o=>o.status==='NEW')};
  const e=new Execution(b,{add:async(...args)=>events.push(args)}),controller=new StopReplacement(e);
  // Transport/backoff is tested separately. Fixtures advance lookups without
  // wall-clock sleeps and cannot load credentials or the production database.
  controller.resolve=async(p,id,algo,accept)=>{let remote=null;for(let attempts=1;attempts<=3;attempts++){remote=await b.safetyLookup(p.symbol,id,algo);if(remote&&accept(remote))return {remote,attempts};}return {remote,attempts:3};};
  return {p,e,b,controller,orders,remote,events,posts,cancels,old,replace:()=>e.exclusive(()=>controller.replace(p,101,'BREAK_EVEN'))};
}
test('1: cancel, confirm, submit, confirm; never claims OPEN_PROTECTED before reconciliation',async()=>{
  const f=fixture();assert.equal(await f.replace(),true);assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');assert.equal(f.p.currentStop,'101.0');assert.equal(f.p.status,'RECONCILING');assert.equal(f.posts.length,1);assert.equal(f.cancels.length,1);
  assert.deepEqual(f.events.filter(e=>e[0]==='SL_REPLACE_STATE').map(e=>e[3].state),['OLD_STOP_CANCEL_PENDING','OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING','NEW_STOP_CONFIRMED']);assert.ok(f.p.thesis.stopReplacement.protectionGapMs>=0);
});
for(const code of ['-2011','ETIMEDOUT'])test(`2/3: old cancellation ${code} retains old protection and never POSTs NEW`,async()=>{
  const f=fixture({cancelError:code});if(code==='-2011')assert.equal(await f.replace(),false);else await assert.rejects(f.replace(),{code:'ORDER_UNCERTAIN'});
  assert.equal(f.posts.length,0);assert.equal(f.p.currentStop,90);assert.equal(f.remote.get(f.old.clientOrderId).status,'NEW');
});
test('cancellation timeout resolved by original identity allows one replacement',async()=>{const f=fixture({cancelTimeout:true});assert.equal(await f.replace(),true);assert.equal(f.posts.length,1);});
for(const options of [{rejectStop:true},{stopAbsent:true},{rejectStop:true,closeTimeout:true}])test(`4/6/7/8: safety close ${JSON.stringify(options)}`,async()=>{
  const f=fixture(options);assert.equal(await f.replace(),false);assert.equal(f.posts.length,2);assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.closeReason,'SAFETY_CLOSE_STOP_REPLACE');assert.equal(f.orders.filter(o=>o.kind==='CLOSE').length,1);
  await f.controller.recover(f.p);assert.equal(f.posts.length,2);
});
test('5: STOP response timeout with confirmed active same ID does not close',async()=>{const f=fixture({stopTimeout:true});assert.equal(await f.replace(),true);assert.equal(f.posts.length,1);});
test('9/11: ambiguous emergency close not executed requires manual review; restart never repeats POST',async()=>{
  const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');const id=f.p.thesis.stopReplacement.closeClientOrderId;
  await assert.rejects(f.controller.recover(f.p),{code:'SAFETY_CLOSE_FAILED'});assert.equal(f.posts.length,2);assert.equal(f.p.thesis.stopReplacement.closeClientOrderId,id);assert.equal(f.p.currentStop,null);
});
for(const phase of ['PREPARED','OLD_STOP_CANCEL_PENDING','OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'])test(`restart ${phase}`,async()=>{
  const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');await f.controller.phase(f.p,phase);
  if(['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(phase))f.remote.set(f.old.clientOrderId,{...f.old,status:'CANCELED'});
  if(phase==='NEW_STOP_SUBMITTING')await f.orders.find(o=>o.kind==='SL_REPLACE').update({status:'SUBMITTING'});
  if(phase==='OLD_STOP_CANCEL_PENDING')await assert.rejects(f.controller.recover(f.p),{code:'ORDER_UNCERTAIN'});else await f.controller.recover(f.p);
  assert.equal(f.posts.filter(p=>p.type==='STOP_MARKET').length,0);assert.equal(f.posts.filter(p=>p.type==='MARKET').length,['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(phase)?1:0);
});
test('restart STOP POST with active new ID verifies without repeating POST',async()=>{const f=fixture({stopTimeout:true});await f.replace();const intent=f.p.thesis.stopReplacement;await f.controller.phase(f.p,'NEW_STOP_SUBMITTING');await f.controller.recover(f.p);assert.equal(f.posts.length,1);assert.equal(f.p.thesis.stopReplacement.clientOrderId,intent.clientOrderId);});
test('12/13: concurrent tick and reconciliation gate prohibit two mutations',async()=>{
  const f=fixture();let release;const gate=new Promise(r=>release=r);f.b.safetyCancel=async o=>{await gate;f.remote.set(o.clientOrderId,{...o,status:'CANCELED'});};
  const first=f.replace();await new Promise(r=>setImmediate(r));await assert.rejects(f.replace(),{code:'EXECUTION_LOCKED'});release();await first;assert.equal(f.posts.length,1);
  f.e.reconciling=true;await assert.rejects(f.e.closeLiveFraction(f.p,.5),{code:'EXECUTION_LOCKED'});
});
test('14/15: stale callback cannot revive old STOP or partially close during replacement',async()=>{
  const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');assert.equal(active(f.p.thesis.stopReplacement),true);assert.equal(await f.e.replaceLiveStop(f.p,102),false);assert.equal(await f.e.closeLiveFraction(f.p,.5),false);assert.equal(f.posts.length,0);
});
test('preparation rejects non-improving, wrong trigger and out-of-filter prices BEFORE cancel',async()=>{
  for(const price of [89,110,1001]){const f=fixture();await assert.rejects(f.controller.prepare(f.p,price,'TRAILING'),{code:'INVALID_STOP_IMPROVEMENT'});assert.equal(f.cancels.length,0);assert.equal(f.orders.length,1);}
});
test('audit logging failure cannot abandon the gap after cancelling STOP',async()=>{
  const f=fixture({rejectStop:true});f.controller.events={add:async()=>{throw Error('audit offline');}};
  await f.replace();assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.posts.length,2);
});
test('safety transport uses current algo API identity and one POST on deterministic rejection',async()=>{
  const Binance=service('binance'),calls=[],b=new Binance({},null),p={id:7,symbol:'BNBUSDT',mode:'LIVE'};
  resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};
  b.get=async()=>({futuresOrder:async params=>{calls.push(params);throw Object.assign(Error('trigger'),{code:-2021});},futuresCancelOrder:async params=>{calls.push(params);return {code:200};},futuresGetAlgoOrder:async({clientAlgoId})=>({algoId:'1',clientAlgoId,symbol:p.symbol,orderType:'STOP_MARKET',algoStatus:'NEW',triggerPrice:'101',closePosition:true,workingType:'MARK_PRICE',side:'SELL'})});
  await assert.rejects(b.safetyWrite({symbol:p.symbol,newClientOrderId:'BOTV3_7_SL_REPLACE_one',type:'STOP_MARKET',closePosition:true,positionSide:'BOTH',side:'SELL',workingType:'MARK_PRICE',stopPrice:'101'},p,'SL'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-2021});
  assert.equal(calls.length,1);assert.equal(calls[0].clientAlgoId,'BOTV3_7_SL_REPLACE_one');
  await b.safetyCancel({symbol:p.symbol,clientOrderId:'BOTV3_7_SL_old',algo:true},p);assert.equal(calls[1].clientAlgoId,'BOTV3_7_SL_old');
  const order=await b.safetyLookup(p.symbol,'BOTV3_7_SL_REPLACE_one',true);assert.equal(order.status,'NEW');assert.equal(order.stopPrice,'101');
});
test('resolution window stays bounded and never posts when the identity remains absent',async()=>{
  const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');const controller=new StopReplacement(f.e),started=Date.now();
  const result=await controller.resolve(f.p,'absent',true,()=>false);assert.equal(result.remote,null);assert.equal(result.attempts,3);assert.ok(Date.now()-started>=2900);assert.ok(Date.now()-started<4500);assert.equal(f.posts.length,0);
});
test('recovery failure on one position does not prevent reconciliation of others',async()=>{
  const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});
  f.e.reconciling=true;const errors=await f.e.recoverStopReplacements();assert.equal(errors.length,1);assert.equal(errors[0].code,'SAFETY_CLOSE_FAILED');assert.equal(f.posts.length,2);
  assert.equal(f.events.filter(e=>e[0]==='UNPROTECTED_CLOSE_FAILED').length,1);
});
test('restart observes flat without claiming an emergency fill before accounting proves it',async()=>{
  const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});
  const read=f.b.safetyRead;f.b.safetyRead=async(method,args)=>method==='futuresPositionRisk'?[]:read(method,args);
  await f.controller.recover(f.p);assert.equal(f.p.thesis.stopReplacement.state,'EXCHANGE_FLAT_ACCOUNTING_PENDING');assert.equal(f.p.thesis.stopReplacement.closeFillConfirmed,false);assert.equal(f.p.status,'RECONCILING');assert.equal(f.posts.length,2);
  assert.equal(f.p.closeReason,'SAFETY_CLOSE_STOP_REPLACE');
  assert.equal(f.events.filter(e=>e[0]==='SAFETY_POSITION_CLOSED').length,0);
});
test('two partial callbacks cannot submit concurrent orders or repeat a confirmed partial',async()=>{
  const f=fixture();let posts=0,release;const gate=new Promise(r=>release=r);f.b.qQty=async(_s,q)=>String(q);
  f.e.order=async()=>{posts++;await gate;return {remote:{status:'FILLED',executedQty:'.5'}};};
  const first=f.e.closeLiveFraction(f.p,.5);await new Promise(r=>setImmediate(r));await assert.rejects(f.e.closeLiveFraction(f.p,.5),{code:'EXECUTION_LOCKED'});release();await first;
  assert.equal(await f.e.closeLiveFraction(f.p,.5),false);assert.equal(posts,1);assert.equal(f.p.remainingQuantity,.5);
});
