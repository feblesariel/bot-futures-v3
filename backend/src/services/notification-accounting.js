const { valuedFillCommission } = require('./commissions');
const finite = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const plain = row => row?.toJSON ? row.toJSON() : row;
const sum = (rows, field) => rows.reduce((n, row) => n + Number(row[field]), 0);

// Read-only presentation allocation. Opening commission is apportioned by the
// actual closed quantity; funding remains in the canonical whole-position total.
function partialNet(position, orderId, orders, fills) {
  orders = orders.map(plain); fills = fills.map(plain);
  const entryIds = new Set(orders.filter(o => o.kind === 'ENTRY').map(o => String(o.id)));
  const entries = fills.filter(f => entryIds.has(String(f.orderId)));
  const exits = fills.filter(f => String(f.orderId) === String(orderId));
  if (!entries.length || !exits.length || [...entries, ...exits].some(f => !finite(f.quantity) || Number(f.quantity) <= 0 || !finite(f.commission))) return null;
  if (exits.some(f => !finite(f.realizedPnl))) return null;
  const entryFees = entries.map(f => valuedFillCommission(f, position)), exitFees = exits.map(f => valuedFillCommission(f, position));
  if ([...entryFees, ...exitFees].some(v => v === null || !Number.isFinite(v) || v < 0)) return null;
  const entryQuantity = sum(entries, 'quantity'), exitQuantity = sum(exits, 'quantity');
  if (exitQuantity > entryQuantity) return null;
  return sum(exits, 'realizedPnl') - exitFees.reduce((a,b) => a+b, 0) - entryFees.reduce((a,b) => a+b, 0) * exitQuantity / entryQuantity;
}

function finalFillsConfirmed(position, orders, fills) {
  orders = orders.map(plain); fills = fills.map(plain);
  const entryIds = new Set(orders.filter(o => o.kind === 'ENTRY').map(o => String(o.id)));
  const exitIds = new Set(orders.filter(o => o.kind !== 'ENTRY').map(o => String(o.id)));
  const entries = fills.filter(f => entryIds.has(String(f.orderId)));
  const exits = fills.filter(f => exitIds.has(String(f.orderId)) && f.side === (position.side === 'LONG' ? 'SELL' : 'BUY'));
  if (!entries.length || !exits.length || Number(position.remainingQuantity) !== 0 ||
      [...entries, ...exits].some(f => !finite(f.quantity) || Number(f.quantity) <= 0 || !finite(f.commission)) || exits.some(f => !finite(f.realizedPnl))) return false;
  const fees = [...entries, ...exits].map(f => valuedFillCommission(f, position));
  const quantity = sum(entries, 'quantity');
  return fees.every(v => v !== null && Number.isFinite(v) && v >= 0) &&
    Math.abs(sum(exits, 'quantity') - quantity) <= Math.max(1e-12, quantity * 1e-8) &&
    Math.abs(sum(exits, 'realizedPnl') - Number(position.grossPnl)) < 1e-8 &&
    Math.abs(fees.reduce((a,b) => a+b, 0) - Number(position.fees)) < 1e-8;
}

function beConfirmed(position, event, orders) {
  const state = position.thesis?.executionState || {};
  if (position.status !== 'OPEN_PROTECTED' || event.type !== 'BREAK_EVEN_ACTIVATED' ||
      position.mode === 'LIVE' && (state.protectionsConfirmed !== true || state.reconciliationPending)) return false;
  // A timeline proposal alone is insufficient. Require a matching persisted
  // stop order plus the confirmed position/protection state.
  return orders.map(plain).some(o => /^SL/.test(o.kind || '') &&
    ['ACTIVE','NEW','WORKING','CANCELED','CANCELLED'].includes(o.status) &&
    Number(o.stopPrice) === Number(event.data.newStop));
}
module.exports = { partialNet, finalFillsConfirmed, beConfirmed };
