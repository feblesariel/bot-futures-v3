const MarketScanner = require('../../src/services/scanner');

function fixture() {
  const cycleId = 'fixture-current-cycle';
  const rows = Array.from({ length: 40 }, (_, index) => ({
    symbol: `CONTRACT${String(index + 1).padStart(2, '0')}USDT`,
    baseAsset: `CONTRACT${index + 1}`, settlementAsset: 'USDT', quoteAsset: 'USDT',
    quoteVolume: 100000000 - index * 1000000,
    spreadPct: .02, funding: .0001, eligible: true, reason: 'ELIGIBLE',
  }));
  const analyzed = rows.slice(0, 30).map((row, index) => ({
    ...row, cycleId, watchPriorityScore: 80 - index * .5,
    watchPriorityBreakdown: { fixture: true },
  }));
  // The real choose() keeps #9 as a resident instead of simply taking top 8.
  const now = 1700000000000;
  const watchRows = new MarketScanner().choose(analyzed, new Map([[rows[8].symbol, now]]), 8, 60000, now);
  const engine = {
    cycleId, lastScan: new Date(now), scanPromise: null,
    universe: { rows, last: now }, watchRows,
    regimes: new Map(analyzed.map(row => [row.symbol, { name: 'RANGE', confidence: 75 }])),
  };
  return { engine, bot: { mode: 'PAPER', settlementAsset: 'USDT' }, analyzed };
}

module.exports = { fixture };
