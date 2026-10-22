const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {service}=require('./helpers'),{SharedStreams}=service('shared-streams');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<15;i++)await turn();}
function fixture(t,{drop=()=>false,apply=()=>true,connectMs=0,SharedClass=SharedStreams}={}){
  let now=Date.now();const sockets=[],controls=[],observations=[],errors=[],handles=new Map();
  class Socket extends EventEmitter{
    constructor(url){super();this.url=url;this.readyState=0;this.actual=new Set();sockets.push(this);queueMicrotask(()=>{if(this.readyState===0){this.readyState=1;this.emit('open');}});}
    send(text,done){const r=JSON.parse(text);controls.push({socket:this,request:r,at:now});
      if(apply(r))for(const name of r.params||[])r.method==='SUBSCRIBE'?this.actual.add(name):this.actual.delete(name);
      if(!drop(r))this.ack(r);done?.();}
    ack(r){const result=r.method==='LIST_SUBSCRIPTIONS'?[...this.actual]:null;queueMicrotask(()=>this.emit('message',Buffer.from(JSON.stringify({id:r.id,result}))));}
    terminate(){this.readyState=3;this.emit('close');}
    ping(){this.emit('pong');}
    event(name,at=now){const symbol=name.split('@')[0].toUpperCase(),data=name.includes('markPrice')?{e:'markPriceUpdate',s:symbol,E:at,p:'100'}:
      name.includes('kline')?{e:'kline',s:symbol,E:at,k:{t:at-1000,T:at+299000,x:false,o:'100',h:'101',l:'99',c:'100',v:'100'}}:{e:name.includes('forceOrder')?'forceOrder':name.includes('depth')?'depthUpdate':'aggTrade',E:at,T:at,a:at,u:at,p:'100',q:'1'};
      this.emit('message',Buffer.from(JSON.stringify({stream:name,data})));}
  }
  const manager=new SharedClass({WebSocketClass:Socket,now:()=>now,random:()=>.5,connectMs,controlMs:0,recycleMs:0});
  const subscribe=name=>{const h=manager.subscribe(name,data=>observations.push({name,at:data.E}),e=>errors.push({name,code:e.code}),{route:name.includes('depth')?'public':'market',priority:name.includes('markPrice')});handles.set(name,h);return h;};
  const add=symbol=>{for(const suffix of ['kline_5m','kline_1m','aggTrade','forceOrder','depth20@500ms'])subscribe(symbol+'@'+suffix);};
  const remove=name=>{handles.get(name)?.();handles.delete(name);};
  const emitAll=()=>{for(const g of [...manager.groups,...(manager.candidate?[manager.candidate]:[])])for(const name of g.desired)g.socket?.event(name);};
  t.after(()=>manager.stop());
  return {manager,sockets,controls,observations,errors,handles,subscribe,add,remove,emitAll,now:()=>now,advance:ms=>{now+=ms;}};
}
async function top100(t,options){const f=fixture(t,options);for(let i=0;i<100;i++)f.add('s'+i+'usdt');for(let i=0;i<4;i++)f.subscribe('s'+i+'usdt@markPrice@1s');await settle();f.emitAll();return f;}

test('TOP100 unchanged ranking sends no additional controls, reconnects or ownership moves',async t=>{
  const f=await top100(t),m=f.manager,count=f.controls.length,owners=new Map([...m.entries].map(([n,e])=>[n,e.owner]));
  for(let i=0;i<10;i++){m.configure({activeScope:'TOP_N',watchN:100,wsDistribution:'AUTOMATIC'});await settle();}
  assert.equal(f.controls.length,count);assert.equal(m.snapshot().connections,3);assert.equal(m.snapshot().subscribedStreams,504);
  assert.equal(m.snapshot().reconnects,0);for(const[n,e]of m.entries)assert.equal(e.owner,owners.get(n));
});

test('small membership changes preserve healthy stream owners, including position marks',async t=>{
  const f=await top100(t),m=f.manager,g=m.entries.get('s0usdt@markPrice@1s').owner;
  const owners=new Map([...m.entries].map(([n,e])=>[n,e.owner.id]));
  const controls=f.controls.length;
  const remove=[...m.entries].filter(([n,e])=>e.owner===g&&/@aggTrade|@forceOrder/.test(n)).slice(0,20).map(([n])=>n);
  for(const name of remove)f.remove(name);await settle();f.emitAll();await settle();
  for(const[n,e]of m.entries)assert.equal(e.owner.id,owners.get(n),'unaffected owner moved: '+n);
  assert.equal(f.controls.length-controls,1,'only the requested removal needs a control');
  assert.equal(m.snapshot().reconnects,0);
});

test('temporary ancillary stream loss does not compact healthy connections or migrate position marks',async t=>{
  const f=await top100(t),m=f.manager,owners=new Map([...m.entries].map(([n,e])=>[n,e.owner]));
  for(const name of [...f.handles.keys()])if(/@aggTrade|@forceOrder/.test(name))f.remove(name);
  await settle();f.emitAll();await settle();
  assert.equal(m.snapshot().connections,3);for(const[n,e]of m.entries)assert.equal(e.owner,owners.get(n));
});

test('an empty group retires without displacing the remaining healthy owner',async t=>{
  const f=await top100(t),m=f.manager,empty=m.groups.find(g=>g.route==='market'),keep=m.groups.find(g=>g.route==='market'&&g!==empty);
  const retained=[...m.entries].filter(([,e])=>e.owner===keep).map(([name])=>name);
  for(const name of [...empty.desired])f.remove(name);await settle();f.emitAll();await settle();
  for(const name of retained)assert.equal(m.entries.get(name).owner.id,keep.id);
  assert.equal(keep.socket.readyState,1);assert.equal(m.groups.includes(empty),false);
});

for(const method of ['SUBSCRIBE','UNSUBSCRIBE'])test(method+' lost ACK is verified without tearing down healthy observations',async t=>{
  let lost=false;const f=await top100(t,{drop:r=>{if(r.method===method&&r.params?.includes('temporaryusdt@aggTrade')&&!lost){lost=true;return true;}return false;}}),m=f.manager;
  f.subscribe('temporaryusdt@aggTrade');await settle();
  if(method==='UNSUBSCRIBE'){f.remove('temporaryusdt@aggTrade');await settle();}
  const owner=m.entries.get('s0usdt@markPrice@1s').owner,opens=f.sockets.length;
  f.advance(10001);f.emitAll();m.probe();await settle();
  assert.equal(f.sockets.length,opens);assert.equal(m.snapshot().connections,3);assert.equal(f.errors.length,0);
  assert.equal(m.snapshot().subscribedStreams,m.entries.size);assert.equal(m.snapshot().control.verified,1);
  assert.ok(f.controls.some(c=>c.request.method==='LIST_SUBSCRIPTIONS'));assert.equal(owner.socket.readyState,1);
  const request=f.controls.find(c=>c.request.method===method&&c.request.params?.includes('temporaryusdt@aggTrade'));
  request.socket.ack(request.request);await settle();
  assert.equal(m.snapshot().control.lateAcknowledgements,1);assert.equal(m.snapshot().subscribedStreams,m.entries.size);
});

test('a delayed original ACK while subscription verification waits cannot apply stale ownership',async t=>{
  let lost=false;const f=fixture(t,{drop:r=>r.method==='LIST_SUBSCRIPTIONS'||r.method==='UNSUBSCRIBE'&&!lost&&(lost=true)}),m=f.manager;
  f.subscribe('anchorusdt@kline_5m');f.subscribe('oldusdt@aggTrade');await settle();f.remove('oldusdt@aggTrade');await settle();
  f.advance(10001);m.probe();await settle();
  const original=f.controls.find(c=>c.request.method==='UNSUBSCRIBE'),list=f.controls.find(c=>c.request.method==='LIST_SUBSCRIPTIONS');
  assert.ok(list);original.socket.ack(original.request);await settle();assert.equal(m.groups[0].pending.size,1);
  list.socket.ack(list.request);await settle();assert.equal(m.groups[0].pending.size,0);assert.equal(m.snapshot().subscribedStreams,1);
});

test('a throttled reconnect keeps the failed generation isolated from old request deadlines',async t=>{
  const f=fixture(t,{drop:()=>true,connectMs:1000}),m=f.manager;f.subscribe('anchorusdt@kline_5m');await settle();const g=m.groups[0];
  // Node 20.11's MockTimers.clearTimeout(null) throws; use explicit isolated
  // timers so the test exercises reconnect ownership rather than that harness.
  const timers=new Set(),clear=global.clearTimeout;
  t.mock.method(global,'setTimeout',(callback,ms)=>{const timer={callback,at:f.now()+ms,unref(){}};timers.add(timer);return timer;});
  t.mock.method(global,'clearTimeout',timer=>{if(!timers.delete(timer))clear(timer);});
  const tick=()=>{for(const timer of [...timers])if(timer.at<=f.now()){timers.delete(timer);timer.callback();}};
  m.nextOpenAt=f.now()+30000;m.failure(g,{code:'ECONNRESET'});
  f.advance(1000);tick();assert.equal(g.failed,true,'old generation cannot become probeable before the actual socket opens');
  f.advance(10000);tick();m.probe();assert.equal(m.snapshot().control.timedOut,0);assert.equal(m.snapshot().errors,1);
});

test('stale timestamps are rejected before strategy/position callbacks and retain bounded type/age evidence',async t=>{
  const f=fixture(t),m=f.manager;f.subscribe('anchorusdt@kline_5m');await settle();const g=m.groups[0];
  g.socket.event('anchorusdt@kline_5m',f.now()-60001);assert.equal(f.observations.length,0);
  const s=m.snapshot();assert.equal(s.invalidReasons.staleTimestamp,1);assert.equal(s.staleByType.kline_5m.count,1);assert.equal(s.staleByType.kline_5m.maxAgeMs,60001);
});

test('gradual eligibility/ranking rotation changes only affected streams and retains position owners outside TOP100',async t=>{
  const f=await top100(t),m=f.manager,owners=new Map([...m.entries].map(([n,e])=>[n,e.owner.id]));
  for(let i=5;i<10;i++){
    for(const suffix of ['kline_5m','kline_1m','aggTrade','forceOrder','depth20@500ms'])f.remove('s'+i+'usdt@'+suffix);
    f.add('new'+i+'usdt');await settle();f.emitAll();await settle();
    assert.equal(m.snapshot().subscribedStreams,504);assert.equal(m.snapshot().connections,3);
  }
  for(const[n,e]of m.entries)if(owners.has(n))assert.equal(e.owner.id,owners.get(n));
  const union=service('opportunity-lifecycle').subscriptionSymbols([{symbol:'NEWUSDT'}],[{symbol:'S0USDT',status:'OPEN_PROTECTED'}],[]);
  assert.ok(union.includes('S0USDT'));assert.equal(f.errors.length,0);assert.equal(m.snapshot().reconnects,0);
});

test('server state disagreeing with a lost SUBSCRIBE ACK cannot mark coverage ready or retry forever',async t=>{
  const f=fixture(t,{drop:r=>r.method==='SUBSCRIBE'&&r.params.includes('missingusdt@kline_5m'),apply:r=>!r.params?.includes('missingusdt@kline_5m')}),m=f.manager;
  f.subscribe('anchorusdt@kline_5m');await settle();f.subscribe('missingusdt@kline_5m');await settle();
  f.advance(10001);m.probe();await settle();
  assert.equal(m.snapshot().subscribedStreams,1);assert.equal(m.snapshot().requestedStreams,2);
  assert.equal(f.controls.filter(c=>c.request.method==='LIST_SUBSCRIPTIONS').length,1);
  assert.ok(m.snapshot().control.recent.some(r=>r.state==='VERIFIED_NOT_APPLIED'));
  f.advance(10001);m.probe();assert.equal(m.groups[0].failed,true);assert.ok(m.groups[0].connectTimer);
  assert.equal(m.snapshot().control.timedOut,2);m.probe();assert.equal(m.snapshot().control.timedOut,2);
});

test('lost verification ACK falls back once and stale original acknowledgements cannot revive a failed generation',async t=>{
  const f=fixture(t,{drop:r=>r.method==='UNSUBSCRIBE'||r.method==='LIST_SUBSCRIPTIONS'}),m=f.manager;
  f.subscribe('anchorusdt@kline_5m');f.subscribe('oldusdt@aggTrade');await settle();const old=m.groups[0].socket;
  f.remove('oldusdt@aggTrade');await settle();f.advance(10001);m.probe();await settle();
  f.advance(10001);m.probe();assert.equal(m.snapshot().errors,1);assert.equal(m.snapshot().control.timedOut,2);
  const before=f.observations.length;old.event('anchorusdt@kline_5m');assert.equal(f.observations.length,before);
  m.probe();assert.equal(m.snapshot().errors,1);
});

test('a physical connection loss recovers during a coalesced scanner task without losing mark ownership or duplicating observations',async t=>{
  const f=await top100(t),m=f.manager,mark='s0usdt@markPrice@1s',entry=m.entries.get(mark),g=entry.owner,old=g.socket;
  const timers=new Set(),clear=global.clearTimeout;
  t.mock.method(global,'setTimeout',(callback,ms)=>{const timer={callback,at:f.now()+ms,unref(){}};timers.add(timer);return timer;});
  t.mock.method(global,'clearTimeout',timer=>{if(!timers.delete(timer))clear(timer);});
  const engine=Object.create(service('engine').prototype);let release,calls=0;
  engine.performScan=async()=>{calls++;await new Promise(resolve=>{release=resolve;});m.configure({activeScope:'TOP_N',watchN:100});return {analyzed:100};};
  const scan=engine.scan(),overlap=engine.scan();old.terminate();assert.equal(m.entries.get(mark),entry);
  assert.equal(f.handles.get(mark).diagnostics().subscribed,false);
  f.advance(1001);for(const timer of [...timers])if(timer.at<=f.now()){timers.delete(timer);timer.callback();}
  await settle();release();await Promise.all([scan,overlap]);await settle();assert.equal(calls,1);assert.equal(engine.scanPromise,null);
  const before=f.observations.filter(o=>o.name===mark).length;g.socket.event(mark);old.event(mark);g.socket.event(mark);
  assert.equal(f.observations.filter(o=>o.name===mark).length,before+1);assert.equal(f.handles.get(mark).diagnostics().subscribed,true);
  assert.equal(m.snapshot().connections,3);assert.equal(m.snapshot().subscribedStreams,504);assert.equal(m.snapshot().reconnects,1);
});

test('technical mark diagnostics inspect four individual observations without DB access or inferring freshness from protection',()=>{
  const now=Date.now(),positions=Array.from({length:4},(_,i)=>({id:i+1,symbol:'P'+i+'USDT',mode:'PAPER',status:'OPEN_PROTECTED'})),marks=new Map();
  for(let i=0;i<3;i++)marks.set(positions[i].symbol,{price:100,eventTime:now-(i===1?60001:100),receivedAt:now-100});
  const exits={observedPositions:new Map(positions.map(p=>[p.id,{position:p,lastAt:now-100}])),marks,durableObservations:new Map(),
    markObservation:(s,at)=>{const mark=marks.get(s);return mark&&at-mark.eventTime<=60000?mark:null;},
    markStreams:new Map(positions.map((p,i)=>[p.symbol,Object.assign(()=>{},{diagnostics:()=>({state:'OPEN',subscribed:i!==2,groupId:1})})]))};
  const engine={exits,analysisBot:{state:'RUNNING'},watchRows:[],universe:{rows:[]},binance:{},
    market:{streams:new Map(),snapshot:()=>({symbols:{},globalFresh:true})}};
  const before=JSON.stringify([...marks]),view=new(service('technical-observability'))(engine,{snapshot:()=>({})},null).snapshot();
  assert.deepEqual(view.positionMarks.map(p=>p.mark.state),['FRESH','STALE','UNCONFIRMED','MISSING']);
  assert.equal(JSON.stringify([...marks]),before);assert.ok(view.positionMarks.every(p=>p.status==='OPEN_PROTECTED'));
});

test('transport failures without a pending control retain bounded lifecycle evidence and the remote close code',async t=>{
  const f=fixture(t),m=f.manager;f.subscribe('anchorusdt@kline_5m');await settle();const g=m.groups[0];
  assert.equal(g.pending.size,0);g.socket.emit('close',1008);
  const failure=m.snapshot().lifecycle.at(-1);assert.equal(failure.code,'WS_CLOSED');assert.equal(failure.closeCode,1008);assert.equal(failure.groupId,g.id);
  for(let i=0;i<100;i++)m.traceLifecycle(g,'OPEN');assert.equal(m.snapshot().lifecycle.length,64);
  const snapshot=m.snapshot();snapshot.lifecycle[0].state='CHANGED';assert.equal(m.snapshot().lifecycle[0].state,'OPEN');
});
