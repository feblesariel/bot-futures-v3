const CORE = Object.freeze(["ARS", "USDT", "USDC"]);
// Operational safety defaults, not optimized trading parameters.
const defaults = Object.freeze({
  enabled: true,
  capitalUSDT: 100,
  fundingAsset: "USDT",
  fundingAmount: 100,
  maxBootstrapCostBps: 40,
  minNetEdgeBps: 20,
  executionBufferBps: 15,
  maxCycleNotional: 20,
  maxCapitalPctPerCycle: 20,
  maxSlippageBps: 15,
  maxBookAgeMs: 2000,
  maxCycleAgeMs: 3000,
  maxLegExecutionMs: 10000,
  maxConcurrentCycles: 1,
  minimumExpectedProfit: 0.05,
  allowedBridgeAssets: ["BTC", "ETH", "SOL"],
  autoDiscoverBridges: false,
  maxBridgeAssets: 8,
  minBridgeVolumeUSDT: 1000000,
  maxRouteLegs: 3,
  inventoryTargets: { ARS: 1 / 3, USDT: 1 / 3, USDC: 1 / 3 },
  softBand: 0.08,
  hardBand: 0.18,
  maxRebalanceCostBps: 40,
  rebalanceCooldownMs: 60000,
  paperFeeBps: 10,
  paperLatencyMs: 100,
  paperAdverseSlippageBps: 2,
  maxRecoveryCostBps: 100,
  maxRecoveryNotional: 25,
  mismatchToleranceUSDT: 0.01,
  opportunityMaterialBps: 5,
  opportunityMinIntervalMs: 10000,
  opportunityCooldownMs: 10000,
  maxDailyLossUSDT: 3,
  allowEmergencyMarket: false,
});
const fault = (code, message, status = 409) =>
  Object.assign(Error(message || code), { code, status });
function policy(raw = {}) {
  for (const key of Object.keys(raw))
    if (!(key in defaults))
      throw fault("FX_UNKNOWN_POLICY", `Campo FX desconocido: ${key}.`, 400);
  const p = {
    ...structuredClone(defaults),
    ...raw,
    inventoryTargets: { ...defaults.inventoryTargets, ...raw.inventoryTargets },
  };
  if (
    raw.fundingAmount == null &&
    raw.capitalUSDT != null &&
    p.fundingAsset === "USDT"
  )
    p.fundingAmount = Number(raw.capitalUSDT);
  if (
    !CORE.includes(p.fundingAsset) ||
    !(Number(p.fundingAmount) > 0) ||
    Number(p.fundingAmount) > 1e12 ||
    p.maxBootstrapCostBps > 1000
  )
    throw fault(
      "FX_INVALID_POLICY",
      "Capital inicial o límite de preparación inválido.",
      400,
    );
  for (const [key, value] of Object.entries(p))
    if (
      typeof defaults[key] === "number" &&
      (!Number.isFinite(Number(value)) ||
        typeof value === "boolean" ||
        Number(value) < 0)
    )
      throw fault(
        "FX_INVALID_POLICY",
        `${key} debe ser un número no negativo.`,
        400,
      );
  for (const key of Object.keys(p))
    if (typeof defaults[key] === "number") p[key] = Number(p[key]);
  if (
    p.paperLatencyMs > 5000 ||
    p.paperAdverseSlippageBps > p.maxSlippageBps ||
    p.minNetEdgeBps > 1000 ||
    p.executionBufferBps > 1000 ||
    p.maxDailyLossUSDT <= 0 ||
    p.maxRecoveryNotional <= 0 ||
    p.maxRecoveryNotional > 1000000 ||
    p.opportunityMaterialBps <= 0
  )
    throw fault(
      "FX_INVALID_POLICY",
      "Límites de costos/plazos inválidos.",
      400,
    );
  if (
    !(
      p.capitalUSDT > 0 &&
      p.capitalUSDT <= 1000000 &&
      p.maxCycleNotional > 0 &&
      p.maxCapitalPctPerCycle > 0 &&
      p.maxCapitalPctPerCycle <= 100 &&
      p.maxBookAgeMs >= 100 &&
      p.maxBookAgeMs <= 10000 &&
      p.maxCycleAgeMs > 0 &&
      p.maxLegExecutionMs >= 1000 &&
      p.maxLegExecutionMs <= 30000 &&
      p.maxConcurrentCycles === 1 &&
      [3, 4].includes(p.maxRouteLegs) &&
      Number.isInteger(p.maxBridgeAssets) &&
      p.maxBridgeAssets <= 8 &&
      p.softBand > 0 &&
      p.hardBand > p.softBand &&
      p.hardBand < 0.5 &&
      p.rebalanceCooldownMs >= 10000 &&
      p.opportunityMinIntervalMs >= 1000 &&
      p.opportunityCooldownMs >= 1000 &&
      p.maxSlippageBps <= 100 &&
      p.paperFeeBps <= 100 &&
      p.maxRecoveryCostBps <= 1000
    )
  )
    throw fault(
      "FX_INVALID_POLICY",
      "Límites FX fuera del rango operativo.",
      400,
    );
  if (
    !Array.isArray(p.allowedBridgeAssets) ||
    p.allowedBridgeAssets.length > 8 ||
    p.allowedBridgeAssets.some(
      (a) => !/^[A-Z0-9]{2,16}$/.test(a) || CORE.includes(a),
    )
  )
    throw fault("FX_INVALID_POLICY", "Puentes inválidos.", 400);
  for (const key of ["enabled", "autoDiscoverBridges", "allowEmergencyMarket"])
    if (typeof p[key] !== "boolean")
      throw fault("FX_INVALID_POLICY", `${key} debe ser booleano.`, 400);
  if (
    Object.keys(p.inventoryTargets).some((a) => !CORE.includes(a)) ||
    CORE.some(
      (a) => !(p.inventoryTargets[a] > 0 && p.inventoryTargets[a] < 1),
    ) ||
    Math.abs(CORE.reduce((s, a) => s + Number(p.inventoryTargets[a]), 0) - 1) >
      1e-8
  )
    throw fault(
      "FX_INVALID_POLICY",
      "Targets ARS/USDT/USDC deben sumar 1.",
      400,
    );
  return p;
}
module.exports = { CORE, defaults, policy, fault };
