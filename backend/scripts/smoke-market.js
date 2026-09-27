const assert=require('node:assert/strict');
const MarketService=require('../src/services/market');

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const rows=Array.from({length:120},(_,index)=>({openTime:Date.now()-((120-index)*300000),open:100+index*.1,high:102+index*.1,low:99+index*.1,close:101+index*.1,volume:1000+index}));

function fakeBinance(delay=0){
  const fake={active:0,maxActive:0,opened:0,closed:0,callbacks:new Map(),async candles(){if(delay)await wait(delay);return rows;},candlesWs(symbol,interval,callback){
    fake.active++;fake.opened++;fake.maxActive=Math.max(fake.maxActive,fake.active);fake.callbacks.set(symbol,callback);
    let closed=false;
    return ()=>{if(closed)return;closed=true;fake.active--;fake.closed++;if(fake.callbacks.get(symbol)===callback)fake.callbacks.delete(symbol);};
  }};
  return fake;
}

async function main(){
  const fake=fakeBinance(),market=new MarketService(fake,()=>{});
  try{
    await Promise.all([market.watch(['BTCUSDT','ETHUSDT']),market.watch(['BTCUSDT','ETHUSDT'])]);
    assert.equal(fake.active,2);assert.equal(fake.opened,2);assert.ok(market.watchdog);assert.ok(market.recycle);
    for(const symbol of ['BTCUSDT','ETHUSDT'])fake.callbacks.get(symbol)({...rows.at(-1),startTime:rows.at(-1).openTime});
    assert.equal(market.snapshot().state,'CONNECTED');
    const staleCallback=fake.callbacks.get('BTCUSDT');
    await market.reconnect('SMOKE');
    assert.equal(fake.active,2);assert.equal(fake.maxActive,2);assert.equal(market.reconnects,1);
    staleCallback({...rows.at(-1),startTime:rows.at(-1).openTime});
    assert.equal(market.last.has('BTCUSDT'),false,'old socket callback must not update the new generation');
    await market.watch(['ETHUSDT']);
    assert.equal(fake.active,1);assert.deepEqual(market.snapshot().watched,['ETHUSDT']);
  }finally{market.stop();}
  assert.equal(fake.active,0);assert.equal(market.watchdog,null);assert.equal(market.recycle,null);

  const slow=fakeBinance(40),slowMarket=new MarketService(slow,()=>{});
  const inFlight=slowMarket.watch(['SOLUSDT']);
  await wait(5);slowMarket.stop();await inFlight;
  assert.equal(slow.active,0,'a stopped market must not reopen after pending REST hydration');
  assert.equal(slowMarket.snapshot().state,'DISCONNECTED');

  const racing=fakeBinance(10),racingMarket=new MarketService(racing,()=>{});
  try{
    await racingMarket.watch(['BTCUSDT']);
    await Promise.all([racingMarket.reconnect('RACE'),racingMarket.watch(['ETHUSDT'])]);
    assert.deepEqual(racingMarket.snapshot().watched,['ETHUSDT']);
    assert.equal(racing.active,1);assert.equal(racing.maxActive,1);
  }finally{racingMarket.stop();}
  assert.equal(racing.active,0);
  console.log(JSON.stringify({parallelWatchSockets:2,reconnects:market.reconnects,maxSimultaneousSockets:fake.maxActive,closedSockets:fake.closed,watchReconnectRace:'safe',stopDuringHydration:'safe',watchdogCleaned:true,recycleCleaned:true},null,2));
}

main().catch(error=>{console.error('Market lifecycle smoke failed:',error.message);process.exitCode=1;});
