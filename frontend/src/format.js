const missing = (value) =>
  value === null || value === undefined || value === "";
let settlementAsset = "USDT";
export const setMoneyAsset = (asset) => {
  if (["USDT", "USDC"].includes(asset)) settlementAsset = asset;
};
export const num = (value, max = 2) =>
  !missing(value) && Number.isFinite(Number(value))
    ? new Intl.NumberFormat("es-AR", {
        maximumFractionDigits: max,
        minimumFractionDigits: 0,
      }).format(Number(value))
    : "—";
export const money = (value, asset = settlementAsset) =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value))} ${asset}`
    : "—";
const precision = (step, fallback) => {
  if (!(Number(step) > 0)) return fallback;
  const [coefficient, exponent = '0'] = String(Number(step)).toLowerCase().split('e');
  return Math.min(12, Math.max(0, (coefficient.split('.')[1] || '').length - Number(exponent)));
};
export const signedMoney = (value, asset = settlementAsset) =>
  !missing(value) && Number.isFinite(Number(value))
    ? `${Number(value) > 0 ? '+' : ''}${money(value, asset)}` : '—';
export const price = (value, tickSize) =>
  !missing(value) && Number(value) > 0
    ? num(value, precision(tickSize, Number(value) < 1 ? 6 : 4))
    : "—";
export const quantity = (value, stepSize) => !missing(value) && Number.isFinite(Number(value)) ? num(value, precision(stepSize, 6)) : '—';
export const formatMoney = money;
export const formatPrice = price;
export const formatQuantity = quantity;
export const formatPercent = value => percent(value);
export const formatR = value => missing(value) || !Number.isFinite(Number(value)) ? '—' : `${num(value, 2)} R`;
export const formatScore = value => num(value, 2);
export const formatRsi = value => num(value, 1);
export const formatFunding = value => missing(value) ? '—' : `${num(Number(value) * 100, 4)}%`;
export const formatSpread = value => missing(value) ? '—' : `${num(value, 4)}%`;
export const formatDuration = seconds => { if (missing(seconds) || !Number.isFinite(Number(seconds))) return '—'; const s = Math.max(0, Math.floor(Number(seconds))), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24); return d ? `${d} d ${h % 24} h` : h ? `${h} h ${m % 60} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
export const formatDateTime = value => date(value);
export const ratio = (value) => num(value, 2);
export const percent = (value) =>
  !missing(value) && Number.isFinite(Number(value)) ? `${num(value, 2)}%` : "—";
export const date = (value) =>
  value && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString("es-AR")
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
  BREAKOUT: "Ruptura / momentum",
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
  REJECTED_RISK: "Rechazada por límite de riesgo",
  REJECTED_POST_FILL_RISK: "Rechazada porque el riesgo final excedía el límite",
  REJECTED_CORRELATION: "Rechazada por correlación",
  REJECTED_EXPOSURE: "Rechazada por exposición",
  REJECTED_SPREAD: "Rechazada por spread",
  REJECTED_FUNDING: "Rechazada por funding",
  REJECTED_STALE: "Rechazada por datos desactualizados",
  EXECUTED: "Ejecutada",
  WATCHING: "En seguimiento",
  NO_SETUP: "Sin setup válido",
  EXPIRED: "Vencida",
  INVALIDATED: "Invalidada",
  PAPER_TEST: "Prueba PAPER",
  TAKE_PROFIT: "Take Profit",
  STOP_LOSS: "Stop Loss",
  BREAK_EVEN: "Break-even",
  TRAILING_STOP: "Trailing Stop",
  PROTECTED_STOP: "Stop de protección",
  REJECTED_EXTERNAL_POSITION_CONFLICT: "Rechazada por posición externa en el contrato",
  CAPITAL_ALLOCATION_CHANGE: "Capital asignado actualizado",
  PAPER_SETTLEMENT_CHANGE: "Moneda de la cuenta PAPER actualizada",
  PAPER_ACCOUNT_RESET: "Cuenta PAPER restablecida",
  MANUAL: "Cierre manual",
  regime: "Régimen", setup: "Calidad del setup", structure: "Estructura", momentum: "Momentum", volume: "Volumen", liquidity: "Liquidez", volatility: "Volatilidad", rewardRisk: "Beneficio/riesgo", spread: "Spread", funding: "Funding", correlation: "Correlación", historicalAdjustment: "Ajuste histórico", base: "Subtotal", finalScore: "Score final",
  MANUAL_CLOSE: "Cierre manual",
  TIME_STOP: "Cierre por tiempo",
  ENGINE_STARTED: "Motor iniciado",
  SCAN_COMPLETED: "Escaneo completado",
  WATCHLIST_CHANGED: "Active Watch actualizada",
  SETTLEMENT_CHANGED: "Moneda de liquidación actualizada",
};
export const status = (value) =>
  labels[value] ||
  String(value || "—")
    .replaceAll("_", " ")
    .toLowerCase();
export const formatEntryReason = value => {
  if (typeof value !== 'string' || /^(Candidato |Candidate |ID[: ]|REJECTED_|[A-Z_]+:)/.test(value)) return null;
  return value
    .replace('Tendencia 1h/4h alineada.', 'Tendencia alineada en 1 y 4 horas.')
    .replace(/Pullback 15m a (.+?) ATR de EMA20 preservó estructura\./, 'Precio a $1 ATR de EMA20 (15 min), con estructura compatible.')
    .replace(/Momentum 5m recuperó (LONG|SHORT)\./, 'Momentum de 5 minutos a favor de $1.')
    .replace('Ruptura de rango 15m a favor de tendencia.', 'Ruptura del rango de 15 minutos a favor de la tendencia.');
};
