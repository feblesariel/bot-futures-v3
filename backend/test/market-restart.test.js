const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,currentPolicy}=require('./helpers');
const Engine=service('engine'),profiles=service('risk-profiles'),policies=service('policy-context');
const cfg=require('../src/config'),symbols=['TESTUSDT','OTHERUSDT'];
function bars(tf){
 const duration=service('rest-candles').durations[tf],last=Math.floor(Date.now()/duration)*duration;
 return Array.from({length:120},(_,i)=>({openTime:last-(119-i)*duration,closeTime:last-(119-i)*duration+duration-1,open:100,high:102,low:99,close:101,volume:100}));
}
function fixture(profile='AGGRESSIVE'){
 cfg.databaseLeaseReady=true;cfg.liveEnabled=false;
 const bot=row.configuration({mode:'PAPER',state:'STOPPED',revision:1,settlementAsset:'USDT',paperGeneration:1,paperBalance:10000,
  policy:service('policy').mergePolicy(profiles.applyPreset(currentPolicy({allocatedCapital:10000}),profile))});
 const events=[],active=new Map(),all=[],pending=new Set(),ticks=[];let scans=0,maxStreams=0;
 resetModels({sequelize:{authenticate:async()=>{}},Configuration:{findOne:async()=>bot},
  Position:{findAll:async()=>[],count:async()=>0},Order:{findAll:async()=>[]},
  RiskState:{findOrCreate:async()=>[row({baseEquity:10000,peakEquity:10000,state:'NORMAL'})]},
  Event:{findOne:async()=>null}});
 let engine;
 const candle=()=>({...bars('5m').at(-1),eventTime:Date.now()});
 const later=work=>{const timer=setTimeout(()=>{pending.delete(timer);work();},5);pending.add(timer);};
 const binance={ensureExchangeInfo:async()=>{},candles:async args=>{
  if(args.interval==='5m'){
   const stream=active.get(args.symbol+':5m');
   if(stream){
    assert.equal(engine.market.books.get(args.symbol)['5m'],undefined);
    stream.callback(candle()); // Real race: context exists, first 5m REST read is still pending.
    assert.equal(engine.market.last.has(args.symbol),false,'incomplete context cannot claim WS freshness');
    later(()=>{if(active.get(args.symbol+':5m')===stream)stream.callback(candle());});
   }
  }
  return bars(args.interval);
 },candlesWs:(symbol,interval,callback)=>{
  const key=symbol+':'+interval;assert.equal(active.has(key),false,'no duplicate subscription');
  const entry={callback,closed:false};active.set(key,entry);all.push(entry);maxStreams=Math.max(maxStreams,active.size);
  const close=()=>{entry.closed=true;if(active.get(key)===entry)active.delete(key);};
  close.diagnostics=()=>({state:entry.closed?'CLOSED':'OPEN',subscribed:!entry.closed});return close;
 }};
 engine=new Engine(binance,{add:async(type,message,level,metadata)=>events.push({type,message,level,metadata})},{send:async()=>{}},{});
 engine.config=async()=>bot;engine.snapshot=async()=>({state:bot.state});
 engine.financial=async()=>({capital:10000,accountEquity:10000,botEquity:10000,initialEquity:10000,accountAvailable:10000,peakBotEquity:10000});
 engine.onTick=async(symbol,observation)=>ticks.push({symbol,observation});
 engine.execution.open=()=>assert.fail('entry execution forbidden in restart tests');
 engine.performScan=async()=>{
  scans++;engine.watchRows=symbols.map(symbol=>({symbol}));
  for(const symbol of symbols)await engine.market.hydrateFrames(symbol,['15m','1h','4h']);
  engine.lastScan=new Date();
 };
 const save=async name=>{
  if(engine.stopping||engine.starting||engine.contextBusy)throw Object.assign(Error('engine transition pending'),{code:'CONTEXT_BUSY'});
  assert.equal(bot.state,'STOPPED');engine.contextBusy=true;
  try{
   policies.assertRevision(bot,bot.revision);
   const policy=service('policy').mergePolicy(profiles.applyPreset(policies.contextPolicy(bot,bot.mode),name));
   engine.validatePolicy(policy);const environmentPolicies=policies.savedEnvironments(bot,policy);
   await bot.update({policy,environmentPolicies,revision:bot.revision+1});engine.confirmedConfig(bot);
  }finally{engine.contextBusy=false;}
 };
 const close=async()=>{
  clearInterval(engine.scanTimer);clearInterval(engine.reconcileTimer);engine.market.stop();
  for(const timer of pending)clearTimeout(timer);pending.clear();
  await Promise.allSettled([...(engine.shutdownJobs||[])]);
 };
 return {engine,bot,active,all,events,ticks,save,close,counts:()=>({scans,maxStreams})};
}
function assertProfile(f,name){
 const policy=f.engine.policy(f.bot);
 for(const key of profiles.controlledFields)assert.equal(policy[key],profiles.presets[name][key],key);
 assert.equal(policy.riskProfile,name);assert.equal(service('shared-strategy-policy').readiness(f.bot).ready,true);
 assert.equal(policy.policyFingerprint,service('policy').mergePolicy({...f.bot.policy,settlementAsset:'USDT'}).policyFingerprint);
}
for(const [from,to]of [['AGGRESSIVE','BALANCED'],['BALANCED','AGGRESSIVE'],['AGGRESSIVE','AGGRESSIVE']])
 test(from+' STOP -> '+to+' PLAY survives partial hydration with real engine/market and current risk limits',async t=>{
  const f=fixture(from);t.after(f.close);await f.engine.start();assert.equal(f.bot.state,'RUNNING');assertProfile(f,from);
  await f.engine.stop();assert.equal(f.active.size,0);assert.equal(f.engine.scanTimer,null);
  const old=f.all.slice(),fingerprint=f.engine.policy(f.bot).policyFingerprint;
  if(from!==to)await f.save(to);
  await f.engine.start();assert.equal(f.bot.state,'RUNNING');assertProfile(f,to);
  if(from!==to)assert.notEqual(f.engine.policy(f.bot).policyFingerprint,fingerprint);
  assert.equal(f.active.size,4);assert.equal(f.counts().maxStreams,4);assert.equal(f.counts().scans,2);
  const accepted=[...f.engine.market.last];for(const stream of old)stream.callback({...bars('5m').at(-1),eventTime:Date.now()+1});
  assert.deepEqual([...f.engine.market.last],accepted,'callbacks from STOP cannot update a new subscription');
  assert.equal(f.events.some(e=>e.type==='ENGINE_ERROR'),false);
 });
test('five STOP/PLAY cycles keep a single scan timer and release all subscriptions and work',async t=>{
 const f=fixture();t.after(f.close);const timers=[];
 for(let i=0;i<5;i++){
  await f.engine.start();assert.equal(f.bot.state,'RUNNING');assertProfile(f,'AGGRESSIVE');
  timers.push(f.engine.scanTimer);assert.ok(f.engine.market.watchdog);assert.equal(f.active.size,4);
  await f.engine.stop();assert.equal(f.bot.state,'STOPPED');assert.equal(f.active.size,0);
  assert.equal(f.engine.market.watchdog,null);assert.equal(f.engine.market.recycle,null);assert.equal(f.engine.scanTimer,null);
  assert.equal(f.engine.scanPromise,null);assert.equal(f.engine.startPromise,null);assert.equal(f.engine.market.jobs.size,0);
 }
 assert.equal(f.counts().scans,5);assert.equal(f.counts().maxStreams,4);
 assert.ok(timers.every(timer=>timer._destroyed));assert.ok(f.all.every(stream=>stream.closed));
});
test('concurrent START joins one scan owner and rejects duplicate PLAY',async t=>{
 const f=fixture();t.after(f.close);const first=f.engine.start();
 await assert.rejects(f.engine.start(),{code:'ENGINE_BUSY'});await first;
 assert.equal(f.counts().scans,1);assert.equal(f.active.size,4);
});
test('STOP drains an in-flight scan before SAVE/PLAY and cancels its stale publication',async t=>{
 const f=fixture();t.after(f.close);await f.engine.start();
 const oldScan=f.engine.lastScan;let release,entered;
 const gate=new Promise(resolve=>{release=resolve;}),began=new Promise(resolve=>{entered=resolve;});
 f.engine.performScan=Engine.prototype.performScan;
 f.engine.universe.refresh=async()=>{entered();await gate;return [];};
 const scanning=f.engine.scan();await began;const stopping=f.engine.stop();
 try{
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.bot.state,'STOPPED');assert.equal(f.engine.stopping,true,'STOP must retain ownership until the scanner settles');
  await assert.rejects(f.save('BALANCED'),{code:'CONTEXT_BUSY'});
 }finally{release();await stopping;}
 assert.equal((await scanning).canceled,true);assert.equal(f.engine.lastScan,oldScan);
 assert.equal(f.engine.scanPromise,null);assert.equal(f.active.size,0);assert.equal(f.engine.market.watchdog,null);
 await f.save('BALANCED');
 f.engine.performScan=async()=>{f.engine.watchRows=symbols.map(symbol=>({symbol}));for(const s of symbols)await f.engine.market.hydrateFrames(s,['15m','1h','4h']);f.engine.lastScan=new Date();};
 await f.engine.start();assert.equal(f.bot.state,'RUNNING');assertProfile(f,'BALANCED');assert.equal(f.active.size,4);
});
test('failed START preserves HTTP availability and blocks entries; a later explicit START can succeed',async t=>{
 const f=fixture();t.after(f.close);const express=require('express'),app=express();
 app.post('/start',async(_req,res)=>{try{res.json(await f.engine.start());}catch(e){res.status(503).json(service('runtime-safety').safeException(e));}});
 app.get('/health',(_req,res)=>res.json({state:f.bot.state,alive:true}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const scan=f.engine.performScan;f.engine.performScan=async()=>{throw Object.assign(Error('isolated START initialization failure'),{code:'TEST_START_FAILURE'});};
 const origin='http://127.0.0.1:'+server.address().port;
 const failed=await fetch(origin+'/start',{method:'POST'});assert.equal(failed.status,503);
 assert.equal((await failed.json()).code,'TEST_START_FAILURE');assert.equal(f.bot.state,'DEGRADED');
 assert.equal(f.engine.starting,false);assert.equal(f.engine.startPromise,null);assert.equal(f.engine.scanTimer,null);assert.equal(f.active.size,0);
 const health=await fetch(origin+'/health');assert.equal(health.status,200);assert.equal((await health.json()).alive,true);
 f.engine.performScan=scan;await f.engine.stop();assert.equal((await fetch(origin+'/start',{method:'POST'})).status,200);
 assert.equal(f.bot.state,'RUNNING');
});
test('STOP cancels workers returning from hydration before features or market snapshots can be published',async t=>{
 const f=fixture();t.after(f.close);await f.engine.start();let release,entered;
 const gate=new Promise(resolve=>{release=resolve;}),began=new Promise(resolve=>{entered=resolve;});
 f.engine.performScan=Engine.prototype.performScan;
 f.engine.universe.refresh=async()=>symbols.map(symbol=>({symbol}));
 f.engine.market.hydrate=async()=>{entered();await gate;};
 f.engine.market.features=()=>assert.fail('stopped scanner consumed features');
 const scanning=f.engine.scan();await began;const stopping=f.engine.stop();
 try{await new Promise(resolve=>setImmediate(resolve));assert.equal(f.engine.stopping,true);}finally{release();await stopping;}
 assert.equal((await scanning).canceled,true);assert.equal(f.engine.scanPromise,null);assert.equal(f.active.size,0);
});
test('saved Moderado configuration survives JSON persistence and a fresh process without inherited Agresivo limits',async t=>{
 const f=fixture();t.after(f.close);await f.save('BALANCED');
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const code=`const assert=require('node:assert/strict');const {service,row,resetModels}=require('./test/helpers');
 const bot=row(JSON.parse(require('node:fs').readFileSync(0,'utf8'))),Engine=service('engine');
 resetModels({Position:{findAll:async()=>[]}});const e=new Engine({}, {add:async()=>{}},{},{});
 e.config=async()=>bot;e.restoreDatabasePersistence=async()=>{};e.execution.recoverPaperPending=async()=>{};
 (async()=>{try{await e.initialize();const p=e.policy(bot);e.validatePolicy(p);service('shared-strategy-policy').assertReady(bot);
 for(const [k,v]of Object.entries(service('risk-profiles').presets.BALANCED))assert.equal(p[k],v,k);
 assert.equal(bot.state,'STOPPED');assert.equal(bot.revision,2);assert.equal(e.scanTimer,null);assert.equal(e.market.streams.size,0);
 process.stdout.write(JSON.stringify({profile:p.riskProfile,revision:bot.revision,state:bot.state}));
 }finally{clearInterval(e.reconcileTimer);e.market.stop();}})().catch(e=>{console.error(e.stack);process.exitCode=1});`;
 const env={...process.env};delete env.NODE_TEST_CONTEXT;delete env.TRADING_V3_TEST_CASE;
 const result=spawnSync(process.execPath,['-e',code],{cwd:path.resolve(__dirname,'..'),input:JSON.stringify(f.bot.toJSON()),env,encoding:'utf8',windowsHide:true,timeout:10000});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{profile:'BALANCED',revision:2,state:'STOPPED'});
});
