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
function identity(context, op) {
  const asset = op.settlementAsset || context.settlementAsset || 'USDT';
  return `${context.mode}:${asset}:${op.symbol}:${op.strategy}:${op.direction}:V3.1`;
}
function episodeStructure(op) {
  const f = op.featuresSnapshot || op.features || {}, trace = op.setupTrace || f.setupTrace;
  if (op.strategy === 'TREND_PULLBACK') return { regime: op.regime, trend: trace?.trendDetectedAt, pullback: trace?.pullbackStartedAt };
  if (op.strategy === 'MEAN_REVERSION') return { regime: op.regime, candidate: (op.meanReversionEvidence || f.meanReversionEvidence)?.candidateId };
  const breakout = op.breakoutEvidence || f.breakoutEvidence;
  return { regime: op.regime, level: breakout?.level, contextAt: op.regimeTransition?.at };
}
function sameEpisodeStructure(record, op) {
  const stored = record.decisionHistory?.episode?.structure || episodeStructure(record);
  const current = episodeStructure(op);
  // Old rows do not persist the regime-transition timestamp.
  return Object.keys(stored).filter(key => stored[key] !== undefined).every(key => stored[key] === current[key]);
}
const transientCodes = new Set(['MOMENTUM_LOST', 'VOLUME_CONDITION_LOST', 'ATR_EXPANSION_LOST', 'CANDLE_OR_MOMENTUM_LOST', 'RSI_RECOVERY_LOST', 'CONDITION_VALID_SINCE_RESET', 'FEATURES_INCOMPLETE', 'FEATURES_INVALID', 'VOLUME_INVALID', 'BREAKOUT_FEATURES_INCOMPLETE']);
function transientReset(event) {
  return (event.evidence?.failures || [{ code: event.code }]).every(item => transientCodes.has(item.code));
}
function transientRejection(reason) {
  // Match complete detector reasons, including reasons containing semicolons.
  const codes = require('./decision-observability').reasonCodes;
  const matched = Object.keys(codes).filter(text => String(reason || '').includes(text));
  const remainder = matched.reduce((text, item) => text.replace(item, ''), String(reason || '')).replace(/[;\s]/g, '');
  return matched.length > 0 && !remainder && matched.every(text => transientCodes.has(codes[text]));
}
function episodeResetReason(record, strategies, result, features) {
  const outcome = result.outcomes.find(item => item.strategy === record.strategy);
  if (outcome?.eligible === false || outcome?.status === 'DISABLED') return 'REGIME_NO_LONGER_ELIGIBLE';
  if (outcome?.direction && outcome.direction !== record.direction) return 'CONTEXT_DIRECTION_LOST';
  const sign = record.direction === 'LONG' ? 1 : -1, price = features?.['5m']?.close;
  if (outcome?.reason?.includes('Invalidación atravesada')) return 'STRUCTURE_INVALIDATED';
  if (record.strategy === 'TREND_PULLBACK') {
    const trace = strategies.pullbackTrace?.states.get(record.symbol), stored = record.decisionHistory?.episode?.structure || episodeStructure(record);
    if (!trace || trace.direction !== record.direction || trace.trendDetectedAt !== stored.trend || trace.pullbackStartedAt !== stored.pullback) return 'STRATEGY_EPISODE_RESET';
  } else if (record.strategy === 'BREAKOUT') {
    const stored = record.decisionHistory?.episode?.structure || episodeStructure(record), s = features?.['15m'];
    if (s && (record.direction === 'LONG' ? s.rangeHigh : s.rangeLow) !== stored.level) return 'BREAKOUT_LEVEL_CHANGED';
    if (Number.isFinite(price) && (price - stored.level) * sign <= 0) return 'BREAKOUT_RETURNED_INSIDE_RANGE';
  } else if (record.strategy === 'MEAN_REVERSION') {
    const state = strategies.contexts?.get(record.symbol), stored = record.decisionHistory?.episode?.structure || episodeStructure(record);
    if (!state || ['WAITING_RESET', 'IDLE', 'EXTREME_EXPIRED_WAITING_RESET', 'COOLDOWN', 'POSITION_OPEN'].includes(state.status) || state.candidate && state.candidate.candidateId !== stored.candidate) return 'RSI_CANDIDATE_RESET';
  }
  return null;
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
module.exports = { ACTIVE_OPPORTUNITY_STATUSES, isActiveOpportunity, activeOpportunityWhere, appendLifecycle, appendStatus, policyEvidence, identity, isPro, isTerminal, episodeStructure, sameEpisodeStructure, transientReset, transientRejection, episodeResetReason };
