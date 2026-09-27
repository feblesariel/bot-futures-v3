const db = require("../models");
const { Op } = require("sequelize");
const { calculate, normalize } = require("./features");
const { classify } = require("./regime");
const { StrategyEngine } = require("./strategies");
const { PortfolioRiskEngine, correlation } = require("./portfolio");
const { score } = require("./scoring");
const { mergePolicy } = require("./policy");
const intervals = {
    "5m": 300000,
    "15m": 900000,
    "1h": 3600000,
    "4h": 14400000,
  },
  n = (value) => Number(value || 0);
function fold(previous, candle, period) {
  const slot = Math.floor(candle.openTime / period) * period;
  if (previous?.openTime === slot)
    return {
      ...previous,
      high: Math.max(previous.high, candle.high),
      low: Math.min(previous.low, candle.low),
      close: candle.close,
      volume: previous.volume + candle.volume,
    };
  return {
    openTime: slot,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  };
}
function metrics(trades, initial) {
  const net = trades.reduce((s, t) => s + t.netPnl, 0),
    wins = trades.filter((t) => t.netPnl > 0),
    losses = trades.filter((t) => t.netPnl < 0),
    profit = wins.reduce((s, t) => s + t.netPnl, 0),
    loss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  let equity = initial,
    peak = initial,
    drawdown = 0,
    longest = 0,
    start = null;
  for (const t of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    equity += t.netPnl;
    peak = Math.max(peak, equity);
    const dd = ((peak - equity) / Math.max(1, peak)) * 100;
    drawdown = Math.max(drawdown, dd);
    if (dd > 0 && !start) start = t.exitAt;
    if (dd === 0 && start) {
      longest = Math.max(longest, t.exitAt - start);
      start = null;
    }
  }
  return {
    trades: trades.length,
    netPnl: net,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: loss ? profit / loss : null,
    expectancy: trades.length ? net / trades.length : 0,
    expectancyR: trades.length
      ? trades.reduce((s, t) => s + t.r, 0) / trades.length
      : 0,
    averageR: trades.length
      ? trades.reduce((s, t) => s + t.r, 0) / trades.length
      : 0,
    maxDrawdownPct: drawdown,
    fees: trades.reduce((s, t) => s + t.fees, 0),
    funding: trades.reduce((s, t) => s + n(t.funding), 0),
    averageWin: wins.length ? profit / wins.length : 0,
    averageLoss: losses.length ? -loss / losses.length : 0,
    averageMfe: trades.length
      ? trades.reduce((s, t) => s + t.mfe, 0) / trades.length
      : 0,
    averageMae: trades.length
      ? trades.reduce((s, t) => s + t.mae, 0) / trades.length
      : 0,
    longestDrawdownMs: longest,
    longTrades: trades.filter((t) => t.side === "LONG").length,
    shortTrades: trades.filter((t) => t.side === "SHORT").length,
  };
}
function applyExit(position, bar, policy, fundingRows) {
  const long = position.side === "LONG",
    unit = Math.abs(position.entry - position.initialStop),
    rules = policy.strategyPolicies[position.strategy] || {},
    events = [];
  for (const funding of fundingRows || [])
    if (
      funding.fundingTime > position.lastFunding &&
      funding.fundingTime <= bar.openTime
    ) {
      const payment =
        position.remaining *
        bar.open *
        n(funding.fundingRate) *
        (long ? -1 : 1);
      position.funding += payment;
      position.net += payment;
      position.lastFunding = funding.fundingTime;
    }
  position.high = Math.max(position.high, bar.high);
  position.low = Math.min(position.low, bar.low);
  const favorable = (bar.close - position.entry) * (long ? 1 : -1),
    r = unit ? favorable / unit : 0,
    stopHit = long
      ? bar.low <= position.currentStop
      : bar.high >= position.currentStop,
    targetHit = long ? bar.high >= position.target : bar.low <= position.target;
  const close = (rawPrice, fraction, reason) => {
    const qty = position.remaining * fraction,
      exit = rawPrice * (long ? 1 - position.slip : 1 + position.slip),
      gross = (exit - position.entry) * qty * (long ? 1 : -1),
      fee = exit * qty * position.fee;
    position.remaining -= qty;
    position.gross += gross;
    position.fees += fee;
    position.net += gross - fee;
    events.push({ qty, exit, reason, fee, gross });
  };
  if (stopHit || targetHit) {
    close(
      stopHit ? position.currentStop : position.target,
      1,
      stopHit ? "STOP_LOSS" : "TAKE_PROFIT",
    );
    return events;
  }
  if (rules.partialAtR && r >= n(rules.partialAtR) && !position.partial) {
    close(bar.close, n(rules.partialFraction || 0.5), "PARTIAL_TAKE_PROFIT");
    position.partial = true;
  }
  if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR)) {
    const buffer = position.entry * position.fee * 2,
      next = long ? position.entry + buffer : position.entry - buffer;
    if (long ? next > position.currentStop : next < position.currentStop)
      position.currentStop = next;
  }
  if (rules.trailingAtR && r >= n(rules.trailingAtR)) {
    let next;
    if (rules.trailingMode === "R_BASED") {
      const locked = Math.max(0, Math.floor(r) - 1);
      next = long
        ? position.entry + unit * locked
        : position.entry - unit * locked;
    } else
      next = long
        ? position.high - position.atr * n(rules.trailingAtr || 2)
        : position.low + position.atr * n(rules.trailingAtr || 2);
    if (long ? next > position.currentStop : next < position.currentStop)
      position.currentStop = next;
  }
  if (
    rules.timeStopHours &&
    bar.openTime - position.openTime > n(rules.timeStopHours) * 3600000 &&
    r < 0.25
  )
    close(bar.close, 1, "TIME_STOP");
  return events;
}
function simulate(
  symbol,
  raw,
  rawPolicy,
  selection = "AUTO",
  evaluationFrom = null,
  fundingRows = [],
) {
  const policy = mergePolicy(rawPolicy),
    rows = normalize(raw),
    frames = Object.fromEntries(Object.keys(intervals).map((key) => [key, []])),
    partial = {},
    strategies = new StrategyEngine(),
    riskEngine = new PortfolioRiskEngine(),
    trades = [],
    open = [],
    initial = n(policy.allocatedCapital),
    fee = n(policy.paperFeePct) / 100,
    slip = n(policy.paperSlippagePct) / 100;
  let balance = initial;
  const from = evaluationFrom || rows[0]?.openTime || 0;
  for (const bar of rows) {
    for (const position of [...open]) {
      const exits = applyExit(position, bar, policy, fundingRows);
      for (const event of exits) balance += event.gross - event.fee + 0;
      if (position.remaining <= 1e-10) {
        const mfe =
            (position.side === "LONG"
              ? position.high - position.entry
              : position.entry - position.low) * position.quantity,
          mae =
            (position.side === "LONG"
              ? position.entry - position.low
              : position.high - position.entry) * position.quantity,
          last = exits.at(-1);
        trades.push({
          ...position,
          exit: last?.exit || bar.close,
          exitAt: bar.openTime,
          reason: last?.reason || "EXIT",
          netPnl: position.net,
          fees: position.fees,
          funding: position.funding,
          r: position.net / Math.max(1e-12, position.riskUsd),
          mfe: Math.max(0, mfe),
          mae: Math.max(0, mae),
        });
        open.splice(open.indexOf(position), 1);
      }
    }
    for (const [key, period] of Object.entries(intervals)) {
      const previous = partial[key],
        next = fold(previous, bar, period);
      if (previous && previous.openTime !== next.openTime) {
        frames[key].push(previous);
        if (frames[key].length > 160) frames[key].shift();
      }
      partial[key] = next;
    }
    if (
      bar.openTime < from ||
      Object.values(frames).some((items) => items.length < 60)
    )
      continue;
    let features;
    try {
      features = Object.fromEntries(
        Object.keys(intervals).map((key) => [
          key,
          calculate(
            key === "5m" ? [...frames[key], partial[key]] : frames[key],
          ),
        ]),
      );
    } catch {
      continue;
    }
    const regime = classify(features),
      market = {
        quoteVolume: 1e9,
        liquidityProxy: 1e12,
        spreadPct: 0.02,
        funding: 0,
        nextFundingTime: null,
        filters: [
          {
            filterType: "MARKET_LOT_SIZE",
            stepSize: ".000001",
            minQty: ".000001",
            maxQty: "1000000000",
          },
          { filterType: "MIN_NOTIONAL", notional: "1" },
        ],
      },
      options = strategies
        .detect(symbol, regime, features, market, policy, bar.openTime)
        .filter((item) => selection === "AUTO" || item.strategy === selection)
        .map((item) => score(item))
        .sort((a, b) => b.score - a.score);
    if (!options.length || open.length >= n(policy.maxOpenPositions)) continue;
    const opportunity = options[0];
    if (
      opportunity.score < n(policy.minScore) ||
      open.some((p) => p.symbol === symbol)
    )
      continue;
    const positions = open.map((p) => ({
        symbol: p.symbol,
        side: p.side,
        strategy: p.strategy,
        plannedRiskUsd: p.riskUsd,
        margin: p.margin,
        notional: p.notional,
      })),
      portfolio = {
        capital: Math.min(balance, initial),
        riskBasis: policy.autoCompound ? Math.min(balance, initial) : initial,
        freeCapital:
          Math.min(balance, initial) -
          positions.reduce((s, p) => s + n(p.margin), 0),
        availableRisk:
          (initial * n(policy.maxTotalOpenRiskPct)) / 100 -
          positions.reduce((s, p) => s + n(p.plannedRiskUsd), 0),
        openRisk: positions.reduce((s, p) => s + n(p.plannedRiskUsd), 0),
        longRisk: positions
          .filter((p) => p.side === "LONG")
          .reduce((s, p) => s + n(p.plannedRiskUsd), 0),
        shortRisk: positions
          .filter((p) => p.side === "SHORT")
          .reduce((s, p) => s + n(p.plannedRiskUsd), 0),
        strategyRisk: Object.fromEntries(
          [...new Set(positions.map((p) => p.strategy))].map((k) => [
            k,
            positions
              .filter((p) => p.strategy === k)
              .reduce((s, p) => s + n(p.plannedRiskUsd), 0),
          ]),
        ),
        multiplier: 1,
        state: "NORMAL",
      },
      plan = riskEngine.plan(
        opportunity,
        policy,
        portfolio,
        positions,
        new Map([[symbol, features]]),
        market,
      );
    if (!plan.accepted) continue;
    const entry =
        opportunity.entryReference *
        (opportunity.direction === "LONG" ? 1 + slip : 1 - slip),
      postFill = riskEngine.validatePostFill({
        op: opportunity,
        fillPrice: entry,
        quantity: plan.quantity,
        leverage: plan.leverage,
        policy,
        portfolio,
        positions,
        featureMap: new Map([[symbol, features]]),
        exchange: market,
      });
    if (!postFill.accepted) continue;
    const entryFee = entry * plan.quantity * fee,
      riskUsd = postFill.actualRisk;
    balance -= entryFee;
    open.push({
      symbol,
      side: opportunity.direction,
      strategy: opportunity.strategy,
      regime: opportunity.regime,
      score: opportunity.score,
      openTime: bar.openTime,
      entry,
      initialStop: opportunity.stopPrice,
      currentStop: opportunity.stopPrice,
      target: opportunity.targetCandidates[0],
      quantity: plan.quantity,
      remaining: plan.quantity,
      riskUsd,
      entryFee,
      fees: entryFee,
      gross: 0,
      net: -entryFee,
      funding: 0,
      lastFunding: bar.openTime,
      high: entry,
      low: entry,
      atr: features["15m"].atr,
      fee,
      slip,
      margin: postFill.margin,
      notional: postFill.actualNotional,
      leverage: plan.leverage,
    });
  }
  return {
    metrics: metrics(trades, initial),
    trades: trades.slice(-2000),
    openAtEnd: open.length,
    caveats: [
      "Se usan velas 1m para aproximar decisiones intravela 5m.",
      "Si Stop y Target ocurren en la misma vela 1m, se prioriza el Stop.",
      "Funding sólo se incluye cuando Binance entrega el historial solicitado.",
    ],
  };
}
function portfolioize(results, policy) {
  const all = results
      .flatMap((x) => x.trades)
      .sort((a, b) => a.openTime - b.openTime),
    accepted = [],
    rejected = [];
  for (const trade of all) {
    const active = accepted.filter((x) => x.exitAt > trade.openTime),
      openRisk = active.reduce((s, x) => s + n(x.riskUsd), 0),
      sameDirection = active
        .filter((x) => x.side === trade.side)
        .reduce((s, x) => s + n(x.riskUsd), 0),
      sameStrategy = active
        .filter((x) => x.strategy === trade.strategy)
        .reduce((s, x) => s + n(x.riskUsd), 0),
      maxTotal =
        (n(policy.allocatedCapital) * n(policy.maxTotalOpenRiskPct)) / 100,
      maxDirection =
        (n(policy.allocatedCapital) * n(policy.maxDirectionalRiskPct)) / 100,
      maxStrategy =
        (n(policy.allocatedCapital) * n(policy.maxStrategyRiskPct)) / 100;
    if (
      active.length >= n(policy.maxOpenPositions) ||
      openRisk + n(trade.riskUsd) > maxTotal ||
      sameDirection + n(trade.riskUsd) > maxDirection ||
      sameStrategy + n(trade.riskUsd) > maxStrategy
    )
      rejected.push({ ...trade, rejected: "PORTFOLIO_LIMIT" });
    else accepted.push(trade);
  }
  return {
    trades: accepted,
    rejected,
    metrics: metrics(accepted, n(policy.allocatedCapital)),
  };
}
function walkForward(
  symbol,
  rows,
  policy,
  strategy,
  options = {},
  funding = [],
) {
  const trainDays = n(options.trainDays || 30),
    testDays = n(options.testDays || 10),
    stepDays = n(options.stepDays || 10),
    day = 86400000,
    start = rows[0]?.openTime,
    end = rows.at(-1)?.openTime,
    windows = [];
  for (
    let trainStart = start;
    trainStart + trainDays * day + testDays * day <= end;
    trainStart += stepDays * day
  ) {
    const trainEnd = trainStart + trainDays * day,
      testEnd = trainEnd + testDays * day,
      trainRows = rows.filter(
        (x) => x.openTime >= trainStart - 10 * day && x.openTime < trainEnd,
      ),
      testRows = rows.filter(
        (x) => x.openTime >= trainEnd - 10 * day && x.openTime < testEnd,
      ),
      train = simulate(
        symbol,
        trainRows,
        policy,
        strategy,
        trainStart,
        funding,
      ),
      test = simulate(symbol, testRows, policy, strategy, trainEnd, funding);
    windows.push({
      trainStart,
      trainEnd,
      testEnd,
      inSample: train.metrics,
      outOfSample: test.metrics,
      outOfSampleTrades: test.trades,
    });
  }
  const oos = windows.flatMap((x) => x.outOfSampleTrades),
    aggregate = metrics(oos, n(policy.allocatedCapital)),
    warnings = [];
  if (windows.length < 3)
    warnings.push("Muestra walk-forward pequeña: menos de 3 ventanas.");
  const trainNet = windows.reduce((s, x) => s + n(x.inSample.netPnl), 0),
    testNet = windows.reduce((s, x) => s + n(x.outOfSample.netPnl), 0);
  if (trainNet > 0 && testNet < 0)
    warnings.push(
      "Buen resultado in-sample y resultado negativo out-of-sample: riesgo de sobreajuste.",
    );
  if (aggregate.trades < 30)
    warnings.push("Menos de 30 operaciones OOS; evidencia insuficiente.");
  return {
    windows: windows.map(({ outOfSampleTrades, ...rest }) => rest),
    aggregateOos: aggregate,
    warnings,
    configVersion: "research-v3.2",
  };
}
class ResearchService {
  constructor(binance) {
    this.binance = binance;
    this.running = false;
  }
  async candles(symbol, from, to) {
    const rows = await db.CandleCache.findAll({
        where: {
          symbol,
          interval: "1m",
          openTime: { [Op.gte]: from, [Op.lt]: to },
        },
        order: [["openTime", "ASC"]],
      }),
      cache = new Map(rows.map((row) => [n(row.openTime), row.toJSON()]));
    for (let cursor = from; cursor < to; cursor += 1500 * 60000) {
      const end = Math.min(to, cursor + 1500 * 60000);
      if (
        [...cache.keys()].filter((time) => time >= cursor && time < end)
          .length >=
        Math.floor((end - cursor) / 60000) - 2
      )
        continue;
      const batch = normalize(
        await this.binance.candles({
          symbol,
          interval: "1m",
          startTime: cursor,
          endTime: end - 1,
          limit: 1500,
        }),
      );
      await db.CandleCache.bulkCreate(
        batch.map((item) => ({ symbol, interval: "1m", ...item })),
        { ignoreDuplicates: true },
      );
      for (const item of batch) cache.set(item.openTime, item);
    }
    return [...cache.values()].sort((a, b) => n(a.openTime) - n(b.openTime));
  }
  async funding(symbol, from, to) {
    const rows = [];
    for (let cursor = from; cursor < to; cursor += 300 * 86400000) {
      const batch = await this.binance.fundingHistory(
        symbol,
        cursor,
        Math.min(to, cursor + 300 * 86400000),
      );
      rows.push(...batch);
    }
    return rows.map((x) => ({
      fundingTime: n(x.fundingTime),
      fundingRate: n(x.fundingRate),
    }));
  }
  async run(symbolInput, from, to, rawPolicy, strategy = "AUTO", options = {}) {
    if (this.running) throw Error("Ya hay un backtest en curso.");
    const symbols = (
      Array.isArray(symbolInput) ? symbolInput : String(symbolInput).split(",")
    )
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);
    if (
      !symbols.length ||
      symbols.length > 10 ||
      symbols.some((x) => !/^[A-Z0-9]{5,20}$/.test(x)) ||
      !["AUTO", "MEAN_REVERSION", "TREND_PULLBACK", "BREAKOUT"].includes(
        strategy,
      ) ||
      to - from > 365 * 86400000 ||
      to - from < 3 * 86400000
    )
      throw Error(
        "Símbolos, estrategia o período inválido (3 a 365 días; máximo 10 contratos).",
      );
    const settlementAsset = String(
      options.settlementAsset || rawPolicy.settlementAsset || "USDT",
    ).toUpperCase();
    if (!["USDT", "USDC"].includes(settlementAsset))
      throw Error("Stablecoin de research inválida.");
    const exchangeInfo = await this.binance.exchangeInfo();
    const allowed = new Set(
      exchangeInfo.symbols
        .filter(
          (item) =>
            item.status === "TRADING" &&
            item.contractType === "PERPETUAL" &&
            item.quoteAsset === settlementAsset &&
            item.marginAsset === settlementAsset,
        )
        .map((item) => item.symbol),
    );
    const invalid = symbols.filter((symbol) => !allowed.has(symbol));
    if (invalid.length)
      throw Error(
        `${invalid.join(", ")} no pertenece al universo ${settlementAsset} USD-M PERPETUAL.`,
      );
    this.running = true;
    let record;
    try {
      const policy = mergePolicy(rawPolicy);
      record = await db.BacktestRun.create({
        symbol: symbols.join(","),
        settlementAsset,
        strategy,
        status: "RUNNING",
        parameters: { from, to, settlementAsset, policy, options },
      });
      const results = [];
      for (const symbol of symbols) {
        const [rows, funding] = await Promise.all([
            this.candles(symbol, from - 10 * 86400000, to),
            this.funding(symbol, from, to).catch(() => []),
          ]),
          result = simulate(symbol, rows, policy, strategy, from, funding),
          walk = options.walkForward
            ? walkForward(symbol, rows, policy, strategy, options, funding)
            : null;
        results.push({ symbol, ...result, walkForward: walk });
      }
      const portfolio = portfolioize(results, policy),
        walks = results
          .map((x) => ({ symbol: x.symbol, walkForward: x.walkForward }))
          .filter((x) => x.walkForward);
      await record.update({
        status: "COMPLETED",
        metrics: {
          ...portfolio.metrics,
          symbols: symbols.length,
          rejectedByPortfolio: portfolio.rejected.length,
          walkForward: walks,
        },
        trades: portfolio.trades,
      });
      return record;
    } catch (error) {
      if (record)
        await record
          .update({ status: "ERROR", error: error.message })
          .catch(() => {});
      throw error;
    } finally {
      this.running = false;
    }
  }
}
module.exports = {
  ResearchService,
  simulate,
  metrics,
  walkForward,
  portfolioize,
};
