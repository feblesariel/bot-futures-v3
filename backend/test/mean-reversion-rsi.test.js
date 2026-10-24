// MR-only regression: synthetic observations, forbidden real DB/transports.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const Rsi=service('rsi-state'),{StrategyEngine}=service('strategies');
const policy=()=>currentPolicy({...service('policy').factoryPolicy('PAPER'),...service('risk-profiles').presets.AGGRESSIVE,allocatedCapital:300,
  strategyPolicies:{TREND_PULLBACK:{enabled:false},BREAKOUT:{enabled:false}}});
const config=()=>({...policy().strategyPolicies.MEAN_REVERSION,maxExtremeTimeMs:15*60000,allowLong:true,allowShort:true});
const start=Date.UTC(2026,9,19,12);
test('effective MR fields match the requested RSI75/25 and trails5/8/10',()=>{
  const c=config();
  assert.deepEqual([c.overbought,c.oversold,c.trailMin,c.trailMed,c.trailMax],[75,25,5,8,10]);
  assert.deepEqual([c.longMediumThreshold,c.longExtremeThreshold,c.shortMediumThreshold,c.shortExtremeThreshold],[20,15,80,85]);
  assert.equal(c.dynamicEnabled,true);
  assert.deepEqual([c.partialAtR,c.partialFraction,c.targetR,c.maxHoldingMinutes,c.breakEvenAfterPartial,c.trailingAtR],[.60,.1,2.5,60,true,0]);
});
for(const side of ['LONG','SHORT'])for(const [longExtreme,trail] of [[24,5],[20.01,5],[20,8],[15.01,8],[15,10],[6.08,10]]){
  test(`${side}: actual extreme ${side==='LONG'?longExtreme:100-longExtreme} selects trail ${trail} once`,()=>{
    const state=new Rsi(),c=config(),long=side==='LONG',sign=long?1:-1,extreme=long?longExtreme:100-longExtreme,zone=long?25:75;
    const tick=(rsi,ms)=>state.evaluate({rsi,symbol:'TESTUSDT'},c,start+ms);
    tick(50,0);const arm=tick(zone,1000);assert.equal(arm.action,'NONE');assert.ok(arm.armed);
    const id=state.candidate.candidateId,entered=state.candidate.enteredAt;
    tick(extreme,2000);assert.equal(state.candidate.extremeValue,extreme);assert.equal(state.candidate.currentRequiredTrail,trail);
    assert.equal(state.candidate.candidateId,id);assert.equal(state.candidate.enteredAt,entered);
    assert.equal(tick(extreme+sign*(trail-.01),3000).action,'NONE');
    const signal=tick(Number((extreme+sign*trail).toFixed(2)),4000);assert.equal(signal.action,side);
    assert.equal(signal.metadata.extremeRsi,extreme);assert.equal(signal.metadata.requiredTrail,trail);
    assert.ok(Math.abs(signal.metadata.actualPullback-trail)<1e-9);
    assert.equal(signal.metadata.candidateId,id);
    for(let i=0;i<5;i++)assert.equal(tick(extreme+sign*trail,5000+i).action,'NONE');
    tick(50,6000);assert.ok(tick(zone,7000).armed);assert.notEqual(state.candidate.candidateId,id);
  });
}
test('startup, restart and reconnect at an extreme require a real exit and new crossing',()=>{
  for(const state of [new Rsi(),new Rsi()]){
    const c=config();assert.equal(state.evaluate({rsi:15},c,start).action,'NONE');assert.equal(state.candidate,null);
    state.evaluate({rsi:50},c,start+1);state.evaluate({rsi:24},c,start+2);assert.ok(state.candidate);
    state.invalidate();assert.equal(state.evaluate({rsi:24},c,start+3).action,'NONE');assert.equal(state.candidate,null);
    state.evaluate({rsi:26},c,start+4);assert.ok(state.evaluate({rsi:25},c,start+5).armed);
  }
});
test('deeper extremes never renew the original15min expiry and expiry rearms only after reset',()=>{
  const state=new Rsi(),c=config();state.evaluate({rsi:50},c,start);state.evaluate({rsi:25},c,start+1);
  const id=state.candidate.candidateId;state.evaluate({rsi:15},c,start+15*60000);
  assert.equal(state.candidate.enteredAt,start+1);
  const expired=state.evaluate({rsi:25},c,start+15*60000+1);
  assert.equal(expired.action,'NONE');assert.equal(expired.expired.candidateId,id);assert.equal(state.candidate,null);
  assert.equal(state.evaluate({rsi:15},c,start+15*60000+2).action,'NONE');
  state.evaluate({rsi:50},c,start+15*60000+3);assert.ok(state.evaluate({rsi:25},c,start+15*60000+4).armed);
});
test('position ownership and cooldown prevent RSI signals; release still requires reset',t=>{
  t.mock.method(Date,'now',()=>start);const state=new Rsi(),c=config();
  state.holdPosition();assert.equal(state.evaluate({rsi:10},c,start).action,'NONE');assert.equal(state.status,'POSITION_OPEN');
  state.releasePosition();state.setCooldown(start+30*60000);
  state.evaluate({rsi:50},c,start+1);assert.equal(state.status,'COOLDOWN');
  state.evaluate({rsi:20},c,start+30*60000);assert.equal(state.candidate,null);
  state.evaluate({rsi:50},c,start+30*60000+1);assert.ok(state.evaluate({rsi:25},c,start+30*60000+2).armed);
});
test('fixed mode, when explicitly configured, uses fixedTrail; malformed RSI does not mutate state',()=>{
  const state=new Rsi(),c={...config(),dynamicEnabled:false,fixedTrail:5};
  state.evaluate({rsi:50},c,start);state.evaluate({rsi:25},c,start+1);state.evaluate({rsi:15},c,start+2);
  const before=structuredClone(state.candidate);
  for(const rsi of [null,undefined,NaN,Infinity])assert.equal(state.evaluate({rsi},c,start+3).reason,'INVALID_RSI');
  assert.deepEqual(state.candidate,before);assert.equal(state.evaluate({rsi:20},c,start+4).action,'LONG');
});
function bars(count=120){return Array.from({length:count},(_,i)=>{
  const close=100+Math.sin(i*.7)*2+i*.005;
  return {openTime:start-(count-i)*300000,open:close-.1,high:close+.5,low:close-.5,close,volume:1000};
});}
function wilder(values){let gain=0,loss=0;for(let i=1;i<=14;i++){const d=values[i]-values[i-1];gain+=Math.max(0,d)/14;loss+=Math.max(0,-d)/14;}
  for(let i=15;i<values.length;i++){const d=values[i]-values[i-1];gain=(gain*13+Math.max(0,d))/14;loss=(loss*13+Math.max(0,-d))/14;}
  return Number((loss===0?100:gain===0?0:100-100/(1+gain/loss)).toFixed(2));
}
test('actual feature route uses Wilder14 on the available history, not an undocumented RSI window',()=>{
  const {RSI}=require('technicalindicators'),features=service('features');
  assert.equal(RSI.calculate({period:14,values:bars(14).map(b=>b.close)}).length,0);
  assert.equal(RSI.calculate({period:14,values:bars(15).map(b=>b.close)}).length,1);
  assert.throws(()=>features.calculate(bars(59),{now:start,durationMs:300000}),/60/);
  for(const count of [60,120,200])assert.equal(features.calculate(bars(count),{now:start,durationMs:300000}).rsi,wilder(bars(count).map(b=>b.close)));
});
test('5m price in formation participates once; future bars do not enter RSI',()=>{
  const features=service('features'),rows=bars(),now=rows.at(-1).openTime+60000;
  const before=features.calculate(rows,{now,durationMs:300000});assert.equal(before.candleClosed,false);
  rows.at(-1).close+=5;rows.at(-1).high=rows.at(-1).close+.5;
  const after=features.calculate(rows,{now,durationMs:300000});assert.notEqual(after.rsi,before.rsi);
  assert.equal(after.rsi,wilder(rows.map(b=>b.close)));
  assert.equal(features.calculate([...rows,{...rows.at(-1),openTime:now+300000,close:1000}],{now,durationMs:300000}).rsi,after.rsi);
});
const exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},{filterType:'MIN_NOTIONAL',notional:'5'}],brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
function fixture(side='LONG',high=false){
  const p=policy(),engine=new StrategyEngine(),f=require('../test-support/causal-fixture').frames(side,start),market={mode:'PAPER',eligible:true,settlementAsset:'USDT',spreadPct:.01,quoteVolume:1e9,liquidityProxy:1e9,filters:exchange.filters};
  const sign=side==='LONG'?1:-1;
  for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0,directionalEfficiency:.1});
  for(const frame of Object.values(f))Object.assign(frame,{atrPercentile:high?99:50,closedRange:{low:96,high:104,knownAt:start-60000,compression:.5}});
  Object.assign(f['15m'],{atr:1,ema20:100,ema50:100,ema20Slope:0,directionalEfficiency:.1});
  Object.assign(f['5m'],{close:100-sign*3.5,ema20:100,ema50:100,ema20Slope:0,atr:1,atrPct:1,atrExpansionRatio:1,directionalEfficiency:.1});
  const tick=(rsi,at)=>{f['5m'].rsi=rsi;for(const frame of Object.values(f))frame.lastUpdated=at;return engine.detectDetailed('TESTUSDT',service('regime').classify(f,p),f,market,p,at);};
  tick(50,start);const armed=tick(side==='LONG'?25:75,start+1);assert.equal(armed.opportunities.length,0);
  tick(side==='LONG'?20:80,start+2);assert.equal(tick(side==='LONG'?27:73,start+3).opportunities.length,0);
  return {p,engine,f,market,tick,signal:()=>tick(side==='LONG'?28:72,start+4).opportunities[0]};
}
for(const side of ['LONG','SHORT'])for(const high of [false,true])test(`MR ${side} HIGH=${high}: RSI trail→Opportunity→Score→economics→Risk, without extra confirmation`,()=>{
  const x=fixture(side,high),op=x.signal();assert.ok(op);assert.equal(op.strategy,'MEAN_REVERSION');assert.equal(op.direction,side);
  assert.equal(op.confirmation.mode,'CURRENT_CONDITIONS');assert.equal(op.meanReversionEvidence.requiredTrail,8);assert.equal(op.meanReversionEvidence.actualPullback,8);
  assert.equal(op.validUntil-op.timestamp,5*60000);assert.equal(x.f.microCandles,undefined);
  assert.equal(op.volatilityRegime,high?'HIGH_VOLATILITY':'NORMAL');
  const same=x.tick(side==='LONG'?28:72,start+5).opportunities[0];assert.equal(same.id,op.id);assert.equal(same.timestamp,op.timestamp);assert.equal(same.stopPrice,op.stopPrice);
  const r=service('regime').classify(x.f,x.p),validated=x.engine.revalidateOpportunity(same,r,x.f,x.p,start+5);assert.equal(validated.valid,true);
  const scored=service('scoring').score(validated.opportunity,{policy:x.p,mode:'PAPER'});assert.ok(scored.score>=68,scored.score);
  const expectedStop=side==='LONG'?95.65:104.35;assert.equal(op.stopPrice,expectedStop);
  const risk=new (service('portfolio').PortfolioRiskEngine)(),portfolio={capital:300,botEquity:300,accountEquity:300,riskBasis:300,freeCapital:300,usedMargin:0,ownPositionCount:0,availableRisk:9,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},state:'NORMAL',multiplier:1,externalExposure:{count:0}};
  for(const mode of ['PAPER','LIVE']){const plan=risk.plan(scored,x.p,portfolio,[],new Map(),{...exchange,mode},start+5);assert.equal(plan.accepted,true,plan.reason);
    const e=service('live-fees').economicViability(scored,x.p,{mode,quantity:plan.quantity,exchange,now:start+5});assert.equal(e.accepted,true,e.reason);assert.ok(e.evidence.grossRiskReward>0);}
});
test('MR context is mandatory; current admission blocks stale, stop breaches and expired episodes',()=>{
  const x=fixture(),op=x.signal(),range=service('regime').classify(x.f,x.p),m=x.f['5m'];
  m.lastUpdated=start-60001;assert.equal(x.engine.revalidateOpportunity(op,range,x.f,x.p,start+5).valid,false);
  m.lastUpdated=start+5;m.close=op.stopPrice;assert.equal(x.engine.revalidateOpportunity(op,range,x.f,x.p,start+5).valid,false);
  m.close=100;assert.equal(x.engine.revalidateOpportunity(op,range,x.f,x.p,op.validUntil).valid,false);
  const selection=new (service('selector'))().select({regime:{name:'TREND_DOWN',confidence:80,volatility:'NORMAL'},policy:x.p});
  assert.equal(selection.find(s=>s.strategy==='MEAN_REVERSION').eligible,false);
});
test('MR does not add hard ROC, volume, swing or 1m gates; low participation still reduces Score',()=>{
  const x=fixture();x.f['5m'].volumeRatio=0;x.f['5m'].roc5=-10;x.f['15m'].higherLow=false;
  const op=x.signal();assert.ok(op);assert.ok(service('scoring').score(op).score<70);
  assert.equal(x.p.strategyPolicies.MEAN_REVERSION.minScore,68);
});
