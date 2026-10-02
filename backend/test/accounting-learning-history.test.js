const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service}=require('./helpers');
const {financialMetrics}=service('accounting');
const {reinvestmentMetrics}=service('reinvestment');
const Learning=service('learning');
const {historicalSize}=service('position-history');
function metrics(unrealizedPnl,netPnl=0,autoCompound=true){const reinvest=reinvestmentMetrics({allocatedCapital:10000,autoCompound},netPnl);return financialMetrics({initialEquity:10000,allocatedCapital:10000,authorizedCapital:reinvest.authorizedCapital,netPnl,unrealizedPnl,walletBalance:10000+netPnl,accountEquity:10000+netPnl+unrealizedPnl,accountAvailable:9000+netPnl+unrealizedPnl,usedMargin:1000,reservedMargin:1000,peakEquity:10000,dailyStartEquity:10000,weeklyStartEquity:10000});}
test('floating profit never expands cash or risk basis; losses constrain safety',()=>{
  const flat=metrics(0),profit=metrics(2000),loss=metrics(-2000);
  assert.equal(profit.cashFreeCapital,flat.cashFreeCapital);assert.equal(profit.capital,flat.capital);
  assert.equal(loss.cashFreeCapital,flat.cashFreeCapital);assert.ok(loss.freeCapital<flat.freeCapital);assert.ok(loss.capital<flat.capital);
  assert.equal(metrics(0,100,true).realizedCapital,10100);assert.equal(metrics(0,100,false).realizedCapital,10000);
});
test('external wallet/availability safety cannot turn external floating PnL into authorization',()=>{
  const m=financialMetrics({initialEquity:1000,allocatedCapital:2000,authorizedCapital:2000,netPnl:0,unrealizedPnl:0,walletBalance:1000,accountEquity:3000,accountAvailable:800,usedMargin:0,peakEquity:1000,dailyStartEquity:1000,weeklyStartEquity:1000});
  assert.equal(m.realizedCapital,1000);assert.equal(m.cashFreeCapital,1000);assert.equal(m.freeCapital,800);
});
test('closed PAPER size is original, zero remaining values stay separate',()=>{
  const size=historicalSize({mode:'PAPER',managedByBot:true,side:'LONG',quantity:2,entryPrice:100,leverage:2,remainingQuantity:0,notional:0,margin:0,status:'CLOSED'});
  assert.equal(size.quantity,2);assert.equal(size.notional,200);assert.equal(size.margin,100);assert.equal(size.remainingQuantity,0);
});
test('old LIVE missing historical leverage/margin is not reconstructed from current leverage',()=>{
  const size=historicalSize({mode:'LIVE',quantity:0.5,entryPrice:110,leverage:5,remainingQuantity:0,status:'CLOSED'});
  assert.equal(size.quantity,null);assert.equal(size.margin,null);assert.equal(size.leverage,null);
});
test('owned entry fills and partials reconstruct weighted prices without inventing margin',()=>{
  const p={mode:'LIVE',side:'LONG',managedByBot:true,remainingQuantity:0};
  const size=historicalSize(p,[{id:1,kind:'ENTRY'}],[{orderId:1,side:'BUY',quantity:1,price:100},{orderId:1,side:'BUY',quantity:1,price:102},{orderId:2,side:'SELL',quantity:0.5,price:105},{orderId:3,side:'SELL',quantity:1.5,price:110}]);
  assert.equal(size.quantity,2);assert.equal(size.entryPrice,101);assert.equal(size.averageExitPrice,108.75);assert.equal(size.closedQuantity,2);assert.equal(size.margin,null);
});
test('Learning reports raw count, weight sum and Kish ESS separately',()=>{
  const now=Date.now(),items=[{closedAt:new Date(now),realizedR:1,netPnl:10},{closedAt:new Date(now-180*86400000),realizedR:-1,netPnl:-10}];
  const result=Learning.summarize('test',items,50,90);assert.equal(result.count,2);assert.ok(result.effectiveSampleSize<=2);assert.ok(result.effectiveSampleSize>result.weightSum);assert.equal(result.eligibleForAdjustment,false);
});
test('overlapping Learning groups do not triple the sample or expand hard risk',()=>{
  const op={strategyEngineVersion:'3.1',strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'},stats=['strategy:TREND_PULLBACK','strategy_regime:TREND_PULLBACK:TREND_UP','strategy_regime_direction:TREND_PULLBACK:TREND_UP:LONG'].map(key=>({strategyEngineVersion:'3.1',confidenceAware:false,key,count:50,eligibleForAdjustment:true,weightedExpectancyR:100}));
  const a=new Learning().adjustment(stats,op);assert.equal(a.sample,50);assert.equal(a.overlappingContextCount,3);assert.equal(a.points,5);assert.equal(a.multiplier,1.05);assert.equal(a.independentSamples,false);
});
