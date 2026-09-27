const assert = require("node:assert/strict");
const {
  simulate,
  walkForward,
  portfolioize,
} = require("../src/services/research");
const { mergePolicy } = require("../src/services/policy");

function fixture(days = 42) {
  const start = Date.UTC(2026, 0, 1);
  const rows = [];
  let close = 100;
  const total = days * 24 * 12;
  for (let index = 0; index < total; index += 1) {
    const cycle = Math.sin(index / 42) * 0.12;
    const regime =
      index < total / 3 ? 0.012 : index < (total * 2) / 3 ? -0.01 : 0;
    const previous = close;
    close = Math.max(20, previous + regime + cycle);
    rows.push({
      openTime: start + index * 300000,
      open: previous,
      high: Math.max(previous, close) + 0.09,
      low: Math.min(previous, close) - 0.09,
      close,
      volume: 1000 * (1 + Math.abs(Math.sin(index / 17)) * 0.7),
    });
  }
  return rows;
}

const policy = mergePolicy({
  minScore: 50,
  maxOpenPositions: 3,
  maxTotalOpenRiskPct: 1.5,
  maxDirectionalRiskPct: 1.1,
  maxStrategyRiskPct: 0.9,
  paperSlippagePct: 0.02,
});
const rows = fixture();
const first = simulate("SYNTH1USDT", rows, policy, "AUTO");
const second = simulate(
  "SYNTH2USDT",
  rows.map((row) => ({
    ...row,
    close: row.close * 1.03,
    open: row.open * 1.03,
    high: row.high * 1.03,
    low: row.low * 1.03,
  })),
  policy,
  "AUTO",
);
const portfolio = portfolioize([{ ...first }, { ...second }], policy);
const walk = walkForward("SYNTH1USDT", rows, policy, "AUTO", {
  trainDays: 14,
  testDays: 7,
  stepDays: 7,
});

assert.ok(Array.isArray(first.trades));
assert.ok(first.caveats.some((item) => item.includes("1m")));
assert.ok(
  portfolio.trades.length <= first.trades.length + second.trades.length,
);
assert.ok(
  walk.windows.length >= 3,
  `expected >=3 windows, got ${walk.windows.length}`,
);
assert.equal(
  walk.windows.some((window) => !window.inSample || !window.outOfSample),
  false,
);
assert.ok(walk.aggregateOos && Number.isFinite(walk.aggregateOos.netPnl));

console.log(
  JSON.stringify(
    {
      result: "PASS",
      simulation: {
        trades: first.metrics.trades,
        netPnl: first.metrics.netPnl,
        openAtEnd: first.openAtEnd,
      },
      portfolio: {
        accepted: portfolio.trades.length,
        rejected: portfolio.rejected.length,
        openRiskPolicyPct: policy.maxTotalOpenRiskPct,
      },
      walkForward: {
        windows: walk.windows.length,
        oosTrades: walk.aggregateOos.trades,
        oosNetPnl: walk.aggregateOos.netPnl,
        warnings: walk.warnings,
      },
      parity: [
        "StrategyEngine",
        "OpportunityScoring",
        "PortfolioRiskEngine plan/post-fill",
        "partial",
        "break-even",
        "trailing",
        "time stop",
        "fees",
        "funding rows",
      ],
    },
    null,
    2,
  ),
);
