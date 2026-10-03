const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const Binance=service('binance');
const Engine=service('engine');
const Execution=service('execution');
const {exchangeQuantity}=service('portfolio');
const {resolveEntry}=service('order-resolution');

const base={remote:null,localStatus:'SUBMITTING',binanceCode:null,allOrders:[],allTrades:[],openOwnedOrders:[],flat:true,ageMs:30000,attempts:1};
const state=change=>resolveEntry({...base,...change}).state;

test('LITUSDT step 0.1 serializes the incident quantity as 2.3, never a floating-point tail',()=>{
  assert.equal(exchangeQuantity(2.3000000000000003,'0.1'),2.3);
  assert.equal(String(exchangeQuantity(2.3000000000000003,'0.1')),'2.3');
  assert.equal(exchangeQuantity(2.39,'0.1'),2.3);
});

test('flat current position alone never proves the history of a missing order',()=>{
  assert.equal(state({ageMs:30000}),'ORDER_NOT_FOUND_PENDING');
  assert.equal(state({ageMs:180000,attempts:6}),'ORDER_NOT_FOUND_PENDING');
  assert.equal(state({ageMs:600000,attempts:20}),'MANUAL_REVIEW_REQUIRED');
  assert.equal(state({flat:false}),'EXPOSURE_PRESENT');
});

test('later lookup resolves a timeout as FILLED, NEW, CANCELED or REJECTED without another POST',()=>{
  assert.equal(state({remote:{status:'FILLED',executedQty:'2.3'}}),'FILL_REQUIRES_TRADES');
  assert.equal(state({remote:{status:'NEW',executedQty:'0'}}),'ORDER_ACTIVE_OR_UNKNOWN');
  for(const status of ['CANCELED','REJECTED','EXPIRED'])assert.equal(state({remote:{status,executedQty:'0'}}),'NO_FILL_CONFIRMED');
  assert.equal(state({remote:{status:'PARTIALLY_FILLED',executedQty:'0.5'}}),'FILL_REQUIRES_TRADES');
});

test('no-fill from a missing order needs explicit -1111 rejection, two audits and complete flat history',()=>{
  const evidence={localStatus:'REJECTED',binanceCode:-1111,ageMs:61000,attempts:2};
  assert.equal(state(evidence),'NO_FILL_CONFIRMED');
  assert.equal(state({...evidence,attempts:1}),'ORDER_NOT_FOUND_PENDING');
  assert.equal(state({...evidence,ageMs:10000}),'ORDER_NOT_FOUND_PENDING');
  assert.equal(state({...evidence,allTrades:[{id:99}]}),'HISTORY_INCOMPLETE');
  assert.equal(state({...evidence,allOrders:new Array(1000)}),'HISTORY_INCOMPLETE');
  assert.equal(state({...evidence,openOwnedOrders:[{clientOrderId:'BOTV3_1_ENTRY'}]}),'HISTORY_INCOMPLETE');
});

test('terminal remote order with contradictory trade evidence remains unresolved',()=>{
  assert.equal(state({remote:{status:'CANCELED',executedQty:'0'},allTrades:[{id:7}]}),'ORDER_ACTIVE_OR_UNKNOWN');
});

function transport({postResult,lookups=[]}={}){
  const events=[],posts=[];let reads=0;
  resetModels({Order:{findOne:async()=>({id:1,status:'SUBMITTING'})}});
  const b=new Binance({}, {add:async(...args)=>events.push(args)});
  b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};b.qQty=async()=> '2.3';
  b.orderByClientId=async()=>lookups[reads++]||null;
  b.get=async()=>({futuresOrder:async params=>{posts.push(params);if(postResult instanceof Error)throw postResult;return postResult;}});
  return {b,events,posts,params:{symbol:'LITUSDT',type:'MARKET',side:'SELL',quantity:'2.3000000000000003',newClientOrderId:'BOTV3_1_ENTRY'},context:{id:1,mode:'LIVE',symbol:'LITUSDT',managedByBot:true}};
}

test('normal POST is sent once with canonical quantity and confirmed FILLED response',async()=>{
  const f=transport({postResult:{symbol:'LITUSDT',orderId:123,clientOrderId:'BOTV3_1_ENTRY',status:'FILLED',executedQty:'2.3',avgPrice:'3.95'}});
  const result=await f.b.submit(f.params,f.context);assert.equal(result.status,'FILLED');assert.equal(f.posts.length,1);assert.equal(f.posts[0].quantity,'2.3');
  assert.equal(f.events[0][3].quantity,'2.3');assert.equal(f.events.at(-1)[3].responseStatus,'FILLED');
});

test('timeout followed by lookup FILLED returns the original order after one POST',async()=>{
  const found={orderId:'123',clientOrderId:'BOTV3_1_ENTRY',status:'FILLED',executedQty:'2.3'};
  const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'}),lookups:[null,found]});
  const result=await f.b.submit(f.params,f.context);assert.equal(result.orderId,'123');assert.equal(f.posts.length,1);
});

test('timeout followed by lookup NEW preserves the accepted order without a second POST',async()=>{
  const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'}),lookups:[null,{orderId:'124',clientOrderId:'BOTV3_1_ENTRY',status:'NEW',executedQty:'0'}]});
  const result=await f.b.submit(f.params,f.context);assert.equal(result.status,'NEW');assert.equal(f.posts.length,1);
});

test('Binance -1111 is retained as definitive rejection with no order ID and no duplicate POST',async()=>{
  const f=transport({postResult:Object.assign(Error('Precision is over maximum'),{code:-1111})});
  await assert.rejects(f.b.submit(f.params,f.context),{code:'BINANCE_ORDER_REJECTED',binanceCode:-1111});
  assert.equal(f.posts.length,1);assert.equal(f.events.at(-1)[3].errorCode,'-1111');assert.equal(f.events.at(-1)[3].responseStatus,'REJECTED');
});

test('unknown timeout remains uncertain without inventing a rejection or resending ENTRY',async()=>{
  const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'})});
  await assert.rejects(f.b.submit(f.params,f.context),{code:'ORDER_UNCERTAIN'});
  assert.equal(f.posts.length,1);
});

test('failed post-timeout lookups retain original POST uncertainty and never resend',async()=>{
  const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'})});let reads=0;
  f.b.orderByClientId=async()=>{if(reads++===0)return null;throw Object.assign(Error('read connection reset'),{code:'ECONNRESET'});};
  await assert.rejects(f.b.submit(f.params,f.context),{code:'ORDER_UNCERTAIN',binanceCode:'ETIMEDOUT'});
  assert.equal(f.posts.length,1);assert.equal(reads,4);assert.equal(f.events.at(-1)[3].errorCode,'ETIMEDOUT');
});

test('accepted ENTRY persists Binance order ID before fill polling can time out',async()=>{
  const local=row({id:1,status:'SUBMITTING',clientOrderId:'BOTV3_1_ENTRY'});
  resetModels({Order:{findOrCreate:async()=>[local,true]}});
  let posts=0;
  const e=new Execution({orderByClientId:async()=>null,submit:async()=>{posts++;return {orderId:123,status:'NEW',executedQty:'0'};},poll:async()=>{throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});}});
  await assert.rejects(e.order({id:1,symbol:'LITUSDT',quantity:2.3},'ENTRY',{type:'MARKET',side:'SELL',quantity:'2.3'}),{code:'ORDER_UNCERTAIN'});
  assert.equal(posts,1);assert.equal(local.exchangeOrderId,'123');assert.equal(local.status,'NEW');
});

test('definite Binance rejection persists a terminal local intent',async()=>{
  const local=row({id:1,status:'SUBMITTING',clientOrderId:'BOTV3_1_ENTRY'});
  resetModels({Order:{findOrCreate:async()=>[local,true]}});
  const e=new Execution({orderByClientId:async()=>null,submit:async()=>{throw Object.assign(Error('precision'),{code:'BINANCE_ORDER_REJECTED'});}});
  await assert.rejects(e.order({id:1,symbol:'LITUSDT',quantity:2.3},'ENTRY',{type:'MARKET',side:'SELL',quantity:'2.3'}),{code:'BINANCE_ORDER_REJECTED'});
  assert.equal(local.status,'REJECTED');assert.equal(local.filledQuantity,0);
});

test('concurrent reconciliation callers share one pass so an older callback cannot overwrite a resolved state',async()=>{
  const e=Object.create(Engine.prototype);let calls=0,release;
  const gate=new Promise(resolve=>{release=resolve;});e.reconcileLiveOnce=async()=>{calls++;await gate;return 'RESOLVED';};
  const first=e.reconcileLive(),second=e.reconcileLive();assert.equal(calls,1);release();
  assert.deepEqual(await Promise.all([first,second]),['RESOLVED','RESOLVED']);assert.equal(e.liveReconciliationPromise,null);
});

test('backend START preflight refuses MANUAL_REVIEW_REQUIRED even when Binance is flat',async()=>{
  const cfg=require('../src/config'),old=cfg.liveEnabled;cfg.liveEnabled=true;
  try{
    resetModels({Position:{count:async()=>1,findAll:async()=>[{managedByBot:true,status:'MANUAL_REVIEW_REQUIRED'}]},Order:{findAll:async()=>[]}});
    const e=Object.create(Engine.prototype);e.execution={};e.liveReadiness=async()=>({ready:true,checks:[]});e.reconcileLive=async()=>{};
    await assert.rejects(e.livePreflight(true,{marginMode:'ISOLATED'}),{code:'LIVE_RECONCILIATION_REQUIRED'});
  }finally{cfg.liveEnabled=old;}
});
