const db = require('../models');
const { Op, where: sqlWhere, json, fn, col } = require('sequelize');
const { activeOpportunityWhere, isActiveOpportunity, ACTIVE_OPPORTUNITY_STATUSES } = require('./opportunity-lifecycle');
const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const strategyNames = { MEAN_REVERSION: 'Reversión a la media', TREND_PULLBACK: 'Pullback de tendencia', BREAKOUT: 'Ruptura', PAPER_TEST: 'Prueba PAPER' };
const titles = { OPPORTUNITY_CREATED: 'Oportunidad creada', CONFIRMATION_STARTED: 'Confirmación iniciada', CONFIRMATION_CONFIRMED: 'Confirmación conseguida', CONFIRMATION_RESET: 'Confirmación perdida', SCORE_CALCULATED: 'Score calculado', SCORE_APPROVED: 'Score aprobado', RISK_APPROVED: 'Riesgo de cartera aprobado', REVALIDATION_APPROVED: 'Revalidación aprobada', OPPORTUNITY_EXPIRED: 'Oportunidad expirada', OPPORTUNITY_INVALIDATED: 'Oportunidad invalidada', OPPORTUNITY_REJECTED: 'Oportunidad descartada', OPPORTUNITY_EXECUTED: 'Entrada ejecutada', RSI_EXTREME_ARMED: 'Candidato RSI detectado', RSI_TRAIL_CHANGED: 'Trail RSI actualizado', RSI_SIGNAL_TRIGGERED: 'Recuperación RSI completada', RSI_EXTREME_EXPIRED: 'Candidato RSI expirado' };
const resultNames = { REJECTED_LOW_SCORE: 'Score insuficiente', REJECTED_SETUP_NO_LONGER_VALID: 'Confirmación o setup ya no vigente', INVALIDATED: 'Setup invalidado', REJECTED_SPREAD: 'Spread fuera de límite', REJECTED_FUNDING: 'Funding fuera de límite', COOLDOWN: 'Contrato en cooldown', REJECTED_STALE: 'Datos de mercado desactualizados', REJECTED_REGIME: 'Régimen incompatible', REJECTED_CAPITAL: 'Capital insuficiente', REJECTED_CORRELATION: 'Correlación fuera de límite', REJECTED_MAX_POSITIONS: 'Máximo de posiciones', REJECTED_EXECUTION: 'Rechazo durante la ejecución', EXECUTED: 'Entrada ejecutada', EXPIRED: 'Oportunidad vencida' };
Object.assign(titles, { TREND_DETECTED: 'Tendencia detectada', EMA_APPROACH: 'Acercamiento a EMA', PULLBACK_OBSERVED: 'Corrección observada', MOMENTUM_RECOVERED: 'Recovery de momentum', BREAKOUT_DETECTED: 'Ruptura detectada', RSI_CANDIDATE_RESET: 'Candidato RSI reseteado' });
titles.EVALUATION_STARTED = 'Evaluación final iniciada';
Object.assign(titles, { SCORE_RECALCULATED: 'Score recalculado', SCORE_BELOW_THRESHOLD: 'Score insuficiente: continúa en evaluación', POST_TERMINAL_EVIDENCE: 'Evidencia posterior al resultado' });
Object.assign(resultNames, { REJECTED_INSUFFICIENT_CAPITAL: 'Capital insuficiente', REJECTED_RISK: 'Riesgo bloqueado', REJECTED_RISK_BUDGET: 'Presupuesto de riesgo insuficiente', REJECTED_DIRECTIONAL_RISK: 'Límite de riesgo por dirección', REJECTED_STRATEGY_RISK: 'Límite de riesgo por estrategia', REJECTED_SYMBOL_CONCENTRATION: 'Concentración por contrato', REJECTED_INSUFFICIENT_MEANINGFUL_RISK: 'Riesgo autorizado insuficiente', REJECTED_LOW_RR: 'R:R insuficiente', REJECTED_LIQUIDATION_SAFETY: 'Margen de seguridad de liquidación insuficiente', REJECTED_EXTERNAL_POSITION_CONFLICT: 'Conflicto con posición externa', REJECTED_EXCHANGE_FILTER: 'Restricción del contrato', REJECTED_POST_FILL_RISK: 'Incidencia de riesgo después del fill' });
function stage(op) {
  if (op.status === 'EXECUTED') return 'ORDEN ENVIADA';
  if (op.status === 'EXPIRED') return 'EXPIRADA';
  if (op.status === 'INVALIDATED') return 'INVALIDADA';
  if (!isActiveOpportunity(op)) return 'DESCARTADA';
  if (op.status === 'READY') return 'LISTA';
  if (op.status === 'WATCHING') return 'OBSERVANDO';
  return op.features?.signalConfirmation?.stage === 'DETECTED' || op.decisionHistory?.lifecycle?.some(event => event.type === 'CONFIRMATION_STARTED') ? 'CONFIRMANDO' : 'DETECTADA';
}
function terminalReason(op, decisions = []) {
  if (op.decisionHistory?.terminal?.reason) return op.decisionHistory.terminal.reason;
  const decision = [...decisions].reverse().find(item => item.status === op.status);
  return decision?.reasons?.items?.join(' ') || null;
}
function observedScore(op) {
  const history = op.decisionHistory;
  if (history?.activeInstance && !history.lifecycle?.some(event => event.instance === history.activeInstance && ['SCORE_CALCULATED', 'SCORE_RECALCULATED', 'SCORE_APPROVED'].includes(event.type))) return null;
  return number(op.score);
}
function evaluationPolicy(op) {
  const history = op.decisionHistory || {};
  const event = history.lifecycle?.filter(item => item.instance === history.activeInstance && item.type === 'EVALUATION_STARTED').at(-1);
  return event?.evidence?.policySnapshot || history.policySnapshot || null;
}
function summary(op, decisions = []) {
  const reason = terminalReason(op, decisions);
  const confirmationLost = /confirmación vigente desapareció|Confirmación perdida/i.test(reason || '');
  const below = isActiveOpportunity(op) && op.decisionHistory?.lastEvaluation?.code === 'SCORE_BELOW_THRESHOLD' && observedScore(op) != null && number(evaluationPolicy(op)?.minScore) != null && observedScore(op) < number(evaluationPolicy(op)?.minScore);
  return { id: op.id, opportunityId: op.id, decisionId: decisions.at(-1)?.id || null, symbol: op.symbol, strategy: op.strategy, strategyName: strategyNames[op.strategy] || op.strategy, direction: op.direction,
    strategyEngineVersion: evaluationPolicy(op)?.strategyEngineVersion || op.features?.strategyEngineVersion || null,
    status: op.status, stage: stage(op), active: isActiveOpportunity(op), detectedAt: op.detectedAt, finalizedAt: isActiveOpportunity(op) ? null : op.finalizedAt, validUntil: op.validUntil, positionId: op.positionId,
    score: observedScore(op), scoreMin: number(evaluationPolicy(op)?.minScore),
    humanReason: isActiveOpportunity(op) ? below ? 'Score insuficiente · continúa en evaluación' : 'En evaluación' : confirmationLost ? 'Confirmación perdida' : op.status === 'EXPIRED' && reason?.includes('no consiguió confirmación') ? 'No confirmó a tiempo' : resultNames[op.status] || reason || 'No disponible',
  };
}
function checklist(op, timeline) {
  const instance = op.decisionHistory?.activeInstance;
  const end = isActiveOpportunity(op) || !op.finalizedAt ? NaN : new Date(op.finalizedAt).getTime();
  const relevant = timeline.filter(event => (!instance || event.instance === instance) && event.evidence?.authoritative !== false && (!Number.isFinite(end) || new Date(event.at).getTime() <= end));
  const passed = new Set(relevant.flatMap(event => event.checks || [])), failed = new Map();
  for (const event of relevant) {
    if (event.type === 'CONFIRMATION_RESET') {
      failed.set('confirmation', event.reason || 'La confirmación se perdió.');
      for (const failure of event.evidence?.failures || []) {
        const key = { RSI_RECOVERY_LOST: 'recovery', VOLUME_CONDITION_LOST: 'volume', MOMENTUM_LOST: 'momentum', STRUCTURE_LOST: 'structure', CANDLE_OR_MOMENTUM_LOST: 'candleMomentum' }[failure.code] || (failure.code.includes('REGIME') ? 'regime' : null);
        if (key) failed.set(key, failure.reason);
      }
    }
    // A later successful confirmation supersedes an earlier reset in the
    // checklist; the complete sequence remains in the timeline.
    for (const key of event.checks || []) failed.delete(key);
  }
  const terminalKey = { REJECTED_LOW_SCORE: 'score', REJECTED_SETUP_NO_LONGER_VALID: 'revalidation', REJECTED_SPREAD: 'spread', REJECTED_FUNDING: 'funding', REJECTED_STALE: 'freshness', COOLDOWN: 'cooldown' }[op.status];
  if (terminalKey) failed.set(terminalKey, terminalReason(op) || resultNames[op.status]);
  if (isActiveOpportunity(op) && op.decisionHistory?.lastEvaluation?.code === 'SCORE_BELOW_THRESHOLD' && observedScore(op) < number(evaluationPolicy(op)?.minScore)) failed.set('score', 'Score insuficiente; la oportunidad continúa en evaluación.');
  if (!isActiveOpportunity(op) && op.portfolio?.plan?.accepted === false) failed.set('risk', op.portfolio.plan.detail || op.portfolio.plan.reason);
  const riskKey = { REJECTED_INSUFFICIENT_CAPITAL: 'capital', REJECTED_CORRELATION: 'correlation', REJECTED_MAX_POSITIONS: 'maxPositions' }[op.status];
  if (riskKey) failed.set(riskKey, terminalReason(op) || resultNames[op.status]);
  if (op.status === 'INVALIDATED' && op.decisionHistory?.terminal?.code === 'INVALIDATED') failed.set('revalidation', terminalReason(op));
  const labels = { regime: 'Régimen compatible', setup: 'Setup', recovery: op.strategy === 'BREAKOUT' ? 'Ruptura vigente' : 'Recovery', momentum: 'Momentum', volume: 'Volumen', structure: 'Estructura', candleMomentum: 'Vela / momentum', confirmation: 'Confirmación temporal', score: 'Score mínimo', cooldown: 'Cooldown', freshness: 'Datos frescos', spread: 'Spread', funding: 'Funding', risk: 'Riesgo autorizado', capital: 'Capital', correlation: 'Correlación', maxPositions: 'Máximo de posiciones', revalidation: 'Revalidación' };
  return Object.entries(labels).map(([key, label]) => ({ key, label, state: failed.has(key) ? 'FAIL' : passed.has(key) ? 'PASS' : 'NOT_EVALUATED', reason: failed.get(key) || (passed.has(key) ? 'Evaluación aprobada y persistida.' : 'No evaluado / sin evidencia persistida.'),
    ...(key === 'score' ? { value: observedScore(op), threshold: number(evaluationPolicy(op)?.minScore) } : {}) }));
}
function detail(op, decisions = [], candidateEvents = []) {
  const data = summary(op, decisions), history = op.decisionHistory || {}, stored = history.lifecycle || [];
  let timeline = stored.map(event => ({ ...event, title: titles[event.type] || event.type }));
  if (!stored.length) {
    timeline = (history.items || []).filter((item, index, items) => index === 0 || item.status !== items[index - 1].status).map((item, index) => ({ key: `legacy:${index}`, type: item.status, at: item.at, title: stage({ ...op, status: item.status }), reason: item.reason, evidence: {} }));
    const c = op.features?.signalConfirmation;
    if (c?.confirmationAt) timeline.push({ key: 'legacy:confirmed', type: 'CONFIRMATION_CONFIRMED', at: new Date(c.confirmationAt).toISOString(), title: titles.CONFIRMATION_CONFIRMED, evidence: c, checks: ['confirmation'] });
    if (op.finalizedAt && !timeline.some(event => event.type === op.status)) timeline.push({ key: 'legacy:terminal', type: op.status, at: op.finalizedAt, title: stage(op), reason: terminalReason(op, decisions), evidence: {} });
  }
  for (const event of candidateEvents) {
    const candidates = [op.features?.meanReversionEvidence, ...stored.map(item => item.evidence?.meanReversion)].filter(Boolean);
    const candidate = candidates.find(item => item.candidateId === event.metadata?.candidateId);
    const timestamp = event.type === 'RSI_EXTREME_ARMED' ? event.metadata?.enteredAt || candidate?.at : event.type === 'RSI_EXTREME_EXPIRED' ? event.metadata?.expiredAt : null;
    timeline.push({ key: `event:${event.id}`, type: event.type, at: event.metadata?.at || (timestamp ? new Date(timestamp).toISOString() : event.createdAt), title: titles[event.type] || event.type, reason: event.metadata?.reason, evidence: event.metadata || {} });
  }
  timeline.sort((a, b) => new Date(a.at) - new Date(b.at));
  const reason = terminalReason(op, decisions);
  const scoreText = data.score == null ? '' : ` El último score fue ${data.score.toLocaleString('es-AR', { maximumFractionDigits: 3 })}${data.scoreMin == null ? ' / 100; mínimo de entonces: No disponible' : ` / ${data.scoreMin}`}.`;
  data.conclusion = op.status === 'EXECUTED' ? 'La entrada se ejecutó y la oportunidad fue entregada a la gestión de la posición.' : isActiveOpportunity(op) ? 'El motor continúa evaluando esta oportunidad.' : op.status === 'EXPIRED' ? reason || 'La oportunidad expiró. No disponible el motivo histórico de la falta de ejecución.' : op.status === 'REJECTED_EXECUTION' || /UNCERTAIN|FILL_UNKNOWN|POST_FILL/.test(op.status) ? `El motor registró una incidencia de ejecución. ${reason || 'Resultado de la orden: No disponible. Consulte la posición y su reconciliación.'}` : `No se abrió posición: ${(reason || resultNames[op.status] || 'motivo no disponible').replace(/[.\s]+$/, '')}.${scoreText}`;
  const policy = evaluationPolicy(op);
  if (data.active && data.humanReason.startsWith('Score insuficiente')) data.conclusion = `El score actual es ${data.score.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, inferior al mínimo de ${data.scoreMin}. La oportunidad sigue en evaluación y puede volver a evaluarse mientras permanezca vigente.`;
  const evaluatedAllocation = op.portfolio?.plan && (!isActiveOpportunity(op) || !history.activeInstance || stored.some(event => event.instance === history.activeInstance && event.type === 'RISK_APPROVED'));
  return { ...data, timeline, checklist: checklist(op, timeline), scoreBreakdown: data.score == null ? {} : op.scoreBreakdown || {}, policyValues: policy,
    regime: { name: op.regime || null, confidence: number(op.features?.regimeEvidence?.quality ?? op.regimeConfidence), heuristic: data.strategyEngineVersion === '3.1' }, allocation: evaluatedAllocation ? op.portfolio : null,
    technical: { code: history.terminal?.code || op.status, opportunityKey: op.opportunityKey, decisionIds: decisions.map(item => item.id), reasons: reason, candidateId: op.features?.meanReversionEvidence?.candidateId || null },
    missingEvidence: stored.length ? [] : ['El historial anterior no registra todos los motivos de reset ni cada transición. No disponible la evidencia que no se persistió.'] };
}
function queryWhere(bot, query = {}) {
  const filter = query.status || 'active', scope = { mode: bot.mode, settlementAsset: bot.settlementAsset };
  const conditions = { active: activeOpportunityWhere(bot), executed: { ...scope, status: 'EXECUTED' }, notExecuted: { ...scope, status: { [Op.notIn]: [...ACTIVE_OPPORTUNITY_STATUSES, 'EXECUTED'] } }, expired: { ...scope, status: 'EXPIRED' }, discarded: { ...scope, status: { [Op.notIn]: [...ACTIVE_OPPORTUNITY_STATUSES, 'EXECUTED', 'EXPIRED'] } }, all: scope };
  if (!conditions[filter]) throw Object.assign(Error('Filtro de decisiones inválido.'), { code: 'INVALID_DECISION_FILTER', status: 400 });
  const result = { ...conditions[filter] };
  for (const key of ['symbol', 'strategy']) if (query[key]) result[key] = String(query[key]).slice(0, 80);
  return result;
}
async function opportunitiesCounts(bot) {
  // Read-only product projection. Group in SQL instead of loading history.
  const groups = await db.Opportunity.findAll({
    attributes: ['status', [fn('COUNT', col('id')), 'total']],
    where: queryWhere(bot, { status: 'all' }), group: ['status'], raw: true,
  });
  const counts = { active: 0, executed: 0, notExecuted: 0 };
  for (const group of groups) {
    const key = isActiveOpportunity(group) ? 'active' : group.status === 'EXECUTED' ? 'executed' : 'notExecuted';
    counts[key] += Number(group.total);
  }
  return { ...counts, mode: bot.mode, settlementAsset: bot.settlementAsset, capturedAt: new Date().toISOString() };
}
async function orderedOpportunities(where,pagination={}) {
  // MySQL filesort must never carry historical JSON documents of several MB.
  const ids=await db.Opportunity.findAll({attributes:['id'],where,order:[['detectedAt','DESC'],['id','DESC']],raw:true,...pagination});
  if(!ids.length)return [];
  const records=await db.Opportunity.findAll({where:{...where,id:ids.map(r=>r.id)}}),byId=new Map(records.map(r=>[String(r.id),r]));
  return ids.map(r=>byId.get(String(r.id))).filter(Boolean);
}
async function activeDecisions(bot, query = {}) {
  const records = await orderedOpportunities(queryWhere(bot, { ...query, status: 'active' }));
  const rows = records.map(item => summary(item.toJSON ? item.toJSON() : item));
  return { rows, total: rows.length, status: 'active', capturedAt: new Date().toISOString() };
}
async function opportunitiesPage(bot, query = {}) {
  const page = Math.max(1, Math.trunc(Number(query.page) || 1)), pageSize = Math.min(100, Math.max(1, Math.trunc(Number(query.pageSize) || 20))), where = queryWhere(bot, query);
  if (!query.status || query.status === 'active') {
    const active = await activeDecisions(bot, query);
    return { ...active, rows: active.rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, pages: Math.max(1, Math.ceil(active.total / pageSize)), mode: bot.mode, settlementAsset: bot.settlementAsset };
  }
  const total = await db.Opportunity.count({ where });
  const records = await orderedOpportunities(where,{limit:pageSize,offset:(page-1)*pageSize});
  return { rows: records.map(item => summary(item.toJSON ? item.toJSON() : item)), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), status: query.status || 'active', mode: bot.mode, settlementAsset: bot.settlementAsset };
}
async function opportunityDetail(bot, id) {
  const item = await db.Opportunity.findOne({ where: { id, mode: bot.mode, settlementAsset: bot.settlementAsset } });
  if (!item) throw Object.assign(Error('Oportunidad no encontrada.'), { code: 'NOT_FOUND', status: 404 });
  const op = item.toJSON ? item.toJSON() : item;
  const decisions = (await db.Decision.findAll({ where: { opportunityId: op.id, mode: bot.mode, settlementAsset: bot.settlementAsset }, order: [['id', 'ASC']] })).map(item => item.toJSON ? item.toJSON() : item);
  const ids = new Set([op.features?.meanReversionEvidence?.candidateId, ...(op.decisionHistory?.lifecycle || []).map(event => event.evidence?.meanReversion?.candidateId)].filter(Boolean));
  const events = ids.size ? await db.Event.findAll({ where: { mode: bot.mode, [Op.or]: [...ids].map(id => sqlWhere(json('metadata.candidateId'), id)) }, order: [['id', 'ASC']], limit: 1000 }) : [];
  return detail(op, decisions, events.map(item => item.toJSON ? item.toJSON() : item));
}
module.exports = { summary, detail, stage, checklist, queryWhere, activeDecisions, opportunitiesCounts, opportunitiesPage, opportunityDetail };
