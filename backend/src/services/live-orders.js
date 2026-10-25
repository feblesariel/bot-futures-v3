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

// Resolve the agreed R target once at the initial fill; never after a partial.
function initialTarget(entry,stop,direction,policy,strategy,exchange={},fallback,constraint){
  if(policy?.strategyModel===require('./scalping').MODEL){
    const q=direction==='LONG'?1:-1,tick=exchange.tick||exchange.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize,target=Number(fallback);
    if(!Number.isFinite(target)||(entry-stop)*q<=0||(target-entry)*q<=0||!constraint||!(constraint.knownAt<=constraint.observedAt)||(target-constraint.price)*q>1e-10)return NaN;
    if(!Number(tick))return target;
    const floor=Number(require('./binance').quantize(target,tick,'floor'));
    return q>0||floor>=target?floor:Number(require('./binance').quantize(floor+Number(tick),tick,'round'));
  }
  if(policy?.strategyRevision!==require('./live-fees').REVISION)return Number(fallback);
  const sign=direction==='LONG'?1:-1,risk=(Number(entry)-Number(stop))*sign;
  if(!(risk>0))return NaN;
  const target=Number(entry)+sign*risk*Number(policy.strategyPolicies[strategy].targetR);
  const tick=exchange.tick||exchange.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize;
  let price=tick?Number(require('./binance').quantize(target,tick,'round')):target;
  if(['MEAN_REVERSION','BREAKOUT'].includes(strategy)&&constraint){
    if(!(Number.isFinite(constraint.price)&&constraint.price>0&&Number.isFinite(constraint.knownAt)&&Number.isFinite(constraint.observedAt)&&constraint.knownAt<=constraint.observedAt))return NaN;
    if((price-constraint.price)*sign>0){
      // Breakout's agreed R target is not stretched or silently shortened.
      // Both admission modes reject a fill projection without structural room.
      if(strategy==='BREAKOUT')return NaN;
      price=constraint.price;
      if(tick){
        const floor=Number(require('./binance').quantize(price,tick,'floor'));
        price=sign>0||floor>=price?floor:Number(require('./binance').quantize(floor+Number(tick),tick,'round'));
      }
    }
  }
  return price;
}
// Quantities entering this handoff have already been lot-quantized. Normalize
// Number's insignificant representation digits, then compare integer lot units
// with exact decimal arithmetic. A genuinely fractional lot fails closed.
function lotQuantity(value, stepSize) {
  const decimal=value=>{
    const text=String(value).replace(/^\./,'0.'),match=text.match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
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
// Contract metadata is public and shared by both execution adapters.
function entryProtection(op, exchange) {
  const filter=exchange.filters?.find(f=>f.filterType==='PRICE_FILTER'),tick=filter?.tickSize||exchange.tick;
  if(!(Number(tick)>0))throw Object.assign(Error('Falta PRICE_FILTER del contrato.'),{code:'EXCHANGE_FILTER',postNotSent:true});
  const {quantize}=require('./binance'),sign=op.direction==='LONG'?1:-1;
  const prices=[op.stopPrice,op.targetCandidates?.[0]].map(value=>Number(quantize(value,tick,'round')));
  if(op.localSetup?.model===require('./scalping').MODEL){
    const target=Number(op.targetCandidates[0]),floor=Number(quantize(target,tick,'floor'));
    prices[1]=sign>0||floor>=target?floor:Number(quantize(floor+Number(tick),tick,'round'));
  }
  if(prices.some(value=>!Number.isFinite(value)||value<=0||Number(filter?.minPrice)>0&&value<Number(filter.minPrice)||Number(filter?.maxPrice)>0&&value>Number(filter.maxPrice)))
    throw Object.assign(Error('Protección fuera de PRICE_FILTER.'),{code:'EXCHANGE_FILTER',postNotSent:true});
  if((Number(op.entryReference)-prices[0])*sign<=0||(prices[1]-Number(op.entryReference))*sign<=0)
    throw Object.assign(Error('Protección cuantizada inválida.'),{code:'EXCHANGE_FILTER',postNotSent:true});
  return {stopPrice:prices[0],targetPrice:prices[1],tickSize:tick};
}
function reductionQuantity(position, fraction) {
  const exchange=position.exchangeSnapshot||{},filters=exchange.filters||[];
  const lot=filters.find(f=>f.filterType==='MARKET_LOT_SIZE'&&Number(f.stepSize)>0)||filters.find(f=>f.filterType==='LOT_SIZE');
  const step=lot?.stepSize||exchange.step;
  if(!(Number(step)>0))throw Object.assign(Error('Falta LOT_SIZE para reducir exposición.'),{code:'EXCHANGE_FILTER'});
  const {quantize}=require('./binance'),remaining=lotQuantity(position.remainingQuantity,step);
  const quantity=lotQuantity(quantize(remaining.quantity*Math.max(0,Math.min(1,Number(fraction))),step,'floor'),step);
  if(quantity.steps>remaining.steps||quantity.quantity<Number(lot?.minQty||0)||Number(lot?.maxQty)>0&&quantity.quantity>Number(lot.maxQty))
    throw Object.assign(Error('Reducción fuera de LOT_SIZE.'),{code:'EXCHANGE_FILTER'});
  return {...quantity,remainingQuantity:Number((remaining.quantity-quantity.quantity).toPrecision(15))};
}
// A strategy partial is measured against initial quantity, never residual R.
function strategyPartialQuantity(position,fraction){
  const initial=Number(position.quantity),remaining=Number(position.remainingQuantity);
  if(!(initial>0&&remaining>0&&Number(fraction)>0&&Number(fraction)<1))throw Object.assign(Error('Invalid partial quantity.'),{code:'EXCHANGE_FILTER'});
  const result=reductionQuantity(position,initial*Number(fraction)/remaining);
  const lot=position.exchangeSnapshot?.filters?.find(f=>f.filterType==='MARKET_LOT_SIZE'&&Number(f.stepSize)>0)||position.exchangeSnapshot?.filters?.find(f=>f.filterType==='LOT_SIZE');
  if(!(result.remainingQuantity>0)||result.remainingQuantity<Number(lot?.minQty||0))throw Object.assign(Error('Partial would leave invalid residual.'),{code:'EXCHANGE_FILTER'});
  return result;
}
// Only preparation/check failures that explicitly prove zero dispatch may
// settle another downsize. Never retry an exchange POST or a committed fill.
async function settleFinalAdmission(check,commit,onPrepared=()=>{}) {
  for(let attempt=0;attempt<4;attempt++){
    let executionStarted=false;
    try{
      const prepared=await check.prepare?.();onPrepared(prepared);check();
      executionStarted=true;return await commit();
    }
    catch(error){
      if(!executionStarted)error.postNotSent=true;
      if(error.postNotSent!==true||error.admissionReason!=='FINAL_QUANTITY_CHANGED')throw error;
      if(attempt===3)throw Object.assign(Error('La cantidad final no se estabilizó antes de ejecutar.'),{
        code:'REJECTED_ENTRY_ADMISSION',admissionReason:'FINAL_QUANTITY_UNSTABLE',postNotSent:true});
    }
  }
}
module.exports={protectiveOrders,coversPosition,orderClientId,lotQuantity,entryProtection,initialTarget,reductionQuantity,strategyPartialQuantity,settleFinalAdmission};
