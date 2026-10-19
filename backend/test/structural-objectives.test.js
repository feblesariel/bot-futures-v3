const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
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
for(const side of ['LONG','SHORT'])test(`${side}: the builder rejects a first obstacle with no feasible net entry instead of inventing a target`,()=>{
 const mature=require('../test-support/entry-window-fixture').breakout(side),f=mature.f,p=mature.policy,sign=side==='LONG'?1:-1,engine=new(service('strategies').StrategyEngine)();
 f['5mClosed'].structuralReferences=[reference(sign>0?'RESISTANCE':'SUPPORT',f['5m'].close+sign*.02)];
 const r=s.createSignal(engine,'TESTUSDT',{strategy:'BREAKOUT',direction:side},s.classify(f,p),f,x.market,p,mature.now);
 assert.equal(r.opportunity,undefined);assert.equal(r.reason,'ENTRY_PLAN_NO_FEASIBLE_WINDOW');
 assert.equal(p.minRiskReward,1.5);
});
for(const side of ['LONG','SHORT'])for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION'])test(`${strategy} ${side}: production construction freezes the nearer structural objective and original range`,()=>{
 const f=x.frames(strategy,side),p=x.policy(),engine=new(service('strategies').StrategyEngine)(),sign=side==='LONG'?1:-1,symbol='STRUCTUREUSDT';
 let target=f['5m'].close+sign*(strategy==='MEAN_REVERSION'?1.3:1.0);
 f['5mClosed'].structuralReferences=[reference(sign>0?'RESISTANCE':'SUPPORT',target)];
 if(strategy==='TREND_PULLBACK'){
  Object.assign(f['5mClosed'].local,{impulseLongAtr:3,impulseShortAtr:3});
  x.certificate(f,at,side);
  const event={at:at-60000},trace={stage:'RECOVERY_CONFIRMED',pullbackStartedAt:at-120000,maxPullbackDepth:1.2,localHighLowBeforePullback:f['5m'].close+sign*.6,priorImpulseTarget:f['5m'].close+sign*3,priorImpulseKnownAt:at-300000,priceRecoveryEvent:event};
  engine.pullbackTrace.states.set(symbol,{scalpDepth:1.2,alphaRecoveryEvent:event});engine.pullbackTrace.observe=()=>({...trace});
 }else{
  f['5m'].rsi=50;s.createSignal(engine,symbol,{strategy,direction:side},s.classify(f,p),f,x.market,p,at-1);f['5m'].rsi=side==='LONG'?34:66;
 }
 const r=s.createSignal(engine,symbol,{strategy,direction:side},s.classify(f,p),f,x.market,p,at);
 assert.ok(r.opportunity,r.reason);assert.equal(r.opportunity.referenceTarget,target);assert.equal(r.opportunity.localSetup.structuralObjective.capped,true);
 if(strategy==='MEAN_REVERSION')assert.equal(r.opportunity.meanReversionEvidence.rangeMid,100);
 assert.equal(r.opportunity.validUntil,at+8*60000);
});
for(const side of ['LONG','SHORT'])test(`${side}: material loss of original recovery is terminal despite an intact broader stop; noise is allowed`,()=>{
 const {op,f,p}=x.opportunity('TREND_PULLBACK',side),sign=side==='LONG'?1:-1;
 Object.assign(op.localSetup,{atr5m:1,stopBufferAtr:.2});op.setupTrace.pullbackExtreme=op.entryReference-sign*.05;
 f.microCandles=[];
 op.stopPrice=op.entryReference-sign*1;const frozen=JSON.stringify({sl:op.stopPrice,tp:op.referenceTarget,ttl:op.validUntil,id:op.id});
 const check=()=>s.checks(op,s.classify(f,p),f,p,at,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,at));
 f['5m'].close=op.setupTrace.pullbackExtreme-sign*.01;assert.ok(!check().reasons.includes('PULLBACK_RECOVERY_INVALIDATED'));
 f['5m'].close=op.setupTrace.pullbackExtreme-sign*.21;assert.ok((f['5m'].close-op.stopPrice)*sign>0);
 assert.deepEqual(check().reasons,['PULLBACK_RECOVERY_INVALIDATED']);assert.equal(service('opportunity-lifecycle').localTransient(check().reasons,op),false);
 assert.equal(JSON.stringify({sl:op.stopPrice,tp:op.referenceTarget,ttl:op.validUntil,id:op.id}),frozen);
 const restored=JSON.parse(JSON.stringify(op));assert.deepEqual(refs.recoveryBoundary(restored),refs.recoveryBoundary(op));
});
for(const side of ['LONG','SHORT'])test(`${side}: an observed post-creation recovery breach stays invalid after price recovers`,()=>{
 const {op,f,p}=x.opportunity('TREND_PULLBACK',side),sign=side==='LONG'?1:-1;
 Object.assign(op.localSetup,{atr5m:1,stopBufferAtr:.2});op.setupTrace.pullbackExtreme=op.entryReference-sign*.1;op.stopPrice=op.entryReference-sign*1;
 const c=f.microCandles.at(-1);f.microCandles=[c];c[sign>0?'low':'high']=op.entryReference-sign*.5;
 assert.deepEqual(s.checks(op,s.classify(f,p),f,p,at,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,at)).reasons,['PULLBACK_RECOVERY_INVALIDATED']);
 c.openTime=op.timestamp-60000;assert.ok(!s.checks(op,s.classify(f,p),f,p,at,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,at)).reasons.includes('PULLBACK_RECOVERY_INVALIDATED'));
});
test('a new significant obstacle blocks admission without moving an existing target or TTL',()=>{
 const {op,f,p}=x.opportunity('BREAKOUT');
 f['5mClosed'].structuralReferences=[reference('RESISTANCE',op.entryReference+.1)];
 const before=JSON.stringify(op);
 const r=s.checks(op,s.classify(f,p),f,p,at,alpha.triggerVolume(f,p.strategyPolicies.BREAKOUT,at));
 assert.ok(r.reasons.includes('STRUCTURAL_TARGET_OBSTRUCTED'));assert.equal(service('opportunity-lifecycle').localTransient(r.reasons,op),true);assert.equal(JSON.stringify(op),before);
});
test('net gain/net stop loss and equilibrium probability are the single cost-inclusive admission criterion',()=>{
 for(const side of ['LONG','SHORT']){
  const {op,p}=x.opportunity('TREND_PULLBACK',side),api=service('live-fees'),r=api.economicViability(op,p,{quantity:3,fillPrice:op.entryReference}),e=r.evidence,n=e.netOutcomes;
  assert.equal(e.minRiskReward,1.5);assert.ok(n.estimatedNetStopLossUsd>e.initialRiskUsd);assert.equal(n.estimatedNetTargetGainUsd,e.expectedNetTargetProfitUsd);
  assert.ok(Math.abs(n.netGainLossRatio-e.expectedNetTargetR/(-e.exitPlan.stopScenarioNetR))<1e-10);
  assert.ok(Math.abs(n.breakEvenWinRatePct-100/(1+n.netGainLossRatio))<1e-10);assert.equal(e.admissionCriterion.kind,'NET_GAIN_LOSS');
  for(const stress of n.sensitivity){assert.ok(stress.estimatedNetTargetGainUsd<n.estimatedNetTargetGainUsd);assert.ok(stress.estimatedNetStopLossUsd>n.estimatedNetStopLossUsd);assert.ok(stress.breakEvenWinRatePct>n.breakEvenWinRatePct);}
  const partial=structuredClone(p);Object.assign(partial.strategyPolicies.TREND_PULLBACK,{partialAtR:.8,partialFraction:.33});
  assert.ok(api.economicViability(op,partial,{quantity:3,fillPrice:op.entryReference}).evidence.netOutcomes.estimatedNetTargetGainUsd<n.estimatedNetTargetGainUsd);
 }
});
test('new thesis/path checks stop the actual PAPER admission before depth or exposure',async t=>{
 const a=require('../test-support/entry-window-fixture').breakout();t.mock.method(Date,'now',()=>a.now);
 const {Session}=require('../test-support/public-market-validation.cjs'),session=new Session({execute:true,getDepth:()=>assert.fail('no depth needed for a rejected thesis')});
 session.strategies=a.strategies;session.engine.strategies=a.strategies;
 a.f['5mClosed'].structuralReferences=[reference('RESISTANCE',100.13,a.now-1)];
 await session.point({symbol:'TESTUSDT',at:a.now,bar:{close:100.12},book:{bid:100.1199,ask:100.1201,at:a.now}},a.f);
 assert.equal(session.positions.length,0);assert.equal(session.orders.length,0);assert.equal(session.fills.length,0);
});
test('a stale or future quote cannot prove a new recovery invalidation',()=>{
 const {op,f,p}=x.opportunity();f.microCandles=[];Object.assign(op.localSetup,{atr5m:1,stopBufferAtr:.2});op.setupTrace.pullbackExtreme=100.4;op.stopPrice=99;
 f['5m'].close=100.1;
 for(const timestamp of [at-60001,at+1]){f['5m'].lastUpdated=timestamp;const r=s.checks(op,s.classify(f,p),f,p,at,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,at));assert.ok(r.reasons.includes('SCALP_CONTEXT_STALE'));assert.ok(!r.reasons.includes('PULLBACK_RECOVERY_INVALIDATED'));}
});
test('price-path research excludes the signal minute and reports ambiguous sequencing without inventing a fill',()=>{
 const study=require('../test-support/exit-scenario-study.cjs'),op={direction:'LONG',entryReference:100,stopPrice:99,referenceTarget:102};
 const bars=[{openTime:at-60000,low:90,high:110},{openTime:at,low:98.5,high:102.5}];
 const p=study.pathObservation(op,bars,at,10);assert.equal(p.first,'AMBIGUOUS_SAME_MINUTE');assert.equal(p.executions,null);assert.equal(p.netPnl,null);
 const r=study.referenceResponse(reference('RESISTANCE',101),[{openTime:at,low:90,high:110},{openTime:at+60000,low:99,high:103}],at,1,'LONG');assert.equal(r.status,'AMBIGUOUS_MINUTE');
});
