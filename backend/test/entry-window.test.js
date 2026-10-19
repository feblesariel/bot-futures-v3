const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const window=service('entry-window'),s=service('scalping'),fees=service('live-fees'),micro=service('micro-entry');

for(const side of ['LONG','SHORT'])for(const fraction of [0,.33,.5])test(`${side} partial ${fraction}: interval coefficients match actual weighted economics`,()=>{
  const {op,f,p}=x.opportunity('TREND_PULLBACK',side),sign=side==='LONG'?1:-1;
  op.stopPrice=op.entryReference-sign;op.referenceTarget=op.entryReference+sign*4;
  Object.assign(p.strategyPolicies.TREND_PULLBACK,{partialAtR:fraction?.8:0,partialFraction:fraction});
  for(const offset of [-.2,0,.2]){
    const entry=op.entryReference+offset,r=window.evaluate(op,f,p,x.now,{fillPrice:entry});
    const actual=fees.economicViability(op,p,{quantity:3,fillPrice:entry,now:x.now});
    assert.ok(Math.abs(r.grossR-actual.evidence.grossRiskReward)<1e-10);
    assert.ok(Math.abs(r.netR-actual.evidence.expectedNetTargetR)<1e-10);
  }
});
for(const side of ['LONG','SHORT'])test(`${side}: a closed acceptance supplies its own structural invalidation`,()=>{
  const a=require('../test-support/entry-window-fixture').breakout(side),sign=side==='LONG'?1:-1;
  assert.equal(a.detected.detected.some(o=>o.strategy==='BREAKOUT'),false,'the first quote cannot freeze a plan');
  assert.ok(a.original,JSON.stringify(a.detected.outcomes));assert.ok(a.op,'a real closed candle and later price must confirm');
  assert.equal(a.original.id,a.op.id);assert.equal(a.original.stopPrice,a.op.stopPrice);assert.equal(a.original.referenceTarget,a.op.referenceTarget);
  assert.equal(a.op.localSetup.invalidationLevel,side==='LONG'?99.55:100.45);
  assert.equal(a.op.breakoutEvidence.level,side==='LONG'?100.09:99.91);
  assert.equal(a.op.breakoutEvidence.stopSource,'CLOSED_ACCEPTANCE_EXTREME');
  assert.ok((a.op.entryReference-a.op.stopPrice)*sign/a.f['5m'].atr<=2);
  assert.ok(a.op.microEntry.triggerCrossAt>a.candle.closeTime);
  assert.ok(window.evaluate(a.op,a.f,a.policy,a.now).current);
  const oldStop=a.op.breakoutEvidence.level-sign*.2*a.f['5m'].atr;
  const old={...a.op,stopPrice:oldStop,referenceTarget:a.op.entryReference+sign*2.4*Math.abs(a.op.entryReference-oldStop)};
  assert.equal(window.evaluate(old,a.f,a.policy,a.now).nonempty,false);
  assert.equal(a.policy.minRiskReward,1.5);assert.equal(a.policy.maxRiskPerTradePct,1);
});
for(const side of ['LONG','SHORT'])test(`${side}: empty origin plan does not create a phantom Opportunity`,()=>{
  const a=require('../test-support/entry-window-fixture').breakout(side),f=a.f,p=a.policy,engine=new(service('strategies').StrategyEngine)(),sign=side==='LONG'?1:-1;
  // A nearby genuine 15m opposing reference, not a target invented from R.
  f['15m'].structuralReferences=[{side:side==='LONG'?'RESISTANCE':'SUPPORT',price:f['5m'].close+sign*.05,knownAt:x.now-1,tests:2,prominenceAtr:1}];
  const r=s.createSignal(engine,'TESTUSDT',{strategy:'BREAKOUT',direction:side},s.classify(f,p),f,x.market,p,a.now);
  assert.equal(r.opportunity,undefined);assert.equal(r.reason,'ENTRY_PLAN_NO_FEASIBLE_WINDOW');assert.equal(r.entryWindow.nonempty,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: a previously valid thesis survives a temporary empty interval without new levels or TTL`,()=>{
  const {op,f,p}=x.opportunity('TREND_PULLBACK',side),engine=new(service('strategies').StrategyEngine)(),key=op.symbol+':TREND_PULLBACK';
  for(const [name,c]of Object.entries(p.strategyPolicies))c.enabled=name==='TREND_PULLBACK';
  const levels=[op.id,op.timestamp,op.validUntil,op.stopPrice,op.referenceTarget];
  engine.alphaPending=new Map([[key,{since:op.timestamp,raw:op}]]);engine.pullbackTrace.states.set(op.symbol,{...op.setupTrace,direction:side});
  f['5m'].atr=.01;let r=engine.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now);
  assert.equal(r.opportunities.length,0);assert.ok(engine.alphaPending.has(key));assert.ok(r.outcomes.some(o=>o.reason?.includes('ENTRY_WINDOW_EMPTY')));
  f['5m'].atr=1;r=engine.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now+1);
  assert.equal(r.opportunities.length,1);assert.deepEqual([r.opportunities[0].id,op.timestamp,op.validUntil,op.stopPrice,op.referenceTarget],levels);
  f['5m'].close=op.stopPrice-(side==='LONG'?.01:-.01);r=engine.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now+2);
  assert.equal(r.opportunities.length,0);assert.equal(engine.alphaPending.has(key),false);
});
test('selection skips a quality candle whose trigger is outside the window, without an extra wait',()=>{
  const {op,f,p}=x.opportunity('BREAKOUT'),at=x.now+30000;
  const candle=(closeTime,open,close,high,low)=>({openTime:closeTime-60000,closeTime,eventTime:closeTime,receivedAt:closeTime,closed:true,open,close,high,low,volume:30});
  const bad=candle(x.now-60000,100.35,101.65,101.7,100.3),good=candle(x.now,100,100.25,100.3,99.95),prior=candle(x.now-120000,99.8,99.9,99.95,99.7);
  f.microCandles=[prior,bad,good];f['5m'].lastUpdated=at;
  assert.equal(s.microQuality(bad,f,p.strategyPolicies.TREND_PULLBACK,'TREND_PULLBACK').valid,true);
  assert.equal(window.triggerFits(bad,'LONG',window.evaluate(op,f,p,at)),false);
  const state=micro.advance(op,f,p,at);assert.equal(state.candle.closeTime,good.closeTime);assert.equal(state.ready,true);
  assert.equal(state.triggerCrossAt,at);
});
test('valid intervals never manufacture a certificate, freshness or a future trigger',()=>{
  const {op,f,p}=x.opportunity();f.microCandles=[];assert.equal(window.evaluate(op,f,p,x.now).current,true);assert.equal(micro.advance(op,f,p,x.now).ready,false);
  const future=x.certificate(f,x.now+180000);assert.ok(future.closeTime>x.now);assert.equal(micro.advance(op,f,p,x.now).ready,false);
  assert.equal(window.evaluate({...op,timestamp:x.now+1},f,p,x.now).current,false);
  assert.equal(window.evaluate({...op,validUntil:x.now},f,p,x.now).current,false);
});
test('production cannot adopt a sensitivity override or a lower policy economic minimum',()=>{
  const {op,f,p}=x.opportunity();const before=JSON.stringify(p),normal=window.evaluate(op,f,p,x.now),override=window.evaluate(op,f,p,x.now,{analysisNetMinimum:1.25,analysisCostFloor:true,analysisPartial:true});
  assert.deepEqual(normal,override);assert.equal(JSON.stringify(p),before);
  assert.deepEqual(window.evaluate(op,f,{...p,minRiskReward:1.25},x.now),normal,'a legacy geometric field cannot veto V8 W/L');
  const variants=window.sensitivity(op,f,p,x.now);assert.deepEqual(variants.map(v=>v.minimumNetGainLossRatio),[1.5,1.35,1.25]);
  for(const v of variants){assert.equal(v.analysisOnly,true);assert.equal(v.admission,false);assert.equal(v.minimumGrossR,null);}
});
test('unknown cost context is unavailable, not zero spread or fabricated liquidity',()=>{
  const {op,f,p}=x.opportunity();for(const value of [undefined,null,'']){const r=window.evaluate({...op,spreadPct:value},f,p,x.now);assert.equal(r.status,'INCOMPLETE');assert.equal(r.reason,'ENTRY_WINDOW_COST_CONTEXT_MISSING');}
});
for(const side of ['LONG','SHORT'])test(`${side}: a frozen range plan can wait for an admissible price even below 1R now`,()=>{
  const engine=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames('MEAN_REVERSION',side),sign=side==='LONG'?1:-1;
  for(const [name,c]of Object.entries(p.strategyPolicies))c.enabled=name==='MEAN_REVERSION';
  f['5m'].close=100-sign*1.3;f['5m'].rsi=50; Object.assign(p.strategyPolicies.MEAN_REVERSION,{maxRangePositionLong:.4,minRangePositionShort:.6});engine.detectDetailed('WAITUSDT',s.classify(f,p),f,x.market,p,x.now);
  f['5m'].rsi=side==='LONG'?28:72;const r=engine.detectDetailed('WAITUSDT',s.classify(f,p),f,x.market,p,x.now+1);
  assert.equal(r.opportunities.length,0);assert.equal(r.detected.length,1);
  const op=r.detected[0],plan=window.evaluate(op,f,p,x.now+1);
  assert.ok(op.expectedRR<1.5);assert.equal(plan.nonempty,true);assert.equal(plan.current,false);
  assert.equal(op.admissionBlocked,true);assert.equal(op.validUntil,op.timestamp+480000);
  assert.equal(op.referenceTarget,100);assert.ok(engine.alphaPending.has('WAITUSDT:MEAN_REVERSION'));
});

test('higher observed costs narrow the price window without moving levels',()=>{
  const {op,f,p}=x.opportunity(),before=[op.stopPrice,op.referenceTarget,op.timestamp,op.validUntil],base=window.evaluate(op,f,p,x.now);
  const stressed=window.evaluate({...op,spreadPct:.12,quoteVolume:1e6},f,p,x.now);
  assert.ok(stressed.lower>=base.lower);assert.ok(stressed.upper<=base.upper);
  assert.deepEqual([op.stopPrice,op.referenceTarget,op.timestamp,op.validUntil],before);
  assert.ok(stressed.netR<base.netR);
});

test('window diagnostics keep terminal structure distinct from a temporary economic blocker',()=>{
  const funnel=service('opportunity-funnel'),view=service('decision-view');
  assert.equal(funnel.cause('ENTRY_WINDOW_EMPTY'),'economics');
  assert.equal(funnel.cause('ENTRY_WINDOW_TRIGGER_OUTSIDE'),'microConfirmation');
  assert.equal(funnel.cause('SCALP_STOP_INVALIDATED','ENTRY_WINDOW_EMPTY'),'structure');
  assert.equal(funnel.cause('SCALP_TARGET_ALREADY_REACHED','ENTRY_WINDOW_NET_INSUFFICIENT'),'targetReached');
  assert.ok(view);
});
test('retained 75 episodes only support bounded scalar sensitivity, never invented admissions',()=>{
  const r=require('../test-support/entry-plan-analysis.cjs').run();assert.equal(r.episodes,75);assert.equal(r.known,73);assert.equal(r.unknown.length,2);
  assert.equal(r.scenarios[0].economicBoundPass,32);assert.equal(r.scenarios[0].nonemptyIntervals,50);
  assert.equal(r.minimumProductiveNetR,1.5);assert.equal(r.policyChanged,false);assert.equal(r.executions,null);assert.equal(r.pnl,null);
  assert.ok(r.scenarios[1].economicBoundPass>=r.scenarios[0].economicBoundPass);assert.ok(r.scenarios[2].economicBoundPass>=r.scenarios[1].economicBoundPass);
  for(const row of r.rows)for(const v of row.variants){assert.equal(v.admission,false);assert.equal(v.analysisOnly,true);}
});
for(const side of ['LONG','SHORT'])test(`${side}: MR keeps the original armed range when its midpoint cannot finance an entry`,()=>{
  const engine=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames('MEAN_REVERSION',side),selection={strategy:'MEAN_REVERSION',direction:null},l=f['5mClosed'].local;
  Object.assign(l,{rangeLow:99.95,rangeHigh:100.05});f['5m'].close=side==='LONG'?99.97:100.03;f['5m'].atr=.03;f['5m'].atrPct=.03;
  f['5m'].rsi=50;s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,x.now);
  f['5m'].rsi=side==='LONG'?28:72;const r=s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,x.now+1);
  assert.equal(r.reason,'ENTRY_PLAN_NO_FEASIBLE_WINDOW');assert.equal(r.opportunity,undefined);
  const saved=engine.context('RANGEUSDT').candidate;assert.equal(saved.rangeMid,100);const id=saved.candidateId;
  l.rangeHigh=104;const next=s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,x.now+2);
  assert.equal(next.opportunity,undefined);assert.equal(saved.rangeHigh,100.05);assert.equal(saved.candidateId,id);
});
for(const side of ['LONG','SHORT'])test(`${side}: a tiny opposing TP reference rejects construction instead of extending its target`,()=>{
  const engine=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames('TREND_PULLBACK',side),sign=side==='LONG'?1:-1,selection={strategy:'TREND_PULLBACK',direction:side};
  const tick=(offset,elapsed)=>{f['5m'].close=100+sign*offset;return s.createSignal(engine,'PULLBACKUSDT',selection,s.classify(f,p),f,x.market,p,x.now+elapsed);};
  tick(1,0);tick(-.2,30000);f['15m'].structuralReferences=[{side:side==='LONG'?'RESISTANCE':'SUPPORT',price:100+sign*.25,knownAt:x.now-1,tests:2,prominenceAtr:1}];
  x.certificate(f,x.now+180000,side,100+sign*.3);
  const r=tick(.2,150000);assert.equal(r.opportunity,undefined);assert.equal(r.reason,'ENTRY_PLAN_NO_FEASIBLE_WINDOW');assert.equal(r.entryWindow.nonempty,false);
});
