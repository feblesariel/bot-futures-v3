const positive = value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
// A read-only evidence projection. Never use remaining notional/margin as the
// historical trade, and never backfill a planned entry as an actual fill.
function historicalSize(position, orders = [], fills = []) {
  const p = position.toJSON ? position.toJSON() : position;
  if (p.managedByBot === false || p.strategy === 'IMPORTED') return null;
  const initial = p.thesis?.initialExecution;
  const entryIds = new Set(orders.filter(o => o.kind === 'ENTRY').map(o => String(o.id)));
  const entries = fills.filter(f => entryIds.has(String(f.orderId)));
  const fillQuantity = entries.reduce((s, f) => s + Number(f.quantity || 0), 0);
  const fillNotional = entries.reduce((s, f) => s + Number(f.quantity || 0) * Number(f.price || 0), 0);
  const post = p.thesis?.postFillRisk;
  const confirmedPost = post?.accepted === true && positive(post.actualEntry) && positive(post.actualNotional);
  let quantity = positive(initial?.quantity), entryPrice = positive(initial?.entryPrice), leverage = positive(initial?.leverage), source = initial ? initial.source : null;
  if (!quantity && fillQuantity > 0 && fillNotional > 0) { quantity = fillQuantity; entryPrice = fillNotional / fillQuantity; source = 'OWNED_ENTRY_FILLS'; }
  if (!quantity && confirmedPost) { quantity = post.actualNotional / post.actualEntry; entryPrice = Number(post.actualEntry); source = 'CONFIRMED_POST_FILL'; }
  if (!leverage && confirmedPost) leverage = positive(post.leverage);
  // PAPER has never changed these initial fields during partials/reconciliation.
  // Old LIVE quantity/leverage were mutable: without evidence they stay unknown.
  if (p.mode === 'PAPER') {
    quantity ??= positive(p.quantity); entryPrice ??= positive(p.entryPrice); leverage ??= positive(p.leverage);
    source ||= quantity && entryPrice ? 'PERSISTED_PAPER_ENTRY' : null;
  }
  const notional = positive(initial?.notional) ?? (quantity && entryPrice ? quantity * entryPrice : null);
  const margin = positive(initial?.margin) ?? (notional && leverage ? notional / leverage : null);
  const closingSide = p.side === 'LONG' ? 'SELL' : 'BUY';
  const exits = fills.filter(f => f.side === closingSide && !entryIds.has(String(f.orderId)));
  const closedQuantity = exits.reduce((s, f) => s + Number(f.quantity || 0), 0);
  const averageExitPrice = closedQuantity > 0 ? exits.reduce((s, f) => s + Number(f.quantity || 0) * Number(f.price || 0), 0) / closedQuantity : null;
  return { quantity, notional, margin, leverage, entryPrice, source,
    closedQuantity: exits.length ? closedQuantity : null, remainingQuantity: p.remainingQuantity == null ? null : Number(p.remainingQuantity),
    averageExitPrice, exits: exits.map(f => ({ quantity: Number(f.quantity), price: Number(f.price), commission: f.commission == null ? null : Number(f.commission), at: f.executedAt, orderId: f.orderId })) };
}
module.exports = { historicalSize };
