const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers'),fx=require('../test-support/causal-fixture');
const {datetimeOpportunities}=require('../test-support/datetime-opportunities');
const Strategy=service('strategies').StrategyEngine,Engine=service('engine'),alpha=service('alpha'),clock=service('opportunity-time');
function fixture(t,{at=Date.UTC(2026,9,23,10,14,37,995),symbol='PHAUSDT'}={}){
 let now=at;t.mock.method(Date,'now',()=>now);
 const policy=currentPolicy(),strategies=new Strategy(),f=fx.frames('LONG',at),regime={name:'TREND_UP',confidence:90,volatility:'NORMAL'};
 fx.update(f,104.5,at);const raw=strategies.detect(symbol,regime,f,fx.market,policy,at).find(o=>o.strategy==='BREAKOUT');assert.ok(raw);
 // Production admission evaluates a scored proposal, separate from its owner.
 const op=service('scoring').score(raw,{policy,mode:'PAPER'});
 const store=datetimeOpportunities(),bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',policy,paperGeneration:1,revision:1};
 resetModels({Opportunity:store.model});
 const engine=Object.create(Engine.prototype);
 Object.assign(engine,{strategies,universe:new Map([[symbol,{...fx.market,eligible:true}]]),features:new Map([[symbol,f]]),config:async()=>bot,
  market:{books:new Map(),fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>f},
  opportunities:new Map(),opportunityHandoffs:new Set(),observationJobs:new Set(),logger:{error:()=>{}}});
 return {at,policy,op,f,regime,engine,store,bot,advance(value){now=value;fx.update(f,f['5m'].close,now);}};
}
for(const [symbol,id,at]of [['PHAUSDT',263,Date.UTC(2026,9,23,10,14,37,995)],['DOSUSDT',299,Date.UTC(2026,9,23,10,56,22,390)]])
 test(symbol+' historical ID '+id+': exact temporal roundtrip, repeated pre-entry validation and unchanged TTL',async t=>{
  // Exact audit timestamps; an independently viable deterministic setup, not
  // a claim that the historical market would have passed Risk or depth.
  const x=fixture(t,{symbol,at}),identity=x.op.id,original=x.op.confirmation.conditionValidSince,until=x.op.validUntil;
  const record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
  assert.notEqual(record.detectedAt.getTime(),original);assert.equal(record.detectedAt.getMilliseconds(),0);
  assert.equal(x.op.timestamp,original);assert.equal(x.op.confirmation.conditionValidSince,original);
  assert.ok(x.op.validUntil<=until);assert.equal(x.op.validUntil,record.validUntil.getTime());
  x.advance(at+550);
  for(let i=0;i<4;i++){const valid=x.engine.validateOpportunity(x.op,x.policy,'PAPER');assert.equal(valid.valid,true,JSON.stringify(valid));assert.equal(x.op.confirmation.conditionValidSince,original);}
  await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);assert.equal(x.store.rows.length,1);assert.equal(x.op.id,identity);
  assert.equal(x.op.timestamp,original);assert.ok(x.op.validUntil<=until);
 });
for(const fraction of [0,347,995])test('restart with '+fraction+' ms preserves epoch and requires fresh confirmation before admission',async t=>{
 const at=Date.UTC(2026,9,23,10,14,37,fraction),x=fixture(t,{at}),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 x.advance(at+1500);x.engine.strategies=new Strategy();
 await x.engine.restoreStrategyEpisodes(x.op.symbol,x.bot);
 const pending=x.engine.strategies.alphaPending.get(x.op.symbol+':BREAKOUT').raw;
 assert.equal(pending.id,x.op.id);assert.equal(pending.timestamp,at);assert.equal(pending.confirmation.conditionValidSince,at);
 assert.equal(pending.confirmation.confirmationAt,null);assert.equal(pending.signalStage,'DETECTED');
 assert.equal(x.engine.validateOpportunity({...x.op},x.policy,'PAPER').valid,false);
 const resumed=x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,at+1500).find(o=>o.strategy==='BREAKOUT');
 assert.ok(resumed);assert.equal(resumed.id,x.op.id);assert.equal(resumed.confirmation.conditionValidSince,at);
 assert.equal(resumed.validUntil,record.validUntil.getTime());assert.equal(x.engine.validateOpportunity(resumed,x.policy,'PAPER').valid,true);
});
test('genuine lost confirmation, another episode and another millisecond in the same second cannot authorize the old candidate',async t=>{
 const x=fixture(t);await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);x.advance(x.at+1);
 const pending=x.engine.strategies.alphaPending.get(x.op.symbol+':BREAKOUT').raw;
 for(const patch of [{signalStage:'DETECTED'},{id:'another-episode'},{confirmation:{...pending.confirmation,conditionValidSince:x.at-1}}]){
  x.engine.strategies.alphaPending.set(x.op.symbol+':BREAKOUT',{raw:{...pending,...patch}});
  assert.equal(x.engine.validateOpportunity({...x.op},x.policy,'PAPER').valid,false);
 }
});
test('expiry, terminal records, future timestamps and actual structural invalidation remain rejected',async t=>{
 const x=fixture(t),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 const frozen={stop:x.op.stopPrice,target:x.op.referenceTarget,id:x.op.id};
 assert.equal(alpha.restore({...record,status:'INVALIDATED'},x.at),null);
 assert.equal(alpha.restore({...record,decisionHistory:{...record.decisionHistory,terminal:{at:new Date(x.at).toISOString(),code:'EXPIRED'}}},x.at),null);
 assert.equal(alpha.restore(record,record.validUntil.getTime()),null);
 assert.equal(alpha.revalidate({...x.op,confirmation:{...x.op.confirmation,conditionValidSince:x.at+1}},x.regime,x.f,x.policy,x.at).valid,false);
 const future=JSON.parse(JSON.stringify(record.toJSON()));future.decisionHistory.lifecycle.find(e=>e.type==='OPPORTUNITY_CREATED').at=new Date(x.at+1000).toISOString();
 assert.equal(alpha.restore(future,x.at),null);
 x.f['5m'].close=x.op.invalidationPrice-.1;assert.equal(x.engine.validateOpportunity(x.op,x.policy,'PAPER').valid,false);
 x.f['5m'].close=104.5;x.advance(record.validUntil.getTime());assert.equal(x.engine.validateOpportunity(x.op,x.policy,'PAPER').status,'EXPIRED');
 assert.deepEqual({stop:x.op.stopPrice,target:x.op.referenceTarget,id:x.op.id},frozen);
});
test('one SQL second: rolling the same range retains its episode; changed causal price anchors create another',async t=>{
 const x=fixture(t,{at:Date.UTC(2026,9,23,10,14,37,100)});await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
 const secondAt=x.at+500;x.advance(secondAt);
 const f=structuredClone(x.f);f['15m'].closedRange.knownAt+=1;
 x.engine.strategies=new Strategy();
 const second=x.engine.strategies.detect(x.op.symbol,x.regime,f,fx.market,x.policy,secondAt).find(o=>o.strategy==='BREAKOUT');assert.ok(second);
 await x.engine.persistOpportunity(second,'WATCHING',x.bot);await x.engine.persistOpportunity(second,'WATCHING',x.bot);
 assert.equal(x.store.rows.length,1);assert.equal(second.dbId,x.op.dbId);assert.equal(second.validUntil,x.op.validUntil);
 assert.equal(x.engine.strategies.alphaPending.get(x.op.symbol+':BREAKOUT').raw.validUntil,x.op.validUntil);
 assert.equal(second.confirmation.conditionValidSince,secondAt,'a fresh confirmation is allowed inside the original episode TTL');
 const thirdAt=x.at+700;x.advance(thirdAt);f['15m'].closedRange.high+=.01;f['15m'].closedRange.knownAt=thirdAt-1;
 const third=new Strategy().detect(x.op.symbol,x.regime,f,fx.market,x.policy,thirdAt).find(o=>o.strategy==='BREAKOUT');assert.ok(third);
 await x.engine.persistOpportunity(third,'WATCHING',x.bot);await x.engine.persistOpportunity(third,'WATCHING',x.bot);
 assert.equal(x.store.rows.length,2);assert.notEqual(third.id,x.op.id);
 assert.equal(x.store.rows[0].detectedAt.getTime(),x.store.rows[1].detectedAt.getTime());
 assert.equal(x.op.confirmation.conditionValidSince,x.at);assert.equal(third.confirmation.conditionValidSince,thirdAt);
});
test('canonical original time comes from the active instance, never an older instance in the same record',()=>{
 const at=fx.at+995,record={detectedAt:new Date(fx.at),features:{signalConfirmation:{conditionValidSince:fx.at+100}},decisionHistory:{activeInstance:'new',lifecycle:[
  {type:'OPPORTUNITY_CREATED',instance:'old',at:new Date(fx.at+100).toISOString()},
  {type:'CONFIRMATION_STARTED',instance:'new',at:new Date(at).toISOString()},
 ]}};
 assert.equal(clock.detectedTime(record),at);assert.equal(clock.millis(new Date(at)),at);
 assert.equal(clock.detectedTime({detectedAt:new Date(fx.at)}),fx.at,'legacy records without exact JSON retain their known precision');
});
test('restored episode can lose and recover current conditions without changing its millisecond identity or reviving an invalid setup',async t=>{
 const x=fixture(t),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);x.advance(x.at+1500);
 x.engine.strategies=new Strategy();await x.engine.restoreStrategyEpisodes(x.op.symbol,x.bot);
 x.f['5m'].atrExpansionRatio=1;
 assert.equal(x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,x.at+1500).some(o=>o.strategy==='BREAKOUT'),false);
 assert.equal(x.engine.validateOpportunity({...x.op},x.policy,'PAPER').valid,false);
 x.f['5m'].atrExpansionRatio=1.3;x.advance(x.at+2000);
 const resumed=x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,x.at+2000).find(o=>o.strategy==='BREAKOUT');
 assert.ok(resumed);assert.equal(resumed.id,x.op.id);assert.equal(resumed.confirmation.conditionValidSince,x.at);
 assert.equal(resumed.validUntil,record.validUntil.getTime());assert.equal(x.engine.validateOpportunity(resumed,x.policy,'PAPER').valid,true);
 assert.equal(x.store.rows.length,1);
});
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION'])test(strategy+': actual detector, DATETIME(0) persistence and fresh restart retain the same confirmation',async t=>{
 const x=fixture(t),detector=new Strategy();let f,regime,raw;
 if(strategy==='TREND_PULLBACK')({f,regime,op:raw}=fx.pullback(detector,'LONG',x.at,x.policy,x.op.symbol));
 else{
  f=fx.frames('SHORT',x.at);regime={name:'RANGE',confidence:90};
  for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
  for(const m of Object.values(f))m.closedRange={low:88,high:104,knownAt:x.at-60000,compression:.5};
  for(const [i,rsi]of [65,76,80,70].entries()){
   const at=x.at-3000+i*1000;fx.update(f,103,at);f['5m'].rsi=rsi;
   raw=detector.detect(x.op.symbol,regime,f,fx.market,x.policy,at).find(o=>o.strategy===strategy)||raw;
  }
 }
 assert.ok(raw);const op=service('scoring').score(raw,{policy:x.policy,mode:'PAPER'});
 x.engine.strategies=detector;x.engine.market.features=()=>f;x.engine.features.set(op.symbol,f);
 const record=await x.engine.persistOpportunity(op,'WATCHING',x.bot);x.engine.strategies=new Strategy();
 await x.engine.restoreStrategyEpisodes(op.symbol,x.bot);
 const resumed=x.engine.strategies.detect(op.symbol,regime,f,fx.market,x.policy,x.at).find(o=>o.strategy===strategy);
 assert.ok(resumed);assert.equal(resumed.id,op.id);assert.equal(resumed.confirmation.conditionValidSince,x.at);
 assert.equal(resumed.validUntil,record.validUntil.getTime());assert.equal(x.engine.validateOpportunity(resumed,x.policy,'PAPER').valid,true);
 assert.equal(x.store.rows.length,1);
});
for(const side of ['LONG','SHORT'])test('DATETIME(0) '+side+': real decision loop reaches Score, Risk, depth, fill, SL/TP, partial, BE and accounting',async()=>{
 await require('../test-support/stable-paper-flow').runPaperFlow({strategy:'BREAKOUT',side,datetimeRoundTrip:true,decisionFlow:true});
});
