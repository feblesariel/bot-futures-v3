const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row}=require('./helpers'),fx=require('../test-support/causal-fixture');
const evidence=require('../test-support/audited-admission-examples.json'),sync=service('shared-strategy-policy');
const at=Date.UTC(2026,9,24,12,2),qOf=side=>side==='LONG'?1:-1;
const exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
function local(side,mode,{reclaim=104.3}={}){
 const q=qOf(side),engine=new(service('strategies').StrategyEngine)(),p=service('policy').factoryPolicy(mode),f=fx.frames(side,at),market={...fx.market,mode,filters:exchange.filters};
 const regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 f['5m'].ema20=q>0?104:96;f['5m'].ema50=100;
 let result,op;const observations=[];
 for(const [i,[price,rsi,roc]]of [[108,60,1],[102,40,-1],[104,45,-.6],[103.7,43,-.8],[reclaim,46,-.4]].entries()){
  const now=at-4000+i*1000;fx.update(f,q>0?price:200-price,now);f['5m'].rsi=q>0?rsi:100-rsi;f['5m'].roc5=q*roc;
  result=engine.detectDetailed('TESTUSDT',regime,f,market,p,now);op=result.opportunities.find(o=>o.strategy==='TREND_PULLBACK')||op;
  observations.push({at:now,op:result.opportunities.find(o=>o.strategy==='TREND_PULLBACK')});
 }
 return {engine,p,f,regime,market,op,candidate:result.candidates?.find(o=>o.strategy==='TREND_PULLBACK'),result,q,observations};
}
test('factory, validators and parameters are identical across modes, with historical policies unchanged',()=>{
 const p=service('policy').factoryPolicy('PAPER'),l=service('policy').factoryPolicy('LIVE');assert.deepEqual(p,l);
 assert.equal(p.minRiskReward,1.2);assert.equal(p.minimumEffectiveRiskFraction,.15);
 assert.deepEqual(Object.values(p.strategyPolicies).map(s=>s.minScore),Object.keys(p.strategyPolicies).map(k=>k==='MEAN_REVERSION'?68:70));
 for(const mode of ['PAPER','LIVE']){
  assert.deepEqual(service('policy-validation').policyIssues(p,{mode}),[]);
  assert.equal(service('strategy-conditions').breakoutExpansion(mode),1.05);
  assert.equal(p.strategyPolicies.MEAN_REVERSION.partialFraction,.1);
 }
 const old={...p,algorithmContract:{entryPlanConstruction:'CAUSAL_FROZEN_STRUCTURAL_TARGET_NET_RATIO_V1'}};
 const before=JSON.stringify(old);assert.equal(service('strategy-policy-update').readiness(old).ready,false);
 service('strategy-policy-update').configuration(old,'LIVE');assert.equal(JSON.stringify(old),before);
});
for(const side of ['LONG','SHORT']){
 test(side+': earlier local retest, preserved structure and buffered pivot admit economically in both modes',()=>{
  const paper=local(side,'PAPER'),live=local(side,'LIVE');
  for(const x of [paper,live]){
   assert.ok(x.op,JSON.stringify(x.result.outcomes));const o=x.op,e=o.setupEvidence,proof=e.recoveryProof;
   assert.equal(x.observations.slice(0,-1).some(p=>p.op),false,'no entry before observed reclaim');
   assert.ok(x.q*(proof.rebound.price-proof.retest.price)<e.minimumRecovery/2,'the old depth-coupled retest would still wait');
   assert.ok(x.q*(proof.rebound.price-proof.retest.price)>=Math.max(2*proof.noise,.125*proof.retest.atr));
   assert.equal(e.stopReference.basis,'CONFIRMED_RETEST');assert.equal(e.stopReference.anchor,proof.retest.price);
   assert.equal(o.stopPrice,Number(service('pullback-stop').canonical(e.stopReference.anchor-x.q*e.stopReference.buffer)));
   assert.ok(Math.abs(o.entryReference-o.stopPrice)>=.7*x.f['5m'].atr);
   assert.ok(x.q*(o.stopPrice-e.stopReference.originalStop)>0);assert.equal(o.validUntil,e.significantAt+300000);
   const ec=service('live-fees').economicViability(o,x.p,{mode:o.mode,quantity:10,exchange,now:at});
   assert.equal(ec.accepted,true,JSON.stringify(ec.evidence));assert.ok(ec.evidence.netOutcomes.netGainLossRatio>=1.2);
   assert.ok(service('scoring').score(o,{policy:x.p,mode:o.mode,economicResult:ec}).score>=70);
   assert.equal(service('alpha').revalidate(o,x.regime,x.f,x.p,at).valid,true);
  }
  assert.equal(paper.op.stopPrice,live.op.stopPrice);assert.equal(paper.op.referenceTarget,live.op.referenceTarget);
  assert.deepEqual(paper.op.setupEvidence,live.op.setupEvidence);
 });
 test(side+': small pivot clearance keeps the original stop; forged, stale and breached pivots fail closed',()=>{
  const fallback=local(side,'PAPER',{reclaim:104.05});assert.equal(fallback.op,undefined);assert.ok(fallback.candidate);
  assert.equal(fallback.result.outcomes.find(o=>o.strategy==='TREND_PULLBACK').reason,'PULLBACK_ECONOMIC_CANDIDATE');
  assert.equal(fallback.candidate.setupEvidence.stopReference.basis,'CORRECTION_EXTREME');
  assert.equal(fallback.candidate.stopPrice,102*qOf(side)+(side==='LONG'?0:200)-qOf(side)*.9);
  assert.equal(service('live-fees').economicViability(fallback.candidate,fallback.p,{now:at}).accepted,false);
  for(const mode of ['PAPER','LIVE'])for(const change of [
   x=>{x.f['5m'].close=x.op.setupEvidence.recoveryProof.retest.price;},
   x=>{x.f['5m'].lastUpdated=at-60001;},x=>{x.f['5m'].atr*=4;},
   x=>{x.op.setupEvidence.stopReference.anchor+=x.q*.1;},
   x=>{x.op.setupEvidence.recoveryProof.reclaimedAt=at+1;},
   x=>{x.f['5m'].roc5=x.op.setupEvidence.recoveryProof.retest.roc5;},
   x=>{x.f['5m'].rsi=x.op.setupEvidence.recoveryProof.retest.rsi;},
   x=>{x.f['4h'].ema20=x.q>0?90:110;},
  ]){const x=local(side,mode);change(x);assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.p,at).valid,false);}
 });
 test(side+': equivalent execution evidence uses the same Score and financial sizing algorithms',()=>{
  const x=local(side,'PAPER'),risk=new(service('portfolio').PortfolioRiskEngine)();
  const p={...x.p,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0};
  const portfolio={mode:'PAPER',state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,usedMargin:0,
   availableRisk:150,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}};
  const plans=[];
  for(const mode of ['PAPER','LIVE']){
   const o={...structuredClone(x.op),mode},ec=service('live-fees').economicViability(o,p,{mode,quantity:10,exchange,now:at});assert.equal(ec.accepted,true);
   const scored=service('scoring').score(o,{policy:p,mode,economicResult:ec}),plan=risk.plan(scored,p,{...portfolio,mode},[],new Map(),{...exchange,mode},at);
   assert.equal(plan.accepted,true,plan.reason);const final=risk.prepareAdmissionPlan(scored,plan,p,{...portfolio,mode},[],new Map(),{...exchange,mode});
   assert.equal(final.accepted,true,final.reason);assert.ok(final.riskUsd<=plan.riskUsd+1e-8);
   plans.push({score:scored.score,quantity:final.quantity,risk:final.riskUsd,margin:final.margin,leverage:final.leverage});
  }
  assert.deepEqual(plans[0],plans[1]);
 });
 test(side+': final exchange rounding preserves the proven pivot and still rechecks current noise',()=>{
  const x=local(side,'PAPER'),o=x.op,contract={...exchange,filters:exchange.filters.map(f=>f.filterType==='PRICE_FILTER'?{...f,tickSize:'0.003'}:f)};
  const protection=service('live-orders').entryProtection(o,contract);o.stopPrice=protection.stopPrice;o.featuresSnapshot.exchangeFilters=contract.filters;
  assert.equal(service('alpha').revalidate(o,x.regime,x.f,x.p,at).valid,true);
  o.stopPrice+=x.q*.001;assert.equal(service('alpha').revalidate(o,x.regime,x.f,x.p,at).valid,false);
 });
}
for(const c of evidence.riskCases)test(c.symbol+' #'+c.id+': exact archived risk arithmetic and the 15% gate do not imply an execution',()=>{
 const z=c.sizing,unit=z.stopFraction*z.marginAllocation.fillPrice;
 assert.ok(Math.abs(unit*z.quantity-z.authorizedRiskUsd)<1e-9);
 assert.ok(Math.abs(z.authorizedRiskUsd/z.requestedRiskUsd-z.effectiveRiskFraction)<1e-12);
 assert.equal(z.effectiveRiskFraction>=.5,false);assert.equal(z.effectiveRiskFraction>=.15,c.id!==4);
 assert.equal(z.depthSizing.maxParticipation,.1);assert.equal(z.depthSizing.maxSlippagePct,.12);
 // No historical exchange filter/depth/fill is fabricated to label this EXECUTED.
 assert.equal(z.depthSizing.finalReason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');
});
test('ICNT #17 replays its actual Score unchanged; threshold 68 permits Risk evaluation, not a retrospective fill',()=>{
 const snap=evidence.icnt.scoreSnapshot,op={...snap.input,localSetup:snap.input.featuresSnapshot.localSetup};
 const before=JSON.stringify(snap),score=service('scoring').score(op,snap.options);
 assert.equal(score.score,snap.score);assert.equal(score.score,68.03);assert.ok(score.score<70);
 for(const threshold of [70,68]){
  const p=service('policy').factoryPolicy();p.strategyPolicies.MEAN_REVERSION.minScore=threshold;
  const unchanged=service('scoring').score(op,{...snap.options,policy:p,economicResult:{accepted:true,evidence:{
   expectedNetTargetR:op.scoreEconomics.netTargetR,netOutcomes:{netGainLossRatio:op.scoreEconomics.netGainLossRatio}}}});
  assert.equal(unchanged.score,score.score,'the admission threshold never boosts Score');
 }
 assert.ok(score.score>=service('policy').factoryPolicy().strategyPolicies.MEAN_REVERSION.minScore);
 assert.ok(op.scoreEconomics.netGainLossRatio>=1.2);assert.equal(op.scoreEconomics.valid,true);
 assert.ok(Date.parse(evidence.icnt.decisionAt)<Date.parse(evidence.icnt.validUntil));
 assert.equal(evidence.icnt.terminalScore,68.3);assert.equal(evidence.icnt.terminalStatus,'EXPIRED');assert.equal(JSON.stringify(snap),before);
});
for(const strategy of ['MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(strategy+' '+side+': real detector/revalidation parity under equivalent market and cost evidence',()=>{
 const q=qOf(side),results=[];
 for(const mode of ['PAPER','LIVE']){
  const p={...service('policy').factoryPolicy(mode),paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0},engine=new(service('strategies').StrategyEngine)(),f=fx.frames(side,at);
  if(strategy==='MEAN_REVERSION'){
   for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
   Object.assign(f['15m'],{atr:1});Object.assign(f['5m'],{close:100-q*3.5,ema20:100,ema50:100,ema20Slope:0,atr:1,atrPct:1,atrExpansionRatio:1});
   for(const v of Object.values(f))v.closedRange={low:96,high:104,knownAt:at-60000,compression:.5};
  }else Object.assign(f['5m'],{close:q>0?104.5:95.5,atrExpansionRatio:1.06,volumeRatio:1,elapsedFraction:.5});
  let op;const rsis=strategy==='MEAN_REVERSION'?[50,q>0?25:75,q>0?20:80,q>0?28:72]:[q>0?60:40];
  for(const [i,rsi]of rsis.entries()){
   f['5m'].rsi=rsi;for(const v of Object.values(f)){v.lastUpdated=at+i;v.observedAt=at+i;}
   op=engine.detectDetailed('TESTUSDT',service('regime').classify(f),f,{...fx.market,mode,filters:exchange.filters},p,at+i).opportunities.find(o=>o.strategy===strategy)||op;
  }
  assert.ok(op,strategy+' '+mode);assert.equal(service('alpha').revalidate(op,service('regime').classify(f),f,p,at+rsis.length).valid,true);
  const ec=service('live-fees').economicViability(op,p,{mode,quantity:100,exchange,now:at+rsis.length});assert.equal(ec.accepted,true,ec.reason);
  results.push({stop:op.stopPrice,target:op.referenceTarget,score:service('scoring').score(op,{policy:p,mode,economicResult:ec}).score});
 }
 assert.deepEqual(results[0],results[1]);
});
function bot(){
 const p=service('policy').factoryPolicy('PAPER'),l=service('risk-profiles').applyPreset(service('policy').factoryPolicy('LIVE'),'AGGRESSIVE');
 l.minRiskReward=1.5;l.strategyPolicies.MEAN_REVERSION.partialFraction=.25;l.strategyPolicies.MEAN_REVERSION.remainingFraction=.75;l.allocatedCapital=321;
 return row({mode:'PAPER',state:'STOPPED',revision:8,settlementAsset:'USDT',policy:p,paperBalance:9876,environmentPolicies:{PAPER:{policy:structuredClone(p),settlementAsset:'USDT'},LIVE:{policy:l,settlementAsset:'USDC'}}});
}
test('a pure maintenance preview shares strategy values and preserves mode-specific risk, assets, capital and costs',()=>{
 const b=bot(),before=JSON.stringify(b),candidate=sync.preview(b);assert.equal(JSON.stringify(b),before);
 assert.equal(candidate.financialReset,false);assert.equal(candidate.policy.minimumEffectiveRiskFraction,.15);
 const p=candidate.environmentPolicies.PAPER.policy,l=candidate.environmentPolicies.LIVE.policy;
 for(const key of sync.fields)assert.deepEqual(p[key],l[key],key);
 assert.equal(l.riskProfile,'AGGRESSIVE');assert.equal(l.maxRiskPerTradePct,1);assert.equal(l.allocatedCapital,321);
 assert.equal(candidate.environmentPolicies.LIVE.settlementAsset,'USDC');assert.equal(p.riskProfile,'BALANCED');
 const installed={...b,policy:candidate.policy,environmentPolicies:candidate.environmentPolicies};
 const edit=service('policy').mergePolicy({...candidate.policy,strategyPolicies:{...candidate.policy.strategyPolicies,BREAKOUT:{...p.strategyPolicies.BREAKOUT,minScore:72}}});
 const saved=service('policy-context').savedEnvironments(installed,edit);assert.equal(saved.LIVE.policy.strategyPolicies.BREAKOUT.minScore,72);
 assert.equal(saved.LIVE.policy.maxRiskPerTradePct,1);assert.equal(saved.LIVE.policy.allocatedCapital,321);
});
test('controlled synchronization uses one transaction and leaves existing financial/position state untouched',async()=>{
 const b=bot(),candidate=sync.preview(b),events=[];
 resetModels({Configuration:{findOne:async()=>b},Position:{count:async()=>0},Order:{findAll:async()=>[]},Event:{create:async e=>events.push(e)},sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})}});
 const result=await sync.synchronize({strategies:{contexts:new Map(),invalidate(){}},opportunities:new Map()},
  {mode:'PAPER',revision:8,sourceFingerprint:candidate.sourceFingerprint,reviewFingerprint:candidate.reviewFingerprint,confirmation:'SYNC SHARED STRATEGIES'});
 assert.equal(result.success,true);assert.equal(b.state,'STOPPED');assert.equal(b.mode,'PAPER');assert.equal(b.paperBalance,9876);assert.equal(b.revision,9);
 assert.equal(b.environmentPolicies.LIVE.policy.maxRiskPerTradePct,1);assert.equal(events[0].metadata.financialReset,false);
});
for(const reason of ['RUNNING','REVISION','FINGERPRINT','POSITION','ORDER','LOCK'])test('maintenance refuses '+reason+' before a policy write',async()=>{
 const b=bot(),candidate=sync.preview(b),request={mode:'PAPER',revision:8,sourceFingerprint:candidate.sourceFingerprint,reviewFingerprint:candidate.reviewFingerprint,confirmation:'SYNC SHARED STRATEGIES'};
 const engine={execution:{},opportunities:new Map()};let writes=0;b.update=async()=>{writes++;};
 if(reason==='RUNNING')b.state='RUNNING';if(reason==='REVISION')request.revision=7;if(reason==='FINGERPRINT')request.sourceFingerprint='stale';if(reason==='LOCK')engine.execution.lock=true;
 resetModels({Configuration:{findOne:async()=>b},Position:{count:async()=>reason==='POSITION'?1:0},Order:{findAll:async()=>reason==='ORDER'?[{mode:'LIVE',kind:'ENTRY',status:'SUBMITTING'}]:[]},Event:{create:async()=>{writes++;}},sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})}});
 await assert.rejects(sync.synchronize(engine,request));assert.equal(writes,0);
});
