const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const s=service('scalping'),micro=service('micro-entry'),alpha=service('alpha');
for(const side of ['LONG','SHORT'])test(`${side}: accepted close has a real later cross without waiting for the wick extreme`,()=>{
  const {op,f,p}=x.opportunity('TREND_PULLBACK',side),sign=side==='LONG'?1:-1,c=f.microCandles.at(-1);
  f['5m'].close=c.close+sign*.02;f['5m'].roc5=-sign*.4;
  const state=micro.advance(op,f,p,x.now);assert.equal(state.ready,true);assert.equal(state.triggerBasis,'CLOSED_ACCEPTANCE_PRICE');assert.equal(state.triggerLevel,c.close);
  assert.ok((f['5m'].close-(side==='LONG'?c.high:c.low))*sign<0);
  op.microEntry=state;assert.equal(micro.validate(op,f,p,x.now).valid,true);
  assert.equal(s.checks(op,s.classify(f,p),f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,x.now)).valid,true);
  f['5m'].close=c.close;assert.equal(micro.advance(op,f,p,x.now+1).ready,false);
  c.closed=false;assert.equal(micro.advance(op,f,p,x.now+1).ready,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: a real retest can be reclaimed by its own closing minute; restart cannot`,()=>{
  const {op,f,p}=x.opportunity('BREAKOUT',side),c=f.microCandles.at(-1);
  op.microEntry={version:1,startedAt:op.timestamp,retestAt:c.openTime+30000,retestRequired:true,stage:'WAITING_RECLAIM',events:[]};
  const state=micro.advance(op,f,p,x.now);assert.equal(state.ready,true);assert.equal(state.path,'RETEST_RECLAIM');assert.equal(state.candle.openTime,c.openTime);
  const restored={...op,microEntry:{...state,rearmAt:c.openTime+1000}};assert.equal(micro.advance(restored,f,p,x.now).ready,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: ATR14 contraction is quality, while actual breakout invalidation remains hard`,()=>{
  const {op,f,p}=x.opportunity('BREAKOUT',side);f['5m'].atrExpansionRatio=.8;f['5m'].roc5=side==='LONG'?-.01:.01;
  const check=()=>s.checks(op,s.classify(f,p),f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.BREAKOUT,x.now));
  assert.equal(check().valid,true);f['5m'].close=op.stopPrice;assert.deepEqual(check().reasons,['SCALP_STOP_INVALIDATED']);
});
test('quiet micro volume reduces quality without a second veto; a doji still cannot certify',()=>{
  const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1),rules=p.strategyPolicies.TREND_PULLBACK;
  f['5m'].volumeRatioRaw=.2;
  op.microEntry=micro.advance(op,f,p,x.now);const before=s.qualities(op,f,s.classify(f,p),rules,x.now,alpha.triggerVolume(f,rules,x.now));
  c.volume=.01;delete op.microEntry;op.microEntry=micro.advance(op,f,p,x.now);const after=s.qualities(op,f,s.classify(f,p),rules,x.now,alpha.triggerVolume(f,rules,x.now));
  assert.equal(op.microEntry.ready,true);assert.ok(after.volumeQuality<before.volumeQuality);
  c.close=c.open+.000001;delete op.microEntry;assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: RSI crossing may precede the range edge but never restart or extend its clock`,()=>{
  const Rsi=service('rsi-state'),state=new Rsi(),p=x.policy(),rules={...p.strategyPolicies.MEAN_REVERSION,maxExtremeTimeMs:600000},rsi=side==='LONG'?34:66;
  state.evaluate({rsi:50},rules,x.now);state.evaluate({rsi},{...rules,allowLong:false,allowShort:false},x.now+1);
  assert.equal(state.candidate,null);const armed=state.evaluate({rsi},{...rules,allowLong:true,allowShort:true},x.now+60000);
  assert.ok(armed.armed);assert.equal(state.candidate.enteredAt,x.now+1);assert.equal(state.candidate.rangeArmedAt,x.now+60000);
  assert.ok(state.evaluate({rsi},rules,x.now+600001).expired);
  const restarted=new Rsi();assert.equal(restarted.evaluate({rsi},{...rules,allowLong:true,allowShort:true},x.now).armed,undefined);
  state.invalidate();assert.equal(state.pendingZone,null);
});
for(const side of ['LONG','SHORT'])test(`${side}: observing RSI outside RANGE never arms, then real range eligibility can use its observed crossing`,()=>{
  const engine=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames('MEAN_REVERSION',side);
  p.strategyPolicies.TREND_PULLBACK.enabled=false;p.strategyPolicies.BREAKOUT.enabled=false;
  const uncertain={name:'UNCERTAIN',volatility:'NORMAL'},tick=(rsi,at,regime)=>{f['5m'].rsi=rsi;return engine.detectDetailed('RSIUSDT',regime,f,x.market,p,at);};
  tick(50,x.now,uncertain);tick(side==='LONG'?34:66,x.now+1,uncertain);assert.equal(engine.context('RSIUSDT').candidate,null);
  const observed=engine.context('RSIUSDT').pendingZone.at;const r=tick(side==='LONG'?34:66,x.now+60000,s.classify(f,p));
  assert.equal(r.opportunities.length,0);assert.ok(engine.context('RSIUSDT').candidate);assert.equal(engine.context('RSIUSDT').candidate.enteredAt,observed);
});
for(const side of ['LONG','SHORT'])test(`${side}: 15m range is derived from eight CLOSED bars and never changes an armed midpoint`,()=>{
  const now=x.now,d=900000,bars=Array.from({length:8},(_,i)=>({openTime:now-(8-i)*d,high:103,low:97,open:100,close:i%2?100.1:99.9,volume:100}));
  const range=s.closedReversionRange(bars,1,now);assert.equal(range.valid,true);
  assert.deepEqual(s.closedReversionRange([...bars,{openTime:now,high:999,low:1,close:500}],1,now),range);
  const f=x.frames('MEAN_REVERSION',side),p=x.policy(),engine=new(service('strategies').StrategyEngine)(),selection={strategy:'MEAN_REVERSION',direction:null};f['15m'].closedRange=range;f['5m'].close=side==='LONG'?98.1:101.9;
  f['5m'].rsi=50;s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,now);
  f['5m'].rsi=side==='LONG'?34:66;const r=s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,now+1);
  assert.equal(engine.context('RANGEUSDT').candidate.rangeSource,'CORROBORATED_8_CLOSED_15M');assert.equal(engine.context('RANGEUSDT').candidate.rangeMid,100);
  f['15m'].closedRange={...range,rangeHigh:107};s.createSignal(engine,'RANGEUSDT',selection,s.classify(f,p),f,x.market,p,now+2);
  assert.equal(engine.context('RANGEUSDT').candidate.rangeMid,100);if(r.opportunity)assert.equal(r.opportunity.referenceTarget,100);
});

test('factory RSI 42/58 never overwrites an explicitly persisted 32/68 policy',()=>{
  const api=service('policy'),saved=api.factoryPolicy();saved.strategyPolicies.MEAN_REVERSION.oversold=32;saved.strategyPolicies.MEAN_REVERSION.overbought=68;
  const before=JSON.stringify(saved),effective=api.mergePolicy(saved);
  assert.equal(api.factoryPolicy().strategyPolicies.MEAN_REVERSION.oversold,42);assert.equal(effective.strategyPolicies.MEAN_REVERSION.oversold,32);assert.equal(effective.strategyPolicies.MEAN_REVERSION.overbought,68);assert.equal(JSON.stringify(saved),before);
});
