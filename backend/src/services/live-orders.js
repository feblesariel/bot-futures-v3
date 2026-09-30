const n=value=>Number(value||0);
const {createHash}=require('node:crypto');
function orderClientId(position,kind,unique='') {
  const prefix=`BOTV3_${position.id}_${kind}`;
  const namespace=position.thesis?.orderNamespace;
  if (!namespace) return `${prefix}${unique?`_${unique}`:''}`.slice(0,36);
  const identity=createHash('sha256').update(`${namespace}:${unique}`).digest('hex');
  return `${prefix}_${identity.slice(0,36-prefix.length-1)}`;
}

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
    if(order.status && !['NEW','WORKING','PARTIALLY_FILLED'].includes(order.status))return false;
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

module.exports={protectiveOrders,coversPosition,orderClientId};
