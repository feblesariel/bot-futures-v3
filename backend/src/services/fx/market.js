const { EventEmitter } = require("node:events");
const WebSocket = require("ws");
const LocalBook = require("./book");
const MarketGraph = require("./graph");
const { fresh } = require("./math");
class SpotMarket extends EventEmitter {
  constructor(
    adapter,
    {
      socketFactory = (url) => new WebSocket(url, { handshakeTimeout: 10000 }),
      now = Date.now,
    } = {},
  ) {
    super();
    Object.assign(this, { adapter, socketFactory, now });
    this.books = new Map();
    this.tickers = new Map();
    this.resyncs = new Map();
    this.closed = true;
    this.generation = 0;
    this.state = "STOPPED";
    this.retryMs = 1000;
  }
  async start(p) {
    this.p = p;
    this.closed = false;
    this.confirmations = new Map();
    await this.discover();
    this.connect();
    clearInterval(this.refreshTimer);
    this.refreshTimer = setInterval(
      () => void this.discover().catch((e) => this.problem(e)),
      900000,
    );
    this.refreshTimer.unref?.();
    clearInterval(this.freshnessTimer);
    this.freshnessTimer = setInterval(
      () => void this.refreshStale().catch((e) => this.problem(e)),
      5000,
    );
    this.freshnessTimer.unref?.();
  }
  async discover() {
    const [info, tickers] = await Promise.all([
      this.adapter.exchangeInfo(),
      this.adapter.tickers(),
    ]);
    const volumes = Object.fromEntries(
        tickers.map((t) => [t.symbol, Number(t.quoteVolume)]),
      ),
      graph = new MarketGraph(info, this.p, volumes),
      old = this.graph && [...this.graph.symbols.keys()].join(",");
    this.info = info;
    this.graph = graph;
    this.discoveredAt = this.now();
    if (old && old !== [...graph.symbols.keys()].join(",")) this.connect();
    return graph;
  }
  connect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    this.closeSocket();
    clearTimeout(this.recycleTimer);
    this.generation++;
    const generation = this.generation;
    this.books.clear();
    this.tickers.clear();
    this.resyncs.clear();
    this.state = "SYNCING";
    const symbols = [...this.graph.symbols.keys()];
    if (!symbols.length) {
      this.state = "UNAVAILABLE";
      return;
    }
    for (const symbol of symbols) this.books.set(symbol, new LocalBook(symbol));
    this.socket = this.socketFactory(
      "wss://stream.binance.com:9443/stream?streams=" +
        symbols
          .flatMap((s) => [
            s.toLowerCase() + "@bookTicker",
            s.toLowerCase() + "@depth@100ms",
          ])
          .join("/"),
    );
    const current = () => !this.closed && generation === this.generation;
    this.socket.on("open", () => {
      if (!current()) return;
      this.retryMs = 1000;
      for (const s of symbols) void this.resync(s, generation);
    });
    this.socket.on("message", (buffer) => {
      if (!current()) return;
      try {
        const data = JSON.parse(buffer.toString()).data;
        if (data?.e === "serverShutdown") {
          this.connect();
          return;
        }
        if (!data?.s || !this.books.has(data.s)) return;
        if (data.e === "depthUpdate") {
          this.books.get(data.s).update(data, this.now());
          this.state = "CONNECTED";
        } else if (data.b != null && data.a != null)
          this.tickers.set(data.s, {
            bid: data.b,
            bidQty: data.B,
            ask: data.a,
            askQty: data.A,
            id: data.u,
            at: this.now(),
          });
        this.emit("tick", data.s);
      } catch (error) {
        this.problem(error);
        if (
          error.code === "FX_BOOK_GAP" ||
          error.code === "FX_BOOK_BUFFER_OVERFLOW"
        )
          for (const s of symbols)
            if (!this.books.get(s)?.ready) void this.resync(s, generation);
      }
    });
    const reconnect = () => {
      if (!current()) return;
      this.state = "DEGRADED";
      for (const b of this.books.values()) b.reset();
      if (!this.reconnectTimer)
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, this.retryMs);
      this.retryMs = Math.min(60000, this.retryMs * 2);
    };
    this.socket.on("error", (error) => {
      this.problem(error);
      reconnect();
    });
    this.socket.on("close", reconnect);
    this.recycleTimer = setTimeout(() => this.connect(), 23 * 3600000);
    this.recycleTimer.unref?.();
  }
  async resync(symbol, generation = this.generation) {
    if (
      this.closed ||
      generation !== this.generation ||
      this.resyncs.has(symbol)
    )
      return;
    const book = this.books.get(symbol);
    if (!book) return;
    book.reset();
    const requestedAt = this.now();
    const task = (async () => {
      try {
        const snapshot = await this.adapter.depth(symbol);
        if (this.closed || generation !== this.generation) return;
        if (this.now() - requestedAt > this.p.maxBookAgeMs)
          throw Object.assign(Error("snapshot request too slow"), {
            code: "FX_BOOK_STALE",
          });
        if (!book.snapshot(snapshot, requestedAt))
          throw Object.assign(Error("snapshot behind stream"), {
            code: "FX_BOOK_GAP",
          });
        this.confirmations?.set(symbol, this.now());
        this.state = "CONNECTED";
        this.lastError = null;
        this.emit("tick", symbol);
      } catch (error) {
        this.problem(error);
        if (!this.closed && generation === this.generation) {
          const timer = setTimeout(
            () => {
              if (!this.closed && generation === this.generation) {
                this.resyncs.delete(symbol);
                void this.resync(symbol, generation);
              }
            },
            Math.max(5000, (this.adapter.blockedUntil || 0) - this.now()),
          );
          timer.unref?.();
          return timer;
        }
      }
    })();
    this.resyncs.set(symbol, task);
    const timer = await task;
    if (!timer && generation === this.generation) this.resyncs.delete(symbol);
  }
  async ensureFresh(symbols) {
    const unique = [...new Set(symbols)].filter((s) => this.books.has(s));
    await Promise.all(
      unique.map((s) =>
        fresh(this.books.get(s).view(), this.p, this.now())
          ? null
          : this.resyncs.get(s) || this.resync(s),
      ),
    );
    return unique.every((s) =>
      fresh(this.books.get(s).view(), this.p, this.now()),
    );
  }
  async refreshStale() {
    if (this.closed) return;
    const views = this.views();
    const stale = [...views]
      .filter(
        ([s, b]) =>
          !fresh(b, this.p, this.now()) &&
          this.now() - (this.confirmations?.get(s) || 0) >= 5000,
      )
      .sort(
        (a, b) =>
          (this.confirmations?.get(a[0]) || 0) -
          (this.confirmations?.get(b[0]) || 0),
      )
      .slice(0, 4);
    await this.ensureFresh(stale.map(([s]) => s));
  }
  problem(error) {
    this.lastError = error.code || "FX_MARKET_ERROR";
    this.state = "DEGRADED";
    this.emit("problem", this.lastError);
  }
  views() {
    return new Map([...this.books].map(([s, b]) => [s, b.view()]));
  }
  snapshot(p = this.p) {
    const books = this.views(),
      symbols = [...books.keys()],
      updated = symbols.filter((s) => fresh(books.get(s), p, this.now())),
      readyPath = (path) => path.every((e) => updated.includes(e.symbol));
    const coreReady =
      !!this.graph &&
      ["ARS", "USDC"].every((a) =>
        this.graph.paths(a, "USDT", 2).some(readyPath),
      );
    const readyRoutes =
      this.graph?.routes.filter((r) => readyPath(r.legs)).length || 0;
    return {
      state: this.state,
      discoveredAt: this.discoveredAt || null,
      lastError: this.lastError || null,
      symbols: symbols.length,
      fresh: updated.length,
      staleSymbols: symbols.filter((s) => !updated.includes(s)),
      readyRoutes,
      healthy: coreReady && readyRoutes > 0,
      recovering: this.resyncs.size > 0,
      retryAfterMs: Math.max(0, (this.adapter.blockedUntil || 0) - this.now()),
    };
  }
  closeSocket() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.on("error", () => {});
      this.socket.terminate();
    }
  }
  stop() {
    this.closed = true;
    this.generation++;
    clearInterval(this.refreshTimer);
    clearInterval(this.freshnessTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.recycleTimer);
    for (const job of this.resyncs.values())
      void Promise.resolve(job)
        .then((timer) => {
          if (timer) clearTimeout(timer);
        })
        .catch(() => {});
    this.closeSocket();
    this.state = "STOPPED";
  }
}
module.exports = SpotMarket;
