const { d, str, quantize, Decimal } = require("./decimal");
const { fault } = require("./policy");
const filter = (symbol, type) =>
  (symbol.filters || []).find((f) => f.filterType === type) || {};
function fresh(book, p, now = Date.now()) {
  return (
    !!book?.ready &&
    book.bids.length > 0 &&
    book.asks.length > 0 &&
    now - book.at <= p.maxBookAgeMs &&
    now - (book.eventAt || book.at) <= p.maxBookAgeMs &&
    book.at <= now + 1000 &&
    (book.eventAt || book.at) <= now + 1000 &&
    Number(book.bids[0][0]) < Number(book.asks[0][0])
  );
}
function topRate(edge, book) {
  return edge.side === "BUY" ? d(1).div(book.asks[0][0]) : d(book.bids[0][0]);
}
function checkFilters(
  symbol,
  price,
  qty,
  { market = false, reference, balances = {}, accountFilters = [] } = {},
) {
  const errors = [],
    px = d(price),
    q = d(qty),
    notional = px.mul(q);
  for (const f of [...(symbol.filters || []), ...accountFilters]) {
    const type = f.filterType;
    if (type === "PRICE_FILTER" && !market) {
      if (
        (d(f.minPrice || 0).gt(0) && px.lt(f.minPrice)) ||
        (d(f.maxPrice || 0).gt(0) && px.gt(f.maxPrice)) ||
        (d(f.tickSize || 0).gt(0) && !px.mod(f.tickSize).isZero())
      )
        errors.push(type);
    }
    if (type === "LOT_SIZE" || (type === "MARKET_LOT_SIZE" && market)) {
      if (
        q.lt(f.minQty || 0) ||
        (d(f.maxQty || 0).gt(0) && q.gt(f.maxQty)) ||
        (d(f.stepSize || 0).gt(0) && !q.mod(f.stepSize).isZero())
      )
        errors.push(type);
    }
    if (
      type === "MIN_NOTIONAL" &&
      (!market || f.applyToMarket) &&
      notional.lt(f.minNotional)
    )
      errors.push(type);
    if (
      type === "NOTIONAL" &&
      (((!market || f.applyMinToMarket) && notional.lt(f.minNotional)) ||
        ((!market || f.applyMaxToMarket) && notional.gt(f.maxNotional)))
    )
      errors.push(type);
    if (
      ["PERCENT_PRICE", "PERCENT_PRICE_BY_SIDE"].includes(type) &&
      reference
    ) {
      const avg = d(reference.price),
        buy = reference.side === "BUY",
        up =
          type === "PERCENT_PRICE"
            ? f.multiplierUp
            : buy
              ? f.bidMultiplierUp
              : f.askMultiplierUp,
        down =
          type === "PERCENT_PRICE"
            ? f.multiplierDown
            : buy
              ? f.bidMultiplierDown
              : f.askMultiplierDown;
      if (
        reference.mins !== Number(f.avgPriceMins) ||
        px.gt(avg.mul(up)) ||
        px.lt(avg.mul(down))
      )
        errors.push(type);
    }
    if (
      type === "MAX_POSITION" &&
      reference?.side === "BUY" &&
      d(balances[symbol.baseAsset]?.total || 0)
        .add(q)
        .gt(f.maxPosition)
    )
      errors.push(type);
    if (
      type === "MAX_ASSET" &&
      reference?.side === "BUY" &&
      f.asset === symbol.baseAsset &&
      d(balances[f.asset]?.total || 0)
        .add(q)
        .gt(f.limit)
    )
      errors.push(type);
  }
  if (!px.isFinite() || !q.isFinite() || px.lte(0) || q.lte(0))
    errors.push("INVALID_NUMBER");
  return [...new Set(errors)];
}
function simulateQuantity(
  edge,
  qty,
  limitPrice,
  book,
  feeRate = 0,
  adverseBps = 0,
) {
  let remaining = d(qty),
    base = d(0),
    quote = d(0),
    worst = d(0);
  const fills = [];
  for (const [price, quantity] of edge.side === "BUY" ? book.asks : book.bids) {
    const px = d(price).mul(
      d(1).add(
        d(adverseBps)
          .div(10000)
          .mul(edge.side === "BUY" ? 1 : -1),
      ),
    );
    if (edge.side === "BUY" ? px.gt(limitPrice) : px.lt(limitPrice)) break;
    const take = Decimal.min(remaining, d(quantity));
    if (take.lte(0)) continue;
    base = base.add(take);
    quote = quote.add(take.mul(px));
    remaining = remaining.sub(take);
    worst = px;
    const received = edge.side === "BUY" ? take : take.mul(px);
    fills.push({
      price: str(px),
      quantity: str(take),
      quoteQuantity: str(take.mul(px)),
      commission: str(received.mul(feeRate)),
      commissionAsset: edge.to,
    });
    if (remaining.lte(0)) break;
  }
  const input = edge.side === "BUY" ? quote : base,
    output = edge.side === "BUY" ? base : quote,
    fee = output.mul(feeRate);
  return {
    input: str(input),
    grossOutput: str(output),
    output: str(output.sub(fee)),
    fee: str(fee),
    feeAsset: edge.to,
    filledQuantity: str(base),
    quoteQuantity: str(quote),
    averagePrice: base.gt(0) ? str(quote.div(base)) : null,
    full: remaining.lte(0),
    worstPrice: str(worst),
    fills,
  };
}
function planLeg(
  edge,
  input,
  symbol,
  book,
  p,
  feeRate = 0,
  { now = Date.now(), adverseBps = 0 } = {},
) {
  if (!fresh(book, p, now)) throw fault("FX_BOOK_STALE");
  const lot = filter(symbol, "LOT_SIZE"),
    priceFilter = filter(symbol, "PRICE_FILTER"),
    buy = edge.side === "BUY",
    top = d(buy ? book.asks[0][0] : book.bids[0][0]);
  const limitPrice = quantize(
    top.mul(
      d(1).add(
        d(p.maxSlippageBps)
          .div(10000)
          .mul(buy ? 1 : -1),
      ),
    ),
    priceFilter.tickSize,
    !buy,
  );
  let capacity = d(0);
  for (const [px, q] of buy ? book.asks : book.bids) {
    if (buy ? d(px).gt(limitPrice) : d(px).lt(limitPrice)) break;
    capacity = capacity.add(q);
  }
  const qty = quantize(
    Decimal.min(
      buy ? d(input).div(limitPrice) : d(input),
      capacity,
      d(lot.maxQty || "1e24"),
    ),
    lot.stepSize,
  );
  const errors = checkFilters(symbol, limitPrice, qty);
  if (errors.length) throw fault("FX_FILTER_REJECTED", errors.join(", "));
  const result = simulateQuantity(
    edge,
    qty,
    limitPrice,
    book,
    feeRate,
    adverseBps,
  );
  const benchmark = buy
    ? d(result.filledQuantity).mul(top)
    : d(result.filledQuantity).mul(top);
  const slip = buy
    ? d(result.quoteQuantity).sub(benchmark)
    : benchmark.sub(result.quoteQuantity);
  return {
    ...edge,
    type: "LIMIT",
    timeInForce: "IOC",
    quantity: qty,
    price: limitPrice,
    inputAmount: str(input),
    reservedAmount: str(buy ? d(qty).mul(limitPrice) : qty),
    ...result,
    slippageBps: benchmark.gt(0)
      ? slip.div(benchmark).mul(10000).toNumber()
      : 0,
    inputResidual: str(d(input).sub(result.input)),
    bookId: book.lastUpdateId,
    bookAt: book.at,
  };
}
function feeRate(commission, side) {
  // Undiscounted standard + tax + special, including buyer/seller. Real native fees always come from fills.
  const key = side === "BUY" ? "buyer" : "seller";
  let rate = d(0);
  for (const group of [
    "standardCommission",
    "taxCommission",
    "specialCommission",
  ])
    rate = rate
      .add(commission[group]?.taker || 0)
      .add(commission[group]?.[key] || 0);
  if (
    !commission.standardCommission ||
    !rate.isFinite() ||
    rate.lt(0) ||
    rate.gte(1)
  )
    throw fault("FX_FEES_UNAVAILABLE");
  return rate.toNumber();
}
function evaluate(
  route,
  input,
  graph,
  books,
  p,
  fees = {},
  now = Date.now(),
  mode = "PAPER",
) {
  try {
    let gross = d(input),
      net = d(input),
      feeSum = d(0),
      age = 0;
    const legs = [],
      residuals = {};
    for (const edge of route.legs) {
      const book = books.get(edge.symbol),
        symbol = graph.symbols.get(edge.symbol);
      if (!symbol) throw fault("FX_SYMBOL_UNAVAILABLE");
      if (!fresh(book, p, now)) throw fault("FX_BOOK_STALE");
      gross = gross.mul(topRate(edge, book));
      const rate = fees[edge.symbol]?.[edge.side];
      if (rate == null) throw fault("FX_FEES_UNAVAILABLE");
      const leg = planLeg(edge, net, symbol, book, p, rate, {
        now,
        adverseBps: mode === "PAPER" ? p.paperAdverseSlippageBps : 0,
      });
      const used = d(leg.input).div(net);
      if (used.lt(0.95)) throw fault("FX_DEPTH_INSUFFICIENT");
      if (!leg.full || d(leg.output).lte(0))
        throw fault("FX_DEPTH_INSUFFICIENT");
      residuals[edge.from] = str(
        d(residuals[edge.from] || 0).add(leg.inputResidual),
      );
      net = d(leg.output);
      age = Math.max(age, now - book.at, now - (book.eventAt || book.at));
      legs.push(leg);
      feeSum = feeSum.add(rate);
    }
    // Unspent starting asset is still owned. Intermediate dust is not booked as expected realized profit.
    const final = net.add(residuals[route.assets[0]] || 0),
      grossEdge = gross.div(input).sub(1).mul(10000),
      allCosts = gross.sub(final).div(input).mul(10000),
      feesBps = feeSum.mul(10000),
      slippage = Decimal.max(0, allCosts.sub(feesBps));
    const netEdge = grossEdge.sub(allCosts).sub(p.executionBufferBps),
      profit = d(input).mul(netEdge).div(10000);
    return {
      route,
      legs,
      residuals,
      startAmount: str(input),
      finalAmount: str(final),
      grossEdgeBps: grossEdge.toNumber(),
      estimatedFeesBps: feesBps.toNumber(),
      estimatedSlippageBps: slippage.toNumber(),
      executionBufferBps: p.executionBufferBps,
      netEdgeBps: netEdge.toNumber(),
      executableSize: str(input),
      expectedGrossPnl: str(gross.sub(input)),
      expectedNetPnl: str(profit),
      depthBottleneck: legs.reduce((a, b) =>
        d(a.inputResidual)
          .div(a.inputAmount)
          .gt(d(b.inputResidual).div(b.inputAmount))
          ? a
          : b,
      ).symbol,
      routeAge: 0,
      marketDataAge: age,
      detectedAt: now,
      eligible: netEdge.gte(p.minNetEdgeBps),
      reason: netEdge.gte(p.minNetEdgeBps) ? null : "FX_EDGE_BELOW_THRESHOLD",
    };
  } catch (e) {
    return {
      route,
      eligible: false,
      reason: e.code || "FX_MARKET_UNAVAILABLE",
      detectedAt: now,
    };
  }
}
function executableOpportunity(
  route,
  maximum,
  graph,
  books,
  p,
  fees = {},
  now = Date.now(),
  mode = "PAPER",
) {
  const evaluateAt = (size) =>
    evaluate(route, size, graph, books, p, fees, now, mode);
  let result = evaluateAt(maximum);
  if (result.reason !== "FX_DEPTH_INSUFFICIENT") return result;
  let upper = d(maximum),
    size = upper,
    best = null;
  // Fixed work budget. Depth confirmation can reduce size; it never relaxes costs or filters.
  for (let attempt = 0; attempt < 6; attempt++) {
    size = size.div(2);
    result = evaluateAt(size);
    if (result.legs) {
      best = result;
      break;
    }
    if (result.reason !== "FX_DEPTH_INSUFFICIENT") return result;
    upper = size;
  }
  if (!best) return result;
  let lower = d(best.startAmount);
  for (let attempt = 0; attempt < 4; attempt++) {
    const midpoint = lower.add(upper).div(2),
      candidate = evaluateAt(midpoint);
    if (candidate.legs) {
      best = candidate;
      lower = midpoint;
    } else upper = midpoint;
  }
  return best;
}
function rates(graph, books, p, now = Date.now()) {
  const result = { USDT: 1 };
  for (const asset of graph.assets.filter((a) => a !== "USDT")) {
    const values = graph
      .paths(asset, "USDT", 2)
      .map((path) => {
        let value = d(1);
        for (const e of path) {
          const b = books.get(e.symbol);
          if (!fresh(b, p, now)) return null;
          value = value.mul(topRate(e, b));
        }
        return value.toNumber();
      })
      .filter((v) => v != null && v > 0);
    result[asset] = values.length ? Math.max(...values) : null;
  }
  return result;
}
function fairValue(graph, books, p, now = Date.now()) {
  const results = [];
  for (const asset of ["USDT", "USDC", ...graph.bridges]) {
    const ars = (graph.edges.get(asset) || []).find((e) => e.to === "ARS"),
      usd =
        asset === "USDT"
          ? null
          : (graph.edges.get(asset) || []).find((e) => e.to === "USDT");
    if (!ars || (asset !== "USDT" && !usd)) continue;
    const a = books.get(ars.symbol),
      u = usd && books.get(usd.symbol);
    if (!fresh(a, p, now) || (u && !fresh(u, p, now))) continue;
    const sell = topRate(ars, a).div(
      usd
        ? d(1).div(
            topRate({ ...usd, side: usd.side === "SELL" ? "BUY" : "SELL" }, u),
          )
        : 1,
    );
    // asset/ARS SELL divided by asset/USDT ASK gives an executable USDT -> bridge -> ARS rate.
    const arsBuy =
        ars.side === "SELL" ? d(a.asks[0][0]) : d(1).div(a.bids[0][0]),
      usdSell = usd ? topRate(usd, u) : d(1);
    results.push({
      asset,
      source: asset === "USDT" ? "DIRECT" : "SYNTHETIC",
      sellARSPerUSDT: sell.toNumber(),
      buyARSPerUSDT: arsBuy.div(usdSell).toNumber(),
      symbols: [ars.symbol, ...(usd ? [usd.symbol] : [])],
      age: Math.max(now - a.at, u ? now - u.at : 0),
    });
  }
  const direct = results.find((x) => x.asset === "USDT");
  return results.map((x) => ({
    ...x,
    differenceBps: direct
      ? (x.sellARSPerUSDT / direct.sellARSPerUSDT - 1) * 10000
      : null,
  }));
}
module.exports = {
  filter,
  fresh,
  topRate,
  checkFilters,
  simulateQuantity,
  planLeg,
  feeRate,
  evaluate,
  executableOpportunity,
  rates,
  fairValue,
};
