const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers'),x=require('../test-support/scalping-fixture');
const scalp=service('scalping'),alpha=service('alpha'),micro=service('micro-entry'),life=service('opportunity-lifecycle');
function pending(strategy='BREAKOUT',side='LONG'){
 const v=x.opportunity(strategy,side),e=new(service('strategies').StrategyEngine)();
 for(const [name,c] of Object.entries(v.p.strategyPolicies))c.enabled=name===strategy;
 Object.assign(v.op,{timestamp:x.now,createdAt:new Date(x.now).toISOString(),validUntil:x.now+480000});
 if(v.op.setupTrace){Object.assign(v.op.setupTrace,{recoveryEventAt:x.now-1500,pullbackStartedAt:x.now-121500});e.pullbackTrace.states.set(v.op.symbol,{...v.op.setupTrace,direction:side});}
 if(v.op.meanReversionEvidence){Object.assign(v.op.meanReversionEvidence,{at:x.now-1500,enteredAt:x.now-30000,candidateId:'test-candidate'});Object.assign(e.context(v.op.symbol),{status:'EXTREME_ARMED',candidate:{...v.op.meanReversionEvidence,direction:side,extremeValue:side==='LONG'?28:72,extremeUpdatedAt:x.now-1500}});}
 v.f.microCandles=[];v.op.microEntry=micro.advance(v.op,v.f,v.p,x.now);v.op.confirmation={mode:'CLOSED_1M_STRUCTURE',conditionValidSince:x.now,confirmationAt:null};
 e.alphaPending=new Map([[`${v.op.symbol}:${strategy}`,{since:x.now,raw:v.op}]]);
 const tick=at=>{v.f['5m'].lastUpdated=at;v.f['15m'].lastUpdated=at;return e.detectDetailed(v.op.symbol,scalp.classify(v.f,v.p),v.f,x.market,v.p,at);};
 return {...v,e,tick};
}
for(const name of ['TREND_PULLBACK','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: temporary price failure survives a minute, then real closed certificate and all financial gates`,()=>{
 const v=pending(name,side),initial={id:v.op.id,created:v.op.createdAt,ttl:v.op.validUntil,stop:v.op.stopPrice,target:v.op.referenceTarget},sign=side==='LONG'?1:-1,entry=v.op.entryReference;
 // A genuinely supported new-default target, before the episode is tested.
 v.op.referenceTarget=entry+sign*2.25*Math.abs(entry-v.op.stopPrice);v.op.targetCandidates=[v.op.referenceTarget];initial.target=v.op.referenceTarget;
 v.f['5m'].close=(v.op.referenceTarget+1.2*v.op.stopPrice)/2.2;
 const blocked=v.tick(x.now+3000);assert.equal(blocked.opportunities.length,0);assert.equal(blocked.outcomes.find(o=>o.strategy===name).status,'WATCHING');
 assert.equal(v.e.alphaPending.get(`${v.op.symbol}:${name}`).raw.id,initial.id);
 v.f['5m'].close=entry;const candle=x.certificate(v.f,x.now+125000,side); // opens +5s, closes +65s
 const confirmed=v.tick(x.now+66000).opportunities.find(o=>o.strategy===name);assert.ok(confirmed);
 assert.ok(candle.closeTime<confirmed.microEntry.triggerCrossAt);assert.equal(confirmed.microEntry.ready,true);
 assert.deepEqual({id:confirmed.id,created:confirmed.createdAt,ttl:confirmed.validUntil,stop:confirmed.stopPrice,target:confirmed.referenceTarget},initial);
 for(const mode of ['PAPER','LIVE']){
  const checked=alpha.revalidate(confirmed,scalp.classify(v.f,v.p),v.f,v.p,x.now+66001);assert.equal(checked.valid,true,checked.reason);
  const op={...checked.opportunity,score:75},plan=new(service('portfolio').PortfolioRiskEngine)().plan(op,v.p,x.portfolio(),[],new Map(),{...x.exchange,mode},x.now+66001);assert.equal(plan.accepted,true,plan.reason);
  const economic=service('live-fees').economicViability(op,v.p,{mode,quantity:plan.quantity,now:x.now+66001});assert.equal(economic.accepted,true,economic.reason);
  assert.ok(plan.riskUsd<=3);assert.ok(economic.evidence.expectedNetTargetR>=1.5);
 }
 assert.equal(sign*(confirmed.entryReference-confirmed.stopPrice)>0,true);
});
for(const side of ['LONG','SHORT'])for(const failure of ['stop','target','identity','ttl','structure','recovery_expiry'])test(`${side} definitive ${failure} removes pending immediately`,()=>{
 const name=['structure','recovery_expiry'].includes(failure)?'TREND_PULLBACK':'BREAKOUT',v=pending(name,side),sign=side==='LONG'?1:-1;
 let at=x.now+3000;
 if(failure==='stop')v.f['5m'].close=v.op.stopPrice-sign*.01;
 if(failure==='target')v.f['5m'].close=v.op.referenceTarget+sign*.01;
 if(failure==='identity')v.op.breakoutEvidence.level+=.01;
 if(failure==='ttl')at=v.op.validUntil;
 if(failure==='structure'){v.f['5mClosed'].local.higherLow=side==='SHORT';v.f['5mClosed'].local.lowerHigh=side==='LONG';}
 if(failure==='recovery_expiry')at=v.op.setupTrace.recoveryEventAt+v.p.strategyPolicies.TREND_PULLBACK.recoveryFreshnessMinutes*60000+1;
 const r=v.tick(at);assert.equal(r.opportunities.length,0);assert.equal(v.e.alphaPending.has(`${v.op.symbol}:${name}`),false);
});
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: market gap suspends certificate, not original episode or RSI clock`,()=>{
 const v=pending(name,side),ttl=v.op.validUntil,clock=v.op.meanReversionEvidence?.enteredAt;
 v.e.suspend(v.op.symbol,x.now+1000);const raw=v.e.alphaPending.get(`${v.op.symbol}:${name}`).raw;
 assert.equal(raw.id,v.op.id);assert.equal(raw.validUntil,ttl);assert.equal(raw.microEntry.rearmAt,x.now+1000);assert.equal(raw.microEntry.candle,undefined);assert.equal(raw.signalStage,'DETECTED');
 if(clock)assert.equal(v.e.context(v.op.symbol).candidate.enteredAt,clock);
 const again=v.tick(x.now+2000);assert.equal(again.opportunities.length,0);
 v.e.suspend(undefined,ttl);assert.equal(v.e.alphaPending.size,0);
});
test('legacy market gap keeps the prior invalidation/reset behavior',()=>{
 const v=pending();delete v.op.localSetup;v.e.suspend(v.op.symbol,x.now+1000);assert.equal(v.e.alphaPending.size,0);
});
for(const code of ['SCALP_GEOMETRY_INVALID','SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON','SCALP_RECOVERY_OR_EXTENSION_INVALID','SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID','SCALP_FEE_ONLY_INSUFFICIENT','SCALP_MICRO_QUALITY_OR_AGE'])test(`admission-only ${code} is transient, but never masks a crossed stop`,()=>{
 const op=x.opportunity().op;assert.equal(life.localTransient([code],op),true);assert.equal(life.localTransient([code,'SCALP_STOP_INVALIDATED'],op),false);
 assert.equal(life.transientReset({evidence:{failures:[{code}]}},op),true);
});
for(const side of ['LONG','SHORT'])test(`${side}: candle may open before the causal milestone, must close after it and cross later`,()=>{
 const {op,f,p}=x.opportunity('TREND_PULLBACK',side),c=f.microCandles.at(-1);op.setupTrace.recoveryEventAt=c.openTime+30000;
 const state=micro.advance(op,f,p,x.now);assert.equal(state.ready,true);assert.equal(state.certificateBoundary,'CLOSE_AFTER_CAUSAL_MILESTONE');
 op.microEntry=state;assert.equal(micro.validate(op,f,p,x.now).valid,true);
 op.setupTrace.recoveryEventAt=c.closeTime;delete op.microEntry;assert.equal(micro.advance(op,f,p,x.now).ready,false);
 op.setupTrace.recoveryEventAt=c.openTime+30000;c.receivedAt=c.eventTime=c.closeTime;delete op.microEntry;assert.equal(micro.advance(op,f,p,c.closeTime).ready,false);
 op.microEntry=micro.advance(op,f,p,c.closeTime);f['5m'].lastUpdated=c.closeTime+1;op.microEntry=micro.advance(op,f,p,c.closeTime+1);assert.equal(op.microEntry.ready,true);assert.equal(micro.validate(op,f,p,c.closeTime+1).valid,true);
});
for(const side of ['LONG','SHORT'])test(`${side}: a price observed before the close cannot fabricate a later trigger timestamp`,()=>{
 const {op,f,p}=x.opportunity('TREND_PULLBACK',side),c=f.microCandles.at(-1);f['5m'].lastUpdated=c.closeTime-1;
 assert.equal(micro.advance(op,f,p,x.now).ready,false);f['5m'].lastUpdated=x.now;op.microEntry=micro.advance(op,f,p,x.now);assert.equal(op.microEntry.ready,true);assert.equal(op.microEntry.triggerCrossAt,x.now);
 f['5m'].lastUpdated=c.closeTime;assert.equal(micro.validate(op,f,p,x.now).valid,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: an observed post-creation wick through the original stop ends the episode despite price recovery`,()=>{
 const v=pending(),sign=side==='LONG'?1:-1;
 // Use a fresh side-specific episode; no pre-creation wick is attributed to it.
 const q=pending('BREAKOUT',side),c=x.certificate(q.f,x.now+125000,side);if(sign>0)c.low=q.op.stopPrice-.01;else c.high=q.op.stopPrice+.01;
 const r=q.tick(x.now+66000);assert.equal(r.opportunities.length,0);assert.equal(q.e.alphaPending.size,0);assert.match(r.outcomes.find(o=>o.strategy==='BREAKOUT').reason,/SCALP_STOP_INVALIDATED/);
 const earlier=x.certificate(v.f,x.now,'LONG');earlier.low=v.op.stopPrice-.01;assert.equal(v.tick(x.now+1000).outcomes.find(o=>o.strategy==='BREAKOUT').reason.includes('SCALP_STOP_INVALIDATED'),false);
});
test('restart rearm remains strict, keeps original TTL and never infers a downtime trigger',()=>{
 const {op,f,p}=x.opportunity(),record={id:4,symbol:op.symbol,strategy:op.strategy,direction:op.direction,regime:op.regime,detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),entryReference:op.entryReference,stopPrice:op.stopPrice,invalidationPrice:op.stopPrice,targetPrice:op.referenceTarget,features:{...op.featuresSnapshot,setupTrace:op.setupTrace,microEntry:micro.advance(op,f,p,x.now)},decisionHistory:{activeInstance:op.id}};
 const restored=micro.restore(record,x.now);assert.equal(restored.validUntil,op.validUntil);assert.equal(restored.id,op.id);assert.equal(restored.stopPrice,op.stopPrice);assert.equal(restored.microEntry.candle,undefined);
 const during=x.certificate(f,x.now+120000);during.openTime=x.now-10000;during.closeTime=x.now+50000;during.eventTime=during.receivedAt=during.closeTime;
 assert.equal(micro.advance(restored,f,p,x.now+50001).ready,false);
 assert.equal(micro.restore(record,op.validUntil),null);
});
test('a newer structural milestone cannot be backdated to the earlier recovery',()=>{
 const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1);op.setupTrace.recoveryEventAt=c.openTime-1000;op.localSetup.structureClosedAt=c.closeTime+1;
 assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
test('missing context holds the frozen thesis, but cannot conceal a crossed original stop',()=>{
 const v=pending('TREND_PULLBACK');delete v.f['5mClosed'].local;
 const waiting=v.tick(x.now+1000);assert.equal(waiting.opportunities.length,0);assert.equal(v.e.alphaPending.size,1);
 v.f['5m'].close=v.op.stopPrice-.01;v.tick(x.now+2000);assert.equal(v.e.alphaPending.size,0);
});
test('a queued Breakout in temporary UNCERTAIN is blocked, not structurally terminal',()=>{
 const v=pending(),Engine=service('engine'),e=Object.create(Engine.prototype);
 Object.assign(v.f['5mClosed'],{ema20:100,ema50:100,ema20Slope:0});v.f['5m'].close=100.15;
 Object.assign(e,{market:{fresh:()=>true,timeframeFresh:()=>true,features:()=>v.f,books:new Map()},features:new Map(),universe:new Map([[v.op.symbol,{eligible:true,spreadPct:.01,funding:0}]]),strategies:v.e});
 const actualNow=Date.now;Date.now=()=>x.now;
 try{const r=e.validateOpportunity(v.op,v.p,'LIVE');assert.equal(r.valid,false);assert.equal(r.reason,'SCALP_REGIME_UNCERTAIN');assert.equal(r.status,'REJECTED_SETUP_NO_LONGER_VALID');}finally{Date.now=actualNow;}
});
for(const failure of ['stale','historical','future','open','doji'])test(`closed-after milestone does not revive ${failure} certificate`,()=>{
 const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1);f.microCandles=[c];
 if(failure==='stale')c.receivedAt=x.now-91000;if(failure==='historical'){c.openTime=x.now-240000;c.closeTime=x.now-180000;c.receivedAt=x.now;}
 if(failure==='future')c.closeTime=x.now+60000;if(failure==='open')c.closed=false;if(failure==='doji')c.close=c.open;
 assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
test('fee-only diagnostic is quantity free, never approves, agrees with the full fee lower bound and rejects before confirmation',()=>{
 const v=pending(),entry=v.op.entryReference;v.op.stopPrice=entry-.05;v.op.referenceTarget=entry+.1;v.op.targetCandidates=[v.op.referenceTarget];
 const r=v.tick(x.now+1000),d=r.detected[0].featuresSnapshot.viabilityEvidence.earlyEconomics;
 assert.equal(d.status,'NET_OUTCOME_INSUFFICIENT_AT_REFERENCE');assert.equal(d.admission,false);assert.ok(d.netGainLossRatio<1.25);assert.equal(r.opportunities.length,0);
 assert.equal(v.op.stopPrice,entry-.05);assert.equal(v.op.referenceTarget,entry+.1);
 const full=service('live-fees').economicViability(v.op,v.p,{quantity:7});assert.ok(full.evidence.netOutcomes.netGainLossRatio<=d.netGainLossRatio);
});
for(const side of ['LONG','SHORT'])test(`${side}: mature target stays inside prior structure and 5 ATR, explicit target unchanged`,()=>{
 const mature=require('../test-support/entry-window-fixture').breakout(side),p=mature.policy,f=mature.f,now=mature.now,e=new(service('strategies').StrategyEngine)(),regime=scalp.classify(f,p),selected={strategy:'BREAKOUT',direction:side};
 const op=scalp.createSignal(e,'TESTUSDT',selected,regime,f,x.market,p,now).opportunity,sign=side==='LONG'?1:-1;
 assert.ok(op.expectedRR<=2.400000001);assert.ok(op.expectedRR>=1.5);assert.ok((op.referenceTarget-op.entryReference)*sign<=5*f['5m'].atr);
 assert.ok((op.referenceTarget-(op.breakoutEvidence.level+sign*(op.localSetup.rangeHigh-op.localSetup.rangeLow)))*sign<=0);
 const saved=service('policy').mergePolicy({...p,strategyPolicies:{...p.strategyPolicies,BREAKOUT:{...p.strategyPolicies.BREAKOUT,targetR:2}}});
 assert.equal(saved.strategyPolicies.BREAKOUT.targetR,2);assert.equal(scalp.createSignal(new(service('strategies').StrategyEngine)(),'TESTUSDT',selected,regime,f,x.market,saved,now).opportunity.expectedRR<2.00000001,true);
});
test('transient persistence holds WATCHING, same instance, original levels and TTL; a terminal row cannot resurrect',async t=>{
 t.mock.method(Date,'now',()=>x.now);const v=pending(),r=row({id:44,status:'WATCHING',validUntil:new Date(v.op.validUntil),features:{},decisionHistory:{activeInstance:v.op.id,lifecycle:[]}}),e=Object.create(service('engine').prototype);
 resetModels({Opportunity:{findByPk:async()=>r}});e.strategies=v.e;e.opportunities=new Map([[v.op.id,v.op]]);v.op.dbId=44;
 for(const status of ['NET_RISK_REWARD_INSUFFICIENT','REJECTED_EXECUTION_LIQUIDITY','REJECTED_STALE'])await e.rejectOpportunity(v.op,status,status);
 assert.equal(v.op.nextAdmissionAt,x.now+3000);
 assert.equal(r.status,'WATCHING');assert.equal(r.decisionHistory.terminal,undefined);assert.equal(v.e.alphaPending.values().next().value.raw.id,v.op.id);assert.equal(r.validUntil.getTime(),v.op.validUntil);
 await e.finalizeOpportunity(v.op,'INVALIDATED',{},null,'SCALP_STOP_INVALIDATED');assert.equal(r.status,'INVALIDATED');
 await e.rejectOpportunity(v.op,'NET_RISK_REWARD_INSUFFICIENT','later');assert.equal(r.status,'INVALIDATED');
});
test('blocked admission retries do not read positions, accounting or submit orders until retry time',async t=>{
 t.mock.method(Date,'now',()=>x.now);const v=pending(),e=Object.create(service('engine').prototype);
 Object.assign(v.op,{nextAdmissionAt:x.now+3000});Object.assign(e,{config:async()=>row.configuration({state:'RUNNING',mode:'PAPER',policy:v.p}),market:{lock:false},opportunities:new Map([[v.op.id,v.op]]),policy:()=>v.p,validatePolicy:()=>{},learningStatistics:async()=>{}});
 resetModels({});await e.decide();assert.equal(e.opportunities.size,0);assert.equal(e.decisionBusy,false);assert.equal(v.op.validUntil,x.now+480000);
});
test('PK persistence never shifts original technical levels or TTL and uses MAX without JSON sort',async t=>{
 t.mock.method(Date,'now',()=>x.now);const v=pending(),queries=[],record=row({id:9,mode:'LIVE',symbol:v.op.symbol,strategy:v.op.strategy,direction:v.op.direction,regime:v.op.regime,status:'WATCHING',detectedAt:new Date(v.op.timestamp),validUntil:new Date(v.op.validUntil),stopPrice:v.op.stopPrice,invalidationPrice:v.op.stopPrice,targetPrice:v.op.referenceTarget,decisionHistory:{activeInstance:v.op.id,accountingPeriod:{generation:1},episode:{structure:life.episodeStructure(v.op)},lifecycle:[]},features:{},async reload(){return this;}});
 resetModels({Opportunity:{max:async(field,q)=>{queries.push(q);return 9;},findByPk:async()=>record}});
 const e=Object.create(service('engine').prototype),bot={mode:'LIVE',settlementAsset:'USDT',accountingPeriod:{generation:1,startedAt:null}};Object.assign(e,{measurementContext:async()=>bot,policy:()=>v.p});
 const original={stop:record.stopPrice,target:record.targetPrice,ttl:v.op.validUntil};v.op.stopPrice-=.01;v.op.referenceTarget+=.1;v.op.targetCandidates=[v.op.referenceTarget];
 await e.persistOpportunityEpisode(v.op,'WATCHING',bot);assert.equal(record.stopPrice,original.stop);assert.equal(record.targetPrice,original.target);assert.equal(v.op.referenceTarget,original.target);assert.equal(v.op.stopPrice,original.stop);assert.equal(v.op.validUntil,original.ttl);assert.equal(record.decisionHistory.activeInstance,v.op.id);
 assert.equal(queries.length,1);assert.equal(queries[0].order,undefined);
});
test('deferred timeline and MR diagnostics are bounded and do not write on repeated ticks',async()=>{
 let h={};for(let i=0;i<200;i++)h=life.appendLifecycle(h,[{key:String(i),instance:'same',type:'ADMISSION_DEFERRED'}]);assert.equal(h.lifecycle.length,16);
 const events=[],e=Object.create(service('engine').prototype);e.events={add:async(...args)=>events.push(args)};
 const p=x.policy(),outcome={strategy:'MEAN_REVERSION',reason:'SCALP_INVALID_GEOMETRY',strategyState:{status:'EXTREME_ARMED',candidateId:'c',grossRR:.8}};
 for(let i=0;i<100;i++)await e.strategyTransitions('TESTUSDT',[outcome],p);assert.equal(events.length,1);assert.equal(events[0][0],'MR_CANDIDATE_DIAGNOSTIC');assert.equal(events[0][3].grossRR,.8);
 e.events.add=async()=>{throw Error('optional telemetry unavailable');};await e.strategyTransitions('OTHERUSDT',[outcome],p);
});
test('slow optional MR telemetry has two in-flight slots and never blocks the detector caller',async()=>{
 const waiting=[],e=Object.create(service('engine').prototype);e.events={add:()=>new Promise(resolve=>waiting.push(resolve))};
 const p=x.policy(),outcome={strategy:'MEAN_REVERSION',reason:'SCALP_INVALID_GEOMETRY',strategyState:{status:'EXTREME_ARMED',candidateId:'c'}};
 for(let i=0;i<30;i++)await e.strategyTransitions('S'+i,[outcome],p);
 assert.equal(waiting.length,2);assert.equal(e.rsiDiagnosticPending.size,2);waiting.forEach(resolve=>resolve());await Promise.all([...e.rsiDiagnosticPending]);assert.equal(e.rsiDiagnosticPending.size,0);
});
for(const side of ['LONG','SHORT'])test(`MR ${side}: pre-op geometry reports candidate and real prices without changing RSI requirements`,()=>{
 const p=x.policy(),f=x.frames('MEAN_REVERSION',side),e=new(service('strategies').StrategyEngine)(),selected={strategy:'MEAN_REVERSION',direction:null};
 f['5m'].rsi=50;scalp.createSignal(e,'TESTUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now);
 // Current price cannot produce >1R, but a better price within the original
 // range can. Construction must report WATCHING, never approve admission.
 f['5m'].close=side==='LONG'?98.75:101.25;f['5m'].rsi=side==='LONG'?28:72;
 const r=scalp.createSignal(e,'TESTUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now+1000);
 assert.ok(r.opportunity);assert.equal(r.opportunity.featuresSnapshot.entryWindow.nonempty,true);assert.equal(r.opportunity.featuresSnapshot.entryWindow.current,false);assert.ok(r.strategyState.candidateId);assert.ok(r.strategyState.entryWindow.grossR<1.5);assert.equal(e.context('TESTUSDT').status,'EXTREME_ARMED');
 assert.equal(p.strategyPolicies.MEAN_REVERSION.overbought,58);assert.equal(p.strategyPolicies.MEAN_REVERSION.oversold,42);
});
