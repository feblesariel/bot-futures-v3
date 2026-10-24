const db = require('../models');
const { Op, where: sqlWhere, json } = require('sequelize');
const { activeOpportunityWhere, isActiveOpportunity, ACTIVE_OPPORTUNITY_STATUSES } = require('./opportunity-lifecycle');
const {lifecycleEvents}=require('./opportunity-time');
const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const strategyNames = { MEAN_REVERSION: 'Reversión a la media', TREND_PULLBACK: 'Pullback de tendencia', BREAKOUT: 'Ruptura', PAPER_TEST: 'Prueba PAPER' };
const titles = { OPPORTUNITY_CREATED: 'Oportunidad creada', CONFIRMATION_STARTED: 'Confirmación iniciada', CONFIRMATION_CONFIRMED: 'Confirmación conseguida', CONFIRMATION_RESET: 'Confirmación perdida', SCORE_CALCULATED: 'Score calculado', SCORE_APPROVED: 'Score aprobado', RISK_APPROVED: 'Riesgo de cartera aprobado', REVALIDATION_APPROVED: 'Revalidación aprobada', OPPORTUNITY_EXPIRED: 'Oportunidad expirada', OPPORTUNITY_INVALIDATED: 'Oportunidad invalidada', OPPORTUNITY_REJECTED: 'Oportunidad descartada', OPPORTUNITY_EXECUTED: 'Entrada ejecutada', RSI_EXTREME_ARMED: 'Candidato RSI detectado', RSI_TRAIL_CHANGED: 'Trail RSI actualizado', RSI_SIGNAL_TRIGGERED: 'Recuperación RSI completada', RSI_EXTREME_EXPIRED: 'Candidato RSI expirado' };
Object.assign(titles,{STRATEGY_VIABILITY_APPROVED:'Viabilidad estratégica aprobada',ECONOMICS_APPROVED:'Economics aprobados',EXECUTION_APPROVED:'Ejecución habilitada'});
const resultNames = { REJECTED_LOW_SCORE: 'Puntuación insuficiente', REJECTED_SETUP_NO_LONGER_VALID: 'Confirmación perdida', INVALIDATED: 'Señal invalidada', REJECTED_SPREAD: 'Diferencia de compra y venta fuera de límite', REJECTED_FUNDING: 'Tasa de financiación fuera de límite', COOLDOWN: 'Contrato en período de espera', REJECTED_STALE: 'Datos de mercado desactualizados', REJECTED_REGIME: 'Régimen incompatible', REJECTED_CAPITAL: 'Capital insuficiente', REJECTED_CORRELATION: 'Correlación fuera de límite', REJECTED_MAX_POSITIONS: 'Máximo de posiciones', REJECTED_EXECUTION_LIQUIDITY: 'Liquidez insuficiente para la orden', REJECTED_EXECUTION: 'Incidencia durante la ejecución', EXECUTED: 'Ejecutada', EXPIRED: 'Expirada', DETECTED: 'En evaluación', CONFIRMING: 'Confirmando', READY: 'Lista', WATCHING: 'En seguimiento', SCORE_BELOW_THRESHOLD: 'En evaluación' };
function presentationText(value) {
  return String(value || '').replace(/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/g, code => resultNames[code] || 'condición de seguridad')
    .replace(/Volume pace/gi, 'El ritmo de volumen era')
    .replace(/volume pace/gi, 'ritmo de volumen').replace(/\bRecovery\b/gi, 'Recuperación')
    .replace(/\bMomentum\b/gi, 'impulso').replace(/\bSetup\b/gi, 'señal')
    .replace(/\bCooldown\b/gi, 'período de espera').replace(/\bPullback\b/gi, 'retroceso')
    .replace(/\bHigher Low\b/gi, 'mínimo ascendente').replace(/\bLower High\b/gi, 'máximo descendente')
    .replace(/\bFallback\b/gi, 'alternativa').replace(/\bpolicy\b/gi, 'configuración')
    .replace(/\bScore\b/gi, 'puntuación').replace(/\btrail\b/gi, 'umbral de retroceso');
}
function reasonItems(value) {
  return [...new Set(String(value || '').split(';').map(item => presentationText(item)
    .replace(/^Confirmación perdida:\s*/i, '')
    .replace(/Recuperación (?:del? |de )?impulso no vigente/gi, 'La recuperación del impulso dejó de ser válida')
    .replace(/El ritmo de volumen era insuficiente o todavía no (?:era )?fiable/gi, 'El ritmo de volumen fue insuficiente o todavía no era fiable')
    .trim().replace(/[.\s]+$/, '')).filter(Boolean))].map(item => item.charAt(0).toUpperCase() + item.slice(1) + '.');
}
Object.assign(titles, { TREND_DETECTED: 'Tendencia detectada', EMA_APPROACH: 'Acercamiento a EMA', PULLBACK_OBSERVED: 'Corrección observada', MOMENTUM_RECOVERED: 'Recovery de momentum', BREAKOUT_DETECTED: 'Ruptura detectada', RSI_CANDIDATE_RESET: 'Candidato RSI reseteado' });
titles.EVALUATION_STARTED = 'Evaluación final iniciada';
Object.assign(titles, { SCORE_RECALCULATED: 'Score recalculado', SCORE_BELOW_THRESHOLD: 'Score insuficiente: continúa en evaluación', POST_TERMINAL_EVIDENCE: 'Evidencia posterior al resultado' });
Object.assign(resultNames, { REJECTED_INSUFFICIENT_CAPITAL: 'Capital insuficiente', REJECTED_RISK: 'Riesgo bloqueado', REJECTED_RISK_BUDGET: 'Presupuesto de riesgo insuficiente', REJECTED_DIRECTIONAL_RISK: 'Límite de riesgo por dirección', REJECTED_STRATEGY_RISK: 'Límite de riesgo por estrategia', REJECTED_SYMBOL_CONCENTRATION: 'Concentración por contrato', REJECTED_INSUFFICIENT_MEANINGFUL_RISK: 'Riesgo autorizado insuficiente', REJECTED_LOW_RR: 'R:R insuficiente', REJECTED_LIQUIDATION_SAFETY: 'Margen de seguridad de liquidación insuficiente', REJECTED_EXTERNAL_POSITION_CONFLICT: 'Conflicto con posición externa', REJECTED_EXCHANGE_FILTER: 'Restricción del contrato', REJECTED_POST_FILL_RISK: 'Incidencia de riesgo después del fill' });
Object.assign(resultNames, {
  PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE:'Falta contexto estructural actualizado para validar el objetivo',
  PULLBACK_OBJECTIVE_REFERENCE_INVALID:'La referencia estructural del objetivo no es válida',
  PULLBACK_OBJECTIVE_REFERENCE_LOST:'La referencia estructural del objetivo dejó de estar vigente',
  PULLBACK_PRIOR_EXTREME_CORROBORATED:'El extremo previo constituye una zona estructural que impide el recorrido',
  PULLBACK_CONTINUATION_OBSTRUCTED:'Una zona estructural intermedia impide el recorrido hacia el objetivo',
  PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED:'El parcial y su protección no pueden completarse antes del extremo previo',
  PULLBACK_STRUCTURE_FEATURES_INCOMPLETE:'Features estructurales 15m incompletas',
  PRIMARY_DIRECTION_INVALID:'Dirección principal 1h insuficiente',HTF_STRONGLY_OPPOSED:'Oposición fuerte de 4h',CONTEXT_FEATURES_INCOMPLETE:'Contexto direccional incompleto',
  PULLBACK_LOCAL_MOMENTUM_CONTRARY:'Pendiente 15m claramente contraria',PULLBACK_STRUCTURE_CONTRARY:'Estructura 15m exclusivamente contraria',
  PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED: 'El impulso de 15m todavía no acompaña la tendencia',
  PULLBACK_STRUCTURE_AMBIGUOUS: 'La estructura de 15m es contradictoria',
  NET_RISK_REWARD_INSUFFICIENT: 'Beneficio neto insuficiente después de costos',
  ECONOMIC_COST_EVIDENCE_INVALID: 'No se pudieron validar los costos de entrada',
  ECONOMIC_TARGET_ALREADY_REACHED: 'El precio de entrada alcanzó o atravesó el objetivo',
  ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL: 'El objetivo final no supera el parcial requerido',
  ECONOMIC_EXIT_PLAN_INVALID: 'Plan de salidas inválido',
  ECONOMIC_GEOMETRY_INVALID: 'Geometría económica inválida',
  PULLBACK_LOCAL_STRUCTURE_BREACHED: 'La recuperación perdió el mínimo o máximo correctivo intermedio',
  ECONOMIC_PARTIAL_QUANTITY_INVALID: 'Cantidad parcial o remanente fuera de los límites del contrato',
  REJECTED_ENTRY_GUARD: 'Entrada no autorizada',
  REJECTED_ENTRY_NO_FILL: 'Orden sin ejecución',
  REJECTED_PRE_ORDER_RISK: 'Plan de riesgo invalidado',
  REJECTED_EXPOSURE: 'Límite de exposición',
  REJECTED_POST_FILL_RISK: 'Incidencia de riesgo después de la ejecución',
});
Object.assign(resultNames,{
  SCALP_GEOMETRY_INVALID:'R:R bruto insuficiente o invalidación atravesada',
  SCALP_STOP_BELOW_FINANCIAL_MINIMUM:'Stop técnico por debajo del mínimo financiero de 0,1%; el nivel no se ajusta',
  SCALP_SETUP_IDENTITY_CHANGED:'La identidad del setup cambió',
  SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON:'Distancia del stop fuera del intervalo local',
  SCALP_RECOVERY_OR_EXTENSION_INVALID:'Recuperación o distancia a EMA no vigente',
  SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID:'Extensión o expansión de ruptura fuera del límite',
  SCALP_PULLBACK_NOT_MATURE:'Corrección insuficiente o recuperación demasiado breve',
  ENTRY_PLAN_NO_FEASIBLE_WINDOW:'La estructura no deja una entrada económica admisible',
  ENTRY_PLAN_STRUCTURAL_ANCHOR_MISSING:'Falta una invalidación técnica de la compresión',
  ENTRY_WINDOW_EMPTY:'Sin precio admisible con los niveles originales y costos actuales',
  ENTRY_WINDOW_NET_INSUFFICIENT:'Precio fuera del intervalo neto después de costos y reserva',
  ENTRY_WINDOW_TRIGGER_OUTSIDE:'El trigger 1m queda fuera del intervalo admisible',
  ENTRY_WINDOW_INPUT_INVALID:'No se pudo calcular un intervalo de entrada válido',
  ENTRY_WINDOW_COST_CONTEXT_MISSING:'Faltan datos para estimar costos de entrada',
  SCALP_LOCAL_STRUCTURE_MISSING:'Falta estructura local favorable',
  SCALP_PRIOR_IMPULSE_MISSING:'Falta un impulso local previo suficiente',
  SCALP_PARTICIPATION_INSUFFICIENT:'Participación insuficiente o todavía no fiable',
  SCALP_TARGET_TOO_DISTANT:'Target demasiado distante para el horizonte local',
  SCALP_CONTEXT_INCOMPLETE:'Datos locales incompletos',SCALP_CONTEXT_STALE:'Datos locales desactualizados',
  SCALP_CLOSED_LOCAL_WINDOW_STALE:'Ventana de cierres locales desactualizada',SCALP_REGIME_CHANGED:'Cambió el régimen local',
  SCALP_LOCAL_TREND_REQUIRED:'Falta una tendencia local operable',SCALP_LOCAL_DIRECTION_INVALID:'Dirección local incompatible',
  SCALP_RECOVERY_EXPIRED:'Recuperación local vencida',SCALP_RANGE_CONTEXT_INVALID:'Contexto de reversión incompatible o vencido',
  SCALP_RANGE_EXTREME_LOST:'El precio dejó la zona extrema del rango',SCALP_COMPRESSION_CHANGED:'Cambió el rango o su compresión',
  MR_EXTREME_BREACHED_LOCAL_ANCHOR:'El extremo RSI atravesó la invalidación local',MR_RANGE_CHANGED:'Cambió el rango congelado',
  SCALP_MICRO_QUALITY_OR_AGE:'Calidad o vigencia de la confirmación 1m insuficiente',
});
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
  const localCode=String(reason||'').match(/\b(?:SCALP_[A-Z0-9_]+|MR_EXTREME_BREACHED_LOCAL_ANCHOR|MR_RANGE_CHANGED)\b/)?.[0];
  const confirmationLost = /confirmación vigente desapareció|Confirmación perdida/i.test(reason || '');
  const below = isActiveOpportunity(op) && op.decisionHistory?.lastEvaluation?.code === 'SCORE_BELOW_THRESHOLD' && observedScore(op) != null && number(evaluationPolicy(op)?.minScore) != null && observedScore(op) < number(evaluationPolicy(op)?.minScore);
  return { id: op.id, opportunityId: op.id, decisionId: decisions.at(-1)?.id || null, symbol: op.symbol, mode: op.mode, settlementAsset: op.settlementAsset, strategy: op.strategy, strategyName: strategyNames[op.strategy] || op.strategy, direction: op.direction,
    accountingGeneration: Number(op.decisionHistory?.accountingPeriod?.generation || 1),
    status: op.status, statusLabel: below ? 'En evaluación' : resultNames[op.status] || (isActiveOpportunity(op) ? 'En evaluación' : 'Descartada'), stage: stage(op), active: isActiveOpportunity(op), detectedAt: op.detectedAt, finalizedAt: isActiveOpportunity(op) ? null : op.finalizedAt, validUntil: op.validUntil, positionId: op.positionId,
    score: observedScore(op), scoreMin: number(evaluationPolicy(op)?.minScore),
    // Same immutable terminal evidence for the row and the detail. Text is
    // translated by the shared frontend presenter, never by a stale status alias.
    economics:require('./opportunity-economics').project(op),
    allocation:op.portfolio?.plan?{plan:op.portfolio.plan}:null,
    technical:{code:op.decisionHistory?.terminal?.code||op.status,reasons:reason,
      effectiveCode:op.decisionHistory?.terminal?.rejectionEvidence?.reason||null},
    humanReason: isActiveOpportunity(op) ? below ? 'Score insuficiente · continúa en evaluación' : 'En evaluación' : resultNames[localCode] || (confirmationLost ? 'Confirmación perdida' : op.status === 'EXPIRED' && reason?.includes('no consiguió confirmación') ? 'No confirmó a tiempo' : resultNames[op.status] || reason || 'No disponible'),
  };
}
function checklist(op, timeline) {
  const relevant = lifecycleEvents(op,timeline);
  const passed = new Set(relevant.flatMap(event => event.checks || [])), failed = new Map();
  for (const event of relevant) {
    if (event.type === 'CONFIRMATION_RESET') {
      failed.set('confirmation', event.reason || 'La confirmación se perdió.');
      for (const failure of event.evidence?.failures || []) {
        const key = { RSI_RECOVERY_LOST: 'recovery', VOLUME_CONDITION_LOST: 'volume', MOMENTUM_LOST: 'momentum', STRUCTURE_LOST: 'structure', PRICE_RECOVERY_LOST: 'recovery' }[failure.code] || (failure.code.includes('REGIME') ? 'regime' : null);
        if (key) failed.set(key, failure.reason);
      }
    }
    // A later successful confirmation supersedes an earlier reset in the
    // checklist; the complete sequence remains in the timeline.
    for (const key of event.checks || []) failed.delete(key);
  }
  const terminalKey = { REJECTED_LOW_SCORE: 'score', REJECTED_SETUP_NO_LONGER_VALID: 'revalidation', REJECTED_SPREAD: 'spread', REJECTED_FUNDING: 'funding', REJECTED_STALE: 'freshness', COOLDOWN: 'cooldown' }[op.status];
  if (terminalKey) failed.set(terminalKey, terminalReason(op) || resultNames[op.status]);
  const economicFailure=/^(?:ECONOMIC_|NET_RISK_REWARD_INSUFFICIENT$|REJECTED_LOW_RR$)/.test(op.status);
  if(!isActiveOpportunity(op)&&economicFailure)failed.set('economics',terminalReason(op)||resultNames[op.status]);
  if (isActiveOpportunity(op) && op.decisionHistory?.lastEvaluation?.code === 'SCORE_BELOW_THRESHOLD' && observedScore(op) < number(evaluationPolicy(op)?.minScore)) failed.set('score', 'Score insuficiente; la oportunidad continúa en evaluación.');
  if (!isActiveOpportunity(op) && !economicFailure && op.portfolio?.plan?.accepted === false) failed.set('risk', op.portfolio.plan.detail || op.portfolio.plan.reason);
  const riskKey = { REJECTED_INSUFFICIENT_CAPITAL: 'capital', REJECTED_CORRELATION: 'correlation', REJECTED_MAX_POSITIONS: 'maxPositions' }[op.status];
  if (riskKey) failed.set(riskKey, terminalReason(op) || resultNames[op.status]);
  if (op.status === 'INVALIDATED' && op.decisionHistory?.terminal?.code === 'INVALIDATED') failed.set('revalidation', terminalReason(op));
  const labels = { strategyViability:'Viabilidad estratégica',economics:'Economics con cantidad final',execution:'Controles de ejecución',regime: 'Régimen compatible', setup: 'Setup', recovery: op.strategy === 'BREAKOUT' ? 'Ruptura vigente' : 'Recovery', momentum: 'Momentum', volume: 'Volumen', structure: 'Estructura', candleMomentum: 'Vela / momentum', confirmation: 'Confirmación CLOSED 1m', score: 'Score mínimo', cooldown: 'Cooldown', freshness: 'Datos frescos', spread: 'Spread', funding: 'Funding', risk: 'Riesgo autorizado', capital: 'Capital', correlation: 'Correlación', maxPositions: 'Máximo de posiciones', revalidation: 'Revalidación' };
  return Object.entries(labels).map(([key, label]) => ({ key, label, state: failed.has(key) ? 'FAIL' : passed.has(key) ? 'PASS' : 'NOT_EVALUATED', reason: failed.get(key) || (passed.has(key) ? 'Evaluación aprobada y persistida.' : 'No evaluado / sin evidencia persistida.'),
    ...(key === 'score' ? { value: observedScore(op), threshold: number(evaluationPolicy(op)?.minScore) } : {}) }));
}
function detail(op, decisions = [], candidateEvents = []) {
  const data = summary(op, decisions), history = op.decisionHistory || {}, stored = history.lifecycle || [];
  let timeline = stored.map(event => ({ ...event, title: titles[event.type] || event.type }));
  for (const event of candidateEvents) {
    const candidates = [op.features?.meanReversionEvidence, ...stored.map(item => item.evidence?.meanReversion)].filter(Boolean);
    const candidate = candidates.find(item => item.candidateId === event.metadata?.candidateId);
    const timestamp = event.type === 'RSI_EXTREME_ARMED' ? event.metadata?.enteredAt || candidate?.at : event.type === 'RSI_EXTREME_EXPIRED' ? event.metadata?.expiredAt : null;
    timeline.push({ key: `event:${event.id}`, type: event.type, at: event.metadata?.at || (timestamp ? new Date(timestamp).toISOString() : event.createdAt), title: titles[event.type] || event.type, reason: event.metadata?.reason, evidence: event.metadata || {} });
  }
  timeline.sort((a, b) => new Date(a.at) - new Date(b.at));
  const reason = terminalReason(op, decisions);
  const observedEvent=lifecycleEvents(op,stored).filter(event=>event.evidence?.viabilityEvidence)
    .reduce((latest,event)=>!latest||Number(event.evidence.viabilityEvidence.at)>Number(latest.evidence.viabilityEvidence.at)?event:latest,null);
  const failedObservation=observedEvent?.evidence.viabilityEvidence;
  const rejectionObserved=observedEvent?.type==='CONFIRMATION_RESET'||observedEvent?.evidence.viabilityEvidenceSource==='REJECTION_OBSERVATION'||Boolean(failedObservation?.rejectionEvidence);
  data.conclusion = op.status === 'EXECUTED' ? 'La entrada se ejecutó y la oportunidad fue entregada a la gestión de la posición.'
    : data.active ? 'Futuros continúa evaluando esta oportunidad.'
    : op.status === 'EXPIRED' ? 'La oportunidad expiró sin abrir una posición.'
    : op.status === 'REJECTED_EXECUTION' || /UNCERTAIN|FILL_UNKNOWN|POST_FILL/.test(op.status)
      ? 'Se registró una incidencia durante la ejecución. Revisá la evidencia técnica antes de continuar.'
      : 'No se abrió una posición porque la señal no cumplió todos los controles de entrada.';
  const policy = evaluationPolicy(op);
  const evaluatedAllocation = op.portfolio?.plan && (!isActiveOpportunity(op) || !history.activeInstance || stored.some(event => event.instance === history.activeInstance && event.type === 'RISK_APPROVED'));
  if (op.status === 'REJECTED_SETUP_NO_LONGER_VALID') data.conclusion = 'No se abrió una posición porque la señal dejó de cumplir sus condiciones de confirmación.';
  data.conclusion = presentationText(data.conclusion);
  data.reasonItems = reasonItems(reason || (data.active ? data.humanReason.startsWith('Score insuficiente')
    ? 'La puntuación no alcanzó el mínimo requerido' : '' : resultNames[op.status]));
  data.reasonDetail = data.reasonItems.join(' ');
  return { ...data, humanReason: presentationText(data.humanReason), strategyName: presentationText(data.strategyName),
    timeline: timeline.map(event => ({ ...event, title: presentationText(event.title), reason: presentationText(event.reason) })),
    checklist: checklist(op, timeline).map(item => ({ ...item, label: presentationText(item.label), reason: presentationText(item.reason) })), scoreBreakdown: data.score == null ? {} : op.scoreBreakdown || {}, policyValues: policy,
    economics: require('./opportunity-economics').project(op),
    tradePlan: { entry: op.entryReference, stop: op.stopPrice, target: op.targetPrice, rewardRisk: op.expectedRR, ...(evaluatedAllocation ? op.portfolio.plan : {}), riskPct: evaluatedAllocation ? op.portfolio.plan?.riskPct ?? op.portfolio.plan?.sizing?.effectiveRiskPct ?? op.portfolio.sizing?.effectiveRiskPct : null },
    setupExplanation: (Array.isArray(op.reasons) ? op.reasons : op.reasons?.items || []).filter(x => typeof x === "string").map(presentationText),
    regime: { name: op.regime || null, confidence: number(op.features?.regimeEvidence?.quality ?? op.regimeConfidence), heuristic: true }, allocation: evaluatedAllocation ? op.portfolio : null,
    tickSize: op.features?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize || null,
    participation: number(op.features?.['5m']?.volumePaceNormalized),
    technical: { ...data.technical, code: history.terminal?.code || op.status, opportunityKey: op.opportunityKey, decisionIds: decisions.map(item => item.id), reasons: reason, candidateId: op.features?.meanReversionEvidence?.candidateId || null,viabilityEvidence:failedObservation||op.features?.viabilityEvidence||null,viabilityEvidenceSource:rejectionObserved?'REJECTION_OBSERVATION':'LAST_AVAILABLE_SNAPSHOT',economicViability:op.features?.economicViability||null },
    missingEvidence: [...(stored.length ? [] : ['El historial anterior no registra todos los motivos de reset ni cada transición. No disponible la evidencia que no se persistió.']),...(!data.active&&/SCALP_/.test(reason||'')&&!rejectionObserved?['No se persistieron los valores exactos del descarte. La evidencia disponible corresponde a la última observación guardada.']:[])] };
}
function queryWhere(bot, query = {}) {
  const filter = query.status || 'active', scope = { mode: bot.mode, settlementAsset: bot.settlementAsset };
  const conditions = { active: activeOpportunityWhere(bot), executed: { ...scope, status: 'EXECUTED' }, notExecuted: { ...scope, status: { [Op.notIn]: [...ACTIVE_OPPORTUNITY_STATUSES, 'EXECUTED'] } }, expired: { ...scope, status: 'EXPIRED' }, discarded: { ...scope, status: { [Op.notIn]: [...ACTIVE_OPPORTUNITY_STATUSES, 'EXECUTED', 'EXPIRED'] } }, all: scope };
  if (!conditions[filter]) throw Object.assign(Error('Filtro de decisiones inválido.'), { code: 'INVALID_DECISION_FILTER', status: 400 });
  const result = { ...conditions[filter], ...require('./measurement').measurementWhere(bot, 'Opportunity', query.measurement === 'all') };
  for (const key of ['symbol', 'strategy']) if (query[key]) result[key] = String(query[key]).slice(0, 80);
  return result;
}
async function opportunitiesCounts(bot) {
  bot = await require('./measurement').measurementContext(bot);
  const funnel = require('./opportunity-funnel');
  const episodes = await db.Opportunity.findAll({attributes:funnel.projection(require('sequelize').literal),where:queryWhere(bot,{status:'all'}),raw:true});
  const counts = { active: 0, executed: 0, notExecuted: 0 };
  for (const episode of episodes) counts[isActiveOpportunity(episode)?'active':episode.status==='EXECUTED'?'executed':'notExecuted']++;
  return { ...counts, funnel:funnel.aggregate(episodes), mode: bot.mode, settlementAsset: bot.settlementAsset, capturedAt: new Date().toISOString() };
}
async function orderedOpportunities(where,pagination={}) {
  // Active lists were already unpaginated. Sort their scalar projection in JS:
  // even SELECT id can filesort JSON read only by a generation predicate.
  const active=pagination.limit==null&&pagination.offset==null;
  const ids=await db.Opportunity.findAll(active?{attributes:['id','detectedAt'],where,raw:true}:{attributes:['id'],where,order:[['detectedAt','DESC'],['id','DESC']],raw:true,...pagination});
  if(active)ids.sort((a,b)=>new Date(b.detectedAt)-new Date(a.detectedAt)||Number(b.id)-Number(a.id));
  if(!ids.length)return [];
  const records=await db.Opportunity.findAll({where:{...where,id:ids.map(r=>r.id)}}),byId=new Map(records.map(r=>[String(r.id),r]));
  return ids.map(r=>byId.get(String(r.id))).filter(Boolean);
}
async function activeDecisions(bot, query = {}) {
  bot = await require('./measurement').measurementContext(bot);
  const records = await orderedOpportunities(queryWhere(bot, { ...query, status: 'active' }));
  const rows = records.map(item => summary(item.toJSON ? item.toJSON() : item));
  return { rows, total: rows.length, status: 'active', capturedAt: new Date().toISOString() };
}
async function opportunitiesPage(bot, query = {}) {
  bot = await require('./measurement').measurementContext(bot);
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
  const result = detail(op, decisions, events.map(item => item.toJSON ? item.toJSON() : item));
  if(op.positionId) { const p=await db.Position.findOne({where:{id:op.positionId,mode:bot.mode,settlementAsset:bot.settlementAsset}}); if(p) {result.economics=require('./opportunity-economics').project(op,p);const initial=p.thesis?.initialExecution||{};result.tradePlan={entry:initial.entryPrice??p.entryPrice,stop:p.stopPrice,target:p.targetPrice,quantity:initial.quantity??p.quantity,notional:initial.notional??(p.status==='CLOSED'?null:p.notional),margin:initial.margin??(p.status==='CLOSED'?null:p.margin),leverage:initial.leverage??p.leverage,riskUsd:p.initialRiskUsd,riskPct:p.thesis?.postFillRisk?.actualRiskPct ?? p.thesis?.allocation?.sizing?.effectiveRiskPct,rewardRisk:p.entryPrice && p.stopPrice ? Math.abs(Number(p.targetPrice)-Number(p.entryPrice))/Math.abs(Number(p.entryPrice)-Number(p.stopPrice)) : null};} }
  result.economics.reasonText=resultNames[result.economics.reason]||resultNames[op.status]||null;
  return result;
}
module.exports = { summary, detail, stage, checklist, queryWhere, activeDecisions, opportunitiesCounts, opportunitiesPage, opportunityDetail, presentationText, resultNames, reasonItems };
