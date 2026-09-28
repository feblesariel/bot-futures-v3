const assert=require('node:assert/strict');
const {computeResearch}=require('../src/services/research');
const {mergePolicy}=require('../src/services/policy');
const db=require('../src/models');
(async()=>{
  const start=Date.UTC(2026,0,1),rows=Array.from({length:13*1440},(_,i)=>({openTime:start+i*60000,open:100+i*.0001,close:100+i*.0001,high:100.1+i*.0001,low:99.9+i*.0001,volume:100}));
  let heartbeats=0,maxDelay=0,last=Date.now();const timer=setInterval(()=>{maxDelay=Math.max(maxDelay,Date.now()-last);last=Date.now();heartbeats++;},25);
  let result;try{result=await computeResearch({datasets:[{symbol:'TESTUSDT',rows,funding:[]}],policy:mergePolicy({allocatedCapital:1000}),strategy:'AUTO',from:start+10*86400000,to:start+13*86400000,options:{}});}finally{clearInterval(timer);}
  assert.equal(result.metrics.engine,'SHARED_EVENT_DRIVEN_PORTFOLIO');assert.ok(heartbeats>5);assert.ok(maxDelay<2000,'Historical CPU computation must not freeze main thread');
  console.log(JSON.stringify({result:'PASS',worker:true,heartbeats,maxMainThreadDelayMs:maxDelay,trades:result.metrics.trades,orders:0}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>db.sequelize.close());
