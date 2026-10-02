const { fault } = require("./policy");
// Spot diff-depth U/u protocol. Snapshot is requested AFTER subscription.
class LocalBook {
  constructor(symbol) {
    this.symbol = symbol;
    this.reset();
  }
  reset() {
    this.bids = new Map();
    this.asks = new Map();
    this.buffer = [];
    this.ready = false;
    this.id = null;
    this.at = 0;
    this.eventAt = 0;
    this.exchangeEventAt = 0;
  }
  update(event, now = Date.now()) {
    if (!this.ready) {
      this.buffer.push({ event, now });
      if (this.buffer.length > 2000) throw fault("FX_BOOK_BUFFER_OVERFLOW");
      return false;
    }
    return this.apply(event, now);
  }
  snapshot(snapshot, now = Date.now()) {
    this.bids = new Map(snapshot.bids.map(([p, q]) => [p, q]));
    this.asks = new Map(snapshot.asks.map(([p, q]) => [p, q]));
    this.id = Number(snapshot.lastUpdateId);
    const pending = this.buffer.filter((x) => x.event.u > this.id);
    this.buffer = [];
    if (pending.length && pending[0].event.U > this.id + 1) {
      this.reset();
      return false;
    }
    this.ready = true;
    this.at = now;
    this.eventAt = now;
    this.exchangeEventAt = 0;
    for (const x of pending) this.apply(x.event, x.now);
    return true;
  }
  apply(e, now) {
    if (e.u <= this.id) return false;
    if (e.U > this.id + 1) {
      this.reset();
      throw fault("FX_BOOK_GAP");
    }
    for (const [side, items] of [
      [this.bids, e.b],
      [this.asks, e.a],
    ])
      for (const [p, q] of items)
        Number(q) === 0 ? side.delete(p) : side.set(p, q);
    for (const [side, descending] of [
      [this.bids, true],
      [this.asks, false],
    ])
      if (side.size > 2000) {
        const keys = [...side.keys()].sort((a, b) =>
          descending ? Number(b) - Number(a) : Number(a) - Number(b),
        );
        for (const key of keys.slice(2000)) side.delete(key);
      }
    this.id = e.u;
    this.at = now;
    this.eventAt = Number(e.E || now);
    this.exchangeEventAt = Number(e.exchangeEventAt || e.E || now);
    return true;
  }
  view(limit = 100) {
    return {
      symbol: this.symbol,
      lastUpdateId: this.id,
      ready: this.ready,
      at: this.at,
      eventAt: this.eventAt,
      exchangeEventAt: this.exchangeEventAt,
      bids: [...this.bids]
        .sort((a, b) => Number(b[0]) - Number(a[0]))
        .slice(0, limit),
      asks: [...this.asks]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .slice(0, limit),
    };
  }
}
module.exports = LocalBook;
