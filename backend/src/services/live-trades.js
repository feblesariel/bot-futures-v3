// userTrades can be replayed or returned out of order. Persistence uniqueness
// alone is insufficient: sums must use the same unique exchange evidence.
function uniqueTrades(rows) {
  const found = new Map();
  const fields = ['orderId', 'side', 'qty', 'price', 'commission', 'commissionAsset', 'realizedPnl', 'time', 'positionSide'];
  for (const trade of rows) {
    const id = String(trade.id ?? '');
    if (!/^\d+$/.test(id)) throw Object.assign(Error('Fill Binance sin identidad verificable.'), { code: 'LIVE_ACCOUNTING_INVALID' });
    const key = `${trade.symbol || ''}:${id}`, previous = found.get(key);
    if (previous && fields.some(field => ['qty','price','commission','realizedPnl','time'].includes(field)
      ? Number(previous[field]) !== Number(trade[field]) : String(previous[field] ?? (field === 'positionSide' ? 'BOTH' : '')) !== String(trade[field] ?? (field === 'positionSide' ? 'BOTH' : ''))))
      throw Object.assign(Error('Evidencia contradictoria para el mismo fill Binance.'), { code: 'LIVE_ACCOUNTING_INVALID' });
    if (!previous) found.set(key, trade);
  }
  return [...found.values()].sort((a,b) => Number(a.time)-Number(b.time) || (BigInt(a.id)<BigInt(b.id)?-1:BigInt(a.id)>BigInt(b.id)?1:0));
}
module.exports = { uniqueTrades };
