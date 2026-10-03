const defaults = Object.freeze({
  capital: 0,
  maxCapital: 1000,
  symbol: "",
  maxMarkets: 6,
  stableAssets: ["USDT", "USDC", "FDUSD", "TUSD", "DAI"],
  fiatAssets: ["ARS", "TRY", "BRL", "EUR", "PLN", "RON", "ZAR", "JPY", "MXN"],
  placement: "FAIR_OFFSET",
  makerFeeBps: 10,
  takerFeeBps: 10,
  minNetEdgeBps: 3,
  adverseBufferBps: 8,
  executionBufferBps: 2,
  quotePct: 2,
  targetInventoryPct: 50,
  softInventoryPct: 60,
  hardInventoryPct: 70,
  maxDirectionalPct: 20,
  maxOpenOrders: 2,
  maxDailyLossPct: 2,
  maxDrawdownPct: 3,
  maxAdverseMarkoutBps: 5,
  minFairConfidence: 65,
  maxReferenceDispersionBps: 20,
  cautiousVolBps: 10,
  maxVolBps: 20,
  staleMs: 3000,
  tradeStaleMs: 60000,
  minDepthMultiple: 5,
  minObserveSeconds: 60,
  minReplaceMs: 5000,
  maxQuoteAgeMs: 30000,
  repriceTicks: 3,
  fairMoveBps: 5,
  maxReplacementsPerMinute: 12,
  queueMultiplier: 1.5,
  minQuoteRestMs: 1000,
  fillParticipationPct: 25,
  snapshotMs: 60000,
});
const fault = (message, code = "MM_INVALID_CONFIGURATION", status = 400) =>
  Object.assign(Error(message), { code, status });
function validate(input = {}) {
  for (const key of Object.keys(input))
    if (!(key in defaults))
      throw fault("Parámetro de Market Making desconocido.");
  const p = { ...defaults, ...input };
  for (const [key, value] of Object.entries(p))
    if (
      typeof defaults[key] === "number" &&
      (!Number.isFinite(value) || value < 0)
    )
      throw fault("Los parámetros numéricos deben ser finitos y no negativos.");
  if (
    !["JOIN", "IMPROVE", "FAIR_OFFSET"].includes(p.placement) ||
    typeof p.symbol !== "string" ||
    !/^[A-Z0-9]{0,30}$/.test(p.symbol)
  )
    throw fault("Mercado o colocación inválidos.");
  for (const key of ["stableAssets", "fiatAssets"])
    if (
      !Array.isArray(p[key]) ||
      p[key].length > 20 ||
      p[key].some((x) => typeof x !== "string" || !/^[A-Z0-9]{2,12}$/.test(x))
    )
      throw fault("Lista de monedas inválida.");
  if (
    p.capital > p.maxCapital ||
    p.maxCapital > 1000 ||
    p.quotePct < 1 ||
    p.quotePct > 5 ||
    p.maxOpenOrders !== 2 ||
    p.maxMarkets < 1 ||
    p.maxMarkets > 8 ||
    !Number.isInteger(p.maxMarkets)
  )
    throw fault("Capital, tamaño o cantidad de mercados fuera del límite V1.");
  if (
    p.targetInventoryPct !== 50 ||
    p.softInventoryPct <= 50 ||
    p.hardInventoryPct <= p.softInventoryPct ||
    p.hardInventoryPct > 75 ||
    p.maxDirectionalPct > 25 ||
    p.maxDirectionalPct < 1
  )
    throw fault("Límites de inventario incoherentes.");
  if (
    p.makerFeeBps > 100 ||
    p.takerFeeBps > 100 ||
    p.minNetEdgeBps < 1 ||
    p.adverseBufferBps < 1 ||
    p.executionBufferBps < 1 ||
    p.maxDailyLossPct <= 0 ||
    p.maxDailyLossPct > 5 ||
    p.maxDrawdownPct < p.maxDailyLossPct ||
    p.maxDrawdownPct > 10 ||
    p.minFairConfidence < 50 ||
    p.minFairConfidence > 100 ||
    p.maxReferenceDispersionBps <= 0 ||
    p.maxAdverseMarkoutBps <= 0
  )
    throw fault(
      "Los controles de edge y pérdida deben conservar márgenes positivos.",
    );
  if (
    p.staleMs < 500 ||
    p.staleMs > 5000 ||
    p.tradeStaleMs < p.staleMs ||
    p.tradeStaleMs > 120000 ||
    p.minObserveSeconds < 30 ||
    p.minObserveSeconds > 3600 ||
    p.cautiousVolBps <= 0 ||
    p.maxVolBps <= p.cautiousVolBps ||
    p.maxVolBps > 100 ||
    p.minDepthMultiple < 2 ||
    p.minDepthMultiple > 100 ||
    p.minReplaceMs < 1000 ||
    p.maxQuoteAgeMs < p.minReplaceMs ||
    p.maxQuoteAgeMs > 120000 ||
    p.repriceTicks < 1 ||
    !Number.isInteger(p.repriceTicks) ||
    p.fairMoveBps <= 0 ||
    p.maxReplacementsPerMinute < 1 ||
    p.maxReplacementsPerMinute > 30 ||
    p.queueMultiplier < 1 ||
    p.queueMultiplier > 10 ||
    p.minQuoteRestMs < 500 ||
    p.fillParticipationPct < 1 ||
    p.fillParticipationPct > 50 ||
    p.snapshotMs < 30000 ||
    p.snapshotMs > 300000
  )
    throw fault("Frecuencias o modelo de simulación fuera de rango.");
  return p;
}
module.exports = { defaults, validate, fault };
