const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),fx=require('../test-support/causal-fixture');
const {StrategyEngine}=service('strategies'),fees=service('live-fees'),score=service('scoring').score;
// Exact old freeze behavior: the constructor previously returned even an
// unaffordable proposal. Everything else, including costs and stops, is shared.
const {FrozenBaseline}=require('../test-support/pullback-replay.cjs');
function replay(side,prices,Engine=StrategyEngine,{atr=2,spread=.01,breakContext=false}={}){
 const p=currentPolicy(),e=new Engine(),q=side==='LONG'?1:-1,now=fx.at+120000,f=fx.frames(side,now),rows=[];
 for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:q>0?106:94,ema50:100,ema20Slope:q*2});
 Object.assign(f['5m'],{atr,ema20:q>0?105.5:94.5,ema50:100,ema20Slope:q*.3,roc5:q,rsi:q>0?60:40});
 // SHORT local EMA20 must remain below EMA50 as well as the price.
 Object.assign(f['15m'],{close:q>0?106:94,ema20:q>0?106:94,atr});
 const market={...fx.market,spreadPct:spread,mode:'PAPER'},regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 for(const [i,price]of prices.entries()){
  const at=now-(prices.length-1-i)*1000;fx.update(f,q>0?price:200-price,at);
  f['5m'].rsi=q>0?[65,45,58,52,60][i]:100-[65,45,58,52,60][i];f['5m'].roc5=q*[1,-1,.8,.2,1][i];
  if(breakContext&&i===prices.length-1)f['4h'].ema20=f['4h'].ema50;
  const r=e.detectDetailed('TESTUSDT',regime,f,market,p,at),o=r.opportunities.find(o=>o.strategy==='TREND_PULLBACK');
  rows.push({at,op:o,candidate:r.candidates?.find(o=>o.strategy==='TREND_PULLBACK'),outcome:r.outcomes.find(o=>o.strategy==='TREND_PULLBACK')});
 }
 return {p,e,f,market,regime,rows,now,q};
}
for(const side of ['LONG','SHORT'])test(side+': unaffordable classical bounce cannot freeze out a later genuine financeable retest',()=>{
 const prices=[110,105,106.7,105.8,106.75],old=replay(side,prices,FrozenBaseline),next=replay(side,prices);
 assert.ok(old.rows[2].op);assert.equal(fees.economicViability(old.rows[2].op,old.p,{now:old.rows[2].at}).accepted,false);
 assert.equal(next.rows[2].op,undefined);assert.ok(next.rows[2].candidate);assert.equal(next.rows[2].outcome.reason,'PULLBACK_ECONOMIC_CANDIDATE');
 const a=old.rows.at(-1).op,b=next.rows.at(-1).op;assert.ok(a);assert.ok(b,JSON.stringify(next.rows.at(-1).outcome));
 assert.equal(a.setupEvidence.stopReference.basis,'CORRECTION_EXTREME');assert.equal(b.setupEvidence.stopReference.basis,'CONFIRMED_RETEST');
 assert.equal(a.referenceTarget,b.referenceTarget);assert.equal(b.referenceTarget,side==='LONG'?110:90);
 assert.equal(b.setupEvidence.recoveryProof.retest.price,side==='LONG'?105.8:94.2);
 const econ=fees.economicViability(b,next.p,{now:next.now});assert.equal(econ.accepted,true,econ.reason);assert.ok(econ.evidence.netOutcomes.netGainLossRatio>=1.2);
 assert.ok(score(b,{policy:next.p,economicResult:econ}).score>=70);
 assert.equal(fees.economicViability(a,old.p,{now:old.now}).accepted,false);
 assert.equal(next.e.revalidateOpportunity(b,next.regime,next.f,next.p,next.now).valid,true);
 assert.ok(b.validUntil<=b.setupEvidence.significantAt+next.p.opportunityTtlMinutes*60000);
});
for(const side of ['LONG','SHORT'])for(const [name,prices,opts]of [
 ['shallow',[107,105,105.6,105.3,105.65],{}],
 ['no retest',[110,105,106.7,106.72,106.75],{}],
 ['new extreme',[110,105,106.7,104.9,106.75],{}],
 ['opposed context',[110,105,106.7,105.8,106.75],{breakContext:true}],
 ['adverse costs',[110,105,106.7,105.8,106.75],{spread:2}],
])test(side+' holdout '+name+': no executable candidate manufactured',()=>{
 const x=replay(side,prices,StrategyEngine,opts);assert.equal(x.rows.at(-1).op,undefined);
});
for(const side of ['LONG','SHORT'])test(side+' separate positive sequence: independently observed deeper retest has legitimate economic room',()=>{
 const x=replay(side,[112,106.5,108.25,107.1,108.3]),b=x.rows.at(-1).op;
 assert.ok(b);assert.equal(b.setupEvidence.stopReference.basis,'CONFIRMED_RETEST');
 assert.equal(b.referenceTarget,side==='LONG'?112:88);
 const e=fees.economicViability(b,x.p,{now:x.now});assert.equal(e.accepted,true,e.reason);
 assert.ok(e.evidence.netOutcomes.netGainLossRatio>=1.2);
 assert.equal(x.e.revalidateOpportunity(b,x.regime,x.f,x.p,x.now).valid,true);
});
for(const side of ['LONG','SHORT'])test(side+' observation retries cannot renew the original significant-correction deadline',()=>{
 const x=replay(side,[110,105,106.7]),before=x.rows.at(-1).candidate;assert.ok(before);
 const significant=before.setupEvidence.significantAt,at=significant+x.p.opportunityTtlMinutes*60000;
 fx.update(x.f,before.entryReference,at);x.f['5m'].openTime=Math.floor(at/300000)*300000;
 const r=x.e.detectDetailed('TESTUSDT',x.regime,x.f,x.market,x.p,at);
 assert.equal(r.opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);
 assert.equal(r.outcomes.find(o=>o.strategy==='TREND_PULLBACK').reason,'PULLBACK_CANDIDATE_EXPIRED');
 assert.equal(x.e.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
 assert.equal(x.e.pullbackTrace.triggered('TESTUSDT').significantAt,significant);
});
test('offline replay refuses out-of-order and future observations',()=>{
 const run=require('../test-support/pullback-replay.cjs').replay;
 const x=replay('LONG',[110,105,106.7]),point={at:x.now,symbol:'TESTUSDT',features:x.f,market:x.market,regime:x.regime};
 assert.throws(()=>run([point,{...point,at:point.at-1}]),/chronological/);
 const f=structuredClone(x.f);f['4h'].lastUpdated=x.now+1;
 assert.throws(()=>run([{...point,features:f}]),/future/);
});
test('NO_SETUP persists compact candidate economics and cannot create an executable opportunity',async()=>{
 const {resetModels}=require('./helpers'),Engine=service('engine'),x=replay('LONG',[110,105,106.7]);
 const d=x.rows.at(-1).outcome,created=[],bot={mode:'PAPER',settlementAsset:'USDT',policy:x.p};
 resetModels({Decision:{create:async data=>{created.push(structuredClone(data));return data;}}});
 const engine=Object.create(Engine.prototype);Object.assign(engine,{journalSlots:new Map(),universe:new Map(),config:async()=>bot,
   policy:()=>x.p,measurementContext:async b=>b,persistenceHealth:()=>({run:async(_context,work)=>work()})});
 await engine.journal('TESTUSDT',null,'NO_SETUP',[d.reason],{...x.f,setupTrace:d.setupTrace,candidateEvaluation:d.candidateEvaluation},x.regime);
 assert.equal(created.length,1);assert.equal(created[0].opportunityId,null);
 assert.equal(created[0].status,'NO_SETUP');assert.deepEqual(created[0].features.candidateEvaluation,d.candidateEvaluation);
 assert.equal(created[0].features['5m'],undefined,'routine journal remains compact');
 assert.equal(created[0].features.candidateEvaluation.accepted,false);
 assert.equal(x.e.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
});
