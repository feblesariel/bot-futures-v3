const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const ExitManager=service('exit'),Execution=service('execution');
const {mergePolicy}=service('policy');
const events={async add(){}},telegram={async send(){}};
function setup(rules={}) {
  const policy=mergePolicy({paperFeePct:.04,strategyPolicies:{MEAN_REVERSION:rules}}),calls=[];
  const p=row({id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',strategy:'MEAN_REVERSION',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:110,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(0),policySnapshot:policy,thesis:{},exitState:{}});
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(){return {mode:'PAPER'};}},Position:{async findAll(){return p.status==='OPEN_PROTECTED'?[p]:[];},async findByPk(){return p;}},Order:{async update(){}}});
  const execution=new Execution(noNetwork,events,telegram);
  execution.closePaper=async(position,price,reason,fraction)=>{calls.push({price,reason,fraction});position.remainingQuantity*=1-fraction;position.partialTaken ||= fraction<1;position.status=position.remainingQuantity>0?'OPEN_PROTECTED':'CLOSED';};
  const manager=new ExitManager(execution,events);
  return {manager,p,calls};
}
test('production PAPER partial runs once, BE includes fees and MFE keeps initial quantity',async()=>{
  const {manager,p,calls}=setup({trailingAtR:0,timeStopHours:0});
  await manager.onPrice(p.symbol,102,1000);
  assert.equal(calls.length,1);assert.equal(calls[0].fraction,.5);assert.equal(p.remainingQuantity,5);assert.equal(p.quantity,10);assert.equal(p.currentStop,100.08);
  await manager.onPrice(p.symbol,103,2000);
  assert.equal(calls.length,1);assert.equal(p.mfe,30);assert.equal(p.plannedRiskUsd,0);
});
test('production trailing never widens stop and SWING requires current structure',async()=>{
  const {manager,p}=setup({partialAtR:0,breakEvenAtR:0,trailingAtR:1,trailingAtr:2,timeStopHours:0});
  await manager.onPrice(p.symbol,104,1000,{'15m':{atr:1}});
  assert.equal(p.currentStop,102);
  assert.equal(await manager.updatePaperStop(p,101,'ATR_TRAILING'),false);
  assert.equal(manager.trailingPrice(p,{trailingMode:'SWING'},104,100,2,null),102);
  assert.equal(manager.trailingPrice(p,{trailingMode:'SWING'},104,100,2,{'15m':{atr:1,recentLow:103}}),102.75);
});
test('hard target takes precedence over partial/BE/trailing on the same price event',async()=>{
  const {manager,p,calls}=setup();p.targetPrice=104;
  await manager.onPrice(p.symbol,104,1000,{'15m':{atr:1}});
  assert.deepEqual(calls,[{price:104,reason:'TAKE_PROFIT',fraction:1}]);assert.equal(p.currentStop,98);
});
test('production time stop closes only after expiry with less than 0.25R',async()=>{
  const {manager,p,calls}=setup({partialAtR:0,breakEvenAtR:0,trailingAtR:0,timeStopHours:1});
  await manager.onPrice(p.symbol,100.6,3600001);assert.equal(calls.length,0);
  await manager.onPrice(p.symbol,100.2,3600002);assert.equal(calls[0].reason,'TIME_STOP');
});
test('actual PAPER partial and final close preserve historical snapshot and realize each fee once',async()=>{
  const policy=mergePolicy({paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});let balance=1000,id=0;
  const initial={quantity:10,entryPrice:100,notional:1000,margin:500,leverage:2,riskUsd:20,source:'CONFIRMED_PAPER_FILL'};
  const p=row({id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,strategy:'MEAN_REVERSION',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,quantity:10,remainingQuantity:10,notional:1000,margin:500,leverage:2,plannedRiskUsd:20,initialRiskUsd:20,fees:0,netPnl:0,grossPnl:0,exitState:{},policySnapshot:policy,thesis:{initialExecution:initial}});
  const fills=[];
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne({lock}){assert.equal(lock,'UPDATE');return {paperBalance:balance,async update(v){balance=v.paperBalance;}};}},Position:{async findByPk(){return p;}},Order:{async create(v){return {id:++id,...v};},async update(){}},Fill:{async create(v){fills.push(v);}}});
  const execution=new Execution(noNetwork,events,telegram);
  await execution.closePaper(p,102,'PARTIAL_TAKE_PROFIT',.5);
  assert.equal(p.remainingQuantity,5);assert.equal(p.quantity,10);assert.equal(p.notional,500);assert.equal(p.margin,250);assert.equal(p.plannedRiskUsd,10);
  await execution.closePaper(p,104,'TAKE_PROFIT');
  assert.equal(p.remainingQuantity,0);assert.equal(p.notional,0);assert.equal(p.margin,0);assert.deepEqual(p.thesis.initialExecution,initial);
  assert.equal(fills.length,2);assert.ok(Math.abs(p.netPnl-29.588)<1e-9);assert.ok(Math.abs(balance-1029.588)<1e-9);
  assert.equal(p.exitState.executionCosts.length,2);assert.equal(p.exitState.executionCosts[1].orderId,2);
  assert.equal(await execution.closePaper(p,104,'TAKE_PROFIT'),false);assert.equal(fills.length,2);
});
test('funding and queued manual close re-read position under lock and preserve both cash events',async()=>{
  const policy=mergePolicy({paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});let balance=1000,release;
  const stored={id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,strategy:'MEAN_REVERSION',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,quantity:10,remainingQuantity:10,notional:1000,margin:1000,plannedRiskUsd:20,initialRiskUsd:20,fees:0,netPnl:0,grossPnl:0,funding:0,fundingState:{nextFundingTime:1,rate:.001,intervalHours:1},policySnapshot:policy,thesis:{},exitState:{}};
  const read=()=>({...stored,async update(v){Object.assign(stored,v);Object.assign(this,v);return this;}});
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne({lock}){assert.equal(lock,'UPDATE');return {paperBalance:balance,async update(v){balance=v.paperBalance;}};}},Position:{async findByPk(id,options){if(options)assert.equal(options.lock,'UPDATE');return read();}},Order:{async create(v){return {id:1,...v};},async update(){}},Fill:{async create(){}}});
  const execution=new Execution(noNetwork,events,telegram),manager=new ExitManager(execution,events);
  execution.paperAccountingQueue=new Promise(resolve=>{release=resolve;});
  const funding=manager.applyFunding(read(),100,2),closing=execution.closePaper(read(),100,'MANUAL');release();
  await Promise.all([funding,closing]);
  assert.equal(stored.funding,-1);assert.ok(Math.abs(stored.netPnl+1.4)<1e-9);assert.ok(Math.abs(balance-998.6)<1e-9);assert.equal(stored.remainingQuantity,0);
});
test('shutdown checkpoint preserves a partial and stop adjustment made after the observed price', async () => {
  const { manager, p } = setup({ trailingAtR: 0, timeStopHours: 0 });
  await manager.onPrice(p.symbol, 102, 1000);
  const stop = p.currentStop, updates = structuredClone(p.exitState.stopUpdates);
  await manager.flushAll();
  assert.equal(p.currentStop, stop); assert.equal(p.partialTaken, true);
  assert.deepEqual(p.exitState.stopUpdates, updates);
  assert.equal(p.exitState.lastObservedPrice, 102);
});
