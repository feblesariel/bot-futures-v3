// V8 price-window/micro certificates are retired. Preserve their economic,
// causal, immutable-plan and safety guarantees through today's authorities.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),{signal}=require('../test-support/current-entry-fixture');
const fees=service('live-fees'),alpha=service('alpha'),updates=service('strategy-policy-update');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
const evaluate=(op,p,extra={})=>fees.economicViability(op,p,{quantity:10,fillPrice:100,...extra});
test('explicit revision adoption preserves snapshots and risk; algorithm minimum participates in fingerprints',()=>{
 const saved=currentPolicy({allocatedCapital:300});delete saved.strategyRevision;const before=JSON.stringify(saved);
 assert.equal(updates.readiness(service('policy').mergePolicy(saved)).ready,false);
 const next=updates.updatedPolicy(saved);assert.equal(updates.readiness(next).ready,true);assert.equal(JSON.stringify(saved),before);
 for(const key of service('risk-profiles').controlledFields)assert.equal(next[key],saved[key]);
 assert.equal(next.allocatedCapital,300);assert.equal(next.marginReservePct,undefined);
 const contract=service('algorithm-contract'),fp=service('policy').policyFingerprint;
 assert.ok(Object.isFrozen(fees.netMinimums));assert.equal(contract.netOutcomeMinimums,fees.netMinimums);
 assert.notEqual(fp(next,contract),fp(next,{...contract,netOutcomeMinimums:{...fees.netMinimums,TREND_PULLBACK:1.26}}));
});
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){
 test(`${strategy} ${side}: effective net gain/loss is independent of geometric R and reconciles cost cash flows`,()=>{
  const x=signal(strategy,side),q=x.sign,op={...x.op,entryReference:100,stopPrice:100-q,referenceTarget:100+q*1.9,targetCandidates:[100+q*1.9],exitTargetConstraint:{price:100+q*1.9,knownAt:x.now-1,observedAt:x.now},spreadPct:0,volatility:0,quoteVolume:1e9};
  const r=evaluate(op,x.policy,{now:x.now});assert.equal(r.accepted,true,r.reason);
  const e=r.evidence,n=e.netOutcomes;assert.equal(e.admissionCriterion.kind,'NET_GAIN_LOSS');assert.equal(e.admissionCriterion.minimum,1.2);
  near(n.netGainLossRatio,n.estimatedNetTargetGainUsd/n.estimatedNetStopLossUsd);
  near(e.expectedNetTargetProfitUsd,e.grossTargetProfitUsd-e.expectedRoundTripCostsUsd);
  assert.ok(n.netGainLossRatio<1.9&&n.netGainLossRatio>=1.2);assert.ok(e.expectedNetTargetR<1.9);
  const stressed=evaluate(op,x.policy,{now:x.now,feeEstimate:{ratePct:.5,source:'ISOLATED_STRESS'}});assert.equal(stressed.accepted,false);assert.equal(stressed.reason,'NET_RISK_REWARD_INSUFFICIENT');
 });
 test(`${strategy} ${side}: affordable economics never authorizes stale evidence, liquidity or locked risk`,()=>{
  const x=signal(strategy,side),before=JSON.stringify(x.op);assert.equal(fees.economicViability(x.op,x.policy,{now:x.now}).accepted,true);
  assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);
  assert.equal(alpha.revalidate({...x.op,validUntil:x.now},x.regime,x.f,x.policy,x.now).valid,false);
  const bad=structuredClone(x.f);bad['5m'].rsi=NaN;assert.equal(alpha.revalidate(x.op,x.regime,bad,x.policy,x.now).valid,false);
  const risk=new(service('portfolio').PortfolioRiskEngine)(),port={state:'RISK_LOCKED',riskBasis:1000};
  assert.equal(risk.plan({...x.op,score:90},x.policy,port,[],new Map(),{}).reason,'RISK_LOCKED');
  assert.equal(JSON.stringify(x.op),before);
 });
}
for(const side of ['LONG','SHORT'])for(const fraction of [0,.1,.33])test(`${side} partial ${fraction}: analytic coefficients equal independent cash flows, unit and quantity scaling`,()=>{
 const x=signal('TREND_PULLBACK',side),q=x.sign;
 const rules={...x.policy.strategyPolicies.TREND_PULLBACK,partialFraction:fraction,remainingFraction:1-fraction,partialAtR:fraction?.8:0};
 for(const unit of [.25,.5,1,1.8])for(const nominal of [1.4,1.8,2.2])for(const size of [1,17]){
  const stop=100-q*unit,target=100+q*unit*nominal,fee=.0006,slip=.0004,partial=100+q*unit*rules.partialAtR;
  const c=fees.exitPlanCoefficients(rules,q,stop,target,fee,slip);
  const gross=q*((partial-100)*fraction+(target-100)*(1-fraction));
  const cost=100*fee+(partial*fraction+target*(1-fraction))*(fee+slip);
  near((c.grossA*100+c.grossB)*size,gross*size);near((c.netA*100+c.netB)*size,(gross-cost)*size);
  const loss=fees.outcomeCoefficients(q,stop,fee,slip);near((loss.lossA*100+loss.lossB)*size,(unit+100*fee+stop*(fee+slip))*size);
  assert.ok(c.valid);
 }
 if(!fraction)assert.throws(()=>updates.assertCurrent(currentPolicy({strategyPolicies:{TREND_PULLBACK:rules}})),{code:'STRATEGY_POLICY_UPDATE_REQUIRED'});
});
for(const side of ['LONG','SHORT'])test(`${side}: RSI crossing, causal trail and frozen range survive repetition without renewed TTL`,()=>{
 const x=signal('MEAN_REVERSION',side),before=[x.op.id,x.op.timestamp,x.op.validUntil,x.op.referenceTarget,x.op.stopPrice];
 const e=x.op.meanReversionEvidence;assert.ok(side==='LONG'?e.extremeRsi<=25:e.extremeRsi>=75);assert.ok(e.actualPullback>=e.requiredTrail);
 x.f['15m'].closedRange={...x.f['15m'].closedRange,high:999,low:1};
 const r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+1).opportunities.find(o=>o.strategy==='MEAN_REVERSION');
 assert.ok(r);assert.deepEqual([r.id,r.timestamp,r.validUntil,r.referenceTarget,r.stopPrice],before);
});
for(const side of ['LONG','SHORT'])test(`${side}: neutral higher context cannot be replaced by a local recovery certificate`,()=>{
 const x=signal('TREND_PULLBACK',side),levels=o=>[o.id,o.timestamp,o.validUntil,o.stopPrice,o.referenceTarget],before=levels(x.op);Object.assign(x.f['1h'],{ema20:100,ema50:100,ema20Slope:0});
 assert.equal(service('strategy-conditions').context(side,x.f),false);
 const r=alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now);assert.equal(r.valid,false);assert.deepEqual(levels(x.op),before);
});
test('HIGH is informative; a fresh corroborated range and the actual expansion condition remain mandatory',()=>{
 const x=signal('MEAN_REVERSION');x.f['1h'].atrPercentile=99;const r=service('regime').classify(x.f);assert.equal(r.volatility,'HIGH_VOLATILITY');
 assert.equal(alpha.revalidate(x.op,r,x.f,x.policy,x.now).valid,true);
 x.f['5m'].atrExpansionRatio=1.6;assert.equal(alpha.revalidate(x.op,r,x.f,x.policy,x.now).valid,false);
});
test('Breakout range must be known before its signal; future range knowledge never passes final revalidation',()=>{
 const x=signal('BREAKOUT');assert.ok(x.op.setupEvidence.range.knownAt<=x.op.timestamp);assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);
 const op=structuredClone(x.op);op.setupEvidence.range.knownAt=x.now+1;assert.equal(alpha.revalidate(op,x.regime,x.f,x.policy,x.now).valid,false);
});
test('research options cannot lower production economy, mutate prices, or manufacture a net admission',()=>{
 const x=signal(),before=JSON.stringify(x.op),base=fees.economicViability(x.op,x.policy,{now:x.now});
 const attempt=fees.economicViability(x.op,x.policy,{now:x.now,analysisNetMinimum:.01});assert.deepEqual(attempt,base);
 for(const scenario of base.evidence.netOutcomes.sensitivity)assert.ok(scenario.netGainLossRatio<=base.evidence.netOutcomes.netGainLossRatio);
 assert.equal(JSON.stringify(x.op),before);assert.equal(x.policy.minRiskReward,1.2);
});
