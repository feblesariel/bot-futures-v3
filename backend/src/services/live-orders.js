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

// Quantities entering this handoff have already been lot-quantized. Normalize
// Number's insignificant representation digits, then compare integer lot units
// with exact decimal arithmetic. A genuinely fractional lot fails closed.
function lotQuantity(value, stepSize) {
  const decimal=value=>{
    const text=String(value),match=text.match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
    if(!match)throw Error('Invalid decimal quantity');
    const digits=match[1]+(match[2]||''),scale=(match[2]||'').length-Number(match[3]||0);
    return {digits:BigInt(digits),scale};
  };
  try{
    if(!Number.isFinite(Number(value))||Number(value)<=0||!Number.isFinite(Number(stepSize))||Number(stepSize)<=0)throw Error('Invalid lot');
    const q=decimal(Number(value).toPrecision(15)),s=decimal(stepSize),scale=Math.max(q.scale,s.scale,0);
    const numerator=q.digits*10n**BigInt(scale-q.scale),denominator=s.digits*10n**BigInt(scale-s.scale);
    if(numerator%denominator)throw Error('Fractional lot');
    const steps=numerator/denominator,places=Math.max(s.scale,0),units=steps*s.digits*10n**BigInt(places-s.scale);
    const digits=units.toString().padStart(places+1,'0'),quantity=places?digits.slice(0,-places)+'.'+digits.slice(-places):digits;
    return {steps,quantity:Number(quantity),text:quantity};
  }catch{
    throw Object.assign(Error('Cantidad no canónica en unidades de Binance.'),{code:'EXCHANGE_FILTER',postNotSent:true});
  }
}
module.exports={protectiveOrders,coversPosition,orderClientId,lotQuantity};
