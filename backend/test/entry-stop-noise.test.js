const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),fx=require('../test-support/causal-fixture');
const {StrategyEngine}=service('strategies'),alpha=service('alpha'),conditions=service('strategy-conditions'),policy=currentPolicy();
const geometry=op=>({id:op.id,stop:op.stopPrice,target:op.referenceTarget,targets:op.targetCandidates,until:op.validUntil,evidence:op.setupEvidence});
for(const side of ['LONG','SHORT']){
 for(const factor of [.5,1,2,3])test(side+': frozen TP stop with current ATR x'+factor,()=>{
  const {op,f,regime}=fx.pullback(new StrategyEngine(),side),before=structuredClone(geometry(op));
  f['5m'].atr*=factor;f['5m'].atrPct*=factor;
  const result=alpha.revalidate(op,regime,f,policy,fx.at),noise=conditions.stopNoise(op,f,policy);
  assert.equal(result.valid,factor<=1,JSON.stringify(result));assert.equal(noise.valid,factor<=1);
  if(factor>1){assert.match(result.reason,/FROZEN_STOP_NOISE_INSUFFICIENT/);assert.equal(result.viabilityEvidence.stopNoise.atr,2*factor);}
  assert.deepEqual(geometry(op),before,'revalidation must never move the frozen stop, targets, evidence or TTL');
  assert.ok(Math.abs(noise.distance-2.1)<1e-9);
 });
 test(side+': blocked thesis resumes with original identity and TTL if volatility recedes; structural breach stays terminal',()=>{
  const engine=new StrategyEngine(),{op,f,regime}=fx.pullback(engine,side),before=structuredClone(geometry(op));
  const observer=service('decision-observability'),captured=observer.capture(engine,op.symbol);
  f['5m'].atr=4;fx.update(f,f['5m'].close,fx.at+1000);
  let result=engine.detectDetailed(op.symbol,regime,f,fx.market,policy,fx.at+1000);
  assert.equal(result.opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);
  assert.match(result.outcomes.find(o=>o.strategy==='TREND_PULLBACK').reason,/FROZEN_STOP_NOISE_INSUFFICIENT/);
  const reset=observer.confirmationChanges(captured,engine,result,op.symbol,f,policy,fx.at+1000).find(x=>x.opportunity.id===op.id);
  assert.ok(reset);assert.equal(service('opportunity-lifecycle').transientReset(reset.event,op),true);
  assert.equal(reset.event.evidence.failures[0].stopNoise.valid,false);
  assert.equal(engine.alphaPending.get(op.symbol+':TREND_PULLBACK').raw.id,op.id);
  f['5m'].atr=2;fx.update(f,f['5m'].close,fx.at+2000);
  result=engine.detectDetailed(op.symbol,regime,f,fx.market,policy,fx.at+2000);
  const resumed=result.opportunities.filter(o=>o.strategy==='TREND_PULLBACK');assert.equal(resumed.length,1);assert.deepEqual(geometry(resumed[0]),before);
  fx.update(f,side==='LONG'?102.3:97.7,fx.at+3000);engine.detectDetailed(op.symbol,regime,f,fx.market,policy,fx.at+3000);
  assert.equal(engine.alphaPending.has(op.symbol+':TREND_PULLBACK'),false);
 });
 test(side+': live spread and exchange ticks can invalidate the frozen stop without changing ATR',()=>{
  const {op,f}=fx.pullback(new StrategyEngine(),side),before=structuredClone(geometry(op));
  assert.equal(conditions.stopNoise(op,f,policy).valid,true);
  assert.equal(conditions.stopNoise({...op,spreadPct:2},f,policy).valid,false);
  assert.equal(conditions.stopNoise({...op,featuresSnapshot:{...op.featuresSnapshot,exchangeFilters:[{filterType:'PRICE_FILTER',tickSize:'1'}]}},f,policy).valid,false);
  assert.deepEqual(geometry(op),before);
 });
 for(const strategy of ['MEAN_REVERSION','BREAKOUT'])test(strategy+' '+side+': same construction buffer uses current ATR; geometry stays frozen',()=>{
  const engine=new StrategyEngine(),f=fx.frames(side),regime={name:strategy==='MEAN_REVERSION'?'RANGE':side==='LONG'?'TREND_UP':'TREND_DOWN',confidence:90};let op;
  if(strategy==='MEAN_REVERSION'){
   for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
   for(const x of Object.values(f))x.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:fx.at-60000,compression:.5};
   for(const [i,rsi]of [35,24,20,30].entries()){
    fx.update(f,side==='LONG'?97:103,fx.at+i*1000);f['5m'].rsi=side==='LONG'?rsi:100-rsi;
    op=engine.detect('TESTUSDT',regime,f,fx.market,policy,fx.at+i*1000).find(o=>o.strategy===strategy)||op;
   }
  }else{fx.update(f,side==='LONG'?104.5:95.5,fx.at);op=engine.detect('TESTUSDT',regime,f,fx.market,policy,fx.at).find(o=>o.strategy===strategy);}
  assert.ok(op);const now=strategy==='MEAN_REVERSION'?fx.at+3000:fx.at,before=structuredClone(geometry(op));
  assert.equal(alpha.revalidate(op,regime,f,policy,now).valid,true);
  f['15m'].atr*=3;const result=alpha.revalidate(op,regime,f,policy,now);assert.equal(result.valid,false);assert.match(result.reason,/FROZEN_STOP_NOISE_INSUFFICIENT/);
  assert.deepEqual(geometry(op),before);
 });
}
test('numeric boundary and actual exchange rounding fail closed without widening stop or target',()=>{
 const {op,f}=fx.pullback(new StrategyEngine()),noise=conditions.stopNoise(op,f,policy);
 const atFloor={...op,stopPrice:f['5m'].close-noise.minimum};assert.equal(conditions.stopNoise(atFloor,f,policy).valid,true);
 assert.equal(conditions.stopNoise({...atFloor,stopPrice:atFloor.stopPrice+.001},f,policy).valid,false);
 // Round towards entry across a non-tick-aligned minimum distance.
 f['5m'].atr=2.0001;const floor=conditions.stopNoise(op,f,policy).minimum;
 const candidate={...op,stopPrice:f['5m'].close-floor-.000001},exchange={filters:fx.market.filters};
 assert.equal(conditions.stopNoise(candidate,f,policy).valid,true);
 const rounded=service('live-orders').entryProtection(candidate,exchange);
 assert.equal(conditions.stopNoise({...candidate,stopPrice:rounded.stopPrice},f,policy).valid,false);
 assert.equal(candidate.targetCandidates[0],op.targetCandidates[0]);assert.equal(op.stopPrice,101.5);
});
test('missing or invalid current ATR cannot authorize an entry',()=>{
 const {op,f,regime}=fx.pullback(new StrategyEngine());
 for(const atr of [undefined,NaN,0,-1]){f['5m'].atr=atr;assert.equal(alpha.revalidate(op,regime,f,policy,fx.at).valid,false);}
});
for(const side of ['LONG','SHORT'])test(side+': real PAPER dispatch rejects ATR expansion after the preceding validation; no entry fill or SL installation',async()=>{
 const Engine=service('engine'),original=Engine.prototype.prepareEntryAdmission;let rejectedPosition,originalStop;
 Engine.prototype.prepareEntryAdmission=async function(position,...args){
  rejectedPosition=position;originalStop=position.stopPrice;
  // Model a new observation arriving after detection/Score/Risk, before dispatch.
  const validate=Engine.prototype.validateOpportunity.bind(this);
  this.validateOpportunity=(...input)=>{const valid=validate(...input);assert.equal(valid.valid,true);this.market.features(position.symbol)['5m'].atr*=3;return valid;};
  return original.call(this,position,...args);
 };
 try{
  await assert.rejects(require('../test-support/stable-paper-flow').runPaperFlow({side}),error=>error.code==='REJECTED_ENTRY_ADMISSION'&&error.admissionReason==='FROZEN_STOP_NOISE_INSUFFICIENT'&&error.postNotSent===true);
  assert.notEqual(rejectedPosition.status,'OPEN_PROTECTED');assert.equal(rejectedPosition.stopPrice,originalStop);
  assert.equal(rejectedPosition.thesis.entryAdmissionEvidence.stopNoise.valid,false);
  const db=require('../src/models');assert.equal((await db.Fill.findAll()).length,0);
  assert.equal((await db.Order.findAll()).some(order=>['SL','TP'].includes(order.kind)),false);
 }finally{Engine.prototype.prepareEntryAdmission=original;}
});
