const { uniqueTrades } = require('./live-trades');
const observed = kind => ['MANUAL_BINANCE_CLOSE', 'MANUAL_BINANCE_PARTIAL'].includes(kind);
const terminal = new Set(['FILLED', 'CANCELED', 'CANCELLED', 'EXPIRED', 'EXPIRED_IN_MATCH']);
const truth = value => value === true || value === 'true';
const tolerance = step => Number(step) > 0 ? Math.min(1e-8, Number(step) / 2) : 1e-8;

// This proves a reduction of previously owned exposure. It never promotes an
// external entry, splits a reversal fill, or relies on flat as execution proof.
function proveReduction({ position, ownedTrades, allTrades, remoteOrders, remoteQuantity, peers = [], complete = true }) {
  const none = { state: 'NOT_REQUIRED', trades: [], orders: [] };
  const fail = blocker => ({ state: 'BLOCKED', blocker, trades: [], orders: [] });
  const opened = new Date(position.openedAt || position.createdAt).getTime(), side = position.side === 'LONG' ? 'BUY' : 'SELL';
  const sign = side === 'BUY' ? 1 : -1, ps = position.exchangeSnapshot?.positionSide || 'BOTH';
  const eps = tolerance(position.exchangeSnapshot?.step);
  const own = new Set(ownedTrades.map(t => String(t.id)));
  const closed = position.closedAt ? new Date(position.thesis?.executionState?.closedFillAt || position.thesis?.manualBinanceIntervention?.closedAt || position.closedAt).getTime() : Infinity;
  const rows = uniqueTrades(allTrades).filter(t => Number(t.time) >= opened && Number(t.time) <= closed);
  const foreign = rows.filter(t => !own.has(String(t.id)) && String(t.positionSide || 'BOTH') === ps);
  if (!foreign.length) return none;
  if (!position.managedByBot || position.strategy === 'IMPORTED' || position.mode !== 'LIVE') return fail('OWNERSHIP_UNPROVEN');
  if (!complete || !Number.isFinite(opened) || !Number.isFinite(remoteQuantity)) return fail('HISTORY_INCOMPLETE');
  if (peers.some(p => Number(p.id) !== Number(position.id) && p.symbol === position.symbol &&
      !['CLOSED', 'ENTRY_FAILED'].includes(p.status) && (!Number.isFinite(closed) || !(new Date(p.openedAt).getTime() > closed)) && p.side === position.side &&
      String(p.exchangeSnapshot?.positionSide || 'BOTH') === ps)) return fail('OVERLAPPING_EXPOSURE');
  const entries = ownedTrades.filter(t => t.side === side);
  if (!entries.length || entries.some(t => Number(t.time) < opened)) return fail('OWNED_ENTRY_MISSING');
  const lastEntry = Math.max(...entries.map(t => Number(t.time)));
  const remotes = new Map(remoteOrders.map(o => [String(o.orderId), o]));
  const externalIds = new Set(foreign.map(t => String(t.orderId)));
  for (const id of externalIds) {
    const o = remotes.get(id), fills = foreign.filter(t => String(t.orderId) === id);
    if (!o || o.symbol !== position.symbol || String(o.positionSide || 'BOTH') !== ps ||
        !o.clientOrderId || o.clientOrderId.startsWith('BOTV3_') || /^(autoclose-|adl_autoclose|settlement)/i.test(o.clientOrderId) || !terminal.has(o.status) ||
        !['MARKET', 'LIMIT'].includes(o.type) || !Number.isFinite(Number(o.time)) ||
        Number(o.time) <= lastEntry || !Number.isFinite(Number(o.updateTime))) return fail('EXTERNAL_ORDER_UNPROVEN');
    if (fills.some(t => t.symbol !== position.symbol || t.side !== o.side ||
        !(Number(t.qty) > 0) || !(Number(t.price) > 0) || !Number.isFinite(Number(t.realizedPnl)) ||
        t.realizedPnl == null || t.commission == null || !Number.isFinite(Number(t.commission)) ||
        Number(t.commission) < 0 || !t.commissionAsset || Number(t.time) < Number(o.time) ||
        Number(t.time) > Number(o.updateTime))) return fail('EXTERNAL_FILL_INVALID');
    if (Math.abs(fills.reduce((n, t) => n + Number(t.qty), 0) - Number(o.executedQty)) > eps ||
        !(Number(o.executedQty) > 0)) return fail('EXTERNAL_FILLS_INCOMPLETE');
    const average = fills.reduce((n, t) => n + Number(t.qty) * Number(t.price), 0) / Number(o.executedQty);
    if (!Number.isFinite(Number(o.avgPrice)) || Math.abs(average - Number(o.avgPrice)) > 1e-8) return fail('EXTERNAL_AVERAGE_MISMATCH');
  }
  let balance = 0, closedAt = null, closedByManual = false, externalQuantity = 0;
  const accepted = [], afterClose = [];
  for (const t of rows.filter(t => String(t.positionSide || 'BOTH') === ps)) {
    const delta = Number(t.qty) * (t.side === side ? 1 : -1);
    if (own.has(String(t.id))) {
      if (closedAt !== null || !(Number(t.qty) > 0) || balance + delta < -eps) return fail('OWNED_SEQUENCE_CONFLICT');
      balance += delta;
    } else if (closedAt !== null) {
      // A separately executed opposite entry remains external. A single fill
      // crossing zero is rejected below; its fee/PnL cannot be split by guess.
      if (Number(t.time) <= closedAt || t.side === side || truth(remotes.get(String(t.orderId)).reduceOnly))
        return fail('EXTERNAL_REOPEN_OR_REVERSAL_AMBIGUOUS');
      afterClose.push(t); externalQuantity += Number(t.qty) * (t.side === 'BUY' ? 1 : -1);
    } else {
      if (Number(t.time) <= lastEntry || t.side === side || !(balance > eps) || -delta > balance + eps)
        return fail(t.side === side ? 'EXTERNAL_ADD' : 'REVERSAL_OR_QUANTITY_CONFLICT');
      // Same-ms own exit/manual exit has no reliable ordering boundary.
      if (ownedTrades.some(o => Number(o.time) === Number(t.time))) return fail('TIMESTAMP_CONFLICT');
      balance += delta; accepted.push(t);
    }
    if (accepted.length && Math.abs(balance) <= eps && closedAt === null) { balance = 0; closedAt = Number(t.time); closedByManual = !own.has(String(t.id)); }
  }
  if (!accepted.length || Math.abs(balance * sign + externalQuantity - remoteQuantity) > eps) return fail('EXPOSURE_MISMATCH');
  if (afterClose.length && Math.abs(externalQuantity) <= eps) return fail('EXTERNAL_SEQUENCE_AMBIGUOUS');
  return { state: 'CONFIRMED', trades: accepted, orders: [...new Set(accepted.map(t => String(t.orderId)))].map(id => remotes.get(id)),
    remainingQuantity: balance, closedAt: closedAt === null ? null : new Date(closedAt).toISOString(),
    externalQuantity, externalTradeIds: afterClose.map(t => String(t.id)),
    resolvedAs: balance === 0 && closedByManual ? 'MANUAL_BINANCE_CLOSE' : 'MANUAL_BINANCE_PARTIAL' };
}
module.exports = { proveReduction, observed, tolerance };
