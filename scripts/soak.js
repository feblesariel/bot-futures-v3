// Public Binance market + real PAPER execution/accounting, entirely in memory.
// This is an execution/market soak; it does not certify production SQL/scanner.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { isolatedStore } = require('../backend/test-support/isolated-store');
const store = isolatedStore(); // Must precede every application import.
const Market = require('../backend/src/services/market'), stream = require('../backend/src/services/candle-stream');
const Execution = require('../backend/src/services/execution');
const { assertAccountingInvariants } = require('../backend/src/services/accounting-invariants');
const args = Object.fromEntries(process.argv.slice(2).map(arg=>{const [key,...value]=arg.replace(/^--/,'').split('=');return[key,value.join('=')||true];}));
// Accept both --hours=24 and --hours 24.
for(let i=2;i<process.argv.length-1;i++)if(/^--(hours|out|sample-ms|symbol)$/.test(process.argv[i])&&!process.argv[i+1].startsWith('--'))args[process.argv[i].slice(2)]=process.argv[i+1];
const hours = Number(args.hours ?? 0.1), symbol = String(args.symbol || 'BTCUSDT').toUpperCase(), sampleMs = Number(args['sample-ms'] || 10000);
if(!Number.isFinite(hours)||hours<=0||hours>168||!/^\w{3,20}USDT$/.test(symbol)||sampleMs<100)throw Error('Invalid soak options');
const directory = path.resolve(args.out || path.join(os.tmpdir(),'trading-v3-soak-'+new Date().toISOString().replace(/[:.]/g,'-')));
const repo = path.resolve(__dirname,'..');
if(directory===repo||directory.startsWith(repo+path.sep))throw Error('Soak output must be outside the repository');
fs.mkdirSync(directory,{recursive:true});
const startedAt = new Date(), started = performance.now(), duration = hours*3600000, loop = monitorEventLoopDelay({resolution:20}); loop.enable();
const summary = { mode:'PAPER_PUBLIC_MARKET', productionTouched:false, privateEndpoints:false, startedAt:startedAt.toISOString(),
  plannedHours:hours, samples:0, ticks:0, paperTrades:0, invariantChecks:0, invariantViolations:[], restErrors:0,
  wsErrors:0, healthTransitions:[], rssMin:Infinity,rssMax:0,heapMin:Infinity,heapMax:0, activeHandlesMax:0,
  dbPool:{mode:'ISOLATED_IN_MEMORY',realSqlTested:false}, opportunities:{mode:'SYNTHETIC_EXECUTION_PROBE',strategyScannerTested:false} };
const events = { async add(type,message,level,metadata) { return store.models.Event.create({type,message,level,metadata}); } };
const execution = new Execution(new Proxy({}, {get(){throw Error('PRIVATE_BINANCE_FORBIDDEN');}}),events,{send:async()=>{}});
let market, sampleTimer, work = Promise.resolve(), stopping=false, lastHealth, lastProbe=0, paperPosition, observedPrice;
const bot = store.row({id:1,singletonKey:1,mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,paperInitialEquity:10000,paperBalance:10000});
store.data.Configuration.push(bot);
const policy = {...require('../backend/src/services/policy').factoryPolicy(),paperFeePct:0.045,paperSlippagePct:0};
async function publicCandles(params) {
  const url = new URL('https://fapi.binance.com/fapi/v1/klines');for(const [key,value]of Object.entries(params))url.searchParams.set(key,String(value));
  try { const response=await fetch(url,{signal:AbortSignal.timeout(12000)});if(!response.ok)throw Object.assign(Error('Public REST failed'),{code:'HTTP_'+response.status});return await response.json(); }
  catch(error) { summary.restErrors++;throw error; }
}
async function probe(price) {
  if(!Number.isFinite(price)||price<=0||!market.fresh(symbol))return;
  observedPrice=price;
  if(!paperPosition){
    paperPosition=await store.models.Position.create({mode:'PAPER',paperGeneration:1,symbol,settlementAsset:'USDT',managedByBot:true,
      strategy:'SOAK_EXECUTION_PROBE',side:'LONG',quantity:0.001,remainingQuantity:0.001,leverage:1,stopPrice:price*0.98,currentStop:price*0.98,
      targetPrice:price*1.04,openedAt:new Date(),fees:0,grossPnl:0,funding:0,netPnl:0,thesis:{},policySnapshot:policy});
    await execution.openPaper(paperPosition,{direction:'LONG',entryReference:price,stopPrice:price*0.98,targetCandidates:[price*1.04]},
      {quantity:0.001,leverage:1},policy,{entry:price,slippagePct:0,cost:{source:'SOAK_PUBLIC_PRICE'},risk:{accepted:true}});
    lastProbe=performance.now(); summary.paperTrades++;
  } else if(performance.now()-lastProbe>=60000){
    await execution.closePaper(paperPosition,price,'SOAK_OBSERVED_PRICE',1,{spreadPct:0,topBookNotional:1000000});paperPosition=null;
  }
  const views=store.data.Position.filter(p=>p.status==='OPEN_PROTECTED').map(p=>({id:p.id,currentPrice:price,unrealizedPnl:(price-p.entryPrice)*p.remainingQuantity}));
  assertAccountingInvariants({bot,positions:store.data.Position,orders:store.data.Order,fills:store.data.Fill,views});summary.invariantChecks++;
  // Bound the harness ledger while preserving its cumulative simulated balance.
  if(store.data.Position.length>50&&!paperPosition){store.data.Position.length=0;store.data.Order.length=0;store.data.Fill.length=0;bot.paperInitialEquity=bot.paperBalance;}
  if(store.data.Event.length>200)store.data.Event.splice(0,store.data.Event.length-200);
}
function sample(){const memory=process.memoryUsage(),cpu=process.cpuUsage();summary.samples++;
  for(const [key,v]of [['rss',memory.rss],['heap',memory.heapUsed]]){summary[key+'Min']=Math.min(summary[key+'Min'],v);summary[key+'Max']=Math.max(summary[key+'Max'],v);}
  const health=market.snapshot();if(lastHealth!==health.state){summary.healthTransitions.push({at:new Date().toISOString(),state:health.state});lastHealth=health.state;}
  const handles=process._getActiveHandles().length;summary.activeHandlesMax=Math.max(summary.activeHandlesMax,handles);
  const metric={at:new Date().toISOString(),runtimeSeconds:(performance.now()-started)/1000,...memory,cpu,eventLoopP95Ms:loop.percentile(95)/1e6,eventLoopP99Ms:loop.percentile(99)/1e6,
    activeHandles:handles,wsStreams:market.streams.size,wsListeners:[...market.streams.values()].map(close=>close.diagnostics?.()||{listeners:'UNAVAILABLE'}),watchdog:!!market.watchdog,recycle:!!market.recycle,wsReconnects:market.reconnects,
    restErrors:summary.restErrors,wsErrors:summary.wsErrors,health:health.state,books:market.books.size,invariantChecks:summary.invariantChecks};
  fs.appendFileSync(path.join(directory,'samples.jsonl'),JSON.stringify(metric)+'\n');
  if(performance.now()-started>=duration)void finish('DURATION_COMPLETE');
}
async function finish(reason){if(stopping)return;stopping=true;clearInterval(sampleTimer);market.stop();await work.catch(()=>{});loop.disable();
  Object.assign(summary,{reason,finishedAt:new Date().toISOString(),runtimeSeconds:(performance.now()-started)/1000,wsReconnects:market.reconnects,eventLoopP95Ms:loop.percentile(95)/1e6,eventLoopP99Ms:loop.percentile(99)/1e6,
    result:summary.invariantViolations.length?'FAIL':summary.ticks&&summary.invariantChecks?'PASS_SHORT_SOAK':'NOT_TESTED_NO_MARKET_DATA'});
  fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({directory,...summary},null,2));
  if(summary.result!=='PASS_SHORT_SOAK')process.exitCode=1;
}
market=new Market({candles:publicCandles,candlesWs:(s,i,callback,error)=>stream(s,i,callback,error)},(s,row)=>{
  summary.ticks++;work=work.then(()=>stopping?undefined:probe(Number(row.close))).catch(error=>{summary.invariantViolations.push({at:new Date().toISOString(),code:error.code||'SOAK_ERROR',message:error.message});void finish('INVARIANT_FAILED');});
},(state,reason)=>{if(state==='ERROR')summary.wsErrors++;});
process.on('SIGINT',()=>void finish('SIGINT'));process.on('SIGTERM',()=>void finish('SIGTERM'));
sampleTimer=setInterval(sample,sampleMs);
void market.watch([symbol]).catch(()=>{});
console.log(JSON.stringify({directory,pid:process.pid,mode:summary.mode,hours}));
