const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers'),fx=require('../test-support/causal-fixture');
const Scanner=service('scanner'),Market=service('market');
const duration={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
// Raw REST fixtures include Binance's inclusive close timestamp; books retain OHLCV.
function bars(tf,now,count=120){const d=duration[tf],start=Math.floor(now/d)*d;return Array.from({length:count},(_,i)=>({openTime:start-(count-1-i)*d,closeTime:start-(count-1-i)*d+d-1,open:100+i*.01,high:101+i*.01,low:99+i*.01,close:100.5+i*.01,volume:100+i}));}
for(const count of [30,40,50])test('Active Watch '+count+' / 250: minimum residence, rotation, unavailable contracts and hard maximum',()=>{
 const scanner=new Scanner(),rows=Array.from({length:250},(_,i)=>({symbol:'S'+String(i).padStart(3,'0'),eligible:true,watchPriorityScore:250-i})),initial=scanner.choose(rows,new Map(),count,600000,fx.at),current=new Map(initial.map(r=>[r.symbol,fx.at]));
 assert.equal(initial.length,count);const reversed=rows.map(r=>({...r,watchPriorityScore:251-r.watchPriorityScore,eventPromotion:true}));
 const retained=scanner.choose(reversed,current,count,600000,fx.at+599999);assert.deepEqual(new Set(retained.map(r=>r.symbol)),new Set(initial.map(r=>r.symbol)));
 const rotated=scanner.choose(reversed,current,count,600000,fx.at+600000);assert.equal(rotated.length,count);assert.equal(rotated.some(r=>current.has(r.symbol)),false);
 const missing=scanner.choose(reversed.filter(r=>r.symbol!==initial[0].symbol),current,count,600000,fx.at+1000);assert.equal(missing.length,count);assert.equal(missing.some(r=>r.symbol===initial[0].symbol),false);
 assert.equal(scanner.choose(rows,new Map(),1000,600000,fx.at).length,50);
});
test('incremental hydration matches full candles and indicator inputs without extra requests or higher concurrency',async()=>{
 const now=Date.now(),calls=[],all=Object.fromEntries(Object.keys(duration).map(tf=>[tf,bars(tf,now)]));
 const market=new Market({candles:async args=>{calls.push(args);return all[args.interval].slice(-args.limit);}});market.now=()=>now;market.fresh=()=>false;
 await market.hydrate('TESTUSDT');assert.ok(calls.every(c=>c.limit===120));calls.length=0;
 const original=structuredClone(market.books.get('TESTUSDT'));
 await market.hydrateFrames('TESTUSDT',Object.keys(duration));assert.equal(calls.length,4);assert.ok(calls.every(c=>c.limit===3));assert.deepEqual(market.books.get('TESTUSDT'),original);
 const observation={...market.books.get('TESTUSDT')['5m'].at(-1),observedAt:now},f=market.features('TESTUSDT',observation);assert.ok(f);for(let i=0;i<10;i++)assert.deepEqual(market.features('TESTUSDT',observation)['5m'],f['5m']);
 assert.ok(market.featureCache.hits>=40);
});
test('unchanged current observation uses indicator cache; middle candle correction invalidates it',()=>{
 const now=Date.now(),market=new Market({});market.books.set('TESTUSDT',Object.fromEntries(Object.keys(duration).map(tf=>[tf,bars(tf,now).filter(c=>!['1h','4h'].includes(tf)||c.openTime+duration[tf]<=now)])));market.frameUpdated.set('TESTUSDT',Object.fromEntries(Object.keys(duration).map(tf=>[tf,now])));
 const last=market.books.get('TESTUSDT')['5m'].at(-1),observation={...last,observedAt:now};assert.ok(market.features('TESTUSDT',observation));const misses=market.featureCache.misses;
 for(let i=0;i<25;i++)assert.ok(market.features('TESTUSDT',observation));assert.equal(market.featureCache.misses,misses);
 const changed=[...market.books.get('TESTUSDT')['5m']];changed[100]={...changed[100],close:changed[100].close+.2};market.books.get('TESTUSDT')['5m']=changed;
 market.features('TESTUSDT',observation);assert.ok(market.featureCache.misses>misses);
});
test('late REST cannot overwrite healthy individual WS observations',async()=>{
 const now=Date.now(),market=new Market({candles:async()=>bars('5m',now)});market.now=()=>now;market.fresh=()=>true;
 const ws=bars('5m',now);ws.at(-1).close=110;market.books.set('TESTUSDT',{'5m':ws});market.frameUpdated.set('TESTUSDT',{'5m':now-1000});
 await market.hydrateFrames('TESTUSDT',['5m']);assert.equal(market.books.get('TESTUSDT')['5m'],ws);assert.equal(market.frameUpdated.get('TESTUSDT')['5m'],now-1000);
});
test('protection first useful mark, reconnect gap, queue timing and cleanup are in-memory only',async()=>{
 resetModels({sequelize:{}});const Exit=service('exit'),now=Date.now(),p={id:1,symbol:'TESTUSDT',mode:'LIVE',side:'LONG',status:'OPEN_PROTECTED',managedByBot:true,openedAt:new Date(now-100),thesis:{entryFilledAt:new Date(now-100).toISOString()},exitState:{}};
 const exit=new Exit({closing:new Set()},{add:async()=>{}});exit.trackPosition(p,now-90);assert.equal(exit.observedPositions.get(1).markCoverage.firstValidAt,null);
 const send=(time,price=100)=>exit.onMarkPrice(p.symbol,{price,eventTime:time,receivedAt:time});
 await send(now-80);await send(now-70);await send(now-40);const coverage=exit.observedPositions.get(1).markCoverage;
 assert.equal(coverage.firstDelayMs,10);assert.equal(coverage.maxEventGapMs,30);assert.equal(coverage.maxReceivedGapMs,30);
 await send(now-60);assert.equal(coverage.lastReceivedAt,now-40,'older mark is rejected');
 assert.ok(service('technical-metrics').metrics.snapshot().timingsMs.protectionMarkQueue.count>=3);
 exit.releasePosition(p);assert.equal(exit.observedPositions.size,0);assert.equal(exit.markStreams.size,0);
});
test('technical view exposes bounded mark coverage and cache counters without SQL or financial reconstruction',()=>{
 const now=Date.now(),coverage={requestedAt:now-1000,firstValidAt:null,lastReceivedAt:null},market={globalFresh:true,state:'HEALTHY',health:'HEALTHY',symbols:{},individualStreams:{connections:0}};
 const engine={analysisBot:{state:'STOPPED',mode:'PAPER'},watchRows:[],universe:{rows:[],total:0},market:{snapshot:()=>market,transport:()=>({}),featureCache:{hits:10,misses:5}},binance:{},exits:{observedPositions:new Map([[1,{position:{id:1,symbol:'TESTUSDT',status:'OPEN_PROTECTED',mode:'PAPER'},markCoverage:coverage}]])}};
 const view=new(service('technical-observability'))(engine,{snapshot:()=>({})},{}).snapshot();assert.equal(view.readOnly,true);assert.equal(view.indicatorCache.hits,10);assert.ok(view.positionMarks[0].coverage.awaitingFirstMs>=1000);assert.equal(coverage.firstValidAt,null);
});

test('a broken incremental window recovers with one budgeted full read; a long gap uses full hydration directly',async()=>{
 const now=Date.now(),calls=[],full=bars('15m',now),market=new Market({candles:async args=>{calls.push(args.limit);return args.limit===3?[full.at(-1)]:full;}});market.now=()=>now;market.fresh=()=>false;
 market.books.set('TESTUSDT',{'15m':full.slice(0,-1)});await market.hydrateFrames('TESTUSDT',['15m']);assert.deepEqual(calls,[3,120]);assert.deepEqual(market.books.get('TESTUSDT')['15m'],full.map(({closeTime,...c})=>c));
 calls.length=0;market.books.set('TESTUSDT',{'15m':full.map(c=>({...c,openTime:c.openTime-10*duration['15m']}))});await market.hydrateFrames('TESTUSDT',['15m']);assert.deepEqual(calls,[120]);
});
test('routine discovery reuses confirmed configuration; financial persistence reads durable configuration',async()=>{
 const Engine=service('engine'),engine=Object.create(Engine.prototype),bot={mode:'PAPER',policy:currentPolicy()},op={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG'};let configReads=0;
 Object.assign(engine,{config:async()=>{configReads++;return bot;},persistenceHealth:()=>({run:(_c,fn)=>fn()}),persistOpportunityEpisode:async(_op,status,context)=>{assert.equal(context,bot);return {status};}});
 await engine.persistOpportunity(op,'WATCHING',bot);assert.equal(configReads,0);await engine.persistOpportunity(op,'READY');assert.equal(configReads,1);
});
