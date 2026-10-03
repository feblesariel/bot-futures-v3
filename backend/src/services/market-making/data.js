const axios = require("axios"),
  WebSocket = require("ws"),
  Book = require("./book");
const { EventEmitter } = require("node:events");
const { observe } = require("../connection-diagnostics");
function marketMetadata(x) {
  const filter = (name) => x.filters.find((f) => f.filterType === name) || {};
  const price = filter("PRICE_FILTER"),
    lot = filter("LOT_SIZE"),
    notional = filter("NOTIONAL");
  return {
    symbol: x.symbol,
    base: x.baseAsset,
    quote: x.quoteAsset,
    tick: Number(price.tickSize),
    step: Number(lot.stepSize),
    minQty: Number(lot.minQty),
    maxQty: Number(lot.maxQty),
    minNotional: Number(
      notional.minNotional || filter("MIN_NOTIONAL").minNotional || 0,
    ),
    maxNotional: Number(notional.maxNotional || 0),
    maker: x.orderTypes.includes("LIMIT_MAKER"),
    filters: x.filters,
  };
}
class MarketData extends EventEmitter {
  constructor({ request, Socket = WebSocket, now = Date.now } = {}) {
    super();
    this.now = now;
    this.Socket = Socket;
    this.request =
      request ||
      ((path, params) =>
        observe(
          "binance-spot-public",
          "market-making:" + path,
          "data-api.binance.vision",
          async () =>
            (
              await axios.get("https://data-api.binance.vision" + path, {
                params,
                timeout: 10000,
              })
            ).data,
        ));
    this.markets = [];
    this.books = new Map();
    this.pending = new Map();
    this.syncing = new Map();
    this.tradesAt = new Map();
    this.closed = true;
    this.generation = 0;
    this.state = "STOPPED";
  }
  async discover(p) {
    const info = await this.request("/api/v3/exchangeInfo", {});
    if (!Array.isArray(info.symbols)) throw Error("Invalid exchange metadata");
    this.metadata = info.symbols
      .filter(
        (s) =>
          s.status === "TRADING" &&
          s.isSpotTradingAllowed !== false &&
          s.orderTypes?.includes("LIMIT_MAKER"),
      )
      .map(marketMetadata)
      .filter((m) => m.tick > 0 && m.step > 0 && m.minQty > 0);
    const candidates = this.metadata.filter(
      (m) =>
        p.stableAssets.includes(m.base) &&
        (p.stableAssets.includes(m.quote) || p.fiatAssets.includes(m.quote)),
    );
    const subset = candidates
      .sort((a, b) =>
        a.symbol === p.symbol
          ? -1
          : b.symbol === p.symbol
            ? 1
            : a.symbol.localeCompare(b.symbol),
      )
      .slice(0, 32);
    if (!subset.length) {
      this.markets = [];
      return [];
    }
    const symbols = JSON.stringify(subset.map((m) => m.symbol));
    const [tickers, activity] = await Promise.all([
      this.request("/api/v3/ticker/bookTicker", { symbols }),
      this.request("/api/v3/ticker/24hr", { symbols, type: "MINI" }),
    ]);
    const list = Array.isArray(tickers) ? tickers : [tickers],
      vol = Array.isArray(activity) ? activity : [activity];
    const rows = subset.map((m) => {
      const t = list.find((t) => t.symbol === m.symbol),
        v = vol.find((t) => t.symbol === m.symbol),
        bid = Number(t?.bidPrice),
        ask = Number(t?.askPrice);
      return {
        ...m,
        quoteVolume: Number(v?.quoteVolume || 0),
        initialSpreadBps:
          bid > 0 && ask > bid ? ((ask - bid) / ((ask + bid) / 2)) * 10000 : 0,
      };
    });
    this.markets = rows
      .filter((m) => m.quoteVolume > 0)
      .sort(
        (a, b) =>
          b.initialSpreadBps -
            2 * p.makerFeeBps -
            (a.initialSpreadBps - 2 * p.makerFeeBps) ||
          b.quoteVolume - a.quoteVolume,
      )
      .slice(0, p.maxMarkets);
    const configured = rows.find((m) => m.symbol === p.symbol);
    if (configured && !this.markets.some((m) => m.symbol === p.symbol)) {
      this.markets = this.markets.slice(0, p.maxMarkets - 1).concat(configured);
    }
    this.discoveredAt = this.now();
    this.candidateCount = candidates.length;
    return this.markets;
  }
  pair(from, to) {
    return (
      this.metadata?.find((m) => m.base === from && m.quote === to) ||
      this.metadata?.find((m) => m.base === to && m.quote === from)
    );
  }
  reference(market, p) {
    const bridge = p.stableAssets.find(
      (a) =>
        a !== market.base &&
        a !== market.quote &&
        this.pair(market.base, a) &&
        this.pair(a, market.quote),
    );
    return bridge
      ? [this.pair(market.base, bridge), this.pair(bridge, market.quote)]
      : [];
  }
  value(from, to, p) {
    if (from === to) return { value: 1, at: this.now() };
    const m = this.pair(from, to),
      b = m && this.books.get(m.symbol)?.view(this.now(), p.staleMs);
    if (!b?.valid) return null;
    const mid = (b.bid + b.ask) / 2;
    return {
      value: m.base === from ? mid : 1 / mid,
      at: b.at,
      symbol: m.symbol,
    };
  }
  synthetic(m, p) {
    const refs = this.reference(m, p);
    if (refs.length !== 2) return null;
    const bridge = refs[0].base === m.base ? refs[0].quote : refs[0].base;
    const a = this.value(m.base, bridge, p),
      b = this.value(bridge, m.quote, p);
    return a && b
      ? {
          value: a.value * b.value,
          at: Math.min(a.at, b.at),
          symbols: [a.symbol, b.symbol],
        }
      : null;
  }
  async start(p) {
    this.stop();
    this.closed = false;
    this.policy = p;
    const gen = ++this.generation;
    await this.discover(p);
    if (this.closed || gen !== this.generation) return;
    const observed = [...this.markets];
    const selected = observed.find((m) => m.symbol === p.symbol);
    if (selected) {
      observed.push(...this.reference(selected, p));
      const valuation = this.pair("USDT", selected.quote);
      if (valuation) observed.push(valuation);
    }
    this.subscribed = [...new Map(observed.map((m) => [m.symbol, m])).values()];
    if (!this.subscribed.length) {
      this.state = "NO_MARKETS";
      return;
    }
    this.connect(gen);
  }
  connect(gen) {
    if (this.closed || gen !== this.generation) return;
    this.state = "CONNECTING";
    this.books.clear();
    this.pending.clear();
    this.tradesAt.clear();
    for (const m of this.subscribed) {
      this.books.set(m.symbol, new Book());
      this.pending.set(m.symbol, []);
    }
    const streams = this.subscribed.flatMap((m) => [
      m.symbol.toLowerCase() + "@depth@100ms",
      m.symbol.toLowerCase() + "@aggTrade",
    ]);
    const socket = (this.socket = new this.Socket(
      "wss://data-stream.binance.vision/stream?streams=" + streams.join("/"),
    ));
    socket.on("open", () => {
      if (gen !== this.generation) return;
      this.state = "CONNECTED";
      for (const m of this.subscribed) void this.resync(m.symbol, gen);
    });
    socket.on("message", (buffer) => {
      if (this.closed || gen !== this.generation) return;
      try {
        const { data: e } = JSON.parse(buffer.toString());
        if (!e?.s || !this.books.has(e.s)) return;
        const now = this.now();
        if (e.e === "aggTrade") {
          this.tradesAt.set(e.s, now);
          this.emit("trade", {
            symbol: e.s,
            id: String(e.a),
            price: Number(e.p),
            quantity: Number(e.q),
            m: e.m,
            at: Number(e.T),
            receivedAt: now,
          });
          return;
        }
        if (e.e !== "depthUpdate") return;
        const pending = this.pending.get(e.s);
        if (pending) {
          pending.push(e);
          if (pending.length > 200) {
            this.books.get(e.s).invalidate();
            this.pending.set(e.s, []);
          }
          return;
        }
        const book = this.books.get(e.s),
          wasValid = book.valid;
        book.update(e, now);
        if (!book.id) {
          this.emit("invalid", e.s);
          void this.resync(e.s, gen);
        } else if (book.valid || wasValid) this.emit("book", e.s);
      } catch {
        this.state = "INVALID";
        for (const book of this.books.values()) book.invalidate();
        this.emit("invalid");
        socket.close();
      }
    });
    socket.on("error", () => {
      this.state = "DISCONNECTED";
      for (const b of this.books.values()) b.invalidate();
      this.emit("invalid");
    });
    socket.on("close", () => {
      for (const b of this.books.values()) b.invalidate();
      this.emit("invalid");
      if (this.closed || gen !== this.generation) return;
      this.state = "RECONNECTING";
      this.reconnect = setTimeout(() => this.connect(gen), 5000);
    });
  }
  async resync(symbol, gen) {
    if (this.syncing.has(symbol)) return this.syncing.get(symbol);
    const promise = (async () => {
      this.pending.set(symbol, []);
      const book = this.books.get(symbol);
      book.invalidate();
      try {
        const snapshot = await this.request("/api/v3/depth", {
          symbol,
          limit: 100,
        });
        if (this.closed || gen !== this.generation) return;
        book.snapshot(snapshot, this.now());
        const buffered = this.pending.get(symbol) || [];
        for (const event of buffered) {
          if (event.u <= book.id) continue;
          if (!book.update(event, this.now()) && !book.id)
            throw Error("Book sequence gap");
        }
        this.pending.delete(symbol);
        if (book.valid) this.emit("book", symbol);
      } catch {
        book.invalidate();
        this.emit("invalid", symbol);
        if (!this.closed && gen === this.generation) {
          const timer = setTimeout(() => {
            this.retry.delete(timer);
            void this.resync(symbol, gen);
          }, 5000);
          this.retry.add(timer);
        }
      }
    })().finally(() => this.syncing.delete(symbol));
    this.syncing.set(symbol, promise);
    return promise;
  }
  retry = new Set();
  stop() {
    this.closed = true;
    this.generation++;
    clearTimeout(this.reconnect);
    for (const t of this.retry) clearTimeout(t);
    this.retry.clear();
    this.socket?.removeAllListeners();
    this.socket?.on("error", () => {});
    this.socket?.terminate();
    this.socket = null;
    this.state = "STOPPED";
    for (const b of this.books.values()) b.invalidate();
  }
  async flush() {
    await Promise.allSettled([...this.syncing.values()]);
  }
}
module.exports = { MarketData, marketMetadata };
