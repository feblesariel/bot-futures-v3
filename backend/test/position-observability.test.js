const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels } = require('./helpers');
const { projectPositionHistory } = service('position-history');
const { AccountingService, positionMetrics } = service('accounting');

const now = new Date('2026-09-30T12:00:00.000Z');
function sample(overrides = {}) {
  return {
    id: 2, mode: 'PAPER', managedByBot: true, strategy: 'TREND_PULLBACK', symbol: 'NEARUSDT', settlementAsset: 'USDT', side: 'LONG', status: 'OPEN_PROTECTED',
    entryPrice: 5, quantity: 120, remainingQuantity: 120, notional: 600, margin: 600, leverage: 1,
    stopPrice: 4.9, currentStop: 4.9, targetPrice: 5.22, initialRiskUsd: 12, plannedRiskUsd: 12,
    fees: .27, funding: 0, grossPnl: 0, netPnl: -.27, openedAt: '2026-09-30T09:00:00.000Z',
    thesis: { initialExecution: { entryPrice: 5, quantity: 120, notional: 600, margin: 600, leverage: 1, riskUsd: 12, source: 'CONFIRMED_PAPER_FILL' } },
    policySnapshot: { marginMode: 'ISOLATED', strategyPolicies: { TREND_PULLBACK: { partialAtR: 1.5, partialFraction: .33, breakEvenAtR: 1.5, trailingAtR: 2, trailingMode: 'SWING', timeStopHours: 36 } } },
    exitState: { stopUpdates: [] }, fundingState: {}, unrealizedPnl: 24,
    ...overrides,
  };
}
const entryOrder = { id: 1, kind: 'ENTRY', createdAt: '2026-09-30T09:00:01.000Z' };
const entryFill = { id: 1, orderId: 1, side: 'LONG', quantity: 120, price: 5, commission: .27, commissionAsset: 'USDT', executedAt: '2026-09-30T09:00:01.000Z' };

test('opening projection keeps initial and current exposure equal without redundant reduction', () => {
  const audit = projectPositionHistory(sample(), [entryOrder], [entryFill], [], now);
  assert.equal(audit.initialExposure.quantity, 120);
  assert.equal(audit.currentExposure.quantity, 120);
  assert.equal(audit.initialExposure.margin, 600);
  assert.equal(audit.currentExposure.margin, 600);
  assert.equal(audit.currentExposure.reductionPct, 0);
  assert.equal(audit.unrealizedResult.accumulatedNetPnl,23.73);
  assert.equal(audit.realizedResult.commissionSummary.total,.27);
  assert.deepEqual(audit.realizedResult.commissionSummary.assets.map(row=>row.asset),['USDT']);
});

test('partial preserves immutable initial quantity/margin and exposes current exposure, released margin and realized PnL', () => {
  const position = sample({ remainingQuantity: 80, notional: 400, margin: 400, partialTaken: true, plannedRiskUsd: 8, fees: .36, grossPnl: 6.4, netPnl: 6.04 });
  const orders = [entryOrder, { id: 2, kind: 'PARTIAL', filledQuantity: 40, averagePrice: 5.16, createdAt: '2026-09-30T10:00:00.000Z' }];
  const fills = [entryFill, { id: 2, orderId: 2, side: 'SELL', quantity: 40, price: 5.16, commission: .09, commissionAsset: 'USDT', realizedPnl: 6.4, executedAt: '2026-09-30T10:00:00.000Z' }];
  const audit = projectPositionHistory(position, orders, fills, [], now);
  assert.equal(audit.initialExposure.quantity, 120);
  assert.equal(audit.currentExposure.quantity, 80);
  assert.equal(audit.initialExposure.margin, 600);
  assert.equal(audit.currentExposure.margin, 400);
  assert.equal(audit.currentExposure.marginReleased, 200);
  assert.equal(audit.realizedResult.grossPnl, 6.4);
  assert.equal(audit.riskEvolution.initialRiskUsd, 12);
  assert.equal(audit.riskEvolution.currentRiskUsd, 8);
  assert.ok(Math.abs(audit.managementTimeline.find(event => event.type === 'PARTIAL_EXIT').data.netPnl - 6.31) < 1e-10);
});

test('unrealized PnL values only remainingQuantity', () => {
  const view = positionMetrics(sample({ entryPrice: 100, quantity: 10, remainingQuantity: 6, margin: 600 }), 110, true);
  assert.equal(view.unrealizedPnl, 60);
});

test('break-even and trailing keep initial stop, current stop and deduplicated ordered history', () => {
  const updates = [
    { at: '2026-09-30T10:00:01.000Z', price: 5.004, reason: 'BREAK_EVEN' },
    { at: '2026-09-30T10:30:00.000Z', price: 5.08, reason: 'SWING_TRAILING' },
    { at: '2026-09-30T10:30:00.000Z', price: 5.08, reason: 'SWING_TRAILING' },
    { at: '2026-09-30T10:45:00.000Z', price: 5.11, reason: 'SWING_TRAILING' },
  ];
  const audit = projectPositionHistory(sample({ currentStop: 5.11, plannedRiskUsd: 0, exitState: { stopUpdates: updates } }), [entryOrder], [entryFill], [], now);
  assert.equal(audit.stopEvolution.initialStop, 4.9);
  assert.equal(audit.stopEvolution.breakEvenStop, 5.004);
  assert.equal(audit.stopEvolution.currentStop, 5.11);
  assert.equal(audit.riskEvolution.currentRiskUsd, 0);
  assert.equal(audit.managementState.trailing.state, 'ACTIVE');
  assert.equal(audit.managementTimeline.filter(event => event.type === 'TRAILING_ACTIVATED').length, 1);
  assert.equal(audit.managementTimeline.filter(event => ['TRAILING_ACTIVATED', 'STOP_MOVED'].includes(event.type)).length, 2);
  assert.deepEqual(audit.managementTimeline.map(event => event.at), [...audit.managementTimeline.map(event => event.at)].sort());
});

test('restart reconstruction is deterministic from persisted snapshots, orders and fills', () => {
  const position = sample({ remainingQuantity: 80, margin: 400, notional: 400, partialTaken: true, exitState: { stopUpdates: [{ at: '2026-09-30T10:00:01.000Z', price: 5.004, reason: 'BREAK_EVEN' }] } });
  const orders = [entryOrder, { id: 2, kind: 'PARTIAL', filledQuantity: 40, createdAt: '2026-09-30T10:00:00.000Z' }];
  const fills = [entryFill, { orderId: 2, side: 'SELL', quantity: 40, price: 5.16, commission: .09, commissionAsset: 'USDT', realizedPnl: 6.4, executedAt: '2026-09-30T10:00:00.000Z' }];
  assert.deepEqual(projectPositionHistory(position, orders, fills, [], now), projectPositionHistory(JSON.parse(JSON.stringify(position)), JSON.parse(JSON.stringify(orders)), JSON.parse(JSON.stringify(fills)), [], now));
});

test('closed position keeps initial exposure while current exposure is zero', () => {
  const audit = projectPositionHistory(sample({ status: 'CLOSED', remainingQuantity: 0, notional: 0, margin: 0, plannedRiskUsd: 0, closedAt: '2026-09-30T11:00:00.000Z', closeReason: 'TAKE_PROFIT' }), [entryOrder, { id: 3, kind: 'CLOSE', filledQuantity: 120, createdAt: '2026-09-30T11:00:00.000Z' }], [entryFill, { orderId: 3, side: 'SELL', quantity: 120, price: 5.22, commission: .28, commissionAsset: 'USDT', realizedPnl: 26.4, executedAt: '2026-09-30T11:00:00.000Z' }], [], now);
  assert.equal(audit.initialExposure.quantity, 120);
  assert.equal(audit.initialExposure.margin, 600);
  assert.equal(audit.currentExposure.quantity, 0);
  assert.equal(audit.currentExposure.margin, 0);
});

test('legacy LIVE without confirmed entry evidence remains unavailable', () => {
  const audit = projectPositionHistory({ id: 9, mode: 'LIVE', managedByBot: true, strategy: 'BREAKOUT', side: 'LONG', status: 'CLOSED', remainingQuantity: 0, openedAt: '2026-01-01T00:00:00Z', closedAt: '2026-01-01T01:00:00Z' }, [], [], [], now);
  assert.equal(audit.initialExposure.quantity, null);
  assert.equal(audit.initialExposure.margin, null);
  assert.equal(audit.initialExposure.leverage, null);
});

test('fees and funding enter realized net once', () => {
  const audit = projectPositionHistory(sample({ grossPnl: 10, fees: 2, funding: -1, netPnl: 7 }), [entryOrder], [entryFill], [], now);
  assert.equal(audit.realizedResult.netPnl, 7);
  assert.equal(audit.realizedResult.reconciles, true);
});

test('duplicate persisted partial evidence produces one timeline event', () => {
  const partial = { id: 2, kind: 'PARTIAL', filledQuantity: 40, createdAt: '2026-09-30T10:00:00.000Z' };
  const fill = { orderId: 2, side: 'SELL', quantity: 40, price: 5.16, commission: .09, commissionAsset: 'USDT', realizedPnl: 6.4, executedAt: '2026-09-30T10:00:00.000Z' };
  const audit = projectPositionHistory(sample({ remainingQuantity: 80, partialTaken: true }), [entryOrder, partial, partial], [entryFill, fill], [], now);
  assert.equal(audit.managementTimeline.filter(event => event.type === 'PARTIAL_EXIT').length, 1);
});

test('legacy aggregate fee presentation never invents native asset evidence',()=>{
 const audit=projectPositionHistory(sample({fees:0.00000001}),[],[],[],now);
 assert.equal(audit.realizedResult.commissionSummary.total,0.00000001);
 assert.deepEqual(audit.realizedResult.commissionSummary.assets,[]);
 const unknown=projectPositionHistory(sample({fees:null,netPnl:null}),[],[],[],now);
 assert.equal(unknown.realizedResult.commissionSummary.total,null);
});
test('safety close projection merges its order and summary, keeps actual cause and never triggers time stop',()=>{
 const p=sample({status:'CLOSED',remainingQuantity:0,closedAt:'2026-09-30T09:00:06Z',closeReason:'BINANCE_CONFIRMED_CLOSE',thesis:{executionFailure:{message:'Hard Stop no confirmado por REST; no se continúa a Take Profit.'}}});
 const close={id:3,kind:'CLOSE',filledQuantity:120,updatedAt:'2026-09-30T09:00:07Z'},fill={...entryFill,orderId:3,side:'SELL',realizedPnl:-1,executedAt:'2026-09-30T09:00:06Z'};
 const events=[{id:10,type:'UNPROTECTED_AUTO_CLOSE',metadata:{positionId:2}}];
 const audit=projectPositionHistory(p,[entryOrder,close],[entryFill,fill],events,now);
 const closes=audit.managementTimeline.filter(e=>e.type==='POSITION_CLOSED');assert.equal(closes.length,1);assert.equal(closes[0].orderId,3);assert.equal(closes[0].data.exitPrice,5);assert.equal(closes[0].reason,'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED');assert.equal(audit.managementState.timeStop.state,'NOT_TRIGGERED');
 p.closeReason='TIME_STOP';assert.equal(projectPositionHistory(p,[entryOrder,close],[entryFill,fill],events,now).managementState.timeStop.state,'TRIGGERED');
});
test('persisted numeric net is unavailable until native commission has historical valuation',()=>{
 const p=sample({mode:'LIVE',status:'CLOSED',remainingQuantity:0,netPnl:-.07,fees:.03,thesis:{commissionAccounting:{status:'PENDING',commissions:[]}}});
 const pending=projectPositionHistory(p,[],[],[],now);assert.equal(pending.realizedResult.netPnl,null);assert.equal(pending.realizedResult.commissions,null);
 p.thesis.commissionAccounting.status='VALUED';assert.equal(projectPositionHistory(p,[],[],[],now).realizedResult.netPnl,-.07);
});

test('daily realized movements reconcile exactly to the headline without funding', async () => {
  const models = [
    { toJSON: () => ({ id: 1, positionId: 2, orderId: 1, symbol: 'NEARUSDT', commissionAsset: 'USDT', realizedPnl: null, commission: .27, executedAt: '2026-09-30T09:00:01Z', Position: { id: 2, symbol: 'NEARUSDT', settlementAsset: 'USDT', closeReason: null } }) },
    { toJSON: () => ({ id: 2, positionId: 2, orderId: 2, symbol: 'NEARUSDT', commissionAsset: 'USDT', realizedPnl: 6.4, commission: .09, executedAt: '2026-09-30T10:00:00Z', Position: { id: 2, symbol: 'NEARUSDT', settlementAsset: 'USDT', closeReason: null } }) },
  ];
  resetModels({
    Fill: { async findAll() { return models; } },
    Order: { async findAll() { return [{ id: 1, kind: 'ENTRY' }, { id: 2, kind: 'PARTIAL' }]; } },
    Position: {},
  });
  const result = await new AccountingService().presentation({ mode: 'PAPER', paperGeneration: 1, settlementAsset: 'USDT' }, {}, [{ asset: 'USDT', accountEquity: 1000, usedMargin: 400 }], now);
  assert.ok(Math.abs(result.selected.realizedPnlToday - 6.04) < 1e-10);
  assert.ok(Math.abs(result.selected.realizedMovementsToday.reduce((total, movement) => total + movement.netPnl, 0) - result.selected.realizedPnlToday) < 1e-10);
  assert.ok(Math.abs(result.summary.realizedPnlToday - 6.04) < 1e-10);
});
