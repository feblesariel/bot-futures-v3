const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const {healthSummary}=service('health-summary');
function fixture(){
  const bot={state:'RUNNING',mode:'PAPER',settlementAsset:'USDT',policy:currentPolicy()};
  const engine={analysisBot:bot,watchRows:Array.from({length:30},(_,i)=>({symbol:'S'+i})),lastAnalyzedCount:250,
    market:{fresh:()=>true,timeframeFresh:()=>true,aggregate:()=>({globalFresh:true}),incidents:new Map()},
    exits:{observedPositions:new Map(),markObservation:()=>({price:100})},
    portfolio:{lastObservation:{mode:'PAPER',settlementAsset:'USDT',state:'NORMAL',at:new Date().toISOString()}},
    config:()=>assert.fail('health must not query config'),financial:()=>assert.fail('health must not calculate finances'),
    snapshot:()=>assert.fail('health must not construct the financial dashboard'),storageHealth:{snapshot:()=>({state:'OK'})}};
  return engine;
}
test('summary is bounded, read only and separates current protection, Risk and database failures',()=>{
  const e=fixture(),before=JSON.stringify(e.analysisBot),runtime={memory:{rss:104857600},cpu:{oneCorePct:2},eventLoop:{p95Ms:3}};
  let h=healthSummary(e,{runtime});assert.equal(h.systemHealth,'HEALTHY');assert.equal(h.scanner.activeWatch,30);
  assert.equal(h.scanner.candidatesConfigured,250);assert.equal(h.runtime.ramMb,100);assert.ok(JSON.stringify(h).length<1800);
  assert.equal(h.market,undefined);assert.equal(h.lastRecoveredIncident,undefined);assert.equal(JSON.stringify(e.analysisBot),before);
  const p={id:1,symbol:'OUTSIDE',mode:'PAPER',settlementAsset:'USDT',managedByBot:true,status:'OPEN_PROTECTED'};
  e.exits.observedPositions.set(1,{position:p});e.exits.markObservation=()=>null;h=healthSummary(e);
  assert.equal(h.systemHealth,'CRITICAL');assert.equal(h.positions.protection,'CRITICAL');assert.equal(h.positions.freshMarks,0);
  assert.ok(h.incidents.some(i=>i.code==='POSITION_MARK_PRICE_UNAVAILABLE'));
  e.exits.markObservation=()=>({price:100});assert.equal(healthSummary(e).systemHealth,'HEALTHY');
  e.portfolio.lastObservation.state='RISK_LOCKED';e.portfolio.lastObservation.riskLockReason='DAILY_LOSS';
  assert.deepEqual(healthSummary(e).risk.state,'LOCKED');assert.equal(healthSummary(e).risk.reason,'DAILY_LOSS');
  assert.equal(healthSummary(e,{leaseReady:false}).db,'ERROR');assert.equal(healthSummary(e,{leaseReady:false}).engine,'DEGRADED');
  p.status='CLOSED';assert.equal(healthSummary(e).positions.open,0);
});
test('storage stays a compact active incident in health and does not duplicate monitor console alerts',()=>{
  const e=fixture(),Console=service('operational-console');let now=100000,state='OK';const logs=[];
  e.storageHealth.snapshot=()=>({state,freeBytes:123,totalBytes:456});
  e.logger=Object.fromEntries(['info','warn','error'].map(level=>[level,(...args)=>logs.push(args)]));
  const monitor=new Console(e,{now:()=>now});
  for(const expected of ['OK','WARNING','CRITICAL','WARNING','UNKNOWN','OK']){
    state=expected;const health=healthSummary(e);monitor.check();now+=300001;monitor.check();
    const incidents=health.incidents.filter(i=>i.code.startsWith('STORAGE_'));
    assert.deepEqual(incidents,state==='OK'?[]:[{code:'STORAGE_'+state,severity:state==='CRITICAL'?'CRITICAL':'WARNING'}]);
    assert.equal(health.storage,undefined);
  }
  assert.equal(logs.length,0);
  e.storageHealth.snapshot=()=>({state:'UNKNOWN',reason:'STORAGE_CHECK_STALE'});
  monitor.check();now+=30001;monitor.check();monitor.check();assert.equal(logs.length,1);
  e.storageHealth.snapshot=()=>({state:'OK'});monitor.check();assert.equal(logs.length,2);
});

test('console prints no Telegram successes or large metadata and deduplicates warnings; DEBUG retains detail',async()=>{
  const {compactConsoleStream}=service('operational-logging');let output='',now=0;
  const stream=compactConsoleStream({write:text=>{output+=text;}},{now:()=>now,debug:false});
  const log=r=>stream.write(JSON.stringify(r)+'\n');
  log({level:30,type:'TELEGRAM_ATTEMPT',status:'SENT',httpStatus:200});log({level:20,type:'TELEGRAM_ATTEMPT',status:'DISABLED'});
  const warning={level:40,type:'WS',msg:'WebSocket sin datos.',symbol:'ETHUSDT',streams:Array(300).fill('INTERNAL')};
  log(warning);log(warning);log({level:50,msg:'Protección sin precio válido.',type:'PROTECTION'});
  assert.equal(output.split('\n').filter(Boolean).length,2);assert.ok(!output.includes('INTERNAL'));assert.ok(!output.includes('TELEGRAM'));
  assert.ok(output.includes('[CRITICAL]'));now=60001;log(warning);assert.equal(output.split('\n').filter(Boolean).length,3);
  let debug='';const details=compactConsoleStream({write:text=>{debug+=text;}},{debug:true});details.write(JSON.stringify(warning)+'\n');
  assert.ok(debug.includes('INTERNAL'));stream.end();details.end();
});
test('brief WS incidents remain quiet; sustained coverage and missing protection produce one visible episode and recovery',()=>{
  const e=fixture(),Console=service('operational-console');let now=100000;const logs=[];
  e.logger=Object.fromEntries(['info','warn','error'].map(level=>[level,(metadata,message)=>logs.push({level,metadata,message})]));
  const monitor=new Console(e,{now:()=>now});
  e.market.incidents.set('S1',{startedAt:new Date(now).toISOString()});monitor.check();now+=1000;e.market.incidents.clear();monitor.check();assert.equal(logs.length,0);
  e.market.incidents.set('S2',{startedAt:new Date(now).toISOString()});now+=30001;monitor.check();monitor.check();assert.equal(logs.length,1);assert.equal(logs[0].level,'warn');
  e.market.incidents.clear();monitor.check();assert.equal(logs.length,2);assert.equal(logs[1].metadata.recovered,true);
  e.exits.observedPositions.set(1,{position:{id:1,symbol:'OUTSIDE',status:'OPEN_PROTECTED',managedByBot:true,mode:'PAPER',settlementAsset:'USDT'}});
  e.exits.markObservation=()=>null;monitor.check();now+=5001;monitor.check();monitor.check();assert.equal(logs.at(-1).level,'error');
});
test('priority mark transport retries construction failures with backoff and detects missing marks despite healthy heartbeat',t=>{
  const Exit=service('exit');let now=100000,calls=0,closed=0;const events=[];
  t.mock.method(Date,'now',()=>now);t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const exit=new Exit({closing:new Set()},{add:async(...args)=>events.push(args)},()=>{},{watchMark:()=>{
    calls++;if(calls===2)throw Object.assign(Error('offline'),{code:'ECONNRESET'});
    return Object.assign(()=>closed++,{probe(){},diagnostics:()=>({state:'OPEN'})});
  }});t.after(()=>exit.stopMarkStreams());
  exit.trackPosition({id:1,symbol:'OUTSIDE',managedByBot:true,mode:'PAPER',status:'OPEN_PROTECTED',openedAt:new Date(now)});
  now+=60001;t.mock.timers.tick(5000);assert.equal(closed,1);assert.equal(events.length,1);
  t.mock.timers.tick(2000);assert.equal(calls,2);t.mock.timers.tick(3999);assert.equal(calls,2);
  t.mock.timers.tick(1);assert.equal(calls,3);assert.equal(exit.markStreams.has('OUTSIDE'),true);
});
test('important mark coverage loss uses the existing incident outbox once; a brief recovered loss stays silent',async()=>{
  const e=fixture(),Notifications=service('operational-notifications');let now=100000;const messages=[];
  const notices=new Notifications(e,{}, {now:()=>now,incidentDelayMs:10000});
  notices.incident=async(...args)=>messages.push(args);notices.normalOperation=()=>true;
  e.exits.observedPositions.set(1,{position:{id:1,symbol:'OUTSIDE',mode:'PAPER',settlementAsset:'USDT',status:'OPEN_PROTECTED'}});
  e.exits.markObservation=()=>null;await notices.observeMarkCoverage(e.analysisBot);now+=5000;
  e.exits.markObservation=()=>({price:100});await notices.observeMarkCoverage(e.analysisBot);assert.equal(messages.length,0);
  e.exits.markObservation=()=>null;await notices.observeMarkCoverage(e.analysisBot);now+=10001;
  await notices.observeMarkCoverage(e.analysisBot);await notices.observeMarkCoverage(e.analysisBot);assert.equal(messages.length,1);assert.equal(messages[0][2].type,'CRITICAL');
  e.exits.markObservation=()=>({price:100});await notices.observeMarkCoverage(e.analysisBot);assert.equal(messages.length,2);assert.equal(messages[1][2].recovered,true);
});
