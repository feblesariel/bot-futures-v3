const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers'),fx=require('../test-support/causal-fixture');
const {StrategyEngine}=service('strategies'),alpha=service('alpha'),p=currentPolicy(),at=Date.UTC(2026,9,24,12,2),duration=300000;
const exchange={tick:'0.0001',step:'0.001',filters:[...fx.market.filters,{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'}]};
const sequence=[121,115.8,116.84,116.30,116.86];
// Five closed 5m closes sit above the observed local peak. The 25-minute
// ROC remains negative during a genuine local recovery; no future bar is used.
function fixture(side='LONG',prices=sequence){
 const q=side==='LONG'?1:-1,engine=new StrategyEngine(),f=fx.frames(side,at),regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 Object.assign(f['15m'],{close:q>0?117:83,ema20:q>0?117:83,ema50:q>0?112:88,atr:3});
 const start=Math.floor(at/duration)*duration;
 const rows=Array.from({length:120},(_,i)=>({openTime:start-(119-i)*duration,open:100+i*.1,close:100+i*.1,high:100+i*.1+.5,low:100+i*.1-.5,volume:100}));
 for(let i=114;i<119;i++)Object.assign(rows[i],{open:rows[i].close+10,close:rows[i].close+10,high:rows[i].close+10+.5,low:rows[i].close+10-.5});
 Object.assign(rows.at(-1),{open:prices[0],close:prices[0],high:prices[0],low:prices[0]});
 let op,result,now=at-4000;const observations=[];
 const step=(price,time=now+1000,change=()=>{})=>{
  now=time;const c=rows.at(-1);Object.assign(c,{close:price,high:Math.max(c.high,price),low:Math.min(c.low,price)});
  const source=q>0?rows:rows.map(c=>({...c,open:200-c.open,close:200-c.close,high:200-c.low,low:200-c.high}));
  f['5m']={...service('features').calculate(source,{now,durationMs:duration}),lastUpdated:now};
  for(const tf of ['15m','1h','4h','5mClosed']){f[tf].observedAt=now;f[tf].lastUpdated=now;}
  change(f);result=engine.detectDetailed('TESTUSDT',regime,f,fx.market,p,now);
  const found=result.opportunities.find(o=>o.strategy==='TREND_PULLBACK');op=found||result.candidates?.find(o=>o.strategy==='TREND_PULLBACK')||op;
  observations.push({at:now,price:f['5m'].close,roc5:f['5m'].roc5,rsi:f['5m'].rsi,ema20:f['5m'].ema20,op:found});return found;
 };
 for(const [i,price]of prices.entries())step(price,at-4000+i*1000);
 return {engine,f,regime,get op(){return op;},get result(){return result;},get now(){return now;},step,observations,q,rows};
}
function economic(op,now){return service('live-fees').economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now});}

for(const side of ['LONG','SHORT']){
 test(side+': actual OHLC indicators prove local reclaim before the unchanged ROC anchor can confirm',()=>{
  const x=fixture(side),o=x.op;assert.ok(o);
  assert.equal(x.observations.filter(t=>t.op).length,1);assert.equal(x.observations.at(-1).at,o.timestamp);
  assert.ok(x.observations.every(t=>x.q*t.roc5<0),'the old positive ROC gate rejects every observed point');
  assert.equal(o.setupEvidence.confirmationPath,'LOCAL_RETEST_RECLAIM');
  assert.ok(x.q*(x.f['5m'].close-x.f['5m'].ema20)>0);assert.ok(side==='LONG'?x.f['5m'].rsi>=48:x.f['5m'].rsi<=52);
  const e=o.setupEvidence,proof=e.recoveryProof;
  assert.ok(e.peakAt<e.extremeAt&&e.extremeAt<proof.rebound.at&&proof.rebound.at<proof.retest.at&&proof.retest.at<proof.reclaimedAt);
  assert.ok(e.significantAt<=e.extremeAt);assert.ok(e.minimumRecoveryAt<=proof.reclaimedAt);
  assert.ok(x.q*(proof.rebound.price-proof.retest.price)>=e.minimumRecovery/2);
  assert.ok(x.q*(proof.retest.price-e.extreme)>proof.noise);
  const r=economic(o,x.now);assert.equal(r.accepted,true,JSON.stringify(r));assert.ok(r.evidence.netOutcomes.netGainLossRatio>=1.5);
  const scored=service('scoring').score(o,{policy:p,mode:'PAPER',economicContext:{quantity:10,exchange,now:x.now}});assert.ok(scored.score>=70);
  assert.equal(alpha.revalidate(o,x.regime,x.f,p,x.now).valid,true);
  console.log(JSON.stringify({side,entry:o.entryReference,stop:o.stopPrice,target:o.referenceTarget,depthATR:e.depth/e.atr5m,recoveryPct:100*x.q*(o.entryReference-e.extreme)/e.depth,
   netRR:r.evidence.netOutcomes.netGainLossRatio,score:scored.score,oldSignals:0,newSignals:1}));
 });
 test(side+': first bounce alone, one/two ticks and repeated observations do not manufacture a certificate',()=>{
  for(const prices of [[121,115.8,116.84],[121,120.9999,121],[121,120.9998,121],[117,116.8,116.9],[121,115.8,116.84,116.83,116.86]]){
   const x=fixture(side,prices);assert.equal(x.op,undefined);assert.equal(x.engine.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
  }
  const x=fixture(side,[121,115.8,116.84]);
  x.step(116.30,x.now);x.step(116.86,x.now);assert.equal(x.op,undefined,'same source timestamp cannot supply distinct causal legs');
 });
 test(side+': ongoing correction replaces the extreme and cannot reuse the previous rebound',()=>{
  const x=fixture(side,[121,115.8,116.84,115.7,116.86]);assert.equal(x.op,undefined);
  const e=x.engine.pullbackTrace.triggered('TESTUSDT');assert.equal(e.extreme,x.q>0?115.7:84.3);assert.equal(e.recoveryProof,null);
 });
 test(side+': significant but shallow correction still fails economics; no SL or target is rescued',()=>{
  const x=fixture(side,[117,115.8,116.35,116.10,116.37]),o=x.op;assert.ok(o);
  const before=structuredClone(o),r=economic(o,x.now);assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
  assert.deepEqual(o,before);assert.equal(o.referenceTarget,side==='LONG'?117:83);
 });
 test(side+': advanced recovery keeps identity/geometry but loses economic room',()=>{
  const x=fixture(side),before={id:x.op.id,until:x.op.validUntil,stop:x.op.stopPrice,target:x.op.referenceTarget},next=x.step(118.4);
  assert.ok(next);assert.deepEqual({id:next.id,until:next.validUntil,stop:next.stopPrice,target:next.referenceTarget},before);
  const r=economic(next,x.now);assert.equal(r.accepted,false);assert.equal(r.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
 });
 test(side+': frozen certificate and all essential current gates are revalidated',()=>{
  for(const change of [m=>{m.roc5=side==='LONG'?-10:10;},m=>{m.rsi=side==='LONG'?0:100;},m=>{m.ema20=m.ema50-xsign(side);},m=>{m.volumeRatio=.001;},m=>{m.ema20Slope=-xsign(side);}]){
   const x=fixture(side),before=structuredClone(x.op.setupEvidence);change(x.f['5m']);
   assert.equal(alpha.revalidate(x.op,x.regime,x.f,p,x.now).valid,false);assert.deepEqual(x.op.setupEvidence,before);
  }
 });
 test(side+': a lost reclaim is transient; a breached observed higher low/lower high is terminal',()=>{
  const x=fixture(side),o=x.op,before=structuredClone(o.setupEvidence),id=o.id,until=o.validUntil;
  x.step(116.83);assert.equal(x.result.opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);
  assert.equal(x.engine.alphaPending.get('TESTUSDT:TREND_PULLBACK').raw.id,id);
  const again=x.step(116.86);assert.equal(again.id,id);assert.equal(again.validUntil,until);assert.deepEqual(again.setupEvidence,before);
  x.step(116.29);assert.match(x.result.outcomes.find(o=>o.strategy==='TREND_PULLBACK').reason,/PULLBACK_LOCAL_STRUCTURE_BREACHED/);
  assert.equal(x.engine.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);assert.equal(x.engine.pullbackTrace.states.has('TESTUSDT'),false);
  assert.equal(x.step(116.86),undefined,'no resurrection from the broken certificate');
 });
 test(side+': structural invalidation, volatility expansion, stale/incomplete data and expiry cannot enter',()=>{
  for(const change of [x=>{x.f['5m'].close=x.op.stopPrice;},x=>{x.f['5m'].atr*=2;},x=>{x.f['5m'].atr*=3;},x=>{x.f['5m'].lastUpdated=x.now-60001;},x=>{delete x.f['5m'].rsi;},x=>{x.f['4h'].ema20=x.q>0?90:110;}]){
   const x=fixture(side),before={stop:x.op.stopPrice,target:x.op.referenceTarget};change(x);
   assert.equal(alpha.revalidate(x.op,x.regime,x.f,p,x.now).valid,false);assert.deepEqual({stop:x.op.stopPrice,target:x.op.referenceTarget},before);
  }
  const x=fixture(side);assert.equal(alpha.revalidate(x.op,x.regime,x.f,p,x.op.validUntil).valid,false);
 });
 test(side+': insufficient Score stays insufficient despite a valid local recovery',()=>{
  const x=fixture(side),weak={...x.op,regimeConfidence:10,liquidityQuality:0},score=service('scoring').score(weak,{policy:p,mode:'PAPER',economicContext:{quantity:10,exchange,now:x.now}});
  assert.ok(score.score<70);assert.equal(p.minScore,70);assert.equal(p.minRiskReward,1.2);
  const portfolio={mode:'PAPER',state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,usedMargin:0,
   availableRisk:300,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}};
  const plan=new(service('portfolio').PortfolioRiskEngine)().plan(score,p,portfolio,[],new Map(),exchange,x.now);
  assert.equal(plan.accepted,false);assert.equal(plan.reason,'REJECTED_LOW_SCORE');
 });
 test(side+': restart preserves identity/TTL but never infers local continuity during downtime',()=>{
  const x=fixture(side),o=x.op,record={id:42,status:'WATCHING',symbol:o.symbol,strategy:o.strategy,direction:o.direction,regime:o.regime,features:o.featuresSnapshot,
   detectedAt:new Date(o.timestamp),validUntil:new Date(o.validUntil),entryReference:String(o.entryReference),stopPrice:service('pullback-stop').canonical(o.stopPrice),invalidationPrice:service('pullback-stop').canonical(o.stopPrice),targetPrice:String(o.referenceTarget),
   decisionHistory:{activeInstance:o.id}};
  const restored=alpha.restore(record,x.now);assert.ok(restored);restored.spreadPct=fx.market.spreadPct;assert.equal(restored.id,o.id);assert.equal(restored.validUntil,o.validUntil);
  assert.equal(alpha.revalidate(restored,x.regime,x.f,p,x.now).valid,false);
  x.f['5m'].roc5=x.q*.1;assert.equal(alpha.revalidate(restored,x.regime,x.f,p,x.now).valid,true);
  assert.equal(restored.stopPrice,o.stopPrice,'DECIMAL storage and engine restore retain the canonical pivot');
  const planner=new(service('portfolio').PortfolioRiskEngine)(),financial={...require('../test-support/scalping-fixture').portfolio(),mode:'PAPER',state:'NORMAL'};
  // Hold current market/quality evidence fixed: only the restored stop is under
  // test here. A restart does not promise the same liquidity or sizing later.
  const plans=[o,restored].map(op=>planner.plan({...o,stopPrice:op.stopPrice,score:85},p,financial,[],new Map(),exchange,x.now));
  for(const plan of plans)assert.equal(plan.accepted,true,plan.reason);
  assert.equal(plans[0].quantity,plans[1].quantity);assert.equal(plans[0].riskUsd,plans[1].riskUsd);
 });
 test(side+': rolling the ROC anchor cannot create a fresh local confirmation',()=>{
  const x=fixture(side);x.f['5m'].openTime+=duration;x.f['5m'].roc5=x.q*-.001;
  assert.equal(alpha.revalidate(x.op,x.regime,x.f,p,x.now).valid,false);
 });
 test(side+': a broken certificate cannot be rescued by positive ROC or forged/future evidence',()=>{
  const x=fixture(side),proof=x.op.setupEvidence.recoveryProof;
  x.f['5m'].close=proof.retest.price-x.q*.01;x.f['5m'].roc5=x.q*.1;
  assert.match(alpha.revalidate(x.op,x.regime,x.f,p,x.now).reason,/PULLBACK_LOCAL_STRUCTURE_BREACHED/);
  const fresh=fixture(side);
  for(const patch of [{model:'unknown'},{reclaimedAt:fresh.now+1},{retest:{...proof.retest,at:proof.rebound.at}}]){
   const bad={...fresh.op,setupEvidence:{...fresh.op.setupEvidence,recoveryProof:{...fresh.op.setupEvidence.recoveryProof,...patch}}};
   assert.equal(alpha.revalidate(bad,fresh.regime,fresh.f,p,fresh.now).valid,false);
  }
  delete fresh.f['1h'].ema50;assert.equal(alpha.revalidate(fresh.op,fresh.regime,fresh.f,p,fresh.now).valid,false);
 });
}
function xsign(side){return side==='LONG'?1:-1;}

test('bad timestamps do not credit history and serialized evidence contains no mutable trace state',()=>{
 const x=fixture(),saved=structuredClone(x.op.setupEvidence);assert.equal(Object.hasOwn(saved,'localRecovery'),false);
 const trace=x.engine.pullbackTrace;
 x.f['5m'].lastUpdated=x.now+1;assert.equal(trace.observe('TESTUSDT','LONG',x.f,x.now,fx.market).stage,'CONTEXT_UNAVAILABLE');
 assert.deepEqual(x.op.setupEvidence,saved);assert.equal(trace.states.has('TESTUSDT'),false);
});

test('missing indicators during the retest cannot be filled in retroactively to create a certificate',()=>{
 const x=fixture('LONG',[121,115.8,116.84]);
 x.step(116.30,x.now+1000,f=>{delete f['5m'].rsi;});assert.equal(x.op,undefined);
 assert.equal(x.step(116.86),undefined);
});

for(const side of ['LONG','SHORT'])test(side+': full isolated PAPER uses the new causal path through Score, Risk, fill, partial, BE and closure',async()=>{
 await require('../test-support/stable-paper-flow').runPaperFlow({side,localRecovery:true,datetimeRoundTrip:true,decisionFlow:true});
});

test('last-mile PAPER guard rejects a locally broken recovery: zero fill and no installation of protections',async()=>{
 const Engine=service('engine'),original=Engine.prototype.prepareEntryAdmission;let engine;
 Engine.prototype.prepareEntryAdmission=async function(position,...args){
  engine=this;const check=await original.call(this,position,...args);
  // The happy-path fixture asserts every validation succeeds. Use the actual
  // guard for this adverse update after preparation, before atomic PAPER fill.
  this.validateOpportunity=Engine.prototype.validateOpportunity.bind(this);
  const pending=[...this.strategies.alphaPending.values()].find(v=>v.raw.strategy==='TREND_PULLBACK').raw;
  const m=this.market.features(position.symbol)['5m'];m.close=pending.setupEvidence.recoveryProof.retest.price-.01;
  return check;
 };
 try{
  await assert.rejects(require('../test-support/stable-paper-flow').runPaperFlow({localRecovery:true}),error=>
   error.code==='REJECTED_ENTRY_ADMISSION'&&error.postNotSent===true&&error.admissionReason==='FROZEN_STOP_NOISE_INSUFFICIENT');
  assert.equal((await require('../src/models').Fill.findAll()).length,0);
  assert.equal((await require('../src/models').Order.findAll()).some(o=>['SL','TP'].includes(o.kind)),false);
  assert.equal(engine.strategies.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);assert.equal(engine.strategies.pullbackTrace.states.has('TESTUSDT'),false);
 }finally{Engine.prototype.prepareEntryAdmission=original;}
});
