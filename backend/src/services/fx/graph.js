const { CORE } = require("./policy");
class MarketGraph {
  constructor(info, p, volumes = {}) {
    const active = (info.symbols || []).filter(
      (s) =>
        s.status === "TRADING" &&
        s.isSpotTradingAllowed !== false &&
        (!s.orderTypes || s.orderTypes.includes("LIMIT")),
    );
    const connected = (asset) =>
      active.some(
        (s) =>
          [s.baseAsset, s.quoteAsset].includes("ARS") &&
          [s.baseAsset, s.quoteAsset].includes(asset),
      ) &&
      active.some(
        (s) =>
          [s.baseAsset, s.quoteAsset].includes(asset) &&
          ["USDT", "USDC"].some((c) => [s.baseAsset, s.quoteAsset].includes(c)),
      );
    const liquid = (asset) =>
      active.some(
        (s) =>
          s.baseAsset === asset &&
          s.quoteAsset === "USDT" &&
          Number(volumes[s.symbol] || 0) >= p.minBridgeVolumeUSDT,
      );
    this.bridges = (
      p.autoDiscoverBridges
        ? [...new Set(active.flatMap((s) => [s.baseAsset, s.quoteAsset]))]
            .filter((a) => !CORE.includes(a) && connected(a) && liquid(a))
            .sort(
              (a, b) => (volumes[b + "USDT"] || 0) - (volumes[a + "USDT"] || 0),
            )
        : p.allowedBridgeAssets.filter((a) => connected(a) && liquid(a))
    ).slice(0, p.maxBridgeAssets);
    this.assets = [...CORE, ...this.bridges];
    this.symbols = new Map();
    this.edges = new Map(this.assets.map((a) => [a, []]));
    for (const s of active)
      if (this.edges.has(s.baseAsset) && this.edges.has(s.quoteAsset)) {
        this.symbols.set(s.symbol, s);
        this.edges
          .get(s.baseAsset)
          .push({
            from: s.baseAsset,
            to: s.quoteAsset,
            symbol: s.symbol,
            side: "SELL",
          });
        this.edges
          .get(s.quoteAsset)
          .push({
            from: s.quoteAsset,
            to: s.baseAsset,
            symbol: s.symbol,
            side: "BUY",
          });
      }
    this.routes = [];
    for (const start of CORE) {
      const walk = (asset, visited, legs) => {
        for (const e of this.edges.get(asset) || []) {
          if (e.to === start) {
            if (
              legs.length >= 2 &&
              [...visited].includes("ARS") &&
              [...visited].some((a) => ["USDT", "USDC"].includes(a))
            ) {
              const route = [...legs, e];
              this.routes.push({
                key: route.map((l) => `${l.symbol}:${l.side}`).join("|"),
                assets: [start, ...route.map((l) => l.to)],
                legs: route,
              });
            }
          } else if (legs.length < p.maxRouteLegs - 1 && !visited.has(e.to))
            walk(e.to, new Set([...visited, e.to]), [...legs, e]);
        }
      };
      walk(start, new Set([start]), []);
    }
    this.routes = this.routes.slice(0, 300);
  }
  paths(from, to, maxLegs = 2) {
    const found = [];
    const visit = (asset, legs, seen) => {
      for (const e of this.edges.get(asset) || []) {
        if (seen.has(e.to)) continue;
        const next = [...legs, e];
        if (e.to === to) found.push(next);
        else if (next.length < maxLegs)
          visit(e.to, next, new Set([...seen, e.to]));
      }
    };
    visit(from, [], new Set([from]));
    return found;
  }
  view() {
    return {
      assets: this.assets,
      bridges: this.bridges,
      symbols: [...this.symbols.values()].map((s) => ({
        symbol: s.symbol,
        baseAsset: s.baseAsset,
        quoteAsset: s.quoteAsset,
        status: s.status,
        filters: s.filters,
      })),
      routes: this.routes,
    };
  }
}
module.exports = MarketGraph;
