const n = (value) => Number(value || 0);
function activityMessage(event) {
  if (
    ["ENGINE_STATE_CHANGED", "ENGINE_DEGRADATION_ESCALATED"].includes(
      event.type,
    )
  ) {
    return (
      {
        RUNNING: "Futuros inició su operación",
        STOPPED: "Futuros se detuvo",
        STOPPING: "Futuros está completando las operaciones pendientes",
        DEGRADED: "Futuros necesita atención",
        RECONCILING: "Futuros está verificando sus operaciones",
      }[event.metadata?.to] || "Futuros actualizó su estado"
    );
  }
  const symbol = String(event.message || "").match(
    /\b[A-Z0-9]+(?:USDT|USDC)\b/,
  )?.[0];
  const side = String(event.message || "").match(/\b(?:LONG|SHORT)\b/)?.[0];
  if (event.type.endsWith("POSITION_OPENED")) {
    return ["Futuros abrió", symbol || "una posición", side]
      .filter(Boolean)
      .join(" ");
  }
  if (event.type.endsWith("POSITION_CLOSED")) {
    return "Futuros cerró " + (symbol || "una posición");
  }
  return "Futuros registró una actividad";
}
function consolidate(futures, fx) {
  const rate =
      futures.settlementAsset === "USDC" ? fx.inventory?.rates?.USDC : 1,
    capital = futures.capital || {},
    valued =
      !futures.error &&
      capital.botEquity != null &&
      rate > 0 &&
      capital.accountingStatus !== "PARTIALLY_VALUED";
  const f = {
    area: "FUTURES",
    mode: futures.mode,
    equity: valued ? n(capital.botEquity) * rate : null,
    allocated: valued ? n(capital.allocatedCapital) * rate : null,
    available: valued
      ? n(capital.cashFreeCapital ?? capital.freeCapital) * rate
      : null,
    reserved: valued
      ? n(capital.reservedMargin ?? capital.usedMargin) * rate
      : null,
    pnlToday: valued
      ? (futures.finances?.selected?.realizedPnlToday ?? capital.dayNet ?? 0) *
        rate
      : null,
    pnlTotal: valued
      ? n(capital.accumulatedPnl ?? capital.netPnl) * rate
      : null,
  };
  const complete =
      !fx.error &&
      fx.inventory?.equityUSDT != null &&
      fx.inventory?.valuationComplete !== false,
    x = {
      area: "FX",
      mode: fx.mode,
      equity: complete ? n(fx.inventory?.equityUSDT) : null,
      allocated: n(fx.authorizedCapital),
      available: complete ? n(fx.inventory?.availableUSDT) : null,
      reserved: complete ? n(fx.inventory?.reservedUSDT) : null,
      pnlToday: n(fx.statistics?.dailyCapitalResultUSDT),
      pnlTotal: complete ? n(fx.accounting?.totalCapitalResultUSDT) : null,
    };
  const totals = {};
  for (const mode of ["PAPER", "LIVE"]) {
    const rows = [f, ...(fx.enabled === false ? [] : [x])].filter((a) => a.mode === mode);
    totals[mode] = Object.fromEntries(
      [
        "equity",
        "allocated",
        "available",
        "reserved",
        "pnlToday",
        "pnlTotal",
      ].map((key) => [
        key,
        rows.some((r) => r[key] === null)
          ? null
          : rows.reduce((sum, r) => sum + r[key], 0),
      ]),
    );
    totals[mode].areas = rows.map((r) => r.area);
    totals[mode].valuationComplete = rows.every((r) => r.equity !== null);
  }
  return {
    areas: { futures: f, fx: x },
    totals,
    defaultContext: fx.enabled === false || f.mode === x.mode ? f.mode : "LIVE",
    unit: "USDT",
    dayTimezone: "UTC",
    scope: "BOT_OWNED_ONLY",
    mixedContexts: fx.enabled !== false && f.mode !== x.mode,
  };
}
async function overview(db, engine, fx) {
  const { credentialView, credentialFields } = require('./credential-status');
  const credentials = credentialView(await db.ExchangeCredential.findOne({attributes:credentialFields('binance')}), 'binance');
  const results = await Promise.allSettled([engine.snapshot(), fx ? fx.snapshot() : Promise.resolve({enabled:false,state:'DISABLED',configured:false,inventory:{valuationComplete:false,items:[]}})]);
  const futures =
      results[0].status === "fulfilled"
        ? results[0].value
        : {
            mode: (await engine.config()).mode,
            state: "DEGRADED",
            error: {
              code: results[0].reason.code || "FUTURES_STATUS_UNAVAILABLE",
            },
            positions: [],
            capital: {},
          },
    spot =
      results[1].status === "fulfilled"
        ? results[1].value
        : {
            mode: fx.mode,
            state: "DEGRADED",
            error: { code: results[1].reason.code || "FX_STATUS_UNAVAILABLE" },
            inventory: { valuationComplete: false, items: [] },
          };
  const events = await db.Event.findAll({
    where: {
      type: [
        "POSITION_OPENED",
        "POSITION_CLOSED",
        "ENGINE_STATE_CHANGED",
        "ENGINE_DEGRADATION_ESCALATED",
        "LIVE_POSITION_OPENED",
        "LIVE_POSITION_CLOSED",
      ],
    },
    attributes: ["id", "type", "message", "metadata", "createdAt", "mode"],
    order: [["id", "DESC"]],
    limit: 6,
  });
  const cycles = fx ? await db.FxCycle.findAll({
    where: {
      mode: fx.mode,
      kind: "ARBITRAGE",
      status: ["COMPLETED", "RECOVERED"],
    },
    attributes: ["id", "route", "actual", "completedAt", "mode", "status"],
    order: [["completedAt", "DESC"]],
    limit: 4,
  }) : [];
  const rebalances = fx ? await db.FxRebalance.findAll({
    where: { mode: fx.mode, status: "COMPLETED" },
    attributes: ["id", "kind", "createdAt", "mode", "costUSDT"],
    order: [["createdAt", "DESC"]],
    limit: 2,
  }) : [];
  const activity = [
    ...events.map((e) => ({
      id: "f" + e.id,
      area: "FUTURES",
      at: e.createdAt,
      message: activityMessage(e),
      mode: e.mode,
    })),
    ...cycles.map((c) => ({
      id: c.id,
      area: "FX",
      at: c.completedAt,
      message: "FX completó " + (c.route.assets || []).join(" → "),
      mode: c.mode,
      pnl: c.actual.netPnlUSDT,
    })),
    ...rebalances.map((r) => ({
      id: r.id,
      area: "FX",
      at: r.createdAt,
      message:
        r.kind === "BOOTSTRAP"
          ? "FX preparó su inventario"
          : "FX ajustó su inventario",
      mode: r.mode,
    })),
  ]
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 6);
  const attentions =
    [futures, spot].some((a) =>
      ["DEGRADED", "RECONCILING", "ERROR"].includes(a.state),
    ) ||
    (spot.configured && spot.marketHealth?.healthy === false);
  return {
    at: new Date().toISOString(),
    futures,
    fx: spot,
    consolidation: consolidate(futures, spot),
    activity,
    system: {
      state: attentions ? "ATTENTION" : "OPERATIONAL",
      backend: "CONNECTED",
      database: "CONNECTED",
      futures: futures.connections?.binanceRest || "PUBLIC_ONLY",
      futuresCredentials: credentials,
      spot: !fx ? "DISABLED" : spot.marketHealth?.healthy ? "CONNECTED" : "CONNECTING",
      marketData: futures.market?.state || "NOT_INITIALIZED",
    },
  };
}
module.exports = { consolidate, overview, activityMessage };
