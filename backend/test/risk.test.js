const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service}=require('./helpers');
const {PortfolioRiskEngine,correlationDetails,positionRisk}=service('portfolio');
const {mergePolicy}=service('policy');
const {policyIssues}=service('policy-validation');
const risk=new PortfolioRiskEngine();
const op={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,spreadPct:0.02,funding:0,volatility:1,validUntil:2000};
const base={state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,availableRisk:150,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
const exchange={filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
function plan(portfolio={},policy={},candidate={},positions=[]) {return risk.plan({...op,...candidate},mergePolicy(policy),{...base,...portfolio},positions,new Map(),exchange,1000);}
test('stop defines risk and notional before minimum integer leverage',()=>{
  const p=plan();assert.equal(p.accepted,true);assert.equal(p.riskUsd,50);assert.equal(p.notional,2500);assert.equal(p.leverage,1);
  const wider=plan({}, {}, {stopPrice:96,invalidationPrice:96,targetCandidates:[108.8]});assert.equal(wider.riskUsd,p.riskUsd);assert.equal(wider.notional,1250);
  const marginLimited=plan({freeCapital:1300});assert.equal(marginLimited.leverage,2);
});
test('10000 account rejects 22.53 notional residual after directional cap',()=>{
  const p=plan({longRisk:109.5494});assert.equal(p.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(p.sizing.bindingConstraint,'MAX_DIRECTIONAL_RISK');assert.equal(p.sizing.requestedRiskUsd,50);assert.ok(p.sizing.effectiveRiskFraction<0.01);
});
test('relative policy accepts a small account and rejects capital/step residual',()=>{
  const p=plan({capital:100,riskBasis:100,freeCapital:100,availableRisk:1.5},{},{entryReference:10,stopPrice:9.8,invalidationPrice:9.8,targetCandidates:[10.44]});assert.equal(p.accepted,true);assert.ok(p.notional<100);
  const insufficient=plan({freeCapital:5});assert.equal(insufficient.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(insufficient.sizing.bindingConstraint,'AVAILABLE_CAPITAL');
  const empty=plan({freeCapital:0});assert.equal(empty.reason,'REJECTED_INSUFFICIENT_CAPITAL');assert.equal(empty.sizing.authorizedRiskUsd,0);
  const rounded=risk.plan(op,mergePolicy(),base,[],new Map(),{filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'20',minQty:'1'}]},1000);assert.equal(rounded.accepted,true);assert.ok(rounded.riskUsd<=rounded.sizing.requestedRiskUsd);
});
test('each cap leaves an explicit binding constraint and safe quantity',()=>{
  for(const [constraint,portfolio,policy] of [
    ['MAX_TOTAL_OPEN_RISK',{availableRisk:30},{}],
    ['MAX_DIRECTIONAL_RISK',{longRisk:80},{}],
    ['MAX_STRATEGY_RISK',{strategyRisk:{TREND_PULLBACK:60}},{}],
    ['MAX_SYMBOL_RISK',{}, {maxSymbolRiskPct:0.3}],
  ]) {const p=plan(portfolio,policy);assert.equal(p.accepted,true);assert.equal(p.sizing.bindingConstraint,constraint);assert.ok(p.riskUsd<=30+1e-8);}
});
test('unknown same-side correlation remains null and consumes correlated budget',()=>{
  const p=plan({}, {maxStrategyRiskPct:1.5,maxDirectionalRiskPct:1.5}, {}, [{id:7,symbol:'OTHERUSDT',side:'LONG',strategy:'BREAKOUT',plannedRiskUsd:80}]);
  assert.equal(p.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(p.sizing.bindingConstraint,'MAX_CORRELATED_RISK');assert.equal(p.exposure.pairs[0].correlation,null);assert.equal(p.exposure.pairs[0].positionId,7);assert.equal(p.exposure.pairs[0].conservativeAssumption,true);
});
test('post-fill checks fees, directional/symbol limits, RR and meaningful fraction',()=>{
  const policy=mergePolicy(),p=plan();
  const check=(fields={})=>risk.validatePostFill({op,fillPrice:100,quantity:p.quantity,leverage:p.leverage,policy,portfolio:base,positions:[],featureMap:new Map(),exchange,plan:p,...fields});
  assert.equal(check().accepted,true);
  assert.ok(check({fillPrice:100.1,entryCommission:1}).violations.includes('MAX_RISK_PER_TRADE'));
  assert.ok(check({quantity:0.1}).violations.includes('INSUFFICIENT_MEANINGFUL_RISK'));
  assert.ok(check({portfolio:{...base,longRisk:100}}).violations.includes('MAX_DIRECTIONAL_RISK'));
  assert.ok(check({policy:mergePolicy({maxSymbolRiskPct:0.1})}).violations.includes('MAX_SYMBOL_RISK'));
  assert.ok(check({fillPrice:104}).violations.includes('INVALID_TARGET_OR_RR'));
});
test('known adverse PAPER fill is reserved before size; hard caps stay intact',()=>{
  const policy=mergePolicy(),p=plan(),prepared=risk.preparePaperPlan(op,p,policy,base,[],new Map(),exchange);
  assert.equal(prepared.accepted,true);assert.equal(prepared.sizing.requestedRiskUsd,p.sizing.requestedRiskUsd);assert.ok(prepared.quantity<p.quantity);assert.equal(prepared.estimatedPostFill.accepted,true);
  assert.ok(prepared.estimatedPostFill.actualRisk<=prepared.estimatedPostFill.riskBasisAfterFill*policy.maxRiskPerTradePct/100+1e-8);
});
test('correlation aligns/deduplicates timestamps and never invents missing evidence',()=>{
  const a=Array.from({length:25},(_,i)=>({time:1000+i*3600000,value:(i%5)/100}));
  assert.equal(correlationDetails(a,a.slice(10)).status,'INSUFFICIENT_DATA');
  const b=a.map(x=>({...x,value:x.value*2})).reverse();
  assert.ok(Math.abs(correlationDetails(a,b).value-1)<1e-12);assert.equal(correlationDetails(a,[...b,...b]).sample,25);
  assert.equal(correlationDetails(a,[]).value,null);assert.equal(positionRisk({plannedRiskUsd:0,notional:1000}),0);
});
test('hard counts and leverage must be integers; fraction is validated',()=>{
  for(const freeCapital of [NaN,Infinity,null])assert.equal(plan({freeCapital}).reason,'REJECTED_RISK');
  for(const patch of [{maxOpenPositions:2.5},{maxLeverage:1.5},{minimumEffectiveRiskFraction:0},{minimumEffectiveRiskFraction:1.1}])assert.ok(policyIssues(mergePolicy(patch)).length);
});

test('published numeric strategy bounds are exactly the validation boundaries',()=>{
 const {strategyLimits}=service('policy-validation');
 for(const [key,limit] of Object.entries(strategyLimits).filter(([,x])=>x.min!=null&&x.max!=null)){
  for(const [value,invalid] of [[limit.min,false],[limit.max,false],[limit.min-.001,true],[limit.max+.001,true]]){
   const p=mergePolicy({strategyPolicies:{TREND_PULLBACK:{[key]:value}}});assert.equal(policyIssues(p).some(x=>x.field==='TREND_PULLBACK.'+key),invalid,key+' '+value);
  }
 }
});
