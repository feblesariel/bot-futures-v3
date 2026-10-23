const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const fees=service('live-fees'),window=service('entry-window'),micro=service('micro-entry'),setup=service('scalping');

test('one current revision requires explicit adoption; merge cannot upgrade V7 and snapshots remain unchanged',()=>{
  const saved=x.policy();delete saved.strategyRevision;const original=JSON.stringify(saved),u=service('strategy-policy-update');
  assert.equal(u.readiness(service('policy').mergePolicy(saved)).ready,false);
  const updated=u.updatedPolicy(saved);assert.equal(updated.strategyRevision,fees.REVISION);assert.equal(u.readiness(updated).ready,true);
  assert.equal(JSON.stringify(saved),original);
  for(const key of service('risk-profiles').controlledFields)assert.equal(updated[key],saved[key]);
  assert.equal(updated.allocatedCapital,300);assert.equal(updated.marginReservePct,undefined);assert.equal(updated.positionMarginTargetPct,undefined);
  assert.equal(service('policy-context').fields.strategyRevision.editable,false);
  assert.notEqual(updated.policyFingerprint,service('policy').mergePolicy(saved).policyFingerprint);
  const contract=service('algorithm-contract'),fingerprint=service('policy').policyFingerprint;
  assert.equal(contract.netOutcomeMinimums,fees.netMinimums);assert.ok(Object.isFrozen(fees.netMinimums));
  assert.notEqual(fingerprint(updated,contract),fingerprint(updated,{...contract,netOutcomeMinimums:{...fees.netMinimums,TREND_PULLBACK:1.26}}),'the actual economic minima are part of the cohort fingerprint');
});

for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){
  test(`${strategy} ${side}: net gain/loss replaces both former 1.5R vetoes`,()=>{
    const p=x.policy(),sign=side==='LONG'?1:-1,r=strategy==='MEAN_REVERSION'?1.53:strategy==='BREAKOUT'?1.63:1.60;
    const op={strategy,direction:side,entryReference:100,stopPrice:100-sign,referenceTarget:100+sign*r,spreadPct:0,quoteVolume:1e9,volatility:0};
    const result=fees.economicViability(op,p,{fillPrice:100});assert.equal(result.accepted,true,JSON.stringify(result.evidence.netOutcomes));
    assert.ok(result.evidence.expectedNetTargetR<1.5);assert.ok(result.evidence.netOutcomes.netGainLossRatio>=fees.netMinimums[strategy]);
    const old={...p};delete old.strategyRevision;assert.equal(fees.economicViability(op,old,{fillPrice:100}).accepted,false);
    assert.equal(p.minRiskReward,1.5,'legacy audit field is not silently changed');
  });
  test(`${strategy} ${side}: one affordable plan cannot authorize a stale certificate, liquidity or Risk`,()=>{
    const {op,f,p}=x.opportunity(strategy,side),w=window.evaluate(op,f,p,x.now);
    assert.equal(w.current,true,JSON.stringify(w));assert.equal(w.admission,false);
    f.microCandles=[];assert.equal(micro.advance(op,f,p,x.now).ready,false);
    const expired=window.evaluate({...op,validUntil:x.now},f,p,x.now);assert.equal(expired.current,false);
    assert.equal(op.stopPrice,op.invalidationPrice);assert.equal(p.maxRiskPerTradePct,1);assert.equal(p.maxTotalOpenRiskPct,3);
  });
}

for(const side of ['LONG','SHORT'])for(const fraction of [0,.1,.33])test(`${side} partial ${fraction}: interval and final quantity economics agree on W/L, including stop costs`,()=>{
  const sign=side==='LONG'?1:-1,p=x.policy();Object.assign(p.strategyPolicies.TREND_PULLBACK,{partialAtR:fraction?.8:0,partialFraction:fraction});
  // Independent price grid, not calibrated against the six LIVE positions.
  for(const unit of [.25,.5,1,1.8])for(const nominal of [1.4,1.8,2.2])for(const q of [1,17]){
    const op={strategy:'TREND_PULLBACK',direction:side,entryReference:100,stopPrice:100-sign*unit,referenceTarget:100+sign*unit*nominal,spreadPct:.04,quoteVolume:2e7,volatility:.8};
    const f={'5m':{close:100,atr:1,atrPct:.8}},w=window.evaluate(op,f,p,x.now,{fillPrice:100}),e=fees.economicViability(op,p,{quantity:q,fillPrice:100,now:x.now});
    assert.ok(Math.abs(w.netGainLossRatio-e.evidence.netOutcomes.netGainLossRatio)<1e-10);
    assert.ok(Math.abs(w.estimatedNetGainPerUnit*q-e.evidence.netOutcomes.estimatedNetTargetGainUsd)<1e-10);
    assert.ok(Math.abs(w.estimatedNetLossPerUnit*q-e.evidence.netOutcomes.estimatedNetStopLossUsd)<1e-10);
    assert.equal(w.violations.includes('ENTRY_WINDOW_NET_INSUFFICIENT'),!e.accepted);
    for(const stress of e.evidence.netOutcomes.sensitivity)assert.ok(stress.netGainLossRatio<=e.evidence.netOutcomes.netGainLossRatio);
  }
});

for(const side of ['LONG','SHORT'])test(`${side}: RSI context at a corroborated edge arms without inventing a crossing`,()=>{
  const p=x.policy(),f=x.frames('MEAN_REVERSION',side),e=new(service('strategies').StrategyEngine)(),sign=side==='LONG'?1:-1;
  f['5m'].rsi=side==='LONG'?40:60;
  const r=e.detectDetailed('RANGEUSDT',setup.classify(f,p),f,x.market,p,x.now),op=r.detected.find(o=>o.strategy==='MEAN_REVERSION');
  assert.ok(op,JSON.stringify(r.outcomes));assert.equal(op.meanReversionEvidence.enteredAt,x.now);
  assert.equal(op.referenceTarget,100);assert.equal(op.stopPrice,side==='LONG'?97.75:102.25);
  const now=x.now+60001,candle={openTime:x.now,closeTime:x.now+60000,eventTime:x.now+60000,receivedAt:x.now+60000,closed:true,
    open:side==='LONG'?98.3:101.7,close:side==='LONG'?98.45:101.55,low:side==='LONG'?98.1:101.5,high:side==='LONG'?98.5:101.9,volume:25};
  f.microCandles.push(candle);for(const tf of ['5m','15m','1h','4h'])f[tf].lastUpdated=now;
  const confirmed=e.detectDetailed('RANGEUSDT',setup.classify(f,p),f,x.market,p,now).opportunities.find(o=>o.strategy==='MEAN_REVERSION');
  assert.ok(confirmed);assert.equal(confirmed.id,op.id);assert.equal(confirmed.validUntil,op.validUntil);
  assert.equal(confirmed.microEntry.triggerLevel,candle.close);assert.ok(confirmed.microEntry.triggerCrossAt>candle.closeTime);
  f['5m'].close=op.stopPrice-sign*.01;const invalid=e.detectDetailed('RANGEUSDT',setup.classify(f,p),f,x.market,p,now+1);
  assert.equal(invalid.opportunities.some(o=>o.strategy==='MEAN_REVERSION'),false);
});

for(const side of ['LONG','SHORT'])test(`${side}: local trend with neutral macro needs one recovery certificate, not a perfect HL/LH`,()=>{
  const {op,f,p}=x.opportunity('TREND_PULLBACK',side);Object.assign(f['1h'],{ema20:100,ema50:100,ema20Slope:0,directionalEfficiency:.1});
  Object.assign(f['5mClosed'].local,{higherLow:false,lowerHigh:false,efficiency:.3});
  assert.equal(setup.context(f,p,side).valid,true);assert.equal(micro.advance(op,f,p,x.now).ready,true);
  const candle=f.microCandles.at(-1);candle.close=candle.open+(side==='LONG'?1:-1)*.000001;
  assert.equal(micro.advance({...op,microEntry:undefined},f,p,x.now).ready,false);
});

test('relative ATR HIGH preserves its label and requires corroborated range; absolute or directional HIGH remains ineligible',()=>{
  const p=x.policy(),f=x.frames('MEAN_REVERSION');f['5m'].relativeAtrPercentile=95;
  const r=setup.classify(f,p);assert.equal(r.volatility,'HIGH_VOLATILITY');assert.equal(setup.meanReversionEligible(r),true);
  for(const mutate of [f=>f['5m'].atrPct=5,f=>f['5m'].atrExpansionRatio=1.6,f=>f['1h'].ema20Slope=.5,f=>f['5mClosed'].local.upperTouches=1]){
    const bad=structuredClone(f);if(mutate.toString().includes("['1h']"))bad['1h'].directionalEfficiency=.7;mutate(bad);
    assert.equal(setup.meanReversionEligible(setup.classify(bad,p)),false);
  }
});

test('breakout may reuse a real observed close after its known range, but never a close before range knowledge',()=>{
  const {op,f,p}=x.opportunity('BREAKOUT'),c=f.microCandles.at(-1);
  op.timestamp=c.closeTime+1000;op.breakoutEvidence.rangeKnownAt=c.openTime;
  const state=micro.advance(op,f,p,x.now);assert.equal(state.ready,true);op.microEntry=state;
  assert.equal(micro.validate(op,f,p,x.now).valid,true);
  delete op.microEntry;op.breakoutEvidence.rangeKnownAt=c.closeTime+1;
  assert.equal(micro.advance(op,f,p,x.now).ready,false);
});

test('research thresholds cannot override the production W/L criterion or mutate the frozen plan',()=>{
  const {op,f,p}=x.opportunity(),before=JSON.stringify(op);
  assert.deepEqual(window.evaluate(op,f,p,x.now),window.evaluate(op,f,p,x.now,{analysisNetMinimum:.1}));
  const results=window.sensitivity(op,f,p,x.now,[1.5,1.35,1.25,1.15]);
  assert.deepEqual(results.map(r=>r.minimumNetGainLossRatio),[1.5,1.35,1.25,1.15]);
  assert.ok(results.every(r=>r.analysisOnly&&!r.admission));assert.equal(JSON.stringify(op),before);
  const early=setup.earlyEconomics(op,p,x.now);
  assert.equal(early.quantity,1);assert.equal(early.admission,false);assert.equal(early.sensitivity,undefined);
  assert.ok(Object.values(early).every(value=>value==null||typeof value!=='object'),'early evidence stays scalar; full scenarios belong to final economics');
});
