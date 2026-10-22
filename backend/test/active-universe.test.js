const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {service,currentPolicy,resetModels,row}=require('./helpers');
const {SharedStreams}=service('shared-streams');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<8;i++)await turn();}
class FakeSocket extends EventEmitter {
  static sockets=[];
  constructor(url){super();this.url=url;this.readyState=0;this.streams=new Set();FakeSocket.sockets.push(this);setImmediate(()=>{if(this.readyState===0){this.readyState=1;this.emit('open');}});}
  send(text,done){const req=JSON.parse(text);for(const name of req.params)req.method==='SUBSCRIBE'?this.streams.add(name):this.streams.delete(name);setImmediate(()=>this.emit('message',Buffer.from(JSON.stringify({id:req.id,result:null}))));done?.();}
  terminate(){this.readyState=3;this.emit('close');}
  ping(){this.emit('pong');}
  event(stream,data){this.emit('message',Buffer.from(JSON.stringify({stream,data})));}
}
function event(stream,at=Date.now()){
  const symbol=stream.split('@')[0].toUpperCase();
  if(stream.includes('kline'))return {e:'kline',s:symbol,E:at,k:{s:symbol,i:stream.split('_').at(-1),t:Math.floor(at/300000)*300000,T:Math.floor(at/300000)*300000+299999,o:'100',h:'101',l:'99',c:'100',v:'1000',x:false}};
  if(stream.includes('markPrice'))return {e:'markPriceUpdate',s:symbol,E:at,p:'100'};
  return {e:stream.includes('depth')?'depthUpdate':'aggTrade',s:symbol,E:at,T:at,u:1,a:1,p:'100',q:'1',m:false,b:[['99','1']]};
}
function emitAll(group,at=Date.now()){for(const name of group.desired)group.socket?.event(name,event(name,at));}

test('ranking removal and re-add serialize control ACKs for the same stream',async t=>{
  class DeferredAck extends FakeSocket {
    send(text,done){this.controls||=[];this.controls.push(JSON.parse(text));done?.();}
    ack(index){this.emit('message',Buffer.from(JSON.stringify({id:this.controls[index].id,result:null})));}
  }
  const m=new SharedStreams({WebSocketClass:DeferredAck,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.subscribe('anchorusdt@kline_5m',()=>{},assert.fail);
  const remove=m.subscribe('rankusdt@kline_5m',()=>{},assert.fail);await settle();
  const socket=m.groups[0].socket;socket.ack(0);remove();await settle();
  assert.equal(socket.controls[1].method,'UNSUBSCRIBE');
  const next=m.subscribe('rankusdt@kline_5m',()=>{},assert.fail);await settle();
  assert.equal(socket.controls.length,2,'re-subscription waits for the outstanding unsubscribe ACK');
  assert.equal(next.diagnostics().subscribed,false);
  socket.ack(1);assert.equal(socket.controls[2].method,'SUBSCRIBE');socket.ack(2);
  assert.equal(next.diagnostics().subscribed,true);assert.equal(m.groups[0].pending.size,0);
});

test('successful control recovery resets consecutive reconnect backoff',async t=>{
  const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.subscribe('ausdt@kline_5m',()=>{},assert.fail);await settle();const g=m.groups[0];
  g.failures=5;m.subscribe('busdt@kline_5m',()=>{},assert.fail);await settle();
  assert.equal(g.failures,0,'a healthy acknowledged control cycle ends the previous failure streak');
});

test('invalid frames cannot crash dispatch and distinguish malformed data from rejected timestamps',async t=>{
  let now=Date.now(),delivered=0;
  const m=new SharedStreams({WebSocketClass:FakeSocket,now:()=>now,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  const name='ausdt@kline_5m';m.subscribe(name,()=>delivered++,assert.fail);await settle();const g=m.groups[0];
  for(const frame of ['{','null',JSON.stringify({stream:name,data:{}}),JSON.stringify({stream:name,data:event(name,now+1001)}),JSON.stringify({stream:name,data:event(name,now-60001)})])
    assert.doesNotThrow(()=>m.message(g,Buffer.from(frame)));
  assert.equal(delivered,0);g.socket.event(name,event(name,now));assert.equal(delivered,1);
  assert.equal(m.snapshot().invalid,5);assert.deepEqual(m.snapshot().invalidReasons,{json:1,envelope:1,missingTimestamp:1,futureTimestamp:1,staleTimestamp:1});
});
test('ALL_ELIGIBLE is default, ignores both historical caps and never requires a strategy signal',()=>{
  const scope=service('scanner-scope'),policy=currentPolicy(),rows=Array.from({length:192},(_,i)=>({symbol:'S'+i+'USDT',eligible:true,watchPriorityScore:192-i,selector:[]}));
  assert.equal(policy.activeScope,'ALL_ELIGIBLE');assert.equal(scope.analysisRows(rows,policy).length,192);
  assert.equal(scope.select(rows,new(service('scanner'))(),new Map(),policy).length,192);
  assert.equal(scope.select(rows,new(service('scanner'))(),new Map(),{...policy,activeScope:'TOP_N',watchN:100}).length,100);
  assert.equal(scope.analysisRows(rows,{...policy,activeScope:'TOP_N',watchN:150,topN:100}).length,150);
  assert.ok(service('policy-validation').policyIssues({...policy,wsConnections:1}).some(i=>i.field==='wsConnections'));
  assert.ok(service('policy-validation').policyIssues({...policy,activeScope:'UNKNOWN'}).some(i=>i.field==='activeScope'));
});

for(const count of [100,150])test(`TOP_N ${count}: rank, eligibility updates and residence retain exactly N; protection owners remain outside the cap`,()=>{
  const scope=service('scanner-scope'),scanner=new(service('scanner'))(),now=Date.now(),policy=currentPolicy({activeScope:'TOP_N',watchN:count,topN:count});
  const rows=Array.from({length:203},(_,i)=>({symbol:'S'+i+'USDT',eligible:true,watchPriorityScore:203-i}));
  let chosen=scope.select(scope.analysisRows(rows,policy),scanner,new Map(),policy,now);
  assert.equal(chosen.length,count);assert.deepEqual(new Set(chosen.map(x=>x.symbol)),new Set(rows.slice(0,count).map(x=>x.symbol)));
  const residence=new Map(chosen.map(x=>[x.symbol,now]));rows[0].eligible=false;
  chosen=scope.select(scope.analysisRows(rows,policy),scanner,residence,policy,now+1000);
  assert.equal(chosen.length,count);assert.ok(!chosen.some(x=>x.symbol===rows[0].symbol));assert.ok(chosen.some(x=>x.symbol===rows[count].symbol));
  const owners=service('opportunity-lifecycle').subscriptionSymbols(chosen,[{symbol:'OPEN_REMOVED',status:'OPEN_PROTECTED'},{symbol:'CLOSING_REMOVED',status:'CLOSING'}],[{symbol:'ACTIVE_EPISODE',status:'WATCHING'}]);
  assert.equal(owners.length,count+3);for(const s of ['OPEN_REMOVED','CLOSING_REMOVED','ACTIVE_EPISODE'])assert.ok(owners.includes(s));
  for(const row of rows.slice(count))row.eligible=false;
  assert.equal(scope.select(scope.analysisRows(rows,policy),scanner,residence,policy,now+1000).length,count-1,'fewer eligibles never create fabricated contracts');
});

for(const count of [100,150,201])test(`${count} real simulated symbols: acknowledged WS distribution, removal and priority mark preservation`,async t=>{
  const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  const closes=[];for(let i=0;i<count;i++)for(const suffix of ['kline_5m','kline_1m','aggTrade','forceOrder','depth20@500ms'])closes.push(m.subscribe('s'+i+'usdt@'+suffix,()=>{},assert.fail,{route:suffix.startsWith('depth')?'public':'market'}));
  const protect=m.subscribe('open_removedusdt@markPrice@1s',()=>{},assert.fail,{priority:true});
  await settle();let snapshot=m.snapshot();assert.equal(snapshot.subscribedStreams,count*5+1);assert.equal(snapshot.connections,count===100?3:4);
  assert.ok(snapshot.groups.every(g=>g.confirmed===g.streams&&g.streams<=768));
  for(const close of closes.slice(-5))close();await settle();snapshot=m.snapshot();
  assert.equal(snapshot.subscribedStreams,(count-1)*5+1);assert.equal(protect.diagnostics().subscribed,true);
});

test('connection counts never substitute symbol stream count when transport diagnostics are unavailable',()=>{
  const engine={analysisBot:{policy:currentPolicy()},watchRows:[{symbol:'A'},{symbol:'B'}],universe:{rows:[]},market:{streams:new Map([['A',{}],['B',{}]]),fresh:()=>true,timeframeFresh:()=>true}};
  assert.equal(service('market-counters').marketCounters(engine).websocketConnections,null);
});
test('192 symbols and ancillary streams share four routed connections, subscription acknowledgements are real',async t=>{
  const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());let received=0;
  for(let i=0;i<192;i++)for(const suffix of ['kline_5m','kline_1m','aggTrade','forceOrder','depth20@500ms'])m.subscribe('s'+i+'usdt@'+suffix,()=>received++,assert.fail,{route:suffix.startsWith('depth')?'public':'market'});
  for(let i=0;i<3;i++)m.subscribe('s'+i+'usdt@markPrice@1s',()=>received++,assert.fail,{priority:true});
  await settle();assert.equal(m.snapshot().connections,4);assert.equal(m.snapshot().subscribedStreams,963);
  for(const g of m.groups){assert.ok(g.desired.size<=768);assert.ok(g.socket.url.includes('/'+g.route+'/stream'));emitAll(g);}
  assert.equal(received,963);assert.equal(m.snapshot().requestedStreams,963);
});
test('make-before-break waits for every required fresh stream and overlap never delivers twice',async t=>{
  const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());let calls=0;
  for(const name of ['ausdt@kline_5m','busdt@kline_5m','ausdt@markPrice@1s'])m.subscribe(name,()=>calls++,assert.fail);
  await settle();const old=m.groups[0];emitAll(old);assert.equal(calls,3);assert.equal(m.rotate(old),true);await settle();const next=m.candidate;
  assert.equal(old.socket.readyState,1);const at=Date.now();
  next.socket.event('ausdt@kline_5m',event('ausdt@kline_5m',at));assert.equal(old.socket.readyState,1);
  old.socket.event('busdt@kline_5m',event('busdt@kline_5m',at));
  next.socket.event('busdt@kline_5m',event('busdt@kline_5m',at));assert.equal(old.socket.readyState,1);
  next.socket.event('ausdt@markPrice@1s',event('ausdt@markPrice@1s',at));
  assert.equal(m.candidate,null);assert.equal(old.socket,null);assert.equal(m.snapshot().connections,1);assert.equal(m.snapshot().recycles,1);
  const before=calls;next.socket.event('busdt@kline_5m',event('busdt@kline_5m',at));assert.equal(calls,before);
});
test('unfresh replacement is abandoned without disrupting the owner; single-symbol edits do not reconnect the group',async t=>{
  let now=Date.now();const m=new SharedStreams({WebSocketClass:FakeSocket,now:()=>now,controlMs:0,connectMs:0,recycleMs:0,handoverMs:20});t.after(()=>m.stop());
  const close=m.subscribe('ausdt@kline_5m',()=>{},assert.fail);await settle();const original=m.groups[0].socket;
  const b=m.subscribe('busdt@kline_5m',()=>{},assert.fail);await settle();assert.equal(m.groups[0].socket,original);
  b();await settle();assert.equal(original.streams.has('busdt@kline_5m'),false);assert.equal(m.groups[0].socket,original);
  m.rotate(m.groups[0]);await settle();now+=25;m.probe();assert.equal(m.candidate,null);assert.equal(m.groups[0].socket,original);assert.equal(original.readyState,1);close();
});

test('verified overlap delivers transient marks and candle closes before the whole group is ready, once',async t=>{
  const received=[],m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  for(const name of ['ausdt@kline_5m','busdt@kline_5m','ausdt@markPrice@1s'])m.subscribe(name,data=>received.push(data),assert.fail);
  await settle();const old=m.groups[0];m.rotate(old);await settle();const next=m.candidate,at=Date.now();
  const touch={...event('ausdt@markPrice@1s',at),p:'97'},closed=event('ausdt@kline_5m',at);closed.k.x=true;
  next.socket.event('ausdt@markPrice@1s',touch);next.socket.event('ausdt@kline_5m',closed);
  assert.equal(m.candidate,next,'other symbol still needs fresh data');assert.equal(received.length,2);
  old.socket.event('ausdt@markPrice@1s',touch);old.socket.event('ausdt@kline_5m',closed);
  assert.equal(received.length,2);assert.equal(received[0].p,'97');assert.equal(received[1].k.x,true);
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

test('a corrected final closed candle invalidates the cached closed-5m indicators',()=>{
  const now=Date.now(),market=new(service('market'))({},()=>{}),frames={};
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
test('manual redistribution shrinks shared groups without breaking their current fresh owners',async t=>{
  const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.configure({wsDistribution:'MANUAL',wsConnections:4});
  for(let i=0;i<100;i++)m.subscribe('s'+i+'usdt@kline_5m',()=>{},assert.fail);
  await settle();assert.equal(m.groups.length,4);for(const g of m.groups)emitAll(g);
  m.configure({wsDistribution:'MANUAL',wsConnections:2});await settle();
  for(let i=0;i<4;i++){for(const g of [...m.groups])emitAll(g,Date.now()+i);await settle();}
  assert.equal(m.groups.length,2);assert.equal(m.snapshot().subscribedStreams,100);
});
test('a dropped group identifies only its owners and does not poison another healthy group',async t=>{
  const errors=[],m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.configure({wsDistribution:'MANUAL',wsConnections:2});const handles=[];
  for(let i=0;i<20;i++)handles.push(m.subscribe('s'+i+'usdt@kline_5m',()=>{},e=>errors.push(e.code)));
  await settle();for(const g of m.groups)emitAll(g);const affected=m.groups[0].desired.size;m.failure(m.groups[0],{code:'WS_CLOSED'});
  assert.equal(errors.length,affected);assert.equal(m.groups[1].socket.readyState,1);
  assert.equal(handles.filter(h=>h.diagnostics().state==='ERROR').length,affected);
});

test('reconnection keeps the event watermark and does not deliver the last signal twice',async t=>{
  let calls=0;const m=new SharedStreams({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.subscribe('ausdt@kline_5m',()=>calls++,()=>{});await settle();const group=m.groups[0],at=Date.now(),data=event('ausdt@kline_5m',at);
  group.socket.event('ausdt@kline_5m',data);assert.equal(calls,1);
  m.failure(group,{code:'WS_CLOSED'});clearTimeout(group.connectTimer);group.connectTimer=null;m.open(group);await settle();
  group.socket.event('ausdt@kline_5m',data);assert.equal(calls,1);
  group.socket.event('ausdt@kline_5m',event('ausdt@kline_5m',at+1));assert.equal(calls,2);
});

test('a failed shared mark transport retains the protection subscription for manager recovery',()=>{
  let failed,closed=0;const handle=()=>closed++;handle.diagnostics=()=>({shared:true});
  const exit=new(service('exit'))({}, {add:async()=>{}},()=>{}, {watchMark:(_symbol,_receive,error)=>{failed=error;return handle;}});
  exit.ensureMarkStream('TESTUSDT');failed({code:'WS_CLOSED'});
  assert.equal(closed,0);assert.equal(exit.markStreams.size,1);assert.equal(exit.markRetries.size,0);exit.stopMarkStreams();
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
test('control diagnostics correlate SUBSCRIBE, ACK, bounded verification and fallback without inventing confirmation',async t=>{
  let now=Date.now();const failures=[];
  class MissingAck extends FakeSocket {
    send(text,done){this.lastControl=JSON.parse(text);done?.();}
  }
  const errors=[],m=new SharedStreams({WebSocketClass:MissingAck,now:()=>now,controlMs:0,connectMs:0,recycleMs:0});
  t.after(()=>m.stop());m.onControlFailure=details=>failures.push(details);
  m.subscribe('ausdt@kline_5m',()=>{},error=>errors.push(error.code));await settle();
  const group=m.groups[0],request=group.socket.lastControl;
  assert.equal(m.snapshot().control.sent,1);assert.equal(m.snapshot().control.acknowledged,0);
  now+=10001;m.probe();
  assert.equal(failures.length,1);assert.equal(failures[0].code,'WS_SUBSCRIPTION_TIMEOUT');
  const failed=failures[0].requests[0];
  assert.equal(failed.groupId,group.id);assert.equal(failed.route,'market');assert.equal(failed.requestId,request.id);
  assert.equal(failed.method,'SUBSCRIBE');assert.equal(failed.elapsedMs,10001);assert.equal(failed.state,'TIMEOUT');
  assert.deepEqual(failed.streams,['ausdt@kline_5m']);assert.equal(m.snapshot().control.timedOut,1);
  assert.deepEqual(errors,[]);assert.equal(m.snapshot().subscribedStreams,0);
  assert.equal(group.socket.lastControl.method,'LIST_SUBSCRIPTIONS','verify actual server state before disrupting healthy streams');
  m.probe();assert.equal(failures.length,1,'one failure cannot emit duplicate diagnostics');
  now+=10001;m.probe();assert.deepEqual(errors,['WS_SUBSCRIPTION_TIMEOUT']);
  assert.equal(failures.length,2);assert.equal(failures[1].requests.length,1);
  assert.equal(failures[1].requests[0].method,'LIST_SUBSCRIPTIONS');assert.equal(m.snapshot().control.timedOut,2);
  // A normal ACK is correlated to the same request and its measured delay.
  const good=new SharedStreams({WebSocketClass:MissingAck,now:()=>now,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>good.stop());
  good.subscribe('busdt@kline_5m',()=>{},assert.fail);await settle();
  const live=good.groups[0],control=live.socket.lastControl;now+=25;
  live.socket.emit('message',Buffer.from(JSON.stringify({id:control.id,result:null})));
  assert.equal(good.snapshot().control.acknowledged,1);assert.equal(good.snapshot().control.ackMs.p50,25);
  assert.equal(good.snapshot().subscribedStreams,1);
  for(let i=0;i<100;i++)good.traceControl(live,'SENT',i,{method:'SUBSCRIBE',names:Array(128).fill('busdt@kline_5m'),at:now});
  const snapshot=good.snapshot();assert.equal(snapshot.control.recent.length,64);
  assert.ok(snapshot.control.recent.every(record=>record.streams.length<=4));
  snapshot.control.recent[0].streams.push('mutated');assert.equal(good.snapshot().control.recent[0].streams.length,4);
});

test('an unacknowledged UNSUBSCRIBE identifies the original control request on timeout',async t=>{
  class MissingUnsubscribeAck extends FakeSocket {
    send(text,done){const request=JSON.parse(text);if(request.method==='SUBSCRIBE')super.send(text,done);else{this.pendingUnsubscribe=request;done?.();}}
  }
  let now=Date.now();const m=new SharedStreams({WebSocketClass:MissingUnsubscribeAck,now:()=>now,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.subscribe('ausdt@kline_5m',()=>{},()=>{});const remove=m.subscribe('busdt@kline_5m',()=>{},()=>{});
  await settle();remove();await settle();const request=m.groups[0].socket.pendingUnsubscribe;
  assert.equal(request.method,'UNSUBSCRIBE');now+=10001;m.probe();
  const trace=m.snapshot().control.lastFailure.requests[0];assert.equal(trace.method,'UNSUBSCRIBE');
  assert.equal(trace.requestId,request.id);assert.equal(trace.state,'TIMEOUT');assert.deepEqual(trace.streams,['busdt@kline_5m']);
});

test('a failing diagnostic sink cannot prevent reconnection scheduling',async t=>{
  class MissingAck extends FakeSocket {send(_text,done){done?.();}}
  let now=Date.now();const m=new SharedStreams({WebSocketClass:MissingAck,now:()=>now,controlMs:0,connectMs:0,recycleMs:0});t.after(()=>m.stop());
  m.onControlFailure=()=>{throw Error('log unavailable');};
  m.subscribe('ausdt@kline_5m',()=>{},()=>{});await settle();now+=10001;
  assert.doesNotThrow(()=>m.probe());assert.equal(m.groups[0].failed,false);
  now+=10001;assert.doesNotThrow(()=>m.probe());assert.ok(m.groups[0].connectTimer);assert.equal(m.groups[0].failed,true);
});

module.exports={FakeSocket,event,emitAll,settle};
