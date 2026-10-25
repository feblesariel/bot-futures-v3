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
for(const name of ['TREND_PULLBACK','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: temporary participation failure preserves identity and resumes after valid recovery`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal(st === 'MEAN_REVERSION' ? 'BREAKOUT' : st, sd),
    before = [b.op.id, b.op.stopPrice, b.op.referenceTarget, b.op.validUntil],
    volume = b.f['5m'].volumeRatio,
    key = b.op.symbol + ':' + b.op.strategy;
  b.f['5m'].volumeRatio = .001;
  assert.equal(b.strategies.detectDetailed(b.op.symbol, b.regime, b.f, b.market, b.policy, b.now + 1).opportunities.length, 0);
  assert.ok(b.strategies.alphaPending.has(key));
  b.f['5m'].volumeRatio = volume;
  const o = b.strategies.detectDetailed(b.op.symbol, b.regime, b.f, b.market, b.policy, b.now + 2).opportunities.find(o => o.strategy === b.op.strategy);
  assert.ok(o);
  assert.deepEqual([o.id, o.stopPrice, o.referenceTarget, o.validUntil], before);
});
for(const side of ['LONG','SHORT'])for(const failure of ['stop','target','identity','ttl','structure','recovery_expiry'])test(`${side} ${failure}: terminal TTL, geometry, identity or structure failure rejects the frozen opportunity`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal(failure === 'structure' || failure === 'recovery_expiry' ? 'TREND_PULLBACK' : 'BREAKOUT', sd);
  let at = b.now;
  if (failure === 'ttl' || failure === 'recovery_expiry') at = b.op.validUntil;else if (failure === 'identity') b.op.setupEvidence.range[sd === 'LONG' ? 'high' : 'low'] += 1;else if (failure === 'target') b.f['5m'].close = b.op.referenceTarget + q;else if (failure === 'structure') b.f['4h'].ema20 = b.f['4h'].ema50;else b.f['5m'].close = b.op.stopPrice - q;
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, at).valid, false);
});
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: restored current episode keeps identity and deadline but cannot use stale features`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const o = v.op,
    record = {
      id: 1,
      status: 'WATCHING',
      symbol: o.symbol,
      strategy: o.strategy,
      direction: o.direction,
      regime: o.regime,
      entryReference: o.entryReference,
      stopPrice: o.stopPrice,
      targetPrice: o.referenceTarget,
      detectedAt: new Date(o.timestamp),
      validUntil: new Date(o.validUntil),
      features: {
        ...o.featuresSnapshot,
        localSetup: o.localSetup,
        setupEvidence: o.setupEvidence,
        exitTargetConstraint: o.exitTargetConstraint
      },
      decisionHistory: {
        activeInstance: o.id
      }
    };
  const r = a.restore(record, v.now);
  assert.ok(r);
  assert.equal(r.id, o.id);
  assert.equal(r.validUntil, o.validUntil);
  v.f['5m'].lastUpdated = v.now - 60001;
  assert.equal(a.revalidate({
    ...r,
    spreadPct: o.spreadPct
  }, v.regime, v.f, v.policy, v.now).valid, false);
});
test('legacy market gap keeps the prior invalidation/reset behavior',()=>{
 const v=pending();delete v.op.localSetup;v.e.suspend(v.op.symbol,x.now+1000);assert.equal(v.e.alphaPending.size,0);
});
for(const code of ['SCALP_GEOMETRY_INVALID','SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON','SCALP_RECOVERY_OR_EXTENSION_INVALID','SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID','SCALP_FEE_ONLY_INSUFFICIENT','SCALP_MICRO_QUALITY_OR_AGE'])test(`admission-only ${code} is transient, but never masks a crossed stop`,()=>{
 const op=x.opportunity().op;assert.equal(life.localTransient([code],op),true);assert.equal(life.localTransient([code,'SCALP_STOP_INVALIDATED'],op),false);
 assert.equal(life.transientReset({evidence:{failures:[{code}]}},op),true);
});
for(const side of ['LONG','SHORT'])test(`${side}: current 5m evidence needs no retired 1m certificate and rejects future proof`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
  v.f.microCandles = [];
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true, 'retired minute cannot be required by the current strategy');
  const bad = structuredClone(v.op);
  bad.setupEvidence.knownAt = v.now + 1;
  assert.equal(a.revalidate(bad, v.regime, v.f, v.policy, v.now).valid, false);
});
for(const side of ['LONG','SHORT'])test(`${side}: future source timestamps reject without altering frozen geometry`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  v.f['5m'].lastUpdated = v.now + 1;
  v.f.microCandles = [{
    closed: true,
    close: 999,
    receivedAt: v.now
  }];
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, false);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
for(const side of ['LONG','SHORT'])test(`${side}: breached stop removes pending identity and cannot resurrect the same episode`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const key = v.op.symbol + ':' + v.op.strategy;
  v.f['5m'].close = v.op.stopPrice - q;
  v.strategies.detectDetailed(v.op.symbol, v.regime, v.f, v.market, v.policy, v.now + 1);
  assert.equal(v.strategies.alphaPending.has(key), false);
  v.f['5m'].close = v.op.entryReference;
  assert.ok(v.strategies.detectDetailed(v.op.symbol, v.regime, v.f, v.market, v.policy, v.now + 2).opportunities.every(o => o.id !== v.op.id));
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
test(`missing causal evidence or breached geometry cannot authorize entry`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  const bad = structuredClone(v.op);
  delete bad.setupEvidence;
  bad.featuresSnapshot = {};
  assert.equal(a.revalidate(bad, v.regime, v.f, v.policy, v.now).valid, false);
  v.f['5m'].close = v.op.stopPrice - q;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, false);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test(`current HTF context accepts aligned and vetoes opposite structure`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
  const bad = structuredClone(v.f);
  Object.assign(bad['4h'], {
    ema20: 100 - q * 4,
    ema50: 100,
    ema20Slope: -q
  });
  assert.equal(a.revalidate(v.op, svc('regime').classify(bad), bad, v.policy, v.now).valid, false);
  assert.equal(v.policy.minRiskReward, 1.2);
});
for(const failure of ['stale','historical','future','open','doji'])test(`closed-after milestone does not revive ${failure} certificate`,()=>{
 const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1);f.microCandles=[c];
 if(failure==='stale')c.receivedAt=x.now-91000;if(failure==='historical'){c.openTime=x.now-240000;c.closeTime=x.now-180000;c.receivedAt=x.now;}
 if(failure==='future')c.closeTime=x.now+60000;if(failure==='open')c.closed=false;if(failure==='doji')c.close=c.open;
 assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
test(`current cost-inclusive floor rejects a tiny plan without moving its stop or target`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const op = {
    ...v.op,
    entryReference: 100,
    stopPrice: 100 - q * .01,
    referenceTarget: 100 + q * .025,
    targetCandidates: [100 + q * .025],
    exitTargetConstraint: {
      price: 100 + q * .025,
      knownAt: 0,
      observedAt: v.now
    },
    spreadPct: .02
  };
  const before = [op.stopPrice, op.referenceTarget];
  for (const mode of ['PAPER', 'LIVE']) {
    const r = svc('live-fees').economicViability(op, v.policy, {
      mode,
      quantity: 10,
      now: v.now
    });
    assert.equal(r.accepted, false);
    assert.ok(/^ECONOMIC_|NET_RISK/.test(r.reason));
  }
  assert.deepEqual([op.stopPrice, op.referenceTarget], before);
});
for(const side of ['LONG','SHORT'])test(`${side}: current structural target remains inside measured range and configured R cap`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('BREAKOUT', sd),
    e = b.op.setupEvidence,
    unit = q * (b.op.entryReference - b.op.stopPrice),
    distance = q * (b.op.referenceTarget - b.op.entryReference);
  assert.ok(distance > 0 && distance <= unit * b.policy.strategyPolicies.BREAKOUT.targetR + 1e-9);
  assert.ok(q * (b.op.referenceTarget - (e.level + q * (e.range.high - e.range.low))) <= 1e-9);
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
for(const side of ['LONG','SHORT'])test(`${side}: causal RSI recovery requires actual configured trail and remains revalidatable`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('MEAN_REVERSION', sd),
    e = b.op.meanReversionEvidence;
  assert.ok(e.actualPullback >= e.requiredTrail);
  assert.ok(e.enteredAt <= e.signalAt);
  const before = structuredClone(b.op.setupEvidence.range);
  b.f['5m'].rsi = sd === 'LONG' ? e.extremeRsi - 1 : e.extremeRsi + 1;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /RSI_RECOVERY_LOST/);
  assert.deepEqual(b.op.setupEvidence.range, before);
});
