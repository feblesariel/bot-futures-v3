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
export const price = (value) =>
  !missing(value) && Number(value) > 0
    ? num(value, Number(value) < 1 ? 6 : 4)
    : "—";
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
  UNSAFE: "No seguro",
  RISK_LOCKED: "Entradas bloqueadas por riesgo",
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
