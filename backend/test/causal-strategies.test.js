const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),fx=require('../test-support/causal-fixture');
const {StrategyEngine}=service('strategies'),conditions=service('strategy-conditions'),alpha=service('alpha'),fees=service('live-fees');
const p=currentPolicy(),exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001'}]};
for(const side of ['LONG','SHORT']){
 test(side+': real correction then recovery is causal, frozen, and economically viable',()=>{
  const engine=new StrategyEngine(),{op,f,regime}=fx.pullback(engine,side);assert.ok(op);assert.equal(op.setupEvidence.depth,5.599999999999994);
  assert.ok(op.setupEvidence.peakAt<op.setupEvidence.extremeAt&&op.setupEvidence.extremeAt<op.timestamp);
  const e=fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now:fx.at});assert.equal(e.accepted,true,e.reason);assert.ok(e.evidence.netOutcomes.netGainLossRatio>=1.5);
  assert.ok(e.evidence.netOutcomes.breakEvenWinRatePct<=40);assert.equal(service('live-orders').initialTarget(op.entryReference+(side==='LONG'?.1:-.1),op.stopPrice,side,p,'TREND_PULLBACK',exchange,op.referenceTarget,op.exitTargetConstraint),op.referenceTarget);
  const re=alpha.revalidate(op,regime,f,p,fx.at);assert.equal(re.valid,true);assert.equal(re.opportunity.id,op.id);assert.equal(re.opportunity.validUntil,op.validUntil);
 });
 for(const [label,change,reason]of [
  ['EMA',m=>{m.ema20=m.close+(side==='LONG'?1:-1);},'CONTINUATION_MOMENTUM_LOST'],
  ['RSI',m=>{m.rsi=side==='LONG'?35:65;},'CONTINUATION_MOMENTUM_LOST'],
  ['ROC',m=>{m.roc5=side==='LONG'?-1:1;},'CONTINUATION_MOMENTUM_LOST'],
  ['volume',m=>{m.volumeRatio=.001;},'PARTICIPATION_INSUFFICIENT'],
  ['recovery',m=>{m.close=side==='LONG'?102.5:97.5;},'PULLBACK_RECOVERY_LOST'],
  ['extreme',m=>{m.close=side==='LONG'?102.3:97.7;},'PULLBACK_EXTREME_BREACHED']])test(side+': final revalidation rejects lost '+label,()=>{
   const {op,f,regime}=fx.pullback(new StrategyEngine(),side);change(f['5m']);const check=alpha.revalidate(op,regime,f,p,fx.at);assert.equal(check.valid,false);assert.ok(check.reason.includes(reason),check.reason);
  });
 test(side+': no correction and a few ticks cannot qualify',()=>{
  const engine=new StrategyEngine(),f=fx.frames(side),regime={name:side==='LONG'?'TREND_UP':'TREND_DOWN',confidence:90},prices=side==='LONG'?[103.6,103.59,103.61,103.8]:[96.4,96.41,96.39,96.2];
  for(const [i,price]of prices.entries()){fx.update(f,price,fx.at+i*1000);assert.equal(engine.detect('TESTUSDT',regime,f,fx.market,p,fx.at+i*1000).some(o=>o.strategy==='TREND_PULLBACK'),false);}
 });
}
test('pending thesis pauses and resumes with same identity, geometry and TTL; terminal breach clears it',()=>{
 const engine=new StrategyEngine(),{op,f,regime}=fx.pullback(engine),snapshot={id:op.id,stop:op.stopPrice,target:op.referenceTarget,until:op.validUntil};
 f['5m'].rsi=30;fx.update(f,103.6,fx.at+1000);assert.equal(engine.detect('TESTUSDT',regime,f,fx.market,p,fx.at+1000).length,0);assert.equal(engine.alphaPending.get('TESTUSDT:TREND_PULLBACK').raw.id,op.id);
 f['5m'].rsi=60;fx.update(f,103.6,fx.at+2000);const next=engine.detect('TESTUSDT',regime,f,fx.market,p,fx.at+2000).find(o=>o.strategy==='TREND_PULLBACK');assert.deepEqual({id:next.id,stop:next.stopPrice,target:next.referenceTarget,until:next.validUntil},snapshot);
 fx.update(f,102.3,fx.at+3000);engine.detect('TESTUSDT',regime,f,fx.market,p,fx.at+3000);assert.equal(engine.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
});
test('TTL expires without renewing an old thesis or borrowing restart history',()=>{
 const engine=new StrategyEngine(),{op,f,regime}=fx.pullback(engine);fx.update(f,103.6,op.validUntil+1);assert.equal(alpha.revalidate(op,regime,f,p,op.validUntil+1).valid,false);
 const fresh=new StrategyEngine();assert.equal(fresh.detect('TESTUSDT',regime,f,fx.market,p,op.validUntil+1).some(o=>o.strategy==='TREND_PULLBACK'),false);
});
test('Score uses current structure and time-normalized participation, not elapsed cumulative volume',()=>{
 const {op,f,regime}=fx.pullback(new StrategyEngine()),scores=[];
 for(const fraction of [.2,.4,.8]){f['5m'].elapsedFraction=fraction;f['5m'].volumeRatio=fraction*1.5;const fresh=alpha.revalidate(op,regime,f,p,fx.at);assert.equal(fresh.valid,true);scores.push(service('scoring').score(fresh.opportunity,{policy:p,mode:'PAPER',captureSnapshot:false}).score);}
 assert.equal(new Set(scores).size,1);
 f['15m'].higherLow=false;const weak=alpha.revalidate(op,regime,f,p,fx.at);assert.equal(weak.valid,true);assert.ok(weak.opportunity.structureQuality<op.structureQuality);
 f['5m'].volumeRatio=100;f['5m'].rsi=20;assert.equal(alpha.revalidate(op,regime,f,p,fx.at).valid,false,'large volume cannot authorize a deteriorated setup');
 assert.equal(conditions.participation({...f['5m'],elapsedFraction:0,volumeRatio:.1}),.5,'a one-tick exposure is not extrapolated to a full bar');
});
test('macro opposition and contradictory 15m structure reject the continuation',()=>{
 const {op,f,regime}=fx.pullback(new StrategyEngine());f['4h'].ema20=90;assert.equal(alpha.revalidate(op,regime,f,p,fx.at).valid,false);
 f['4h'].ema20=103;f['15m'].higherLow=false;f['15m'].lowerHigh=true;assert.equal(alpha.revalidate(op,regime,f,p,fx.at).valid,false);
});
for(const side of ['LONG','SHORT'])test('Mean Reversion '+side+': actual range plus RSI recovery; frozen range break invalidates',()=>{
 const engine=new StrategyEngine(),f=fx.frames(side),regime={name:'RANGE',confidence:90},q=side==='LONG'?1:-1;
 for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
 for(const x of Object.values(f))x.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:fx.at-60000,compression:.5};
 let op;for(const [i,rsi]of (side==='LONG'?[35,24,20,30]:[65,76,80,70]).entries()){
  fx.update(f,side==='LONG'?97:103,fx.at+i*1000);f['5m'].rsi=rsi;op=engine.detect('TESTUSDT',regime,f,fx.market,p,fx.at+i*1000)[0]||op;
 }
 assert.ok(op,'real RSI state machine must produce recovery');assert.equal(op.strategy,'MEAN_REVERSION');assert.equal(alpha.revalidate(op,regime,f,p,fx.at+3000).valid,true);
 const e=fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now:fx.at+3000});assert.equal(e.accepted,true,e.reason);
 f['5m'].close=side==='LONG'?95:105;assert.equal(alpha.revalidate(op,regime,f,p,fx.at+3000).valid,false);
 f['5m'].close=side==='LONG'?97:103;f['5m'].atrExpansionRatio=2;assert.equal(alpha.revalidate(op,regime,f,p,fx.at+3000).valid,false);
});
for(const side of ['LONG','SHORT'])test('Breakout '+side+': same-timeframe expansion produces viable setup; false break or weak expansion rejected',()=>{
 const f=fx.frames(side),regime={name:side==='LONG'?'TREND_UP':'TREND_DOWN',confidence:90},price=side==='LONG'?104.5:95.5;
 fx.update(f,price,fx.at);f['5m'].open=side==='LONG'?102:98;
 const op=new StrategyEngine().detect('TESTUSDT',regime,f,fx.market,p,fx.at).find(o=>o.strategy==='BREAKOUT');assert.ok(op);
 assert.equal(fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now:fx.at}).accepted,true);
 f['5m'].close=side==='LONG'?103.9:96.1;assert.equal(alpha.revalidate(op,regime,f,p,fx.at).valid,false);
 f['5m'].close=price;f['5m'].atrExpansionRatio=1;assert.equal(alpha.revalidate(op,regime,f,p,fx.at).valid,false);
 f['5m'].atrExpansionRatio=1.3;f['15m'].closedRange.knownAt=fx.at+1;assert.equal(new StrategyEngine().detect('TESTUSDT',regime,f,fx.market,p,fx.at).some(o=>o.strategy==='BREAKOUT'),false);
});
test('net economics rejects the old diluted payoff, adverse fills and excessive costs without stretching target',()=>{
 const {op}=fx.pullback(new StrategyEngine()),old=currentPolicy({strategyPolicies:{TREND_PULLBACK:{partialFraction:.35,remainingFraction:.65,targetR:1.25}}});
 assert.equal(fees.economicViability({...op,referenceTarget:op.entryReference+Math.abs(op.entryReference-op.stopPrice)*1.25},old,{mode:'PAPER',quantity:10,exchange}).accepted,false);
 assert.equal(fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,fillPrice:op.referenceTarget-.1}).accepted,false);
 assert.equal(fees.economicViability(op,{...p,liveFeeEstimatePct:2},{mode:'PAPER',quantity:10,exchange}).accepted,false);
 const legacy={...p,strategyModel:'HISTORICAL_C54C5D7',strategyPolicies:{...p.strategyPolicies,TREND_PULLBACK:{...p.strategyPolicies.TREND_PULLBACK,targetR:1.25}}};
 assert.equal(service('live-orders').initialTarget(100,98,'LONG',legacy,'TREND_PULLBACK',exchange,999),102.5,'existing snapshot semantics remain unchanged');
});
test('explicit strategy upgrade preserves financial limits and snapshots; legacy manual pullback flag cannot bypass evidence',()=>{
 const old=structuredClone(p);old.strategyModel='HISTORICAL_C54C5D7';old.algorithmContract={entryPlanConstruction:'OLD'};old.strategyPolicies.TREND_PULLBACK.targetR=1.25;old.strategyPolicies.TREND_PULLBACK.requirePriorPullback=false;
 const copy=structuredClone(old),next=service('strategy-policy-update').updatedPolicy(old);
 assert.equal(service('strategy-policy-update').readiness(old).ready,false);assert.equal(service('strategy-policy-update').readiness(next).ready,true);assert.equal(next.strategyPolicies.TREND_PULLBACK.targetR,old.strategyPolicies.TREND_PULLBACK.targetR);
 assert.equal(service('strategy-policy-update').updatedPolicy(old,{strategyPolicies:{TREND_PULLBACK:{targetR:2.5}}}).strategyPolicies.TREND_PULLBACK.targetR,2.5);
 for(const k of ['maxRiskPerTradePct','maxTotalOpenRiskPct','maxLeverage','minScore','minRiskReward','maxOpenPositions','dailyLossLimitPct'])assert.equal(next[k],old[k]);assert.deepEqual(old,copy);assert.equal(next.strategyPolicies.TREND_PULLBACK.requirePriorPullback,undefined);
});

test('Breakout expansion is reachable from actual 5m OHLC indicators, without a 1h ATR percentage comparison',()=>{
 const now=fx.at+150000,d=300000,start=Math.floor(now/d)*d;
 const rows=Array.from({length:120},(_,i)=>({openTime:start-(119-i)*d,open:100,high:100.5,low:99.5,close:100,volume:100}));
 Object.assign(rows.at(-1),{high:105,low:99.5,close:104.5,volume:250});
 const f=fx.frames('LONG',now);f['5m']={...service('features').calculate(rows,{now,durationMs:d}),lastUpdated:now};
 f['15m'].closedRange={high:103,low:95,knownAt:now-60000,compression:.5};
 const regime={name:'TREND_UP',confidence:90},op=new StrategyEngine().detect('REAL_BARS',regime,f,fx.market,p,now).find(o=>o.strategy==='BREAKOUT');
 assert.ok(f['5m'].atrExpansionRatio>=1.2);assert.ok(op);assert.equal(fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now}).accepted,true);
});
for(const side of ['LONG','SHORT'])test(side+': tick quantization never moves a causal objective farther away',()=>{
 const {op}=fx.pullback(new StrategyEngine(),side),q=side==='LONG'?1:-1,target=op.referenceTarget+q*.00006,source={...op,referenceTarget:target,targetCandidates:[target],exitTargetConstraint:{...op.exitTargetConstraint,price:target}};
 const protection=service('live-orders').entryProtection(source,exchange);assert.ok((protection.targetPrice-target)*q<=1e-10);
 const adjusted={...source,targetCandidates:[protection.targetPrice],referenceTarget:protection.targetPrice};assert.equal(fees.economicViability(adjusted,p,{mode:'PAPER',quantity:10,exchange}).accepted,true);
});

test('incomplete or future causal evidence fails closed without throwing or recreating history',()=>{
 const {op,f,regime}=fx.pullback(new StrategyEngine());
 for(const patch of [{extreme:undefined},{recoveryAt:fx.at+1},{peak:undefined}])assert.equal(alpha.revalidate({...op,setupEvidence:{...op.setupEvidence,...patch}},regime,f,p,fx.at).valid,false);
 const mr={...op,strategy:'MEAN_REVERSION',regime:'RANGE',setupEvidence:{knownAt:fx.at},meanReversionEvidence:{candidateId:'x',direction:'LONG',extremeRsi:20,requiredTrail:5,signalAt:fx.at}};
 assert.equal(alpha.revalidate(mr,{name:'RANGE',confidence:90},f,p,fx.at).valid,false);
 const bo={...op,strategy:'BREAKOUT',setupEvidence:{knownAt:fx.at}};assert.equal(alpha.revalidate(bo,regime,f,p,fx.at).valid,false);
});
