const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy}=require('./helpers');
const Binance=service('binance'),{quantize}=Binance,orders=service('live-orders');

for(const [value,step,direction,expected]of [
 ['123.456','0.01000000','floor','123.45'],['123.456',.01,'round','123.46'],
 ['1.13','.25','floor','1.00'],['1.13','.25','round','1.25'],
 [.0004948,1e-7,'floor','0.0004948'],[.0004948,'1e-7','round','0.0004948'],
 ['0.00049489','0.00000010','floor','0.0004948'],['0.00049489',1e-7,'round','0.0004949'],
 ['1.234e-8','2.5e-10','floor','0.00000001225'],['1.234e-8','2.5e-10','round','0.00000001225'],
 ['1.235e-8','2.5e-10','round','0.00000001225'],['1.238e-8','2.5e-10','round','0.00000001250'],
 [1e-7,1e-7,'floor','0.0000001'],['0.00000009',1e-7,'floor','0.0000000'],
 ['0.00000005',1e-7,'round','0.0000001'],['0.29999999999999999','.1','floor','0.2'],
 [.3,.1,'floor','0.3'],['.863','.001','floor','0.863'],['.28479','.001','floor','0.284'],
 ['12345','1e3','floor','12000'],['12500','1E+3','round','13000'],
 ['9007199254740993','1','floor','9007199254740993'],
])test(`quantize ${value} / ${step} ${direction}: ${expected}`,()=>{
 assert.equal(quantize(value,step,direction),expected);
});

test('floor never rounds a below-grid price/quantity upwards; round retains nearest half-up',()=>{
 for(const step of ['0.1','0.0000001','2.5e-8'])for(const units of [1,7,4948]){
  const s=Number(step),value=(units+.4)*s,floor=Number(quantize(value,step,'floor')),nearest=Number(quantize(value,step,'round'));
  assert.ok(floor<=value);assert.ok(value-floor<s);assert.ok(Math.abs(nearest-value)<=s/2+Number.EPSILON);
 }
});

test('invalid values and increments fail closed with EXCHANGE_FILTER',()=>{
 for(const [value,step,direction]of [[0,.1,'floor'],[-1,.1,'round'],[NaN,.1,'floor'],[Infinity,.1,'floor'],[1,0,'floor'],[1,NaN,'round'],[1,.1,'ceil'],['bad','.1','floor']])
  assert.throws(()=>quantize(value,step,direction),{code:'EXCHANGE_FILTER'});
});

test('scientific quantity increments preserve a valid partial and residual without exceeding the requested reduction',()=>{
 const exchangeSnapshot={step:1e-7,filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'1e-7',minQty:'1e-7',maxQty:'1'}]};
 const result=orders.strategyPartialQuantity({quantity:.000001,remainingQuantity:.000001,exchangeSnapshot},.25);
 assert.equal(result.quantity,.0000002);assert.equal(result.remainingQuantity,.0000008);
 assert.ok(result.quantity<=.000001*.25);
});

test('Binance metadata, public price/quantity adapters and limits retain decimal filter strings',async()=>{
 const b=Object.create(Binance.prototype),filters=[{filterType:'PRICE_FILTER',tickSize:'0.00000010'},
  {filterType:'LOT_SIZE',stepSize:'0.00000010',minQty:'0.00000010',maxQty:'1'}, {filterType:'MIN_NOTIONAL',notional:'0.00000001'}];
 b.read=async method=>{assert.equal(method,'futuresExchangeInfo');return {symbols:[{symbol:'TESTUSDT',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',filters}]};};
 await b.exchangeInfo();const exchange=await b.exchange('TESTUSDT');
 assert.equal(await b.qPrice('TESTUSDT',.0004948),'0.0004948');
 assert.equal(await b.qQty('TESTUSDT',.00049489),'0.0004948');
 assert.equal(exchange.tick,'0.00000010');assert.equal(exchange.step,'0.00000010');
 await b.validate('TESTUSDT','0.0000001','1');
 for(const [quantity,price]of [['0','1'],['0.00000009','1'],['1.0000001','1'],['0.0000001','.01']])
  await assert.rejects(b.validate('TESTUSDT',quantity,price),{code:'EXCHANGE_FILTER'});
});

const at=Date.UTC(2026,9,23,12),p=currentPolicy();
const exchange={tick:1e-7,step:1,filters:[{filterType:'PRICE_FILTER',tickSize:'0.00000010',minPrice:'0.00000010',maxPrice:'1'},
 {filterType:'LOT_SIZE',stepSize:'1',minQty:'1',maxQty:'1000000000'},{filterType:'MIN_NOTIONAL',notional:'5'}],
 brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
function op(side='LONG'){
 const q=side==='LONG'?1:-1,stop=.0005-q*.00002,target=.0005+q*.00005;
 return {id:'small-tick',symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:side,localSetup:{model:p.strategyModel},
  entryReference:.0005,stopPrice:stop,invalidationPrice:stop,referenceTarget:target,targetCandidates:[target],expectedRR:2.5,score:85,
  exitTargetConstraint:{price:target,knownAt:at-1,observedAt:at},spreadPct:.01,quoteVolume:1e9,liquidity:1e9,volatility:1,funding:0,
  validUntil:Date.now()+60000,featuresSnapshot:{exchangeFilters:exchange.filters}};
}
for(const side of ['LONG','SHORT'])test(`${side}: small ticks preserve structural rounding, economics, partials, sizing, Risk and BE`,()=>{
 const o=op(side),before=structuredClone(o),q=side==='LONG'?1:-1;
 const protection=orders.entryProtection(o,exchange);
 assert.ok(protection.stopPrice>0&&protection.targetPrice>0);
 assert.ok((protection.targetPrice-o.referenceTarget)*q<=1e-16,'round towards entry, never stretch the target');
 const economic=service('live-fees').economicViability(o,p,{mode:'PAPER',quantity:1000000,exchange,now:at});
 assert.equal(economic.accepted,true,JSON.stringify(economic));assert.ok(economic.evidence.netOutcomes.netGainLossRatio>=1.5);
 const partial=orders.strategyPartialQuantity({quantity:1000000,remainingQuantity:1000000,exchangeSnapshot:exchange},.25);
 assert.equal(partial.quantity,250000);assert.equal(partial.remainingQuantity,750000);
 assert.ok(economic.evidence.exitPlan.costAdjustedBreakEvenPrice>0);
 const position={side,stopPrice:o.stopPrice,currentStop:o.stopPrice,exchangeSnapshot:exchange};
 const be=economic.evidence.exitPlan.costAdjustedBreakEvenPrice,mark=be+q*.000001;
 const improvement=service('stop-improvement').validateStopImprovement(position,be,{markPrice:mark,filters:exchange.filters});
 assert.equal(improvement.accepted,true);assert.ok(improvement.next>0);
 assert.equal(service('stop-improvement').validateStopImprovement(position,be,{markPrice:be,filters:exchange.filters}).accepted,false);
 const port={mode:'PAPER',state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,
  usedMargin:0,availableRisk:300,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}};
 const risk=new(service('portfolio').PortfolioRiskEngine)(),plan=risk.plan(o,p,port,[],new Map(),exchange);
 assert.equal(plan.accepted,true,plan.reason);
 const final=risk.prepareAdmissionPlan(o,plan,p,port,[],new Map(),exchange);
 assert.equal(final.accepted,true,JSON.stringify(final));assert.ok(final.riskUsd<=100);assert.ok(final.quantity<=plan.quantity);
 assert.deepEqual(o,before);
 assert.throws(()=>orders.entryProtection({...o,stopPrice:2},exchange),{code:'EXCHANGE_FILTER'});
 assert.throws(()=>orders.strategyPartialQuantity({quantity:1,remainingQuantity:1,exchangeSnapshot:exchange},.25),{code:'EXCHANGE_FILTER'});
});

// Frozen geometry from the six audited MEW episodes; no DB read or rewrite.
for(const [id,entry,stop,target]of [
 [438,.000494015245444255,.0004912992813699525,.0004948],
 [440,.00049341511713794,.0004906896385128096,.0004948],
 [454,.0004976514888127,.0004944633216914385,.0004982],
 [478,.000495251561170817,.0004924700974953895,.0004961],
 [482,.0004955517341373431,.0004913347403525324,.0004961],
 [499,.0004950841923394596,.0004905310358643063,.0004961],
])test(`MEWUSDT #${id}: target stays positive; original insufficient path remains rejected`,()=>{
 const o={...op(),entryReference:entry,stopPrice:stop,invalidationPrice:stop,referenceTarget:target,targetCandidates:[target],
  exitTargetConstraint:{price:target,knownAt:at-1,observedAt:at}};
 assert.equal(orders.initialTarget(entry,stop,'LONG',p,o.strategy,exchange,target,o.exitTargetConstraint),target);
 const result=service('live-fees').economicViability(o,p,{mode:'LIVE',fillPrice:entry,exchange,now:at});
 assert.equal(result.accepted,false);assert.equal(result.reason,'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL');
 assert.equal(result.evidence.targetPrice,target);assert.ok(result.evidence.targetMinusPartial<0);
});
// Equivalent decimal metadata accepted elsewhere must preserve exact lot units.
require('node:test').test('lot quantity accepts leading-dot and scientific step without accepting fractional lots',()=>{
 const assert=require('node:assert/strict'),{service}=require('./helpers'),{lotQuantity}=service('live-orders');
 for(const step of ['.001','0.001','1e-3']){
  assert.equal(lotQuantity(1.458,step).steps,1458n);assert.equal(lotQuantity(1.458,step).text,'1.458');
  assert.throws(()=>lotQuantity(1.4581,step),{code:'EXCHANGE_FILTER'});
 }
});
