const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('../test-support/safety-transport-fixture');
const {service}=require('./helpers');
test('01 cancel → exchange confirmation → create → exchange confirmation, measured from confirmed cancellation',async t=>{
 const f=fixture(),start=performance.now();assert.equal(await f.replace(),true);
 const i=f.p.thesis.stopReplacement;assert.equal(i.state,'NEW_STOP_CONFIRMED');assert.equal(i.protectionKnowledge,'NEW_CONFIRMED');
 assert.equal(f.p.status,'RECONCILING');assert.equal(f.posts().length,1);assert.ok(i.unprotectedSince>=i.cancelStartedAt);
 assert.equal(i.unprotectedSince,i.cancelConfirmedAt);assert.ok(i.protectionGapMs>=0);
 t.diagnostic(JSON.stringify({elapsedMs:performance.now()-start,gapMs:i.protectionGapMs,transport:'in-memory; not a WAN bound'}));
});
for(const [number,options]of [[2,{stop:'429'}],[3,{stop:'418'}],[4,{lookupFailure:'429'}],[23,{stop:'429',retryAfter:60}]])test(number+' real remote restriction is persisted, urgent and never falsely protected '+JSON.stringify(options),async()=>{
 const f=fixture(options);await assert.rejects(f.replace());
 assert.notEqual(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');assert.ok(f.p.thesis.stopReplacement.safetyRestrictions.length);
 assert.equal(f.posts().filter(x=>x.includes('MARKET BOTV3_7_CLOSE')).length,0);
 const before=f.posts().length;await assert.rejects(f.recover());assert.equal(f.posts().length,before);
 assert.ok(f.events.some(x=>x[0]==='UNPROTECTED_CLOSE_FAILED'||x[0]==='SL_REPLACE_STATE'));
});
test('02b after Retry-After expires, safety lookup and close are allowed while internal entry cooldown remains',async()=>{
 const f=fixture({stop:'429'});await assert.rejects(f.replace());f.releaseRate();
 assert.ok(f.b.cooldownUntil>Date.now());await assert.rejects(f.b.assertTrading(f.p,'ENTRY'),{code:'BINANCE_RATE_LIMIT'});
 await f.recover();assert.equal(f.amount(),0);assert.equal(f.posts().filter(x=>x.startsWith('POST MARKET')).length,1);
 assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');
});
for(const cancel of ['timeout','unknown'])test('05/06/25 cancellation '+cancel+' never creates before confirmation',async()=>{
 const f=fixture({cancel});if(cancel==='timeout'){await f.replace();assert.equal(f.posts().length,1);}else{
  await assert.rejects(f.replace(),{code:'ORDER_UNCERTAIN'});assert.equal(f.posts().length,0);assert.equal(f.remote.get(f.old.clientOrderId).status,'NEW');
  await assert.rejects(f.recover(),{code:'ORDER_UNCERTAIN'});assert.equal(f.posts().length,0);
 }
});

test('delayed simulated REST measures the protection gap without claiming a WAN bound',async t=>{
 const f=fixture();for(const key of Object.keys(f.client)){
  const original=f.client[key];f.client[key]=async args=>{await new Promise(resolve=>setTimeout(resolve,100));return original(args);};
 }
 const start=performance.now();await f.replace();const gap=f.p.thesis.stopReplacement.protectionGapMs;
 assert.ok(gap>=200);assert.equal(f.p.thesis.stopReplacement.protectionKnowledge,'NEW_CONFIRMED');
 t.diagnostic(JSON.stringify({elapsedMs:performance.now()-start,gapMs:gap,transportDelayMs:100,limitation:'simulated latency; no network/exchange upper bound'}));
});

test('restart discovers an accepted stop after manual review, without sending a close',async()=>{
 const f=fixture({stop:'lost'});await f.replace();await f.controller.phase(f.p,'MANUAL_REVIEW_REQUIRED',{protectionKnowledge:'UNKNOWN'},{status:'MANUAL_REVIEW_REQUIRED'});
 const count=f.posts().length;await f.recover();assert.equal(f.posts().length,count);assert.equal(f.amount(),1);assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');
});

test('original 429 after cancellation with 100ms transport: remote ban is critical; expiry permits one defensive close',async t=>{
 const f=fixture({stop:'429'});for(const key of Object.keys(f.client)){
  const original=f.client[key];f.client[key]=async args=>{await new Promise(resolve=>setTimeout(resolve,100));return original(args);};
 }
 const start=performance.now();await assert.rejects(f.replace());const restrictedMs=performance.now()-start;
 assert.equal(f.remote.get(f.old.clientOrderId).status,'CANCELED');assert.equal(f.posts().length,1);
 assert.equal(f.p.thesis.stopReplacement.state,'MANUAL_REVIEW_REQUIRED');assert.equal(f.amount(),1);
 assert.ok(f.b.snapshot().defensiveRestrictions.length);f.releaseRate();const recoveryStart=performance.now();await f.recover();
 assert.equal(f.amount(),0);assert.equal(f.posts().filter(x=>x.startsWith('POST MARKET')).length,1);assert.ok(f.b.cooldownUntil>Date.now());
 t.diagnostic(JSON.stringify({restrictedMs,recoveryMs:performance.now()-recoveryStart,remoteRetryAfterSeconds:60,expiry:'accelerated in fixture; not elapsed wall time',transportDelayMs:100}));
});

test('emergency close accepted with response lost resolves fills by original identity',async()=>{
 const f=fixture({stop:'reject',close:'lost'});await f.replace();
 assert.equal(f.amount(),0);assert.equal(f.posts().filter(x=>x.startsWith('POST MARKET')).length,1);
 assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');
});

test('a later exchange ban is persisted even while already in manual review, without repeated urgent alerts',async()=>{
 const f=fixture({stop:'429'});await assert.rejects(f.replace());f.releaseRate();
 f.client.futuresPositionRisk=async()=>{throw Object.assign(Error('IP banned'),{response:{status:418,headers:{'retry-after':'120'}}});};
 await assert.rejects(f.recover());assert.ok(f.p.thesis.stopReplacement.safetyRestrictions.some(r=>r.status===418));
 assert.equal(f.events.filter(e=>e[0]==='UNPROTECTED_CLOSE_FAILED').length,1);assert.equal(f.posts().length,1);
});
test('07/08/20 accepted STOP with lost response is recovered by identity, once',async()=>{
 const f=fixture({stop:'lost'});assert.equal(await f.replace(),true);const id=f.p.thesis.stopReplacement.clientOrderId;
 await f.controller.phase(f.p,'NEW_STOP_SUBMITTING');await f.recover();assert.equal(f.posts().length,1);assert.equal(f.p.thesis.stopReplacement.clientOrderId,id);
});
test('09/10 definitive stop rejection uses bounded repair then confirmed reduce-only close',async()=>{
 const f=fixture({stop:'reject'});await f.replace();assert.equal(f.posts().length,4);assert.equal(f.amount(),0);assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');
});
for(const close of ['reject','unknown'])test('11/12 emergency close '+close+' is never blindly resubmitted',async()=>{
 const f=fixture({stop:'reject',close});await assert.rejects(f.replace());const posts=f.posts().length;
 await assert.rejects(f.recover());assert.equal(f.posts().length,posts);assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.amount(),1);
});
test('13 partial emergency fill remains critical, accounts evidence, resolves same close after completion',async()=>{
 const f=fixture({stop:'reject',close:'partial'});await assert.rejects(f.replace());
 assert.equal(f.amount(),.5);assert.equal(f.p.thesis.stopReplacement.closeExecutedQuantity,.5);const posts=f.posts().length;
 f.completeClose();await f.recover();assert.equal(f.posts().length,posts);assert.equal(f.p.thesis.stopReplacement.exchangeFlatConfirmed,true);
});
for(const [number,state]of [[14,'OLD_STOP_CANCEL_PENDING'],[15,'OLD_STOP_CANCELLED'],[16,'NEW_STOP_SUBMITTING'],[17,'NEW_STOP_SUBMITTING'],[19,'OLD_STOP_CANCELLED']])test(number+' process restart from durable '+state,async()=>{
 const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');await f.controller.phase(f.p,state);
 if(number!==14)f.remote.set(f.old.clientOrderId,{...f.old,status:'CANCELED'});
 if(number===17){const id=f.p.thesis.stopReplacement.clientOrderId;f.remote.set(id,{...f.old,clientOrderId:id,orderId:'accepted',stopPrice:'101.0'});}
 if(number===14){await assert.rejects(f.recover());assert.equal(f.posts().length,0);assert.equal(f.remote.get(f.old.clientOrderId).status,'NEW');}
 else {await f.recover();assert.equal(f.posts().filter(x=>x.startsWith('POST STOP')).length,0);assert.equal(f.amount(),number===17?1:0);}
});
test('18 SQL fails after remote cancel: durable previous phase recovers; no unrecorded POST',async()=>{
 const f=fixture(),update=f.p.update.bind(f.p);let fail=true;
 f.p.update=async values=>{if(fail&&values.thesis?.stopReplacement.state==='OLD_STOP_CANCELLED')throw Object.assign(Error('offline SQL'),{code:'DB_OFFLINE'});return update(values);};
 await assert.rejects(f.replace(),{code:'DB_OFFLINE'});assert.equal(f.posts().length,0);assert.equal(f.p.thesis.stopReplacement.state,'OLD_STOP_CANCEL_PENDING');
 fail=false;await f.recover();assert.equal(f.amount(),0);assert.equal(f.posts().length,1);
});
test('21 websocket absent: replacement uses REST evidence only',async()=>{const f=fixture();f.b.publicClient=null;await f.replace();assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');});
test('22 crossed requested stop after cancellation: no invalid STOP POST; emergency confirmed',async()=>{
 const f=fixture({stop:'reject'});const cancel=f.client.futuresCancelOrder;f.client.futuresCancelOrder=async args=>{const o=await cancel(args);f.options.mark=89;return o;};
 await f.replace();assert.equal(f.posts().filter(x=>x.startsWith('POST STOP')).length,1);assert.equal(f.amount(),0);
});
test('24 distinct process loses database lease: no second mutation',async()=>{
 const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');const cfg=require('../src/config');cfg.verifyDatabaseLease=async()=>false;
 await assert.rejects(f.b.safetyCancel(f.old,f.p),{code:'DATABASE_LEASE_LOST'});assert.equal(f.posts().length,0);assert.equal(f.remote.get(f.old.clientOrderId).status,'NEW');delete cfg.verifyDatabaseLease;
});
test('STOPPED + LIVE entry permission disabled preserve authorized defensive actions only',async()=>{
 const f=fixture({state:'STOPPED',enabled:false});await assert.rejects(f.b.assertTrading(f.p,'ENTRY'),{code:'LIVE_TRADING_GUARD'});
 await f.replace();assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');
 f.p.imported=true;await assert.rejects(f.b.assertTrading(f.p,'CLOSE'),{code:'IMPORTED_READ_ONLY'});
});
test('rate classifier: order-count 429 permits reads/cancel; 418 blocks all; -1008 leaves defense allowed',async()=>{
 const f=fixture();f.b.responseFailure(Object.assign(Error('too many orders'),{code:-1015,response:{status:429,headers:{'retry-after':'60'}}}));
 await f.b.safetyLookup(f.p.symbol,f.old.clientOrderId,true);await assert.rejects(f.b.assertTrading(f.p,'SL'),{code:'BINANCE_RATE_LIMIT'});
 f.b.safetyRestrictions=[];f.b.responseFailure(Object.assign(Error('overloaded'),{code:-1008}));await f.b.assertTrading(f.p,'CLOSE');
 f.b.responseFailure(Object.assign(Error('banned'),{response:{status:418,headers:{'retry-after':'60'}}}));await assert.rejects(f.b.safetyRead('futuresPositionRisk'),{code:'BINANCE_RATE_LIMIT'});
 assert.equal(service('binance-safety-rate').restriction({response:{status:429,headers:{'retry-after':new Date(Date.now()+5000).toUTCString()}}}).scope,'ALL');
});
