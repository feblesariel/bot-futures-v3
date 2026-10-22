const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const micro=service('micro-entry'),{micro:closed}=require('./micro-fixture'),{mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}),{StrategyEngine}=service('strategies');
const economics=service('live-fees').economicViability,Execution=service('execution'),Exit=service('exit');
const {ShadowFlow,MAX_EVENTS}=service('shadow-flow'),{OFFSETS,schedules,observe,FirstMinutes}=service('first-minutes');
const MicroMarket=service('micro-market'),ProspectiveTelemetry=service('prospective-telemetry');
const start=Date.UTC(2026,9,12,0,0),policy=mergePolicy();
const trend={name:'TREND_UP',confidence:85,regimeQuality:80,volatility:'NORMAL'},market={settlementAsset:'USDT',quoteVolume:1e9,spreadPct:.01};
function frames(price=101.4){const f=require('../test-support/scalping-fixture').frames('TREND_PULLBACK','LONG',start);f['5m'].close=price;return f;}
// Complete price plans for certificate tests; micro confirmation cannot assume
// zero costs or select a trigger without frozen, financeable levels.
function certificatePlan(strategy,side,entry=100){
 const sign=side==='LONG'?1:-1;
 return {localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION,rangeLow:side==='LONG'?entry-1.3:entry-8.02,rangeHigh:side==='LONG'?entry+8.02:entry+1.3},
  strategy,direction:side,entryReference:entry,stopPrice:entry-sign*1.4,referenceTarget:entry+sign*3.36,
  spreadPct:.01,quoteVolume:1e9,volatility:1,timestamp:start,validUntil:start+480000,
  setupTrace:{recoveryEventAt:start},meanReversionEvidence:{at:start},breakoutEvidence:{level:entry-sign*.5}};
}
function bo(direction='LONG'){
 const f=require('../test-support/scalping-fixture').frames('BREAKOUT',direction,start),sign=direction==='LONG'?1:-1,price=v=>sign>0?v:200-v;
 // A mature, observed acceptance can publish a thesis before its later cross.
 f.microCandles=[{openTime:start-60000,closeTime:start,eventTime:start,receivedAt:start,closed:true,open:price(99.9),close:price(100.6),high:price(sign>0?100.65:99.6),low:price(sign>0?99.6:100.65),volume:30}];
 const e=new StrategyEngine(),r=service('regime').classify(f,policy);
 const p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},MEAN_REVERSION:{enabled:false}}});
 const first=e.detectDetailed('TESTUSDT',r,f,market,p,start).detected[0];assert.ok(first);return {f,e,r,p,first,sign:direction==='LONG'?1:-1};}
function tick(x,at){x.f['5m'].lastUpdated=at;x.f['15m'].lastUpdated=at;x.f['5mClosed'].local.lastCloseAt=Math.floor(at/300000)*300000;return x.e.detectDetailed('TESTUSDT',x.r,x.f,market,x.p,at);}

// Real MarketService + Engine ownership, with transport/DB adapters only.
// No server, real DB, exchange requests or Telegram are started by these tests.
function ownershipFixture(strategy='MEAN_REVERSION', extra=[]) {
  const Engine=service('engine'),Market=service('market'),now=Date.now(),opened=[],closed=[],shadow=[];
  const records=[row({id:1,symbol:'OUTUSDT',strategy,direction:'LONG',regime:strategy==='MEAN_REVERSION'?'RANGE':'TREND_UP',status:'DETECTED',
    mode:'PAPER',settlementAsset:'USDT',detectedAt:new Date(now-30000),validUntil:new Date(now+300000),entryReference:101,stopPrice:99,targetPrice:105,
    decisionHistory:{activeInstance:'episode-1',accountingPeriod:{generation:2}},features:{localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision,entryContract:require('../src/services/algorithm-contract').entryPlanConstruction,entryPlanVersion:require('../src/services/entry-window').VERSION},microEntry:{version:1,stage:'WAITING_REVERSAL',startedAt:now-30000,events:[]}}}),...extra];
  const positions=[],bot={mode:'PAPER',settlementAsset:'USDT',state:'RUNNING',paperGeneration:2,accountingPeriod:{generation:2,startedAt:new Date(now-60000)},policy};
  resetModels({Opportunity:{findAll:async q=>{
    assert.equal(q.where.mode,'PAPER');assert.equal(q.where.settlementAsset,'USDT');
    assert.deepEqual(q.where.status,['DETECTED','WATCHING','READY']);
    return records.filter(r=>q.where.status.includes(r.status)&&(!q.where.symbol||q.where.symbol===r.symbol));
  }},Position:{findAll:async()=>positions}});
  const m=new Market({candlesWs:(symbol,frame)=>{opened.push([symbol,frame]);return()=>closed.push([symbol,frame]);}},()=>{});
  m.hydrate=async symbol=>{m.books.set(symbol,{'5m':[]});return m.books.get(symbol);};m.timeframeFresh=()=>true;
  m.shadow={watch:symbols=>shadow.push(symbols),stop:()=>{}};
  const e=Object.create(Engine.prototype);Object.assign(e,{market:m,config:async()=>bot,strategies:new StrategyEngine(),watchRows:[{symbol:'OUTUSDT'},...Array.from({length:24},(_,i)=>({symbol:'WATCH'+i+'USDT'}))]});
  const watch=async()=>m.watch(await e.marketSubscriptionSymbols(bot,positions));
  const settle=async()=>{if(e.marketSubscriptionSync)await e.marketSubscriptionSync;};
  return {e,m,records,positions,bot,opened,closed,shadow,watch,settle};
}
for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])test(`${strategy}: active episode outside Watch releases strategic streams without deleting its evidence`,async()=>{
  const x=ownershipFixture(strategy);try{
    await x.watch();
    x.e.watchRows=x.e.watchRows.filter(r=>r.symbol!=='OUTUSDT').concat({symbol:'REPLACEMENTUSDT'});await x.watch();await x.watch();
    assert.equal(x.e.watchRows.length,25);assert.equal(x.e.watchRows.some(r=>r.symbol==='OUTUSDT'),false);
    assert.equal(x.m.streams.has('OUTUSDT'),false);assert.equal(x.m.micro.sockets.has('OUTUSDT'),false);assert.equal(x.records[0].status,'DETECTED');
    assert.equal(x.opened.filter(([s,f])=>s==='OUTUSDT'&&f==='5m').length,1);assert.equal(x.opened.filter(([s,f])=>s==='OUTUSDT'&&f==='1m').length,1);
    assert.equal(x.shadow.at(-1).includes('OUTUSDT'),false);assert.equal(x.closed.filter(([s])=>s==='OUTUSDT').length,2);
  }finally{x.m.stop();}
});
for(const status of ['EXPIRED','INVALIDATED','REJECTED_LOW_RR','CANCELED'])test(`ownership ${status}: terminal episode releases 5m/1m only after the last owner leaves`,async()=>{
  const x=ownershipFixture();try{await x.watch();x.e.watchRows=x.e.watchRows.filter(r=>r.symbol!=='OUTUSDT');await x.watch();
    await x.e.updateOpportunityRecord(x.records[0],()=>({status}));await x.settle();
    assert.equal(x.m.desiredSymbols.has('OUTUSDT'),false);assert.equal(x.m.streams.has('OUTUSDT'),false);assert.equal(x.m.micro.sockets.has('OUTUSDT'),false);
    assert.equal(x.closed.filter(([s])=>s==='OUTUSDT').length,2);assert.equal(x.shadow.at(-1).includes('OUTUSDT'),false);
  }finally{x.m.stop();}
});
test('executed episode transfers ownership to the open position; closing it releases tracking',async()=>{
  const x=ownershipFixture();try{await x.watch();x.e.watchRows=[];x.positions.push({symbol:'OUTUSDT'});
    await x.e.updateOpportunityRecord(x.records[0],()=>({status:'EXECUTED'}));await x.settle();assert.equal(x.m.streams.has('OUTUSDT'),true);
    x.positions.length=0;x.e.requestMarketSubscriptionSync();await x.settle();assert.equal(x.m.streams.has('OUTUSDT'),false);
  }finally{x.m.stop();}
});
for(const status of ['PENDING_ENTRY','OPEN_UNPROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED'])test(`position owner ${status} prevents a terminal Opportunity from closing its market data`,async()=>{
  const x=ownershipFixture();try{await x.watch();x.e.watchRows=[];x.positions.push({symbol:'OUTUSDT',status});
    await x.e.updateOpportunityRecord(x.records[0],()=>({status:'INVALIDATED'}));await x.settle();assert.ok(x.m.streams.has('OUTUSDT'));
    const symbols=await x.e.marketSubscriptionSymbols(x.bot,[]);assert.ok(symbols.includes('OUTUSDT'),'scan/recovery must preserve non-protected active owners too');
    x.positions[0].status='CLOSED';x.positions.length=0;x.e.requestMarketSubscriptionSync();await x.settle();assert.equal(x.m.streams.has('OUTUSDT'),false);
  }finally{x.m.stop();}
});
test('active episodes do not extend Watch; returning to Watch reopens current data',async()=>{
  const second=row({id:2,symbol:'OUTUSDT',status:'READY'}),x=ownershipFixture('BREAKOUT',[second]);try{
    await x.watch();x.e.watchRows=[];await x.e.updateOpportunityRecord(x.records[0],()=>({status:'INVALIDATED'}));await x.settle();assert.equal(x.m.streams.has('OUTUSDT'),false);
    x.e.watchRows=[{symbol:'OUTUSDT'}];await x.e.updateOpportunityRecord(second,()=>({status:'EXPIRED'}));await x.settle();assert.ok(x.m.streams.has('OUTUSDT'));
    x.e.watchRows=[];x.e.requestMarketSubscriptionSync();await x.settle();assert.equal(x.m.streams.has('OUTUSDT'),false);
    assert.equal(x.opened.filter(([s,f])=>s==='OUTUSDT'&&f==='5m').length,2);
  }finally{x.m.stop();}
});
test('restart restores episode identity but requires current micro observations on return to Watch',async()=>{
  const x=ownershipFixture();try{x.e.watchRows=[];await x.watch();assert.deepEqual([...x.m.desiredSymbols],[]);x.e.watchRows=[{symbol:'OUTUSDT'}];await x.watch();
    await x.e.restoreStrategyEpisodes('OUTUSDT',x.bot);const restored=x.e.strategies.alphaPending.get('OUTUSDT:MEAN_REVERSION').raw;
    assert.equal(restored.id,'episode-1');assert.equal(x.m.micro.snapshot('OUTUSDT').microCurrent,null);assert.equal(restored.featuresSnapshot.microEntry.stage,'WAITING_REVERSAL');
    assert.equal(x.m.micro.sockets.has('OUTUSDT'),true);
  }finally{x.m.stop();}
});
test('initialize does not subscribe strategic episodes while stopped with no Watch or positions',async()=>{
  const x=ownershipFixture('BREAKOUT');x.bot.state='STOPPED';x.e.watchRows=[];
  Object.assign(x.e,{restoreDatabasePersistence:async()=>false,restoreCooldowns:async()=>{},execution:{recoverPaperPending:async()=>{}},exits:{restorePaper:()=>{}},events:{add:async()=>{}},binance:{ensureExchangeInfo:async()=>{}}});
  try{await x.e.initialize();assert.deepEqual([...x.m.desiredSymbols],[]);assert.equal(x.m.micro.sockets.has('OUTUSDT'),false);assert.equal(x.bot.state,'STOPPED');}
  finally{clearInterval(x.e.reconcileTimer);x.m.stop();}
});
test('scheduled recycle does not reopen an old strategic episode outside Watch',async()=>{
  const x=ownershipFixture('BREAKOUT');try{await x.watch();x.e.watchRows=[];await x.watch();await x.m.reconnect('SCHEDULED');
    assert.equal(x.e.watchRows.length,0);assert.deepEqual([...x.m.desiredSymbols],[]);assert.equal(x.m.streams.has('OUTUSDT'),false);assert.equal(x.m.micro.sockets.has('OUTUSDT'),false);
    assert.equal(x.opened.filter(([s,f])=>s==='OUTUSDT'&&f==='5m').length,1);assert.equal(x.opened.filter(([s,f])=>s==='OUTUSDT'&&f==='1m').length,1);
  }finally{x.m.stop();}
});

test('Shadow routes depth20 to public and aggTrade/forceOrder to market; Unicode symbols stay encoded',()=>{
  const {shadowUrl}=service('shadow-flow');assert.equal(shadowUrl('BTCUSDT','depth'),'wss://fstream.binance.com/public/stream?streams=btcusdt@depth20@500ms');
  assert.equal(shadowUrl('BTCUSDT','market'),'wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade/btcusdt@forceOrder');
  assert.ok(shadowUrl('币USDT','depth').includes(encodeURIComponent('币usdt')));
});
test('Shadow depth parses partial snapshots, preserves formula/freshness, and isolates gaps/reconnects',()=>{
  let now=start;const marketCallbacks=[],depthCallbacks=[];
  const adapter=list=>(symbol,message,error,open)=>{list.push({symbol,message,error,open});return()=>{};};
  const flow=new ShadowFlow({now:()=>now,connect:adapter(marketCallbacks),connectDepth:adapter(depthCallbacks)});
  flow.watch(['TESTUSDT']);try{
    marketCallbacks[0].open();depthCallbacks[0].open();now+=65000;
    const epoch=flow.snapshot('TESTUSDT').windows[60].continuityEpoch;
    const send=(u,pu)=>depthCallbacks.at(-1).message({e:'depthUpdate',s:'TESTUSDT',E:now,T:now,u,pu,b:[['99','2'],['98','1']],a:[['101','1']]});
    send(10,9);let book=flow.snapshot('TESTUSDT').book;assert.equal(book.bidNotional,296);assert.equal(book.askNotional,101);assert.equal(book.imbalance,195/397);assert.equal(book.freshnessMs,0);
    now+=500;send(11,10);assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,500);assert.equal(flow.snapshot('TESTUSDT').book.sequenceStatus,'CONTINUOUS_PARTIAL_SNAPSHOT');
    now+=500;send(13,12);assert.equal(flow.snapshot('TESTUSDT').book.sequenceStatus,'GAP_PARTIAL_SNAPSHOT');assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,0);
    assert.equal(flow.snapshot('TESTUSDT').windows[60].continuityEpoch,epoch,'depth gap must not erase aggressive-flow coverage');
    now+=3001;assert.equal(flow.snapshot('TESTUSDT').book,null);send(14,13);assert.ok(flow.snapshot('TESTUSDT').book);
    depthCallbacks[0].error(Error('DEPTH_DISCONNECTED'));assert.equal(flow.snapshot('TESTUSDT').book,null);assert.equal(flow.sockets.size,1);assert.equal(flow.snapshot('TESTUSDT').windows[60].coverage,'OBSERVED_STREAM');
    now+=30000;flow.watch(['TESTUSDT']);assert.equal(depthCallbacks.length,2);assert.equal(marketCallbacks.length,1);depthCallbacks[1].open();
    depthCallbacks[0].message({e:'depthUpdate',E:now,u:999,pu:14,b:[['99','2']],a:[['101','1']]});assert.equal(flow.snapshot('TESTUSDT').book,null,'old socket cannot restore a book');
    send(1,0);assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,0);assert.equal(flow.snapshot('TESTUSDT').book.lastUpdateId,1);
    now+=500;send(2,1);marketCallbacks[0].error(Error('MARKET_SHADOW_GAP'));
    assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,500,'independent market reconnect must not reset the depth certificate');
    const certificate=micro.advance({strategy:'TREND_PULLBACK',direction:'LONG',setupTrace:{recoveryEventAt:start}},frames(),policy,start+1000);
    depthCallbacks[1].error(Error('DEPTH_FAILURE'));assert.deepEqual(micro.advance({strategy:'TREND_PULLBACK',direction:'LONG',setupTrace:{recoveryEventAt:start}},frames(),policy,start+1000),certificate);
    flow.watch([]);assert.equal(flow.sockets.size,0);assert.equal(flow.depthSockets.size,0);
  }finally{flow.stop();}
});
test('Shadow depth connection failure is fail-open and leaves market streams/strategy decisions unchanged',()=>{
  const flow=new ShadowFlow({now:()=>start,connect:()=>()=>{},connectDepth:()=>{throw Error('DEPTH_OFFLINE');}});
  try{assert.doesNotThrow(()=>flow.watch(['TESTUSDT']));assert.equal(flow.sockets.size,1);assert.equal(flow.depthSockets.size,0);assert.equal(flow.snapshot('TESTUSDT').book,null);assert.equal(flow.symbols.get('TESTUSDT').depthError,'DEPTH_OFFLINE');}finally{flow.stop();}
});

for(const side of ['LONG','SHORT'])test(`MR ${side}: arming/update metadata survives alpha, emits once and retains frozen range`,async()=>{
  const e=new StrategyEngine(),f=require('../test-support/scalping-fixture').frames('MEAN_REVERSION',side,start),r={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL',rangeContext:{valid:true,quality:65}},p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});
  Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:96,recentHigh:104});f['5m'].rsi=50;e.detectDetailed('TESTUSDT',r,f,market,p,start);
  const runtime=Object.create(service('engine').prototype),events=[];runtime.events={add:async(...args)=>events.push(args)};
  f['5m'].rsi=side==='LONG'?28:72;const armed=e.detectDetailed('TESTUSDT',r,f,market,p,start+1000);assert.equal(armed.detected.length,1);const outcome=armed.outcomes.find(o=>o.strategy==='MEAN_REVERSION');assert.equal(outcome.transition.reason,'ZONE_ENTRY');assert.ok(outcome.armed);
  await runtime.strategyTransitions('TESTUSDT',armed.outcomes,p);await runtime.strategyTransitions('TESTUSDT',armed.outcomes,p);
  for(let i=2;i<6;i++)await runtime.strategyTransitions('TESTUSDT',e.detectDetailed('TESTUSDT',r,f,market,p,start+i*1000).outcomes,p);
  assert.equal(events.filter(v=>v[0]==='RSI_EXTREME_ARMED').length,1);const a=events[0][3];assert.equal(a.strategy,'MEAN_REVERSION');assert.equal(a.extremeAt,start+1000);assert.equal(a.rangeLow,98);assert.equal(a.rangeHigh,102);assert.equal(a.rangeMid,100);assert.ok(a.candidateId);assert.equal(a.direction,side);
  const pending=e.alphaPending.get('TESTUSDT:MEAN_REVERSION').raw;pending.microEntry.candle={old:true};pending.microEntry.triggerLevel=100;
  f['5m'].rsi=side==='LONG'?23:77;const updated=e.detectDetailed('TESTUSDT',r,f,market,p,start+6000);
  await runtime.strategyTransitions('TESTUSDT',updated.outcomes,p);await runtime.strategyTransitions('TESTUSDT',updated.outcomes,p);
  assert.equal(events.filter(v=>v[0]==='RSI_EXTREME_UPDATED').length,1);const u=events.at(-1)[3];assert.equal(u.candidateId,a.candidateId);assert.equal(u.extremeRsi,f['5m'].rsi);assert.equal(u.extremeUpdatedAt,start+6000);assert.equal(u.rangeMid,100);
  assert.equal(e.alphaPending.get('TESTUSDT:MEAN_REVERSION').raw.microEntry.candle,undefined,'existing deeper-extreme rearm remains intact');
  const recovered=Object.create(service('engine').prototype),restartEvents=[];recovered.events={add:async(...args)=>restartEvents.push(args)};
  const saved=e.alphaPending.get('TESTUSDT:MEAN_REVERSION').raw;
  const record={id:93,symbol:'TESTUSDT',strategy:'MEAN_REVERSION',direction:side,regime:'RANGE',entryReference:saved.entryReference,stopPrice:saved.stopPrice,targetPrice:saved.targetCandidates[0],detectedAt:new Date(saved.timestamp),validUntil:new Date(Date.now()+300000),features:saved.featuresSnapshot,decisionHistory:{activeInstance:saved.id}};
  resetModels({Opportunity:{findAll:async()=>[record]}});recovered.strategies=new StrategyEngine();
  await recovered.restoreStrategyEpisodes('TESTUSDT',{mode:'PAPER',settlementAsset:'USDT',paperGeneration:1,accountingPeriod:{generation:1}});
  assert.equal(recovered.strategies.context('TESTUSDT').candidate.candidateId,a.candidateId);
  await recovered.strategyTransitions('TESTUSDT',recovered.strategies.detectDetailed('TESTUSDT',r,f,market,p,Date.now()).outcomes,p);assert.equal(restartEvents.length,0);
  const disabled=e.detectDetailed('TESTUSDT',{...r,name:'UNCERTAIN',rangeContext:{valid:false}},f,market,p,start+8000);await runtime.strategyTransitions('TESTUSDT',disabled.outcomes,p);assert.equal(e.context('TESTUSDT').candidate,null);assert.equal(events.filter(v=>v[0]==='RSI_EXTREME_ARMED').length,1);
});
test('MR deeper extreme before an Opportunity reports the observed price without changing the candidate rules',()=>{
  const e=new StrategyEngine(),f=require('../test-support/scalping-fixture').frames('MEAN_REVERSION','LONG',start),r={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL',rangeContext:{valid:true,quality:65}},p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});
  Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:90,recentHigh:110});f['5m'].rsi=50;e.detectDetailed('TESTUSDT',r,f,market,p,start);
  f['5m'].rsi=28;const first=e.detectDetailed('TESTUSDT',r,f,market,p,start+1000);assert.ok(first.outcomes.find(o=>o.strategy==='MEAN_REVERSION').armed);assert.equal(first.detected.length,1);
  const id=e.context('TESTUSDT').candidate.candidateId;f['5m'].rsi=23;f['5m'].close=98.4;
  const update=e.detectDetailed('TESTUSDT',r,f,market,p,start+2000).outcomes.find(o=>o.strategy==='MEAN_REVERSION');assert.equal(update.extremeUpdated.candidateId,id);assert.equal(update.extremeUpdated.extremePrice,98.4);assert.equal(update.extremeUpdated.extremeUpdatedAt,start+2000);assert.equal(update.extremeUpdated.rangeMid,100);assert.equal(update.armed,undefined);
});
test('gross RR rejection freezes exact failing inputs and survives immutable terminal persistence',async()=>{
  const x=bo(),previous=x.first,before=service('decision-observability').capture(x.e,'TESTUSDT');x.f['5m'].close=103;
  const result=tick(x,start+1000),outcome=result.outcomes.find(o=>o.strategy==='BREAKOUT');assert.match(outcome.reason,/ENTRY_WINDOW_NET_INSUFFICIENT/);
  const evidence=outcome.viabilityEvidence.rejectionEvidence,expected=(previous.referenceTarget-103)/(103-previous.stopPrice);
  assert.equal(evidence.grossRRAtRejection,expected);assert.equal(evidence.entryReferenceAtRejection,103);assert.equal(evidence.ATR5m,1);assert.equal(evidence.projectedFillAtRejection,outcome.viabilityEvidence.entryWindow.projectedEntry);
  const changes=service('decision-observability').confirmationChanges(before,x.e,result,'TESTUSDT',x.f,x.p,start+1000);assert.deepEqual(changes[0].event.evidence.rejectionEvidence,evidence);
  const runtime=Object.create(service('engine').prototype),record=row({id:91,status:'DETECTED',features:{detection:{grossRR:2}},decisionHistory:{activeInstance:previous.id,lifecycle:[]}});
  resetModels({Opportunity:{findByPk:async()=>record}});await runtime.finalizeOpportunity({...previous,dbId:91},'INVALIDATED',{},null,outcome.reason,{origin:'DETECTION_RESET',rejectionEvidence:evidence});
  assert.equal(record.decisionHistory.terminal.rejectionEvidence.opportunityId,91);assert.equal(record.decisionHistory.terminal.rejectionEvidence.grossRRAtRejection,expected);assert.deepEqual(record.features.detection,{grossRR:2});
  evidence.grossRRAtRejection=999;x.f['5m'].close=100;await runtime.finalizeOpportunity({...previous,dbId:91},'INVALIDATED',{},null,'later');
  assert.equal(record.decisionHistory.terminal.rejectionEvidence.grossRRAtRejection,expected);assert.equal(record.decisionHistory.lifecycle.length,1);
});
test('final revalidation records current failing RR rather than detection RR',()=>{
  const x=bo();closed(x.f,start,start+60001);const op=tick(x,start+60001).opportunities[0],detection=op.entryReference;
  const events=service('decision-observability'),created=events.initialEvents(x.first,start).find(v=>v.type==='OPPORTUNITY_CREATED'),confirmed=events.initialEvents(op,start+60001).find(v=>v.type==='CONFIRMATION_CONFIRMED');
  assert.equal(created.evidence.rewardRisk.stage,'DETECTION');assert.equal(confirmed.evidence.rewardRisk.stage,'CONFIRMATION');
  const previousRR=confirmed.evidence.rewardRisk.grossRR;
  x.f['5m'].close=103;const failed=x.e.revalidateOpportunity(op,x.r,x.f,x.p,start+60001);assert.equal(failed.valid,false);
  assert.equal(failed.viabilityEvidence.rejectionEvidence.entryReferenceAtRejection,103);assert.equal(failed.viabilityEvidence.rejectionEvidence.stage,'FINAL_REVALIDATION');assert.equal(op.entryReference,detection);
  assert.equal(confirmed.evidence.rewardRisk.grossRR,previousRR);assert.notEqual(previousRR,failed.viabilityEvidence.rejectionEvidence.grossRRAtRejection);
});
test('net economics rejection persists exact projected costs/quantity without mutating economics or detection',async()=>{
  const runtime=Object.create(service('engine').prototype),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},id:'net-episode',dbId:92,symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',entryReference:100,stopPrice:99,targetCandidates:[101.65],spreadPct:.02,quoteVolume:1e9,volatility:1,featuresSnapshot:{detection:{entryReference:99.9}}};
  const result=runtime.entryEconomics(op,policy,{mode:'PAPER',quantity:3,now:start});assert.equal(result.reason,'NET_RISK_REWARD_INSUFFICIENT');assert.ok(result.evidence.grossRiskReward>=1.5);
  const record=row({id:92,status:'WATCHING',decisionHistory:{activeInstance:op.id,lifecycle:[]}});resetModels({Opportunity:{findByPk:async()=>record}});
  await runtime.finalizeOpportunity(op,result.reason,{},null,result.reason);const saved=record.decisionHistory.terminal.rejectionEvidence;
  assert.equal(saved.expectedNetTargetR,result.evidence.expectedNetTargetR);assert.equal(saved.projectedFillAtRejection,result.evidence.projectedFill);assert.equal(saved.quantity,3);assert.equal(saved.stopPriceAtRejection,99);
  assert.equal(saved.expectedEntryFeeUsd,result.evidence.expectedEntryFeeUsd);assert.equal(saved.expectedExitFeeUsd,result.evidence.expectedExitFeeUsd);assert.deepEqual(saved.exitSlippageReserve,result.evidence.exitSlippageReserve);
  result.evidence.exitSlippageReserve.value=999;assert.notEqual(saved.exitSlippageReserve.value,999);assert.equal(op.featuresSnapshot.detection.entryReference,99.9);
});
test('last PAPER precommit rejection carries its own economics through the generic admission error',async()=>{
  const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},id:'last-precommit',dbId:94,symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',entryReference:100,stopPrice:99,targetCandidates:[101.65],spreadPct:.02,quoteVolume:1e9,volatility:1};
  const economic=economics(op,policy,{mode:'PAPER',quantity:3});assert.equal(economic.reason,'NET_RISK_REWARD_INSUFFICIENT');
  resetModels({Configuration:{findOne:async()=>({mode:'PAPER',state:'RUNNING'})},Position:{findByPk:async()=>({managedByBot:true,status:'PENDING_ENTRY'})},Order:{findOne:async()=>({status:'SUBMITTING'})}});
  const execution=new Execution(noNetwork,{},noNetwork);execution.paperTransaction=async work=>work({LOCK:{UPDATE:'UPDATE'}});
  await assert.rejects(execution.commitPaperFill({id:1},op,{quantity:3},policy,{clientOrderId:'owned'},{quantity:3},()=>{}),error=>{
    assert.equal(error.code,'REJECTED_ENTRY_ADMISSION');assert.equal(error.postNotSent,true);assert.equal(error.economicRejectionReason,'NET_RISK_REWARD_INSUFFICIENT');
    assert.equal(error.economicViability.expectedNetTargetR,economic.evidence.expectedNetTargetR);
    const evidence=service('decision-observability').netEconomicsRejection(op,error.economicViability,error.economicRejectionReason,'EXECUTION_PRECOMMIT');assert.equal(evidence.stage,'EXECUTION_PRECOMMIT');assert.equal(evidence.quantity,3);assert.equal(evidence.projectedFillAtRejection,economic.evidence.projectedFill);return true;
  });
});
for(const side of ['LONG','SHORT']){
  test(`BO ${side}: debounce alone cannot authorize; closed acceptance does`,()=>{const x=bo(side);assert.equal(tick(x,start+10000).opportunities.length,0);closed(x.f,start,start+60001,side);const op=tick(x,start+60001).opportunities[0];assert.ok(op);assert.equal(op.id,x.first.id);assert.equal(op.microEntry.stage,'ACCEPTANCE_CONFIRMED');assert.equal(x.e.revalidateOpportunity(op,x.r,x.f,x.p,start+60001).valid,true);});
  test(`BO ${side}: inside close and retest without reclaim never enter`,()=>{const x=bo(side);closed(x.f,start,start+60001,side,side==='LONG'?100.9:99.1);assert.equal(tick(x,start+60001).opportunities.length,0);x.f['5m'].close=x.first.breakoutEvidence.level+x.sign*.05;assert.equal(tick(x,start+61000).opportunities.length,0);assert.equal(x.e.alphaPending.get('TESTUSDT:BREAKOUT').raw.id,x.first.id);assert.equal(x.e.alphaPending.get('TESTUSDT:BREAKOUT').raw.microEntry.stage,'WAITING_RECLAIM');});
  test(`BO ${side}: >2 ATR only enters after retest/reclaim and current trigger cross`,()=>{const x=bo(side);x.f['5m'].high=105;x.f['5m'].low=99;closed(x.f,start,start+60001,side);assert.equal(tick(x,start+60001).opportunities.length,0);let op=x.e.alphaPending.get('TESTUSDT:BREAKOUT').raw;assert.equal(op.microEntry.reason,'BREAKOUT_OVEREXPANDED_RETEST_REQUIRED');
    x.f['5m'].close=x.first.breakoutEvidence.level+x.sign*.05;tick(x,start+61000);closed(x.f,start+61000,start+180001,side,x.first.breakoutEvidence.level+x.sign*.19);x.f.microCandles=[x.f.microCandles.at(-1)];x.f['5m'].close=x.f.microCandles.at(-1).close-x.sign*.001;assert.equal(tick(x,start+180001).opportunities.length,0);
    x.f['5m'].close=x.first.breakoutEvidence.level+x.sign*.21;op=tick(x,start+180002).opportunities[0];assert.ok(op);assert.equal(op.id,x.first.id);assert.equal(op.microEntry.stage,'RECLAIM_CONFIRMED');assert.equal(op.microEntry.triggerCrossAt,start+180002);
    assert.equal(x.e.revalidateOpportunity(op,x.r,x.f,x.p,start+180002).valid,true);assert.equal(economics(op,{...x.p,liveFeeEstimatePct:10},{mode:'PAPER'}).accepted,false);
  });
}
for(const patch of ['CURRENT','FUTURE','STALE','WRONG_DIRECTION'])test(`closed 1m certificate rejects ${patch}`,()=>{const x=bo();closed(x.f,start,start+60001);const candle=x.f.microCandles.at(-1);x.f.microCandles=[candle];if(patch==='CURRENT')candle.closed=false;if(patch==='FUTURE'){candle.openTime+=60000;candle.closeTime+=60000;candle.eventTime+=60000;}if(patch==='STALE')candle.receivedAt=start-120001;if(patch==='WRONG_DIRECTION')[candle.open,candle.close]=[candle.close,candle.open];assert.equal(tick(x,start+60001).opportunities.length,0);});
test('final range expansion blocks previously accepted BO certificate; no TP/MR effect',()=>{const x=bo();closed(x.f,start,start+60001);const op=tick(x,start+60001).opportunities[0];x.f['5m'].high=105;assert.equal(x.e.revalidateOpportunity(op,x.r,x.f,x.p,start+60001).valid,false);});
test('BO final extension limits and TTL remain hard gates',()=>{const x=bo();closed(x.f,start,start+60001);const op=tick(x,start+60001).opportunities[0];for(const price of [101.29,104.61]){const f=structuredClone(x.f);f['5m'].close=price;assert.equal(x.e.revalidateOpportunity({...op,referenceTarget:130},x.r,f,x.p,start+60001).valid,false);}assert.equal(x.e.revalidateOpportunity(op,x.r,x.f,x.p,op.validUntil).valid,false);});
for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: restart preserves thesis but discards the micro certificate`,()=>{
  const f=frames(101.4),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},strategy,direction:side,timestamp:start,setupTrace:{recoveryEventAt:start},meanReversionEvidence:{at:start},breakoutEvidence:{level:101},microEntry:null};closed(f,start,start+60001,side,side==='LONG'?101.3:101.5);op.microEntry=micro.advance(op,f,policy,start+60001);
  const record={id:1,symbol:'TESTUSDT',strategy,direction:side,regime:'TREND_UP',detectedAt:new Date(start),validUntil:new Date(start+300000),entryReference:101.4,stopPrice:99,targetPrice:106,features:{localSetup:op.localSetup,microEntry:op.microEntry,setupTrace:op.setupTrace,meanReversionEvidence:op.meanReversionEvidence,breakoutEvidence:op.breakoutEvidence},decisionHistory:{activeInstance:'same-id'}};
  const restored=micro.restore(record,start+60001);assert.ok(restored);assert.equal(restored.id,'same-id');assert.equal(restored.microEntry.ready,false);assert.equal(restored.microEntry.triggerCrossAt,undefined);assert.equal(restored.microEntry.candle,undefined);assert.equal(restored.microEntry.rearmAt,start+60001);
  assert.equal(micro.validate(restored,f,policy,start+240001).valid,false,'old certificate cannot authorize after downtime');
});
for(const side of ['LONG','SHORT'])test(`TP ${side}: directional closed micro + break; adverse slope5 is telemetry only`,()=>{const sign=side==='LONG'?1:-1,f=frames(100),op=certificatePlan('TREND_PULLBACK',side);f['5m'].ema20Slope=-sign;assert.equal(micro.advance(op,f,policy,start+15000).ready,false);closed(f,start,start+60001,side,100+sign*.1);op.microEntry=micro.advance(op,f,policy,start+60001);assert.equal(op.microEntry.ready,false);f['5m'].close=100+sign*.2;assert.equal(micro.advance(op,f,policy,start+60001).ready,true);});
for(const side of ['LONG','SHORT'])test(`MR ${side}: RSI arms, recovery alone cannot enter, closed price reversal crosses`,()=>{const e=new StrategyEngine(),f=require('../test-support/scalping-fixture').frames('MEAN_REVERSION',side,start),r={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL',rangeContext:{valid:true,quality:65}},p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:96,recentHigh:104});f['5m'].rsi=50;e.detect('TESTUSDT',r,f,market,p,start);f['5m'].rsi=side==='LONG'?28:72;assert.equal(e.detect('TESTUSDT',r,f,market,p,start+1000).length,0);assert.equal(e.context('TESTUSDT').status,'EXTREME_ARMED');f['5m'].rsi=50;assert.equal(e.detect('TESTUSDT',r,f,market,p,start+20000).length,0);closed(f,start+1000,start+120001,side);const op=e.detect('TESTUSDT',r,f,market,p,start+120001)[0];assert.ok(op);assert.equal(op.targetCandidates[0],100);for(const name of ['TREND_UP','UNCERTAIN'])assert.equal(e.revalidateOpportunity(op,{...r,name,rangeContext:{valid:false}},f,p,start+120001).valid,false);assert.equal(e.selectorResult({...r,volatility:'HIGH_VOLATILITY'},f,p).find(x=>x.strategy==='MEAN_REVERSION').eligible,false);});
test('PAPER economics shares actual simulator projection, final quantity, fees and reserve exactly once',()=>{const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104],spreadPct:.02,quoteVolume:1e9,volatility:1,executionLiquidity:{accepted:true,expectedPrice:100.03,at:start}};const e=new Execution(noNetwork,{},noNetwork),fill=e.paperFill(op,policy),result=economics(op,policy,{mode:'PAPER',quantity:7,liquidity:op.executionLiquidity,now:start});assert.equal(result.evidence.projectedFill,fill.entry);assert.equal(result.evidence.quantity,7);assert.ok(result.evidence.exitSlippageReserve.value>0);assert.equal(result.evidence.grossTargetProfitUsd,(104-fill.entry)*7);assert.equal(result.evidence.expectedNetTargetProfitUsd,result.evidence.grossTargetProfitUsd-result.evidence.expectedEntryFeeUsd-result.evidence.expectedExitFeeUsd-result.evidence.exitSlippageReserve.value);assert.equal(result.evidence.expectedFundingCostUsd,null);});
test('economically degraded PAPER creates zero positions',async()=>{let created=0;resetModels({Position:{count:async()=>0,create:async()=>{created++;assert.fail('must never create');}}});const e=new Execution(noNetwork,{},noNetwork);await assert.rejects(e.open({localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:'TESTUSDT',direction:'LONG',entryReference:100,stopPrice:99.8,targetCandidates:[100.45]}, {quantity:1},policy,'PAPER',{tick:'.0001'}),{code:'NET_RISK_REWARD_INSUFFICIENT'});assert.equal(created,0);});
test('LIVE post-fill degradation is durable evidence and never a forced close',async()=>{const p=row({id:1,mode:'LIVE',symbol:'TESTUSDT',entryPrice:100.4,stopPrice:98,targetPrice:104,quantity:3,policySnapshot:policy,thesis:{economicViability:{expectedNetTargetR:1.8}}}),events=[];const e=new Execution(noNetwork,{add:async(...args)=>events.push(args)},noNetwork);e.flattenUnprotected=()=>assert.fail('no forced close');await e.recordPostFillEconomics(p,{direction:'LONG',entryReference:100,targetCandidates:[104]},.2);assert.ok(p.thesis.postFillExpectedNetTargetR<1.5);assert.equal(events[0][0],'POST_FILL_ECONOMICS_DEGRADED');await e.recordPostFillEconomics(p,{direction:'LONG',entryReference:100,targetCandidates:[104]},.2);assert.equal(events.length,1);});
for(const rate of [-.001,.001])for(const partial of [false,true])test(`funding atomic R: rate ${rate}, partial ${partial}, restart/idempotency and close`,async()=>{const p=row({id:1,mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',side:'LONG',symbol:'TESTUSDT',settlementAsset:'USDT',remainingQuantity:partial?6:10,initialRiskUsd:20,netPnl:partial?3:-.1,funding:0,fundingState:{nextFundingTime:start,rate,intervalHours:1}}),bot=row({paperBalance:1000}),transactions=[];let calls=0;
  const original=p.update;p.update=async(values,options)=>{transactions.push(options.transaction);assert.ok(Object.hasOwn(values,'funding')&&Object.hasOwn(values,'netPnl')&&Object.hasOwn(values,'realizedR'));calls++;return original.call(p,values);};
  resetModels({Configuration:{findOne:async()=>bot},Position:{findByPk:async()=>p}});const execution={paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},events={add:async()=>{}};
  const before=Number(p.netPnl),payment=p.remainingQuantity*100*rate*-1;await new Exit(execution,events).applyFunding(p,100,start);assert.equal(p.netPnl,before+payment);assert.equal(p.realizedR,p.netPnl/20);assert.equal(bot.paperBalance,1000+payment);
  await new Exit(execution,events).applyFunding(p,100,start);assert.equal(calls,1);await new Exit(execution,events).applyFunding(p,100,start+3600000);assert.equal(calls,2);assert.equal(p.realizedR,p.netPnl/20);p.status='CLOSED';await new Exit(execution,events).applyFunding(p,100,start+7200000);assert.equal(calls,2);assert.ok(transactions.every(Boolean));
});
for(const seconds of OFFSETS)test(`first minutes ${seconds}s captures current observed evidence idempotently`,()=>{const p={id:1,mode:'PAPER',side:'LONG',entryPrice:100,stopPrice:98,currentStop:100,currentTarget:104,targetPrice:104,remainingQuantity:6,partialTaken:true,exitState:{stopUpdates:[{reason:'BREAK_EVEN'},{reason:'ATR_TRAILING'}]},thesis:{entryFilledAt:new Date(start).toISOString()}};const rows=schedules(p),scheduled=rows.find(r=>r.stage===String(seconds)),now=start+seconds*1000;const observation=observe(p,scheduled,{now,restartedAt:start,contract:{price:101,eventTime:now,receivedAt:now},mark:{price:100.9,eventTime:now,receivedAt:now}});assert.equal(observation.status,'RECORDED');assert.equal(observation.evidence.grossPriceR,.5);assert.equal(observation.evidence.partialApplied,true);assert.equal(observation.evidence.breakEvenApplied,true);assert.equal(observation.evidence.trailingApplied,true);assert.equal(new Set(rows.map(r=>r.snapshotKey)).size,6);assert.deepEqual(schedules(p),rows);for(const patch of [{closedAt:new Date(now-1)},{},{},{}]){const args=patch.closedAt?{}:{restartedAt:now+1};assert.equal(observe({...p,...patch},scheduled,{now,contract:null,...args}).status,'MISSING');}});
test('first-minutes worker queries positions in one batch and updates only pending rows',async()=>{const p={id:1,mode:'PAPER',side:'LONG',entryPrice:100,stopPrice:98,thesis:{entryFilledAt:new Date(start).toISOString()}},pending=schedules(p).map((r,i)=>({...r,id:i+1})),calls=[];const db={TelemetrySnapshot:{findAll:async()=>pending,update:async(v,q)=>calls.push(q)},Position:{findAll:async q=>{assert.deepEqual(q.where.id,[1]);return[p];}}};const service=new FirstMinutes(db,()=>({}),{now:()=>start+400000});await service.tick();assert.equal(calls.length,6);assert.ok(calls.every(q=>q.where.status==='PENDING'));});
test('shadow aggressive semantics, windows, future rejection, book gap and unavailable fields',()=>{let now=start;const s=new ShadowFlow({now:()=>now,connect:()=>()=>{}});s.watch(['TESTUSDT']);try{s.accept('TESTUSDT',{e:'aggTrade',a:1,p:'100',q:'2',m:false,T:now});s.accept('TESTUSDT',{e:'aggTrade',a:2,p:'100',q:'1',m:true,T:now});assert.equal(s.accept('TESTUSDT',{e:'aggTrade',a:3,p:'100',q:'1',m:true,T:now+1}),false);s.accept('TESTUSDT',{e:'forceOrder',E:now,o:{T:now,S:'SELL',ap:'100',z:'1'}});let d=s.snapshot('TESTUSDT');assert.equal(d.windows[10].buyNotional,200);assert.equal(d.windows[10].sellNotional,100);assert.equal(d.windows[10].longLiquidationNotional,100);assert.equal(d.windows[10].thresholdValue,null);assert.equal(d.openInterest,null);assert.equal(d.book,null);assert.equal(d.topTrader,null);now+=11000;assert.equal(s.snapshot('TESTUSDT').windows[10].tradeCount,0);assert.equal(s.snapshot('TESTUSDT').windows[30].tradeCount,2);s.accept('TESTUSDT',{e:'depthUpdate',E:now,u:2,pu:1,b:[['99','2']],a:[['101','1']]});s.accept('TESTUSDT',{e:'depthUpdate',E:now,u:4,pu:3,b:[['99','2']],a:[['101','1']]});assert.equal(s.snapshot('TESTUSDT').book.sequenceStatus,'GAP_PARTIAL_SNAPSHOT');now+=3001;assert.equal(s.snapshot('TESTUSDT').book,null);}finally{s.stop();}});
test('shadow unavailable/disabled changes no strategic certificate and requests are globally limited',async()=>{let now=start,requests=0;const s=new ShadowFlow({now:()=>now,connect:()=>()=>{},read:async()=>{requests++;throw Error('UNAVAILABLE');}}),f=frames(),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},strategy:'TREND_PULLBACK',direction:'LONG',setupTrace:{recoveryEventAt:start}};closed(f,start,start+60001);const before=micro.advance(op,f,policy,start+60001);s.watch(['TESTUSDT','OTHERUSDT']);try{await s.poll();await s.poll();assert.equal(requests,1);assert.deepEqual(micro.advance(op,f,policy,start+60001),before);now+=2000;await s.poll();assert.equal(requests,2);assert.equal(s.snapshot('TESTUSDT').openInterest,null);const disabled=new ShadowFlow({enabled:false});assert.deepEqual(micro.advance(op,f,policy,start+60001),before);assert.equal(disabled.snapshot('TESTUSDT').coverage,'UNAVAILABLE');}finally{s.stop();}});
test('shadow buffers bounded and adaptive percentile waits for sufficient sample',()=>{let now=start;const s=new ShadowFlow({now:()=>now,connect:()=>()=>{}});s.watch(['TESTUSDT']);try{for(let i=1;i<=MAX_EVENTS+10;i++)s.accept('TESTUSDT',{e:'aggTrade',a:i,p:'100',q:String(i),m:i%2===0,T:now});const retained=s.symbols.get('TESTUSDT').trades.length;assert.ok(retained<=MAX_EVENTS&&retained>=1000);const d=s.snapshot('TESTUSDT');assert.equal(d.windows[60].sampleSize,retained);assert.ok(d.windows[60].thresholdValue>0);assert.equal(d.windows[60].coverage,'PARTIAL');}finally{s.stop();}});

test('shared 1m cache: one stream, current/closed separation, bounded history and no REST',()=>{
  let connections=0;const reports=[],m=new MicroMarket({candlesWs:(symbol,interval)=>{assert.equal(interval,'1m');connections++;return()=>{};}},(...args)=>reports.push(args));
  m.watch('TESTUSDT');m.watch('TESTUSDT');assert.equal(connections,1);
  const candle={openTime:start,closeTime:start+60000,eventTime:start+1000,open:100,high:101,low:99,close:100.5,volume:10,closed:false};
  assert.equal(m.accept('TESTUSDT',candle,start+1000),true);assert.equal(m.snapshot('TESTUSDT',start+1000).microCandles.length,0);
  assert.equal(m.accept('TESTUSDT',{...candle,closed:true,eventTime:start+59000},start+59000),false);
  for(let i=0;i<20;i++){const at=start+i*60000;m.accept('TESTUSDT',{...candle,openTime:at,closeTime:at+60000,eventTime:at+60000,closed:true},at+60000);}
  assert.equal(m.rows.get('TESTUSDT').length,10);assert.equal(m.accept('TESTUSDT',candle,start+1200000),false);
  m.check(start+1320001);assert.ok(reports.some(r=>r[0]==='MICRO_STALE_START'));m.accept('TESTUSDT',{...candle,openTime:start+1320000,closeTime:start+1380000,eventTime:start+1320002},start+1320002);assert.ok(reports.some(r=>r[0]==='MICRO_STALE_RECOVERY'));m.stop();assert.equal(m.rows.size,0);
});
test('final certificate refuses malformed duration, event before close and altered trigger',()=>{
  const f=frames(100.4),op=certificatePlan('TREND_PULLBACK','LONG',100.4);closed(f,start,start+60001, 'LONG',100.3);op.microEntry=micro.advance(op,f,policy,start+60001);
  assert.equal(micro.validate(op,f,policy,start+60001).valid,true);
  for(const patch of [{closeTime:start+59000},{eventTime:start+59999},{closed:false}]){const copy=structuredClone(op);Object.assign(copy.microEntry.candle,patch);assert.equal(micro.validate(copy,f,policy,start+60001).valid,false);}
  const copy=structuredClone(op);copy.microEntry.triggerLevel=99;assert.equal(micro.validate(copy,f,policy,start+60001).valid,false);
});
test('restart refuses incomplete or expired persisted episode without fabricating evidence',()=>{
  for(const record of [{features:{}},{features:{microEntry:{version:1,startedAt:start+1}}},{features:{microEntry:{version:1,startedAt:start}},validUntil:new Date(start)}])assert.equal(micro.restore(record,start),null);
});
test('MR arming enforces range position and deeper extreme discards the earlier rejection',()=>{
  const e=new StrategyEngine(),f={...require('../test-support/scalping-fixture').frames('MEAN_REVERSION','LONG',start),'5m':{...require('../test-support/scalping-fixture').frames('MEAN_REVERSION','LONG',start)['5m'],close:100}},r={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL',rangeContext:{valid:true,quality:65}},p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:96,recentHigh:104});f['5m'].rsi=50;e.detect('TESTUSDT',r,f,market,p,start);f['5m'].rsi=28;e.detect('TESTUSDT',r,f,market,p,start+1000);assert.equal(e.context('TESTUSDT').candidate,null);
  f['5m'].rsi=50;e.detect('TESTUSDT',r,f,market,p,start+2000);f['5m'].close=98.5;f['5m'].rsi=28;e.detect('TESTUSDT',r,f,market,p,start+3000);closed(f,start+3000,start+120001,'LONG',98.49);e.detect('TESTUSDT',r,f,market,p,start+120001);const first=e.alphaPending.get('TESTUSDT:MEAN_REVERSION').raw;assert.ok(first.microEntry.candle);f['5m'].rsi=27;e.detect('TESTUSDT',r,f,market,p,start+120001);const later=e.alphaPending.get('TESTUSDT:MEAN_REVERSION').raw;assert.equal(later.id,first.id);assert.ok(later.microEntry.candle);assert.equal(later.microEntry.startedAt,first.microEntry.startedAt);
});
test('first-minutes retry restores schedules once, including restart and SQL idempotency',async()=>{
  const calls=[],p={id:1,thesis:{entryFilledAt:new Date(start).toISOString(),strategyEntryEvidence:{stage:'ACCEPTANCE_CONFIRMED'}}};let fail=true;
  const worker=new FirstMinutes({TelemetrySnapshot:{bulkCreate:async(rows,options)=>{if(fail){fail=false;throw Error('DB_UNAVAILABLE');}calls.push({rows,options});}}},()=>({}),{now:()=>start+60001});
  await assert.rejects(worker.ensurePositions([p]));await worker.ensurePositions([p]);await worker.ensurePositions([p]);assert.equal(calls.length,1);assert.equal(calls[0].rows.length,6);assert.equal(calls[0].options.ignoreDuplicates,true);assert.equal(observe(p,calls[0].rows[0],{now:start+60001,restartedAt:worker.restartedAt}).evidence.missingReason,'OFFLINE_AT_SCHEDULE');
});
test('first-minutes scheduling never borrows PAPER financial transaction; missing and future ticks are explicit',async()=>{
  const transaction={},p={id:1,side:'LONG',thesis:{entryFilledAt:new Date(start).toISOString()}},calls=[];
  const worker=new FirstMinutes({TelemetrySnapshot:{bulkCreate:async(rows,options)=>calls.push(options)}},()=>({}));await worker.schedule(p,transaction);assert.equal(calls[0].transaction,undefined);
  const row=schedules(p)[0];assert.equal(observe(p,row,{now:start+14999}).evidence.missingReason,'OBSERVATION_NOT_DUE');assert.equal(observe(p,row,{now:start+15000,contract:{price:100,eventTime:start+15001,receivedAt:start+15000}}).evidence.missingReason,'CONTRACT_TICK_MISSING_OR_STALE');
});
test('shadow OI price freshness, stale/null context and 429 cooldown',async()=>{
  let now=start,requestCount=0;const flow=new ShadowFlow({now:()=>now,connect:()=>()=>{},read:async path=>{assert.ok(path.includes('openInterest'));requestCount++;if(requestCount===1)return{openInterest:'100',time:now};throw Object.assign(Error('RATE_LIMIT'),{response:{status:429}});}});flow.watch(['TESTUSDT']);try{
    flow.accept('TESTUSDT',{e:'aggTrade',T:now,a:1,p:'100',q:'1',m:false});await flow.poll();assert.equal(flow.snapshot('TESTUSDT').openInterest.price,100);now+=120000;await flow.poll();assert.equal(flow.cooldownUntil,now+300000);now+=2000;await flow.poll();assert.equal(requestCount,2);now+=180000;assert.equal(flow.snapshot('TESTUSDT').openInterest,null);assert.equal(flow.snapshot('TESTUSDT').topTrader,null);assert.equal(flow.snapshot('TESTUSDT').missingReasons.topTrader,'UNAVAILABLE_REQUIRES_API_KEY');
  }finally{flow.stop();}
});
test('shadow snapshot queue bounds, batches, deduplicates and tolerates unavailable storage',async()=>{
  const batches=[],t=new ProspectiveTelemetry({TelemetrySnapshot:{bulkCreate:async rows=>batches.push(rows)}},{snapshot:()=>({coverage:'PARTIAL'})},{limit:40});
  for(let i=0;i<45;i++)t.milestone({id:i,symbol:'TESTUSDT'},'OPPORTUNITY_DETECTED');t.milestone({id:0,symbol:'TESTUSDT'},'OPPORTUNITY_DETECTED');assert.equal(t.queue.length,40);assert.equal(t.dropped,5);await t.flushing;assert.deepEqual(batches.map(r=>r.length),[32,8]);
  const broken=new ProspectiveTelemetry({TelemetrySnapshot:{bulkCreate:async()=>{throw Error('DB_UNAVAILABLE');}}},{snapshot:()=>({})});broken.milestone({id:1},'ENTRY_FILL');await broken.flushing;assert.equal(broken.failures,1);assert.equal(broken.queue.length,0);
});
test('empty canonical schema includes telemetry unique key and pending/position indexes without a DB connection',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),Sequelize=require('sequelize'),created=[],indexes=[],module={exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/models'),'utf8'),{module,require:name=>name==='sequelize'?Sequelize:name==='../config'?{db:{database:'unit_test_only',username:'none',password:'none',host:'127.0.0.1',port:1}}:assert.fail('unexpected dependency '+name)});
  const db=module.exports;db.sequelize.getQueryInterface=()=>({queryGenerator:db.sequelize.dialect.queryGenerator,showAllTables:async()=>[],createTable:async(table,fields)=>created.push({table,fields}),showIndex:async()=>[],addIndex:async(table,fields,options)=>indexes.push({table,fields,options})});db.Configuration.findOrCreate=async()=>{};
  await service('schema').initialize(db);const telemetry=created.find(r=>r.table==='TelemetrySnapshots');assert.ok(telemetry);assert.equal(telemetry.fields.snapshotKey.unique,true);assert.ok(telemetry.fields.evidence);assert.ok(indexes.some(r=>r.table==='TelemetrySnapshots'&&r.options.name==='idx_telemetry_pending'));assert.ok(indexes.some(r=>r.table==='TelemetrySnapshots'&&r.options.name==='idx_telemetry_position'));
});
test('trailing diagnostics are throttled, change no protection state and send no Telegram',async()=>{
  const events=[],p={id:1,symbol:'TESTUSDT',side:'LONG',currentStop:99},exits=new Exit({}, {add:async(...args)=>events.push(args)});exits.runnerReady=()=>false;
  exits.observeTrailingCandidate(p,{},102,99,1,{},start);exits.observeTrailingCandidate(p,{},102,99,1,{},start+1);assert.equal(events.length,1);assert.equal(events[0][0],'TRAILING_CANDIDATE_REJECTED');assert.equal(events[0][3].reason,'NOT_RUNNER_READY');assert.equal(p.currentStop,99);exits.observeTrailingCandidate(p,{},102,99,1,{},start+300000);assert.equal(events.length,2);
});
test('runtime metadata describes software and policy with explicit Git unavailability semantics',async()=>{
  const data=await service('runtime-build').metadata(policy,{mode:'PAPER',settlementAsset:'USDT'},start);assert.equal(data.packageVersion,'3.0.0');assert.equal(data.policyFingerprint,policy.policyFingerprint);assert.equal(data.startedAt,new Date(start).toISOString());assert.equal(data.mode,'PAPER');assert.equal(data.settlementAsset,'USDT');if(data.gitCommit){assert.match(data.gitCommit,/^[a-f0-9]{40}$/);assert.equal(typeof data.gitDirty,'boolean');}else assert.equal(data.gitReason,'GIT_UNAVAILABLE');
});
for(const stage of ['WAITING_ACCEPTANCE','WAITING_RECLAIM'])test(`engine restart restores ${stage} once in the scoped measurement`,async()=>{
  const now=Date.now(),Engine=service('engine'),e=Object.create(Engine.prototype),bot={mode:'PAPER',settlementAsset:'USDT',paperGeneration:2,accountingPeriod:{generation:2,startedAt:new Date(now-60000).toISOString()}},record={id:7,symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',regime:'TREND_UP',detectedAt:new Date(now-30000),validUntil:new Date(now+300000),entryReference:101,stopPrice:99,targetPrice:105,decisionHistory:{activeInstance:'one-episode'},features:{localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},breakoutEvidence:{level:100},microEntry:{version:1,startedAt:now-30000,stage,events:[],ready:true,...(stage==='WAITING_RECLAIM'?{retestAt:now-20000,retestPrice:100,retestRequired:true}:{})}}};
  let reads=0;resetModels({Opportunity:{findAll:async query=>{reads++;assert.equal(query.where.mode,'PAPER');assert.equal(query.where.settlementAsset,'USDT');assert.ok(Reflect.ownKeys(query.where).some(key=>typeof key==='symbol'));return[record];}}});Object.assign(e,{strategies:new StrategyEngine(),measurementContext:async()=>bot});
  await e.restoreStrategyEpisodes('TESTUSDT',bot);await e.restoreStrategyEpisodes('TESTUSDT',bot);assert.equal(reads,1);const raw=e.strategies.alphaPending.get('TESTUSDT:BREAKOUT').raw;assert.equal(raw.id,'one-episode');assert.equal(raw.dbId,7);assert.equal(raw.microEntry.stage,stage);assert.equal(raw.microEntry.ready,false);assert.equal(raw.microEntry.triggerCrossAt,undefined);assert.equal(raw.microEntry.retestAt,record.features.microEntry.retestAt);
});
test('MR invalid range terminates the extreme rather than creating another episode every tick',()=>{
  const e=new StrategyEngine(),f=require('../test-support/scalping-fixture').frames('MEAN_REVERSION','LONG',start),r={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL',rangeContext:{valid:true,quality:65}},p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:96,recentHigh:104});f['5m'].rsi=50;e.detect('TESTUSDT',r,f,market,p,start);f['5m'].rsi=28;e.detect('TESTUSDT',r,f,market,p,start+1000);assert.ok(e.context('TESTUSDT').candidate);f['5m'].close=97.9;e.detect('TESTUSDT',r,f,market,p,start+2000);assert.equal(e.context('TESTUSDT').candidate,null);assert.equal(e.alphaPending.has('TESTUSDT:MEAN_REVERSION'),false);assert.equal(e.detect('TESTUSDT',r,f,market,p,start+3000).length,0);
});
test('late BO expansion requires retest without terminating or renewing its persisted episode',()=>{
  const x=bo();closed(x.f,start,start+60001);const op=tick(x,start+60001).opportunities[0],expiry=op.validUntil;
  x.f['5m'].high=105;const result=x.e.revalidateOpportunity(op,x.r,x.f,x.p,start+60001);assert.equal(result.valid,false);assert.ok(result.reason.includes('BREAKOUT_OVEREXPANDED_RETEST_REQUIRED'));assert.equal(service('opportunity-lifecycle').transientRejection(result.reason,op),true);
  tick(x,start+60002);const pending=x.e.alphaPending.get('TESTUSDT:BREAKOUT').raw;assert.equal(pending.id,op.id);assert.equal(pending.validUntil,expiry);assert.equal(pending.microEntry.stage,'WAITING_RETEST');assert.equal(pending.microEntry.ready,false);
});

for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: short downtime crossing needs a new post-restart candle`,()=>{
  const sign=side==='LONG'?1:-1,f=frames(100),op=certificatePlan(strategy,side);
  if(strategy==='BREAKOUT')op.microEntry={version:1,startedAt:start,retestAt:start+1000,retestRequired:true,stage:'WAITING_RECLAIM',events:[]};
  closed(f,start+1000,start+120001,side,100+sign*.1);op.microEntry=micro.advance(op,f,policy,start+120001);assert.ok(op.microEntry.candle);
  const record={id:1,symbol:'TESTUSDT',strategy,direction:side,regime:'TREND_UP',detectedAt:new Date(start),validUntil:new Date(start+300000),entryReference:100,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,spreadPct:op.spreadPct,liquidity:op.quoteVolume,volatility:op.volatility,features:{localSetup:op.localSetup,microEntry:op.microEntry,setupTrace:op.setupTrace,meanReversionEvidence:op.meanReversionEvidence,breakoutEvidence:op.breakoutEvidence},decisionHistory:{activeInstance:'same-id'}};
  const restored=micro.restore(record,start+125000);f['5m'].close=100+sign*.2;
  // The old certificate is still fresh. The first new price is beyond its
  // trigger, but that says nothing about a crossing after this restart.
  restored.microEntry=micro.advance(restored,f,policy,start+125001);assert.equal(restored.microEntry.ready,false);assert.equal(restored.microEntry.candle,undefined);assert.equal(restored.microEntry.triggerCrossAt,undefined);
  closed(f,start+125000,start+240001,side,100+sign*(strategy==='BREAKOUT'?.2:.3));restored.microEntry=micro.advance(restored,f,policy,start+240000);assert.equal(restored.microEntry.ready,false);
  f['5m'].close=100+sign*(strategy==='BREAKOUT'?.25:.4);f['5m'].lastUpdated=start+240002;restored.microEntry=micro.advance(restored,f,policy,start+240002);assert.equal(restored.microEntry.ready,true);assert.equal(restored.microEntry.triggerCrossAt,start+240002);assert.equal(restored.timestamp,start);assert.equal(restored.validUntil,start+300000);
});

test('PAPER committed fill/accounting survive telemetry INSERT and snapshot faults',async t=>{
  const x=bo();closed(x.f,start,start+60001);const op=tick(x,start+60001).opportunities[0];t.mock.method(Date,'now',()=>start+60001);
  const p=row({id:1,mode:'PAPER',symbol:'TESTUSDT',strategy:'BREAKOUT',side:'LONG',managedByBot:true,status:'PENDING_ENTRY',settlementAsset:'USDT',leverage:1,stopPrice:op.stopPrice,targetPrice:op.targetCandidates[0],thesis:{opportunity:op}}),bot=row({mode:'PAPER',state:'RUNNING',paperBalance:1000}),orders=[],fills=[];let committed=false,rollbacks=0,telemetryAttempts=0;
  const models={Configuration:{findOne:async()=>bot},Position:{findByPk:async()=>p,findAll:async()=>[p]},Order:{findOne:async()=>orders[0],create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;}},Fill:{create:async values=>fills.push(values)},TelemetrySnapshot:{bulkCreate:async()=>{telemetryAttempts++;throw Error('TELEMETRY_DB_FAILURE');},findAll:async()=>[]}};
  resetModels(models);const worker=new FirstMinutes(models,()=>({}),{now:()=>start+60001}),e=new Execution(noNetwork,{add:async()=>{}},noNetwork);
  e.firstMinutes=worker;e.onEntryProtected=()=>{throw Error('SHADOW_FAILURE');};e.paperTransaction=async work=>{try{await work({LOCK:{UPDATE:'UPDATE'}});committed=true;}catch(error){rollbacks++;throw error;}};
  e.entryAdmission=async()=>()=>{};
  await e.openPaper(p,op,{quantity:2,leverage:1},policy);
  assert.equal(committed,true);assert.equal(rollbacks,0);assert.equal(telemetryAttempts,0,'no telemetry DB work in entry');assert.equal(p.status,'OPEN_PROTECTED');assert.equal(orders[0].status,'FILLED');assert.equal(fills.length,1);assert.ok(orders.filter(o=>['SL','TP'].includes(o.kind)).every(o=>o.status==='ACTIVE'));assert.equal(bot.paperBalance,1000-p.entryFee);
  const financialBefore=JSON.stringify([p.toJSON(),orders.map(o=>o.toJSON()),fills,bot.paperBalance]);await worker.tick();assert.ok(worker.failures>0);assert.equal(e.telemetryFailures,1);assert.equal(JSON.stringify([p.toJSON(),orders.map(o=>o.toJSON()),fills,bot.paperBalance]),financialBefore);assert.equal(rollbacks,0);
});

test('crash after commit: reconciliation repairs all six schedules, never fabricates missed prices',async()=>{
  let now=start+90000;const rows=new Map(),p={id:8,managedByBot:true,status:'CLOSED',mode:'PAPER',side:'LONG',thesis:{entryFilledAt:new Date(start).toISOString(),strategyEntryEvidence:{stage:'ACCEPTANCE_CONFIRMED'}}};let inserts=0;
  const db={Position:{findAll:async()=>[p]},TelemetrySnapshot:{bulkCreate:async(values,options)=>{assert.equal(options.transaction,undefined);assert.equal(options.ignoreDuplicates,true);inserts++;for(const value of values)if(!rows.has(value.snapshotKey))rows.set(value.snapshotKey,value);}}};
  const worker=new FirstMinutes(db,()=>assert.fail('no historical price reconstruction'),{now:()=>now});await worker.reconcile();assert.equal(rows.size,6);
  for(const seconds of [15,30,60]){const r=rows.get(`FIRST_MINUTES:8:${seconds}`);assert.equal(r.status,'MISSING');assert.equal(r.evidence.missingReason,'SCHEDULE_RECOVERED_TOO_LATE');assert.equal(r.evidence.contractPrice,null);assert.equal(r.evidence.grossPriceR,null);}
  for(const seconds of [120,180,300])assert.equal(rows.get(`FIRST_MINUTES:8:${seconds}`).status,'PENDING');
  await worker.reconcile();assert.equal(inserts,1);const restarted=new FirstMinutes(db,()=>({}),{now:()=>now});await restarted.reconcile();assert.equal(rows.size,6);assert.equal(inserts,2,'DB unique keys absorb duplicate recovery');assert.equal(rows.get('FIRST_MINUTES:8:120').status,'PENDING');
});

test('LIVE observer fault cannot delay SL/TP installation or escape protection path',async()=>{
  const stages=[],p=row({id:9,mode:'LIVE',symbol:'TESTUSDT',side:'LONG',settlementAsset:'USDT',openedAt:new Date(start),policySnapshot:policy,thesis:{}});
  const b={assertTrading:async()=>{},positions:async()=>[],account:async()=>({assets:[{asset:'USDT',availableBalance:1000}]}),positionMode:async()=>({dualSidePosition:false}),configure:async()=>{},qQty:async(_,q)=>String(q),validate:async()=>{},commissionRate:async()=>({takerCommissionRate:'.0006'}),trades:async()=>{throw Error('SIMULATED_TRADES_UNAVAILABLE');}};
  const e=new Execution(b,{add:async()=>{}},noNetwork,{validatePostFill:()=>({accepted:true})});e.order=async(_,kind)=>{stages.push(kind);return {remote:{status:'FILLED',avgPrice:100,executedQty:2,orderId:'1'},local:{id:1}};};e.confirmProtections=async(_,kinds)=>{stages.push(kinds.join('+'));return {markPrice:100};};
  e.firstMinutes={enqueue:()=>{assert.equal(p.status,'OPEN_PROTECTED');assert.ok(stages.includes('SL+TP'));throw Error('TELEMETRY_FAILURE');}};
  e.onEntryProtected=()=>{assert.ok(stages.includes('SL+TP'));throw Error('SHADOW_FAILURE');};
  await e.openLive(p,{direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[106]}, {quantity:2,leverage:1,margin:200}, {}, {});
  assert.equal(p.status,'OPEN_PROTECTED');assert.equal(e.firstMinutes.failures,1);assert.equal(e.telemetryFailures,1);assert.deepEqual(stages.slice(0,5),['ENTRY','SL','SL','TP','SL+TP']);
});

test('shadow snapshot generation is deferred; failure cannot enter the producer stack',async()=>{
  let snapshots=0;const queue=new ProspectiveTelemetry({TelemetrySnapshot:{bulkCreate:async()=>assert.fail('no row when capture fails')}},{snapshot:()=>{snapshots++;throw Error('FLOW_FAILURE');}});
  queue.milestone({id:'x',symbol:'TESTUSDT'},'FINAL_ADMISSION');assert.equal(snapshots,0);await queue.flushing;assert.equal(snapshots,1);assert.equal(queue.failures,1);assert.equal(queue.persisted,0);
});

test('shadow persisted counter, actual capture time and bounded nonblocking queue',async()=>{
  let now=start;const rows=[],queue=new ProspectiveTelemetry({TelemetrySnapshot:{bulkCreate:async values=>rows.push(...values)}},{snapshot:()=>({coverage:'PARTIAL'})},{limit:1,now:()=>now});
  queue.milestone({id:'a',symbol:'TESTUSDT'},'ENTRY_FILL',{at:start});queue.milestone({id:'b',symbol:'TESTUSDT'},'ENTRY_FILL');assert.equal(queue.dropped,1);now+=5;await queue.flushing;assert.equal(queue.persisted,1);assert.equal(rows[0].observedAt.getTime(),start+5);assert.equal(rows[0].evidence.captureLagMs,5);
});

test('TP final evidence refreshes scalar telemetry rather than spreading detection values over it',()=>{
const fx=require('../test-support/scalping-fixture'),{op,f,p,regime}=fx.opportunity();op.microEntry=micro.advance(op,f,p,fx.now);op.signalStage='CONFIRMED';op.confirmation={confirmationAt:fx.now};op.featuresSnapshot.telemetryStages={detection:{EMA20Slope5m:-9,observedAt:fx.now-1000}};f['5m'].ema20Slope=-.4;f['15m'].higherLowMarginAtr=.27;
const result=new StrategyEngine().revalidateOpportunity(op,regime,f,p,fx.now);assert.equal(result.valid,true,result.reason);const evidence=micro.fillEvidence(result.opportunity,fx.now);assert.equal(evidence.EMA20Slope5m,-.4);assert.equal(evidence.hlLhMarginAtr15m,.27);assert.equal(evidence.telemetryStages.detection.EMA20Slope5m,-9);assert.equal(evidence.telemetryStages.final.EMA20Slope5m,-.4);
});

test('MR candidate without an Opportunity retains original extreme range; incompatible range requires reset',()=>{
const fx=require('../test-support/scalping-fixture'),e=new StrategyEngine(),f=fx.frames('MEAN_REVERSION','LONG',start),r={name:'RANGE',confidence:70},p=fx.policy(),selected={strategy:'MEAN_REVERSION',direction:null};f['5m'].rsi=50;service('scalping').createSignal(e,'TESTUSDT',selected,r,f,market,p,start);f['5m'].rsi=28;service('scalping').createSignal(e,'TESTUSDT',selected,r,f,market,p,start+1000);const candidate=e.context('TESTUSDT').candidate;assert.equal(candidate.rangeMid,100);assert.equal(candidate.rangeSource,'PRIOR_12_CLOSED_5M');f['5m'].close=97.9;const changed=service('scalping').createSignal(e,'TESTUSDT',selected,r,f,market,p,start+2000);assert.equal(changed.reason,'MR_RANGE_CHANGED');assert.equal(candidate.rangeMid,100);assert.equal(e.context('TESTUSDT').candidate,null);
});

test('effective fingerprint includes algorithm rules but excludes shadow-only configuration',()=>{
  const {policyFingerprint}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}),contract=service('algorithm-contract');assert.notEqual(policyFingerprint(policy),policyFingerprint(policy,{...contract,breakoutOverexpansionAtr:3}));
  assert.equal(policyFingerprint({...policy,shadowFlow:{enabled:true}}),policyFingerprint({...policy,shadowFlow:{enabled:false}}));assert.deepEqual(mergePolicy({algorithmContract:{breakoutOverexpansionAtr:99}}).algorithmContract,contract);assert.equal(policy.scoreWeights.momentum,20);assert.equal(policy.maxRiskPerTradePct,.5);
});

for(const side of ['LONG','SHORT'])for(const depth of [false,true])test(`PAPER ${side}: projected sizing and final risk agree, depth=${depth}`,()=>{
  const sign=side==='LONG'?1:-1,Portfolio=service('portfolio').PortfolioRiskEngine,risk=new Portfolio(),p=mergePolicy({paperSlippagePct:.04}),state={mode:'PAPER',state:'NORMAL',capital:1000,botEquity:1000,accountEquity:1000,riskBasis:1000,freeCapital:1000,availableRisk:3,openRisk:12,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
  const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:'TESTUSDT',strategy:'BREAKOUT',direction:side,score:90,entryReference:100,invalidationPrice:100-sign*2,stopPrice:100-sign*2,targetCandidates:[100+sign*4],expectedRR:2,spreadPct:.02,quoteVolume:1e9,volatility:1,validUntil:Date.now()+300000};
  const exchange={step:'.001'},plan=risk.plan(op,p,state,[],new Map(),exchange);assert.equal(plan.accepted,true,plan.reason);
  const initialProjection=service('paper-costs').projectedPaperFill(op,p).entry;assert.ok(Math.abs(plan.riskUsd-Math.abs(initialProjection-op.stopPrice)*plan.quantity)<1e-10);
  if(depth)op.executionLiquidity={accepted:true,at:Date.now(),expectedPrice:100+sign*.18,quantity:plan.quantity};
  const prepared=risk.prepareAdmissionPlan(op,plan,p,state,[],new Map(),exchange);assert.equal(prepared.accepted,true,prepared.detail||prepared.reason);assert.ok(prepared.quantity<=plan.quantity);assert.ok(prepared.riskUsd<=plan.riskUsd+1e-10);
  const projected=new Execution(noNetwork,{},noNetwork).paperFill(op,p).entry,economic=economics(op,p,{mode:'PAPER',quantity:prepared.quantity});assert.equal(economic.accepted,true);assert.equal(economic.evidence.projectedFill,projected);assert.equal(prepared.sizing.estimatedEntryCost.price,projected);
  const actual=risk.validatePostFill({op,plan:prepared,fillPrice:projected,quantity:prepared.quantity,leverage:prepared.leverage,entryCommission:projected*prepared.quantity*p.paperFeePct/100,policy:p,portfolio:state,positions:[],featureMap:new Map(),exchange});assert.equal(actual.accepted,true,actual.violations?.join(','));assert.ok(Math.abs(prepared.riskUsd-actual.actualRisk)<1e-10);
  // Regression: sizing with a favorable LIVE/reference price does breach the
  // same unchanged portfolio caps when the known PAPER adverse price is used.
  if(!depth){const naiveState={...state,mode:'LIVE'},naive=risk.prepareAdmissionPlan(op,risk.plan(op,p,naiveState,[],new Map(),exchange),p,naiveState,[],new Map(),exchange);assert.equal(naive.accepted,true);
    const mismatch=risk.validatePostFill({op,plan:naive,fillPrice:projected,quantity:naive.quantity,leverage:naive.leverage,entryCommission:projected*naive.quantity*p.paperFeePct/100,policy:p,portfolio:state,positions:[],featureMap:new Map(),exchange});assert.equal(mismatch.accepted,false);assert.ok(mismatch.violations.includes('MAX_TOTAL_OPEN_RISK'));}
});

test('market subscription/shutdown continue when the optional shadow service throws',async()=>{
  const Market=service('market'),statuses=[],m=new Market({candlesWs:()=>()=>{}},()=>{},(...args)=>statuses.push(args));m.desiredSymbols=new Set();m.shadow={watch:()=>{throw Error('SHADOW_TRANSPORT');},stop:()=>{throw Error('SHADOW_STOP');}};
  await m.watch([]);assert.equal(m.lock,false);assert.equal(m.shadow.failures,1);m.stop();assert.equal(m.active,false);assert.equal(m.shadow.failures,2);assert.equal(statuses.some(s=>s[0]==='ERROR'),false);
});

test('reserve persists separate input timestamps without altering its monetary formula',()=>{
  const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},direction:'LONG',entryReference:100,targetCandidates:[106],spreadPct:.01,quoteVolume:1e9,volatility:1,spreadObservedAt:start-100,liquidityObservedAt:start-200,volatilityObservedAt:start-300,executionLiquidity:{at:start-400}};
  const {exitSlippageReserve,paperExecutionPrice}=service('paper-costs'),reserve=exitSlippageReserve(op,policy,2,start);assert.equal(reserve.value,Math.abs(106-paperExecutionPrice(106,'LONG',policy,op,'EXIT').price)*2);assert.equal(reserve.inputFreshnessMs.spreadObservedAt,100);assert.equal(reserve.inputFreshnessMs.liquidityObservedAt,200);assert.equal(reserve.inputFreshnessMs.volatilityObservedAt,300);assert.equal(reserve.inputFreshnessMs.depthObservedAt,400);assert.equal(reserve.freshnessMs,null);
});

test('shadow continuous coverage: cold/empty windows, reconnect, gap, persistence and restart',()=>{
  let now=start,callbacks;const connect=(_,message,error,open)=>{callbacks={message,error,open};return()=>{};},flow=new ShadowFlow({now:()=>now,connect});flow.watch(['TESTUSDT']);
  try{
    assert.equal(flow.snapshot('TESTUSDT').windows[10].coverage,'UNAVAILABLE');callbacks.open();now+=5000;let d=flow.snapshot('TESTUSDT');for(const ms of [10,30,60]){assert.equal(d.windows[ms].coverage,'PARTIAL');assert.equal(d.windows[ms].tradeCount,0);assert.equal(d.windows[ms].windowCoverageMs,5000);}
    now=start+12000;d=flow.snapshot('TESTUSDT');assert.equal(d.windows[10].coverage,'OBSERVED_STREAM');assert.equal(d.windows[30].coverage,'PARTIAL');now=start+65000;d=flow.snapshot('TESTUSDT');for(const ms of [10,30,60])assert.equal(d.windows[ms].coverage,'OBSERVED_STREAM');const epoch=d.windows[60].continuityEpoch;
    callbacks.error(Error('RECONNECT'));now+=65000;assert.equal(flow.snapshot('TESTUSDT').windows[10].coverage,'UNAVAILABLE');flow.watch(['TESTUSDT']);callbacks.open();now+=5000;assert.equal(flow.snapshot('TESTUSDT').windows[10].coverage,'PARTIAL');assert.ok(flow.snapshot('TESTUSDT').windows[10].continuityEpoch>epoch);
    callbacks.message({e:'aggTrade',a:1,p:'100',q:'1',m:false,T:now});now+=65000;callbacks.message({e:'aggTrade',a:3,p:'100',q:'1',m:false,T:now});assert.equal(flow.snapshot('TESTUSDT').windows[60].windowCoverageMs,0);
    callbacks.message({e:'depthUpdate',E:now,u:1,pu:0,b:[['99','2']],a:[['101','1']]});now+=1000;callbacks.message({e:'depthUpdate',E:now,u:2,pu:1,b:[['99','2']],a:[['101','1']]});assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,1000);
    callbacks.message({e:'depthUpdate',E:now,u:4,pu:3,b:[['99','2']],a:[['101','1']]});assert.equal(flow.snapshot('TESTUSDT').book.persistenceMs,0);assert.equal(flow.snapshot('TESTUSDT').windows[10].windowCoverageMs,0);
    flow.stop();flow.watch(['TESTUSDT']);assert.equal(flow.snapshot('TESTUSDT').windows[60].coverage,'UNAVAILABLE');assert.equal(flow.snapshot('TESTUSDT').windows[60].thresholdValue,null);
  }finally{flow.stop();}
});

test('top trader is explicitly unavailable and never polled or supplied credentials',async()=>{
  let now=start;const paths=[],flow=new ShadowFlow({now:()=>now,connect:()=>()=>{},read:async path=>{paths.push(path);return {openInterest:'10',time:now};}});flow.watch(['TESTUSDT']);try{for(let i=0;i<40;i++){await flow.poll();now+=2000;}assert.equal(paths.length,1);assert.ok(paths.every(path=>path.startsWith('/fapi/v1/openInterest?')));const d=flow.snapshot('TESTUSDT');assert.equal(d.topTrader,null);assert.equal(d.missingReasons.topTrader,'UNAVAILABLE_REQUIRES_API_KEY');assert.ok(d.openInterest);}finally{flow.stop();}
});

test('overexpanded BO detection remains retest-only after its candle range normalizes',()=>{
  const e=new StrategyEngine(),f=require('../test-support/scalping-fixture').frames('BREAKOUT','LONG',start);f['5m'].high=105;
  const first=e.detectDetailed('TESTUSDT',trend,f,market,policy,start);assert.equal(first.detected.length,0);const setup=e.breakoutSetups.get('TESTUSDT');assert.equal(setup.retestRequired,true);
  f['5m'].high=102;closed(f,start,start+60001);const next=e.detectDetailed('TESTUSDT',trend,f,market,policy,start+60001);assert.equal(next.opportunities.filter(op=>op.strategy==='BREAKOUT').length,0);assert.equal(next.detected.length,0);assert.equal(e.breakoutSetups.get('TESTUSDT'),setup);assert.equal(setup.observedAt,start);assert.equal(setup.expiresAt,start+480000);assert.equal(setup.retestRequired,true);
});

test('callbacks from a disconnected shadow socket cannot restore false coverage',()=>{
  let now=start;const callbacks=[],flow=new ShadowFlow({now:()=>now,connect:(_,message,error,open)=>{callbacks.push({message,error,open});return()=>{};}});flow.watch(['TESTUSDT']);try{
    const old=callbacks[0];old.open();now+=65000;assert.equal(flow.snapshot('TESTUSDT').windows[60].coverage,'OBSERVED_STREAM');old.error(Error('GAP'));now+=65000;
    old.message({e:'aggTrade',a:1,T:now,p:'100',q:'1',m:false});old.open();assert.equal(flow.snapshot('TESTUSDT').windows[60].coverage,'UNAVAILABLE');assert.equal(flow.snapshot('TESTUSDT').windows[60].tradeCount,0);
    flow.watch(['TESTUSDT']);callbacks[1].open();now+=5000;assert.equal(flow.snapshot('TESTUSDT').windows[10].coverage,'PARTIAL');old.error(Error('OLD_CONNECTION'));assert.equal(flow.sockets.size,1);
  }finally{flow.stop();}
});

test('schedule INSERT failure retries in observer only and succeeds once storage recovers',async()=>{
  let broken=true,now=start,attempts=0;const rows=new Map(),p={id:1,managedByBot:true,status:'OPEN_PROTECTED',thesis:{entryFilledAt:new Date(start).toISOString(),strategyEntryEvidence:{stage:'MICRO_CONTINUATION_CONFIRMED'}}};
  const db={Position:{findAll:async()=>[p]},TelemetrySnapshot:{bulkCreate:async values=>{attempts++;if(broken)throw Error('TABLE_UNAVAILABLE');for(const v of values)if(!rows.has(v.snapshotKey))rows.set(v.snapshotKey,v);},findAll:async()=>[],update:async()=>assert.fail('none due')}};
  const worker=new FirstMinutes(db,()=>({}),{now:()=>now});worker.enqueue(p);await worker.tick();assert.ok(worker.failures>0);assert.equal(rows.size,0);assert.equal(worker.queue.size,1);
  broken=false;now+=30000;await worker.tick();assert.equal(rows.size,6);assert.equal(worker.queue.size,0);const before=attempts;await worker.tick();assert.equal(attempts,before);assert.equal(rows.get('FIRST_MINUTES:1:15').status,'MISSING');assert.equal([...rows.values()].filter(r=>r.status==='PENDING').length,5);
});
