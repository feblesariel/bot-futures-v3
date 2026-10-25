const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const Market=service('market'),rest=service('rest-candles'),durations=rest.durations;
const at=Date.UTC(2026,9,23,12,32,30),symbol='TESTUSDT';
function bars(tf,now=at,count=120){
 const d=durations[tf],last=Math.floor(now/d)*d;
 return Array.from({length:count},(_,i)=>({openTime:last-(count-1-i)*d,closeTime:last-(count-1-i)*d+d-1,open:100,high:102,low:99,close:101,volume:100}));
}
function marketWith(read){const m=new Market({candles:read});m.now=()=>at;m.fresh=()=>false;return m;}
function seed(m,tf){const rows=rest.validate(bars(tf),tf,at,60);m.books.set(symbol,{[tf]:rows});m.frameUpdated.set(symbol,{[tf]:at-1000});return rows;}
test('a WS candle during partial context hydration waits for 5m history without claiming freshness',async()=>{
 const now=Date.now(),ticks=[],m=new Market({candles:async args=>bars(args.interval,now)},(...args)=>ticks.push(args));m.now=()=>now;
 await m.hydrateFrames(symbol,['15m','1h','4h']);
 const candle={...bars('5m',now).at(-1),eventTime:now};
 assert.doesNotThrow(()=>m.update(symbol,candle));
 assert.equal(m.books.get(symbol)['5m'],undefined);
 assert.equal(m.last.has(symbol),false);assert.equal(m.eventTimes.has(symbol),false);
 assert.equal(m.features(symbol),null);
 await m.hydrateFrames(symbol,['5m']);
 assert.ok(m.books.get(symbol)['5m'].length>=60);
 m.update(symbol,candle);
 assert.equal(m.books.get(symbol)['5m'].at(-1).openTime,candle.openTime);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(ticks.length,1);
});
test('features with an observation defer until partial books have a 5m array',async()=>{
 const m=marketWith(async args=>bars(args.interval));await m.hydrateFrames(symbol,['15m']);
 assert.equal(m.features(symbol,{...bars('5m').at(-1),observedAt:at}),null);
});
for(const tf of Object.keys(durations)){
 test(tf+': current REST content accepted; forming bars are used only by 5m/15m',async()=>{
  const m=marketWith(async()=>bars(tf));await m.hydrateFrames(symbol,[tf]);
  const last=m.books.get(symbol)[tf].at(-1),closed=['1h','4h'].includes(tf);
  assert.equal(last.openTime,Math.floor(at/durations[tf])*durations[tf]-(closed?durations[tf]:0));
  assert.equal(m.frameUpdated.get(symbol)[tf],at);assert.equal(m.expiredFrames(symbol,at).includes(tf),false);
  assert.equal('closeTime' in last,false,'normalized books keep their existing OHLCV contract');
 });
 test(tf+': six-hour-old full content rejected without renewing metadata',async()=>{
  const calls=[],m=marketWith(async args=>{calls.push(args.limit);return bars(tf,at-6*3600000);});
  await assert.rejects(m.hydrateFrames(symbol,[tf]),{code:'MARKET_CONTEXT_INVALID'});
  assert.deepEqual(calls,[120]);assert.equal(m.frameUpdated.has(symbol),false);assert.equal(m.books.has(symbol),false);
  assert.ok(m.invalidFrames.has(symbol+':'+tf));
 });
 test(tf+': normal incremental response needs no additional full REST read',async()=>{
  const calls=[],m=marketWith(async args=>{calls.push(args.limit);return bars(tf).slice(-args.limit);});seed(m,tf);
  await m.hydrateFrames(symbol,[tf]);assert.deepEqual(calls,[3]);
  const rows=m.books.get(symbol)[tf];assert.equal(new Set(rows.map(c=>c.openTime)).size,rows.length);
 });
 test(tf+': closed-only response obeys the timeframe consumption rule',()=>{
  const rows=bars(tf).slice(0,-1);
  if(['1h','4h'].includes(tf))assert.equal(rest.validate(rows,tf,at,60).at(-1).openTime,rows.at(-1).openTime);
  else assert.throws(()=>rest.validate(rows,tf,at,60),{code:'MARKET_CONTEXT_INVALID'});
 });
}
for(const kind of ['one old candle','two current candles','three old candles'])test('incremental '+kind+' triggers exactly one full recovery',async()=>{
 const calls=[],m=marketWith(async args=>{calls.push(args.limit);if(args.limit===120)return bars('15m');
  return kind==='one old candle'?[bars('15m').at(-2)]:kind==='two current candles'?bars('15m').slice(-2):bars('15m',at-900000).slice(-3);
 });seed(m,'15m');await m.hydrateFrames(symbol,['15m']);assert.deepEqual(calls,[3,120]);assert.equal(m.invalidFrames.size,0);
 assert.equal(m.books.get(symbol)['15m'].at(-1).openTime,bars('15m').at(-1).openTime);
});
test('old full fallback keeps prior books/meta unchanged and context unsuitable for entry; valid recovery clears it',async()=>{
 let recovery=false;const calls=[],m=marketWith(async args=>{calls.push(args.limit);return recovery?bars('15m').slice(-args.limit):args.limit===3?[bars('15m').at(-2)]:bars('15m',at-6*3600000);});
 const previous=seed(m,'15m'),meta=structuredClone(m.frameUpdated.get(symbol));
 await assert.rejects(m.hydrateFrames(symbol,['15m']),{code:'MARKET_CONTEXT_INVALID'});
 assert.deepEqual(calls,[3,120]);assert.equal(m.books.get(symbol)['15m'],previous);assert.deepEqual(m.frameUpdated.get(symbol),meta);
 assert.ok(m.expiredFrames(symbol,at).includes('15m'));assert.equal(m.features(symbol),null);
 const engine=Object.create(service('engine').prototype),fx=require('../test-support/causal-fixture'),strategy=new(service('strategies').StrategyEngine)();
 const {op}=fx.pullback(strategy,'LONG',Date.now());engine.market=m;m.fresh=()=>true;
 assert.equal(engine.validateOpportunity(op,currentPolicy(),'PAPER').status,'REJECTED_STALE');
 recovery=true;await m.hydrateFrames(symbol,['15m']);assert.equal(m.invalidFrames.size,0);assert.equal(m.expiredFrames(symbol,at).includes('15m'),false);
});
const malformed={
 'future opening':rows=>rows.map(c=>({...c,openTime:c.openTime+900000,closeTime:c.closeTime+900000})),
 'wrong close timestamp':rows=>{rows.at(-1).closeTime++;return rows;},
 'missing close timestamp':rows=>{delete rows.at(-1).closeTime;return rows;},
 'duplicate opening':rows=>{rows[40]={...rows[39]};return rows;},
 'out of order':rows=>{[rows[40],rows[41]]=[rows[41],rows[40]];return rows;},
 'temporal gap':rows=>{rows.splice(40,1);return rows;},
 'unaligned timestamps':rows=>rows.map(c=>({...c,openTime:c.openTime+1,closeTime:c.closeTime+1})),
 'incomplete OHLC':rows=>{delete rows[40].high;return rows;},
 'invalid OHLC':rows=>{rows[40].low=103;return rows;},
 'null row':rows=>{rows[40]=null;return rows;},
 'insufficient history':rows=>rows.slice(-30)
};
for(const [name,change]of Object.entries(malformed))test('REST '+name+' fails closed instead of sorting, deduplicating or claiming freshness',async()=>{
 const m=marketWith(async()=>change(bars('15m')));await assert.rejects(m.hydrateFrames(symbol,['15m']),{code:'MARKET_CONTEXT_INVALID'});
 assert.equal(m.frameUpdated.has(symbol),false);assert.equal(m.books.has(symbol),false);
});
test('full read with only 60 rows including an open HTF bar cannot publish fewer than 60 usable bars',async()=>{
 const m=marketWith(async()=>bars('1h',at,60));await assert.rejects(m.hydrateFrames(symbol,['1h']),{code:'MARKET_CONTEXT_INVALID'});
});
test('receipt timestamp cannot hide six-hour-old content or a backward local clock',()=>{
 const m=marketWith(async()=>[]);for(const tf of Object.keys(durations)){
  m.books.set(symbol,{...(m.books.get(symbol)||{}),[tf]:bars(tf,at-6*3600000)});
 }m.frameUpdated.set(symbol,Object.fromEntries(Object.keys(durations).map(tf=>[tf,at])));
 assert.ok(m.expiredFrames(symbol,at).includes('5m'));assert.ok(m.expiredFrames(symbol,at).includes('15m'));
 assert.equal(m.expiredFrames(symbol,at-1).length,4);
});
test('failed indispensable frame prevents partial publishing; crossing a bar boundary also fails closed',async()=>{
 const m=marketWith(async args=>bars(args.interval,args.interval==='15m'?at-6*3600000:at));
 await assert.rejects(m.hydrateFrames(symbol,['5m','15m']),{code:'MARKET_CONTEXT_INVALID'});assert.equal(m.frameUpdated.has(symbol),false);
 let time=at;const n=marketWith(async args=>{if(args.limit===3)return [];time=Math.floor(at/900000)*900000+900000;return bars('15m');});seed(n,'15m');n.now=()=>time;
 await assert.rejects(n.hydrateFrames(symbol,['15m']),{code:'MARKET_CONTEXT_INVALID'});assert.equal(n.frameUpdated.get(symbol)['15m'],at-1000);
});
test('healthy WS context remains authoritative over old REST; forgotten symbols release invalid state',async()=>{
 const m=marketWith(async()=>bars('5m',at-6*3600000)),previous=seed(m,'5m');m.fresh=()=>true;
 await m.hydrateFrames(symbol,['5m']);assert.equal(m.books.get(symbol)['5m'],previous);assert.equal(m.frameUpdated.get(symbol)['5m'],at-1000);
 m.invalidFrames.add(symbol+':15m');m.forget(symbol);assert.equal(m.invalidFrames.size,0);
});
test('a rollback relative to accepted context is never published',async()=>{
 const m=marketWith(async()=>bars('15m')),previous=seed(m,'15m');
 // Even a response apparently current for the clock cannot replace newer accepted data.
 previous.push({...previous.at(-1),openTime:previous.at(-1).openTime+900000});
 const before=structuredClone(previous);await assert.rejects(m.hydrateFrames(symbol,['15m']),{code:'MARKET_CONTEXT_INVALID'});
 assert.deepEqual(m.books.get(symbol)['15m'],before);assert.equal(m.frameUpdated.get(symbol)['15m'],at-1000);
});
test('a fallback crossing a boundary in another timeframe cannot renew either frame',async()=>{
 let time=at;const m=marketWith(async args=>{
  if(args.interval==='15m')return bars('15m');
  if(args.limit===3)return [];
  time=Math.floor(at/900000)*900000+900000;return bars('5m',time);
 });seed(m,'5m');m.now=()=>time;
 await assert.rejects(m.hydrateFrames(symbol,['5m','15m']),{code:'MARKET_CONTEXT_INVALID'});
 assert.equal(m.frameUpdated.get(symbol)['5m'],at-1000);assert.equal(m.frameUpdated.get(symbol)['15m'],undefined);
});
