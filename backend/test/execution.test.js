const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const Execution=service('execution');
const Engine=service('engine');
const {mergePolicy}=service('policy');
const events={async add(){}},telegram={async send(){}};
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
  const execution=new Execution(noNetwork,events,telegram),policy=mergePolicy(),plan={quantity:1,leverage:1},op={direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104]};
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
