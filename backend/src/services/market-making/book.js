// Snapshot + diff sequence reconciliation. Only the covered top levels are usable.
class Book {
  constructor() {
    this.invalidate();
  }
  invalidate() {
    this.valid = false;
    this.id = 0;
    this.at = 0;
    this.eventAt = 0;
    this.bids = new Map();
    this.asks = new Map();
  }
  snapshot(s, at) {
    this.bids = new Map(s.bids.map(([p, q]) => [Number(p), Number(q)]));
    this.asks = new Map(s.asks.map(([p, q]) => [Number(p), Number(q)]));
    this.coveredBid = Math.min(...this.bids.keys());
    this.coveredAsk = Math.max(...this.asks.keys());
    this.id = Number(s.lastUpdateId);
    this.at = at;
    this.valid = false;
  }
  update(e, at) {
    if (e.u <= this.id) return false;
    if (!this.id || e.U > this.id + 1) {
      this.invalidate();
      return false;
    }
    for (const [levels, map] of [
      [e.b, this.bids],
      [e.a, this.asks],
    ])
      for (const [p, q] of levels) {
        if (Number(q) > 0) map.set(Number(p), Number(q));
        else map.delete(Number(p));
      }
    this.id = Number(e.u);
    this.at = at;
    this.eventAt = Number(e.E);
    this.valid = true;
    const b = this.levels("BUY"),
      a = this.levels("SELL");
    if (
      !b.length ||
      !a.length ||
      b[0][0] >= a[0][0] ||
      b[0][0] <= this.coveredBid ||
      a[0][0] >= this.coveredAsk
    ) {
      this.invalidate();
      return false;
    }
    // Truncation needs a new snapshot if previously unknown levels become best.
    this.bids = new Map(b.slice(0, 100));
    this.asks = new Map(a.slice(0, 100));
    return true;
  }
  levels(side) {
    return [...(side === "BUY" ? this.bids : this.asks)].sort((a, b) =>
      side === "BUY" ? b[0] - a[0] : a[0] - b[0],
    );
  }
  view(now, staleMs) {
    const bids = this.levels("BUY").slice(0, 20),
      asks = this.levels("SELL").slice(0, 20);
    return {
      valid:
        this.valid &&
        now - this.at <= staleMs &&
        now - this.eventAt <= staleMs &&
        now >= this.eventAt - 1000,
      bids,
      asks,
      bid: bids[0]?.[0],
      ask: asks[0]?.[0],
      bidQty: bids[0]?.[1],
      askQty: asks[0]?.[1],
      at: this.at,
      eventAt: this.eventAt,
      id: this.id,
    };
  }
}
module.exports = Book;
