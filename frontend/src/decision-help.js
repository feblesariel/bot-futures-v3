export const decisionHelp = {
  score: 'Puntuación interna de calidad. Combina las condiciones del mercado y del setup, costos, correlación y ajustes históricos. No es probabilidad de ganar.',
  regime: 'Clasificación del mercado utilizada para determinar qué estrategias son elegibles.',
  confidence: 'Grado de acuerdo de las reglas que clasifican el régimen. No representa probabilidad de éxito.',
  setup: 'Calidad de las condiciones específicas de la estrategia.',
  structure: 'Evidencia de estructura de precios utilizada por la estrategia.',
  momentum: 'Fuerza y dirección del movimiento reciente utilizada por la estrategia.',
  recovery: 'Recuperación requerida por el setup después del movimiento previo. En RSI se mide en puntos RSI.',
  volume: 'Actividad relativa del mercado comparada con su referencia reciente. El pace considera el tiempo transcurrido de la vela.',
  liquidity: 'Capacidad aproximada de absorber órdenes, estimada con volumen y top-of-book disponibles.',
  volatility: 'Magnitud del movimiento reciente en relación con el precio y su referencia.',
  rewardRisk: 'Relación entre beneficio potencial y pérdida planificada hasta el stop.',
  spread: 'Diferencia entre mejor precio comprador y vendedor. Un spread menor reduce fricción.',
  funding: 'Costo o ingreso proyectado de mantener Futures según dirección y horizonte.',
  correlation: 'Similitud con posiciones actuales. Puede penalizar score o limitar riesgo para evitar concentración.',
  historicalAdjustment: 'Ajuste limitado de Learning basado en resultados propios cuando existe muestra suficiente.',
  risk: 'Pérdida planificada hasta el stop que el portafolio autoriza para esta oportunidad.',
  capital: 'Capacidad disponible después de reservas y restricciones para abrir la posición.',
  cooldown: 'Tiempo durante el cual no se permite una nueva entrada en ese contrato.',
  confirmation: 'Condiciones que deben permanecer válidas durante el tiempo requerido, o completar el modo de confirmación configurado.',
  revalidation: 'Comprobación del setup con datos actuales antes de enviar una orden.',
  freshness: 'Los datos necesarios deben estar actualizados para permitir una evaluación segura.',
  ttl: 'Tiempo permitido para evaluar una Opportunity. Su vencimiento es distinto de la validez del candidato RSI.',
  rsi: 'Indicador de momentum entre 0 y 100. Un extremo arma un candidato; no autoriza por sí solo una entrada.',
  trail: 'Recuperación RSI requerida desde el extremo observado. Dynamic RSI puede cambiarla según ese extremo.',
  maxPositions: 'Cantidad máxima de posiciones propias simultáneas autorizada por la política.',
  ema: 'Promedio móvil exponencial. La distancia se compara con ATR para expresar proximidad en unidades de movimiento reciente.',
  atr: 'Rango verdadero medio: una medida de amplitud del movimiento. La expansión compara ATR actual con su referencia.',
  compression: 'Medida de compresión del rango utilizada por el setup de ruptura.',
  extension: 'Distancia desde el nivel roto, expresada en ATR. Limita cuánto puede alejarse el precio antes de entrar.',
  candle: 'Proporción del cuerpo y ubicación del cierre dentro del rango de la vela utilizadas para evaluar una ruptura.',
  candleMomentum: 'Calidad de la vela y dirección del momentum. El filtro requiere que ambas condiciones sean compatibles con la ruptura.',
};
export const decisionTabs = [['active', 'En evaluación'], ['executed', 'Ejecutadas'], ['notExecuted', 'No ejecutadas']];
export function decisionTabCounts(dashboard, counts) {
  // Active is exactly the command center snapshot, never another poll's count.
  return { active: dashboard.activeDecisions?.total ?? null, executed: counts?.executed ?? null, notExecuted: counts?.notExecuted ?? null };
}
export function decisionsDataset(dashboard, filter = 'active', historical = null, page = 1, pageSize = 20) {
  if (filter !== 'active') return historical || { rows: [], total: 0, page, pages: 1 };
  const active = dashboard.activeDecisions || { rows: [], total: 0 };
  return { ...active, rows: active.rows.slice((page - 1) * pageSize, page * pageSize), page, pages: Math.max(1, Math.ceil(active.total / pageSize)) };
}
export function historyRequest(filter, page) {
  return filter === 'active' ? null : { url: '/decision-opportunities', params: { status: filter, page, pageSize: 20 } };
}
export function decisionPageAfterRefresh(filter, page, pages) {
  // An unloaded historical page has no known page count. Only the shared
  // active dataset can safely shrink a page without another backend response.
  return filter === 'active' && page > pages ? pages : page;
}
