const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const study=require('../test-support/v7-focused-study.cjs');
function range(){const f=x.frames('MEAN_REVERSION');f['5m'].relativeAtrPercentile=95;
 Object.assign(f['5mClosed'].local,{upperTouches:3,lowerTouches:3});
 f['15m'].closedRange={valid:true,lastCloseAt:x.now,rangeHigh:102,rangeLow:98};return f;}
test('relative-ATR MR study requires a corroborated range and never erases HIGH or authorizes ENTRY',()=>{
 const f=range(),p=x.policy(),base=service('scalping').classify(f,p),variant=study.relativeRangeRegime(f,p,base);
 assert.equal(base.volatility,'HIGH_VOLATILITY');assert.equal(variant.volatility,'HIGH_VOLATILITY');
 assert.equal(variant.relativeRangeException.eligible,true);assert.equal(service('scalping').meanReversionEligible(variant),true);
 for(const change of [f=>f['5m'].atrPct=5,f=>f['5m'].atrExpansionRatio=1.5,f=>f['15m'].closedRange.valid=false,
  f=>f['15m'].closedRange.lastCloseAt=x.now+1,f=>f['1h'].ema20Slope=.3,f=>f['4h'].directionalEfficiency=.6]){
  const bad=range();if(change.toString().includes("['4h']")){bad['4h'].ema20Slope=.3;bad['4h'].emaSeparationAtr=.5;}change(bad);
  assert.equal(study.relativeRangeRegime(bad,p,base).relativeRangeException,undefined);
 }
});
for(const side of ['LONG','SHORT'])test(`${side}: favorable excursion alone never closes; causal technical deterioration can`,()=>{
 const sign=side==='LONG'?1:-1,at=x.now,position={side,entryPrice:100,stopPrice:100-sign,openedAt:new Date(at).toISOString(),
  thesis:{entryFilledAt:new Date(at).toISOString(),opportunity:{strategy:'BREAKOUT',breakoutEvidence:{level:100-sign*.1}}}};
 let state;const step=(seconds,r,closes=[])=>{
  const now=at+seconds*1000,price=100+sign*r;
  const f={'5m':{lastUpdated:now,close:price,ema20:100,roc5:sign*(r<0?-1:1)},microCandles:closes};
  const result=study.continuation(state,position,{},r,{},f,now);state=result.state;return result;
 };
 assert.equal(step(1,0).reason,null);assert.equal(step(30,.6).state.phase,'FAVORABLE');
 assert.equal(step(60,.55).reason,null);
 const candle=i=>({openTime:at+i*60000,closeTime:at+(i+1)*60000,eventTime:at+(i+1)*60000,receivedAt:at+(i+1)*60000,
  closed:true,open:100,close:100-sign*.2});
 assert.equal(step(120,-.2,[candle(1)]).reason,null);
 const result=step(180,-.3,[candle(1),candle(2)]);assert.equal(result.reason,'RESEARCH_CONTINUATION_LOST');
 assert.equal(result.state.phase,'DEFENSIVE_CLOSE');
});
test('restart, gaps, future certificates and stale features cannot prove deterioration',()=>{
 const at=x.now,position={side:'LONG',entryPrice:100,stopPrice:99,openedAt:new Date(at).toISOString(),thesis:{opportunity:{strategy:'BREAKOUT',breakoutEvidence:{level:99.9}}}};
 const f={'5m':{lastUpdated:at+180000,close:99.7,ema20:100,roc5:-1},microCandles:[]};
 assert.equal(study.continuation(null,position,{},-.3,{maxMfeR:.6},f,at+180000).reason,null);
 const state={phase:'FAVORABLE',favorableAt:at,peakR:.6,lastAt:at,coverage:true};
 assert.equal(study.continuation(state,position,{},-.3,{},f,at+180000).state.phase,'UNVERIFIED');
 f.microCandles=[1,2].map(i=>({openTime:at+i*60000,closeTime:at+(i+1)*60000,eventTime:at+999999,receivedAt:at+999999,closed:true,open:100,close:99.7}));
 assert.equal(study.continuation({...state,lastAt:at+120000},position,{},-.3,{},f,at+180000).reason,null);
});

test('OHLC continuation study excludes terminal-minute ambiguity and all post-exit prices from excursion evidence',()=>{
 const at=x.now,op={direction:'LONG',strategy:'BREAKOUT',entryReference:100,stopPrice:99,referenceTarget:102,breakoutEvidence:{level:100}};
 const bar=(i,low,high,close)=>({openTime:at+i*60000,open:100,low,high,close,volume:10});
 const warmup=Array.from({length:60},(_,i)=>({openTime:at-(60-i)*300000,open:100,low:99.5,high:100.5,close:100,volume:50}));
 const data={'1m':[bar(0,99.8,100.4,100.2),bar(1,98.8,102.5,100),bar(2,80,130,120)],'5m':warmup};
 const result=study.continuationPath(op,data,at,15);
 assert.equal(result.terminal.kind,'AMBIGUOUS_SAME_MINUTE');assert.equal(result.terminal.at,at+60000);
 assert.ok(Math.abs(result.mfeR-.4)<1e-10);assert.ok(Math.abs(result.maeR-.2)<1e-10);
 assert.equal(result.witness,null);assert.equal(result.executions,null);assert.equal(result.netPnl,null);
});
test('isolated research keeps the selected capital, floating drawdown and accounting separate',()=>{
 const {Session}=require('../test-support/public-market-validation.cjs'),s=new Session({capital:10000});
 assert.equal(s.policy.allocatedCapital,10000);assert.equal(s.financial().initialEquity,10000);
 s.positions.push({id:1,symbol:'TESTUSDT',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,remainingQuantity:10,margin:500,fees:1,netPnl:-1});
 s.bot.paperBalance=9999;s.last.set('TESTUSDT',99);
 assert.equal(s.financial().unrealizedProfit,-10);assert.equal(s.financial().botEquity,9989);
 const result=s.summary();assert.equal(result.accountingDelta,0);assert.equal(result.commissions,1);assert.equal(result.positionsOpen,1);
 assert.ok(result.maxDrawdownPct>0);assert.equal(result.binanceOrders,0);assert.throws(()=>new Session({capital:301}),/RESEARCH_CAPITAL_BOUND/);
});
test('matched-book capital study cannot mutate source levels or bypass the residual policy',t=>{
 t.mock.method(Date,'now',()=>x.now);const {op,p}=x.opportunity();op.score=75;
 const saved=JSON.stringify({op,p}),reference=op.entryReference;
 const rows=study.compareDepthSizing(op,{T:x.now,bids:[[reference-.0001,100]],asks:[[reference+.0001,100]]},x.exchange,p,{now:x.now});
 assert.equal(rows[0].capital,300);assert.equal(rows[0].accepted,true);
 assert.equal(rows[1].capital,10000);assert.equal(rows[1].accepted,false);assert.equal(rows[1].reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');
 assert.equal(JSON.stringify({op,p}),saved);assert.equal(p.minimumEffectiveRiskFraction,.5);
});
