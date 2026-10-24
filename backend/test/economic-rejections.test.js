const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const fees=service('live-fees'),observation=service('decision-observability'),p=currentPolicy(),at=Date.UTC(2026,9,23,12);
const exchange={tick:'0.01',filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'}]};
function op(side='LONG',distance=5){
 const q=side==='LONG'?1:-1,target=100+q*distance;
 return {id:'episode',dbId:42,symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:side,entryReference:100,stopPrice:100-q*2,
  referenceTarget:target,targetCandidates:[target],exitTargetConstraint:{price:target,knownAt:at-1,observedAt:at},
  spreadPct:.01,quoteVolume:1e9,liquidity:1e9,volatility:1,funding:0,featuresSnapshot:{exchangeFilters:exchange.filters}};
}
function evaluate(o,mode='LIVE',patch={},context={}){return fees.economicViability(o,{...p,...patch},{mode,exchange,quantity:10,fillPrice:100,now:at,...context});}
function rejected(o,result,reason){
 assert.equal(result.accepted,false);assert.equal(result.reason,reason);
 const e=result.evidence;assert.equal(e.entryReference,100);assert.equal(e.stopPrice,o.stopPrice);assert.equal(e.plannedTarget,o.referenceTarget);
 assert.equal(e.quantity,10);assert.equal(e.minRiskReward,1.2);assert.ok(e.rejectionCause);
 const detail=observation.netEconomicsRejection(o,e,reason);
 assert.equal(detail.reason,reason);assert.equal(detail.opportunityId,42);assert.equal(detail.economics.rejectionCause,e.rejectionCause);
 assert.equal(service('opportunity-funnel').cause(reason),'economics');
 return detail;
}

for(const side of ['LONG','SHORT'])for(const mode of ['PAPER','LIVE']){
 test(`${mode} ${side}: projected fill at/past target has its own cause and frozen geometry`,()=>{
  for(const distance of [-.1,0]){
   const o=op(side,distance),before=structuredClone(o),result=evaluate(o,mode);
   const d=rejected(o,result,'ECONOMIC_TARGET_ALREADY_REACHED');
   assert.equal(d.projectedFillAtRejection,mode==='PAPER'?service('paper-costs').projectedPaperFill(o,p).entry:100);
   assert.ok(result.evidence.plannedTargetDistance<=0);assert.deepEqual(o,before);
  }
 });
 test(`${mode} ${side}: target before/equal to mandatory partial stays rejected with usable distances`,()=>{
  for(const distance of [1.4,1.5]){
   const o=op(side,distance),before=structuredClone(o),result=evaluate(o,mode);
   const d=rejected(o,result,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
   assert.equal(d.partialPriceAtRejection,100+(side==='LONG'?1:-1)*1.5);
   assert.ok(d.targetMinusPartial<=0);assert.equal(result.evidence.partialQuantity,2.5);assert.equal(result.evidence.finalQuantity,7.5);
   assert.deepEqual(o,before);
  }
 });
 test(`${mode} ${side}: valid geometry but insufficient net RR retains full costs and outcome ratio`,()=>{
  const o=op(side,3),result=evaluate(o,mode),d=rejected(o,result,'NET_RISK_REWARD_INSUFFICIENT');
  assert.ok(d.economics.netOutcomes.netGainLossRatio>0&&d.economics.netOutcomes.netGainLossRatio<1.2);
  assert.ok(d.economics.expectedRoundTripCostsUsd>0);assert.equal(d.economics.admissionCriterion.minimum,1.2);
 });
 test(`${mode} ${side}: an admissible plan keeps the original economics and all frozen levels`,()=>{
  const o=op(side),before=structuredClone(o),result=evaluate(o,mode),e=result.evidence;
  assert.equal(result.accepted,true,result.reason);assert.equal(e.exitPlan.partialFraction,.25);assert.equal(e.exitPlan.partialAtR,.75);
  assert.equal(e.targetPrice,o.referenceTarget);assert.ok(e.netOutcomes.netGainLossRatio>=1.5);assert.deepEqual(o,before);
 });
}

test('actual invalid fee evidence is distinct from a target/partial geometry failure',()=>{
 const o=op(),r=evaluate(o,'LIVE',{liveFeeEstimatePct:NaN});rejected(o,r,'ECONOMIC_COST_EVIDENCE_INVALID');
 assert.equal(r.evidence.rejectionCause,'FEE_ESTIMATE_INVALID');
});
test('invalid PAPER cost inputs fail closed as cost evidence errors',()=>{
 for(const patch of [{paperSlippagePct:NaN},{paperAdaptiveSlippageMaxPct:NaN}]){
  const r=evaluate(op(),'PAPER',patch);rejected(op(),r,'ECONOMIC_COST_EVIDENCE_INVALID');
  assert.equal(r.evidence.rejectionCause,'PAPER_COST_CALCULATION_NON_FINITE');
 }
 const r=evaluate({...op(),costMultiplier:.5},'PAPER');rejected(op(),r,'ECONOMIC_COST_EVIDENCE_INVALID');
 assert.equal(r.evidence.rejectionCause,'PAPER_COST_CONTEXT_INVALID');
});
test('invalid stop and unresolved frozen target are geometry errors, not invented costs',()=>{
 const wrongStop={...op(),stopPrice:101},r=evaluate(wrongStop);rejected(wrongStop,r,'ECONOMIC_GEOMETRY_INVALID');
 const invalidConstraint={...op(),exitTargetConstraint:{price:105,knownAt:at+1,observedAt:at}},r2=evaluate(invalidConstraint);
 rejected(invalidConstraint,r2,'ECONOMIC_GEOMETRY_INVALID');assert.equal(r2.evidence.rejectionCause,'TARGET_RESOLUTION_INVALID');
});
test('invalid partial policy and Binance partial limits remain separate rejected cases',()=>{
 const bad=currentPolicy();bad.strategyPolicies.TREND_PULLBACK.partialFraction=1;
 const r=fees.economicViability(op(),bad,{mode:'LIVE',quantity:10,fillPrice:100,exchange,now:at});
 rejected(op(),r,'ECONOMIC_EXIT_PLAN_INVALID');assert.equal(r.evidence.rejectionCause,'PARTIAL_FRACTION_INVALID');
 const lot={...exchange,step:'1',filters:[...exchange.filters,{filterType:'LOT_SIZE',stepSize:'1',minQty:'1',maxQty:'100'}]};
 const small=evaluate(op(),'LIVE',{}, {quantity:1,exchange:lot});assert.equal(small.reason,'ECONOMIC_PARTIAL_QUANTITY_INVALID');
 assert.equal(small.evidence.quantity,1);assert.equal(small.evidence.stopPrice,98);
});
test('legacy rejection codes keep their presentation and economic funnel category without rewriting history',()=>{
 const view=service('decision-view');
 for(const reason of ['ECONOMIC_EXIT_PLAN_INVALID','ECONOMIC_COST_EVIDENCE_INVALID','ECONOMIC_PARTIAL_QUANTITY_INVALID',
  'ECONOMIC_TARGET_ALREADY_REACHED','ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','ECONOMIC_GEOMETRY_INVALID','NET_RISK_REWARD_INSUFFICIENT']){
  assert.ok(view.resultNames[reason]);assert.ok(!view.presentationText(reason).includes(reason));
  const old={at,entryReference:100,targetPrice:101,quantity:1};
  assert.ok(observation.netEconomicsRejection(op(),old,reason));assert.deepEqual(old,{at,entryReference:100,targetPrice:101,quantity:1});
  const record={id:42,strategy:'TREND_PULLBACK',status:reason,score:75,detectedAt:new Date(at-1000),finalizedAt:new Date(at),
   validUntil:new Date(at+300000),decisionHistory:{activeInstance:'episode',terminal:{at:new Date(at).toISOString(),code:reason,reason},
    lifecycle:[{instance:'episode',type:'OPPORTUNITY_REJECTED',at:new Date(at).toISOString(),code:reason}]},portfolio:{plan:{accepted:false,reason}}};
  const detail=view.detail(record);assert.equal(detail.checklist.find(c=>c.key==='economics').state,'FAIL');
  assert.equal(detail.checklist.find(c=>c.key==='risk').state,'NOT_EVALUATED');
 }
 assert.equal(observation.netEconomicsRejection(op(),{at},'REJECTED_STALE'),null);
});
