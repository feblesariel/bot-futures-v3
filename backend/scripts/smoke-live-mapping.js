const assert=require('node:assert/strict');
const {protectiveOrders}=require('../src/services/live-orders');

const row={symbol:'SOLUSDC',positionAmt:'20.64',entryPrice:'120.96',positionSide:'BOTH'};
const imported={id:42,managedByBot:false};
const stop={symbol:'SOLUSDC',side:'SELL',positionSide:'BOTH',type:'STOP_MARKET',stopPrice:'116.12',closePosition:true,reduceOnly:false,origQty:'0'};
const target={symbol:'SOLUSDC',side:'SELL',positionSide:'BOTH',type:'TAKE_PROFIT_MARKET',stopPrice:'130.63',closePosition:true,reduceOnly:false,origQty:'0'};

let result=protectiveOrders(row,[stop,target],imported);
assert.equal(result.stop?.stopPrice,'116.12');assert.equal(result.target?.stopPrice,'130.63');
result=protectiveOrders(row,[{...stop,stopPrice:'124.00'},target],imported);
assert.equal(result.stop?.stopPrice,'124.00','a profitable trailing stop remains a stop');
result=protectiveOrders(row,[{...stop,closePosition:false,reduceOnly:true,origQty:'0.1'},target],imported);
assert.equal(result.stop,null,'a partial reduce-only order is not full protection');
result=protectiveOrders(row,[{...stop,closePosition:false,reduceOnly:false,origQty:'20.64'},target],imported);
assert.equal(result.stop,null,'size alone never proves an order is protective');
result=protectiveOrders(row,[{...stop,positionSide:'SHORT'},target],imported);
assert.equal(result.stop,null,'wrong position side is never attached');
result=protectiveOrders(row,[{...stop,clientOrderId:'EXTERNAL'},target],{id:42,managedByBot:true});
assert.equal(result.stop,null);assert.equal(result.target,null,'bot-owned positions only trust own order IDs');
result=protectiveOrders(row,[{...stop,clientOrderId:'BOTV3_42_SL'},{...target,clientOrderId:'BOTV3_42_TP'}],{id:42,managedByBot:true});
assert.ok(result.stop&&result.target);
console.log(JSON.stringify({importedSlTp:'recognized',profitableTrailingStop:'recognized',partialProtection:'rejected',sizeOnlyOrder:'rejected',wrongPositionSide:'rejected',ownedOrderIds:'required'},null,2));
