const test=require('node:test'),assert=require('node:assert/strict');
require('./helpers');
const c=require('../src/services/research-pro-calibration'),{calculate}=require('../src/services/features'),{mergePolicy}=require('../src/services/policy'),{simulatePortfolio}=require('../src/services/research'),{StrategyEngine}=require('../src/services/strategies');
const {maintenance}=require('../src/services/research-pro-confirmation');
test('train and OOS are separated, OOS windows disjoint and holdout untouched',()=>{
  const from=Date.UTC(2025,8,1),to=Date.UTC(2026,8,1),p=c.windows(from,to);
  assert.equal(p.windows.length,3);
  p.windows.forEach((w,i)=>{assert.equal(w.trainTo,w.testFrom);assert.ok(w.trainFrom<w.trainTo);if(i)assert.equal(p.windows[i-1].testTo,w.testFrom);});
  assert.equal(p.holdout.from,p.windows.at(-1).testTo);assert.equal(p.holdout.to,to);
  assert.throws(()=>c.windows(from,from+100*c.DAY),/insufficient/);
});
test('train-only mapping is monotone, deterministic, bounded and rejects inadequate sample',()=>{
  assert.equal(c.regimeMapping([20,30]),null);
  const values=Array.from({length:100},(_,i)=>10+i/2),m=c.regimeMapping(values);
  const mapped=Array.from({length:101},(_,i)=>c.mapQuality(i,m));assert.ok(mapped.every((x,i)=>x>=0&&x<=100&&(!i||x>=mapped[i-1])));
  assert.deepEqual(c.regimeMapping(values),m);assert.equal(c.mapQuality(35,null),35);
});

test('offline policy memoization preserves every canonical value and stays scoped to its process',()=>{
 const policy=require('../src/services/policy'),original=policy.mergePolicy,inputs=[{}, {strategyEngineVersion:'3.1',allocatedCapital:98}, {strategyEngineVersion:'3.1',minScore:65,paperFeePct:.06,researchCostMultiplier:1.5}],expected=inputs.map(original),restore=require('../src/services/research-policy-cache').enable();
 try{inputs.forEach((input,i)=>{const cached=policy.mergePolicy(input);assert.deepEqual(cached,expected[i]);assert.equal(policy.mergePolicy(input),cached);assert.ok(Object.isFrozen(cached));assert.ok(Object.isFrozen(cached.strategyPolicies.TREND_PULLBACK));});}finally{restore();}
 assert.equal(policy.mergePolicy,original);
});
test('weekly-block intervals are deterministic and exposure counts overlaps once',()=>{
 const {interval,exposure}=require('../src/services/research-robustness'),from=Date.UTC(2025,0,1),trades=Array.from({length:12},(_,i)=>({openTime:from+i*7*c.DAY,exitAt:from+i*7*c.DAY+60000,r:.2,window:i<6?0:1}));
 const ci=interval(trades);assert.deepEqual(ci,interval(trades));assert.ok(Math.abs(ci.low-.2)<1e-12&&Math.abs(ci.high-.2)<1e-12);assert.equal(interval([]).low,null);
 assert.equal(exposure([{openTime:0,exitAt:1000},{openTime:500,exitAt:2000}],4000).anyPositionPct,50);
});
test('cached features match exact indicator calculation at changing clocks and rolling frames',()=>{
  const compute=c.featureCalculator(),start=Date.UTC(2025,0,1),rows=Array.from({length:160},(_,i)=>({openTime:start+i*300000,open:100+i*.01,high:101+i*.01,low:99+i*.01,close:100+i*.01+Math.sin(i)*.1,volume:100+i}));
  for(const now of [rows.at(-1).openTime+60000,rows.at(-1).openTime+240000,rows.at(-1).openTime+300000])assert.deepEqual(compute('TEST',rows,{now,durationMs:300000}),calculate(rows,{now,durationMs:300000}));
  const changed=[...rows.slice(1),{...rows.at(-1),openTime:rows.at(-1).openTime+300000,close:102}];const options={now:changed.at(-1).openTime+60000,durationMs:300000};
  assert.deepEqual(compute('TEST',changed,options),calculate(changed,options));
});
test('forming-candle Research recurrence has exact full-feature parity over variable windows and changing prices',()=>{
 const fast=require('../src/services/research-features').calculator(),from=Date.UTC(2025,0,1),all=Array.from({length:250},(_,i)=>({openTime:from+i*300000,open:100+Math.sin(i/8)*5,high:107+Math.sin(i/8)*5,low:93+Math.sin(i/8)*5,close:100+Math.sin(i/7)*4,volume:100+i%20}));
 for(let end=70;end<all.length;end+=3)for(const shift of [0,.02,-.02]){const rows=all.slice(Math.max(0,end-160),end).map((r,i,a)=>i===a.length-1?{...r,close:r.close+shift}:r),options={now:rows.at(-1).openTime+60000,durationMs:300000};assert.deepEqual(fast('TEST',rows,options),calculate(rows,options));}
 const flat=all.slice(0,60).map(r=>({...r,open:100,high:100,low:100,close:100})),options={now:flat.at(-1).openTime+300000,durationMs:300000};assert.deepEqual(fast('FLAT',flat,options),calculate(flat,options));
});
test('experimental hysteresis cannot admit a new signal, UNKNOWN is never volume PASS',()=>{
  const policy=mergePolicy({strategyEngineVersion:'3.1'}),f={'5m':{close:99.999,ema20:100,atr:1,atrPct:1,roc5:.1,rsi:55}},op={strategy:'TREND_PULLBACK',direction:'LONG'},r={valid:false,reasons:['Recovery de momentum no vigente'],volume:{reliable:true,pace:.35}};
  assert.equal(maintenance(r,op,{},f,policy,100,{emaAtrBand:.01}).valid,false);
  assert.equal(maintenance(r,op,{},f,policy,100,{emaAtrBand:.01},{...op,confirmation:{conditionValidSince:1},validUntil:200}).valid,true);
  assert.equal(maintenance(r,op,{},f,policy,100,{emaAtrBand:.01},{...op,direction:'SHORT',confirmation:{conditionValidSince:1},validUntil:200}).valid,false);
  op.confirmation={conditionValidSince:1};assert.equal(maintenance(r,op,{},f,policy,100,{emaAtrBand:.01}).valid,true);
  f['5m'].close=99;assert.equal(maintenance(r,op,{},f,policy,100,{emaAtrBand:.01}).valid,false);
  const unknown={valid:false,reasons:['Volume pace insuficiente o todavía no fiable'],volume:{reliable:false,pace:null}};
  assert.equal(maintenance(unknown,op,{},f,policy,100,{volumeReleaseFraction:.03}).valid,false);
  const weak={...unknown,volume:{reliable:true,pace:.349}};assert.equal(maintenance(weak,op,{},f,policy,100,{volumeReleaseFraction:.01}).valid,true);
  assert.equal(maintenance({...weak,volume:{reliable:true,pace:.3}},op,{},f,policy,100,{volumeReleaseFraction:.01}).valid,false);
});
test('shared batch is numerically equivalent to existing portfolio research with a real simulated outcome',()=>{
  const from=Date.UTC(2025,0,1),entryAt=from+10*c.DAY+60000,count=10*1440+8,rows=Array.from({length:count},(_,i)=>({openTime:from+i*60000,open:100,high:100.1,low:99.9,close:100,volume:100}));rows.at(-1).high=106;rows.at(-1).close=104;
  const data=[{symbol:'TESTUSDT',rows,funding:[]}],p=mergePolicy({strategyEngineVersion:'3.1',allocatedCapital:10000});
  const original=StrategyEngine.prototype.detectDetailed,revalidate=StrategyEngine.prototype.revalidateOpportunity;
  StrategyEngine.prototype.detectDetailed=function(symbol,regime,f,market,policy,now){
    this.alphaPending ||= new Map();
    const opportunities=now===entryAt?[{id:'fixed',timestamp:now,symbol,strategy:'TREND_PULLBACK',direction:'LONG',regime:'TREND_UP',strategyEngineVersion:'3.1',entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,featuresSnapshot:f,regimeConfidence:95,setupQuality:100,structureQuality:100,momentumQuality:100,volumeQuality:100,volatilitySuitability:100,liquidity:1e9,liquidityQuality:100,spreadPct:.02,funding:0,volatility:1,validUntil:now+300000}]:[];
    for(const op of opportunities)this.alphaPending.set(symbol+':'+op.strategy,{raw:op});
    return {detected:[],outcomes:[],opportunities};
  };
  StrategyEngine.prototype.revalidateOpportunity=op=>({valid:true,opportunity:op});
  try {const ordinary=simulatePortfolio(data,p,'AUTO',entryAt),stressed=simulatePortfolio(data,{...p,paperFeePct:p.paperFeePct*1.5,researchCostMultiplier:1.5},'AUTO',entryAt),batch=c.runBatch(data,p,[{name:'BASELINE'},{name:'COPY'},{name:'STRESS',costMultiplier:1.5},{name:'LOW_INTERMEDIATE',minScore:99}],entryAt);assert.equal(ordinary.metrics.trades,1);assert.deepEqual(batch[0].metrics,ordinary.metrics);assert.deepEqual(batch[1].metrics,ordinary.metrics);assert.deepEqual(batch[0].trades,batch[1].trades);assert.deepEqual(batch[2].metrics,stressed.metrics);assert.ok(batch[2].metrics.netPnl<batch[0].metrics.netPnl);assert.equal(batch[3].metrics.trades,0);assert.equal(batch[3].rejections.SCORE_BELOW_THRESHOLD,1);assert.equal(batch[3].rejections.REJECTED_LOW_SCORE,undefined);}finally{StrategyEngine.prototype.detectDetailed=original;StrategyEngine.prototype.revalidateOpportunity=revalidate;}
});
