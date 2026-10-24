const ACTIVE_OPPORTUNITY_STATUSES = Object.freeze(['DETECTED', 'WATCHING', 'READY']);

// Persisted lifecycle is authoritative. TTL is audited by maintenance; views
// never silently turn a persisted active state into a terminal state.
function isActiveOpportunity(opportunity) {
  return ACTIVE_OPPORTUNITY_STATUSES.includes(opportunity?.status);
}
// Watch membership and market-data ownership are different concepts. Multiple
// episodes/positions can own one symbol without creating duplicate sockets.
function subscriptionSymbols(watch = [], positions = [], opportunities = []) {
  return [...new Set([
    ...watch.map(row => typeof row === 'string' ? row : row.symbol),
    ...positions.map(row => row.symbol),
    ...opportunities.filter(isActiveOpportunity).map(row => row.symbol),
  ].filter(Boolean))];
}
function activeOpportunityWhere(context) {
  return { mode: context.mode, settlementAsset: context.settlementAsset, status: [...ACTIVE_OPPORTUNITY_STATUSES] };
}
function identity(context, op) {
  const asset = op.settlementAsset || context.settlementAsset || 'USDT';
  return `${context.mode}:${asset}:${op.symbol}:${op.strategy}:${op.direction}`;
}
function episodeStructure(op) {
  const evidence=op.setupEvidence||op.featuresSnapshot?.setupEvidence||op.features?.setupEvidence;
  if(evidence)return op.strategy==='TREND_PULLBACK'?{regime:op.regime,peakAt:evidence.peakAt,extremeAt:evidence.extremeAt}:op.strategy==='BREAKOUT'?{regime:op.regime,level:evidence.level,rangeKnownAt:evidence.range.knownAt}:{regime:op.regime,candidate:(op.meanReversionEvidence||op.featuresSnapshot?.meanReversionEvidence||op.features?.meanReversionEvidence)?.candidateId};
  const f = op.featuresSnapshot || op.features || {}, trace = op.setupTrace || f.setupTrace;
  if (op.strategy === 'TREND_PULLBACK') {
    const setup=op.localSetup||f.localSetup,e=setup?.entryTimeframe==='5m'?setup.confirmation:null;
    return e?{regime:op.regime,trend:e.peakAt,pullback:e.correctionAt,extreme:e.extreme}:{regime:op.regime,trend:trace?.trendDetectedAt,pullback:trace?.pullbackStartedAt};
  }
  if (op.strategy === 'MEAN_REVERSION') return { regime: op.regime, candidate: (op.meanReversionEvidence || f.meanReversionEvidence)?.candidateId };
  const breakout = op.breakoutEvidence || f.breakoutEvidence;
  return { regime: op.regime, level: breakout?.level, rangeHigh: breakout?.rangeHigh, rangeLow: breakout?.rangeLow };
}
function episodeTick(op) {
  const f = op.featuresSnapshot || op.features || {};
  return op.tickSize || f.exchangeFilters?.find(item => item.filterType === 'PRICE_FILTER')?.tickSize;
}
function canonicalStructure(op, tick = episodeTick(op)) {
  const structure = { ...episodeStructure(op), ...(op.decisionHistory?.episode?.structure || {}) };
  if (op.strategy === 'TREND_PULLBACK') {
    // Regime labels, candidate UUIDs and release times are not new corrections.
    // JSON preserves the observation timestamps, including their milliseconds.
    delete structure.regime;
    for (const key of ['peakAt', 'extremeAt']) if (structure[key] != null) structure[key] = Number(structure[key]);
  }
  if (op.strategy !== 'BREAKOUT') return structure;
  const range = (op.setupEvidence || op.featuresSnapshot?.setupEvidence || op.features?.setupEvidence)?.range;
  if (range) { structure.rangeHigh = range.high; structure.rangeLow = range.low; }
  // Window roll, regime labels and pending ownership do not create a range.
  delete structure.rangeKnownAt;
  delete structure.regime;
  // A process-start timestamp is not evidence of a new market regime. Preserve
  // it in detector evidence, but exclude it from the structural identity.
  delete structure.contextAt;
  for (const key of ['level', 'rangeHigh', 'rangeLow']) if (structure[key] != null) {
    structure[key] = tick ? Number(require('./binance').quantize(structure[key], tick, 'round')) : Number(Number(structure[key]).toPrecision(12));
  }
  return structure;
}
function sameEpisodeStructure(record, op) {
  const tick = episodeTick(op) || episodeTick(record);
  const stored = canonicalStructure(record, tick), current = canonicalStructure(op, tick);
  // Old rows do not persist the regime-transition timestamp.
  return Object.keys(stored).filter(key => stored[key] !== undefined).every(key => stored[key] === current[key]);
}
function permitsNewEpisode(record, op) {
  if (record.strategy === 'BREAKOUT') {
    if (sameEpisodeStructure(record, op)) return false;
    const before = (record.features?.setupEvidence || record.setupEvidence || record.featuresSnapshot?.setupEvidence)?.range;
    const next = (op.setupEvidence || op.featuresSnapshot?.setupEvidence || op.features?.setupEvidence)?.range;
    if (before || next) {
      const birth = Date.parse(record.decisionHistory?.lifecycle?.find(e => e.type === 'OPPORTUNITY_CREATED')?.at)
        || require('./opportunity-time').detectedTime(record);
      return [before?.knownAt, next?.knownAt, next?.low, next?.high, birth, op.timestamp].every(Number.isFinite) &&
        next.high > next.low && next.knownAt > Math.max(before.knownAt, birth) &&
        next.knownAt <= op.timestamp && op.timestamp <= Date.now();
    }
    // Compatibility for older evidence: changed price anchors, never reset flags.
    return true;
  }
  if (record.strategy === 'TREND_PULLBACK') {
    if (sameEpisodeStructure(record, op)) return false;
    const before = canonicalStructure(record), next = canonicalStructure(op);
    if (before.peakAt != null || next.peakAt != null) {
      const created = record.decisionHistory?.lifecycle?.find(event => event.type === 'OPPORTUNITY_CREATED');
      const original = Date.parse(created?.at);
      // A renewed confirmation certificate is not a renewed episode birth.
      const detected = Number.isFinite(original) ? original : require('./opportunity-time').detectedTime(record);
      // A newly observed correction must follow the preceding opportunity.
      // Reject stale A -> B -> A callbacks and relabelled historical anchors.
      return [before.peakAt, before.extremeAt, next.peakAt, next.extremeAt, detected, op.timestamp].every(Number.isFinite) &&
        next.peakAt < next.extremeAt &&
        next.extremeAt > Math.max(before.extremeAt, detected) && next.extremeAt <= op.timestamp && op.timestamp <= Date.now();
    }
    // Historical formats retain their explicit structural identity, never a
    // generic resetComplete flag as permission to repeat the same structure.
    return true;
  }
  if (!sameEpisodeStructure(record, op)) return true;
  const episode = record.decisionHistory?.episode;
  // Old intrabar resets are evidence, not permission to duplicate the thesis.
  return episode?.resetComplete === true && (record.strategy !== 'BREAKOUT' ||
    episode.resetCode !== 'BREAKOUT_RETURNED_INSIDE_RANGE' &&
    (episode.resetCode !== 'BREAKOUT_CLOSED_INSIDE_RANGE' || Number.isFinite(episode.resetEvidence?.closedAt)));
}
function episodeKey(context, op, predecessor = null) {
  const structure = canonicalStructure(op);
  const fingerprint = require('./score-snapshot').fingerprint(['TREND_PULLBACK','BREAKOUT'].includes(op.strategy) ? { structure } :
    { structure, predecessor: predecessor?.id || null, resetAt: predecessor?.decisionHistory?.episode?.resetAt || null });
  return `${identity(context, op)}:episode:${fingerprint}`;
}
const transientCodes = new Set(['MOMENTUM_LOST', 'VOLUME_CONDITION_LOST', 'PRICE_RECOVERY_LOST', 'RSI_RECOVERY_LOST', 'CONDITION_VALID_SINCE_RESET', 'FEATURES_INCOMPLETE', 'FEATURES_INVALID', 'VOLUME_INVALID', 'BREAKOUT_FEATURES_INCOMPLETE', 'BREAKOUT_RETURNED_INSIDE_RANGE', 'BREAKOUT_EXTENSION_INVALID']);
transientCodes.add('PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED');transientCodes.add('PULLBACK_STRUCTURE_AMBIGUOUS');
transientCodes.add('BREAKOUT_CLOSE_QUALITY_LOST');
for(const code of ['BREAKOUT_OVEREXPANDED_RETEST_REQUIRED','KNOWN_CURRENT_5M_RANGE_UNAVAILABLE','MICRO_TRIGGER_NOT_CROSSED','MICRO_CANDLE_STALE_OR_MISSING'])transientCodes.add(code);
for(const code of require('./strategy-conditions').transientCodes)transientCodes.add(code);
const localTransientCodes=new Set(['SCALP_STOP_BELOW_FINANCIAL_MINIMUM','SCALP_CONTEXT_INCOMPLETE','SCALP_CONTEXT_STALE','SCALP_CLOSED_LOCAL_WINDOW_STALE','SCALP_GEOMETRY_INVALID','SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON','SCALP_TARGET_TOO_DISTANT','SCALP_PARTICIPATION_INSUFFICIENT','SCALP_RECOVERY_OR_EXTENSION_INVALID','SCALP_RANGE_EXTREME_LOST','SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID','SCALP_MICRO_QUALITY_OR_AGE','SCALP_REGIME_UNCERTAIN','MICRO_CONFIRMATION_MISSING','MICRO_STREAM_STALE','SCALP_FEE_ONLY_INSUFFICIENT']);
localTransientCodes.add('STRUCTURAL_TARGET_OBSTRUCTED');localTransientCodes.add('PULLBACK_ENTRY_OUTSIDE_RECOVERY');
localTransientCodes.add('INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW');
for(const code of ['ENTRY_WINDOW_EMPTY','ENTRY_WINDOW_NET_INSUFFICIENT','ENTRY_WINDOW_INPUT_INVALID','ENTRY_WINDOW_COST_CONTEXT_MISSING','ENTRY_WINDOW_FINANCIAL_STOP_MAXIMUM','ENTRY_WINDOW_TARGET_PRICE_INVALID','ENTRY_WINDOW_TRIGGER_OUTSIDE'])localTransientCodes.add(code);
function localTransient(reasons,op){
  return reasons.length>0&&reasons.every(code=>localTransientCodes.has(code)||transientCodes.has(code)||code==='SCALP_LOCAL_TREND_REQUIRED'||code==='SCALP_TRIGGER_PRICE_NOT_POST_CLOSE'||['SCALP_LOCAL_DIRECTION_INVALID','LOCAL_DIRECTION_INVALID'].includes(code)&&['BREAKOUT','TREND_PULLBACK'].includes(op?.strategy));
}
function transientReset(event,op) {
  const codes=(event.evidence?.failures || [{ code: event.code }]).map(item=>item.code);
  return op?.localSetup?.model===require('./scalping').MODEL?localTransient(codes,op):codes.every(code=>transientCodes.has(code));
}
function transientRejection(reason, op) {
  // A batch may outlive the detector's confirmation certificate. Reject that
  // evaluation without terminating the thesis; TTL and structural resets are
  // audited independently by observeDetection/expireOpportunities.
  if (String(reason || '').trim() === 'La confirmación vigente desapareció o se reinició.') return true;
  // Match complete detector reasons, including reasons containing semicolons.
  const codes = require('./decision-observability').reasonCodes;
  const matched = Object.keys(codes).filter(text => String(reason || '').includes(text));
  const remainder = matched.reduce((text, item) => text.replace(item, ''), String(reason || '')).replace(/[;\s]/g, '');
  if(op?.localSetup?.model===require('./scalping').MODEL&&matched.length&&!remainder)return localTransient(matched.map(text=>codes[text]),op);
  return matched.length > 0 && !remainder && matched.every(text => transientCodes.has(codes[text]) && (codes[text] !== 'BREAKOUT_EXTENSION_INVALID' || op?.strategy === 'BREAKOUT'));
}
function episodeResetReason(record, strategies, result, features, now = Date.now()) {
  const outcome = result.outcomes.find(item => item.strategy === record.strategy);
  if (outcome?.eligible === false || outcome?.status === 'DISABLED') return 'REGIME_NO_LONGER_ELIGIBLE';
  if (outcome?.direction && outcome.direction !== record.direction) return 'CONTEXT_DIRECTION_LOST';
  if (outcome?.reason?.includes('Invalidación atravesada')) return 'STRUCTURE_INVALIDATED';
  if(record.features?.localSetup?.strategyRevision===require('./live-fees').REVISION){
    const pending=strategies.alphaPending?.get(record.symbol+':'+record.strategy)?.raw;
    if (record.strategy === 'BREAKOUT') {
      return pending && permitsNewEpisode(record, pending) ? 'BREAKOUT_NEW_CLOSED_RANGE' : null;
    }
    if (record.strategy === 'TREND_PULLBACK') {
      // Losing an in-memory owner is not evidence of structural invalidation.
      // Actual invalidations, context changes and TTL retain their own paths.
      const failures = String(outcome?.reason || '').split(';').map(code => code.trim());
      if (failures.some(code => ['PULLBACK_EXTREME_BREACHED', 'PULLBACK_LOCAL_STRUCTURE_BREACHED', 'TREND_STRUCTURE_LOST',
        'STRATEGIC_PLAN_INVALID', 'PULLBACK_EVIDENCE_INVALID', 'ENTRY_OVEREXTENDED'].includes(code))) return 'STRUCTURE_INVALIDATED';
      return pending && permitsNewEpisode(record, pending) ? 'STRATEGY_EPISODE_RESET' : null;
    }
    return pending?.id===record.decisionHistory?.activeInstance&&pending.validUntil>now?null:'SEPTEMBER_SETUP_RELEASED';
  }
  if (record.strategy === 'TREND_PULLBACK') {
    if(outcome?.reason?.includes('Recovery de pullback vencida o timestamp inválido')||outcome?.reason?.includes('SCALP_RECOVERY_EXPIRED'))return 'PULLBACK_RECOVERY_EXPIRED';
    const trace = strategies.pullbackTrace?.states.get(record.symbol), stored = record.decisionHistory?.episode?.structure || episodeStructure(record);
    if (!trace || trace.direction !== record.direction || trace.trendDetectedAt !== stored.trend || trace.pullbackStartedAt !== stored.pullback) return 'STRATEGY_EPISODE_RESET';
  } else if (record.strategy === 'BREAKOUT') {
    const s = features?.['15m'];
    const pending=strategies.alphaPending?.get(record.symbol+':BREAKOUT')?.raw;
    // Rolling the closed-bar window does not replace an existing frozen thesis.
    if(pending&&pending.id===record.decisionHistory?.activeInstance&&pending.validUntil>now)return null;
    if (s && !sameEpisodeStructure(record, { strategy: record.strategy, regime: record.regime, breakoutEvidence: { level: record.direction === 'LONG' ? s.rangeHigh : s.rangeLow, rangeHigh: s.rangeHigh, rangeLow: s.rangeLow }, featuresSnapshot: record.features })) return 'BREAKOUT_LEVEL_CHANGED';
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
    if(event.type==='DEPTH_SIZING'){
      const previous=lifecycle.filter(item=>item.instance===event.instance&&item.type===event.type);
      // Bound optional diagnostics, reserving a slot for eventual approval.
      if(event.evidence?.finalReason==='APPROVED'&&previous.some(item=>item.evidence?.finalReason==='APPROVED'))continue;
      if(previous.length>=8&&event.evidence?.finalReason!=='APPROVED')continue;
    }
    if(['ADMISSION_DEFERRED','CONFIRMATION_RESET'].includes(event.type)){
      const previous=lifecycle.filter(item=>item.instance===event.instance&&item.type===event.type);
      if(previous.length>=16)continue;
    }
    const sampled=['SCORE_CALCULATED','SCORE_RECALCULATED','SCORE_BELOW_THRESHOLD'].includes(event.type);
    // A retry is another observation, not another executed order. Previously
    // FINAL_REVALIDATION bypassed the cap and accumulated complete snapshots.
    // The actual terminal result retains its final snapshot separately.
    if(sampled) {
      const previous=lifecycle.filter(item=>item.instance===event.instance&&['SCORE_CALCULATED','SCORE_RECALCULATED','SCORE_BELOW_THRESHOLD'].includes(item.type));
      const last=previous.at(-1);
      if(previous.length>=12 || last && Math.abs(Number(last.evidence?.score)-Number(event.evidence?.score))<1 && Date.parse(event.at)-Date.parse(last.at)<30000)continue;
    }
    if(event.type==='REVALIDATION_APPROVED' && lifecycle.filter(item=>item.instance===event.instance && item.type===event.type && item.evidence?.phase===event.evidence?.phase).length>=12)continue;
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
  const keys = ['strategyModel','strategyRevision','minScore','minRiskReward','liveFeeEstimatePct','paperFeePct', 'opportunityTtlMinutes', 'maxSpreadPct', 'maxFundingAbs', 'symbolCooldownMinutes', 'maxOpenPositions', 'maxRiskPerTradePct', 'maxTotalOpenRiskPct', 'maxDirectionalRiskPct', 'maxStrategyRiskPct', 'maxCorrelatedRiskPct', 'correlationThreshold', 'minimumEffectiveRiskFraction', 'maxLeverage'];
  return { ...Object.fromEntries(keys.filter(key => policy[key] !== undefined).map(key => [key, policy[key]])), minScore:require('./policy').strategyMinScore(policy,strategy), globalMinScore:policy.minScore,policyFingerprint:policy.policyFingerprint,scoreWeights:policy.scoreWeights,strategy: { ...(policy.strategyPolicies?.[strategy] || {}) } };
}
module.exports = { ACTIVE_OPPORTUNITY_STATUSES, isActiveOpportunity, subscriptionSymbols, activeOpportunityWhere, appendLifecycle, appendStatus, policyEvidence, identity, isTerminal, episodeStructure, canonicalStructure, episodeKey, permitsNewEpisode, sameEpisodeStructure, transientReset, transientRejection, episodeResetReason,localTransient };
