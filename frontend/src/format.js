const missing = (value) =>
  value === null || value === undefined || value === "";
let settlementAsset = "USDT";
export const setMoneyAsset = (asset) => {
  if (["USDT", "USDC"].includes(asset)) settlementAsset = asset;
};
export const num = (value, max = 2, min = 0) =>
  !missing(value) && Number.isFinite(Number(value))
    ? new Intl.NumberFormat("es-AR", {
        maximumFractionDigits: max,
        minimumFractionDigits: min,
      }).format(Number(value))
    : "—";
export const opportunityScore = (opportunity, threshold = 100) =>
  missing(opportunity.score)
    ? opportunity.active === true ? "En evaluación" : "No calculada"
    : `${num(opportunity.score, 2, 2)} / ${num(threshold, 2)}`;
export const signedNumber = (value, suffix = "") =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${Number(value) > 0 ? "+" : Number(value) < 0 ? "−" : ""}${num(Math.abs(Number(value)), 2, 2)}${suffix}`
    : "—";
// Presentation return on the measurement's canonical initial capital. Missing
// amounts/bases are not zero; never derive this from formatted money strings.
export const measurementReturnPct = (result, initialEquity) => {
  const numeric = value => (typeof value === "number" || typeof value === "string" && value.trim() !== "") && Number.isFinite(Number(value));
  if (!numeric(result) || !numeric(initialEquity) || Number(initialEquity) <= 0) return null;
  const value = Number(result) / Number(initialEquity) * 100;
  return Number.isFinite(value) ? value : null;
};
export const money = (value, asset = settlementAsset) =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${num(value, 2, 2)} ${asset}`
    : "—";
// Display rounding only: accounting supplies both drawdown amounts and percent.
// Suppress a minus on amounts that display as zero; invalid/positive DD is absent.
export const drawdownDisplayValue = value => {
  if (missing(value) || typeof value === "string" && value.trim() === "" || !["number", "string"].includes(typeof value) ||
      !Number.isFinite(Number(value)) || Number(value) > 0) return null;
  return Math.abs(Number(value)) < 0.005 ? 0 : Number(value);
};
const timeFields = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
};
const validDate = (value) =>
  !missing(value) && Number.isFinite(new Date(value).getTime());
// Use the browser's local timezone for every screen; an explicit zone is
// available for deterministic tests. h23 avoids locale-dependent 12-hour time.
export const date = (value, timeZone) => {
  if (!validDate(value)) return "—";
  const parts = new Intl.DateTimeFormat("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...timeFields,
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(value));
  const fields = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${fields.day}/${fields.month}/${fields.year} ${fields.hour}:${fields.minute}:${fields.second}`;
};
export const timelineTime = (value, timeZone) =>
  validDate(value)
    ? new Intl.DateTimeFormat("es-AR", {
        ...timeFields,
        ...(timeZone ? { timeZone } : {}),
      }).format(new Date(value))
    : "—";
export const dataTimestamp = (value, timeZone) =>
  validDate(value) ? `Actualizado ${timelineTime(value, timeZone)}` : null;
export const timestampDateTime = value => validDate(value) ? new Date(value).toISOString() : undefined;
export const compactNumber = (value) => {
  if (missing(value) || !Number.isFinite(Number(value))) return "—";
  const amount = Number(value),
    absolute = Math.abs(amount);
  const [divisor, suffix] =
    absolute >= 1e12
      ? [1e12, "T"]
      : absolute >= 1e9
        ? [1e9, "B"]
        : absolute >= 1e6
          ? [1e6, "M"]
          : absolute >= 1e3
            ? [1e3, "K"]
            : [1, ""];
  return suffix
    ? `${num(amount / divisor, 2, 2)} ${suffix}`
    : num(amount, 2, 0);
};
export const compactMoney = (value, asset = settlementAsset) =>
  missing(value) || !Number.isFinite(Number(value)) ? "—" : `${compactNumber(value)} ${asset}`;
export const marketPercent = value => missing(value) || !Number.isFinite(Number(value))
  ? "—" : `${num(value, 4, 4)} %`;
const precision = (step, fallback) => {
  if (!(Number(step) > 0)) return fallback;
  const [coefficient, exponent = "0"] = String(Number(step))
    .toLowerCase()
    .split("e");
  return Math.min(
    12,
    Math.max(0, (coefficient.split(".")[1] || "").length - Number(exponent)),
  );
};
export const signedMoney = (value, asset = settlementAsset) =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${Number(value) > 0 ? "+" : Number(value) < 0 ? "−" : ""}${money(Math.abs(Number(value)), asset)}`
    : "—";
export const price = (value, tickSize) =>
  !missing(value) && Number(value) > 0
    ? num(value, Math.max(2, precision(tickSize, 8)), Math.max(2, precision(tickSize, 8)))
    : "—";
export const quantity = (value, stepSize) =>
  !missing(value) && Number.isFinite(Number(value))
    ? num(value, precision(stepSize, 6))
    : "—";
export const formatMoney = money;
export const nativeFeesText = (items) =>
  (items || [])
    .map(
      (item) =>
        `${String(item.nativeAmount ?? item.amount).replace(".", ",")} ${item.nativeAsset ?? item.asset}`,
    )
    .join(" + ");
export const commissionValue = (value, asset = settlementAsset) =>
  missing(value) ? "Valoración pendiente" : `≈ ${num(value, 8, 4)} ${asset}`;
export const pnlPresentation = (value, pending = false, fees = []) => ({
  value: pending ? "Pendiente" : signedMoney(value),
  sub: pending
    ? `Comisión ${[...new Set(fees.map((f) => f.nativeAsset ?? f.asset))].join("/") || "nativa"} por valorar`
    : undefined,
});
export const formatPrice = price;
export const formatQuantity = quantity;
export const formatPercent = (value) => percent(value);
export const formatR = (value) =>
  missing(value) || !Number.isFinite(Number(value))
    ? "—"
    : `${num(value, 2)} R`;
export const formatScore = (value) => num(value, 2, 2);
export const formatConfidence = (value) => {
  const text = num(value, 1, 1);
  return text === "—" ? text : `${text} / 100`;
};
export const formatRsi = (value) => num(value, 1);
export const formatFunding = (value) =>
  missing(value) ? "—" : `${num(Number(value) * 100, 4)}%`;
export const formatSpread = (value) =>
  missing(value) ? "—" : `${num(value, 4)}%`;
export const formatDuration = (seconds) => {
  if (missing(seconds) || !Number.isFinite(Number(seconds))) return "—";
  const s = Math.max(0, Math.floor(Number(seconds))),
    m = Math.floor(s / 60),
    h = Math.floor(m / 60),
    d = Math.floor(h / 24);
  return d
    ? `${d} d ${h % 24} h`
    : h
      ? `${h} h ${m % 60} min`
      : m
        ? `${m} min ${s % 60} s`
        : `${s} s`;
};
export const formatRunningTime = (seconds) => {
  if (missing(seconds) || !Number.isFinite(Number(seconds))) return "—";
  const total = Math.max(0, Math.floor(Number(seconds))), days = Math.floor(total / 86400);
  const clock = [Math.floor(total / 3600) % 24, Math.floor(total / 60) % 60, total % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
  return days ? `${days} d ${clock}` : clock;
};
export const formatDateTime = date;
export const ratio = (value) => num(value, 2);
export const percent = (value, max = 2, min = 0) =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${num(value, max, min)} %`
    : "—";
const labels = {
  RUNNING: "En marcha",
  STOPPED: "Detenido",
  STARTING: "Iniciando",
  STOPPING: "Deteniendo",
  PAUSING: "Pausando",
  CONFIGURING: "Configurando",
  DEGRADED: "Funcionamiento degradado",
  PAUSED: "Entradas pausadas",
  RECONCILING: "Sincronizando",
  MANUAL_REVIEW_REQUIRED: "Revisión manual requerida",
  ENTRY_FAILED: "Entrada finalizada sin ejecución",
  COMMISSION_VALUATION_PENDING: "Comisión pendiente de valuación",
  CONNECTED: "Conectado",
  DISCONNECTED: "Desconectado",
  CONNECTING: "Conectando",
  RECONNECTING: "Reconectando",
  STALE: "Datos demorados",
  NOT_INITIALIZED: "Aún no inicializado",
  CONFIGURED: "Configurado",
  PUBLIC_ONLY: "Datos públicos",
  HEALTHY: "Saludable",
  READY: "Listo / en espera",
  UNSAFE: "No seguro",
  RISK_LOCKED: "Entradas bloqueadas por riesgo",
  MAX_V3_OPEN_RISK: "Presupuesto de riesgo propio V3 agotado",
  EXTERNAL_EXPOSURE: "Bloqueada por exposición externa",
  EXTERNAL_POSITION_CONFLICT: "Posición externa en el mismo contrato",
  INSUFFICIENT_BINANCE_AVAILABLE: "Disponible Binance insuficiente",
  INSUFFICIENT_CAPITAL: "Capital operativo insuficiente",
  DAILY_LOSS: "Límite de pérdida diaria alcanzado",
  WEEKLY_LOSS: "Límite de pérdida semanal alcanzado",
  MAX_DRAWDOWN: "Caída máxima del capital alcanzada",
  MAX_POSITIONS: "Cupos de posiciones agotados",
  REJECTED_EXCHANGE_FILTER: "Cantidad o nocional fuera de filtros de Binance",
  REJECTED_LOW_RR: "Beneficio/riesgo insuficiente",
  NET_RISK_REWARD_INSUFFICIENT: "Beneficio neto insuficiente después de costos",
  ECONOMIC_COST_EVIDENCE_INVALID: "No se pudieron validar los costos de entrada",
  ECONOMIC_TARGET_ALREADY_REACHED: "El precio de entrada alcanzó o atravesó el objetivo",
  ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL: "El objetivo final no supera el parcial requerido",
  ECONOMIC_EXIT_PLAN_INVALID: "Plan de salidas inválido",
  ECONOMIC_GEOMETRY_INVALID: "Geometría económica inválida",
  ECONOMIC_PARTIAL_QUANTITY_INVALID: "Cantidad parcial o remanente fuera de los límites del contrato",
  PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED: "El impulso de 15m todavía no acompaña la tendencia",
  PULLBACK_STRUCTURE_AMBIGUOUS: "La estructura de 15m es contradictoria",
  REJECTED_EXECUTION_LIQUIDITY: "Liquidez insuficiente para la orden",
  REJECTED_EXECUTION: "Fallo o estado incierto de ejecución",
  DIRECTIONAL_EXPOSURE: "Límite de exposición direccional",
  CORRELATED_EXTERNAL_EXPOSURE: "Límite de exposición externa correlacionada",
  NORMAL: "Normal",
  REDUCED_RISK: "Riesgo reducido",
  CAPITAL_PRESERVATION: "Preservación de capital",
  OPEN_PROTECTED: "Abierta y protegida",
  OPEN_UNPROTECTED: "Abierta sin protección",
  TREND_UP: "Tendencia alcista",
  TREND_DOWN: "Tendencia bajista",
  RANGE: "Mercado lateral",
  UNCERTAIN: "Mercado sin dirección clara",
  HIGH_VOLATILITY: "Volatilidad alta",
  LOW_VOLATILITY: "Volatilidad baja",
  NORMAL_VOLATILITY: "Volatilidad normal",
  MEAN_REVERSION: "Reversión a la media",
  TREND_PULLBACK: "Retroceso en tendencia",
  BREAKOUT: "Ruptura",
  IMPORTED: "Posiciones externas",
  ISOLATED: "Aislado",
  isolated: "Aislado",
  CROSSED: "Cruzado",
  cross: "Cruzado",
  PAPER_RECOVERED: "Posiciones PAPER recuperadas",
  NEAR_EMA: "Cerca de EMA, sin corrección previa confirmada",
  TREND_OBSERVED: "Tendencia observada, sin acercamiento a EMA",
  REAL_PULLBACK_OCCURRED: "Corrección previa observada",
  RECOVERY_CONFIRMED: "Recuperación posterior observada",
  INSUFFICIENT_DATA: "Datos insuficientes",
  INSUFFICIENT_VARIANCE: "Variación insuficiente",
  WEAK: "Evidencia débil",
  REJECTED_LOW_SCORE: "Rechazada por score insuficiente",
  REJECTED_SETUP_NO_LONGER_VALID: "Confirmación perdida",
  SCORE_BELOW_THRESHOLD: "En evaluación",
  RECOVERY_REQUIRED: "Conciliación pendiente",
  UNFUNDED: "Capital pendiente",
  REJECTED_RISK: "Rechazada por límite de riesgo",
  REJECTED_MAX_POSITIONS: "Sin cupos para otra posición",
  REJECTED_SYMBOL_CONCENTRATION: "Ya existe una posición en el contrato",
  REJECTED_DIRECTIONAL_RISK: "Presupuesto de dirección agotado",
  REJECTED_STRATEGY_RISK: "Presupuesto de estrategia agotado",
  REJECTED_RISK_BUDGET: "Presupuesto de riesgo agotado",
  REJECTED_INSUFFICIENT_CAPITAL: "Capital utilizable insuficiente",
  INSUFFICIENT_MEANINGFUL_RISK: "Riesgo residual demasiado pequeño",
  REJECTED_INSUFFICIENT_MEANINGFUL_RISK:
    "Operación demasiado reducida por los límites de portafolio",
  REJECTED_LIQUIDATION_SAFETY: "Distancia de liquidación insuficiente",
  MAX_RISK_PER_TRADE: "Riesgo máximo por operación",
  MAX_TOTAL_OPEN_RISK: "Riesgo total",
  MAX_DIRECTIONAL_RISK: "Riesgo por dirección",
  MAX_STRATEGY_RISK: "Riesgo por estrategia",
  MAX_SYMBOL_RISK: "Riesgo por símbolo",
  MAX_CORRELATED_RISK: "Riesgo correlacionado",
  AVAILABLE_CAPITAL: "Margen utilizable",
  QUANTITY_STEP: "Redondeo por escalón de cantidad",
  MARKET_COST_CONTEXT_MISSING: "Datos de mercado incompletos",
  SHARED_STRATEGIES_ADOPTION_REQUIRED: "Configuración compartida pendiente de adopción",
  SHARED_STRATEGIES_DIVERGED: "Reglas estratégicas divergentes entre entornos",
  LEVERAGE_BRACKET: "Tramo de apalancamiento de Binance",
  EXCHANGE_STEP_SIZE: "Redondeo de cantidad de Binance",
  REQUESTED_RISK: "Riesgo solicitado por la señal",
  REJECTED_POST_FILL_RISK:
    "Ejecución incompatible con los límites o el plan de riesgo",
  REJECTED_PRE_ORDER_RISK: "Plan invalidado antes de enviar la orden",
  REJECTED_ENTRY_GUARD:
    "Entrada cancelada porque Futuros dejó de estar autorizado",
  DATABASE_LEASE_LOST: "Se perdió la conexión segura con la base de datos",
  quality: "Calidad del ranking",
  historical: "Aprendizaje",
  drawdown: "Caída del capital",
  REJECTED_CORRELATION: "Rechazada por correlación",
  REJECTED_EXPOSURE: "Rechazada por exposición",
  REJECTED_SPREAD: "Rechazada por spread",
  REJECTED_FUNDING: "Rechazada por funding",
  REJECTED_STALE: "Rechazada por datos desactualizados",
  EXECUTED: "Ejecutada",
  WATCHING: "En seguimiento",
  NO_SETUP: "Sin señal válida",
  EXPIRED: "Expirada",
  INVALIDATED: "Invalidada",
  PAPER_TEST: "Prueba PAPER",
  TAKE_PROFIT: "Objetivo de beneficio",
  STOP_LOSS: "Límite de pérdida",
  SAFETY_CLOSE_STOP_REPLACE: "Cierre de seguridad: fallo de Stop Loss",
  SAFETY_FLATTEN_PROTECTION_UNCONFIRMED:
    "Cierre de seguridad: no se pudo confirmar la protección SL/TP en Binance.",
  SAFETY_FLATTEN_POST_FILL_RISK:
    "Cierre de seguridad: riesgo fuera de límites tras la entrada.",
  PROTECTION_FAILED: "Protección Binance fallida",
  BREAK_EVEN: "Punto de equilibrio",
  BREAK_EVEN_CLOSE: "Punto de equilibrio",
  TRAILING_STOP: "Protección dinámica",
  PROTECTED_STOP: "Límite de protección",
  REJECTED_EXTERNAL_POSITION_CONFLICT:
    "Rechazada por posición externa en el contrato",
  CAPITAL_ALLOCATION_CHANGE: "Capital asignado actualizado",
  PAPER_SETTLEMENT_CHANGE: "Moneda de la cuenta PAPER actualizada",
  PAPER_ACCOUNT_RESET: "Cuenta PAPER restablecida",
  MANUAL: "Cierre manual",
  PAPER_RECOVERY_MANUAL: "Cierre manual de revisión PAPER",
  regime: "Régimen",
  setup: "Calidad de la señal",
  structure: "Estructura",
  momentum: "Impulso",
  volume: "Volumen",
  liquidity: "Liquidez",
  volatility: "Volatilidad",
  rewardRisk: "Beneficio/riesgo",
  spread: "Spread",
  funding: "Funding",
  correlation: "Correlación",
  historicalAdjustment: "Ajuste histórico",
  base: "Subtotal",
  finalScore: "Puntuación final",
  MANUAL_CLOSE: "Cierre manual",
  MANUAL_BINANCE_CLOSE: "Cierre manual en Binance",
  MANUAL_BINANCE_PARTIAL: "Reducción manual en Binance",
  EXTERNAL_POSITION_CHANGE: "Verificando un cambio externo en Binance",
  TIME_STOP: "Cierre por tiempo",
  PARTIAL_EXIT: "Parcial",
  PARTIAL_TAKE_PROFIT: "Objetivo de beneficio parcial",
  ENTRY_COMMISSION: "Comisión de entrada",
  POSITION_CLOSE: "Cierre de posición",
  POSITION_ACCOUNTING: "Contabilidad consolidada de la posición",
  PERSISTED_FILLS: "Ejecuciones registradas",
  INITIAL_STOP: "Límite de pérdida inicial",
  SWING: "Máximos y mínimos",
  SWING_TRAILING: "Protección dinámica por máximos y mínimos",
  ATR_TRAILING: "Protección dinámica por ATR",
  R_BASED_TRAILING: "Protección dinámica por múltiplos de riesgo",
  ENGINE_STARTED: "Futuros iniciado",
  SCAN_COMPLETED: "Escaneo completado",
  WATCHLIST_CHANGED: "Seguimiento activo actualizado",
  SETTLEMENT_CHANGED: "Moneda de liquidación actualizada",
};
export const status = (value) =>
  labels[value] || (["LONG", "SHORT", "PAPER", "LIVE", "USDT", "USDC"].includes(value) ? value : "Estado no disponible");
export const formatEntryReason = (value) => {
  if (
    typeof value !== "string" ||
    /^(Candidato |Candidate |ID[: ]|REJECTED_|[A-Z_]+:)/.test(value)
  )
    return null;
  return value
    .replace("Tendencia 1h/4h alineada.", "Tendencia alineada en 1 y 4 horas.")
    .replace(
      /Pullback 15m a (.+?) ATR de EMA20 preservó estructura\./,
      "Precio a $1 ATR de EMA20 (15 min), con estructura compatible.",
    )
    .replace(
      /Momentum 5m recuperó (LONG|SHORT)\./,
      "Impulso de 5 minutos a favor de $1.",
    )
    .replace(
      "Ruptura de rango 15m a favor de tendencia.",
      "Ruptura del rango de 15 minutos a favor de la tendencia.",
    );
};
export function sizingExplanation(sizing, direction) {
  if (!sizing) return "El desglose histórico del tamaño de posición no está disponible.";
  const reasons = {
    MAX_DIRECTIONAL_RISK: `V3 redujo esta operación porque el presupuesto ${direction || "de esa dirección"} disponible era limitado.`,
    MAX_TOTAL_OPEN_RISK:
      "V3 redujo esta operación por el riesgo total ya comprometido.",
    MAX_STRATEGY_RISK:
      "V3 redujo esta operación por el riesgo ya asignado a la misma estrategia.",
    MAX_SYMBOL_RISK: "V3 aplicó el límite de riesgo por contrato.",
    MAX_RISK_PER_TRADE: "V3 aplicó el techo de riesgo por operación.",
    MAX_CORRELATED_RISK:
      "V3 redujo esta operación por posiciones correlacionadas en la misma dirección.",
    AVAILABLE_CAPITAL:
      "V3 redujo esta operación para que su margen cupiera en el capital utilizable.",
    LEVERAGE_BRACKET:
      "V3 redujo esta operación por el tramo de apalancamiento permitido por Binance.",
    EXCHANGE_STEP_SIZE:
      "La cantidad se redondeó hacia abajo al paso permitido por Binance.",
    REQUESTED_RISK:
      "La cartera pudo conceder el riesgo solicitado por esta señal.",
    EXTERNAL_EXPOSURE:
      "La exposición externa limitó el riesgo disponible de la cuenta.",
    DIRECTIONAL_EXPOSURE:
      "La exposición externa de esa dirección limitó el riesgo de la cuenta.",
    CORRELATED_EXTERNAL_EXPOSURE:
      "La exposición externa correlacionada limitó el riesgo de la cuenta.",
  };
  return (
    reasons[sizing.bindingConstraint] ||
    `El tamaño quedó limitado por ${status(sizing.bindingConstraint)}.`
  );
}

export const bps = (value) =>
  value == null
    ? "—"
    : `${num(value, 2)} bps (${num(Number(value) / 100, 2, 2)} %)`;
export const elapsed = (ms) =>
  ms == null
    ? "—"
    : Number(ms) < 1000
      ? `${num(ms, 0)} ms`
      : Number(ms) < 60000
        ? `${num(Number(ms) / 1000, 1)} s`
        : formatDuration(Number(ms) / 1000);

export const pnlTone = value => value == null || !Number.isFinite(Number(value)) || Number(value) === 0 ? "" : Number(value) > 0 ? "positive" : "negative";
export const buildBinanceFuturesUrl = symbol => `https://www.binance.com/es-AR/futures/${encodeURIComponent(String(symbol))}`;

// Read the recorded excursion; current price/PnL and stop levels are not inputs.
// Backend stores MAE as a nonnegative magnitude. Only its display sign changes.
export function positionExcursion(position = {}) {
  const magnitude = value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const recorded = position.excursion || position.exitState?.excursion || {};
  const mfeR = magnitude(recorded.maxMfeR), maeR = magnitude(recorded.maxMaeR);
  const mfeAmount = magnitude(position.mfe), maeAmount = magnitude(position.mae);
  return { mfeR, maeR: maeR == null ? null : -maeR || 0,
    mfeAmount, maeAmount: maeAmount == null ? null : -maeAmount || 0 };
}

// Presentation uses confirmed reductions, never a change in PnL, risk or stop.
// Overview already includes Orders; detail also supplies the canonical projection.
export function positionManagement(position = {}) {
  if (position.external || position.managedByBot === false || position.strategy === 'IMPORTED') return null;
  const saved = position.managementState || {};
  if (saved.source === 'POSITION_SNAPSHOT_AND_CONFIRMED_EXECUTION') return saved;
  const positive = value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const orders = [...new Map((position.Orders || []).filter(order => order.kind === 'PARTIAL')
    .map(order => [order.id ?? order.clientOrderId, order])).values()];
  const filledQuantity = orders.reduce((total, order) => total + (positive(order.filledQuantity) || 0), 0);
  const confirmed = saved.partial?.state === 'COMPLETED' || position.partialTaken === true || filledQuantity > 0;
  const actualQuantity = confirmed ? positive(saved.partial?.actualQuantity) ?? positive(filledQuantity) : null;
  const initialQuantity = positive(position.initialExposure?.quantity) ?? positive(position.historicalSize?.quantity) ?? positive(position.thesis?.initialExecution?.quantity);
  const actualPct = actualQuantity && initialQuantity ? actualQuantity / initialQuantity * 100 : confirmed ? positive(saved.partial?.actualPct) : null;
  return {
    ...saved,
    partial: { ...saved.partial, state: confirmed ? 'COMPLETED' : saved.partial?.state, actualQuantity,
      actualPct: actualPct > 0 && actualPct <= 100 ? actualPct : null },
  };
}

// Only format the backend's snapshot projection. Do not rebuild trading levels,
// quantities, deadlines or activation conditions from current settings in React.
export function positionManagementRows(position = {}) {
  const m = positionManagement(position);
  if (!m) return [];
  const state = value => ({COMPLETED:'Ejecutado',TRIGGERED:'Ejecutado',ACTIVE:'Activo',ACTIVATED:'Se activó',
    PENDING:'Pendiente',NOT_TRIGGERED:'No ejecutado',DISABLED:'Desactivado',NOT_CONFIGURED:'Dato no disponible',
    FAILED:'Fallido',ERROR:'Error',REJECTED:'Rechazado',UNAVAILABLE:'Dato no disponible',
    EXECUTING:'Ejecutándose',PARTIAL:'Parcial',CANCELED:'Cancelado',PROTECTED:'Protegido',
    REPLACING:'Reemplazando',UNPROTECTED:'Sin protección',CLOSED:'Cerrado',
    DUE:'Vencido · cierre pendiente',EVALUATION_DUE:'Revisión vencida',ELIGIBLE_IF_BELOW_0_25R:'Revisión vencida'})[value] || 'Dato no disponible';
  const known = value => value != null && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));
  const positive = value => known(value) && Number(value)>0;
  const level = value => positive(value) ? price(value, position.tickSize) : 'no disponible';
  const join = items => items.filter(Boolean).join(' · ');
  const partial = m.partial || {}, target = m.target || {}, be = m.breakEven || {}, time = m.timeStop || {};
  const partialText = join([partial.state==='ACTIVE'?'En ejecución':state(partial.state),positive(partial.triggerR) && `+${num(partial.triggerR)}R`,
    positive(partial.configuredFraction) && Number(partial.configuredFraction)<=1 && `${num(partial.configuredFraction * 100)}%`]);
  // effectiveR is supplied by the backend, including structural caps. Do not
  // imply the nominal snapshot target was achieved when it was capped.
  const targetText = join([state(target.state),positive(target.effectiveR) ? `+${num(target.effectiveR)}R`
    : Object.hasOwn(target,'effectiveR') ? 'R no disponible' : positive(target.triggerR) && `+${num(target.triggerR)}R nominal`,
    positive(target.configuredFraction)&&`${num(target.configuredFraction*100)}%`]);
  const replacement=position.thesis?.stopReplacement;
  const beFailed=replacement?.reason==='BREAK_EVEN'&&['MANUAL_REVIEW_REQUIRED','REPLACE_REJECTED','EMERGENCY_CLOSE_CONFIRMED','EXCHANGE_FLAT_ACCOUNTING_PENDING'].includes(replacement.state);
  const beText = beFailed?'Fallido · revisar protección':be.state === 'PENDING'
    ? be.requiresPartialConfirmation && !be.partialConfirmed ? 'Pendiente de parcial'
      : be.eligible ? 'Pendiente de aplicar'
        : join(['Pendiente',known(be.triggerR) && `desde +${num(be.triggerR)}R`])
    : state(be.state);
  const beDetail=beFailed?replacement.errorCode:be.error?.message||be.error?.code||(typeof be.error==='string'&&be.error)||be.errorCode||positive(be.stopPrice)&&`SL: ${level(be.stopPrice)}`;
  const minutes = Object.hasOwn(time,'minutes') ? positive(time.minutes)?Number(time.minutes):null : positive(time.hours)?Number(time.hours)*60:null;
  const duration = minutes==null?null:minutes%60?`${num(minutes)} min`:`${num(minutes/60)} h`;
  let timeText=state(time.state);
  if(time.state==='PENDING')timeText=known(time.remainingMs)&&Number(time.remainingMs)>0
    ? `${time.kind==='STAGNATION'?'Revisión en':'Restan'} ${formatDuration(Math.ceil(Number(time.remainingMs)/60000)*60)}`
    : known(time.remainingMs)?time.strict?'Vencido · cierre pendiente':'Revisión vencida':'Tiempo restante no disponible';
  const timeDetail=time.state==='DISABLED'?'Sin límite de tiempo':join([(time.state!=='PENDING'||time.kind==='STAGNATION')&&duration&&`${time.kind==='STAGNATION'?'Revisión':time.strict?'Máximo':'Plazo'}: ${duration}`,
    time.kind==='STAGNATION'&&'Si R < 0,25',positive(time.continuationGraceMinutes)&&`Hasta ${num(time.continuationGraceMinutes)} min adicionales`]);
  const priceDetail=(value,status)=>status==='DISABLED'?null:`Precio: ${level(value)}`;
  const amount=(planned,actual)=>join([known(planned)&&`Prevista ${num(planned,8)}`,known(actual)&&`Ejecutada ${num(actual,8)}`]);
  return [['TP parcial',partialText,join([priceDetail(partial.price,partial.state),amount(partial.plannedQuantity,partial.actualQuantity)])],
    ['TP final',targetText,join([priceDetail(target.currentPrice,target.state),known(target.remainingQuantity)&&`Remanente ${num(target.remainingQuantity,8)}`])],
    ['Break-even',beText,join([beDetail,known(be.protectionR)&&`Protección ${num(be.protectionR)}R + costos`])],
    ['Stop',join([state(m.stop?.state),positive(m.stop?.currentPrice)&&level(m.stop.currentPrice)]),positive(m.stop?.initialPrice)&&`Inicial ${level(m.stop.initialPrice)}`],
    ['Trailing stop',join([state(m.trailing?.state),m.trailing?.state!=='DISABLED'&&positive(m.trailing?.triggerR)&&`desde +${num(m.trailing.triggerR)}R`])],['Cierre por tiempo',timeText,timeDetail]];
}
