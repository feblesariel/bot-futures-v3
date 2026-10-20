const { universePriority } = require('./scanner');
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
function validFilters(filters) {
  const byType = new Map((filters || []).map(f => [f.filterType, f]));
  const price = byType.get('PRICE_FILTER'), lot = byType.get('LOT_SIZE');
  const marketFilter = byType.get('MARKET_LOT_SIZE'), market = positive(marketFilter?.stepSize) ? marketFilter : lot;
  const notional = byType.get('MIN_NOTIONAL') || byType.get('NOTIONAL');
  return positive(price?.tickSize) && [lot, market].every(f => positive(f?.stepSize) && f?.minQty!=null && Number.isFinite(Number(f.minQty)) && Number(f.minQty)>=0 && positive(f.maxQty) && Number(f.maxQty) >= Number(f.minQty)) && positive(notional?.notional ?? notional?.minNotional);
}
class UniverseService {
  constructor(binance) { this.binance = binance; this.clear(); }
  clear() { this.rows = []; this.total = 0; this.last = 0; this.diagnostics = null; }
  async refresh(policy, now) {
    const settlement = String(policy.settlementAsset || 'USDT').toUpperCase();
    if (!['USDT', 'USDC'].includes(settlement)) throw Error('Stablecoin de liquidación inválida.');
    const [info, tickers, books, funding, fundingInfo] = await Promise.all([
      this.binance.exchangeInfo(), this.binance.tickerBulk(), this.binance.bookBulk(), this.binance.fundingBulk(),
      this.binance.fundingInfo ? this.binance.fundingInfo().catch(() => null) : Promise.resolve(null),
    ]);
    if (![info?.symbols, tickers, books, funding].every(rows => Array.isArray(rows) && rows.length > 0))
      throw Object.assign(Error('Binance Futures devolvió datos públicos incompletos o inválidos.'),
        { code: 'BINANCE_PUBLIC_DATA_INVALID', status: 503 });
    now ??= Date.now();
    const freshMs = require('../config').staleMs, fresh = at => positive(at) && now - Number(at) >= -1000 && now - Number(at) <= freshMs;
    const tick = new Map(tickers.map(x => [x.symbol, x])), book = new Map(books.map(x => [x.symbol, x])), premium = new Map(funding.map(x => [x.symbol, x]));
    const fundingMetadata = new Map((fundingInfo || []).map(x => [x.symbol, x]));
    const blacklist = new Set((policy.blacklist || []).map(x => x.toUpperCase())), whitelist = new Set((policy.whitelist || []).map(x => x.toUpperCase()));
    const exclusions = {}, record = (code, symbol) => (exclusions[code] ||= []).push(symbol), symbols = [];
    for (const x of new Map(info.symbols.map(x => [x.symbol, x])).values()) {
      if (x.quoteAsset !== settlement || x.marginAsset !== settlement) record('SETTLEMENT', x.symbol);
      else if (x.contractType !== 'PERPETUAL') record('CONTRACT_TYPE', x.symbol);
      else if (x.status !== 'TRADING') record('STATUS', x.symbol);
      else symbols.push(x);
    }
    this.total = symbols.length;
    this.rows = symbols.map(x => {
      const t = tick.get(x.symbol) || {}, b = book.get(x.symbol) || {}, p = premium.get(x.symbol) || {};
      const bid = Number(b.bidPrice), ask = Number(b.askPrice), bidQty = Number(b.bidQty), askQty = Number(b.askQty), price = Number(t.lastPrice), quoteVolume = Number(t.quoteVolume);
      const spreadPct = positive(bid) && positive(ask) && ask >= bid ? (ask - bid) / ((ask + bid) / 2) * 100 : Infinity;
      const dataValid = [price, bid, ask, bidQty, askQty].every(positive) && ask >= bid && Number.isFinite(quoteVolume) && quoteVolume >= 0 && Number.isFinite(Number(p.lastFundingRate)) && validFilters(x.filters) && fresh(b.time) && fresh(p.time) && fresh(t.closeTime);
      const reasons = [];
      if (blacklist.has(x.symbol)) reasons.push('BLACKLIST');
      if (whitelist.size && !whitelist.has(x.symbol)) reasons.push('NOT_WHITELISTED');
      if (!dataValid) reasons.push('INVALID_DATA');
      if (quoteVolume < Number(policy.minQuoteVolume)) reasons.push('LOW_VOLUME');
      if (spreadPct > Number(policy.maxSpreadPct)) reasons.push('WIDE_SPREAD');
      if (Math.abs(Number(p.lastFundingRate)) > Number(policy.maxFundingAbs)) reasons.push('EXTREME_FUNDING');
      const reason = reasons[0] || 'ELIGIBLE'; if (reasons.length) record(reason, x.symbol);
      const row = { symbol: x.symbol, baseAsset: x.baseAsset, quoteAsset: x.quoteAsset, marginAsset: x.marginAsset, settlementAsset: settlement,
        price, bid, ask, bidQty, askQty, topBookNotional: bid * bidQty + ask * askQty, quoteVolume, liquidityProxy: quoteVolume / Math.max(.0001, spreadPct),
        trades: Number(t.count) || 0, rangePct24h: positive(t.highPrice) && positive(t.lowPrice) ? (Number(t.highPrice) - Number(t.lowPrice)) / price * 100 : 0,
        spreadPct, funding: Number(p.lastFundingRate), fundingIntervalHours: Number(fundingMetadata.get(x.symbol)?.fundingIntervalHours) || 8,
        fundingIntervalSource: fundingInfo ? 'BINANCE_METADATA_OR_DEFAULT' : 'ESTIMATED_8H', nextFundingTime: Number(p.nextFundingTime) || null,
        priceChangePct: Number(t.priceChangePercent) || 0, filters: x.filters, observedAt: now, eligible: !reasons.length, reason, exclusionReasons: reasons };
      return { ...row, ...universePriority(row) };
    }).sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.universePriority - a.universePriority || a.symbol.localeCompare(b.symbol));
    const count = key => exclusions[key]?.length || 0;
    this.diagnostics = { rawUniverse: new Set(info.symbols.map(x=>x.symbol)).size, compatibleUniverse: this.total, eligibleByLiquidity: this.rows.filter(x => x.eligible).length,
      excludedBySettlement: count('SETTLEMENT'), excludedByContractType: count('CONTRACT_TYPE'), excludedByStatus: count('STATUS'), excludedByVolume: count('LOW_VOLUME'), excludedBySpread: count('WIDE_SPREAD'),
      excludedByFunding: count('EXTREME_FUNDING'), excludedByData: count('INVALID_DATA'), excludedByLists: count('BLACKLIST') + count('NOT_WHITELISTED'),
      counting: 'FIRST_FAILED_GATE; row.exclusionReasons contains all failed gates', exclusions, observedAt: now };
    this.last = now;
    return this.rows.filter(x => x.eligible).slice(0, Number(policy.topN));
  }
  get(symbol) { return this.rows.find(x => x.symbol === symbol); }
}
module.exports = UniverseService;
module.exports.validFilters = validFilters;
