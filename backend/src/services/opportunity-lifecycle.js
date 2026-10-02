const ACTIVE_OPPORTUNITY_STATUSES = Object.freeze(['DETECTED', 'WATCHING', 'READY']);

// Persisted lifecycle is authoritative. TTL is audited by maintenance; views
// never silently turn a persisted active state into a terminal state.
function isActiveOpportunity(opportunity) {
  return ACTIVE_OPPORTUNITY_STATUSES.includes(opportunity?.status);
}
function activeOpportunityWhere(context) {
  return { mode: context.mode, settlementAsset: context.settlementAsset, status: [...ACTIVE_OPPORTUNITY_STATUSES] };
}
function isPro(op) { return op?.strategyEngineVersion === '3.1' || op?.features?.strategyEngineVersion === '3.1' || op?.decisionHistory?.policySnapshot?.strategyEngineVersion === '3.1'; }
function identity(context, op, cycleId) {
  const asset = op.settlementAsset || context.settlementAsset || 'USDT';
  if (!op.id) throw Object.assign(Error('La señal V3 Pro requiere UUID.'), { code: 'SIGNAL_ID_REQUIRED' });
  return `${context.mode}:${asset}:${op.symbol}:${op.strategy}:${op.direction}:V3.1:signal:${op.id}`;
}
function isTerminal(op) { return !!op && !isActiveOpportunity(op); }
function appendLifecycle(history = {}, events = []) {
  const lifecycle = [...(history.lifecycle || [])];
  for (const event of events) {
    const sampled=['SCORE_CALCULATED','SCORE_RECALCULATED','SCORE_BELOW_THRESHOLD'].includes(event.type);
    if(sampled && event.evidence?.phase!=='FINAL_REVALIDATION') {
      const previous=lifecycle.filter(item=>item.instance===event.instance&&['SCORE_CALCULATED','SCORE_RECALCULATED','SCORE_BELOW_THRESHOLD'].includes(item.type));
      const last=previous.at(-1);
      if(previous.length>=12 || last && Math.abs(Number(last.evidence?.score)-Number(event.evidence?.score))<1 && Date.parse(event.at)-Date.parse(last.at)<30000)continue;
    }
    const sameScore = item => event.evidence?.snapshotId && ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(event.type) && ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(item.type) && item.instance === event.instance && item.evidence?.snapshotId === event.evidence.snapshotId && item.evidence?.score === event.evidence.score;
    if (!lifecycle.some(item => item.key === event.key || sameScore(item))) lifecycle.push(event);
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
module.exports = { ACTIVE_OPPORTUNITY_STATUSES, isActiveOpportunity, activeOpportunityWhere, appendLifecycle, appendStatus, policyEvidence, identity, isPro, isTerminal };
