const axios = require('axios');
const { createHash } = require('node:crypto');
const { observe } = require('./connection-diagnostics');
const error = (message, code) => Object.assign(Error(message), { code });

// Accounting convention: close of the completed UTC minute containing the
// fill. This is a historical valuation, not the exact intramillisecond price.
// No credentials, order APIs, current ticker or stablecoin parity are used.
class CommissionPrices {
  constructor({ request, now = Date.now } = {}) {
    this.now = now; this.cache = new Map();
    this.request = request || (async (endpoint, params) => observe('binance-rest', `commission:${endpoint}`, 'api.binance.com', async () =>
      (await axios.get(`https://api.binance.com${endpoint}`, { params, timeout: 8000 })).data));
  }
  async markets() {
    if (!this.metadata || this.now() - this.metadataAt >= 3600000) {
      const metadata = await this.request('/api/v3/exchangeInfo', {});
      if (!Array.isArray(metadata?.symbols)) throw error('ExchangeInfo Spot inválido.', 'COMMISSION_PRICE_UNAVAILABLE');
      this.metadata = metadata;
      this.metadataAt = this.now();
    }
    return this.metadata.symbols;
  }
  edge(markets, from, to) {
    const valid = markets.filter(m => m.status === 'TRADING' && m.isSpotTradingAllowed !== false);
    const direct = valid.find(m => m.baseAsset === from && m.quoteAsset === to);
    if (direct) return { symbol: direct.symbol, from, to, inverse: false };
    const reverse = valid.find(m => m.baseAsset === to && m.quoteAsset === from);
    return reverse ? { symbol: reverse.symbol, from, to, inverse: true } : null;
  }
  async leg(edge, minute) {
    const cacheKey = `${edge.symbol}:${minute}`;
    let candle = this.cache.get(cacheKey);
    if (!candle) {
      const params = { symbol: edge.symbol, interval: '1m', startTime: minute, endTime: minute + 59999, limit: 1 };
      let rows;
      try { rows = await this.request('/api/v3/klines', params); }
      catch (e) {
        e.priceDiagnostic = { endpoint: '/api/v3/klines', params, requestSent: true, reason: 'REQUEST_FAILED', httpStatus: e.response?.status || null, binanceCode: e.response?.data?.code || null, transportCode: e.code || null };
        const retryAfter = Number(e.response?.headers?.['retry-after']);
        if (retryAfter > 0) e.nextRetryAt = this.now() + retryAfter * 1000;
        throw e;
      }
      candle = Array.isArray(rows) ? rows.find(row => Array.isArray(row) && Number(row[0]) === minute) : null;
      if (!candle || Number(candle[6]) !== minute + 59999 || Number(candle[6]) >= this.now() || !(Number(candle[4]) > 0) || !Number.isFinite(Number(candle[4])) || !(Number(candle[5]) > 0) || !(Number(candle[8]) > 0))
        throw Object.assign(error('No existe una vela histórica completa con trades para valorar la comisión.', 'COMMISSION_PRICE_UNAVAILABLE'), { priceDiagnostic: { endpoint: '/api/v3/klines', params, requestSent: true, reason: !Array.isArray(rows) ? 'INVALID_RESPONSE' : !rows.length ? 'EMPTY_RESPONSE' : 'INVALID_CANDLE', response: Array.isArray(rows) ? rows.slice(0,1) : {code:rows?.code ?? null} } });
      this.cache.set(cacheKey, candle);
      if (this.cache.size > 512) this.cache.delete(this.cache.keys().next().value);
    }
    return { ...edge, rate: edge.inverse ? 1 / Number(candle[4]) : Number(candle[4]), price: candle[4], priceTimestamp: Number(candle[6]), sourceType: 'SPOT_KLINE', interval: '1m', convention: 'CLOSED_UTC_MINUTE_CLOSE', endpoint: '/api/v3/klines', candle: [...candle] };
  }
  async resolve({ asset, settlementAsset, at }) {
    if (!/^[A-Z0-9]{2,20}$/.test(asset || '') || !/^[A-Z0-9]{2,20}$/.test(settlementAsset || '') || !Number.isSafeInteger(Number(at)) || Number(at) <= 0)
      throw error('Identidad o timestamp de comisión inválido.', 'LIVE_ACCOUNTING_INVALID');
    const markets = await this.markets();
    if (!markets.some(m => m.baseAsset === asset || m.quoteAsset === asset)) throw error('El activo de comisión no se reconoce en ExchangeInfo Binance.', 'COMMISSION_ASSET_UNKNOWN');
    const minute = Math.floor(Number(at) / 60000) * 60000;
    const direct = this.edge(markets, asset, settlementAsset);
    let path = direct ? [direct] : null;
    if (!path) for (const bridge of ['USDT', 'USDC', 'BTC']) {
      if ([asset, settlementAsset].includes(bridge)) continue;
      const first = this.edge(markets, asset, bridge), second = this.edge(markets, bridge, settlementAsset);
      if (first && second) { path = [first, second]; break; }
    }
    if (!path) throw Object.assign(error('No existe un camino de conversión Binance verificable.', 'COMMISSION_PRICE_UNAVAILABLE'),{assetVerified:true});
    if (minute + 59999 >= this.now()) throw Object.assign(error('La vela del fill aún no está cerrada.', 'COMMISSION_CANDLE_NOT_CLOSED'), {
      assetVerified: true, nextRetryAt: minute + 61000,
      priceDiagnostic: { reason: 'CANDLE_NOT_CLOSED', endpoint: '/api/v3/klines', requestSent: false, observedAt: this.now(), conversionPath: path, params: { symbol: path[0].symbol, interval: '1m', startTime: minute, endTime: minute + 59999, limit: 1 } },
    });
    const conversionPath = [];
    try{for (const edge of path) conversionPath.push(await this.leg(edge, minute));}
    catch(e){e.assetVerified=true;if(e.priceDiagnostic)e.priceDiagnostic.conversionPath=path;throw e;}
    const price = conversionPath.reduce((rate, leg) => rate * leg.rate, 1);
    if (!Number.isFinite(price) || price <= 0) throw error('Tasa de conversión inválida.', 'LIVE_ACCOUNTING_INVALID');
    const reference = createHash('sha256').update(JSON.stringify(conversionPath)).digest('hex');
    return { asset, settlementAsset, asOf: Number(at), price, priceTimestamp: minute + 59999, source: 'BINANCE_SPOT_KLINE_1M_CLOSE', sourceType: 'SPOT_KLINE', interval: '1m', symbol: conversionPath.map(leg => leg.symbol).join(' → '), conversionPath, reference, evidence: { convention: 'CLOSED_UTC_MINUTE_CLOSE', conversionPath } };
  }
}
module.exports = CommissionPrices;
