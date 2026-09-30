// Native fees remain immutable evidence. No current-price or stablecoin-parity
// fallback is allowed. A resolver must supply a timestamped, auditable quote.
const pendingMessage = 'Se recibió una comisión en un activo distinto de la moneda de liquidación y V3 no pudo valorarla automáticamente. Nuevas entradas bloqueadas hasta confirmar la valuación; la exposición se reconcilia por separado.';
const pendingError = positionIds => Object.assign(Error(pendingMessage), { code: 'COMMISSION_VALUATION_PENDING', positionIds });
const key = fill => String(fill.exchangeTradeId ?? fill.id);
const timestamp = fill => Number(fill.time ?? new Date(fill.executedAt).getTime());
const canonical = value => String(value).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
function validQuote(quote, fill, settlementAsset) {
  return quote?.asset === fill.commissionAsset && quote.settlementAsset === settlementAsset &&
    Number(quote.asOf) === timestamp(fill) && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0 &&
    typeof quote.source === 'string' && quote.source.length > 0 && typeof quote.reference === 'string' && quote.reference.length > 0;
}
async function valueCommissions(fills, settlementAsset, previous = {}, resolver) {
  const commissions = [];
  for (const fill of fills) {
    const amount = String(fill.commission ?? '0'), asset = fill.commissionAsset;
    if (!Number.isFinite(Number(amount)) || Number(amount) < 0 || !asset)
      throw Object.assign(Error('La evidencia de comisión LIVE es inválida.'), {code:'LIVE_ACCOUNTING_INVALID'});
    const base = {tradeId:key(fill), orderId:String(fill.orderId ?? ''), amount, asset, settlementAsset, executedAt:timestamp(fill)};
    if (Number(amount) === 0 || asset === settlementAsset) {
      commissions.push({...base,status:'VALUED',conversionPrice:1,convertedAmount:Number(amount),source:'BINANCE_USER_TRADES',reference:key(fill)});
      continue;
    }
    const saved = previous.commissions?.find(item=>item.tradeId === base.tradeId && canonical(item.amount) === canonical(amount) && item.asset === asset && item.executedAt === base.executedAt && item.status === 'VALUED');
    let quote = saved && {asset,settlementAsset:saved.settlementAsset,asOf:saved.executedAt,price:saved.conversionPrice,source:saved.source,reference:saved.reference};
    if (!validQuote(quote,fill,settlementAsset) && resolver) {
      try { quote = await resolver({asset,settlementAsset,at:base.executedAt,tradeId:base.tradeId,amount}); }
      catch { quote = null; } // The native evidence survives provider failure.
    }
    commissions.push(validQuote(quote,fill,settlementAsset)
      ? {...base,status:'VALUED',conversionPrice:Number(quote.price),convertedAmount:Number(amount)*Number(quote.price),source:quote.source,reference:quote.reference}
      : {...base,status:'PENDING',conversionPrice:null,convertedAmount:null,source:null,reference:null});
  }
  const pending = commissions.filter(item=>item.status === 'PENDING');
  return {status:pending.length?'PENDING':'VALUED',settlementAsset,commissions,pendingCount:pending.length,
    convertedTotal:pending.length?null:commissions.reduce((sum,item)=>sum+item.convertedAmount,0),
    knownConvertedTotal:commissions.reduce((sum,item)=>sum+(item.convertedAmount??0),0)};
}
function valuedFillCommission(fill, position) {
  if (Number(fill.commission || 0) === 0) return 0;
  if (fill.commissionAsset === position.settlementAsset) return Number(fill.commission);
  const saved = position.thesis?.commissionAccounting?.commissions?.find(item=>item.tradeId === key(fill) && item.status === 'VALUED' && canonical(item.amount) === canonical(fill.commission) && validQuote({asset:item.asset,settlementAsset:item.settlementAsset,asOf:item.executedAt,price:item.conversionPrice,source:item.source,reference:item.reference},fill,position.settlementAsset));
  return saved ? Number(fill.commission)*saved.conversionPrice : null;
}
module.exports = {valueCommissions,valuedFillCommission,pendingError,pendingMessage};
