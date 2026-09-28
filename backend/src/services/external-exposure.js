// Imported positions remain read-only. These estimates are account safety inputs,
// never V3 planned risk, initial R, performance or strategy concentration.
const n = value => { const number = Number(value ?? 0); return Number.isFinite(number) ? number : 0; };
const isExternal = position => position.managedByBot === false || position.strategy === 'IMPORTED';

function externalPositionExposure(position, policy = {}) {
  const snapshot = position.exchangeSnapshot || {};
  const quantity = Math.abs(n(position.remainingQuantity ?? position.quantity));
  const mark = n(snapshot.markPrice || position.currentPrice || position.entryPrice);
  const notional = Math.abs(n(position.notional)) || quantity * mark;
  const stop = n(position.currentStop);
  const confirmedStop = snapshot.protectionSource === 'BINANCE' && Boolean(snapshot.slOrderId) && stop > 0;
  const stopDistance = confirmedStop ? (mark - stop) * (position.side === 'LONG' ? 1 : -1) : null;
  const validStop = confirmedStop && stopDistance > 0;
  // Keep the existing conservative 5%-of-notional proxy when no verified stop
  // exists. It is NOT a guaranteed loss cap (gap/liquidation risk can be larger).
  const estimatedRisk = validStop ? stopDistance * quantity : notional * .05;
  const liquidation = n(snapshot.liquidationPrice || position.liquidationPrice);
  const liquidationDistance = liquidation > 0 && mark > 0 ? (mark - liquidation) * (position.side === 'LONG' ? 1 : -1) / mark : null;
  const liquidationUnsafe = liquidationDistance !== null && (liquidationDistance <= 0 || validStop && stopDistance / mark * n(policy.liquidationSafetyMultiple ?? 1.5) >= liquidationDistance);
  const warnings = [];
  if (!validStop) warnings.push('Sin Stop Loss verificable por REST: estimación conservadora del 5% del notional, no pérdida máxima garantizada.');
  if (confirmedStop && !validStop) warnings.push('El stop observado está al otro lado del mark; requiere revisar su estado en Binance.');
  if (!liquidation) warnings.push('Binance no informó un precio de liquidación evaluable.');
  if (liquidationUnsafe) warnings.push('La liquidación externa no conserva un margen de seguridad respecto del stop o del mark.');
  return {
    symbol: position.symbol, side: position.side, notional, margin: n(position.margin), estimatedRisk,
    riskSource: validStop ? 'VERIFIED_BINANCE_STOP' : 'NOTIONAL_5_PERCENT_PROXY',
    stopPrice: validStop ? stop : null, stopDistancePct: validStop ? stopDistance / mark * 100 : null,
    unrealizedPnl: n(snapshot.unrealizedPnl ?? position.unrealizedPnl),
    liquidationDistancePct: liquidationDistance === null ? null : liquidationDistance * 100,
    unsafe: !(notional > 0 && mark > 0 && quantity > 0) || liquidationUnsafe || confirmedStop && !validStop,
    warnings,
    availableImpact: 'El margen externo ya está contemplado en Disponible Binance; no se descuenta una segunda vez.'
  };
}

function externalExposure(positions, policy, accountEquity, ownRisk = 0) {
  const items = positions.filter(isExternal).map(p => externalPositionExposure(p, policy));
  const sum = key => items.reduce((total, p) => total + p[key], 0);
  const estimatedRisk = sum('estimatedRisk');
  // Same configured safety percentages, but account-level obligations use
  // Binance account equity, NOT the small allocation assigned to V3.
  const limits = {
    totalRisk: Math.max(0, accountEquity) * n(policy.maxTotalOpenRiskPct) / 100,
    directionalRisk: Math.max(0, accountEquity) * n(policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100,
    correlatedRisk: Math.max(0, accountEquity) * n(policy.maxCorrelatedRiskPct ?? policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100
  };
  const reasons = [];
  if (items.some(p => p.unsafe)) reasons.push('Una posición externa presenta datos o distancia de liquidación inseguros.');
  if (items.length && estimatedRisk + ownRisk >= limits.totalRisk) reasons.push('El riesgo estimado externo más el riesgo V3 alcanza el límite de seguridad de la cuenta Binance.');
  return {
    count: items.length, positions: items, notional: sum('notional'), margin: sum('margin'), estimatedRisk,
    longRisk: items.filter(p => p.side === 'LONG').reduce((sum, p) => sum + p.estimatedRisk, 0),
    shortRisk: items.filter(p => p.side === 'SHORT').reduce((sum, p) => sum + p.estimatedRisk, 0),
    unrealizedPnl: sum('unrealizedPnl'), accountRisk: estimatedRisk + ownRisk, limits,
    availableAccountRisk: Math.max(0, limits.totalRisk - estimatedRisk - ownRisk),
    compatible: reasons.length === 0, reasons
  };
}

module.exports = { isExternal, externalPositionExposure, externalExposure };
