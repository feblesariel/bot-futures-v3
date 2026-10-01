// Native fees remain immutable evidence. No current-price or stablecoin-parity
// fallback is allowed. A resolver must supply a timestamped, auditable quote.
const pendingMessage = 'La comisión nativa Binance está confirmada; su valoración histórica sigue pendiente. Los resultados netos exactos están pendientes y el riesgo utiliza una reserva estimada, sin alterar las protecciones.';
const pendingError = positionIds => Object.assign(Error(pendingMessage), { code: 'COMMISSION_VALUATION_PENDING', positionIds });
const key = fill => String(fill.exchangeTradeId ?? fill.id);
const timestamp = fill => Number(fill.time ?? new Date(fill.executedAt).getTime());
const canonical = value => String(value).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
function validQuote(quote, fill, settlementAsset) {
  return quote?.asset === fill.commissionAsset && quote.settlementAsset === settlementAsset &&
    Number(quote.asOf) === timestamp(fill) && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0 &&
    typeof quote.source === 'string' && quote.source.length > 0 && typeof quote.reference === 'string' && quote.reference.length > 0 &&
    (quote.priceTimestamp == null || Math.abs(Number(quote.priceTimestamp)-timestamp(fill)) < 60000);
}
function nativeTotals(commissions) {
  const groups=new Map();
  for(const item of commissions){const amount=String(item.amount), decimals=(amount.split('.')[1]||'').length,group=groups.get(item.asset)||[];group.push({amount,decimals});groups.set(item.asset,group);}
  return [...groups].map(([asset,rows])=>{const scale=Math.max(...rows.map(r=>r.decimals));const units=rows.reduce((sum,r)=>sum+BigInt(r.amount.replace('.',''))*10n**BigInt(scale-r.decimals),0n);const text=units.toString().padStart(scale+1,'0');return {asset,amount:scale?canonical(`${text.slice(0,-scale)}.${text.slice(-scale)}`):text};});
}
async function valueCommissions(fills, settlementAsset, previous = {}, resolver, {now=Date.now(),estimateRatePct=0.06} = {}) {
  previous ||= {};
  const commissions = [];
  const seen=new Map();
  for (const fill of fills) {
    const amount = String(fill.commission ?? '0'), asset = fill.commissionAsset;
    if (!/^\d+(\.\d+)?$/.test(amount) || !Number.isFinite(Number(amount)) || Number(amount) < 0 || !/^[A-Z0-9]{2,20}$/.test(asset||'') || !Number.isSafeInteger(timestamp(fill)) || timestamp(fill)<=0)
      throw Object.assign(Error('La evidencia de comisión LIVE es inválida.'), {code:'LIVE_ACCOUNTING_INVALID'});
    const base = {tradeId:key(fill), orderId:String(fill.orderId ?? ''), amount, asset, nativeAmount:amount,nativeAsset:asset,sourceAsset:asset,targetAsset:settlementAsset,settlementAsset,executedAt:timestamp(fill),fillTimestamp:timestamp(fill),assetVerified:['USDT','USDC','BNB',settlementAsset].includes(asset)};
    const identity=JSON.stringify(base),existing=seen.get(base.tradeId);
    if(existing){if(existing!==identity)throw Object.assign(Error('Comisión duplicada con evidencia contradictoria.'),{code:'LIVE_ACCOUNTING_INVALID'});continue;}seen.set(base.tradeId,identity);
    const prior=previous.commissions?.find(item=>item.tradeId === base.tradeId);
    if(prior && (canonical(prior.amount)!==canonical(amount)||prior.asset!==asset||prior.executedAt!==base.executedAt))throw Object.assign(Error('Cambió la evidencia nativa de una comisión ya registrada.'),{code:'LIVE_ACCOUNTING_INVALID'});
    if (Number(amount) === 0 || asset === settlementAsset) {
      commissions.push({...base,status:'VALUED',valuationStatus:'VALUED',conversionPrice:asset===settlementAsset?1:null,conversionRate:asset===settlementAsset?1:null,priceTimestamp:base.executedAt,convertedAmount:Number(amount),source:'BINANCE_USER_TRADES',sourceType:asset===settlementAsset?'NATIVE_SETTLEMENT':'ZERO_COMMISSION',reference:key(fill),conversionPath:[],provisionalAmount:null});
      continue;
    }
    const saved = prior?.status==='VALUED'?prior:null;
    let quote = saved && {...saved,asset,settlementAsset:saved.settlementAsset,asOf:saved.executedAt,price:saved.conversionPrice};
    let failureCode=prior?.lastErrorCode||null,attempts=prior?.attempts||0,lastAttemptAt=prior?.lastAttemptAt||null,nextRetryAt=prior?.nextRetryAt||null;
    let lastPriceError=prior?.lastPriceError||null,providerRetryAt=null;
    if (!validQuote(quote,fill,settlementAsset) && resolver && (!nextRetryAt || now >= Number(nextRetryAt))) {
      attempts++;lastAttemptAt=now;
      try { quote = await resolver({asset,settlementAsset,at:base.executedAt,tradeId:base.tradeId,amount}); }
      catch(error) {if(['LIVE_ACCOUNTING_INVALID','COMMISSION_ASSET_UNKNOWN'].includes(error.code))throw error;quote = null;base.assetVerified ||= error.assetVerified===true;failureCode=String(error.code||'COMMISSION_PRICE_UNAVAILABLE');lastPriceError=error.priceDiagnostic||null;providerRetryAt=error.nextRetryAt;}
      nextRetryAt=Math.max(now+Math.min(900000,30000*2**Math.min(attempts-1,5)),Number(providerRetryAt)||0);
    }
    if(validQuote(quote,fill,settlementAsset))commissions.push({...base,assetVerified:true,status:'VALUED',valuationStatus:'VALUED',priceStatus:'AVAILABLE',conversionPrice:Number(quote.price),conversionRate:Number(quote.price),convertedAmount:Number(amount)*Number(quote.price),source:quote.source,reference:quote.reference,priceTimestamp:quote.priceTimestamp??base.executedAt,sourceType:quote.sourceType||'VERIFIED_TIMESTAMP_QUOTE',interval:quote.interval||null,symbol:quote.symbol||null,conversionPath:quote.conversionPath||[],evidence:quote.evidence||null,provisionalAmount:null,attempts,lastAttemptAt,nextRetryAt:null,lastErrorCode:null,lastPriceError});
    else {
      const notional=Number(fill.quoteQty ?? Number(fill.price)*Number(fill.qty??fill.quantity)),rate=Number(estimateRatePct);
      const provisionalAmount=notional>0&&Number.isFinite(notional)&&rate>0&&Number.isFinite(rate)?notional*rate/100:null;
      commissions.push({...base,assetVerified:base.assetVerified||prior?.assetVerified===true,status:'PENDING',valuationStatus:'PENDING',priceStatus:'PENDING',conversionPrice:null,conversionRate:null,convertedAmount:null,priceTimestamp:null,source:null,reference:null,provisionalAmount,estimateRatePct:rate,estimateSource:'LIVE_SAFETY_FEE_RESERVE',attempts,lastAttemptAt,nextRetryAt,lastErrorCode:failureCode,lastPriceError});
    }
  }
  const pending = commissions.filter(item=>item.status === 'PENDING');
  const knownConvertedTotal=commissions.reduce((sum,item)=>sum+(item.convertedAmount??0),0);
  const provisionalReserve=pending.every(item=>item.provisionalAmount!==null)?pending.reduce((sum,item)=>sum+item.provisionalAmount,0):null;
  return {status:pending.length?'PENDING':'VALUED',settlementAsset,commissions,pendingCount:pending.length,
    feesNative:nativeTotals(commissions),convertedTotal:pending.length?null:knownConvertedTotal,
    knownConvertedTotal,provisionalReserve,riskConvertedTotal:provisionalReserve===null?null:knownConvertedTotal+provisionalReserve};
}
function valuedFillCommission(fill, position) {
  if (Number(fill.commission || 0) === 0) return 0;
  if (fill.commissionAsset === position.settlementAsset) return Number(fill.commission);
  const saved = position.thesis?.commissionAccounting?.commissions?.find(item=>{
    // Legacy SQL DATETIME columns truncate milliseconds. Only an identified
    // persisted trade may reuse its immutable Binance millisecond timestamp.
    const sameTime=item.executedAt===timestamp(fill) || (fill.time==null && fill.exchangeTradeId!=null && Math.floor(item.executedAt/1000)*1000===timestamp(fill));
    return item.tradeId===key(fill) && item.status==='VALUED' && sameTime && canonical(item.amount)===canonical(fill.commission) &&
      validQuote({asset:item.asset,settlementAsset:item.settlementAsset,asOf:item.executedAt,price:item.conversionPrice,priceTimestamp:item.priceTimestamp,source:item.source,reference:item.reference},{...fill,time:item.executedAt},position.settlementAsset);
  });
  return saved ? Number(fill.commission)*saved.conversionPrice : null;
}
// Presentation only: actual fees and validated equivalents, never reserves.
function commissionPresentation(items, settlementAsset, complete = true) {
  const rows=items.map(item=>({amount:String(item.nativeAmount??item.amount),asset:item.nativeAsset??item.asset,convertedAmount:item.convertedAmount}));
  const assets=nativeTotals(rows).filter(item=>Number(item.amount)!==0).map(native=>{
    const related=rows.filter(item=>item.asset===native.asset),pending=related.filter(item=>item.convertedAmount==null);
    const confirmed=related.reduce((sum,item)=>sum+(item.convertedAmount==null?0:Number(item.convertedAmount)),0);
    return {asset:native.asset,nativeAmount:native.amount,settlementEquivalent:pending.length?null:confirmed,
      confirmedSettlementEquivalent:confirmed,pendingNativeAmount:pending.length?nativeTotals(pending)[0].amount:'0',
      valuationStatus:pending.length?'PENDING':'VALUED'};
  });
  const confirmedTotal=rows.reduce((sum,item)=>sum+(item.convertedAmount==null?0:Number(item.convertedAmount)),0);
  const pending=!complete || rows.some(item=>item.convertedAmount==null);
  return {settlementAsset,valuationStatus:pending?'PENDING':'VALUED',total:pending?null:confirmedTotal,confirmedTotal:!complete&&!rows.length?null:confirmedTotal,assets};
}
module.exports = {valueCommissions,valuedFillCommission,pendingError,pendingMessage,nativeTotals,commissionPresentation};
