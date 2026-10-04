const { quantize } = require('./binance');

// PAPER entries persist PRICE_FILTER. Legacy rows without it still have the
// 12-decimal storage boundary; comparing an unrounded float to DECIMAL repeats.
function stopTick(position) {
  return position.exchangeSnapshot?.tick ||
    position.exchangeSnapshot?.filters?.find(f => f.filterType === 'PRICE_FILTER')?.tickSize ||
    position.tickSize || '0.000000000001';
}
function improvedStop(position, proposed, tick = stopTick(position)) {
  const value = Number(proposed), current = Number(position.currentStop || position.stopPrice);
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(current) || current <= 0) return null;
  const next = Number(quantize(value, tick, 'round'));
  const previous = Number(quantize(current, tick, 'round'));
  return (position.side === 'LONG' ? next > previous : next < previous) ? next : null;
}
function breakEvenApplied(position) {
  return position.exitState?.breakEven?.applied === true ||
    (position.exitState?.stopUpdates || []).some(update => update.reason === 'BREAK_EVEN');
}
module.exports = { stopTick, improvedStop, breakEvenApplied };
