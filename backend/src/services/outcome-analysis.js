const n = (x) => Number(x ?? 0);
const buckets = ["<70", "70?74", "75?79", "80?84", "85?89", "90+"];
function scoreBucket(s) {
  return s >= 90
    ? "90+"
    : s >= 85
      ? "85?89"
      : s >= 80
        ? "80?84"
        : s >= 75
          ? "75?79"
          : s >= 70
            ? "70?74"
            : "<70";
}
function outcomeAnalysis(trades, initialCapital) {
  const summarize = (items) => {
    const wins = items.filter((t) => n(t.netPnl) > 0),
      loss = items.reduce((s, t) => s + Math.max(0, -n(t.netPnl)), 0),
      profit = wins.reduce((s, t) => s + n(t.netPnl), 0);
    let curve = initialCapital,
      peak = curve,
      dd = 0;
    for (const t of [...items].sort((a, b) => a.exitAt - b.exitAt)) {
      curve += n(t.netPnl);
      peak = Math.max(peak, curve);
      dd = Math.max(dd, peak - curve);
    }
    const average = (field) => {
      const observed = items.filter(
        (t) => t[field] != null && Number.isFinite(Number(t[field])),
      );
      return observed.length
        ? observed.reduce((sum, t) => sum + Number(t[field]), 0) /
            observed.length
        : null;
    };
    return {
      count: items.length,
      sample: items.length,
      averageWinner: wins.length ? profit / wins.length : null,
      averageLoser: items.filter((t) => n(t.netPnl) < 0).length
        ? -loss / items.filter((t) => n(t.netPnl) < 0).length
        : null,
      winRate: items.length ? (wins.length / items.length) * 100 : null,
      expectancyR: average("r"),
      netExpectancy: average("netPnl"),
      profitFactor: loss ? profit / loss : null,
      closedTradeDrawdownUsd: dd,
      averageMae: average("mae"),
      averageMfe: average("mfe"),
      evidence: items.length < 30 ? "INSUFFICIENT_DATA" : "DESCRIPTIVE_ONLY",
    };
  };
  const group = (key) =>
    Object.fromEntries(
      [...new Set(trades.map(key))].map((k) => [
        k,
        summarize(trades.filter((t) => key(t) === k)),
      ]),
    );
  return {
    scoreBuckets: Object.fromEntries(
      buckets.map((b) => [
        b,
        summarize(trades.filter((t) => scoreBucket(t.score) === b)),
      ]),
    ),
    versions: group(
      (t) =>
        t.strategyEngineVersion || t.opportunity?.strategyEngineVersion || "3",
    ),
    strategies: group((t) => t.strategy),
    regimes: group((t) => t.regime),
    regimeTransition: group((t) =>
      t.opportunity?.regimeTransition?.from
        ? t.opportunity.regimeTransition.minutesSinceChange <= 30
          ? "CHANGE_OBSERVED_WITHIN_30M"
          : "OLDER_CHANGE"
        : "NO_PRIOR_REGIME_OBSERVED",
    ),
    excursions: {
      source: "OBSERVED_PRICES_OR_CONSERVATIVE_OHLC",
      observedTrades: trades.filter((t) => t.excursion).length,
      reached: Object.fromEntries(
        [1, 1.5, 2, 3, 4].map((level) => [
          level,
          trades.filter((t) => t.excursion?.maxMfeR >= level).length,
        ]),
      ),
      averageGivebackR: trades.some((t) => t.excursion?.givebackR != null)
        ? trades
            .filter((t) => t.excursion?.givebackR != null)
            .reduce((sum, t) => sum + t.excursion.givebackR, 0) /
          trades.filter((t) => t.excursion?.givebackR != null).length
        : null,
      timings: trades
        .filter((t) => t.excursion)
        .map((t) => ({
          symbol: t.symbol,
          source: t.excursion.source,
          maeBeforeWinnerR: t.excursion.maeBeforeWinnerR,
          givebackR: t.excursion.givebackR,
          ...t.excursion.timings,
          maeBeforePositiveR: t.excursion.maeBeforePositiveR,
          maxMfeR: t.excursion.maxMfeR,
          maxMaeR: t.excursion.maxMaeR,
        })),
    },
    exits: {
      reachedOneR: trades.filter(
        (t) => t.reachedOneR || t.reason === "TAKE_PROFIT",
      ).length,
      reachedOneRThenTarget: trades.filter(
        (t) =>
          (t.reachedOneR || t.reason === "TAKE_PROFIT") &&
          t.reason === "TAKE_PROFIT",
      ).length,
      breakEvenExits: trades.filter((t) => t.reason === "BREAK_EVEN").length,
      trailingExits: trades.filter((t) => t.reason === "TRAILING_STOP").length,
      partialTrades: trades.filter((t) => t.partial).length,
      returnedInsideBreakoutRange: trades.filter((t) => t.returnedInsideRange)
        .length,
      byReason: group((t) => t.reason),
    },
    caveats: [
      "Buckets describen únicamente operaciones admitidas/cerradas, con sesgo de selección; no calibran probabilidades.",
      "DD por bucket es de cierres y no DD mark-to-market de una cartera independiente.",
      "MFE/MAE y cruces R dependen de la fuente observada; OHLC1m no prueba orden intraminuto, ni ticks prueban un camino continuo.",
      "BE antes de target requiere contrafactual por simulación; un cierre BE aislado no demuestra un target posterior.",
    ],
  };
}

module.exports = { outcomeAnalysis };
