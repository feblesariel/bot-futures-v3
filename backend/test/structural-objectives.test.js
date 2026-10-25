const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),current=require('../test-support/current-entry-fixture'),x={now:current.start,opportunity:(strategy,side)=>{const a=current.signal(strategy,side);return {...a,p:a.policy};}};
const refs=service('structural-references'),s=service('scalping'),alpha=service('alpha');
const d=300000,at=x.now;
function bars(high=102){return Array.from({length:9},(_,i)=>({openTime:at-(9-i)*d,open:100,close:100,low:99.8,high:i===3?high:100.2,volume:100}));}
function reference(side,price,knownAt=at-60000){return {side,price,knownAt,prominenceAtr:1.2,tests:1,timeframe:'5m',source:refs.VERSION};}
test('references require a completed causal pivot; incomplete and future bars cannot prove it',()=>{
 const b=bars(),result=refs.extract(b,1,at,d);assert.ok(result.some(r=>r.price===102));
 assert.deepEqual(refs.extract([...b,{openTime:at,high:999,low:1,close:500}],1,at,d),result);
 assert.equal(refs.extract(b.slice(0,4),1,b[3].openTime+d,d).length,0);
 assert.equal(refs.extract(b.filter((_,i)=>i!==2),1,at,d).length,0);
 for(const r of result)assert.ok(r.knownAt<=at);
});
test('a lone minor turn is not a hard obstacle; independent repeated half-ATR turns are',()=>{
 assert.equal(refs.extract(bars(100.5),1,at,d).length,0);
 const b=bars(100.5);b[6].high=100.5;
 const r=refs.extract(b,1,at,d).find(r=>r.side==='RESISTANCE');assert.equal(r.tests,2);assert.ok(r.prominenceAtr<1);
});
test('one completed follow-through bar can establish a full-ATR rejection, never an unfinished bar',()=>{
 const b=bars().slice(0,5);b.at(-1).close=100.5;b.at(-1).high=100.6;
 const time=b.at(-1).openTime+d;
 assert.ok(refs.extract(b,1,time,d).some(r=>r.price===102&&r.knownAt===time));
 assert.equal(refs.extract(b,1,time-1,d).length,0);
});
test('a closed acceptance removes an old reference; storage is bounded',()=>{
 const b=bars();b.at(-1).close=102.3;b.at(-1).high=102.4;assert.ok(!refs.extract(b,1,at,d).some(r=>r.price===102));
 const many=Array.from({length:500},(_,i)=>({openTime:at-(500-i)*d,open:100,close:100,low:99,high:i%4===0?102+(i%13)/10:100.1}));assert.ok(refs.extract(many,1,at,d).length<=8);
});
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: first significant known reference caps, never extends, the planned target`,()=>{
 const {op,f}=x.opportunity(strategy,side),sign=side==='LONG'?1:-1,price=op.entryReference+sign*.1;
 f['5mClosed'].structuralReferences=[reference(sign>0?'RESISTANCE':'SUPPORT',price),reference(sign>0?'RESISTANCE':'SUPPORT',op.entryReference+sign*.01,at+1)];
 const frozen=JSON.stringify(op),result=refs.cap(f,side,op.entryReference,op.referenceTarget,at);
 assert.equal(result.price,price);assert.equal(result.capped,true);assert.equal(JSON.stringify(op),frozen);
 assert.equal(refs.cap(f,side,op.entryReference,op.entryReference+sign*.05,at).capped,false);
});
function constructed(strategy,side,target){
 const x=current.signal(strategy,side),f=x.f,e=new(service('strategies').StrategyEngine)(),fx=require('../test-support/causal-fixture');
 f['5mClosed'].structuralReferences=[reference(x.sign>0?'RESISTANCE':'SUPPORT',target)];
 const prices=strategy==='TREND_PULLBACK'?[108,102.4,103.6].map(p=>side==='LONG'?p:200-p):strategy==='BREAKOUT'?[side==='LONG'?98:102,side==='LONG'?104.5:95.5]:[f['5m'].close,f['5m'].close,f['5m'].close];
 let result;
 for(const [i,price]of prices.entries()){
  fx.update(f,price,x.now-(prices.length-1-i)*1000);
  if(strategy==='MEAN_REVERSION')f['5m'].rsi=[50,side==='LONG'?24:76,side==='LONG'?29:71][i];
  result=e.detectDetailed('TESTUSDT',service('regime').classify(f),f,x.market,x.policy,x.now-(prices.length-1-i)*1000);
 }
 return {...x,op:result.opportunities.find(o=>o.strategy===strategy)||result.candidates?.find(o=>o.strategy===strategy),strategies:e};
}
for(const side of ['LONG','SHORT'])test(side+': construction caps at an obstructed target; canonical economy prevents an invented feasible entry',()=>{
 const base=current.signal('BREAKOUT',side),target=base.op.entryReference+base.sign*.02,x=constructed('BREAKOUT',side,target);
 assert.ok(x.op);assert.equal(x.op.referenceTarget,target);const stop=x.op.stopPrice;
 const r=service('live-fees').economicViability(x.op,x.policy,{now:x.now});assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');assert.equal(x.op.stopPrice,stop);assert.equal(x.op.referenceTarget,target);
});
for(const side of ['LONG','SHORT'])for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION'])test(strategy+' '+side+': production construction freezes the nearer known structural objective',()=>{
 const base=current.signal(strategy,side),target=base.op.entryReference+base.sign*.5,x=constructed(strategy,side,target);
 assert.ok(x.op);assert.equal(x.op.referenceTarget,target);assert.equal(x.op.exitTargetConstraint.price,target);
 const frozen=[x.op.id,x.op.stopPrice,x.op.referenceTarget,x.op.validUntil];
 if(strategy==='TREND_PULLBACK'){
  assert.equal(x.op.signalStage,'CANDIDATE');assert.equal(x.strategies.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false,'unaffordable obstacle remains observation, never a frozen executable episode');return;
 }
 x.f['5mClosed'].structuralReferences=[];
 const result=x.strategies.detectDetailed('TESTUSDT',x.regime,x.f,x.market,x.policy,x.now+1);
 const again=result.opportunities.find(o=>o.strategy===strategy)||result.candidates?.find(o=>o.strategy===strategy);
 assert.ok(again);assert.deepEqual([again.id,again.stopPrice,again.referenceTarget,again.validUntil],frozen);
});
for(const side of ['LONG','SHORT'])test(side+': current correction breach is terminal; partial recovery loss cannot move frozen levels',()=>{
 const x=current.signal('TREND_PULLBACK',side),e=x.op.setupEvidence,before=[x.op.id,x.op.stopPrice,x.op.referenceTarget,x.op.validUntil];
 x.f['5m'].close=e.extreme+x.sign*.01;
 let reasons=service('strategy-conditions').checks(x.op,x.f,x.policy,x.now);assert.ok(reasons.includes('PULLBACK_RECOVERY_LOST'));assert.ok(!reasons.includes('PULLBACK_EXTREME_BREACHED'));
 x.f['5m'].close=e.extreme-x.sign*.01;reasons=service('strategy-conditions').checks(x.op,x.f,x.policy,x.now);assert.ok(reasons.includes('PULLBACK_EXTREME_BREACHED'));
 assert.equal(reasons.every(code=>service('strategy-conditions').transientCodes.has(code)),false);assert.deepEqual([x.op.id,x.op.stopPrice,x.op.referenceTarget,x.op.validUntil],before);
});
for(const side of ['LONG','SHORT'])test(side+': observed correction breach retires the episode and cannot resurrect its identity',()=>{
 const x=current.signal('TREND_PULLBACK',side),id=x.op.id;
 x.f['5m'].close=x.op.setupEvidence.extreme-x.sign*.01;x.strategies.detectDetailed('TESTUSDT',x.regime,x.f,x.market,x.policy,x.now+1);
 assert.equal(x.strategies.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
 x.f['5m'].close=x.op.entryReference;const later=x.strategies.detectDetailed('TESTUSDT',x.regime,x.f,x.market,x.policy,x.now+2);assert.ok(later.opportunities.every(o=>o.id!==id));
});
test('a new significant obstacle blocks admission without moving target or TTL',()=>{
 const x=current.signal('BREAKOUT'),before=[x.op.id,x.op.stopPrice,x.op.referenceTarget,x.op.validUntil];x.f['5mClosed'].structuralReferences=[reference('RESISTANCE',x.op.entryReference+.1)];
 const reasons=service('strategy-conditions').checks(x.op,x.f,x.policy,x.now);assert.ok(reasons.includes('STRUCTURAL_TARGET_OBSTRUCTED'));assert.equal(reasons.every(code=>service('strategy-conditions').transientCodes.has(code)),true);assert.deepEqual([x.op.id,x.op.stopPrice,x.op.referenceTarget,x.op.validUntil],before);
});
test('net gain/net stop loss and equilibrium probability are the single cost-inclusive admission criterion',()=>{
 for(const side of ['LONG','SHORT']){
  const {op,p}=x.opportunity('TREND_PULLBACK',side),api=service('live-fees'),r=api.economicViability(op,p,{quantity:3,fillPrice:op.entryReference}),e=r.evidence,n=e.netOutcomes;
  assert.equal(e.minRiskReward,1.2);assert.ok(n.estimatedNetStopLossUsd>e.initialRiskUsd);assert.equal(n.estimatedNetTargetGainUsd,e.expectedNetTargetProfitUsd);
  assert.ok(Math.abs(n.netGainLossRatio-e.expectedNetTargetR/(-e.exitPlan.stopScenarioNetR))<1e-10);
  assert.ok(Math.abs(n.breakEvenWinRatePct-100/(1+n.netGainLossRatio))<1e-10);assert.equal(e.admissionCriterion.kind,'NET_GAIN_LOSS');
  for(const stress of n.sensitivity){assert.ok(stress.estimatedNetTargetGainUsd<n.estimatedNetTargetGainUsd);assert.ok(stress.estimatedNetStopLossUsd>n.estimatedNetStopLossUsd);assert.ok(stress.breakEvenWinRatePct>n.breakEvenWinRatePct);}
  const partial=structuredClone(p);Object.assign(partial.strategyPolicies.TREND_PULLBACK,{partialAtR:.8,partialFraction:.33});
  assert.ok(api.economicViability(op,partial,{quantity:3,fillPrice:op.entryReference}).evidence.netOutcomes.estimatedNetTargetGainUsd<n.estimatedNetTargetGainUsd);
 }
});

test('stale and future quotes cannot establish fresh causal recovery evidence',()=>{
 const x=current.signal(),before=JSON.stringify(x.op.setupEvidence);
 for(const timestamp of [x.now-60001,x.now+1]){
  x.f['5m'].lastUpdated=timestamp;
  const r=service('alpha').revalidate(x.op,x.regime,x.f,x.policy,x.now);assert.equal(r.valid,false);assert.equal(JSON.stringify(x.op.setupEvidence),before);
 }
});
