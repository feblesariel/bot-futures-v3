const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row}=require('./helpers');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<8;i++)await turn();}
for(const count of [30,40,50])test(`Watch ${count}, candidates 250, ranking rotation and residence`,()=>{
  const scope=service('scanner-scope'),scanner=new(service('scanner'))(),now=Date.now(),policy=currentPolicy({watchN:count,topN:250});
  const rows=Array.from({length:280},(_,i)=>({symbol:'S'+i+'USDT',eligible:true,watchPriorityScore:100-i/10}));
  const analyzed=scope.analysisRows(rows,policy);assert.equal(analyzed.length,250);
  const first=scope.select(analyzed,scanner,new Map(),policy,now);assert.equal(first.length,count);
  const residence=new Map(first.map(r=>[r.symbol,now]));rows[count].watchPriorityScore=rows[count-1].watchPriorityScore+.2;
  const stable=scope.select(analyzed,scanner,residence,policy,now+1000);assert.deepEqual(new Set(stable.map(r=>r.symbol)),new Set(first.map(r=>r.symbol)));
  const rotated=scope.select(analyzed,scanner,residence,policy,now+600001);assert.ok(rotated.some(r=>r.symbol===rows[count].symbol));
  rows[0].eligible=false;const eligible=scope.select(analyzed,scanner,residence,policy,now+1000);assert.equal(eligible.length,count);assert.ok(!eligible.some(r=>r.symbol===rows[0].symbol));
});
test('legacy ALL_ELIGIBLE and excessive values cannot exceed 50; small eligible sets stay real',()=>{
  const scope=service('scanner-scope'),scanner=new(service('scanner'))(),rows=Array.from({length:270},(_,i)=>({symbol:'S'+i,eligible:true,watchPriorityScore:i}));
  const policy=currentPolicy({activeScope:'ALL_ELIGIBLE',watchN:500,topN:250});
  assert.equal(scope.select(scope.analysisRows(rows,policy),scanner,new Map(),policy).length,50);
  assert.equal(scope.select(rows.slice(0,7),scanner,new Map(),policy).length,7);
  assert.equal(scope.select(rows,scanner,new Map(),{...policy,watchN:1}).length,1);
  assert.ok(service('policy-validation').policyIssues(policy).some(i=>i.field==='watchN'));
  assert.equal(service('policy-validation').policyIssues(currentPolicy({watchN:50,topN:250})).length,0);
});
test('subscription ownership enforces 50 strategic contracts and retains every financial owner outside Watch',async()=>{
  const engine=Object.create(service('engine').prototype),watch=Array.from({length:70},(_,i)=>({symbol:'W'+i}));
  resetModels({Opportunity:{findAll:()=>assert.fail('old signals must not expand Watch')},Position:{findAll:async()=>[{symbol:'PENDING',status:'PENDING_ENTRY'}]}});
  const wanted=await engine.marketSubscriptionSymbols({mode:'PAPER',settlementAsset:'USDT',policy:currentPolicy({watchN:50})},[{symbol:'OPEN',status:'OPEN_PROTECTED'}],watch);
  assert.equal(wanted.length,52);assert.ok(wanted.includes('OPEN'));assert.ok(wanted.includes('PENDING'));assert.ok(!wanted.includes('W50'));
});
test('real scanner cycle analyzes 250 candidates and subscribes only 30 ranked contracts plus a financial owner',async()=>{
  const Engine=service('engine'),engine=Object.create(Engine.prototype),policy=currentPolicy({topN:250,watchN:30}),now=Date.now();
  const bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',policy,paperGeneration:1};
  const rows=Array.from({length:250},(_,i)=>({symbol:'S'+String(i).padStart(3,'0')+'USDT',eligible:true,quoteVolume:1e8,spreadPct:.01,funding:0}));
  const frames=require('../test-support/scalping-fixture').frames('TREND_PULLBACK','LONG',now),hydrated=[],subscriptions=[],positions=[];let snapshots=0;
  resetModels({MarketSnapshot:{create:async()=>{snapshots++;}},Position:{findAll:async()=>[{symbol:'OUTSIDEUSDT',mode:'PAPER',status:'OPEN_PROTECTED'}]}});
  Object.assign(engine,{binance:{publicRequestCount:0},config:async()=>bot,measurementContext:async()=>bot,
    universe:{rows,total:250,refresh:async()=>rows},features:new Map(),regimes:new Map(),scanner:new(service('scanner'))(),
    market:{active:true,streams:new Map(),hydrate:async s=>hydrated.push(s),features:()=>frames,watch:async symbols=>subscriptions.push(symbols)},
    strategies:{preview:()=>({proximity:50,selections:[]})},journal:async()=>{},events:{add:async()=>{}},exits:{trackPosition:p=>positions.push(p.symbol)},
    watchRows:[],watchResidence:new Map(),databasePersistence:()=>({blocked:false})});
  const result=await engine.scan();assert.equal(result.analyzed,250);assert.equal(snapshots,250);assert.equal(hydrated.length,250);
  assert.equal(result.watchlist.length,30);assert.equal(subscriptions.length,1);assert.equal(subscriptions[0].length,31);
  assert.ok(subscriptions[0].includes('OUTSIDEUSDT'));assert.deepEqual(positions,['OUTSIDEUSDT']);
});
test('feature cache preserves every output including open/closed boundary and intrabar volume pace',()=>{
  const now=Date.now(),duration=900000,candles=Array.from({length:120},(_,i)=>({openTime:Math.floor(now/duration)*duration-(119-i)*duration,open:100+i*.1,high:101+i*.1,low:99+i*.1,close:100+i*.1,volume:1000+i}));
  const cache=new(service('feature-cache'))(),calculate=service('features').calculate;
  for(const at of [now,now+1,now+100,Math.floor(now/duration)*duration+duration])assert.deepEqual(cache.get('S:15m',candles,duration,at),calculate(candles,{now:at,durationMs:duration}));
  candles.at(-1).close+=.02;assert.deepEqual(cache.get('S:15m',candles,duration,now),calculate(candles,{now,durationMs:duration}));assert.ok(cache.hits>0);
});
test('fair symbol work prioritizes management, preserves candle closes and bounds intrabar pending work',async()=>{
  const seen=[];const q=new(service('market-work').MarketWork)(async(s,c)=>{seen.push([s,c.id]);await turn();},{concurrency:1,priority:s=>s==='POSITION'});
  const tasks=[q.enqueue('BUSY',{id:1}),q.enqueue('OTHER',{id:2}),q.enqueue('POSITION',{id:3})];
  tasks.push(q.enqueue('BUSY',{id:4,closed:true}),q.enqueue('BUSY',{id:5}));
  await Promise.all(tasks);await q.idle();assert.deepEqual(seen[0],['POSITION',3]);assert.ok(seen.some(r=>r[1]===4));assert.ok(seen.some(r=>r[0]==='OTHER'));assert.equal(q.snapshot().coalesced,0);assert.deepEqual(seen.filter(r=>r[0]==='BUSY').map(r=>r[1]),[1,4,5]);
});

test('overload has a bounded queue and reports every rejected observation',async()=>{
  const rejected=[],seen=[],q=new(service('market-work').MarketWork)(async(_s,c)=>seen.push(c.id),{onOverload:(s,r)=>rejected.push([s,r])});
  for(let id=0;id<40;id++)q.enqueue('BUSY',{id});await q.idle();
  assert.equal(rejected.length,8);assert.equal(q.snapshot().overload,8);assert.deepEqual(seen,Array.from({length:32},(_,i)=>i));
});

test('continuous management has priority without starving another symbol',async()=>{
  const seen=[];let q;q=new(service('market-work').MarketWork)(async(s,c)=>{seen.push(s);if(s==='POSITION'&&c.id<20)q.enqueue(s,{id:c.id+1});},{concurrency:1,priority:s=>s==='POSITION'});
  q.enqueue('POSITION',{id:0});q.enqueue('OTHER',{id:0});await q.idle();
  assert.equal(seen[0],'POSITION');assert.ok(seen.indexOf('OTHER')<=8);assert.equal(seen.length,22);
});

test('context adoption drains previously accepted market work before clearing state',async()=>{
  let release;const gate=new Promise(r=>{release=r;}),Engine=service('engine'),engine=Object.create(Engine.prototype);
  Object.assign(engine,{market:{stop(){},books:new Map(),frameUpdated:new Map()},pendingTicks:new Map(),tickBusy:new Set(),
    execution:{closing:new Set()},exits:{flushAll:async()=>{},observedPositions:new Map()},universe:{clear(){}},watchResidence:new Map(),
    features:new Map([['OLD',{}]]),regimes:new Map(),opportunities:new Map(),strategies:{reset(){}},diagnosticSlots:new Map(),journalSlots:new Map(),observePendingReset(){}});
  engine.tickScheduler=new(service('market-work').MarketWork)(async()=>{await gate;});engine.tickScheduler.enqueue('OLD',{});
  let done=false;const changed=engine.clearContext().then(()=>{done=true;});await settle();
  assert.equal(done,false);assert.equal(engine.features.size,1);release();await changed;assert.equal(engine.features.size,0);
});

test('public REST respects weight/concurrency and serves protection reads before context warmup',async()=>{
  const Budget=service('public-read-budget');let now=0,release;const seen=[],budget=new Budget({concurrency:1,weightPerMinute:10,now:()=>now});
  const first=budget.run(6,()=>new Promise(r=>{release=r;}));await turn();
  const normal=budget.run(2,async()=>seen.push('context')),priority=budget.run(2,async()=>seen.push('protection'),{priority:2});release();await Promise.all([first,normal,priority]);
  assert.deepEqual(seen,['protection','context']);assert.equal(budget.snapshot().maxActive,1);
  let ran=false;const next=budget.run(2,async()=>{ran=true;});await turn();assert.equal(ran,false);
  now=60001;budget.drain();await next;assert.equal(ran,true);
});

test('a corrected final closed candle invalidates the cached closed-5m indicators',t=>{
  // Closed-only 5m input is fresh just after the boundary; wall-clock minutes
  // later it legitimately fails freshness before reaching the cache assertion.
  const now=Date.UTC(2026,9,24,12,0,10);t.mock.method(Date,'now',()=>now);
  const market=new(service('market'))({},()=>{}),frames={};
  for(const [tf,duration]of Object.entries({'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}))frames[tf]=Array.from({length:120},(_,i)=>({openTime:Math.floor(now/duration)*duration-(120-i)*duration,open:100+i*.1,high:101+i*.1,low:99+i*.1,close:100+i*.1,volume:1000+i}));
  market.books.set('TESTUSDT',frames);market.frameUpdated.set('TESTUSDT',Object.fromEntries(Object.keys(frames).map(tf=>[tf,now])));
  const before=market.features('TESTUSDT')['5mClosed'].rsi;
  frames['5m'][119]={...frames['5m'][119],close:frames['5m'][119].close-.5};
  const after=market.features('TESTUSDT')['5mClosed'];assert.notEqual(after.rsi,before);
  assert.deepEqual(after,service('features').calculate(frames['5m'],{now:after.observedAt,durationMs:300000}));market.stop();
});
test('pure observability never calls financial methods or DB and distinguishes missing coverage',()=>{
  const forbidden=()=>assert.fail('observation attempted business/DB work');
  const e={analysisBot:{mode:'PAPER',state:'RUNNING'},watchRows:[{symbol:'A'},{symbol:'B'}],universe:{total:524,rows:[{eligible:true},{eligible:true}]},binance:{},
    market:{streams:new Map([['A',{}],['B',{}]]),fresh:s=>s==='A',timeframeFresh:()=>true,transport:()=>({subscribed:true}),snapshot:()=>({globalFresh:true,state:'PARTIAL',symbols:{A:{fresh:true,eventAgeMs:10},B:{fresh:false,eventAgeMs:70000}},staleSymbols:['B']})},snapshot:forbidden,financial:forbidden,config:forbidden};
  const o=new(service('technical-observability'))(e,{snapshot:()=>({})},{query:forbidden}),result=o.snapshot();
  assert.equal(result.scanner.requested,2);assert.equal(result.scanner.fresh,1);assert.equal(result.scanner.stale,1);assert.equal(result.systemHealth,'DEGRADED');
});
test('active owners survive removal from ranking or eligibility',()=>{
  const life=service('opportunity-lifecycle'),symbols=life.subscriptionSymbols([{symbol:'A'}],[{symbol:'REMOVED',status:'OPEN_PROTECTED'}],[{symbol:'PENDING',status:'WATCHING'}]);
  assert.ok(symbols.includes('REMOVED'));assert.ok(symbols.includes('PENDING'));
});

test('coverage is incomplete during expansion even when every previously requested symbol is fresh',()=>{
  const counters=service('market-counters').marketCounters;
  const engine={analysisBot:{policy:currentPolicy()},universe:{total:3,rows:[{symbol:'A',eligible:true},{symbol:'B',eligible:true}]},watchRows:[{symbol:'A'}],market:{streams:new Map([['A',{}]]),fresh:()=>true,timeframeFresh:()=>true}};
  assert.equal(counters(engine).target,2);assert.equal(counters(engine).fresh,1);assert.equal(counters(engine).coverage,'INCOMPLETE');
  engine.analysisBot.policy.activeScope='TOP_N';engine.analysisBot.policy.watchN=1;assert.equal(counters(engine).coverage,'COMPLETE');
});
test('PAPER BE retries on a fresh mark without a contract tick and keeps cancellation before replacement',async()=>{
  const start=Date.now(),calls=[],orders=[];
  const p=row({id:88,symbol:'TESTUSDT',mode:'PAPER',strategy:'TREND_PULLBACK',side:'LONG',managedByBot:true,status:'OPEN_PROTECTED',entryPrice:100,stopPrice:98,currentStop:98,targetPrice:103,quantity:10,remainingQuantity:7,entryFee:.1,fees:.15,partialTaken:true,openedAt:new Date(start),
    policySnapshot:currentPolicy(),exchangeSnapshot:{tick:'.01'},thesis:{entryFilledAt:new Date(start).toISOString()},exitState:{breakEven:{eligible:true,eligibleAt:new Date(start).toISOString()}}});
  const original=row({id:1,mode:'PAPER',positionId:88,kind:'SL',status:'ACTIVE',clientOrderId:'BOTV3_88_SL',stopPrice:98});
  const update=original.update;original.update=async function(v){calls.push('old:'+v.status);return update.call(this,v);};orders.push(original);
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Position:{findByPk:async()=>p},Order:{findOne:async({where})=>orders.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),findOrCreate:async({where,defaults})=>{calls.push('new:PREPARED');const o=row({...defaults,...where});const upd=o.update;o.update=async function(v){calls.push('new:'+v.status);return upd.call(this,v);};orders.push(o);return[o,true];}}});
  const execution=new(service('execution'))({}, {add:async()=>{}},{}),exit=new(service('exit'))(execution,{add:async()=>{}});
  exit.marks.set(p.symbol,{price:100,eventTime:start,receivedAt:start});exit.requestBreakEven(p);await settle();
  assert.deepEqual(calls,[],'a crossed BE must not cancel existing protection');assert.equal(exit.pendingBreakEven.size,1);
  const at=Date.now();await exit.onMarkPrice(p.symbol,{price:102,eventTime:at,receivedAt:at});
  assert.deepEqual(calls,['old:CANCELED','new:PREPARED','new:ACTIVE']);assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.exitState.breakEven.applied,true);assert.equal(exit.pendingBreakEven.size,0);
});
test('disposable retention preserves financial references and pending audit observations in small batches',async()=>{
  const now=Date.now(),old=new Date(now-40*86400000),deleted=[];
  const db={sequelize:{query:async sql=>sql.includes('FROM MarketSnapshots')?[{id:1,createdAt:old,cycleId:'FINANCIAL'},{id:2,createdAt:old,cycleId:'DISPOSABLE'}]:sql.includes('FROM TelemetrySnapshots')?[{id:3,createdAt:old,kind:'FIRST_MINUTES',positionId:1},{id:4,createdAt:old,kind:'SHADOW_FLOW',positionId:null,opportunityId:5,status:'RECORDED'},{id:5,createdAt:old,kind:'SHADOW_FLOW',status:'PENDING'},{id:6,createdAt:old,kind:'SHADOW_FLOW',status:'RECORDED'}]:[{cycleId:'FINANCIAL'}]},
    Opportunity:{findAll:async()=>[{id:5,status:'WATCHING'}]},MarketSnapshot:{destroy:async q=>{deleted.push(...q.where.id[require('sequelize').Op.in]);return 1;}},TelemetrySnapshot:{destroy:async q=>{deleted.push(...q.where.id[require('sequelize').Op.in]);return 1;}}};
  const retention=new(service('disposable-retention'))();await retention.run(db,{mode:'PAPER',cycleId:'CURRENT'},now);
  assert.deepEqual(deleted,[2,6]);assert.equal(retention.snapshot().deleted,2);assert.equal(retention.snapshot().failures,0);
});
