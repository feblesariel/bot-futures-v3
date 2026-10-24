const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture');
const {assessDepth}=service('binance'),{PortfolioRiskEngine}=service('portfolio');
const risk=new PortfolioRiskEngine();
function book(at=x.now,quantity=100){return {T:at,bids:[[100,quantity],[99.99,quantity]],asks:[[100.01,quantity],[100.02,quantity]]};}
function assess(direction,quantity,extra={}){return assessDepth(book(),{direction,quantity,referencePrice:100.005,maxSpreadPct:.1,staleMs:60000,now:x.now,...extra});}
for(const direction of ['LONG','SHORT'])test(`${direction}: capped public proof keeps the 10% bound and conservative worst price`,()=>{
 const rejected=assess(direction,30);assert.equal(rejected.accepted,false);assert.equal(rejected.maximumExecutableQuantity,20);
 const proof=assess(direction,30,{allowResize:true});assert.equal(proof.accepted,true);assert.equal(proof.quantity,20);
 assert.equal(proof.requestedQuantity,30);assert.equal(proof.reductionQuantity,10);assert.equal(proof.depthParticipation,.1);
 assert.ok(proof.expectedPrice>0);assert.ok(proof.visibleDepthNotional>0);
 assert.equal(assess(direction,3,{allowResize:true}).quantity,3);
});
test('capacity excludes prices that the final worst-price gate would reject',()=>{
 const p=assessDepth({T:x.now,bids:[[100,100]],asks:[[100.01,100],[100.10,100],[100.12,100]]},
  {direction:'LONG',quantity:30,referencePrice:100,maxSpreadPct:.1,staleMs:60000,now:x.now,allowResize:true});
 assert.equal(p.accepted,true);assert.equal(p.maximumExecutableQuantity,20);assert.ok(p.worstPrice<=100.1);
});
for(const change of [b=>b.T=x.now-60001,b=>b.T=x.now+1001,b=>b.bids.reverse(),b=>b.asks[0][0]=99])test(`malformed/stale public depth cannot authorize resize: ${change}`,()=>{
 const b=book();change(b);assert.equal(assessDepth(b,{direction:'LONG',quantity:100,referencePrice:100,maxSpreadPct:.1,staleMs:60000,now:x.now,allowResize:true}).accepted,false);
});
function scenario(capital,side='LONG',fraction=.7,mode='LIVE'){
 const {op,p}=x.opportunity('TREND_PULLBACK',side);op.score=75;
 // This sizing scenario is a NEW causal entry, unlike the shared legacy fixture.
 op.localSetup={...op.localSetup,strategyRevision:p.strategyRevision,entryContract:p.algorithmContract.entryPlanConstruction};
 op.exitTargetConstraint={price:op.referenceTarget,knownAt:x.now-180000,observedAt:x.now};
 const policy={...p,allocatedCapital:capital,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0};
 const port={...x.portfolio(),capital,botEquity:capital,accountEquity:capital,riskBasis:capital,freeCapital:capital,availableRisk:capital*.03};
 const exchange={...x.exchange,mode},before=risk.plan(op,policy,port,[],new Map(),exchange,x.now);
 assert.equal(before.accepted,true,before.reason);
 const reference=op.entryReference,quantity=before.quantity*fraction/2/.1;
 const proof=assessDepth({T:x.now,bids:[[reference-.0001,quantity],[reference-.0002,quantity]],asks:[[reference+.0001,quantity],[reference+.0002,quantity]]},
  {direction:side,quantity:before.quantity,referencePrice:reference,maxSpreadPct:policy.maxSpreadPct,staleMs:60000,now:x.now,allowResize:true});
 op.executionLiquidity=proof;
 const after=risk.plan(op,policy,port,[],new Map(),exchange,x.now);
 return {op,policy,port,exchange,before,after,proof};
}
for(const capital of [300,10000])for(const side of ['LONG','SHORT'])for(const mode of ['PAPER','LIVE'])test(`${capital} ${side} ${mode}: shared planner downsizes and preserves residual sizing, levels and budgets`,()=>{
 const s=scenario(capital,side,.7,mode),{op,before,after,proof}=s;
 assert.equal(after.accepted,true,after.reason);assert.ok(after.quantity<=proof.quantity);assert.ok(after.quantity<before.quantity);
 assert.ok(after.riskUsd<before.riskUsd);assert.ok(after.riskUsd<=capital*.01);assert.ok(after.sizing.effectiveRiskFraction>=.5);
 const stop=op.stopPrice,target=op.referenceTarget;
 const final=risk.prepareAdmissionPlan(op,after,s.policy,s.port,[],new Map(),s.exchange);
 assert.equal(final.accepted,true,JSON.stringify(final));assert.ok(final.quantity<=after.quantity);
 assert.equal(op.stopPrice,stop);assert.equal(op.referenceTarget,target);assert.equal(final.sizing.depthSizing.maximumExecutableQuantity,proof.maximumExecutableQuantity);
});
test('depth reduction cannot bypass the experimental 15% residual risk floor',()=>{
 const {after}=scenario(10000,'LONG',.1);assert.equal(after.accepted,false);
 assert.equal(after.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(after.sizing.depthSizing.finalReason,after.reason);
});
for(const mode of ['PAPER','LIVE'])test(mode+': a depth-capped 20% size survives both planning and final cost/post-fill checks',()=>{
 const s=scenario(10000,'LONG',.2,mode);assert.equal(s.after.accepted,true,s.after.reason);
 assert.ok(s.after.sizing.effectiveRiskFraction<.5);assert.ok(s.after.sizing.effectiveRiskFraction>=.15);
 const final=risk.prepareAdmissionPlan(s.op,s.after,s.policy,s.port,[],new Map(),s.exchange);
 assert.equal(final.accepted,true,final.reason);assert.ok(final.quantity<=s.after.quantity);assert.ok(final.sizing.effectiveRiskFraction>=.15);
});
test('an expired capacity proof fails closed and a new plan cannot grow past its proof',()=>{
 const s=scenario(300);assert.equal(risk.plan(s.op,s.policy,s.port,[],new Map(),s.exchange,x.now+60001).accepted,false);
 s.op.score=85;const stronger=risk.plan(s.op,s.policy,s.port,[],new Map(),s.exchange,x.now);
 assert.ok(!stronger.accepted||stronger.quantity<=s.proof.quantity);
});
test('step size and minimum notional still reject a capped order',()=>{
 const s=scenario(300),exchange={...s.exchange,filters:[{filterType:'LOT_SIZE',stepSize:'1',minQty:'1',maxQty:'1000000'},{filterType:'MIN_NOTIONAL',notional:'100000'}]};
 assert.equal(risk.plan(s.op,s.policy,s.port,[],new Map(),exchange,x.now).accepted,false);
});
test('adaptive preflight uses one public book request, with no retry or private transport',async t=>{
 t.mock.method(Date,'now',()=>x.now);const Binance=service('binance'),adapter=Object.create(Binance.prototype);let requests=0;
 adapter.exchange=async()=>({});adapter.publicRest=async endpoint=>{requests++;assert.match(endpoint,/^\/fapi\/v1\/depth\?/);return book();};
 const proof=await adapter.executionLiquidity('TESTUSDT','LONG',30,{maxSpreadPct:.1},100.005,{allowResize:true});
 assert.equal(proof.accepted,true);assert.equal(proof.quantity,20);assert.equal(requests,1);
});
test('depth lifecycle diagnostics are bounded and retain the eventual approval and terminal evidence',()=>{
 const {appendLifecycle}=service('opportunity-lifecycle');let h={};
 for(let i=0;i<100;i++)h=appendLifecycle(h,[{instance:'one',key:'depth:'+i,type:'DEPTH_SIZING',evidence:{finalReason:'REJECT_'+i}}]);
 h=appendLifecycle(h,[{instance:'one',key:'depth:approved',type:'DEPTH_SIZING',evidence:{finalReason:'APPROVED'}}]);
 h=appendLifecycle(h,[{instance:'one',key:'terminal',type:'OPPORTUNITY_EXECUTED'}]);
 assert.equal(h.lifecycle.filter(e=>e.type==='DEPTH_SIZING').length,9);assert.equal(h.lifecycle.at(-1).type,'OPPORTUNITY_EXECUTED');
 assert.equal(appendLifecycle(h,[h.lifecycle[8]]).lifecycle.length,h.lifecycle.length);
 assert.equal(appendLifecycle(h,[{instance:'one',key:'second-approval',type:'DEPTH_SIZING',evidence:{finalReason:'APPROVED'}}]).lifecycle.length,h.lifecycle.length);
});
test('repeated depth outcomes share one bounded SQL observation across proposal copies',async()=>{
 const {resetModels}=require('./helpers'),Engine=service('engine'),engine=Object.create(Engine.prototype),raw={id:'episode',dbId:1,symbol:'TESTUSDT'};let reads=0;
 resetModels({Opportunity:{findByPk:async()=>{reads++;return {};}}});
 Object.assign(engine,{opportunities:new Map([[raw.id,raw]]),persistenceHealth:()=>({run:async(_,job)=>job()}),updateOpportunityRecord:async()=>{}});
 for(let i=0;i<100;i++)engine.observeOpportunity({...raw},{key:'depth:rejected',type:'DEPTH_SIZING',evidence:{finalReason:'REJECTED'}});
 await Promise.all(engine.observationJobs);assert.equal(reads,1);
 engine.observeOpportunity({...raw},{key:'depth:approved',type:'DEPTH_SIZING',evidence:{finalReason:'APPROVED'}});
 await Promise.all(engine.observationJobs);assert.equal(reads,2);
});
test('a failed optional depth write can retry and never changes financial permission',async()=>{
 const {resetModels}=require('./helpers'),Engine=service('engine'),engine=Object.create(Engine.prototype),op={id:'retry',dbId:1};let reads=0;
 resetModels({Opportunity:{findByPk:async()=>{reads++;if(reads===1)throw Error('simulated DB failure');return {};}}});
 Object.assign(engine,{persistenceHealth:()=>({run:async(_,job)=>job()}),updateOpportunityRecord:async()=>{}});
 const event={key:'depth:rejected',type:'DEPTH_SIZING',evidence:{finalReason:'REJECTED'}};
 engine.observeOpportunity(op,event);await Promise.all(engine.observationJobs);
 engine.observeOpportunity(op,event);await Promise.all(engine.observationJobs);assert.equal(reads,2);assert.equal(engine.databaseBlocked,undefined);
});
