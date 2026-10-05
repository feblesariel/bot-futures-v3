// Long-lived real Execution/BinanceService paths against a stateful fake venue.
// No .env, credentials, application server or production DB is loaded.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {executionFixture}=require('../backend/test-support/execution-fixture');
const {fixture}=require('../backend/test-support/live-resilience-fixture');
const {FaultInjector}=require('../backend/test-support/fault-injection');
const {assertLiveInvariants}=require('../backend/test-support/live-invariants');
const {uniqueTrades}=require('../backend/src/services/live-trades');
const Execution=require('../backend/src/services/execution');
const options={};for(let i=2;i<process.argv.length;i++){const [k,v]=process.argv[i].replace(/^--/,'').split('=');options[k]=v||process.argv[++i];}
const hours=Number(options.hours??0.1),interval=Number(options['interval-ms']??100),seed=Number(options.seed??47);
if(!Number.isFinite(hours)||hours<=0||hours>168||!Number.isFinite(interval)||interval<10)throw Error('Invalid mock soak options');
const repo=path.resolve(__dirname,'..'),directory=path.resolve(options.out||path.join(os.tmpdir(),'trading-v3-live-mock-soak-'+new Date().toISOString().replace(/[:.]/g,'-')));
if(directory===repo||directory.startsWith(repo+path.sep))throw Error('Output must be outside repository');fs.mkdirSync(directory,{recursive:true});
const started=performance.now(),delay=monitorEventLoopDelay({resolution:20});delay.enable();
const summary={mode:'LIVE_STATEFUL_MOCK',productionTouched:false,privateEndpoints:false,seed,startedAt:new Date().toISOString(),cycles:0,checks:0,violations:[],scenarioCounts:{},rssMin:Infinity,rssMax:0,heapMin:Infinity,heapMax:0,
  dbPool:{mode:'ISOLATED_IN_MEMORY',realSqlTested:false},wsReconnects:null,restErrors:0,reconciliationCount:0,healthTransitions:{},limitations:['Mock snapshots and synthetic positions','No production SQL/persistence durability','No full scanner or strategies','No real exchange writes']};
let stopping=false,timer,running=false;const faults=new FaultInjector(seed);
const params={type:'MARKET',side:'BUY',quantity:'100'};
async function scenario(index){
  const name=['ORDER_TIMEOUT_AFTER_ACCEPT','DB_DOWN','DB_DEADLOCK','PARTIAL_FILL','DUPLICATE_FILL','OUT_OF_ORDER_FILL','NETWORK_DOWN','REST_TIMEOUT','AUTH_FAIL','RATE_LIMIT','LEASE_LOSS','PROCESS_CRASH','RESTART','WS_DROP','STALE_MARKET'][index%15];
  summary.scenarioCounts[name]=(summary.scenarioCounts[name]||0)+1;
  if(['DUPLICATE_FILL','OUT_OF_ORDER_FILL','NETWORK_DOWN','REST_TIMEOUT','AUTH_FAIL','RATE_LIMIT','WS_DROP','STALE_MARKET'].includes(name)){
    const f=fixture();try{
      if(name==='DUPLICATE_FILL')f.trades.push({...f.trades[0]});else if(name==='OUT_OF_ORDER_FILL')f.trades.reverse();
      else if(['WS_DROP','STALE_MARKET'].includes(name)){f.e.market.fresh=()=>false;assert.equal(f.e.recoveryStatus(f.bot).marketFresh,false);f.e.market.fresh=()=>true;}
      else{const read=f.e.binance.positions;faults.inject(name,'positions');f.e.binance.positions=async()=>{faults.check('positions');return read();};await assert.rejects(f.e.reconcileLive());summary.restErrors++;}
      await f.e.reconcileLive();summary.reconciliationCount++;
      const state=f.e.reconciliationStatus(f.bot).state;assert.equal(state,'CONFIRMED');summary.healthTransitions[state]=(summary.healthTransitions[state]||0)+1;
      assertLiveInvariants({positions:[f.p],orders:f.orders,fills:uniqueTrades(f.trades),financial:{botEquity:98+f.p.netPnl}});
    }finally{f.cleanup();}
  }else{
    const injector=new FaultInjector(seed+index),f=executionFixture(injector);
    if(name==='ORDER_TIMEOUT_AFTER_ACCEPT')injector.inject(name,'afterAccept');
    if(['DB_DOWN','DB_DEADLOCK'].includes(name))injector.inject(name,'intent');
    if(name==='LEASE_LOSS')injector.inject(name,'beforePost');
    if(name==='PARTIAL_FILL')injector.inject(name,'fill',{quantity:37});
    if(name==='PROCESS_CRASH')injector.inject(name,'ackWrite');
    if(['DB_DOWN','DB_DEADLOCK','LEASE_LOSS','PROCESS_CRASH'].includes(name))await assert.rejects(f.e.order(f.p,'ENTRY',params));else await f.e.order(f.p,'ENTRY',params);
    if(['DB_DOWN','DB_DEADLOCK','LEASE_LOSS'].includes(name))assert.equal(f.venue.posts,0);
    else{if(name==='PARTIAL_FILL'){const id=f.orders[0].clientOrderId;f.venue.advance(id,42);f.venue.advance(id,21);}
      await new Execution(f.b,{add:async()=>{}},{send:async()=>{}}).order(f.p,'ENTRY',params);assert.equal(f.venue.posts,1);}
    assertLiveInvariants({orders:f.orders,fills:await f.venue.trades()});
  }
  summary.checks++;summary.cycles++;faults.trace.length=0;
}
function sample(){const m=process.memoryUsage();for(const [k,v]of [['rss',m.rss],['heap',m.heapUsed]]){summary[k+'Min']=Math.min(summary[k+'Min'],v);summary[k+'Max']=Math.max(summary[k+'Max'],v);}
  fs.appendFileSync(path.join(directory,'samples.jsonl'),JSON.stringify({at:new Date().toISOString(),runtimeSeconds:(performance.now()-started)/1000,...m,cpuMicroseconds:process.cpuUsage(),eventLoopP95Ms:delay.percentile(95)/1e6,eventLoopP99Ms:delay.percentile(99)/1e6,activeHandles:process._getActiveHandles().length,cycles:summary.cycles,reconciliationCount:summary.reconciliationCount})+'\n');}
async function finish(reason){if(stopping)return;stopping=true;clearTimeout(timer);while(running)await new Promise(r=>setTimeout(r,10));sample();delay.disable();
  Object.assign(summary,{reason,runtimeSeconds:(performance.now()-started)/1000,finishedAt:new Date().toISOString(),eventLoopP95Ms:delay.percentile(95)/1e6,eventLoopP99Ms:delay.percentile(99)/1e6,result:summary.violations.length?'FAIL':summary.cycles>=15?'PASS_SHORT_SOAK':'NOT_TESTED_INCOMPLETE_CYCLE'});
  fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({directory,...summary},null,2));if(summary.result!=='PASS_SHORT_SOAK')process.exitCode=1;
}
async function tick(){running=true;try{await scenario(summary.cycles);if(summary.cycles%100===0)sample();}catch(error){summary.violations.push({at:new Date().toISOString(),code:error.code||'INVARIANT_FAILED',message:error.message});}finally{running=false;}
  if(summary.violations.length)return finish('INVARIANT_FAILED');if(performance.now()-started>=hours*3600000)return finish('DURATION_COMPLETE');if(!stopping)timer=setTimeout(tick,interval);
}
process.on('SIGINT',()=>void finish('SIGINT'));process.on('SIGTERM',()=>void finish('SIGTERM'));
console.log(JSON.stringify({directory,pid:process.pid,hours,mode:summary.mode}));sample();void tick();
