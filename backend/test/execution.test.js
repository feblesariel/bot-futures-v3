const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const Execution=service('execution');
const Engine=service('engine');
const {mergePolicy}=service('policy');
const events={async add(){}},telegram={async send(){}};
const CloseAll=service('close-all'),{Op}=require('sequelize');
const closeRequest={requestId:'11111111-1111-4111-8111-111111111111',mode:'PAPER',settlementAsset:'USDT'};
function closeFixture(positions,mode='PAPER',onClose=null){
 const bot=row({mode,settlementAsset:'USDT',state:'RUNNING'}),jobs=[],calls=[],queries=[];
 const execution=new Execution(noNetwork,events,telegram);
 resetModels({sequelize:{json:key=>key,where:(key,value)=>({key,value})},Event:{
  async findOne({where}){return jobs.find(j=>j.mode===where.mode&&where[Op.and].every(c=>j.metadata[c.key.split('.').at(-1)]===c.value))||null;},
  async create(values){
   const job=row({id:jobs.length+1,...values}),stored=structuredClone({id:job.id,...values});jobs.push(stored);
   // Model JSON change detection, with durable reads independent of mutations.
   job.update=async next=>{const changed=JSON.stringify(job.metadata)!==JSON.stringify(next.metadata);Object.assign(job,next);if(changed)Object.assign(stored,structuredClone(next));return job;};
   return job;
  }
 },Position:{async findAll(query){queries.push(query);return positions.filter(p=>query.where.status.includes(p.status));},async findByPk(id){return positions.find(p=>p.id===id);}},Order:{async findOne(){return null;}}});
 const engine={execution,manualPositionActions:0,tickBusy:new Set(),config:async()=>bot,setState:async state=>bot.update({state}),market:{books:new Map(positions.map(p=>[p.symbol,{'5m':[{close:100}]}])),fresh:()=>true},exits:{flush:async()=>{}},positionClosed:async()=>{},reconcileLive:async()=>{}};
 const close=async(p,...args)=>{assert.equal(bot.state,'PAUSED');assert.equal(execution.entriesPausedByCloseAll,true);calls.push({id:p.id,args});if(onClose)return onClose(p,...args);await p.update({status:'CLOSED'});};
 execution.closePaper=close;execution.closeLive=close;engine.closeAll=new CloseAll(engine);
 return {bot,jobs,calls,queries,engine,service:engine.closeAll};
}
const closePosition=(id,values={})=>row({id,mode:'PAPER',settlementAsset:'USDT',symbol:`TEST${id}USDT`,side:'LONG',strategy:'TREND_PULLBACK',managedByBot:true,status:'OPEN_PROTECTED',remainingQuantity:1,thesis:{},...values});

test('close-all snapshots only demonstrated own positions in active mode and settlement, and leaves entries paused',async()=>{
 const f=closeFixture([closePosition(1),closePosition(2,{managedByBot:false}),closePosition(3,{strategy:'IMPORTED'}),closePosition(4,{mode:'LIVE'}),closePosition(5,{settlementAsset:'USDC'}),closePosition(6,{managedByBot:null}),closePosition(7,{external:true})]);
 const result=await f.service.run(closeRequest);
 assert.deepEqual(f.calls.map(c=>c.id),[1]);assert.equal(result.state,'COMPLETED');assert.equal(f.bot.state,'PAUSED');assert.equal(f.queries[0].where.mode,'PAPER');assert.equal(f.queries[0].where.settlementAsset,'USDT');assert.equal(f.queries[0].where.managedByBot,true);
 assert.equal(f.engine.manualPositionActions,0);assert.equal(f.engine.execution.entriesPausedByCloseAll,false);
});
test('close-all blocks new entry immediately and START while draining an existing execution',async()=>{
 const positions=[closePosition(1)],f=closeFixture(positions);f.engine.execution.lock=true;
 const pending=f.service.run(closeRequest);
 assert.equal(f.service.busy,true);assert.equal(f.engine.execution.entriesPausedByCloseAll,true);
 const engine=Object.create(Engine.prototype);Object.assign(engine,{closeAll:f.service});
 await assert.rejects(engine.start(),{code:'ENGINE_BUSY'});
 await new Promise(resolve=>setTimeout(resolve,40));assert.equal(f.bot.state,'PAUSED');assert.equal(f.queries.length,0);assert.equal(f.calls.length,0);
 // An ENTRY already in flight finishes before the snapshot and is included.
 positions.push(closePosition(2));f.engine.market.books.set('TEST2USDT',{'5m':[{close:100}]});
 f.engine.execution.lock=false;
 await assert.rejects(f.engine.execution.open({}, {}, {}, 'PAPER', {}),{code:'REJECTED_ENTRY_GUARD'});
 await pending;assert.equal(f.bot.state,'PAUSED');assert.deepEqual(f.calls.map(call=>call.id),[1,2]);
});
test('LIVE close-all reuses actual manual MARKET reduce-only close with stable unique client identifier',async()=>{
 const p=closePosition(1,{mode:'LIVE'}),f=closeFixture([p],'LIVE');let exposed=true,orders=0;
 f.engine.execution.closeLive=Execution.prototype.closeLive;
 f.engine.execution.binance={assertTrading:async()=>{},positions:async()=>exposed?[{symbol:p.symbol,positionAmt:'1'}]:[],openOrders:async()=>[]};
 f.engine.execution.order=async(position,kind,params,unique)=>{orders++;assert.equal(position.id,1);assert.equal(kind,'CLOSE');assert.equal(params.type,'MARKET');assert.equal(params.reduceOnly,true);assert.equal(params.quantity,'1');assert.equal(unique,closeRequest.requestId);exposed=false;return {remote:{status:'FILLED'}};};
 f.engine.reconcileLive=async()=>p.update({status:'CLOSED'});
 const request={...closeRequest,mode:'LIVE',confirmLive:true};
 assert.equal((await f.service.run(request)).results[0].status,'CLOSED');
 await new CloseAll(f.engine).run(request);assert.equal(orders,1);
 const conflict=closeFixture([closePosition(8,{mode:'LIVE'})],'LIVE');conflict.engine.execution.closeLive=Execution.prototype.closeLive;
 conflict.engine.execution.binance={assertTrading:async()=>{},positions:async()=>[{symbol:'TEST8USDT',positionAmt:'2'}]};
 conflict.engine.execution.order=async()=>assert.fail('must never close external quantity');
 const blocked=await conflict.service.run(request);assert.equal(blocked.results[0].code,'LIVE_OWNERSHIP_CONFLICT');assert.equal(blocked.results[0].status,'ERROR');
});
test('partial close-all failure returns one result per symbol and never retries uncertain MARKET after reload or new request',async()=>{
 const positions=[closePosition(1,{mode:'LIVE'}),closePosition(2,{mode:'LIVE'}),closePosition(3,{mode:'LIVE'})];
 const f=closeFixture(positions,'LIVE',async p=>{assert.equal(f.jobs[0].metadata.results.find(r=>r.positionId===p.id).status,'RECONCILING');if(p.id===2)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});await p.update({status:'CLOSED'});});
 const request={...closeRequest,mode:'LIVE',confirmLive:true},result=await f.service.run(request);
 assert.deepEqual(result.results.map(r=>r.status),['CLOSED','RECONCILING','CLOSED']);assert.equal(result.state,'PARTIAL');assert.equal(f.bot.state,'PAUSED');
 const restored=new CloseAll(f.engine);await restored.get(request.requestId);await restored.run(request);
 await restored.run({...request,requestId:'22222222-2222-4222-8222-222222222222'});assert.deepEqual(f.calls.map(c=>c.id),[1,2,3]);
 await positions[1].update({status:'CLOSED'});const reconciled=await restored.get(request.requestId);
 assert.equal(reconciled.state,'COMPLETED');assert.deepEqual(reconciled.results.map(r=>r.status),['CLOSED','CLOSED','CLOSED']);assert.deepEqual(f.calls.map(c=>c.id),[1,2,3]);
});
test('interrupted durable close-all claim and prior CLOSE intent require reconciliation, never a new MARKET',async()=>{
 const p=closePosition(1,{mode:'LIVE',thesis:{closeAllAttempt:{state:'ATTEMPTING',requestId:closeRequest.requestId}}}),f=closeFixture([p,closePosition(2,{mode:'LIVE'})],'LIVE');
 resetModels({sequelize:{json:key=>key,where:(key,value)=>({key,value})},Event:{findOne:async()=>null,create:async v=>row(v)},Position:{findAll:async()=>[p,closePosition(2,{mode:'LIVE'})],findByPk:async id=>id===1?p:closePosition(2,{mode:'LIVE'})},Order:{findOne:async()=>({status:'SUBMITTING'})}});
 const result=await f.service.run({...closeRequest,mode:'LIVE',confirmLive:true});assert.deepEqual(result.results.map(r=>r.status),['RECONCILING','RECONCILING']);assert.equal(f.calls.length,0);
});
test('concurrent duplicate request shares the same operation and a different request cannot interfere',async()=>{
 const f=closeFixture([closePosition(1)]),first=f.service.run(closeRequest);
 assert.equal(f.service.run(closeRequest),first);assert.throws(()=>f.service.run({...closeRequest,requestId:'22222222-2222-4222-8222-222222222222'}),{code:'CLOSE_ALL_BUSY'});
 await first;assert.equal(f.calls.length,1);await f.service.run(closeRequest);assert.equal(f.calls.length,1);
});
test('empty snapshot closes nothing; wrong context and unconfirmed LIVE fail before pause or any close',async()=>{
 const f=closeFixture([]);assert.deepEqual((await f.service.run(closeRequest)).results,[]);assert.equal(f.calls.length,0);
 const live=closeFixture([closePosition(1,{mode:'LIVE'})],'LIVE');
 await assert.rejects(live.service.run(closeRequest),{code:'CONTEXT_CHANGED'});
 await assert.rejects(live.service.run({...closeRequest,mode:'LIVE'}),{code:'LIVE_CONFIRMATION_REQUIRED'});
 await assert.rejects(live.service.run({...closeRequest,mode:'LIVE',settlementAsset:'USDC',confirmLive:true}),{code:'CONTEXT_CHANGED'});
 assert.equal(live.calls.length,0);assert.equal(live.bot.state,'RUNNING');
});
test('decision guard is acquired before config await',async()=>{
  const engine=Object.create(Engine.prototype);let release,calls=0;
  engine.config=()=>{calls++;return new Promise(resolve=>{release=resolve;});};engine.decisionBusy=false;engine.market={lock:false};
  const first=engine.decide();await assert.rejects(engine.decide({symbol:'SECOND'}),{code:'DECISION_BUSY'});
  assert.equal(calls,1);release({state:'STOPPED'});await first;assert.equal(engine.decisionBusy,false);
});
test('concurrent entry paths cannot exceed configured max positions',async()=>{
  const positions=[];let release;
  const gate=new Promise(resolve=>{release=resolve;});
  resetModels({Position:{async count({where}){await gate;return positions.filter(p=>!where.symbol || where.symbol===p.symbol).length;},async create(values){const p=row({id:positions.length+1,...values});positions.push(p);return p;}},Configuration:{async findOne(){return {paperGeneration:1};}}});
  const execution=new Execution(noNetwork,events,telegram);
  execution.openPaper=async p=>p.update({status:'OPEN_PROTECTED'});
  const policy=mergePolicy({maxOpenPositions:1}),op={symbol:'FIRSTUSDT',settlementAsset:'USDT',direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104],funding:0},plan={quantity:1,notional:100,margin:100,leverage:1,riskUsd:2};
  const first=execution.open(op,plan,policy,'PAPER',{});
  await assert.rejects(execution.open({...op,symbol:'SECONDUSDT'},plan,policy,'PAPER',{}),{code:'EXECUTION_LOCKED'});
  release();await first;assert.equal(positions.length,1);
  await assert.rejects(execution.open({...op,symbol:'SECONDUSDT'},plan,policy,'PAPER',{}),{code:'REJECTED_MAX_POSITIONS'});
});
test('PAPER balance is read under transaction lock, inside accounting queue',async()=>{
  let balance=1000,lockedReads=0,id=0;
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(options){assert.equal(options.lock,'UPDATE');lockedReads++;return {mode:'PAPER',state:'RUNNING',paperBalance:balance,async update(next){balance=next.paperBalance;}};}},Order:{async create(v){return {id:++id,...v};}},Fill:{async create(){}}});
  const execution=new Execution(noNetwork,events,telegram),policy=mergePolicy({paperFeePct:.04}),plan={quantity:1,leverage:1},op={direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104]};
  await Promise.all([1,2].map(id=>execution.openPaper(row({id,symbol:'TEST'+id,settlementAsset:'USDT',thesis:{}}),op,plan,policy,{entry:100,slippagePct:0})));
  assert.equal(lockedReads,2);assert.ok(Math.abs(balance-999.92)<1e-9);
});
test('an uncertain persisted order is never POSTed again',async()=>{
  let sends=0;
  resetModels({Order:{async findOrCreate(){return [row({id:1}),false];}}});
  const execution=new Execution({async orderByClientId(){return null;},async submit(){sends++;}},events,telegram);
  await assert.rejects(execution.order({id:7,symbol:'TESTUSDT',quantity:1},'ENTRY',{side:'BUY',quantity:1}),{code:'ORDER_UNCERTAIN'});assert.equal(sends,0);
});
test('confirmed order can be recovered repeatedly with the same client id',async()=>{
  const ids=[];let sends=0;
  resetModels({Order:{async findOrCreate(){return [row({id:1}),false];}}});
  const remote={orderId:1,status:'FILLED',executedQty:1,avgPrice:100},execution=new Execution({async orderByClientId(symbol,id){ids.push(id);return remote;},async poll(){return remote;},async submit(){sends++;}},events,telegram);
  for(let i=0;i<2;i++)await execution.order({id:7,symbol:'TESTUSDT',quantity:1},'ENTRY',{side:'BUY',quantity:1});
  assert.equal(sends,0);assert.deepEqual(ids,['BOTV3_7_ENTRY','BOTV3_7_ENTRY']);
});
test('ownership guard rejects external PAPER close before persistence',async()=>{
  resetModels();const execution=new Execution(noNetwork,events,telegram);
  await assert.rejects(execution.closePaper({id:4,mode:'PAPER',managedByBot:false,strategy:'IMPORTED'},100),{code:'IMPORTED_READ_ONLY'});
});
test('STOP received before PAPER fill prevents all financial mutations',async()=>{
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(){return {mode:'PAPER',state:'STOPPED'};}}});
  const execution=new Execution(noNetwork,events,telegram);
  await assert.rejects(execution.openPaper(row({id:1,symbol:'TEST',thesis:{}}),{direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104]},{quantity:1,leverage:1},mergePolicy(),{entry:100,slippagePct:0}),{code:'REJECTED_ENTRY_GUARD'});
});
test('a queued PAPER mutation is rejected if database ownership is lost',async()=>{
  const config=require('../src/config');let release,transactions=0;
  const gate=new Promise(resolve=>{release=resolve;});
  resetModels({sequelize:{transaction:async work=>{transactions++;return work({LOCK:{UPDATE:'UPDATE'}});}}});
  const execution=new Execution(noNetwork,events,telegram);execution.paperAccountingQueue=gate;
  config.databaseLeaseReady=true;
  const queued=execution.paperTransaction(async()=>assert.fail('must not mutate after lease loss'));
  config.databaseLeaseReady=false;release();
  try {await assert.rejects(queued,{code:'DATABASE_LEASE_LOST'});assert.equal(transactions,0);}
  finally {config.databaseLeaseReady=true;}
});
