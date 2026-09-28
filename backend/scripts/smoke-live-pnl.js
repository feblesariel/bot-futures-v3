const assert = require('node:assert/strict');
const { positionMetrics } = require('../src/services/accounting');
const { stopCloseReason } = require('../src/services/exit');
const Exit = require('../src/services/exit');
const { applyExit } = require('../src/services/research');
const db = require('../src/models');
const { positionRisk } = require('../src/services/portfolio');
const Engine = require('../src/services/engine');
try {
  const engine = new Engine({ filters: new Map([['LEGACYUSDC', { tick: '.01', step: '.1' }]]) }, { add: async () => {} }, { send: async () => {} });
  const legacy = engine.positionView({ symbol: 'LEGACYUSDC', mode: 'PAPER', entryPrice: 100 });
  assert.equal(legacy.tickSize, '.01'); assert.equal(legacy.stepSize, '.1');
  assert.equal(positionRisk({ plannedRiskUsd: '0.00000000', notional: 10000 }), 0);
  assert.equal(positionRisk({ plannedRiskUsd: null, notional: 10000 }), 500);
  const live = positionMetrics({ mode: 'LIVE', side: 'LONG', entryPrice: 100, remainingQuantity: 2, margin: 100, initialRiskUsd: 10, netPnl: -1, managedByBot: false, exchangeSnapshot: { markPrice: 105, unrealizedPnl: 10, lastSync: Date.now() } });
  assert.equal(live.unrealizedPnl, 10); assert.equal(live.pnlPct, 10); assert.equal(live.currentR, null); assert.equal(live.external, true);
  assert.equal(positionMetrics({...live,managedByBot:true}).currentR,.9);
  const paper = positionMetrics({ mode: 'PAPER', side: 'SHORT', entryPrice: 100, remainingQuantity: 2, margin: 100, initialRiskUsd: 10, netPnl: -1 }, 95, true); assert.equal(paper.unrealizedPnl, 10);
  assert.equal(positionMetrics({ mode: 'PAPER' }).unrealizedPnl, null);
  assert.equal(stopCloseReason({ stopPrice: 98, currentStop: 100.08, exitState: { stopUpdates: [{ reason: 'BREAK_EVEN' }] } }), 'BREAK_EVEN');
  const exits = new Exit(); assert.equal(exits.trailingPrice({ side: 'LONG', currentStop: 100 }, { trailingMode: 'SWING' }, 108, 100, 2), 100);
  assert.equal(exits.trailingPrice({ side: 'LONG', currentStop: 100 }, { trailingMode: 'SWING' }, 108, 100, 2, { '15m': { atr: 2, recentLow: 104 } }), 103.5);
  const researchPosition = { strategy: 'TREND_PULLBACK', side: 'LONG', entry: 100, initialStop: 98, currentStop: 100.08, stopReason: 'BREAK_EVEN', target: 105, remaining: 2, quantity: 2, high: 102, low: 100, net: 0, funding: 0, fees: 0, gross: 0, lastFunding: 1, slip: 0, fee: .0004 };
  const result = applyExit(researchPosition, { openTime: 3, open: 101, high: 102, low: 100, close: 101 }, { strategyPolicies: { TREND_PULLBACK: {} } }, [{ fundingTime: 2, fundingRate: .0001 }]); assert.equal(result[0].reason, 'BREAK_EVEN'); assert.ok(Math.abs(researchPosition.funding + .0202) < 1e-12);
  console.log('PASS live/paper PnL, ROI/R, missing mark, protected stop semantics, fresh swing trail and research funding');
} catch (e) { console.error(e.stack); process.exitCode = 1; } finally { db.sequelize.close(); }
