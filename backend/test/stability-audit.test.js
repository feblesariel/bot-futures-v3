const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels}=require('./helpers'),{Op}=require('sequelize');
const {FirstMinutes,observe,schedules}=service('first-minutes'),Telemetry=service('prospective-telemetry');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const start=Date.UTC(2026,9,17),position=id=>({id,mode:'PAPER',settlementAsset:'USDT',paperGeneration:1,symbol:'TESTUSDT',strategy:'BREAKOUT',side:'LONG',status:'CLOSED',
  entryPrice:100,stopPrice:98,closedAt:new Date(start+1000),thesis:{entryFilledAt:new Date(start).toISOString(),strategyEntryEvidence:{stage:'ACCEPTANCE_CONFIRMED'}}});
test('latest JSON record uses exactly MAX with the original predicate then PK; failure never falls back',async()=>{
  const where={mode:'LIVE',[Op.and]:{json:true}},seen=[],proof={proposal:{payload:'x'.repeat(350000)}};
  const model={max:async(field,opts)=>{seen.push([field,opts]);return 81;},findByPk:async(id,opts)=>{seen.push([id,opts]);return proof;}};
  assert.equal(await service('latest-record')(model,where,{attributes:['proposal']}),proof);
  assert.equal(seen[0][1].where,where);assert.equal(seen[0][1].order,undefined);assert.equal(seen[1][0],81);
  model.max=async()=>null;model.findByPk=()=>assert.fail('no PK on empty aggregate');assert.equal(await service('latest-record')(model,where),null);
  model.max=async()=>{throw Object.assign(Error('sort memory'),{code:'ER_OUT_OF_SORTMEMORY'});};
  await assert.rejects(service('latest-record')(model,where),{code:'ER_OUT_OF_SORTMEMORY'});
});
test('overview active list never sorts JSON predicates in MySQL and retains detectedAt/id ordering',async()=>{
  const records=[{id:1,status:'WATCHING',detectedAt:new Date(start),decisionHistory:{large:'x'.repeat(350000)}},{id:2,status:'DETECTED',detectedAt:new Date(start+1000)},{id:3,status:'READY',detectedAt:new Date(start+1000)}],queries=[];
  resetModels({Opportunity:{findAll:async q=>{queries.push(q);return q.attributes?records.map(({id,detectedAt})=>({id,detectedAt})):records;}}});
  const result=await service('decision-view').activeDecisions({mode:'PAPER',settlementAsset:'USDT',paperGeneration:1,accountingPeriod:{generation:1}});
  assert.deepEqual(result.rows.map(r=>r.id),[3,2,1]);assert.deepEqual(queries[0].attributes,['id','detectedAt']);assert.equal(queries[0].order,undefined);assert.equal(queries[1].order,undefined);
});
test('First Minutes does one historical pass then queries only changed rows, including older ids filled late',async()=>{
  let now=start+100000,calls=[],written=0,current=[position(100)];
  const worker=new FirstMinutes({Position:{findAll:async q=>{calls.push(q);return current;}},TelemetrySnapshot:{bulkCreate:async()=>written++}},()=>assert.fail('recovery must not invent observations'),{now:()=>now});
  await worker.reconcile();assert.equal(written,1);assert.equal(calls[0].where.updatedAt,undefined);
  assert.ok(Array.isArray(calls[0].attributes));assert.equal(calls[0].attributes.includes('policySnapshot'),false);
  now+=30001;current=[position(2)];await worker.reconcile();assert.equal(written,2);
  assert.equal(calls[1].where.id[Op.gt],0);assert.equal(calls[1].where.updatedAt[Op.gte].getTime(),start+99000);
  now+=30001;await worker.reconcile();assert.equal(written,2,'unchanged scheduled id is not written again');
});
test('First Minutes changes scope without reusing the old scan watermark',async()=>{
  let now=start,mode='PAPER',queries=[];
  const worker=new FirstMinutes({Position:{findAll:async q=>{queries.push(q);return[];}}},()=>({}),{now:()=>now,context:async()=>({mode,settlementAsset:'USDT',paperGeneration:1,accountingPeriod:{generation:1}})});
  await worker.reconcile();now+=30001;mode='LIVE';await worker.reconcile();assert.equal(queries[1].where.mode,'LIVE');assert.equal(queries[1].where.updatedAt,undefined);
});
test('First Minutes paginates the entire initial pass without restarting at zero between pages',async()=>{
  let now=start,queries=[];const records=Array.from({length:100},(_,i)=>position(i+1));
  const worker=new FirstMinutes({Position:{findAll:async q=>{queries.push(q);return queries.length===1?records:[];}},TelemetrySnapshot:{bulkCreate:async()=>{}}},()=>({}),{now:()=>now});
  await worker.reconcile();await worker.reconcile();assert.equal(queries[1].where.id[Op.gt],100);assert.equal(queries[1].where.updatedAt,undefined);
});
test('closed or missed First Minutes schedules do not read market/shadow at all',async()=>{
  let now=start+16000;const p=position(1),pending={...schedules(p)[0],id:1},updates=[];
  const worker=new FirstMinutes({Position:{findAll:async q=>Array.isArray(q.where.id)?[p]:[]},TelemetrySnapshot:{findAll:async()=>[pending],update:async v=>updates.push(v)}},()=>assert.fail('closed position should not compute shadow snapshot'),{now:()=>now});
  worker.restartedAt=start;await worker.tick();assert.equal(updates[0].status,'MISSING');assert.equal(updates[0].evidence.missingReason,'POSITION_ALREADY_CLOSED');
});
test('First Minutes recognizes the actual applied BE flag without manufacturing an application',()=>{
  const p={...position(1),closedAt:null,exitState:{breakEven:{applied:true}}},schedule=schedules(p)[0],now=start+15000;
  const result=observe(p,schedule,{now,restartedAt:start,contract:{price:101,eventTime:now,receivedAt:now}});
  assert.equal(result.status,'RECORDED');assert.equal(result.evidence.breakEvenApplied,true);
  p.exitState={breakEven:{eligible:true}};assert.equal(observe(p,schedule,{now}).evidence.breakEvenApplied,false);
});
test('an entry without a confirmed fill timestamp cannot poison the First Minutes dedup cache',()=>{
  const worker=new FirstMinutes({},()=>({})),p={...position(1),thesis:{}};worker.enqueue(p);assert.equal(worker.queue.size,0);
  p.thesis.entryFilledAt=new Date(start).toISOString();worker.enqueue(p);assert.equal(worker.queue.size,1);
});
test('First Minutes queue is bounded and DB failure backs off rather than retrying 32 writes every second',async()=>{
  let now=start,writes=0;
  const worker=new FirstMinutes({Position:{findAll:async()=>[]},TelemetrySnapshot:{bulkCreate:async()=>{writes++;throw Error('DB down');},findAll:async()=>[]}},()=>({}),{now:()=>now});
  for(let i=0;i<300;i++)worker.enqueue(position(i));assert.equal(worker.queue.size,256);assert.equal(worker.dropped,44);
  await worker.tick();assert.equal(writes,1);for(let i=1;i<30;i++){now=start+i*1000;await worker.tick();}assert.equal(writes,1);now=start+30000;await worker.tick();assert.equal(writes,2);
});
test('Shadow persistence failure backs off, drops explicitly and never feeds decisions or retries old prices',async()=>{
  let now=start,writes=0,snapshots=0;
  const t=new Telemetry({TelemetrySnapshot:{bulkCreate:async()=>{writes++;throw Error('unavailable');}}},{snapshot:()=>{snapshots++;return {coverage:'PARTIAL'};}},{now:()=>now});
  const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},id:'episode',symbol:'TESTUSDT'};t.milestone(op,'DETECTED');await t.flushing;assert.equal(writes,1);
  for(let i=0;i<100;i++)t.milestone({...op,id:i},'CONFIRMED');assert.equal(t.dropped,100);assert.equal(snapshots,1);
  now+=30000;t.milestone({...op,id:'later'},'DETECTED');await t.flushing;assert.equal(writes,2);
});
test('disabled Shadow does not compute snapshots or enqueue unavailable envelopes in MySQL',async()=>{
  const t=new Telemetry({TelemetrySnapshot:{bulkCreate:()=>assert.fail('disabled Shadow must not write')}},{enabled:false,snapshot:()=>assert.fail('disabled Shadow must not calculate')});
  t.milestone({id:'test',symbol:'TESTUSDT'},'ENTRY_FILL');assert.equal(t.queue.length,0);assert.equal(t.flushing,undefined);
});
test('delayed Shadow capture retains the real earlier milestone and exposes lag, never backdates prices',async()=>{
  const written=[],now=start+20000,t=new Telemetry({TelemetrySnapshot:{bulkCreate:async rows=>written.push(...rows)}},{snapshot:(_s,at)=>({priceObservedAt:at})},{now:()=>now});
  t.milestone({id:'lag',symbol:'TESTUSDT'},'RECLAIM',{at:start});await t.flushing;
  assert.equal(written[0].evidence.milestoneAt,start);assert.equal(written[0].evidence.captureLagMs,20000);
  assert.equal(written[0].observedAt.getTime(),now);assert.equal(written[0].evidence.priceObservedAt,now);
});
test('concurrent Learning cache misses share one bounded stats read and keep the LIVE measurement',async()=>{
  const Engine=service('engine'),e=Object.create(Engine.prototype);let reads=0,release;
  const gate=new Promise(r=>release=r),bot={mode:'LIVE',settlementAsset:'USDT',revision:5},policy=service('policy').mergePolicy();
  e.measurementContext=async()=>({...bot,accountingPeriod:{generation:4}});e.learning={stats:async(_min,p)=>{reads++;assert.equal(p.accountingPeriod.generation,4);await gate;return[];}};
  const pending=Array.from({length:25},()=>e.learningStatistics(bot,policy));await new Promise(r=>setImmediate(r));assert.equal(reads,1);release();await Promise.all(pending);await e.learningStatistics(bot,policy);assert.equal(reads,1);
});
test('Learning query projects scalars, scopes LIVE generation and excludes explicitly incomplete/technical outcomes',async()=>{
  let query;resetModels({Position:{findAll:async q=>{query=q;return [{id:1,thesis:{}},{id:2,thesis:{commissionAccounting:{status:'FILL_UNKNOWN'}}},{id:3,fundingState:{accountingStatus:'UNKNOWN'}},{id:4,closeReason:'POST_FILL_RISK'},{id:5,closeReason:'SAFETY_FLATTEN_POST_FILL_RISK'}];}}});
  const engine=new (service('learning'))(),rows=await engine.closedTrades({mode:'LIVE',settlementAsset:'USDT',accountingPeriod:{generation:3}}, {},['strategy','thesis']);
  assert.deepEqual(rows.map(p=>p.id),[1]);assert.equal(query.where[Op.and][0].logic,3);assert.equal(query.limit,500);
  assert.ok(query.attributes.find(a=>Array.isArray(a)&&a[1]==='thesis')[0].val.includes('JSON_OBJECT'));assert.equal(query.attributes.includes('thesis'),false);
  assert.ok(query.where.realizedR[Op.ne]===null);
});
test('Learning effective limits remain Score +/-2 and sizing .80..1.05 even with extreme raw adjustments',()=>{
  const learning=new (service('learning'))(),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},strategy:'BREAKOUT',regime:'TREND_UP',direction:'LONG'};
  for(const expectancy of [-100,100]){const a=learning.adjustment([{key:'strategy:BREAKOUT',confidenceAware:true,eligibleForAdjustment:true,clusterCount:20,effectiveSampleSize:50,confidenceInterval:expectancy>0?[1,2]:[-2,-1],weightedExpectancyR:expectancy,count:100}],op);
    assert.ok(a.multiplier>=.8&&a.multiplier<=1.05);assert.ok(Math.abs(service('scoring').score(op,{historicalAdjustment:a.points}).scoreBreakdown.historicalAdjustment)<=2);}
  assert.equal(learning.adjustment([{key:'strategy:BREAKOUT',count:100,eligibleForAdjustment:true,confidenceAware:true,clusterCount:1,effectiveSampleSize:100,confidenceInterval:[1,2],weightedExpectancyR:10}],op).multiplier,1);
});
function tempCase(work){const root=fs.mkdtempSync(path.join(os.tmpdir(),'v3-audit-log-test-'));try{return work(root);}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true});}}
test('log rotation preserves every line in unique archives and supports a new writer after restart',()=>tempCase(root=>{
  const file=path.join(root,'backend.jsonl'),rotate=service('log-rotation').rotatingAppend;
  const first=rotate(file,{maxBytes:20,now:()=>100,pid:1});for(let i=0;i<8;i++)first(JSON.stringify({i})+'\n');
  const second=rotate(file,{maxBytes:20,now:()=>100,pid:1});second(JSON.stringify({i:8})+'\n');
  const values=fs.readdirSync(root).flatMap(f=>fs.readFileSync(path.join(root,f),'utf8').trim().split('\n').map(JSON.parse));
  assert.deepEqual(values.map(v=>v.i).sort((a,b)=>a-b),[0,1,2,3,4,5,6,7,8]);assert.ok(first.status.rotations>0);
}));
test('Windows rename denial preserves new evidence and reports degradation without escaping logger',()=>tempCase(root=>{
  const file=path.join(root,'backend.jsonl');fs.writeFileSync(file,'old\n');const io={...fs,renameSync:()=>{throw Object.assign(Error('open file'),{code:'EPERM'});}};
  const append=service('log-rotation').rotatingAppend(file,{io,maxBytes:5});append('new\n');assert.equal(append.rotationError.code,'EPERM');assert.equal(fs.readFileSync(file,'utf8'),'old\nnew\n');
  const sink=service('operational-logging').resilientDestination(file,{...fs,appendFileSync:()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});}});assert.doesNotThrow(()=>sink.stream.write('test'));assert.equal(sink.status.state,'DEGRADED');sink.stream.end();
}));
test('journal recovers the last archived incident if rotation succeeded but the next append failed',t=>tempCase(root=>{
  const file=path.join(root,'process-incidents.jsonl');fs.writeFileSync(file,'{"previous":true}\n'.repeat(310000));
  t.mock.method(fs,'appendFileSync',()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});});
  const journal=service('runtime-safety').journal(root);journal.record({reason:'new'});
  assert.equal(journal.status.state,'DEGRADED');assert.equal(fs.existsSync(file),false);
  assert.equal(journal.last().previous,true);assert.equal(service('runtime-safety').journal(root).last().previous,true);
}));
test('startup diagnoses a missing telemetry table without creating anything or claiming financial dependency',async()=>{
  const db={sequelize:{getQueryInterface:()=>({showAllTables:async()=>[],describeTable:()=>assert.fail('no DDL or data access')})},TelemetrySnapshot:{getTableName:()=> 'TelemetrySnapshots'}};
  await assert.rejects(service('schema').verify(db),e=>e.code==='SCHEMA_TABLE_MISSING'&&e.telemetryOnly===true&&e.table==='TelemetrySnapshots');
});
