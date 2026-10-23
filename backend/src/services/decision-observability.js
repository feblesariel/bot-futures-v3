// A downstream observer: these values never decide whether a setup is valid.
// Reasons come from the actual detectDetailed outcome, not a second strategy run.
function capture(strategies, symbol) {
  return {
    pending: new Map([...strategies.alphaPending || []].filter(([key]) => key.startsWith(symbol + ':')).map(([key, value]) => [key, value.raw])),
    candidate: strategies.contexts?.get(symbol)?.candidate ? { ...strategies.contexts.get(symbol).candidate } : null,
  };
}
const reasonCodes = {
 FROZEN_STOP_NOISE_INSUFFICIENT:'FROZEN_STOP_NOISE_INSUFFICIENT',
 PULLBACK_LOCAL_STRUCTURE_BREACHED:'PULLBACK_LOCAL_STRUCTURE_BREACHED',
 ...Object.fromEntries(['PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE','PULLBACK_OBJECTIVE_REFERENCE_INVALID','PULLBACK_OBJECTIVE_REFERENCE_LOST',
  'PULLBACK_PRIOR_EXTREME_CORROBORATED','PULLBACK_CONTINUATION_OBSTRUCTED','PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED'].map(c=>[c,c])),
 ...Object.fromEntries(['TREND_STRUCTURE_LOST','PULLBACK_EXTREME_BREACHED','PULLBACK_RECOVERY_LOST','EMA_PROXIMITY_LOST','CONTINUATION_MOMENTUM_LOST','PARTICIPATION_INSUFFICIENT','BREAKOUT_EXPANSION_LOST','BREAKOUT_LEVEL_LOST','ENTRY_OVEREXTENDED','RANGE_INVALIDATED','RANGE_RECOVERY_EXHAUSTED'].map(c=>[c,c])),
  RSI_RECOVERY_LOST:'RSI_RECOVERY_LOST',RSI_RECOVERY_EVIDENCE_MISSING:'RSI_RECOVERY_EVIDENCE_MISSING',
  INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW:'INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW',
  SCALP_RECOVERY_INVALIDATED:'SCALP_RECOVERY_INVALIDATED',
  PULLBACK_RECOVERY_INVALIDATED:'PULLBACK_RECOVERY_INVALIDATED',
  PULLBACK_ENTRY_OUTSIDE_RECOVERY:'PULLBACK_ENTRY_OUTSIDE_RECOVERY',
  STRUCTURAL_TARGET_OBSTRUCTED:'STRUCTURAL_TARGET_OBSTRUCTED',
  SCALP_SETUP_IDENTITY_CHANGED:'SCALP_SETUP_IDENTITY_CHANGED',
  PULLBACK_STRUCTURE_FEATURES_INCOMPLETE:'PULLBACK_STRUCTURE_FEATURES_INCOMPLETE',
  PRIMARY_DIRECTION_INVALID:'PRIMARY_DIRECTION_INVALID',HTF_STRONGLY_OPPOSED:'HTF_STRONGLY_OPPOSED',CONTEXT_FEATURES_INCOMPLETE:'CONTEXT_FEATURES_INCOMPLETE',
  PULLBACK_LOCAL_MOMENTUM_CONTRARY:'PULLBACK_LOCAL_MOMENTUM_CONTRARY',PULLBACK_STRUCTURE_CONTRARY:'PULLBACK_STRUCTURE_CONTRARY',
  PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED:'PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED',
  PULLBACK_STRUCTURE_AMBIGUOUS:'PULLBACK_STRUCTURE_AMBIGUOUS',
  'Features incompletas': 'FEATURES_INCOMPLETE', 'Features numéricas inválidas': 'FEATURES_INVALID',
  'Volumen observado inválido': 'VOLUME_INVALID', 'Régimen o volatilidad incompatible': 'REGIME_OR_VOLATILITY_INCOMPATIBLE',
  'Dirección de contexto incompatible': 'CONTEXT_DIRECTION_LOST', 'Invalidación atravesada': 'STRUCTURE_INVALIDATED',
  'RR actual insuficiente': 'REWARD_RISK_LOST', 'Sin pullback real y recovery posteriores demostrados': 'PULLBACK_EVIDENCE_LOST',
  'HL/LH no confirmado; fallback no autorizado': 'STRUCTURE_LOST', 'Estructura o distancia EMA inválida': 'STRUCTURE_OR_EMA_PROXIMITY_LOST',
  'Recovery de momentum no vigente': 'MOMENTUM_LOST', 'Recovery de pullback vencida o timestamp inválido': 'PULLBACK_RECOVERY_EXPIRED', 'Volume pace insuficiente o todavía no fiable': 'VOLUME_CONDITION_LOST',
  'Faltan métricas de ruptura': 'BREAKOUT_FEATURES_INCOMPLETE', 'Ruptura perdida o extensión excesiva': 'BREAKOUT_EXTENSION_INVALID',
  'Rango o compresión inválida': 'RANGE_OR_COMPRESSION_LOST', 'Nivel de ruptura dejó de ser vigente': 'BREAKOUT_LEVEL_CHANGED',
  'Momentum de ruptura contrario': 'MOMENTUM_LOST', 'Volumen de ruptura insuficiente': 'VOLUME_CONDITION_LOST',
  'Cierre de ruptura fuera del minimo viable':'BREAKOUT_CLOSE_QUALITY_LOST',
  BREAKOUT_OVEREXPANDED_RETEST_REQUIRED:'BREAKOUT_OVEREXPANDED_RETEST_REQUIRED',KNOWN_CURRENT_5M_RANGE_UNAVAILABLE:'KNOWN_CURRENT_5M_RANGE_UNAVAILABLE',MICRO_TRIGGER_NOT_CROSSED:'MICRO_TRIGGER_NOT_CROSSED',MICRO_CANDLE_STALE_OR_MISSING:'MICRO_CANDLE_STALE_OR_MISSING',
  'Reversión del precio no demostrada': 'PRICE_RECOVERY_LOST', 'Participación prácticamente ausente': 'VOLUME_CONDITION_LOST', 'Candidato RSI no vigente': 'RSI_CANDIDATE_NOT_VALID',
  'Recovery RSI perdió su trail': 'RSI_RECOVERY_LOST', 'Extremo escapó del rango': 'PRICE_OUTSIDE_RANGE',
};
for(const code of ['SCALP_STOP_BELOW_FINANCIAL_MINIMUM','SCALP_CONTEXT_INCOMPLETE','SCALP_CONTEXT_STALE','SCALP_CLOSED_LOCAL_WINDOW_STALE','SCALP_REGIME_CHANGED','SCALP_GEOMETRY_INVALID','SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON','SCALP_TARGET_TOO_DISTANT','SCALP_PARTICIPATION_INSUFFICIENT','SCALP_LOCAL_TREND_REQUIRED','SCALP_LOCAL_STRUCTURE_MISSING','SCALP_PRIOR_IMPULSE_MISSING','SCALP_PULLBACK_NOT_MATURE','SCALP_RECOVERY_EXPIRED','SCALP_RECOVERY_OR_EXTENSION_INVALID','SCALP_RANGE_CONTEXT_INVALID','MR_EXTREME_BREACHED_LOCAL_ANCHOR','MR_RANGE_CHANGED','SCALP_RANGE_EXTREME_LOST','SCALP_LOCAL_DIRECTION_INVALID','SCALP_COMPRESSION_CHANGED','SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID','SCALP_MICRO_QUALITY_OR_AGE'])reasonCodes[code]=code;
for(const code of ['SCALP_STOP_INVALIDATED','SCALP_TARGET_ALREADY_REACHED','SCALP_REGIME_UNCERTAIN','SCALP_FEE_ONLY_INSUFFICIENT','SCALP_TRIGGER_PRICE_NOT_POST_CLOSE','MACRO_EXPANSION_OPPOSED','LOCAL_DIRECTION_INVALID','LOCAL_CONTEXT_INCOMPLETE','MICRO_CONFIRMATION_MISSING','MICRO_STREAM_STALE'])reasonCodes[code]=code;
for(const code of ['ENTRY_WINDOW_EMPTY','ENTRY_WINDOW_NET_INSUFFICIENT','ENTRY_WINDOW_INPUT_INVALID','ENTRY_WINDOW_COST_CONTEXT_MISSING','ENTRY_WINDOW_FINANCIAL_STOP_MAXIMUM','ENTRY_WINDOW_TARGET_PRICE_INVALID','ENTRY_WINDOW_TRIGGER_OUTSIDE'])reasonCodes[code]=code;
function grossRrRejection(op, input, stage) {
  return JSON.parse(JSON.stringify({
    stage, reason: 'REWARD_RISK_LOST', observedAt: new Date(input.observedAt).toISOString(),
    opportunityId: op.dbId ?? null, signalId: op.id, strategy: op.strategy, symbol: op.symbol, direction: op.direction,
    grossRRAtRejection: input.grossRR, entryReferenceAtRejection: input.entryReference,
    stopPriceAtRejection: input.stopPrice, targetPriceAtRejection: input.targetPrice,
    initialRiskPerUnit: input.initialRiskPerUnit, rrDenominator: input.rrDenominator,
    ATR5m: input.ATR5m, ATR15m: input.ATR15m,
    projectedFillAtRejection: null, projectedFillStatus: 'NOT_CALCULATED_AT_THIS_STAGE',
  }));
}
function netEconomicsRejection(op, evidence, reason, stage = 'ENTRY_ADMISSION') {
  if (!evidence || !(/^ECONOMIC_/.test(reason) || ['NET_RISK_REWARD_INSUFFICIENT', 'REJECTED_LOW_RR'].includes(reason))) return null;
  return JSON.parse(JSON.stringify({
    stage, reason, observedAt: new Date(evidence.at).toISOString(), opportunityId: op.dbId ?? null,
    signalId: op.id, strategy: op.strategy, symbol: op.symbol, direction: op.direction,
    grossRRAtRejection: evidence.grossRiskReward, expectedNetTargetR: evidence.expectedNetTargetR,
    entryReferenceAtRejection: evidence.entryReference, projectedFillAtRejection: evidence.projectedFill,
    stopPriceAtRejection: op.stopPrice ?? op.invalidationPrice, targetPriceAtRejection: evidence.targetPrice,
    quantity: evidence.quantity, initialRiskUsd: evidence.initialRiskUsd,
    rejectionCause: evidence.rejectionCause, plannedTarget: evidence.plannedTarget,
    partialPriceAtRejection: evidence.partialPrice??evidence.exitPlan?.partialPrice, targetMinusPartial: evidence.targetMinusPartial,
    expectedEntryFeeUsd: evidence.expectedEntryFeeUsd, expectedExitFeeUsd: evidence.expectedExitFeeUsd,
    expectedEntrySlippageUsd: evidence.expectedEntrySlippageUsd, exitSlippageReserve: evidence.exitSlippageReserve,
    economics: evidence,
  }));
}
function failureEvidence(reason, previous, features, policy, now, viabilityEvidence) {
  const m = features?.['5m'], old = previous.featuresSnapshot?.['5m'], c = policy.strategyPolicies?.[previous.strategy] || {};
  const result = { code: reasonCodes[reason] || 'SETUP_CONDITION_LOST', reason };
  if(result.code==='FROZEN_STOP_NOISE_INSUFFICIENT')result.stopNoise=viabilityEvidence?.stopNoise;
  if (['REWARD_RISK_LOST','SCALP_GEOMETRY_INVALID','ENTRY_WINDOW_NET_INSUFFICIENT'].includes(result.code) && viabilityEvidence?.rejectionEvidence) result.rejectionEvidence = viabilityEvidence.rejectionEvidence;
  if(result.code==='SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON')Object.assign(result,{currentValue:viabilityEvidence?.setup?.stopAtr5m,requiredValue:{minimum:c.minLocalStopAtr,maximum:c.maxLocalStopAtr},unit:'ATR5m'});
  if(result.code.startsWith('PULLBACK_LOCAL_')||['PULLBACK_STRUCTURE_AMBIGUOUS','PULLBACK_STRUCTURE_CONTRARY'].includes(result.code))Object.assign(result,{currentValue:{ema20Slope15m:features?.['15m']?.ema20Slope,lowerHigh:features?.['15m']?.lowerHigh,higherLow:features?.['15m']?.higherLow},contextObservedAt:features?.['15m']?.observedAt??now});
  if (result.code === 'RSI_RECOVERY_LOST' && previous.meanReversionEvidence && m) {
    const e = previous.meanReversionEvidence;
    Object.assign(result, { previousValue: old?.rsi, currentValue: m.rsi, requiredValue: e.extremeRsi + (previous.direction === 'LONG' ? 1 : -1) * e.trail, threshold: e.trail });
  }
  if (['MOMENTUM_LOST','CONTINUATION_MOMENTUM_LOST'].includes(result.code) && m) Object.assign(result, { previousValue: { rsi: old?.rsi, roc5: old?.roc5, price: old?.close, ema20: old?.ema20 }, currentValue: { rsi: m.rsi, roc5: m.roc5, price: m.close, ema20: m.ema20 }, requiredValue: { signedRocAbove: 0, ...(previous.strategy === 'TREND_PULLBACK' ? { priceSideOfEma20: previous.direction === 'LONG' ? 'ABOVE' : 'BELOW' } : {}) } });
  if (['VOLUME_CONDITION_LOST','PARTICIPATION_INSUFFICIENT'].includes(result.code) && m && now != null) {
    const v = require('./alpha').triggerVolume(features, c, now);
    Object.assign(result, { previousValue: old?.volumePaceNormalized, currentValue: v.pace, threshold: c.minVolumeRatio, reliable: v.reliable, source: v.source, valueKind: 'VOLUME_PACE' });
  }
  if (result.code === 'BREAKOUT_EXTENSION_INVALID' && m && previous.breakoutEvidence) {
    const sign = previous.direction === 'LONG' ? 1 : -1, level = previous.breakoutEvidence.level;
    const extension = (m.close - level) * sign / Math.max(m.atr, 1e-12);
    if (Number.isFinite(extension)) Object.assign(result, { code: extension <= 0 ? 'BREAKOUT_RETURNED_INSIDE_RANGE' : 'BREAKOUT_EXTENSION_INVALID', previousValue: old ? (old.close - level) * sign / Math.max(old.atr, 1e-12) : undefined, currentValue: extension, threshold: c.maxExtensionAtr });
  }
  return JSON.parse(JSON.stringify(result)); // Absent evidence stays absent.
}
function confirmationChanges(before, strategies, result, symbol, features, policy, now) {
  const events = [];
  for (const [key, previous] of before.pending) {
    const current = strategies.alphaPending?.get(key)?.raw;
    if (current && current.id === previous.id && current.confirmation?.conditionValidSince === previous.confirmation?.conditionValidSince && current.signalStage === previous.signalStage) continue;
    if(current?.id===previous.id&&current.signalStage==='CONFIRMED')continue;
    const outcome = result.outcomes.find(item => item.strategy === previous.strategy);
    const expired = now >= previous.validUntil;
    // Keep whole reasons containing semicolons (e.g. structural fallback).
    const failures = Object.keys(reasonCodes).filter(reason => outcome?.reason?.includes(reason)).map(reason => failureEvidence(reason, previous, features, policy, now, outcome.viabilityEvidence));
    if (!failures.length) failures.push({ code: expired ? 'OPPORTUNITY_TTL_REACHED' : outcome?.eligible === false || outcome?.status === 'DISABLED' ? 'REGIME_NO_LONGER_ELIGIBLE' : current ? 'CONDITION_VALID_SINCE_RESET' : 'SETUP_CONDITION_LOST', reason: outcome?.reason || (expired ? 'La oportunidad alcanzó su vencimiento.' : 'La confirmación pendiente dejó de existir.'), ...(outcome?.status === 'DISABLED' ? { currentValue: outcome.status } : {}) });
    events.push({ opportunity: previous, event: { key: `reset:${previous.id}:${previous.confirmation?.conditionValidSince}`, type: 'CONFIRMATION_RESET', at: new Date(now).toISOString(), code: failures[0].code, reason: failures.map(item => item.reason).join('; '), evidence: { failures,viabilityEvidence:outcome?.viabilityEvidence,rejectionEvidence:outcome?.viabilityEvidence?.rejectionEvidence, previousStage: previous.signalStage, conditionValidSince: previous.confirmation?.conditionValidSince } } });
  }
  return events;
}
function initialEvents(op, at) {
  const instance = op.id;
  const rewardRisk = op.featuresSnapshot?.viabilityEvidence?.rewardRisk;
  // A later revalidation must not be labelled as the original detection.
  const detectionRisk = rewardRisk?.observedAt === op.timestamp ? rewardRisk : null;
  const events = [{ key: `created:${instance}`, type: 'OPPORTUNITY_CREATED', at: new Date(op.timestamp || at).toISOString(), evidence: { strategy: op.strategy, regime: op.regime, regimeConfidence: op.regimeConfidence, depthAtr: op.setupTrace?.depthAtr, durationMs: op.setupTrace?.pullbackDurationMs, meanReversion: op.meanReversionEvidence, ...(detectionRisk ? { rewardRisk: { ...detectionRisk, stage: 'DETECTION' } } : {}) } }];
  if(op.strategy==='TREND_PULLBACK'&&op.targetSelection)events[0].evidence.targetSelection=op.targetSelection;
  if(op.admissionBlockers?.length)events.push({key:`blocked:${instance}:${[...op.admissionBlockers].sort().join(',')}`,type:'ADMISSION_DEFERRED',at:new Date(at).toISOString(),evidence:{codes:op.admissionBlockers,earlyEconomics:op.featuresSnapshot?.viabilityEvidence?.earlyEconomics}});
  for(const item of op.microEntry?.events||[])events.push({key:'micro:'+item.stage+':'+item.at,type:item.stage,at:new Date(item.at).toISOString(),evidence:{...op.microEntry},instance});
  if (op.confirmation) {
    events.push({ key: `started:${op.confirmation.conditionValidSince}`, type: 'CONFIRMATION_STARTED', at: new Date(op.confirmation.conditionValidSince).toISOString(), evidence: { mode: op.confirmation.mode, requiredMs: op.confirmation.requiredMs }, checks: ['regime', 'setup', 'recovery', ...(op.strategy === 'TREND_PULLBACK' ? ['momentum', 'volume', 'structure'] : op.strategy === 'BREAKOUT' ? ['volume', 'momentum'] : [])] });
    if (op.confirmation.confirmationAt) events.push({ key: `confirmed:${op.confirmation.conditionValidSince}`, type: 'CONFIRMATION_CONFIRMED', at: new Date(op.confirmation.confirmationAt).toISOString(), evidence: { ...op.confirmation, ...(rewardRisk ? { rewardRisk: { ...rewardRisk, stage: 'CONFIRMATION' } } : {}) }, checks: ['confirmation'] });
  }
  if (op.score != null) events.push(op.scoreSnapshot ? require('./score-snapshot').event(op, new Date(at).toISOString(), 'SCORE_CALCULATED') : { key: `score:first:${instance}`, type: 'SCORE_CALCULATED', at: new Date(at).toISOString(), evidence: { score: op.score, breakdown: op.scoreBreakdown } });
  if (op.setupTrace) {
    const t = op.setupTrace;
    for (const [type, value] of [['TREND_DETECTED', t.trendDetectedAt], ['EMA_APPROACH', t.candidateAt], ['PULLBACK_OBSERVED', t.pullbackStartedAt], ['MOMENTUM_RECOVERED', t.recoveryEventAt || t.priceRecoveryEvent?.at]]) if (value) {
      const evidence = type === 'TREND_DETECTED' ? { direction: op.direction } : type === 'EMA_APPROACH' ? { candidateVolumeRatio: t.candidateVolumeRatio } : type === 'PULLBACK_OBSERVED' ? { localHighLowBeforePullback: t.localHighLowBeforePullback } : { recoveryConditions: t.recoveryConditions, recoveryVolumeRatio: t.recoveryVolumeRatio };
      events.push({ key: `${type}:${new Date(value).toISOString()}`, type, at: new Date(value).toISOString(), evidence });
    }
  }
  if (op.strategy === 'BREAKOUT') events.push({ key: `breakout:detected:${instance}`, type: 'BREAKOUT_DETECTED', at: new Date(op.timestamp || at).toISOString(), evidence: { ...(op.breakoutEvidence || { rangeHigh: op.featuresSnapshot?.['15m']?.rangeHigh, rangeLow: op.featuresSnapshot?.['15m']?.rangeLow, compression: op.featuresSnapshot?.['15m']?.compression }), volumePace: op.featuresSnapshot?.['5m']?.volumePaceNormalized, volumeRatio: op.featuresSnapshot?.['5m']?.volumeRatio, bodyToRange: op.featuresSnapshot?.['5m']?.bodyToRange, closeLocation: op.featuresSnapshot?.['5m']?.closeLocation } });
  return events.map(event => ({ ...event, instance }));
}
module.exports = { capture, confirmationChanges, failureEvidence, initialEvents, reasonCodes, grossRrRejection, netEconomicsRejection };
