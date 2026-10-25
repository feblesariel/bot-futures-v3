// Replaces fourteen LOCAL_SCALP/closed-1m contracts: the current authority is
// causal 5m recovery, mandatory HTF trend/RANGE, RSI25/75 and frozen 15m ranges.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),{signal}=require('../test-support/current-entry-fixture'),alpha=service('alpha');
for(const side of ['LONG','SHORT']){
 test(side+': observed recovery needs no manufactured minute certificate, and cannot use future evidence',()=>{
  const x=signal('TREND_PULLBACK',side);delete x.f.microCandles;assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);
  const bad=structuredClone(x.op);bad.setupEvidence.knownAt=x.now+1;assert.equal(alpha.revalidate(bad,x.regime,x.f,x.policy,x.now).valid,false);
 });
 test(side+': restart preserves frozen levels/TTL and refuses evidence created during downtime',()=>{
  const x=signal('BREAKOUT',side),o=x.op,record={id:42,status:'WATCHING',symbol:o.symbol,strategy:o.strategy,direction:side,regime:o.regime,entryReference:o.entryReference,stopPrice:o.stopPrice,targetPrice:o.referenceTarget,validUntil:new Date(o.validUntil),detectedAt:new Date(o.timestamp),features:{...o.featuresSnapshot,localSetup:o.localSetup,setupEvidence:o.setupEvidence,exitTargetConstraint:o.exitTargetConstraint},decisionHistory:{activeInstance:o.id}};
  const restored=alpha.restore(record,x.now);assert.ok(restored);assert.equal(restored.id,o.id);assert.equal(restored.stopPrice,o.stopPrice);assert.equal(restored.validUntil,o.validUntil);
  record.features.setupEvidence={...o.setupEvidence,knownAt:x.now+1};const future=alpha.restore(record,x.now);assert.equal(alpha.revalidate({...future,spreadPct:o.spreadPct},x.regime,x.f,x.policy,x.now).valid,false);
 });
 test(side+': expansion threshold remains mandatory; a stop breach is terminal',()=>{
  const x=signal('BREAKOUT',side);x.f['5m'].atrExpansionRatio=1.049;
  assert.match(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).reason,/BREAKOUT_EXPANSION_LOST/);
  x.f['5m'].close=x.op.stopPrice;assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,false);
 });
 test(side+': RSI requires a new extreme crossing and expires from original arming, not last extreme',()=>{
  const Rsi=service('rsi-state'),state=new Rsi(),x=signal('MEAN_REVERSION',side),rules={...x.policy.strategyPolicies.MEAN_REVERSION,maxExtremeTimeMs:600000,allowLong:true,allowShort:true};
  const extreme=side==='LONG'?24:76;assert.equal(state.evaluate({rsi:extreme},rules,x.now).armed,undefined);
  state.evaluate({rsi:50},rules,x.now+1);assert.ok(state.evaluate({rsi:extreme},rules,x.now+2).armed);
  const entered=state.candidate.enteredAt;state.evaluate({rsi:side==='LONG'?19:81},rules,x.now+50000);assert.equal(state.candidate.enteredAt,entered);
  assert.ok(state.evaluate({rsi:extreme},rules,entered+600001).expired);assert.equal(state.candidate,null);
 });
 test(side+': observations outside RANGE cannot pre-arm a candidate for a later context',()=>{
  const x=signal('MEAN_REVERSION',side),e=new(service('strategies').StrategyEngine)();
  for(const rsi of [50,side==='LONG'?24:76]){x.f['5m'].rsi=rsi;e.detectDetailed('TESTUSDT',{name:'UNCERTAIN'},x.f,x.market,x.policy,x.now);}
  assert.equal(e.context('TESTUSDT').candidate,null);
  const r=e.detectDetailed('TESTUSDT',x.regime,x.f,x.market,x.policy,x.now);assert.equal(r.opportunities.length,0);assert.equal(e.context('TESTUSDT').candidate,null);
 });
 test(side+': original 15m range survives rolling current windows; current range invalidation still blocks',()=>{
  const x=signal('MEAN_REVERSION',side),original=structuredClone(x.op.setupEvidence.range);x.f['15m'].closedRange={high:999,low:1,knownAt:x.now};
  assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);assert.deepEqual(x.op.setupEvidence.range,original);
  x.f['5m'].close=side==='LONG'?original.low:original.high;assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,false);
 });
}
test('current 5m participation has the 20% exposure floor and cannot be certified by 1m volume',()=>{
 const x=signal();x.f['5m'].volumeRatio=.01;assert.match(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).reason,/PARTICIPATION_INSUFFICIENT/);
 x.f.microCandles=[{volume:1e12,closed:true}];assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,false);
});
test('factory RSI25/75 preserves explicit saved RSI32/68 without mutating history',()=>{
 const p=currentPolicy(),before=JSON.stringify(p),saved={...p,strategyPolicies:{...p.strategyPolicies,MEAN_REVERSION:{...p.strategyPolicies.MEAN_REVERSION,oversold:32,overbought:68}}};
 const merged=service('policy').mergePolicy(saved);assert.equal(p.strategyPolicies.MEAN_REVERSION.oversold,25);assert.equal(p.strategyPolicies.MEAN_REVERSION.overbought,75);assert.equal(merged.strategyPolicies.MEAN_REVERSION.oversold,32);assert.equal(merged.strategyPolicies.MEAN_REVERSION.overbought,68);assert.equal(JSON.stringify(p),before);
});
