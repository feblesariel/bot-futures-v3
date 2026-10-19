const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const scalp=service('scalping'),window=service('entry-window'),micro=service('micro-entry'),{StrategyEngine}=service('strategies');
const cases=require('../test-support/v8-plan-market-cases.cjs');

test('ZEC 2026-10-19 22:28:36.900Z: the recorded SL/target conflict cannot be rescued by entry price',()=>{
  const a=structuredClone(cases.zec),p=x.policy(),m=a.features['5m'];
  const draft={strategy:'TREND_PULLBACK',direction:'LONG',entryReference:m.close,stopPrice:a.originalPlan.stop,referenceTarget:a.originalPlan.target,
    timestamp:a.at,validUntil:a.at+480000,spreadPct:a.market.spreadPct,quoteVolume:a.market.quoteVolume,volatility:m.atrPct};
  const result=window.evaluate(draft,a.features,p,a.at);
  assert.equal(result.nonempty,false);assert.ok(result.lower>result.upper);
  assert.ok(Math.abs(result.lower-1160.8782448257427)<1e-8);assert.ok(Math.abs(result.upper-1158.5244395517734)<1e-8);
  assert.ok(result.violations.includes('SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON'));
  assert.ok(result.violations.includes('ENTRY_WINDOW_NET_INSUFFICIENT'));
  // The sampled book arrived 319ms after this price. This reproduces recorded
  // geometry only and explicitly cannot establish historical order admission.
  assert.ok(a.market.observedAt>a.at);
});

test('ZEC exact observed correction: no post-correction CLOSED recovery existed, so publish no premature plan',()=>{
  const a=structuredClone(cases.zec),p=x.policy(),e=new StrategyEngine();e.pullbackTrace.states.set(a.symbol,a.trace);
  assert.ok(a.features.microCandles.every(c=>c.closeTime<a.trace.correctionObservedAt));
  const result=scalp.createSignal(e,a.symbol,a.selection,a.regime,a.features,a.market,p,a.at);
  assert.equal(result.reason,'PULLBACK_WAITING_CLOSED_RECOVERY');assert.equal(result.constructionState,'IMMATURE');
  assert.equal(result.opportunity,undefined);assert.equal(result.entryWindow,undefined);
});

test('SOL SHORT 2026-10-09: broad original compression stop and small known reward remain genuinely infeasible',()=>{
  const a=cases.breakout,w=a.originalWindow;
  assert.equal(a.at,1791504181000);assert.equal(w.nonempty,false);assert.ok(w.lower>w.upper);
  assert.ok(w.grossR<1);assert.ok(w.violations.includes('ENTRY_WINDOW_NET_INSUFFICIENT'));
  const e=new StrategyEngine(),result=scalp.createSignal(e,a.symbol,a.selection,a.regime,structuredClone(a.features),a.market,x.policy(),a.at);
  assert.equal(result.opportunity,undefined);assert.ok(['IMMATURE','INFEASIBLE'].includes(result.constructionState));
});

for(const side of ['LONG','SHORT'])test(`${side}: a closed tiny recovery below the financial floor stays immature without widening the stop`,()=>{
  const f=x.frames('TREND_PULLBACK',side),p=x.policy(),e=new StrategyEngine(),sign=side==='LONG'?1:-1,price=v=>sign>0?v:200-v;
  f['5m'].atr=.1;f['5m'].atrPct=.1;f['5mClosed'].atr=.1;
  const selected={strategy:'TREND_PULLBACK',direction:side},tick=(value,elapsed)=>{f['5m'].close=price(value);f['5m'].lastUpdated=x.now+elapsed;return scalp.createSignal(e,'SMALLUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now+elapsed);};
  tick(100.1,0);tick(100.04,10000);
  const candle=(open,close,high,low,at)=>({open:price(open),close:price(close),high:price(sign>0?high:low),low:price(sign>0?low:high),openTime:at,closeTime:at+60000,eventTime:at+60000,receivedAt:at+60000,closed:true,volume:30});
  f.microCandles=[candle(100.03,100.04,100.045,100.025,x.now-60000),candle(100.04,100.06,100.065,100.035,x.now)];
  const result=tick(100.061,60001);
  assert.equal(result.reason,'PULLBACK_RECOVERY_NOT_SEPARATED_FROM_INVALIDATION');assert.equal(result.constructionState,'IMMATURE');
  assert.equal(result.opportunity,undefined);assert.equal(result.entryWindow,undefined);
  assert.ok(Math.abs(e.pullbackTrace.states.get('SMALLUSDT').maxPullbackDepth-.06)<1e-10);
});

for(const side of ['LONG','SHORT'])test(`${side}: direct acceptance publishes only once, uses its observed local extreme and the same certificate`,()=>{
  const a=require('../test-support/entry-window-fixture').breakout(side),sign=side==='LONG'?1:-1;
  assert.equal(a.detected.detected.length,0);assert.ok(a.op);
  assert.equal(a.original.microEntry.retestAt,undefined,'publishing close is not a later retest');
  assert.equal(a.op.breakoutEvidence.stopSource,'CLOSED_ACCEPTANCE_EXTREME');
  assert.equal(a.op.stopPrice,(side==='LONG'?a.candle.low:a.candle.high)-sign*.1);
  assert.equal(a.op.microEntry.candle.closeTime,a.candle.closeTime);assert.ok(a.op.microEntry.triggerCrossAt>a.candle.closeTime);
  const frozen=JSON.stringify([a.op.id,a.op.stopPrice,a.op.referenceTarget,a.op.timestamp,a.op.validUntil]);
  const next=a.strategies.detectDetailed('TESTUSDT',scalp.classify(a.f,a.policy),a.f,x.market,a.policy,a.now+1);
  assert.equal(next.detected.length,0);assert.equal(JSON.stringify([next.opportunities[0].id,next.opportunities[0].stopPrice,next.opportunities[0].referenceTarget,next.opportunities[0].timestamp,next.opportunities[0].validUntil]),frozen);
  a.strategies.suspend('TESTUSDT',a.now+2);assert.equal(a.strategies.breakoutSetups.has('TESTUSDT'),false);
  const restored=a.strategies.alphaPending.get('TESTUSDT:BREAKOUT').raw;
  assert.equal(restored.id,a.op.id);assert.equal(restored.validUntil,a.op.validUntil);assert.equal(restored.microEntry.candle,undefined);
});

for(const side of ['LONG','SHORT'])test(`${side}: MR keeps its initially chosen range, midpoint, stop buffer and clock before publication`,()=>{
  const f=x.frames('MEAN_REVERSION',side),p=x.policy(),e=new StrategyEngine(),selected={strategy:'MEAN_REVERSION',direction:null};
  f['5m'].rsi=50;scalp.createSignal(e,'RANGEUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now);
  f['5m'].rsi=side==='LONG'?28:72;scalp.createSignal(e,'RANGEUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now+1);
  const candidate=e.context('RANGEUSDT').candidate,initial=JSON.stringify(candidate.structuralPlan),enteredAt=candidate.enteredAt;
  f['5m'].atr=1.2;f['5mClosed'].local.rangeHigh=104;
  scalp.createSignal(e,'RANGEUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now+2);
  assert.equal(JSON.stringify(candidate.structuralPlan),initial);assert.equal(candidate.rangeMid,100);assert.equal(candidate.enteredAt,enteredAt);
});

for(const side of ['LONG','SHORT'])test(`${side}: a pre-publication retest has its own observed invalidation, without a distant compression stop`,()=>{
  const original=require('../test-support/entry-window-fixture').breakout(side),f=structuredClone(original.f),p=original.policy,e=new StrategyEngine(),sign=side==='LONG'?1:-1,price=v=>sign>0?v:200-v;
  const selected={strategy:'BREAKOUT',direction:side};f.microCandles=[];
  const tick=(elapsed,value)=>{const at=x.now+elapsed;f['5m'].close=price(value);f['5m'].lastUpdated=at;return scalp.createSignal(e,'RETESTUSDT',selected,scalp.classify(f,p),f,x.market,p,at);};
  assert.equal(tick(0,100.16).constructionState,'IMMATURE');
  f.microCandles=[{openTime:x.now,closeTime:x.now+60000,eventTime:x.now+60000,receivedAt:x.now+60000,closed:true,open:price(100.11),close:price(100.15),high:price(sign>0?100.17:100.105),low:price(sign>0?100.105:100.17),volume:30}];
  assert.equal(tick(60001,100.16).reason,'BREAKOUT_LOCAL_INVALIDATION_NOT_OBSERVED');
  assert.equal(tick(61000,100.10).reason,'BREAKOUT_WAITING_CLOSED_RETEST_RECOVERY');
  const reclaim={...original.candle,openTime:x.now+60000,closeTime:x.now+120000,eventTime:x.now+120000,receivedAt:x.now+120000};f.microCandles.push(reclaim);
  const result=tick(120001,100.16),op=result.opportunity;assert.ok(op,result.reason);
  assert.equal(op.breakoutEvidence.path,'RETEST_RECLAIM');assert.equal(op.breakoutEvidence.stopSource,'OBSERVED_RETEST_EXTREME');
  assert.equal(op.breakoutEvidence.stopAnchor,side==='LONG'?reclaim.low:reclaim.high);
  assert.equal(op.breakoutEvidence.level,side==='LONG'?100.09:99.91);assert.equal(op.validUntil,x.now+480000);
  assert.equal(op.microEntry.candle.closeTime,reclaim.closeTime);assert.equal(micro.advance(op,f,p,x.now+120001).ready,true);
});

for(const side of ['LONG','SHORT'])test(`${side}: an actual closed correction extreme is remembered after its certificate disappears`,()=>{
  const f=x.frames('TREND_PULLBACK',side),p=x.policy(),e=new StrategyEngine(),sign=side==='LONG'?1:-1,price=v=>sign>0?v:200-v,selected={strategy:'TREND_PULLBACK',direction:side};
  const tick=(value,elapsed)=>{f['5m'].close=price(value);f['5m'].lastUpdated=x.now+elapsed;return scalp.createSignal(e,'EXTREMEUSDT',selected,scalp.classify(f,p),f,x.market,p,x.now+elapsed);};
  tick(101,0);tick(99.8,30000);
  const c=x.certificate(f,x.now+180000,side,price(100.5));Object.assign(c,{open:price(100),low:price(sign>0?99.65:100.5),high:price(sign>0?100.5:99.65)});
  const result=tick(100.46,150000);assert.ok(result.opportunity,result.reason);
  assert.equal(result.opportunity.setupTrace.recoveryEventAt,c.closeTime);
  assert.ok(Math.abs(e.pullbackTrace.states.get('EXTREMEUSDT').maxPullbackDepth-1.35)<1e-10);
  f.microCandles=[];const later=tick(100.47,160000);assert.equal(later.reason,'PULLBACK_WAITING_CLOSED_RECOVERY');
  assert.ok(Math.abs(e.pullbackTrace.states.get('EXTREMEUSDT').maxPullbackDepth-1.35)<1e-10);
});

test('public PAPER laboratory discards books received after the price and never authorizes from them',async()=>{
  const {Session}=require('../test-support/public-market-validation.cjs'),session=new Session({execute:false}),a=structuredClone(cases.zec);
  session.financial=()=>({});session.features=new Map();session.last=new Map();
  await session.point({symbol:a.symbol,at:a.at,book:{bid:1159.88,ask:1159.89,at:a.at+319}},a.features);
  assert.equal(session.counts.rejections.DATA.PUBLIC_BOOK_NOT_CAUSAL_OR_STALE,1);
  assert.equal(session.opps.size,0);assert.equal(session.positions.length,0);
});

test('an explicit public sampling clock waits for all observations without making the price artificially fresh',()=>{
  const {Session,sampledPoint}=require('../test-support/public-market-validation.cjs'),session=new Session({execute:false}),raw={symbol:'CLOCKUSDT',at:x.now,sampledAt:x.now+1000,book:{at:x.now+319},mark:{receivedAt:x.now+500},bar:{openTime:x.now,open:100,high:100.1,low:99.9,close:100,volume:20}};
  const joined=sampledPoint(raw);assert.equal(joined.at,x.now+1000);assert.equal(joined.priceObservedAt,x.now);assert.equal(raw.at,x.now);
  const durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
  const frames=Object.fromEntries(Object.entries(durations).map(([tf,d])=>[tf,Array.from({length:120},(_,i)=>({openTime:x.now-(120-i)*d,open:100,close:100,high:101,low:99,volume:100}))]));
  session.initialize({at:x.now,symbols:['CLOCKUSDT'],metadata:{},frames:{CLOCKUSDT:frames}});
  assert.equal(session.build(joined)['5m'].lastUpdated,x.now);
  const old={...raw};delete old.sampledAt;assert.equal(sampledPoint(old),old,'no invented sampling timestamp for old files');
  const incomplete={...raw,book:{at:x.now+1001}};assert.equal(sampledPoint(incomplete),incomplete);
});

for(const side of ['LONG','SHORT'])test(`${side}: a gap in another symbol cannot rearm this provisional setup; its own gap must`,()=>{
  const a=require('../test-support/entry-window-fixture').breakout(side),e=new StrategyEngine(),selected={strategy:'BREAKOUT',direction:side};
  e.suspend('OTHERUSDT',x.now+1);
  const make=()=>scalp.createSignal(e,'TESTUSDT',selected,scalp.classify(a.f,a.policy),a.f,x.market,a.policy,a.now);
  assert.ok(make().opportunity);
  e.suspend('TESTUSDT',x.now+2);assert.equal(make().reason,'BREAKOUT_WAITING_CLOSED_ACCEPTANCE');
  e.suspend(null,x.now+3);assert.equal(make().reason,'BREAKOUT_WAITING_CLOSED_ACCEPTANCE');
});
