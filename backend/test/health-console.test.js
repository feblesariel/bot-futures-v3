const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers');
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

// Use the real multistream formatter: silence applies only to the terminal,
// never to persisted transitions or the independent notification observer.
function consoleFixture({debug=false,state='STOPPED'}={}){
  const e=fixture(),Console=service('operational-console');let now=100000,output='',durable='';
  const stream=service('operational-logging').compactConsoleStream({write:text=>{output+=text;}},{debug,now:()=>now});
  e.logger=require('pino')({level:debug?'debug':'info',timestamp:false},require('pino').multistream([
    {level:20,stream},{level:20,stream:{write:text=>{durable+=text;}}},
  ]));
  e.analysisBot.state=state;const monitor=new Console(e,{now:()=>now});
  return {e,monitor,get output(){return output;},get durable(){return durable;},get now(){return now;},
    advance(ms){now+=ms;},
    state(to){const from=e.analysisBot.state;e.analysisBot.state=to;e.starting=to==='STARTING';
      if(['STOPPED','STARTING','PAUSED'].includes(to))e.runningSince=null;
      if(to==='RUNNING')e.runningSince=new Date(now);
      monitor.event({type:'ENGINE_STATE_CHANGED',level:'INFO',metadata:{from,to}});},
    coverage(fresh){e.market.fresh=()=>fresh;e.market.timeframeFresh=()=>fresh;e.market.aggregate=()=>({globalFresh:fresh});},
    close(){stream.end();},
  };
}

test('actual server listen callback prints only the product and bound web address, without reading internal engine statistics',()=>{
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/server.js'),'utf8');
  const start=source.indexOf('  const server = app.listen('),end=source.indexOf('  const shutdown = ',start);
  assert.ok(start>=0&&end>start);const lines=[];let listening;
  require('node:vm').runInNewContext(source.slice(start,end),{
    cfg:{port:0},app:{listen(port,callback){assert.equal(port,0);listening=callback;return {address:()=>({port:3003})};}},
    console:{log:message=>lines.push(message)},engine:new Proxy({},{get(){assert.fail('banner must not query engine or WebSocket state');}}),
  });
  listening();assert.deepEqual(lines,['Trading Bot V3\nWeb: http://localhost:3003']);
});

test('normal STOPPED -> STARTING -> RUNNING keeps terminal silent, durable transitions intact, and health honest during warmup',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.coverage(false);x.e.watchRows=[];x.monitor.check();
  x.state('STARTING');x.e.startAttempt={id:'normal',state:'STARTING',phase:'EXCHANGE_METADATA'};
  const before=JSON.stringify(x.e.analysisBot);x.monitor.check();
  x.advance(60001);x.monitor.check();x.monitor.check();
  assert.ok(healthSummary(x.e).incidents.some(i=>i.code==='MARKET_COVERAGE_LOST'));
  assert.equal(x.output,'');assert.equal(JSON.stringify(x.e.analysisBot),before);
  x.e.watchRows=[{symbol:'ETHUSDT'}];x.e.startAttempt.marketDeadlineAt=new Date(x.now+30000).toISOString();
  x.advance(5000);x.monitor.check();assert.equal(x.output,'');
  x.coverage(true);x.state('RUNNING');x.monitor.check();x.monitor.check();
  assert.equal(x.output,'','initial coverage does not produce WARNING or a synthetic RECOVERY');
  const audit=x.durable.trim().split('\n').map(JSON.parse);
  assert.deepEqual(audit.filter(r=>r.type==='ENGINE_STATE_CHANGED').map(r=>r.msg),['Motor: STARTING','Motor: RUNNING']);
  assert.equal(x.monitor.episodes.has('MARKET_COVERAGE_LOST'),false);
});

test('startup missing individual data is quiet before coverage exists; successful first coverage has no recovery message',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.e.watchRows=[{symbol:'ETHUSDT'}];
  x.state('STARTING');x.e.startAttempt={state:'STARTING',marketDeadlineAt:new Date(x.now+60000).toISOString()};
  // A stale minority can be reported while the aggregate is already usable.
  // No fresh contract yet establishes a healthy baseline in this fixture.
  x.e.market.fresh=()=>false;x.e.market.timeframeFresh=()=>false;
  x.e.market.incidents.set('ETHUSDT',{startedAt:new Date(x.now).toISOString()});
  x.monitor.check();x.advance(30001);x.monitor.check();assert.equal(x.output,'');
  x.e.market.incidents.clear();x.coverage(true);x.state('RUNNING');x.monitor.check();assert.equal(x.output,'');
});

test('cached data while STOPPED is not a running baseline when the new STARTING event is still awaiting audit persistence',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.monitor.check();assert.equal(x.monitor.coverageEstablished,false);
  x.e.analysisBot.state='STARTING';x.e.starting=true;x.coverage(false);x.monitor.check();x.advance(60001);x.monitor.check();
  assert.equal(x.output,'');assert.ok(healthSummary(x.e).incidents.some(i=>i.code==='MARKET_COVERAGE_LOST'));
});

test('startup coverage deadline remains exact: one warning at the existing boundary and one recovery for a real overrun',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.state('STARTING');x.coverage(false);
  x.e.startAttempt={state:'STARTING',marketDeadlineAt:new Date(x.now+30000).toISOString()};
  const deadline=x.e.startAttempt.marketDeadlineAt;x.monitor.check();x.advance(29999);x.monitor.check();assert.equal(x.output,'');
  x.advance(1);x.monitor.check();x.monitor.check();assert.equal(x.output.trim().split('\n').length,1);assert.ok(x.output.includes('[WARN]'));
  x.advance(120000);x.monitor.check();assert.equal(x.output.trim().split('\n').length,1,'no warning per poll or per minute');
  assert.equal(x.e.startAttempt.marketDeadlineAt,deadline);assert.equal(x.e.analysisBot.state,'STARTING');assert.equal(x.e.starting,true);
  x.coverage(true);x.state('RUNNING');x.monitor.check();x.monitor.check();
  assert.equal(x.output.trim().split('\n').length,2);assert.ok(x.output.includes('[OK]'));
});

test('sustained runtime coverage loss remains visible and deduplicated after a quiet successful start',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.state('STARTING');x.coverage(false);x.monitor.check();
  x.coverage(true);x.state('RUNNING');x.monitor.check();assert.equal(x.output,'');
  x.coverage(false);x.monitor.check();x.advance(29999);x.monitor.check();assert.equal(x.output,'');
  x.advance(1);x.monitor.check();assert.ok(x.output.includes('Cobertura de mercado insuficiente'));
  for(let i=0;i<10;i++){x.advance(60000);x.monitor.check();}
  assert.equal(x.output.trim().split('\n').length,1);
  x.coverage(true);x.monitor.check();x.monitor.check();assert.equal(x.output.trim().split('\n').length,2);
});

test('an observer attached after RUNNING, or a runtime recovery entering STARTING, never masks a genuine coverage episode',t=>{
  const x=consoleFixture({state:'RUNNING'});t.after(()=>x.close());x.coverage(false);x.monitor.check();x.advance(30000);x.monitor.check();
  assert.ok(x.output.includes('[WARN]'));const warnings=x.output.trim().split('\n').length;
  x.state('STARTING');x.e.startAttempt={state:'STARTING',marketDeadlineAt:new Date(x.now+30000).toISOString()};x.monitor.check();
  assert.equal(x.monitor.coverageEstablished,true);assert.equal(x.output.trim().split('\n').length,warnings);
  x.coverage(true);x.state('RUNNING');x.monitor.check();assert.ok(x.output.includes('[OK]'));
});

test('failed startup and critical protection/persistence remain visible while ordinary initial coverage is suppressed',t=>{
  const x=consoleFixture();t.after(()=>x.close());x.state('STARTING');x.coverage(false);x.monitor.check();
  x.e.exits.observedPositions.set(1,{position:{id:1,symbol:'OUTSIDE',status:'OPEN_PROTECTED',managedByBot:true,mode:'PAPER',settlementAsset:'USDT'}});
  x.e.exits.markObservation=()=>null;x.monitor.check();x.advance(4999);x.monitor.check();assert.equal(x.output,'');
  x.advance(1);x.monitor.check();assert.ok(x.output.includes('sin precio válido'));assert.ok(x.output.includes('[CRITICAL]'));
  x.e.databaseBlocked=true;x.e.decisionPersistence={snapshot:()=>({state:'DEGRADED'})};x.monitor.check();
  assert.ok(x.output.includes('MySQL no disponible'));assert.ok(x.output.includes('Persistencia de decisiones'));
  x.e.startAttempt={state:'FAILED',lastError:{code:'START_FAILED'}};
  x.e.degradation={reason:'START_FAILED',autoRecoverable:false};x.monitor.check();assert.ok(x.output.includes('START_FAILED'));
  const lines=x.output.trim().split('\n').length;x.monitor.check();assert.equal(x.output.trim().split('\n').length,lines);
});

test('critical events, execution/protection errors, storage and error-level state events bypass routine suppression',t=>{
  const x=consoleFixture();t.after(()=>x.close());
  for(const type of ['PROTECTION_FAILED','SL_REPLACE_FAILED','BREAK_EVEN_FAILED','LIVE_ORDER_ERROR','UNPROTECTED_CLOSE_FAILED','LEASE_LOST']){
    x.monitor.event({type,level:'ERROR',message:type});x.monitor.event({type,level:'ERROR',message:type});
    assert.equal(x.output.split(type).length-1,1);
  }
  x.e.logger.error({type:'STORAGE_CRITICAL',operational:true},'Espacio libre crítico.');
  x.monitor.event({type:'ENGINE_STATE_CHANGED',level:'CRITICAL',message:'Motor no recuperable.',metadata:{to:'ERROR'}});
  assert.ok(x.output.includes('Espacio libre crítico'));assert.ok(x.output.includes('Motor no recuperable'));
  assert.ok(x.output.trim().split('\n').every(line=>line.startsWith('[CRITICAL]')));
});

test('DEBUG reveals original state records and suppressed startup coverage diagnostics without enabling DEBUG by default',t=>{
  const x=consoleFixture({debug:true});t.after(()=>x.close());x.state('STARTING');x.coverage(false);x.monitor.check();
  x.advance(30000);x.monitor.check();x.monitor.check();x.coverage(true);x.state('RUNNING');x.monitor.check();
  const records=x.output.trim().split('\n').map(JSON.parse);
  assert.equal(records.filter(r=>r.type==='ENGINE_STATE_CHANGED').length,2);
  assert.equal(records.filter(r=>r.type==='MARKET_COVERAGE_LOST'&&r.expectedStartup===true).length,1);
  assert.equal(records.some(r=>r.recovered),false);
});

test('quiet console leaves durable Event audit and the independent Telegram observer delivery path unchanged',async t=>{
  const x=consoleFixture();t.after(()=>x.close());t.after(()=>resetModels());const saved=[],notified=[];
  resetModels({Event:{create:async values=>{saved.push(values);return values;}}});
  const events=new(service('events'))();events.onConsoleEvent=event=>x.monitor.event(event);
  events.onOperationalEvent=event=>notified.push(event.type);
  await events.add('ENGINE_STATE_CHANGED','STOPPED -> STARTING','INFO',{mode:'PAPER',from:'STOPPED',to:'STARTING'});
  await events.add('ENGINE_STATE_CHANGED','STARTING -> RUNNING','INFO',{mode:'PAPER',from:'STARTING',to:'RUNNING'});
  await events.add('POSITION_OPENED','Apertura PAPER confirmada.','INFO',{mode:'PAPER',positionId:1});await events.shutdown();
  assert.equal(x.output,'');assert.deepEqual(notified,['ENGINE_STATE_CHANGED','ENGINE_STATE_CHANGED','POSITION_OPENED']);
  assert.deepEqual(saved.map(e=>e.type),notified);assert.ok(saved.every(e=>e.level==='INFO'));
});
