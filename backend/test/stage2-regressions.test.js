const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),data=require('../test-support/stage2-regressions.json');
const near=(a,b,tolerance=1e-9)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);
test('WOO #11: exact frozen profile, quality, spread multiplier, depth, lot and 1x sizing',()=>{
 const w=data.woo,z=w.allocation.sizing,base=z.riskBasis,policy=w.policy;
 near(base*.005,50.32777772368653);near(service('scalping').qualityMultiplier(w.score,68),.4758823529411767);
 near(base*.005*.4758823529411767*.8,z.requestedRiskUsd);
 const financial={mode:'PAPER',state:'NORMAL',capital:base,botEquity:base,accountEquity:base,riskBasis:base,freeCapital:base,usedMargin:0,
  availableRisk:base*.015,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}};
 const plan=new(service('portfolio').PortfolioRiskEngine)().plan({...w.opportunity,score:w.score},policy,financial,[],new Map(),w.filters,w.opportunity.executionLiquidity.at+657);
 assert.equal(plan.accepted,true,plan.reason);assert.equal(plan.quantity,27904);assert.equal(plan.leverage,1);near(plan.margin,298.5728);near(plan.riskUsd,4.46464);
 assert.equal(plan.sizing.bindingConstraint,'EXECUTABLE_DEPTH');near(plan.sizing.effectiveRiskFraction,.2330178037419344);
 assert.ok(plan.sizing.effectiveRiskFraction>=.15&&plan.sizing.effectiveRiskFraction<.5);assert.ok(plan.riskUsd<=base*policy.maxRiskPerTradePct/100);
 assert.equal(plan.sizing.marginAllocation.bindingConstraint,null);assert.ok(plan.sizing.marginAllocation.budget>plan.margin*30);
});
test('WOO frozen proof admits only one tick level inside 0.12%, regardless of requested book width',()=>{
 const w=data.woo,d=w.opportunity.executionLiquidity,tick=Number(w.filters.tick),lowest=d.referencePrice*(1-d.maxSlippagePct/100);
 assert.ok(w.fill>=lowest);assert.ok(w.fill-tick<lowest);near(d.visibleDepthNotional,d.visibleQuantity*w.fill);
 // This is an inferred executable level, NOT an invented historical 20-level
 // book. Opposite-side quantity is synthetic and irrelevant to SHORT capacity.
 const book={T:d.at,bids:[[w.fill,d.visibleQuantity],[w.fill-tick,1e9]],asks:[[d.referencePrice,1]]};
 const result=service('binance').assessDepth(book,{direction:'SHORT',quantity:d.requestedQuantity,referencePrice:d.referencePrice,maxSpreadPct:.12,staleMs:60000,now:d.at,allowResize:true});
 assert.equal(result.accepted,true);near(result.maximumExecutableQuantity,27904.3);near(result.expectedPrice,w.fill);near(result.depthParticipation,.1);
 near(Math.floor(result.quantity),w.quantity);assert.equal(result.visibleQuantity,d.visibleQuantity,'unusable deeper liquidity cannot enlarge the order');
});
for(const direction of ['LONG','SHORT'])test(direction+' depth notional sums actual price times quantity, without changing capped quantity',()=>{
 const book={T:1000,bids:[[99.99,100],[99.98,200]],asks:[[100.01,100],[100.02,200]]};
 const result=service('binance').assessDepth(book,{direction,quantity:100,referencePrice:100,maxSpreadPct:.12,staleMs:60000,now:1000,allowResize:true});
 assert.equal(result.accepted,true);near(result.quantity,30);near(result.visibleQuantity,300);
 const rows=direction==='LONG'?book.asks:book.bids;near(result.visibleDepthNotional,rows.reduce((sum,[p,q])=>sum+p*q,0));
});
test('DOT #608 legitimate pivot survives arithmetic rounding in the stored ATR buffer',()=>{
 const op=structuredClone(data.dot),r=op.setupEvidence.stopReference,required=.45*r.atr;
 assert.ok(r.buffer<required);assert.ok((required-r.buffer)/(Number.EPSILON*required)<1);
 assert.equal(service('pullback-stop').valid(op,{stopAtrBuffer:.45}),true);
 for(const delta of [1e-12,r.tick]){
  const wrong=structuredClone(op);wrong.setupEvidence.stopReference.buffer-=delta;
  wrong.stopPrice=service('pullback-stop').canonical(r.anchor+wrong.setupEvidence.stopReference.buffer);
  assert.equal(service('pullback-stop').valid(wrong,{stopAtrBuffer:.45}),false,'real buffer reductions remain invalid');
 }
 const wrong=structuredClone(op);wrong.setupEvidence.stopReference.anchor+=r.tick;
 assert.equal(service('pullback-stop').valid(wrong,{stopAtrBuffer:.45}),false,'a different pivot remains invalid');
});

test('all 41 causal local pivots at the new cut survive decimal restoration, without admitting another tick',()=>{
 assert.equal(data.pivots.length,41);
 for(const sample of data.pivots){
  const restored=JSON.parse(JSON.stringify(sample)),stop=service('pullback-stop');
  assert.equal(stop.valid(restored,{stopAtrBuffer:.45}),true,sample.symbol+' #'+sample.id);
  restored.stopPrice=Number(stop.canonical(restored.stopPrice));
  assert.equal(stop.valid(restored,{stopAtrBuffer:.45}),true,'restored #'+sample.id);
  restored.stopPrice+=restored.setupEvidence.stopReference.tick;
  assert.equal(stop.valid(restored,{stopAtrBuffer:.45}),false,'different tick #'+sample.id);
 }
});
