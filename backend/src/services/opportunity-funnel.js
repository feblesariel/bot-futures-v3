const { isActiveOpportunity } = require('./opportunity-lifecycle');
const {lifecycleEvents}=require('./opportunity-time');
const stageTypes = {
  microCertificate:['ACCEPTANCE_CONFIRMED','RECLAIM_CONFIRMED','MICRO_CONTINUATION_SELECTED','PRICE_REJECTION_CONFIRMED'],
  microTrigger:['BREAKOUT_TRIGGER_CONFIRMED','MICRO_CONTINUATION_CONFIRMED','REVERSAL_CONFIRMED'],
  watching: ['CONFIRMATION_STARTED'], confirmed: ['CONFIRMATION_CONFIRMED'], scorePass: ['SCORE_APPROVED'],
  strategyViabilityPass: ['STRATEGY_VIABILITY_APPROVED', 'REVALIDATION_APPROVED'], riskPass: ['RISK_APPROVED'],
  economicsPass: ['ECONOMICS_APPROVED'], executionPass: ['EXECUTION_APPROVED'],
};
function cause(code = '', reason = '') {
  const text = code + ' ' + reason;
  // A narrative prefix such as "confirmation lost" must not hide the actual
  // definitive failure. Categories do not change admission or row counters.
  if(/SCALP_STOP_INVALIDATED|SCALP_SETUP_IDENTITY_CHANGED|SCALP_LOCAL_STRUCTURE_MISSING|SCALP_COMPRESSION_CHANGED/.test(text))return 'structure';
  if(/SCALP_TARGET_ALREADY_REACHED/.test(text))return 'targetReached';
  if(/SCALP_RECOVERY_EXPIRED/.test(text))return 'recovery';
  if(/SCALP_GEOMETRY_INVALID/.test(text))return 'rewardRisk';
  if (/HIGH_VOLATILITY|VOLATILITY_INCOMPATIBLE/.test(text)) return 'volatility';
  if (/REGIME|régimen|CONTEX[T_]|HTF_|PRIMARY_DIRECTION/i.test(text)) return 'regime';
  if (/STOP_BELOW_FINANCIAL|STOP_OUTSIDE_NOISE/.test(text)) return 'stopDistance';
  if(/ENTRY_WINDOW_TRIGGER_OUTSIDE/.test(text))return 'microConfirmation';
  if(/ENTRY_PLAN_NO_FEASIBLE_WINDOW|ENTRY_WINDOW_EMPTY|ENTRY_WINDOW_NET_INSUFFICIENT|ENTRY_WINDOW_FINAL_PRICE/.test(text))return 'economics';
  if (/SCALP_FEE_ONLY|NET_RISK_REWARD|ECONOMIC/.test(text)) return 'economics';
  if (/REWARD_RISK|LOW_RR|RR actual|R:R/.test(text)) return 'rewardRisk';
  if (/SCORE/.test(text)) return 'score';
  if (/EXPIRED|TTL|vencimiento|venció|vencida/.test(text) && !/RECOVERY|Recovery/.test(text)) return 'ttl';
  if (/COOLDOWN/.test(text)) return 'cooldown';
  if (/STALE|FRESH|desactualizad/.test(text)) return 'freshness';
  if (/EXECUTION_LIQUIDITY|DEPTH/.test(text)) return 'executionLiquidity';
  if (/SPREAD/.test(text)) return 'spread';
  if (/EXCHANGE_FILTER|NOTIONAL|QUANTITY|TICK/.test(text)) return 'exchangeFilters';
  if (/RISK|CAPITAL|CORRELATION|EXPOSURE|MAX_POSITIONS|LIQUIDATION/.test(text)) return 'risk';
  if (/STRUCTURE_INVALIDATED|Invalidación atravesada|invalidación estructural/.test(text)) return 'structure';
  if (/MOMENTUM|Momentum|momentum/.test(text)) return 'momentum';
  if (/RECOVERY|Recovery|PULLBACK_EVIDENCE/.test(text)) return 'recovery';
  if (/STRUCTURE|estructura|Estructura|invalidación|Invalidación|EMA/.test(text)) return 'structure';
  if (/BREAKOUT_CLOSE_QUALITY/.test(text)) return 'closeQuality';
  if (/CONFIRM|CONDITION_VALID_SINCE_RESET|MICRO_|TRIGGER|confirmación|Confirmación/.test(text)) return 'microConfirmation';
  if (/VOLUME|PARTICIPATION/.test(text)) return 'participation';
  return 'other';
}
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
// Counts each persisted episode once per milestone/cause. Stages describe
// reached milestones, not a fabricated sequence: economics can reject early.
function aggregate(rows) {
  const stages = { detected: rows.length, ...Object.fromEntries(Object.keys(stageTypes).map(key => [key, 0])), executed: 0 };
  const terminalCauses = {}, affectedByCause = {}, activeBlockers = {};
  let active = 0, terminal = 0;
  for (const row of rows) {
    const history = row.decisionHistory || {};
    const source=parse(row.compactLifecycle)||history.lifecycle;
    const events=lifecycleEvents(row,source||[]);
    const types = new Set(source?events.map(e=>e.type):parse(row.milestoneTypes)||[]);
    const executed = row.status === 'EXECUTED';
    for (const [key, accepted] of Object.entries(stageTypes)) if (executed || accepted.some(type => types.has(type))) stages[key]++;
    if (executed) stages.executed++;
    const end = parse(row.terminalEvidence) || history.terminal || {};
    const current = parse(row.lastEvaluation) || history.lastEvaluation || {};
    const affected = new Set();
    if (isActiveOpportunity(row)) {
      active++;
      if (current.code) { const key = cause(current.code, current.reason); activeBlockers[key] = (activeBlockers[key] || 0) + 1; affected.add(key); }
    } else if (!executed) {
      terminal++;
      const reset = row.episodeResetCode || history.episode?.resetCode;
      const code = (end.code || row.status) === 'INVALIDATED' && end.reason === 'La estructura del episodio dejó de estar vigente.' && reset && reset !== 'null' ? reset : end.code || row.status;
      const key = cause(code, code === 'PULLBACK_RECOVERY_EXPIRED' ? '' : end.reason);
      terminalCauses[key] = (terminalCauses[key] || 0) + 1; affected.add(key);
    }
    const resetCodes = source?events.filter(e => e.type === 'CONFIRMATION_RESET').flatMap(e => e.failureCodes || e.evidence?.failures?.map(f => f.code) || [e.code]):parse(row.resetCodes)||[];
    for (const code of resetCodes.filter(Boolean)) affected.add(cause(code));
    if (types.has('SCORE_BELOW_THRESHOLD')) affected.add('score');
    for (const key of affected) affectedByCause[key] = (affectedByCause[key] || 0) + 1;
  }
  return { stages, terminalCauses, affectedByCause, activeBlockers, active, terminal,
    semantics: 'UNIQUE_PERSISTED_EPISODES; MILESTONES_OVERLAP; TERMINAL_CAUSES_EXCLUSIVE; AFFECTED_CAUSES_OVERLAP',
    historicalEvidence: 'Missing milestones are not inferred, except for EXECUTED which proves admission.' };
}
function projection(literal) {
  // MySQL 8 projects only event metadata, preserving its timestamp/authority.
  // Wildcard arrays of types/codes alone lose that association and can count
  // observations appended after a terminal outcome as causes of that outcome.
  const lifecycle = `(SELECT JSON_ARRAYAGG(JSON_OBJECT(
    'type', e.eventType, 'at', e.eventAt, 'code', e.eventCode, 'authoritative', e.authoritative,
    'instance',e.eventInstance,'key',e.eventKey,'ordinal',e.ordinal,
    'failureCodes', JSON_EXTRACT(decisionHistory, CONCAT('$.lifecycle[', e.ordinal - 1, '].evidence.failures[*].code'))))
    FROM JSON_TABLE(decisionHistory, '$.lifecycle[*]' COLUMNS (
      ordinal FOR ORDINALITY, eventType VARCHAR(100) PATH '$.type', eventAt VARCHAR(40) PATH '$.at',
      eventCode VARCHAR(100) PATH '$.code', authoritative TINYINT PATH '$.evidence.authoritative',
      eventInstance VARCHAR(100) PATH '$.instance',eventKey VARCHAR(255) PATH '$.key'
    )) AS e)`;
  return ['id', 'status', 'finalizedAt'].concat([
    [literal(lifecycle), 'compactLifecycle'],
    [literal("JSON_EXTRACT(decisionHistory, '$.terminal')"), 'terminalEvidence'],
    [literal("JSON_UNQUOTE(JSON_EXTRACT(decisionHistory, '$.activeInstance'))"), 'activeInstance'],
    [literal("JSON_EXTRACT(decisionHistory, '$.lastEvaluation')"), 'lastEvaluation'],
    [literal("JSON_UNQUOTE(JSON_EXTRACT(decisionHistory, '$.episode.resetCode'))"), 'episodeResetCode'],
  ]);
}
module.exports = { aggregate, projection, cause };
