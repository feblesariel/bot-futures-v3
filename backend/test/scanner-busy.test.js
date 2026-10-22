const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers');
const Engine=service('engine'),turn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('concurrent scans share one task and release busy after successful completion',async()=>{
  const e=Object.create(Engine.prototype),gate=deferred();let calls=0;
  e.performScan=async()=>{calls++;e.scanActivity='MARKETS';await gate.promise;return {analyzed:150};};
  const first=e.scan(),second=e.scan();assert.equal(calls,1);assert.ok(e.scanPromise);
  gate.resolve();assert.deepEqual(await first,await second);assert.equal(e.scanPromise,null);assert.equal(e.scanActivity,null);
  await e.scan();assert.equal(calls,2);
});

test('a rejected scan releases busy and a subsequent scan can succeed',async()=>{
  const e=Object.create(Engine.prototype),failure=Error('isolated public REST failure');
  e.performScan=async()=>{e.scanActivity='MARKETS';throw failure;};
  await assert.rejects(e.scan(),error=>error===failure);assert.equal(e.scanPromise,null);assert.equal(e.scanActivity,null);
  e.performScan=async()=>({analyzed:100});assert.deepEqual(await e.scan(),{analyzed:100});
});

test('a failing scan retains ownership until all its workers finish, then reports the original failure',async()=>{
  const e=Object.create(Engine.prototype),gate=deferred(),p=currentPolicy(),failure=Object.assign(Error('isolated deadlock'),{code:'ER_LOCK_DEADLOCK'});
  const rows=['BADUSDT','SLOWUSDT'].map(symbol=>({symbol,eligible:true,quoteVolume:1e8,spreadPct:.01,funding:0}));
  const features=require('../test-support/scalping-fixture').frames();let hydrating=0,settled=false,failures=0;
  resetModels({Position:{findAll:async()=>[]},MarketSnapshot:{create:async()=>{}}});
  Object.assign(e,{config:async()=>({mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',paperGeneration:1,policy:p}),
    binance:{},universe:{total:2,rows,refresh:async()=>rows},features:new Map(),regimes:new Map(),watchRows:[],watchResidence:new Map(),
    market:{active:false,hydrate:async symbol=>{hydrating++;if(symbol==='BADUSDT')throw failure;await gate.promise;},features:()=>features},
    strategies:{preview:()=>({selections:[],proximity:0})},scanner:{priority:()=>({watchPriorityScore:1})},journal:async()=>{},
    events:{add:async()=>{}},fail:async()=>{failures++;}});
  const first=e.scan().then(()=>assert.fail('scan must reject'),error=>{settled=true;return error;});
  try{
    for(let i=0;i<5;i++)await turn();
    assert.equal(hydrating,2);assert.equal(settled,false,'one failed worker must not release the other active worker');
    assert.ok(e.scanPromise);const concurrent=e.scan().catch(error=>error);
    gate.resolve();assert.equal(await first,failure);assert.equal(await concurrent,failure);assert.equal(hydrating,2);
  }finally{gate.resolve();await first;}
  assert.equal(failures,1);assert.equal(e.scanPromise,null);assert.equal(e.scanActivity,null);
  e.market.hydrate=async()=>{};const recovered=await e.scan();assert.equal(recovered.analyzed,2);assert.equal(e.scanPromise,null);
});
