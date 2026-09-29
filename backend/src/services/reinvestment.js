const n = value => Number(value || 0);

// Profits are already part of equity. Reinvestment changes authorization only;
// it must never be posted as income, funding, a deposit or a new equity peak.
function reinvestmentMode(policy = {}) {
  return policy.reinvestmentMode || (policy.autoCompound === false ? 'OFF' : 'AUTOMATIC');
}
function simplifyReinvestmentPolicy(policy = {}) {
  // Retire partial manual authorization conservatively. Historical ledger
  // amounts remain untouched; migration records the previous configuration.
  const previous = reinvestmentMode(policy);
  const mode = previous === 'MANUAL' ? 'OFF' : previous;
  return { ...policy, reinvestmentMode: mode, autoCompound: mode === 'AUTOMATIC' };
}
function reinvestmentMetrics(policy, realizedNet, manualAmount = 0) {
  const mode = reinvestmentMode(policy);
  const positiveProfit = Math.max(0, n(realizedNet));
  const reinvestedProfit = mode === 'AUTOMATIC' ? positiveProfit : mode === 'MANUAL' ? Math.min(positiveProfit, Math.max(0, n(manualAmount))) : 0;
  return { reinvestmentMode: mode, accumulatedProfit: positiveProfit, reinvestedProfit, pendingReinvestment: positiveProfit - reinvestedProfit, authorizedCapital: Math.max(0, n(policy.allocatedCapital)) + reinvestedProfit };
}
module.exports = { reinvestmentMode, reinvestmentMetrics, simplifyReinvestmentPolicy };
