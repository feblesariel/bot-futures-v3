const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers');
const fx=require('../test-support/causal-fixture');
const {datetimeOpportunities}=require('../test-support/datetime-opportunities');
const Strategy=service('strategies').StrategyEngine,Engine=service('engine');
const life=service('opportunity-lifecycle'),alpha=service('alpha'),clock=service('opportunity-time');

function fixture(t,{at=Date.UTC(2026,9,23,16,20,50,37),symbol='TESTUSDT',side='LONG'}={}){
 let now=at;t.mock.method(Date,'now',()=>now);
 const policy=currentPolicy(),strategies=new Strategy(),source=fx.pullback(strategies,side,at,policy,symbol);
 assert.ok(source.op,'real causal detector produces the initial opportunity');
 const op=service('scoring').score(source.op,{policy,mode:'PAPER'}),store=datetimeOpportunities();
 const bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',policy,paperGeneration:1,revision:1};
 resetModels({Opportunity:store.model});
 const engine=Object.create(Engine.prototype);
 Object.assign(engine,{strategies,config:async()=>bot,opportunities:new Map(),opportunityHandoffs:new Set(),observationJobs:new Set(),
  events:{add:async()=>{}},logger:{error:()=>{}},universe:new Map([[symbol,{...fx.market,eligible:true}]]),features:new Map([[symbol,source.f]]),
  market:{books:new Map(),fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>source.f}});
 return {...source,at,op,store,engine,bot,policy,advance(value){now=value;fx.update(source.f,source.f['5m'].close,now);},
  async read(id=1){return store.model.findByPk(id);},
  candidate(time=now,patch={}){const next=structuredClone(op);Object.assign(next,{id:op.id+':'+time,timestamp:time,createdAt:new Date(time).toISOString(),validUntil:time+300000},patch);return next;}};
}
function anchor(op,peakAt,extremeAt){
 op.setupEvidence={...op.setupEvidence,peakAt,extremeAt};
 op.featuresSnapshot={...op.featuresSnapshot,setupEvidence:op.setupEvidence};return op;
}
async function released(x,record){
 await x.engine.updateOpportunityRecord(record,current=>({decisionHistory:{...current.decisionHistory,
  episode:{...current.decisionHistory.episode,resetComplete:true,resetCode:'SEPTEMBER_SETUP_RELEASED',resetAt:new Date(Date.now()).toISOString()}}}));
 x.engine.strategies.alphaPending.clear();
}

for(const sample of [
 {symbol:'STXUSDT',ids:[7,8],status:'ECONOMIC_TARGET_ALREADY_REACHED',at:Date.parse('2026-10-23T16:20:50.037Z'),again:Date.parse('2026-10-23T16:21:10.507Z'),peakAt:1792772263601,extremeAt:1792772346265,entry:.3177,stop:.319262370889,target:.3176},
 {symbol:'ONDOUSDT',ids:[81,93],status:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',at:Date.parse('2026-10-23T17:08:19.891Z'),again:Date.parse('2026-10-23T17:16:05.482Z'),peakAt:1792773710749,extremeAt:1792773951000,entry:.4306,stop:.433216229660,target:.4303},
])test(sample.symbol+' historical '+sample.ids.join('/')+': losing pending cannot reopen the same anchors or renew TTL',async t=>{
 const x=fixture(t,{...sample,side:'SHORT'});
 // Reproduce the audited anchors, time gap and reset flag in isolated storage;
 // no claim that the historical market would pass today's financial controls.
 anchor(x.op,sample.peakAt,sample.extremeAt);
 Object.assign(x.op,{entryReference:sample.entry,stopPrice:sample.stop,invalidationPrice:sample.stop,referenceTarget:sample.target,targetCandidates:[sample.target]});
 const record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot),key=record.opportunityKey,until=record.validUntil.getTime();
 await x.engine.finalizeOpportunity(x.op,sample.status,{},null,'Rechazo económico conservado');
 x.advance(sample.again);await released(x,await x.read());
 const original=JSON.stringify(x.store.rows[0]);
 for(let i=0;i<3;i++){
  const again=anchor(x.candidate(sample.again),sample.peakAt,sample.extremeAt);
  again.entryReference+=i*.0001;
  const reused=await x.engine.persistOpportunity(again,'WATCHING',x.bot);
  assert.equal(reused.id,record.id);assert.equal(again.lifecycleTerminal,true);
  assert.equal(reused.opportunityKey,key);assert.equal(reused.validUntil.getTime(),until);
 }
 assert.equal(x.store.rows.length,1);assert.equal(JSON.stringify(x.store.rows[0]),original,'a blocked rearm does not rewrite the terminal evidence');
 // Fresh service/cache after restart must enforce the same durable boundary.
 x.engine.opportunityEpisodeRecords=new Map();x.engine.strategies=new Strategy();
 await x.engine.restoreStrategyEpisodes(sample.symbol,x.bot);
 assert.equal(x.engine.strategies.alphaPending.size,0);
 const retry=anchor(x.candidate(sample.again),sample.peakAt,sample.extremeAt);
 await x.engine.persistOpportunity(retry,'WATCHING',x.bot);
 assert.equal(retry.lifecycleTerminal,true);assert.equal(x.store.rows.length,1);
});

test('missing pending alone is not structural invalidation; transient recovery retains one row and the original deadline',async t=>{
 const x=fixture(t),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot),until=record.validUntil.getTime();
 x.engine.strategies.alphaPending.clear();x.advance(x.at+1000);
 const before=JSON.stringify(x.store.rows[0]);
 await x.engine.observeDetection({pending:new Map()}, {outcomes:[{strategy:'TREND_PULLBACK',eligible:true,status:'NO_SETUP'}],opportunities:[]},x.op.symbol,x.f,x.policy,Date.now(),x.bot);
 assert.equal((await x.read()).status,'WATCHING');assert.equal(JSON.stringify(x.store.rows[0]),before);
 await x.engine.finalizeOpportunity(x.op,'REJECTED_SETUP_NO_LONGER_VALID',{},null,'temporal current-condition loss',{transient:true});
 assert.equal(life.isActiveOpportunity(await x.read()),true);
 const next=x.candidate();await x.engine.persistOpportunity(next,'WATCHING',x.bot);
 assert.equal(next.dbId,record.id);assert.equal(next.validUntil,until);assert.equal(x.store.rows.length,1);
 assert.equal((await x.read()).detectedAt.getTime(),record.detectedAt.getTime());
 assert.equal((await x.read()).decisionHistory.lifecycle.filter(e=>e.type==='OPPORTUNITY_CREATED').length,1);
});

for(const side of ['LONG','SHORT'])test(side+': genuine later correction can create a new episode, stale A -> B -> A cannot',async t=>{
 const x=fixture(t,{side}),a=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 x.advance(x.at+10000);
 const b=anchor(x.candidate(),x.op.setupEvidence.peakAt,x.at+9000);
 const second=await x.engine.persistOpportunity(b,'WATCHING',x.bot);
 assert.notEqual(second.id,a.id);assert.equal((await x.read(a.id)).status,'INVALIDATED');
 assert.equal(second.decisionHistory.activeInstance,b.id);
 // A stale callback must neither replace B nor create a third episode.
 const stale=x.candidate();await x.engine.persistOpportunity(stale,'WATCHING',x.bot);
 assert.equal(stale.lifecycleTerminal,true);assert.equal((await x.read(second.id)).status,'WATCHING');
 assert.equal((await x.read(second.id)).decisionHistory.activeInstance,b.id);assert.equal(x.store.rows.length,2);
 await x.engine.finalizeOpportunity(b,'INVALIDATED',{},null,'genuine structure invalidation');
 const staleAfterClose=x.candidate();await x.engine.persistOpportunity(staleAfterClose,'WATCHING',x.bot);
 assert.equal(staleAfterClose.lifecycleTerminal,true);assert.equal(x.store.rows.length,2);
 x.advance(x.at+20000);
 const c=anchor(x.candidate(),x.at+11000,x.at+19000);
 await x.engine.persistOpportunity(c,'WATCHING',x.bot);assert.equal(x.store.rows.length,3);
});

for(const status of ['EXPIRED','INVALIDATED','EXECUTED','ECONOMIC_TARGET_ALREADY_REACHED'])test(status+': reset flags, UUID, labels, price or refreshed timestamps do not authorize the same correction',async t=>{
 const x=fixture(t),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 await x.engine.finalizeOpportunity(x.op,status,{},status==='EXECUTED'?11:null,'terminal evidence');
 x.advance(x.at+301000);await released(x,await x.read());
 const next=x.candidate();next.regime='RELABELLED';next.entryReference+=.1;next.setupEvidence.peakAt=String(next.setupEvidence.peakAt);
 assert.equal(life.sameEpisodeStructure(await x.read(),next),true);
 assert.equal(life.episodeKey(x.bot,next,await x.read()),record.opportunityKey);
 await x.engine.persistOpportunity(next,'WATCHING',x.bot);
 assert.equal(x.store.rows.length,1);assert.equal(next.lifecycleTerminal,true);
 assert.equal((await x.read()).status,status);assert.equal((await x.read()).positionId,status==='EXECUTED'?11:null);
});

test('TTL actually expires without pending; missing candidate never postpones expiration',async t=>{
 const x=fixture(t);await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);x.engine.strategies.alphaPending.clear();
 x.advance(x.op.validUntil+1);const next=x.candidate();await x.engine.persistOpportunity(next,'WATCHING',x.bot);
 assert.equal((await x.read()).status,'EXPIRED');assert.equal(next.lifecycleTerminal,true);assert.equal(x.store.rows.length,1);
 assert.equal(alpha.restore(await x.read(),Date.now()),null);
});

for(const code of ['PULLBACK_EXTREME_BREACHED','PULLBACK_LOCAL_STRUCTURE_BREACHED','TREND_STRUCTURE_LOST','ENTRY_OVEREXTENDED'])
test(code+': explicit invalidation is preserved even when the pending candidate is already absent',async t=>{
 const x=fixture(t);await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);x.engine.strategies.alphaPending.clear();x.advance(x.at+1000);
 await x.engine.observeDetection({pending:new Map()}, {outcomes:[{strategy:'TREND_PULLBACK',eligible:true,status:'NO_SETUP',reason:code}],opportunities:[]},x.op.symbol,x.f,x.policy,Date.now(),x.bot);
 const record=await x.read();assert.equal(record.status,'INVALIDATED');assert.equal(record.decisionHistory.episode.resetCode,'STRUCTURE_INVALIDATED');
 const retry=x.candidate();await x.engine.persistOpportunity(retry,'WATCHING',x.bot);
 assert.equal(retry.lifecycleTerminal,true);assert.equal(x.store.rows.length,1);
});

test('a new structure does not erase or shorten the symbol cooldown after a closed position',async t=>{
 const x=fixture(t),cooldown=service('symbol-cooldown'),closed={closedAt:new Date(x.at),closeReason:'STOP_LOSS',policySnapshot:x.policy};
 const deadline=cooldown.cooldownUntil(closed,x.policy);
 await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);await x.engine.finalizeOpportunity(x.op,'EXECUTED',{},17,'executed');
 x.advance(x.at+10000);const next=anchor(x.candidate(),x.op.setupEvidence.peakAt,x.at+9000);
 await x.engine.persistOpportunity(next,'WATCHING',x.bot);assert.equal(x.store.rows.length,2);
 assert.equal(cooldown.cooldownUntil(closed,x.policy),deadline);assert.ok(Date.now()<deadline);
 assert.equal(deadline-x.at,x.policy.symbolCooldownMinutes*60000);
});

test('restart restores an active correction with exact millisecond identity and bounded TTL, then revalidates current conditions',async t=>{
 const x=fixture(t),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);x.advance(x.at+1000);
 x.engine.strategies=new Strategy();await x.engine.restoreStrategyEpisodes(x.op.symbol,x.bot);
 const pending=x.engine.strategies.alphaPending.get(x.op.symbol+':TREND_PULLBACK').raw;
 assert.equal(pending.id,x.op.id);assert.equal(pending.timestamp,x.at);assert.equal(pending.validUntil,record.validUntil.getTime());
 assert.equal(pending.confirmation.confirmationAt,null);
 const current=x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,Date.now()).find(o=>o.strategy==='TREND_PULLBACK');
 assert.ok(current);assert.equal(current.id,x.op.id);assert.equal(current.confirmation.conditionValidSince,x.at);
 assert.equal(x.engine.validateOpportunity(current,x.policy,'PAPER').valid,true);
 await x.engine.persistOpportunity(current,'WATCHING',x.bot);assert.equal(x.store.rows.length,1);
 x.f['5m'].close=x.op.invalidationPrice-.1;
 assert.equal(x.engine.validateOpportunity(current,x.policy,'PAPER').valid,false,'actual invalidation still blocks entry');
});

test('two corrections in one SQL second require a real later extreme; future or backdated anchors cannot replace the owner',async t=>{
 const x=fixture(t,{at:Date.UTC(2026,9,23,16,20,50,100)}),a=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 for(const [peak,extreme]of [[x.at+1,x.at],[x.at+500,x.at+600],[x.at-2000,x.at-1]]){
  const bad=anchor(x.candidate(),peak,extreme);await x.engine.persistOpportunity(bad,'WATCHING',x.bot);
  assert.equal(bad.lifecycleTerminal,true);assert.equal((await x.read()).status,'WATCHING');
 }
 x.advance(x.at+500);const next=anchor(x.candidate(),x.op.setupEvidence.peakAt,x.at+1);
 await x.engine.persistOpportunity(next,'WATCHING',x.bot);
 assert.equal(x.store.rows.length,2);assert.equal(x.store.rows[0].detectedAt.getTime(),x.store.rows[1].detectedAt.getTime());
 assert.equal(clock.detectedTime(await x.read(a.id)),x.at);assert.equal(clock.detectedTime(await x.read(next.dbId)),x.at+500);
});

test('concurrent observations serialize to one durable episode and cannot extend its first TTL',async t=>{
 const x=fixture(t);await Promise.all(Array.from({length:20},(_,i)=>x.engine.persistOpportunity(x.candidate(x.at+i),'WATCHING',x.bot)));
 assert.equal(x.store.rows.length,1);assert.equal(x.engine.opportunityPersistence.size,0);
 assert.ok(x.store.rows[0].validUntil.getTime()<=x.at+300000);
});

test('new correction is compared with original episode birth, not a later transient confirmation certificate',async t=>{
 const x=fixture(t);await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 x.advance(x.at+1000);const observed=x.candidate();
 observed.confirmation={...observed.confirmation,conditionValidSince:Date.now(),confirmationAt:Date.now()};
 await x.engine.persistOpportunity(observed,'WATCHING',x.bot);
 const first=await x.read();assert.equal(clock.detectedTime(first),x.at+1000);
 assert.equal(first.decisionHistory.lifecycle.find(e=>e.type==='OPPORTUNITY_CREATED').at,new Date(x.at).toISOString());
 x.advance(x.at+1500);const next=anchor(x.candidate(),x.op.setupEvidence.peakAt,x.at+500);
 await x.engine.persistOpportunity(next,'WATCHING',x.bot);assert.equal(x.store.rows.length,2);
 assert.notEqual(next.dbId,first.id);assert.ok(next.validUntil>x.op.validUntil,'a genuinely new causal structure can have its own TTL');
});

test('deployed predecessor/reset-based keys remain readable and cannot bypass the new structural boundary after restart',async t=>{
 const x=fixture(t);await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 const oldKey=life.identity(x.bot,x.op)+':episode:'+service('score-snapshot').fingerprint({structure:life.episodeStructure(x.op),predecessor:23,resetAt:new Date(x.at-5000).toISOString()});
 await x.engine.updateOpportunityRecord(await x.read(),()=>({opportunityKey:oldKey}));
 await x.engine.finalizeOpportunity(x.op,'INVALIDATED',{},null,'historical terminal state');
 await released(x,await x.read());x.advance(x.at+1000);
 x.engine.opportunityEpisodeRecords=new Map();x.engine.strategies=new Strategy();
 const before=JSON.stringify(x.store.rows[0]),retry=x.candidate();await x.engine.persistOpportunity(retry,'WATCHING',x.bot);
 assert.equal(retry.lifecycleTerminal,true);assert.equal(x.store.rows.length,1);
 assert.equal((await x.read()).opportunityKey,oldKey);assert.equal(JSON.stringify(x.store.rows[0]),before);
});
