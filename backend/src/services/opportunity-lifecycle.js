const ACTIVE_OPPORTUNITY_STATUSES = Object.freeze(['DETECTED', 'WATCHING', 'READY']);

// Persisted lifecycle is authoritative. TTL is audited by maintenance; views
// never silently turn a persisted active state into a terminal state.
function isActiveOpportunity(opportunity) {
  return ACTIVE_OPPORTUNITY_STATUSES.includes(opportunity?.status);
}
function activeOpportunityWhere(context) {
  return { mode: context.mode, settlementAsset: context.settlementAsset, status: [...ACTIVE_OPPORTUNITY_STATUSES] };
}
function appendLifecycle(history = {}, events = []) {
  const lifecycle = [...(history.lifecycle || [])];
  for (const event of events) {
    if (!lifecycle.some(item => item.key === event.key)) lifecycle.push(event);
  }
  return { ...history, lifecycle };
}
function appendStatus(history = {}, status, at, extra = {}) {
  const items = [...(history.items || [])];
  const instance = history.activeInstance;
  const duplicate = instance ? items.some(item => item.instance === instance && item.status === status) : items.at(-1)?.status === status;
  if (!duplicate) items.push({ status, at, ...(instance ? { instance } : {}), ...extra });
  return { ...history, items };
}
function policyEvidence(policy, strategy) {
  const keys = ['strategyEngineVersion', 'minScore', 'opportunityTtlMinutes', 'maxSpreadPct', 'maxFundingAbs', 'symbolCooldownMinutes', 'maxOpenPositions', 'maxRiskPerTradePct', 'maxTotalOpenRiskPct', 'maxDirectionalRiskPct', 'maxStrategyRiskPct', 'maxCorrelatedRiskPct', 'correlationThreshold', 'minimumEffectiveRiskFraction', 'maxLeverage'];
  return { ...Object.fromEntries(keys.filter(key => policy[key] !== undefined).map(key => [key, policy[key]])), strategy: { ...(policy.strategyPolicies?.[strategy] || {}) } };
}
module.exports = { ACTIVE_OPPORTUNITY_STATUSES, isActiveOpportunity, activeOpportunityWhere, appendLifecycle, appendStatus, policyEvidence };
