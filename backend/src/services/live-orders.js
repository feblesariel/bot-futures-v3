const n=value=>Number(value||0);

function coversPosition(order,quantity){
  if(order.closePosition===true)return true;
  return order.reduceOnly===true&&n(order.origQty)>=quantity*.999;
}

function protectiveOrders(row,orders,position){
  const quantity=Math.abs(n(row.positionAmt));
  if(!quantity)return {stop:null,target:null};
  const closingSide=n(row.positionAmt)>0?'SELL':'BUY';
  const positionSide=String(row.positionSide||'BOTH');
  const matching=orders.filter(order=>{
    if(order.symbol!==row.symbol||order.side!==closingSide||String(order.positionSide||'BOTH')!==positionSide)return false;
    if(!coversPosition(order,quantity)||n(order.stopPrice)<=0)return false;
    if(position.managedByBot&&order.clientOrderId?.startsWith(`BOTV3_${position.id}_`)!==true)return false;
    return true;
  });
  return {
    stop:matching.find(order=>order.type==='STOP_MARKET')||null,
    target:matching.find(order=>order.type==='TAKE_PROFIT_MARKET')||null
  };
}

module.exports={protectiveOrders,coversPosition};
