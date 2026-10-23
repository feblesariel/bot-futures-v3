const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers');
const {EventEmitter}=require('node:events');
const raw=service('candle-stream'),ContractStreams=service('contract-streams');
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
class FakeSocket extends EventEmitter{
  static sockets=[];
  constructor(url){super();this.url=url;this.readyState=0;FakeSocket.sockets.push(this);setImmediate(()=>{if(this.readyState===0){this.readyState=1;this.emit('open');}});}
  terminate(){this.readyState=3;this.emit('close',1006);}
  ping(){this.emit('pong');}
  event(symbol,interval='5m',at=Date.now()){
    const duration=interval==='1m'?60000:300000,start=Math.floor(at/duration)*duration;
    this.emit('message',Buffer.from(JSON.stringify({stream:symbol.toLowerCase()+'@kline_'+interval,
      data:{e:'kline',s:symbol,E:at,k:{i:interval,t:start,T:start+duration-1,o:'100',h:'101',l:'99',c:'100',v:'10',x:false}}})));
  }
}
function fixture(t){
  FakeSocket.sockets=[];
  const manager=new ContractStreams({retryMs:1000,random:()=>0,connect:(s,i,c,e,options)=>raw(s,i,c,e,{...options,WebSocketClass:FakeSocket})});
  t.after(()=>manager.stop());return manager;
}
for(const count of [30,40,50])test(`${count} contracts have exactly ${count} independent sockets for 5m and 1m`,async t=>{
  const manager=fixture(t),seen=[];
  for(let i=0;i<count;i++)for(const tf of ['5m','1m'])manager.subscribe('S'+i+'USDT','kline_'+tf,c=>seen.push([i,tf,c]),()=>{});
  await settle();assert.equal(FakeSocket.sockets.length,count);assert.equal(manager.snapshot().strategic,count);
  for(let i=0;i<count;i++){const socket=FakeSocket.sockets[i];socket.event('S'+i+'USDT');socket.event('S'+i+'USDT','1m');}
  await settle();assert.equal(seen.length,count*2);
  const before=[...FakeSocket.sockets];manager.subscribe('S0USDT','kline_5m',()=>{},()=>{});await settle();
  assert.deepEqual(FakeSocket.sockets,before,'unchanged contracts never cause redistribution or replacement');
});
test('a dropped individual socket recovers with backoff, leaves peers open and ignores its old generation',async t=>{
  const manager=fixture(t),seen=[],errors=[];
  manager.subscribe('AUSDT','kline_5m',()=>seen.push('A'),e=>errors.push(e.code));
  manager.subscribe('BUSDT','kline_5m',()=>seen.push('B'),()=>{});await settle();
  const [old,peer]=FakeSocket.sockets;t.mock.timers.enable({apis:['setTimeout']});old.terminate();
  assert.equal(errors.length,1);assert.equal(peer.readyState,1);peer.event('BUSDT');old.event('AUSDT');await settle();assert.deepEqual(seen,['B']);
  t.mock.timers.tick(999);assert.equal(FakeSocket.sockets.length,2);t.mock.timers.tick(1);await settle();
  const replacement=FakeSocket.sockets[2];replacement.event('AUSDT');old.event('AUSDT');await settle();
  assert.deepEqual(seen,['B','A']);assert.equal(manager.snapshot().reconnects,1);assert.equal(peer.readyState,1);
  replacement.terminate();t.mock.timers.tick(1000);await settle();const failed=FakeSocket.sockets.at(-1);failed.terminate();
  const attempts=FakeSocket.sockets.length;t.mock.timers.tick(1999);assert.equal(FakeSocket.sockets.length,attempts);
  t.mock.timers.tick(1);await settle();assert.equal(FakeSocket.sockets.length,attempts+1);
});
test('50 strategic sockets do not cap a priority protection mark outside Watch, and rotation keeps peers',async t=>{
  const manager=fixture(t),handles=[];for(let i=0;i<50;i++)handles.push(manager.subscribe('S'+i+'USDT','kline_5m',()=>{},()=>{}));
  let mark;const close=raw.markStream('OUTSIDEUSDT',m=>{mark=m;},()=>{},{WebSocketClass:FakeSocket});t.after(close);await settle();
  assert.equal(manager.snapshot().strategic,50);assert.equal(manager.snapshot().protection,1);assert.equal(manager.snapshot().connections,51);
  const protection=FakeSocket.sockets.at(-1),peer=FakeSocket.sockets[1];handles[0]();manager.subscribe('NEWUSDT','kline_5m',()=>{},()=>{});await settle();
  protection.emit('message',Buffer.from(JSON.stringify({e:'markPriceUpdate',s:'OUTSIDEUSDT',E:Date.now(),p:'100'})));await settle();
  assert.equal(mark.price,100);assert.equal(protection.readyState,1);assert.equal(peer.readyState,1);assert.equal(manager.snapshot().strategic,50);
});
test('malformed or stale messages cannot dispatch and construction failures retry locally',async t=>{
  const manager=fixture(t);let delivered=0;manager.subscribe('AUSDT','kline_5m',()=>delivered++,()=>{});await settle();
  const socket=FakeSocket.sockets[0];socket.emit('message',Buffer.from('{'));socket.event('AUSDT','5m',Date.now()-60001);await settle();assert.equal(delivered,0);
  socket.event('AUSDT');await settle();assert.equal(delivered,1);assert.ok(manager.snapshot().errors>=2);
  let attempts=0;t.mock.timers.enable({apis:['setTimeout']});
  const broken=new ContractStreams({retryMs:1000,connect:()=>{attempts++;throw Object.assign(Error('offline'),{code:'ECONNRESET'});}});t.after(()=>broken.stop());
  broken.subscribe('BROKENUSDT','kline_5m',()=>{},()=>{});await settle();assert.equal(attempts,1);t.mock.timers.tick(1000);assert.equal(attempts,2);
});
test('losing one contract keeps the healthy quorum and its 29 peers operating',async t=>{
  const manager=fixture(t),statuses=[],Market=service('market');
  const binance={contractStreams:manager,candlesWs:(s,tf,c,e)=>manager.subscribe(s,'kline_'+tf,c,e)};
  const market=new Market(binance,()=>{},(...args)=>statuses.push(args));t.after(()=>market.stop());
  // Quorum requires real usable content, not just fresh receipt timestamps.
  market.hydrate=async symbol=>{
    const now=Date.now(),durations=service('rest-candles').durations;
    const frames=Object.fromEntries(Object.entries(durations).map(([tf,d])=>{
      const last=Math.floor(now/d)*d-(['1h','4h'].includes(tf)?d:0);
      return [tf,Array.from({length:120},(_,i)=>({openTime:last-(119-i)*d,open:100,high:101,low:99,close:100,volume:10}))];
    }));
    market.books.set(symbol,frames);market.frameUpdated.set(symbol,Object.fromEntries(Object.keys(durations).map(tf=>[tf,now])));
  };
  const symbols=Array.from({length:30},(_,i)=>'S'+i+'USDT');await market.watch(symbols);await settle();
  FakeSocket.sockets.forEach((s,i)=>s.event(symbols[i]));await settle();assert.equal(market.aggregate().freshCount,30);
  statuses.length=0;FakeSocket.sockets[0].terminate();await settle();
  assert.equal(market.aggregate().globalFresh,true);assert.equal(market.aggregate().freshCount,29);
  assert.equal(statuses.some(([state])=>state==='GLOBAL_MARKET_STALE'),false);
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

for(const count of [30,50])test(`${count} Watch contracts: repeated rotations close market/depth sockets, retain financial owners and count physical opens`,async t=>{
  resetModels({sequelize:{}});
  const manager=fixture(t);manager.shadow=true;
  const transport={contractStreams:manager,shadowPublicStreams:true,
    candlesWs:(s,tf,c,e)=>manager.subscribe(s,'kline_'+tf,c,e),
    shadowWs:(s,c,e,o)=>manager.subscribe(s,'aggTrade',c,e,o),
    shadowLiquidationsWs:(s,c,e)=>manager.subscribe(s,'forceOrder',c,e),
    shadowDepthWs:(s,c,e,o)=>raw(s,null,c,e,{WebSocketClass:FakeSocket,onOpen:o,
      url:service('shadow-flow').shadowUrl(s,'depth'),parseMessage:m=>m.data})};
  const market=new(service('market'))(transport,()=>{},()=>{});t.after(()=>market.stop());
  market.hydrate=async symbol=>{market.books.set(symbol,{'5m':[]});market.frameUpdated.set(symbol,Object.fromEntries(['5m','15m','1h','4h'].map(tf=>[tf,Date.now()])));};
  market.shadow.read=async()=>({openInterest:'1',time:Date.now()});
  const exits=new(service('exit'))({},{add:async()=>{}},()=>{},{watchMark:(s,c,e)=>raw.markStream(s,c,e,{WebSocketClass:FakeSocket})});
  t.after(()=>exits.stopMarkStreams());
  const positions=['S0USDT','OUTSIDEUSDT'].map((symbol,i)=>({id:i+1,symbol,mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED',openedAt:new Date(),thesis:{}}));
  for(const position of positions){exits.trackPosition(position);exits.trackPosition(position);}
  await settle();
  const markSockets=FakeSocket.sockets.filter(s=>s.url.includes('@markPrice'));
  assert.equal(markSockets.length,2,'multiple observations of the same positions do not duplicate marks');
  const open=()=>FakeSocket.sockets.filter(s=>s.readyState===1);
  let retained;
  for(let cycle=0;cycle<12;cycle++){
    const watch=['S0USDT',...Array.from({length:count-1},(_,i)=>'S'+(i+1+cycle*5)+'USDT')];
    const wanted=service('opportunity-lifecycle').subscriptionSymbols(watch,positions),before=open();
    await market.watch(wanted);await settle();
    for(const [symbol,entry]of manager.contracts){
      const streams=new URL(open().find(s=>s.url.includes('/market/stream?')&&new URL(s.url).searchParams.get('streams').startsWith(symbol.toLowerCase()+'@')).url).searchParams.get('streams').split('/');
      assert.deepEqual(streams.map(s=>s.split('@')[1]),['kline_5m','kline_1m','aggTrade','forceOrder']);
      assert.ok(streams.every(s=>s.startsWith(symbol.toLowerCase()+'@')),'no connection groups different contracts');
      assert.equal(entry.listeners.size,4);
    }
    const expected=new Set(wanted);
    for(const socket of before.filter(s=>!s.url.includes('@markPrice'))){
      const symbol=new URL(socket.url).searchParams.get('streams').split('@')[0].toUpperCase();
      assert.equal(socket.readyState,expected.has(symbol)?1:3,'retired sockets close in this rotation');
    }
    const strategic=open().filter(s=>s.url.includes('/market/stream?'));
    if(!retained)retained=strategic.find(s=>s.url.includes('streams=s0usdt@'));
    assert.equal(retained.readyState,1,'an unchanged contract is never redistributed');
    for(const socket of strategic){const symbol=new URL(socket.url).searchParams.get('streams').split('@')[0].toUpperCase();socket.event(symbol);socket.event(symbol,'1m');}
    await settle();
    for(const symbol of wanted){
      const depth=open().find(s=>s.url.includes('/public/stream?streams='+symbol.toLowerCase()+'@'));
      const now=Date.now();depth.emit('message',Buffer.from(JSON.stringify({stream:symbol.toLowerCase()+'@depth20@500ms',data:{e:'depthUpdate',s:symbol,E:now,T:now,u:cycle+1,b:[['99','1']],a:[['101','1']]}})));
    }
    for(const [i,socket]of markSockets.entries())socket.emit('message',Buffer.from(JSON.stringify({e:'markPriceUpdate',s:positions[i].symbol,E:Date.now(),p:'100'})));
    await settle();
    assert.ok(exits.markObservation('OUTSIDEUSDT'),'protection outside Watch remains fresh');
    assert.ok(market.shadow.snapshot('OUTSIDEUSDT').book,'outside owner retains auxiliary depth');
    const snapshot=raw.snapshot();
    assert.deepEqual([snapshot.strategic,snapshot.auxiliary,snapshot.protection,snapshot.connections],
      [count+1,count+1,2,2*(count+1)+2]);
    assert.equal(snapshot.connections,open().length,'counter equals independently observed physical OPEN sockets');
    const engine={market,watchRows:watch.map(symbol=>({symbol})),analysisBot:{policy:currentPolicy({watchN:count})},universe:{total:524,rows:watch.map(symbol=>({symbol,eligible:true}))}};
    assert.equal(service('market-counters').marketCounters(engine).websocketConnections,open().length,'Markets receives the physical total including outside protection');
    const constructed=FakeSocket.sockets.length;
    await market.watch(wanted);await market.shadow.poll();await settle();
    assert.equal(FakeSocket.sockets.length,constructed,'unchanged scan/poll cycles allocate no new sockets');
  }
  exits.releasePosition(positions[1]);await market.watch(market.symbols().filter(s=>s!=='OUTSIDEUSDT'));await settle();
  assert.equal(markSockets[1].readyState,3);assert.equal(raw.snapshot().connections,count*2+1);
  exits.releasePosition(positions[0]);assert.equal(raw.snapshot().protection,0);
  await market.watch([]);await settle();assert.equal(open().length,0);assert.equal(raw.snapshot().connections,0);
});
