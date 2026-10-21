// Explicit bounded synthetic replay. No .env, real DB, Binance or trading execution.
const assert=require('node:assert/strict');
const {monitorEventLoopDelay,performance}=require('node:perf_hooks');
const {service,currentPolicy,resetModels}=require('../test/helpers');
const {FakeSocket}=require('./fake-combined-streams');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const duration={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
const now=Date.now();
function bars(interval){return Array.from({length:120},(_,i)=>{const close=['1h','4h'].includes(interval)?100:100+Math.sin(i*.8)*.15;return {openTime:Math.floor(now/duration[interval])*duration[interval]-(119-i)*duration[interval],open:close,high:close+.5,low:close-.5,close,volume:1000};});}
async function run(count){
  let reads=0,writes=0,rest=0,evaluations=0;
  resetModels({sequelize:{},Opportunity:{findAll:async()=>{reads++;return[];}},Configuration:{findOne:async()=>{reads++;return bot;}}});
  const policy=currentPolicy(),bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,policy,toJSON(){return {...this};}};
  const shared=new(service('shared-streams').SharedStreams)({WebSocketClass:FakeSocket,controlMs:0,connectMs:0,recycleMs:0});
  const transport={sharedStreams:shared,shadowPublicStreams:true,candles:async({interval})=>{rest++;return bars(interval);},
    candlesWs:(s,i,cb,err)=>shared.subscribe(s.toLowerCase()+'@kline_'+i,d=>cb(service('candle-stream').parseKline(s,i,d)),err),
    shadowWs:(s,cb,err,onOpen)=>shared.subscribe(s.toLowerCase()+'@aggTrade',cb,err,{onOpen}),
    shadowLiquidationsWs:(s,cb,err)=>shared.subscribe(s.toLowerCase()+'@forceOrder',cb,err),
    shadowDepthWs:(s,cb,err,onOpen)=>shared.subscribe(s.toLowerCase()+'@depth20@500ms',cb,err,{route:'public',onOpen})};
  const Engine=service('engine'),e=Object.create(Engine.prototype),symbols=Array.from({length:count},(_,i)=>'S'+i+'USDT');
  const market=new(service('market'))(transport,(s,c)=>e.onTick(s,c),(_state,_message,error)=>{if(error)throw error;});
  market.shadow.read=async()=>({openInterest:'1',time:Date.now()});
  const strategy=new(service('strategies').StrategyEngine)(),detected=strategy.detectDetailed.bind(strategy),invocations={MEAN_REVERSION:0,TREND_PULLBACK:0,BREAKOUT:0};
  for(const [name,method]of Object.entries({MEAN_REVERSION:'meanReversion',TREND_PULLBACK:'trendPullback',BREAKOUT:'breakout'})){const original=strategy[method].bind(strategy);strategy[method]=(...args)=>{invocations[name]++;return original(...args);};}
  strategy.detectDetailed=(...args)=>{evaluations++;return detected(...args);};
  Object.assign(e,{market,binance:transport,strategies:strategy,pendingTicks:new Map(),tickBusy:new Set(),analysisBusy:new Set(),features:new Map(),regimes:new Map(),diagnosticSlots:new Map(),opportunities:new Map(),positionIndexReady:true,
    analysisBot:bot,config:async()=>{reads++;return bot;},activeEpisodeCache:{key:'PAPER:USDT:1',rows:[]},
    universe:{get:s=>({symbol:s,eligible:true,settlementAsset:'USDT',quoteVolume:1e8,spreadPct:.01,funding:0})},execution:{reconciling:false},
    exits:{observedPositions:new Map(),observeCandle(){},onPrice:async()=>assert.fail('empty symbol queried positions')},
    restoreStrategyEpisodes:async()=>{},strategyTransitions:async()=>{},measurementContext:async b=>({...b,accountingPeriod:{generation:1}}),
    learningStatistics:async()=>{},persistenceHealth:()=>({success(){},failure(error){throw error;}}),journal:async()=>{writes++;},persistOpportunity:async()=>assert.fail('fixture must not execute signals')});
  e.tickScheduler=new(service('market-work').MarketWork)((s,c)=>e.processTick(s,c),{priority:()=>false,onOverload:(s,r)=>assert.fail(s+':'+r)});
  try{
    await market.watch(symbols);for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));
    // Warm all 5m owners before measurement. Every symbol has a complete fresh context.
    let sent=0;const ids=new Map();function send(){const time=Date.now();sent++;for(const g of shared.groups)for(const stream of g.desired){const s=stream.split('@')[0].toUpperCase();
      if(stream.includes('@kline_1m')){const t=Math.floor(time/60000)*60000;g.socket.event(stream,{e:'kline',s,E:time,k:{s,i:'1m',t,T:t+59999,o:100,h:101,l:99,c:100,v:1000,x:false}});}
      else if(stream.includes('@aggTrade')){for(let j=0;j<4;j++){const id=(ids.get(stream)||0)+1;ids.set(stream,id);g.socket.event(stream,{e:'aggTrade',s,E:time,T:time,a:id,p:'100',q:'1',m:false});}}
      else if(stream.includes('@depth20')){const id=(ids.get(stream)||0)+1;ids.set(stream,id);if(sent%2===0)g.socket.event(stream,{e:'depthUpdate',s,E:time,T:time,u:id,pu:id-1,b:[['99','2']],a:[['101','2']]});}
      else if(stream.includes('@kline_5m')){const b=market.books.get(s)['5m'].at(-1);g.socket.event(stream,{e:'kline',s,E:time,k:{s,i:'5m',t:b.openTime,T:b.openTime+299999,o:b.open,h:b.high,l:b.low,c:b.close+(sent%2?1:-1)*.00001,v:b.volume+.001,x:false}});}
    }}
    send();for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r));await e.tickScheduler.idle();
    const lag=monitorEventLoopDelay({resolution:10});lag.enable();const cpu=process.cpuUsage(),start=performance.now(),before=evaluations;let batches=0;
    while(performance.now()-start<3000){send();batches++;await sleep(Math.max(0,start+batches*250-performance.now()));}
    await e.tickScheduler.idle();const elapsed=performance.now()-start,usage=process.cpuUsage(cpu);lag.disable();
    assert.equal(symbols.filter(s=>market.fresh(s)&&market.timeframeFresh(s)).length,count);
    assert.equal(e.tickScheduler.snapshot().overload,0);assert.equal(reads,0,'idle discovery must not issue a SELECT per tick');
    assert.equal(evaluations-before,count*batches,'each accepted event was evaluated in this load envelope');
    assert.ok(invocations.MEAN_REVERSION>=count);
    // A second context pass exercises the other two actual historical detector functions for every symbol.
    for(const s of symbols)for(const tf of ['1h','4h'])market.books.get(s)[tf]=market.books.get(s)[tf].map((b,i)=>({...b,open:100+i*.1,close:100+i*.1,high:101+i*.1,low:99+i*.1}));
    for(const s of symbols){market.featureCache.forget(s);const f=market.features(s),regime=service('regime').classify(f);strategy.detectDetailed(s,regime,f,e.universe.get(s),policy);}
    assert.ok(invocations.TREND_PULLBACK>=count);assert.ok(invocations.BREAKOUT>=count);
    return {symbols:count,fresh:count,evaluations:evaluations-before-count,batches,actualDetectorCalls:invocations,connections:shared.snapshot().connections,messages:shared.snapshot().messages,
      cpuOneCorePct:(usage.user+usage.system)/1000/elapsed*100,rssMiB:process.memoryUsage().rss/2**20,heapMiB:process.memoryUsage().heapUsed/2**20,
      eventLoopMs:{p95:lag.percentile(95)/1e6,p99:lag.percentile(99)/1e6,max:lag.max/1e6},queue:e.tickScheduler.snapshot(),restHydration:rest,mockedSqlReads:reads,mockedJournalCalls:writes,
      limitations:'SYNTHETIC_3S_NO_LIVE_NETWORK_NO_SQL_LATENCY_NO_EXECUTION_NO_PHYSICAL_GROWTH'};
  }finally{market.stop();shared.stop();}
}
(async()=>{const selected=Number(process.argv.find(a=>a.startsWith('--symbols='))?.split('=')[1]);if(selected){console.log(JSON.stringify(await run(selected)));return;}const {spawn}=require('node:child_process');for(const n of [25,100,192]){const p=spawn(process.execPath,[__filename,'--symbols='+n],{windowsHide:true,stdio:'inherit'});const code=await new Promise(resolve=>p.once('exit',resolve));assert.equal(code,0);}})().catch(error=>{console.error(error);process.exitCode=1;});
