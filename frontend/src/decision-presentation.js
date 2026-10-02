import { formatScore, status } from './format';

// Read-only presentation of the API snapshot. Never evaluate strategy rules,
// reconstruct missing checks or rewrite the persisted lifecycle.
const terminalTypes = new Set(['OPPORTUNITY_REJECTED', 'OPPORTUNITY_EXPIRED', 'OPPORTUNITY_INVALIDATED', 'OPPORTUNITY_EXECUTED']);
const timestamp = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).getTime() : null;
export const terminalCode = item => item.technical?.code || item.status;
export function decisionState(item) {
  if (item.active) return item.stage === 'CONFIRMANDO' ? 'Confirmando' : 'En evaluación';
  return item.status === 'EXECUTED' ? 'Ejecutada' : item.status === 'EXPIRED' ? 'Expirada' : 'Descartada';
}
export const regimeName = value => ['TREND_UP', 'TREND_DOWN', 'RANGE', 'UNCERTAIN', 'HIGH_VOLATILITY', 'LOW_VOLATILITY', 'NORMAL_VOLATILITY'].includes(value) ? status(value) : 'Régimen registrado';
const causes = {
  REJECTED_LOW_SCORE: 'Score insuficiente', LOW_SCORE: 'Score insuficiente', REJECTED_STALE: 'Datos de mercado desactualizados',
  REJECTED_SPREAD: 'Spread fuera de límite', REJECTED_FUNDING: 'Funding fuera de límite', REJECTED_REGIME: 'Régimen incompatible',
  REJECTED_MAX_POSITIONS: 'Máximo de posiciones alcanzado', REJECTED_CORRELATION: 'Correlación fuera de límite',
  REJECTED_INSUFFICIENT_CAPITAL: 'Capital insuficiente', REJECTED_CAPITAL: 'Capital insuficiente', REJECTED_RISK: 'Riesgo bloqueado',
  REJECTED_RISK_BUDGET: 'Presupuesto de riesgo insuficiente', REJECTED_DIRECTIONAL_RISK: 'Límite de riesgo por dirección',
  REJECTED_STRATEGY_RISK: 'Límite de riesgo por estrategia', REJECTED_SYMBOL_CONCENTRATION: 'Concentración por contrato',
  REJECTED_INSUFFICIENT_MEANINGFUL_RISK: 'Riesgo autorizado insuficiente', REJECTED_LOW_RR: 'Relación beneficio / riesgo insuficiente',
  REJECTED_LIQUIDATION_SAFETY: 'Margen de seguridad de liquidación insuficiente', REJECTED_EXCHANGE_FILTER: 'Restricción del contrato',
  REJECTED_EXTERNAL_POSITION_CONFLICT: 'Conflicto con una posición externa', COOLDOWN: 'Contrato en período de espera', RISK_LOCKED: 'Nuevas entradas bloqueadas por riesgo',
};
export function decisionCause(item) {
  const code = terminalCode(item), persisted = item.technical?.reasons;
  if (item.active) return item.humanReason?.startsWith('Score insuficiente') ? item.humanReason : 'El motor continúa evaluando esta oportunidad.';
  if (item.status === 'EXECUTED') return 'La oportunidad fue entregada a la gestión de la posición.';
  return causes[code] || persisted || item.humanReason || 'Motivo no disponible en este registro.';
}
export function decisionConclusion(item) {
  const code = terminalCode(item);
  if (item.active) return item.conclusion || decisionCause(item);
  if (['REJECTED_LOW_SCORE', 'LOW_SCORE'].includes(code) && item.score != null && item.scoreMin != null && Number(item.score) < Number(item.scoreMin))
    return `No se abrió una posición porque el score final fue ${formatScore(item.score)}, inferior al mínimo requerido de ${formatScore(item.scoreMin)}.`;
  // An execution incident does not prove the absence of a fill.
  if (/EXECUTION|UNCERTAIN|FILL_UNKNOWN|POST_FILL/.test(code || '')) return item.conclusion || 'Se registró una incidencia de ejecución. Consulte la posición vinculada.';
  if (item.active || ['EXECUTED', 'EXPIRED'].includes(item.status)) return item.conclusion || decisionCause(item);
  const cause = decisionCause(item);
  return /^(No se|La oportunidad|Confirmación|Revalidación)/i.test(cause) ? cause : `No se abrió una posición: ${cause.replace(/[.\s]+$/, '')}.`;
}
const isTerminal = event => terminalTypes.has(event.type) || /^(REJECTED_|EXPIRED$|INVALIDATED$|EXECUTED$|COOLDOWN$|RISK_LOCKED$)/.test(event.type || '');
export function primaryTerminal(item) {
  if (item.active) return null;
  const code = terminalCode(item), events = (item.timeline || []).filter(isTerminal);
  const finalized = timestamp(item.finalizedAt);
  const eligible = events.filter(event => finalized == null || timestamp(event.at) != null && timestamp(event.at) <= finalized);
  const matches = eligible.filter(event => event.code === code || event.type === code);
  const exact = matches.find(event => timestamp(event.at) != null && timestamp(event.at) === timestamp(item.finalizedAt));
  const reason = item.technical?.reasons;
  const selected = exact || matches.at(-1) || (reason ? eligible.find(event => event.reason === reason) : null);
  // The result/code/finalizedAt are authoritative API fields. Never pick an
  // unrelated later rejection merely because it is last in the timeline.
  return selected || { key: 'published-result', at: item.finalizedAt, code, type: item.status };
}
const milestoneTitles = {
  OPPORTUNITY_CREATED: 'Oportunidad creada', CONFIRMATION_CONFIRMED: 'Confirmación conseguida', CONFIRMATION_RESET: 'Confirmación perdida',
  SCORE_CALCULATED: 'Score calculado', SCORE_RECALCULATED: 'Score recalculado', REVALIDATION_APPROVED: 'Revalidación aprobada', RISK_APPROVED: 'Riesgo aprobado',
  BREAKOUT_DETECTED: 'Setup de ruptura detectado', RSI_SIGNAL_TRIGGERED: 'Recuperación RSI conseguida',
};
export function decisionMilestones(item) {
  const terminal = primaryTerminal(item), end = timestamp(terminal?.at);
  const events = [...(item.timeline || [])].sort((a, b) => (timestamp(a.at) || 0) - (timestamp(b.at) || 0));
  const result = [];
  for (const event of events) {
    if (isTerminal(event) || !milestoneTitles[event.type] || end != null && timestamp(event.at) > end) continue;
    // Routine repetitions of the same approval/score are one visible milestone;
    // the full original sequence remains in Información técnica.
    if (['SCORE_CALCULATED', 'SCORE_RECALCULATED', 'REVALIDATION_APPROVED', 'RISK_APPROVED'].includes(event.type) && events.some(other => other !== event && (other.type === event.type || ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(event.type) && ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(other.type)) && other.instance === event.instance && timestamp(other.at) > timestamp(event.at) && (end == null || timestamp(other.at) <= end))) continue;
    const score = ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(event.type) ? event.evidence?.score : null;
    const view = { ...event, title: milestoneTitles[event.type] + (score != null ? ` · ${formatScore(score)}` : '') };
    const previous = result.at(-1);
    if (previous?.type === view.type && previous?.code === view.code && previous?.instance === view.instance && previous?.title === view.title) result[result.length - 1] = view;
    else result.push(view);
  }
  if (terminal) result.push({ ...terminal, title: `${decisionState(item)} · ${decisionCause(item)}` });
  return result;
}
export function evaluationReasons(item) {
  const passed = new Set((item.checklist || []).filter(check => check.state === 'PASS').map(check => check.key));
  const regime = item.regime?.name;
  const trend = regime === 'TREND_DOWN' ? 'Tendencia bajista compatible' : regime === 'TREND_UP' ? 'Tendencia alcista compatible' : 'Régimen compatible';
  const rules = {
    TREND_PULLBACK: [['regime', trend], ['setup', 'Precio en zona válida de pullback'], ['structure', 'Estructura válida'], [passed.has('momentum') ? 'momentum' : 'recovery', 'Momentum de recuperación'], ['volume', 'Volumen compatible']],
    MEAN_REVERSION: [['regime', regime === 'RANGE' ? 'Mercado lateral' : 'Régimen compatible'], ['recovery', 'Recuperación RSI confirmada']],
    BREAKOUT: [['setup', 'Rango / compresión válidos'], ['recovery', 'Ruptura vigente'], ['volume', 'Volumen compatible'], ['atr', 'Expansión de volatilidad válida'], ['extension', 'Extensión válida']],
  }[item.strategy] || [];
  const reasons = rules.filter(([key]) => passed.has(key)).map(([key, label]) => ({ key, label }));
  if (item.strategy === 'MEAN_REVERSION' && (item.timeline || []).some(event => event.type === 'RSI_EXTREME_ARMED' || event.evidence?.meanReversion?.extremeRsi != null)) reasons.splice(passed.has('regime') ? 1 : 0, 0, { key: 'rsi', label: 'RSI extremo observado' });
  return reasons.slice(0, 5);
}
export function evaluationSeconds(item, now = Date.now()) {
  const start = timestamp(item.detectedAt), end = item.active ? now : timestamp(item.finalizedAt || primaryTerminal(item)?.at);
  return start != null && end != null && end >= start ? (end - start) / 1000 : null;
}
