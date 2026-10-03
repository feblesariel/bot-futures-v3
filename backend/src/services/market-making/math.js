const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const quantile = (xs, q) => {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * q)];
};
const mean = (xs) =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
function quantize(n, step, up = false) {
  const places = Math.min(
      12,
      Math.max(0, (String(step).split(".")[1] || "").length),
    ),
    v = (up ? Math.ceil(n / step - 1e-9) : Math.floor(n / step + 1e-9)) * step;
  return Number(v.toFixed(places));
}
function fairValue(book, synthetic, policy, now) {
  if (!book.valid || !(book.bid > 0) || !(book.ask > book.bid)) return null;
  const mid = (book.bid + book.ask) / 2,
    spreadBps = ((book.ask - book.bid) / mid) * 10000;
  const sources = [
    { name: "Mid directo", value: mid, weight: 4, at: book.at },
    {
      name: "Microprice",
      value:
        (book.ask * book.bidQty + book.bid * book.askQty) /
        (book.bidQty + book.askQty),
      weight: 3,
      at: book.at,
    },
  ];
  const vwap = (levels) => {
    const near = levels.slice(0, 5),
      q = near.reduce((s, l) => s + l[1], 0);
    return q > 0 ? near.reduce((s, l) => s + l[0] * l[1], 0) / q : null;
  };
  const bv = vwap(book.bids),
    av = vwap(book.asks);
  if (bv && av)
    sources.push({
      name: "Profundidad próxima",
      value: (bv + av) / 2,
      weight: 1,
      at: book.at,
    });
  if (synthetic?.value > 0 && now - synthetic.at <= policy.staleMs)
    sources.push({ ...synthetic, name: "Referencia sintética", weight: 4 });
  const value =
    sources.reduce((s, x) => s + x.value * x.weight, 0) /
    sources.reduce((s, x) => s + x.weight, 0);
  const dispersionBps =
    ((Math.max(...sources.map((s) => s.value)) -
      Math.min(...sources.map((s) => s.value))) /
      mid) *
    10000;
  const age = now - Math.min(...sources.map((s) => s.at)),
    freshness = clamp(1 - age / policy.staleMs, 0, 1);
  const depth = Math.min(
    book.bids.slice(0, 5).reduce((s, [p, q]) => s + p * q, 0),
    book.asks.slice(0, 5).reduce((s, [p, q]) => s + p * q, 0),
  );
  const confidence = clamp(
    35 +
      20 * freshness +
      15 * clamp(1 - dispersionBps / policy.maxReferenceDispersionBps, 0, 1) +
      10 * clamp(depth / (policy.depthReferenceQuote || 100), 0, 1) +
      (sources.length === 4 ? 10 : 5) +
      5 * clamp(1 - spreadBps / 200, 0, 1),
    0,
    100,
  );
  return {
    value,
    mid,
    spread: book.ask - book.bid,
    spreadBps,
    sources,
    dispersionBps,
    confidence,
    depth,
    at: book.at,
  };
}
function quality(samples, book, p, now, markouts = []) {
  const recent = samples.filter((s) => now - s.at <= 5000),
    moves = recent
      .slice(1)
      .map((s, i) => (s.fair / recent[i].fair - 1) * 10000);
  const volatilityBps = moves.length
    ? Math.sqrt(mean(moves.map((x) => x * x))) * Math.sqrt(moves.length)
    : 0;
  const displacement = recent.length
    ? Math.abs((recent.at(-1).fair / recent[0].fair - 1) * 10000)
    : 0;
  const imbalance = Math.abs(
    (book.bidQty - book.askQty) / (book.bidQty + book.askQty),
  );
  const adverse = mean(markouts.filter(Number.isFinite)) ?? 0;
  const toxicity = clamp(
    Math.max(
      volatilityBps / p.maxVolBps,
      displacement / p.maxVolBps,
      imbalance > 0.9 ? 0.6 : 0,
      adverse < 0 ? -adverse / p.maxAdverseMarkoutBps : 0,
    ) * 100,
    0,
    100,
  );
  return {
    volatilityBps,
    displacementBps: displacement,
    imbalance,
    toxicity,
    state:
      toxicity >= 100
        ? "PAUSED"
        : toxicity >= 50 || volatilityBps >= p.cautiousVolBps
          ? "CAUTIOUS"
          : "NORMAL",
    averageMarkoutBps: adverse,
    markoutSamples: markouts.length,
  };
}
function plan(market, book, fair, account, p, q, now) {
  const reasons = [];
  if (!book.valid || !fair) reasons.push("STALE_BOOK");
  if (
    fair?.confidence < p.minFairConfidence ||
    fair?.dispersionBps > p.maxReferenceDispersionBps
  )
    reasons.push("FAIR_INCONSISTENT");
  if (q.state === "PAUSED") reasons.push("TOXICITY");
  const inventoryValue = (account?.base || 0) * (fair?.value || 0),
    equity = (account?.quote || 0) + inventoryValue;
  const inventoryPct =
    equity > 0 ? (inventoryValue / equity) * 100 : p.targetInventoryPct;
  const deviation = inventoryPct - p.targetInventoryPct,
    soft = p.softInventoryPct - p.targetInventoryPct;
  const skew =
    Math.sign(deviation) *
    clamp(
      0.5 * Math.min(1, Math.abs(deviation) / soft) +
        0.5 *
          Math.max(
            0,
            (Math.abs(deviation) - soft) /
              (p.hardInventoryPct - p.softInventoryPct),
          ),
      0,
      1,
    );
  const directionalPct = Math.abs(inventoryPct - p.targetInventoryPct);
  const grossEdgeBps = fair?.spreadBps || 0,
    makerFeesBps = 2 * p.makerFeeBps,
    inventoryCostBps = Math.abs(skew) * p.adverseBufferBps;
  const adverseSelectionBufferBps = Math.max(
      p.adverseBufferBps,
      -q.averageMarkoutBps || 0,
    ),
    executionBufferBps = p.executionBufferBps;
  const expectedNetEdgeBps =
    grossEdgeBps -
    makerFeesBps -
    inventoryCostBps -
    adverseSelectionBufferBps -
    executionBufferBps;
  if (expectedNetEdgeBps < p.minNetEdgeBps) reasons.push("SPREAD_INSUFFICIENT");
  if (!(p.capital > 0) || !account) reasons.push("CAPITAL_REQUIRED");
  if (
    account &&
    equity <
      (account.dayEquity ?? account.initialCapital) *
        (1 - p.maxDailyLossPct / 100) &&
    account.day === new Date(now).toISOString().slice(0, 10)
  )
    reasons.push("DAILY_LOSS");
  if (account && equity < account.peakEquity * (1 - p.maxDrawdownPct / 100))
    reasons.push("DRAWDOWN");
  const edge = {
    grossEdgeBps,
    makerFeesBps,
    inventoryCostBps,
    adverseSelectionBufferBps,
    executionBufferBps,
    expectedNetEdgeBps,
  };
  const quotes = [];
  if (!reasons.length) {
    const width = Math.max(
      fair.spreadBps / 2,
      p.makerFeeBps +
        (adverseSelectionBufferBps + executionBufferBps + p.minNetEdgeBps) / 2 +
        q.volatilityBps,
    );
    for (const side of ["BUY", "SELL"]) {
      const sign = side === "BUY" ? -1 : 1;
      const blocked =
        side === "BUY"
          ? inventoryPct >= p.hardInventoryPct ||
            (directionalPct >= p.maxDirectionalPct && skew > 0)
          : inventoryPct <= 100 - p.hardInventoryPct ||
            (directionalPct >= p.maxDirectionalPct && skew < 0);
      if (blocked) continue;
      let price =
        fair.value *
        (1 +
          (sign * width - skew * Math.min(width / 2, p.adverseBufferBps)) /
            10000);
      if (p.placement === "JOIN") price = side === "BUY" ? book.bid : book.ask;
      if (p.placement === "IMPROVE")
        price =
          side === "BUY" ? book.bid + market.tick : book.ask - market.tick;
      // Join/improve may only be used if inventory skew and per-side edge remain safe.
      if (skew > 0 && side === "BUY")
        price = Math.min(
          price,
          fair.value * (1 - (width + skew * p.adverseBufferBps) / 10000),
        );
      if (skew < 0 && side === "SELL")
        price = Math.max(
          price,
          fair.value * (1 + (width - skew * p.adverseBufferBps) / 10000),
        );
      price = quantize(
        side === "BUY"
          ? Math.min(price, book.ask - market.tick)
          : Math.max(price, book.bid + market.tick),
        market.tick,
        side === "SELL",
      );
      if(!(price>0))continue;
      const grossSideBps =
        ((side === "BUY" ? fair.value - price : price - fair.value) /
          fair.value) *
        10000;
      const netEdgeBps =
        grossSideBps -
        p.makerFeeBps -
        (adverseSelectionBufferBps + executionBufferBps + inventoryCostBps) / 2;
      if (netEdgeBps < p.minNetEdgeBps / 2) continue;
      const notional =
        ((p.capital * p.quotePct) / 100) *
        (q.state === "CAUTIOUS" ? 0.5 : 1) *
        Math.max(0.25, 1 - Math.abs(skew) * 0.5);
      const fee = 1 + p.makerFeeBps / 10000;
      const upper = Math.min(p.hardInventoryPct, p.targetInventoryPct + p.maxDirectionalPct) / 100;
      const lower = Math.max(100 - p.hardInventoryPct, p.targetInventoryPct - p.maxDirectionalPct) / 100;
      // Project inventory against post-fill equity, including maker fees.
      const maxInventoryBuy = Math.max(
        0,
        (upper * equity - inventoryValue) / (fair.value * (1 - upper) + upper * price * fee),
      );
      const maxInventorySell = Math.max(
        0,
        (inventoryValue - lower * equity) / (fair.value * (1 - lower) + lower * price * (2 - fee)),
      );
      const funds =
        side === "BUY"
          ? Math.min(account.quote / (price * fee), maxInventoryBuy)
          : Math.min(account.base, maxInventorySell);
      const quantity = quantize(
        Math.min(notional / price, funds, market.maxQty || Infinity),
        market.step,
      );
      const amount = quantity * price;
      if (
        !(quantity >= market.minQty) ||
        amount < market.minNotional ||
        (market.maxNotional && amount > market.maxNotional)
      )
        continue;
      const levels = (side === "BUY" ? book.bids : book.asks).slice(0, 5),
        depth = levels.reduce((s, [pr, qt]) => s + pr * qt, 0);
      if (depth < amount * p.minDepthMultiple) continue;
      const queueAhead =
        levels
          .filter(([pr]) => (side === "BUY" ? pr >= price : pr <= price))
          .reduce((s, [, qt]) => s + qt, 0) * p.queueMultiplier;
      quotes.push({
        side,
        price,
        quantity,
        notional: amount,
        grossSideBps,
        netEdgeBps,
        estimatedQueueAhead: queueAhead,
      });
    }
    if (!quotes.length) reasons.push("SIZE_DEPTH_OR_INVENTORY");
  }
  return {
    quotes,
    reasons,
    edge,
    inventoryPct,
    skew,
    state: reasons.length ? "PAUSED" : q.state,
  };
}
// Touch is diagnostic only. Queue reduction uses matching aggressor flow;
// cancellations ahead never improve queue estimates.
function consume(quote, trade, p, now) {
  const matching =
    quote.side === "BUY"
      ? trade.m === true && trade.price <= quote.price
      : trade.m === false && trade.price >= quote.price;
  if (
    !matching ||
    trade.at < quote.createdAt ||
    now - quote.createdAt < p.minQuoteRestMs
  )
    return { fill: 0, touch: false };
  const available = (trade.quantity * p.fillParticipationPct) / 100;
  const used = Math.min(quote.queueAhead, available);
  quote.queueAhead -= used;
  const fill = Math.max(
    0,
    Math.min(quote.quantity - quote.filledQuantity, available - used),
  );
  return { fill, touch: true, executedThroughLevel: available };
}
function applyFill(account, quote, quantity, fair, p, now) {
  const notional = quantity * quote.price,
    fee = (notional * p.makerFeeBps) / 10000;
  if (
    quantity <= 0 ||
    (quote.side === "BUY" && account.quote + 1e-9 < notional + fee) ||
    (quote.side === "SELL" && account.base + 1e-9 < quantity)
  )
    throw Error("Simulation ownership or reservation violated");
  let realized = 0;
  if (quote.side === "BUY") {
    account.averageCost =
      (account.base * account.averageCost + notional + fee) /
      (account.base + quantity);
    account.base += quantity;
    account.quote -= notional + fee;
  } else {
    realized = (quote.price - account.averageCost) * quantity - fee;
    account.base -= quantity;
    account.quote += notional - fee;
  }
  const grossCapture =
    (quote.side === "BUY" ? fair - quote.price : quote.price - fair) * quantity;
  account.fees += fee;
  account.grossSpreadCapture += grossCapture;
  account.realizedPnl += realized;
  account.turnover += notional;
  const equity = account.quote + account.base * fair;
  account.peakEquity = Math.max(account.peakEquity, equity);
  account.maxDrawdownPct = Math.max(account.maxDrawdownPct || 0, (account.peakEquity - equity) / account.peakEquity * 100);
  return {
    fee,
    grossCapture,
    realizedPnl: realized,
    equity,
    netPnl: equity - account.initialCapital,
    inventoryPnl:
      equity -
      account.initialCapital -
      account.grossSpreadCapture +
      account.fees,
    at: now,
  };
}
module.exports = {
  fairValue,
  quality,
  plan,
  consume,
  applyFill,
  quantize,
  quantile,
  mean,
  clamp,
};
