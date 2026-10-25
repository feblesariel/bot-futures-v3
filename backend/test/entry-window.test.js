// Retirement/equivalence of the 24 V3 price-window cases (22 audit P0 failures).
// Current authorities: causal alpha/strategy conditions, canonical economics,
// final dispatch. A synthetic 1m certificate is no longer an entry rule.
// Record creation is separate from execution: uneconomic theses remain auditable.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),{signal}=require('../test-support/current-entry-fixture');
const fees=service('live-fees'),alpha=service('alpha');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
const economic=(x,extra={})=>fees.economicViability(x.op,x.policy,{mode:'PAPER',quantity:3,now:x.now,...extra});
const levels=op=>[op.id,op.timestamp,op.validUntil,op.stopPrice,op.referenceTarget];
for(const side of ['LONG','SHORT'])for(const fraction of [0,.33,.5])test(`${side} partial ${fraction}: coefficients reconcile; unsupported live profiles fail closed`,()=>{
 const x=signal('TREND_PULLBACK',side),q=x.sign,stop=x.op.stopPrice,target=x.op.referenceTarget;
 const rules={...x.policy.strategyPolicies.TREND_PULLBACK,partialAtR:fraction?.8:0,partialFraction:fraction,remainingFraction:1-fraction,breakEvenAtR:.8};
 for(const offset of [-.2,0,.2]){
  const entry=x.op.entryReference+offset,risk=q*(entry-stop),partial=entry+q*risk*rules.partialAtR,fee=.0006,slip=.0004;
  const c=fees.exitPlanCoefficients(rules,q,stop,target,fee,slip);assert.equal(c.valid,true);
  const gross=q*((partial-entry)*fraction+(target-entry)*(1-fraction));
  near(c.grossA*entry+c.grossB,gross);near(c.netA*entry+c.netB,gross-entry*fee-(partial*fraction+target*(1-fraction))*(fee+slip));
 }
 const p=currentPolicy({strategyPolicies:{TREND_PULLBACK:rules}});
 if(!fraction){assert.throws(()=>service('strategy-policy-update').assertCurrent(p),{code:'STRATEGY_POLICY_UPDATE_REQUIRED'});return;}
 const r=fees.economicViability(x.op,p,{mode:'PAPER',quantity:3,now:x.now});assert.equal(r.accepted,true,r.reason);
 near(r.evidence.expectedNetTargetProfitUsd,r.evidence.grossTargetProfitUsd-r.evidence.expectedRoundTripCostsUsd);
 near(r.evidence.expectedNetTargetR,r.evidence.expectedNetTargetProfitUsd/r.evidence.initialRiskUsd);
});
for(const side of ['LONG','SHORT'])test(`${side}: causal Breakout freezes range, invalidation and identity without a 1m certificate`,()=>{
 const x=signal('BREAKOUT',side),before=levels(x.op),r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+1);
 const op=r.opportunities.find(o=>o.strategy==='BREAKOUT');assert.ok(op);assert.deepEqual(levels(op),before);
 assert.equal(alpha.revalidate(op,x.regime,x.f,x.policy,x.now+1).valid,true);assert.equal(op.microEntry,undefined);
 assert.ok(op.setupEvidence.range.knownAt<=op.timestamp);assert.equal(x.policy.minRiskReward,1.2);assert.equal(x.policy.strategyPolicies.BREAKOUT.minScore,70);
});
for(const side of ['LONG','SHORT'])test(`${side}: an uneconomic origin can be recorded but cannot pass economic admission`,()=>{
 const x=signal('BREAKOUT',side),unit=Math.abs(x.op.entryReference-x.op.stopPrice),target=x.op.entryReference+x.sign*unit*.1;
 Object.assign(x.op,{referenceTarget:target,targetCandidates:[target],exitTargetConstraint:{price:target,knownAt:x.now-1,observedAt:x.now}});
 const before=levels(x.op),r=economic(x);assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
 assert.deepEqual(levels(x.op),before);assert.equal(r.evidence.plannedTarget,target);
});
for(const side of ['LONG','SHORT'])test(`${side}: transient participation loss retains thesis/TTL; structural breach retires it`,()=>{
 const x=signal('TREND_PULLBACK',side),before=levels(x.op),volume=x.f['5m'].volumeRatio,key=x.op.symbol+':TREND_PULLBACK';
 x.f['5m'].volumeRatio=0;let r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+1);
 assert.equal(r.opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);assert.ok(x.strategies.alphaPending.has(key));
 x.f['5m'].volumeRatio=volume;r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+2);
 const op=r.opportunities.find(o=>o.strategy==='TREND_PULLBACK');assert.ok(op);assert.deepEqual(levels(op),before);
 x.f['5m'].close=x.op.stopPrice-x.sign*.01;r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+3);
 assert.equal(r.opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);assert.equal(x.strategies.alphaPending.has(key),false);
});
test('an old quality candle cannot rescue a current price beyond the frozen target',()=>{
 const x=signal('BREAKOUT'),before=levels(x.op),bad={...x.f,'5m':{...x.f['5m'],close:x.op.referenceTarget+1}};
 bad.microCandles=[{closed:true,openTime:x.now-60000,closeTime:x.now,close:x.op.entryReference}];
 assert.equal(alpha.revalidate(x.op,x.regime,bad,x.policy,x.now).valid,false);
 assert.equal(alpha.revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);assert.deepEqual(levels(x.op),before);
});
test('financeable geometry never manufactures evidence, freshness or future confirmation',()=>{
 const x=signal('TREND_PULLBACK');assert.equal(economic(x).accepted,true);
 const missing={...x.op,setupEvidence:null,featuresSnapshot:{...x.op.featuresSnapshot,setupEvidence:null}};
 assert.equal(alpha.revalidate(missing,x.regime,x.f,x.policy,x.now).valid,false);
 for(const changed of [{...x.op,timestamp:x.now+1},{...x.op,validUntil:x.now}])assert.equal(alpha.revalidate(changed,x.regime,x.f,x.policy,x.now).valid,false);
 assert.equal(alpha.revalidate(x.op,x.regime,{...x.f,'5m':{...x.f['5m'],lastUpdated:x.now-60001}},x.policy,x.now).valid,false);
});
test('research overrides cannot lower configured economic admission or mutate policy',()=>{
 const x=signal(),before=JSON.stringify(x.policy),normal=economic(x),override=economic(x,{analysisNetMinimum:.1,analysisCostFloor:true,analysisPartial:true});
 assert.deepEqual(normal,override);assert.equal(JSON.stringify(x.policy),before);assert.equal(normal.evidence.admissionCriterion.minimum,1.2);
 const p=currentPolicy({minRiskReward:2}),r=fees.economicViability(x.op,p,{mode:'PAPER',quantity:3,now:x.now});
 assert.equal(r.accepted,false);assert.equal(r.evidence.admissionCriterion.minimum,2);
});
test('unknown current cost inputs cannot authorize a new entry through zero/default normalization',t=>{
 const x=signal();t.mock.method(Date,'now',()=>x.now);const e=Object.create(service('engine').prototype);
 Object.assign(e,{market:{fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>x.f,books:new Map()},
  features:new Map(),strategies:x.strategies,universe:new Map()});
 for(const key of ['spreadPct','quoteVolume','funding'])for(const value of [undefined,null,'',' ',true,false,[],{},NaN,Infinity])for(const mode of ['PAPER','LIVE']){
  e.universe.set(x.op.symbol,{...x.market,[key]:value});
  const r=e.validateOpportunity(structuredClone(x.op),x.policy,mode);assert.equal(r.valid,false);assert.equal(r.reason,'MARKET_COST_CONTEXT_MISSING');
 }
 for(const mode of ['PAPER','LIVE']){
  e.universe.set(x.op.symbol,{...x.market,spreadPct:'0.01',quoteVolume:'1e9',funding:'0'});
  assert.equal(e.validateOpportunity(structuredClone(x.op),x.policy,mode).valid,true,'known numeric transport values remain valid');
 }
});
for(const side of ['LONG','SHORT'])test(`${side}: frozen RANGE geometry can become uneconomic without changing levels or TTL`,()=>{
 const x=signal('MEAN_REVERSION',side),before=levels(x.op);assert.equal(economic(x).accepted,true);
 const unit=Math.abs(x.op.entryReference-x.op.stopPrice),late=x.op.referenceTarget-x.sign*unit*.05;
 const r=economic(x,{fillPrice:late});assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');assert.deepEqual(levels(x.op),before);
 assert.equal(economic(x).accepted,true);
});
test('higher observed costs reduce net economics without changing structural levels',()=>{
 const x=signal(),before=levels(x.op),entry=x.op.entryReference,base=economic(x,{fillPrice:entry});
 const stressed=fees.economicViability({...x.op,spreadPct:.12,quoteVolume:1e6},x.policy,{mode:'PAPER',quantity:3,fillPrice:entry,now:x.now});
 assert.ok(stressed.evidence.expectedRoundTripCostsUsd>base.evidence.expectedRoundTripCostsUsd);
 assert.ok(stressed.evidence.expectedNetTargetProfitUsd<base.evidence.expectedNetTargetProfitUsd);assert.deepEqual(levels(x.op),before);
});
test('historical window diagnostics retain structural versus economic distinctions',()=>{
 const funnel=service('opportunity-funnel');assert.equal(funnel.cause('ENTRY_WINDOW_EMPTY'),'economics');assert.equal(funnel.cause('ENTRY_WINDOW_TRIGGER_OUTSIDE'),'microConfirmation');
 assert.equal(funnel.cause('SCALP_STOP_INVALIDATED','ENTRY_WINDOW_EMPTY'),'structure');assert.equal(funnel.cause('SCALP_TARGET_ALREADY_REACHED','ENTRY_WINDOW_NET_INSUFFICIENT'),'targetReached');
});
for(const side of ['LONG','SHORT'])test(`${side}: a confirmed RSI episode keeps its armed range and target across later RANGE changes`,()=>{
 const x=signal('MEAN_REVERSION',side),before=levels(x.op),range=structuredClone(x.op.setupEvidence.range),id=x.op.meanReversionEvidence.candidateId;
 x.f['15m'].closedRange={...x.f['15m'].closedRange,high:x.f['15m'].closedRange.high+4,knownAt:x.now+1};
 const r=x.strategies.detectDetailed(x.op.symbol,x.regime,x.f,x.market,x.policy,x.now+2),op=r.opportunities.find(o=>o.strategy==='MEAN_REVERSION');
 assert.ok(op);assert.deepEqual(levels(op),before);assert.deepEqual(op.setupEvidence.range,range);assert.equal(op.meanReversionEvidence.candidateId,id);
});
for(const side of ['LONG','SHORT'])test(`${side}: a genuine nearby opposing target is rejected without extending TP or tightening SL`,()=>{
 const x=signal('TREND_PULLBACK',side),target=x.op.entryReference+x.sign*Math.abs(x.op.entryReference-x.op.stopPrice)*.09;
 Object.assign(x.op,{referenceTarget:target,targetCandidates:[target],exitTargetConstraint:{price:target,knownAt:x.now-1,observedAt:x.now}});const before=levels(x.op);
 const r=economic(x);assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');assert.deepEqual(levels(x.op),before);
 near((target-x.op.entryReference)*x.sign/Math.abs(x.op.entryReference-x.op.stopPrice),.09);
 near(r.evidence.plannedTargetDistance,(target-r.evidence.expectedEntryPrice)*x.sign);
});
