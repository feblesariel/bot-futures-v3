const { randomUUID } = require("node:crypto");
const TERMINAL = new Set(["EXECUTED", "EXPIRED", "REJECTED", "INVALIDATED"]);
function evidence(op, p, inventory, books) {
  return {
    schema: 2,
    sizeUSDT: inventory.rates?.[op.route.assets[0]]
      ? Number(op.executableSize) * inventory.rates[op.route.assets[0]]
      : null,
    expectedNetPnlUSDT: inventory.rates?.[op.route.assets[0]]
      ? Number(op.expectedNetPnl) * inventory.rates[op.route.assets[0]]
      : null,
    route: op.route.assets,
    legs: op.route.legs,
    at: op.detectedAt,
    grossEdgeBps: op.grossEdgeBps,
    estimatedFeesBps: op.estimatedFeesBps,
    estimatedSlippageBps: op.estimatedSlippageBps,
    executionBufferBps: op.executionBufferBps,
    netEdgeBps: op.netEdgeBps,
    size: op.executableSize,
    expectedNetPnl: op.expectedNetPnl,
    marketDataAge: op.marketDataAge,
    depthBottleneck: op.depthBottleneck,
    books: op.route.legs.map((l) => {
      const b = books.get(l.symbol);
      return {
        symbol: l.symbol,
        id: b.lastUpdateId,
        at: b.at,
        eventAt: b.eventAt,
        bids: b.bids.slice(0, 3),
        asks: b.asks.slice(0, 3),
      };
    }),
    policy: {
      minNetEdgeBps: p.minNetEdgeBps,
      maxSlippageBps: p.maxSlippageBps,
      maxBookAgeMs: p.maxBookAgeMs,
      executionBufferBps: p.executionBufferBps,
    },
    fees: op.legs.map((l) => ({
      symbol: l.symbol,
      amount: l.fee,
      asset: l.feeAsset,
    })),
    executionPlan: op.legs.map((l) => ({
      symbol: l.symbol,
      quantity: l.quantity,
      price: l.price,
      input: l.input,
      output: l.output,
      residual: l.inputResidual,
      levels: l.fills.map((f) => [f.price, f.quantity]),
    })),
    inventory: inventory.items
      .filter((i) => ["ARS", "USDT", "USDC"].includes(i.asset))
      .map((i) => ({
        asset: i.asset,
        owned: i.owned,
        reserved: i.reserved,
        pct: i.pct,
        target: i.target,
      })),
    reason: op.reason,
  };
}
class Opportunities {
  constructor(store) {
    this.store = store;
    this.active = new Map();
    this.cooldown = new Map();
    this.lastSeen = new Map();
    this.events = [];
    this.creations = [];
  }
  async initialize(mode) {
    this.active.clear();
    this.cooldown.clear();
    this.lastSeen.clear();
    for (const row of await this.store.rows(
      "Opportunity",
      { mode, status: ["DETECTED", "ELIGIBLE", "EXECUTION_STARTED"] },
      { limit: 1000 },
    ))
      this.active.set(row.routeKey, row);
    for (const row of await this.store.rows(
      "Opportunity",
      { mode, status: [...TERMINAL] },
      { limit: 300 },
    ))
      this.cooldown.set(
        row.routeKey,
        new Date(row.finalizedAt || row.updatedAt).getTime(),
      );
  }
  async observe(mode, op, p, inventory, books, now = Date.now()) {
    this.lastSeen.set(op.route.key, { at: now, ttl: p.maxCycleAgeMs });
    let row = this.active.get(op.route.key);
    if (row && TERMINAL.has(row.status)) return row;
    if (!op.legs) {
      if (row) return this.terminal(row, "INVALIDATED", op.reason, now);
      return null;
    }
    const status = op.eligible ? "ELIGIBLE" : "DETECTED";
    if (
      !row &&
      (op.grossEdgeBps <= 0 ||
        now - (this.cooldown.get(op.route.key) || 0) < p.opportunityCooldownMs)
    )
      return null;
    if (
      row &&
      (row.status === "EXECUTION_STARTED" ||
        (row.status === status &&
          ((Math.abs(Number(row.netEdgeBps) - op.netEdgeBps) <
            p.opportunityMaterialBps &&
            Math.abs(Number(row.size) - Number(op.executableSize)) /
              Math.max(1e-12, Number(row.size)) <
              0.1) ||
            now - new Date(row.lastMaterialAt).getTime() <
              p.opportunityMinIntervalMs)))
    )
      return row;
    this.events = this.events.filter((at) => now - at < 60000);
    this.creations = this.creations.filter((at) => now - at < 60000);
    if (this.events.length >= 30 || (!row && this.creations.length >= 6))
      return row || null;
    this.events.push(now);
    if (!row) this.creations.push(now);
    const nextEvidence = evidence(op, p, inventory, books);
    nextEvidence.materialHistory = [
      ...(row?.evidence?.materialHistory || []),
      { at: now, status, netEdgeBps: op.netEdgeBps, size: op.executableSize },
    ].slice(-16);
    const next = {
      mode,
      routeKey: op.route.key,
      status,
      grossEdgeBps: op.grossEdgeBps,
      netEdgeBps: op.netEdgeBps,
      size: op.executableSize,
      expectedNetPnl: op.expectedNetPnl,
      evidence: nextEvidence,
      lastMaterialAt: new Date(now),
      expiresAt: new Date(now + p.maxCycleAgeMs),
    };
    if (Buffer.byteLength(JSON.stringify(next.evidence)) > 8000)
      throw Error("FX opportunity evidence exceeds 8 KB budget");
    if (row) await row.update(next);
    else
      row = await this.store.create("Opportunity", {
        id: randomUUID(),
        ...next,
      });
    this.active.set(op.route.key, row);
    return row;
  }
  async terminal(row, status, reason, now = Date.now()) {
    if (TERMINAL.has(row.status)) return row;
    await row.update({
      status,
      finalizedAt: new Date(now),
      evidence: { ...row.evidence, terminal: { status, reason, at: now } },
    });
    this.active.delete(row.routeKey);
    this.cooldown.set(row.routeKey, now);
    return row;
  }
  async expire(now = Date.now()) {
    for (const row of this.active.values()) {
      const seen = this.lastSeen.get(row.routeKey);
      if (
        row.status !== "EXECUTION_STARTED" &&
        (seen ? seen.at + seen.ttl : new Date(row.expiresAt).getTime()) < now
      )
        await this.terminal(row, "EXPIRED", "FX_ROUTE_EXPIRED", now);
    }
  }
}
module.exports = { Opportunities, TERMINAL, evidence };
