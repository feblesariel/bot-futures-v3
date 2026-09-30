// Existing hard limits, also published by /api/config for the settings UI.
const policyLimits = {
  allocatedCapital: { exclusiveMinimum: 0 },
  maxRiskPerTradePct: { exclusiveMinimum: 0, maxField: 'maxTotalOpenRiskPct' },
  maxTotalOpenRiskPct: { exclusiveMinimum: 0 },
  maxDailyLossPct: { exclusiveMinimum: 0 },
  maxWeeklyLossPct: { exclusiveMinimum: 0 },
  maxDrawdownPct: { exclusiveMinimum: 0 },
  maxLeverage: { exclusiveMinimum: 0, max: 20, integer: true },
  maxOpenPositions: { exclusiveMinimum: 0, max: 10, integer: true },
  topN: { exclusiveMinimum: 0, max: 50, integer: true },
  watchN: { exclusiveMinimum: 0, max: 10, maxField: 'topN', integer: true },
  minQuoteVolume: { exclusiveMinimum: 0 },
  maxSpreadPct: { exclusiveMinimum: 0 },
  minScore: { exclusiveMinimum: 0, max: 100 },
  scanMinutes: { exclusiveMinimum: 0, max: 1440 },
  maxDirectionalRiskPct: { exclusiveMinimum: 0, maxField: 'maxTotalOpenRiskPct' },
  maxStrategyRiskPct: { exclusiveMinimum: 0, maxField: 'maxTotalOpenRiskPct' },
  maxCorrelatedRiskPct: { exclusiveMinimum: 0, maxField: 'maxTotalOpenRiskPct' },
  maxSymbolRiskPct: { exclusiveMinimum: 0, maxField: 'maxRiskPerTradePct' },
  paperFeePct: { min: 0 },
  paperSlippagePct: { min: 0 },
  paperAdaptiveSlippageMaxPct: { min: 0 },
  liveFeeEstimatePct: {exclusiveMinimum:0,max:1},
  minimumEffectiveRiskFraction: { exclusiveMinimum: 0, max: 1 },
  correlationThreshold: { exclusiveMinimum: 0, max: 1 },
  minimumSampleSize: { exclusiveMinimum: 0, integer: true },
  learningWindowTrades: { exclusiveMinimum: 0, integer: true },
  learningHalfLifeDays: { exclusiveMinimum: 0 },
  maxFundingAbs: { min: 0 },
};

function policyIssues(policy, { allowUnallocatedCapital = false } = {}) {
  const issues = [];
  for (const [field, limit] of Object.entries(policyLimits)) {
    const raw = policy[field], value = Number(raw ?? 0);
    const add = (rule, message) => issues.push({ field, value: raw ?? null, rule, allowed: { ...limit, ...(limit.maxField ? { maxFieldValue: policy[limit.maxField] } : {}) }, message: `${field}=${String(raw)}: ${message}` });
    if (field === 'allocatedCapital' && allowUnallocatedCapital && raw != null && value === 0) continue;
    if (!Number.isFinite(value)) add('FINITE_NUMBER', 'debe ser un número finito.');
    else if (raw == null || raw === '' || typeof raw === 'boolean') add('REQUIRED_NUMBER', 'debe especificarse un número.');
    else if (limit.integer && !Number.isInteger(value)) add('INTEGER', 'debe ser un entero.');
    else if (limit.exclusiveMinimum != null && value <= limit.exclusiveMinimum) add('MIN_EXCLUSIVE', `debe ser mayor que ${limit.exclusiveMinimum}.`);
    else if (limit.min != null && value < limit.min) add('MIN', `debe ser mayor o igual a ${limit.min}.`);
    else if (limit.max != null && value > limit.max) add('MAX', `el máximo permitido es ${limit.max}.`);
    else if (limit.maxField && value > Number(policy[limit.maxField])) add('MAX_FIELD', `no puede superar ${limit.maxField}=${policy[limit.maxField]}.`);
  }
  return issues;
}

function validateRiskPolicy(policy, options) {
  const validationErrors = policyIssues(policy, options);
  if (validationErrors.length) throw Object.assign(Error(validationErrors.map(item => item.message).join(' ')), {
    status: 400, code: 'INVALID_POLICY', validationErrors,
  });
}

module.exports = { policyLimits, policyIssues, validateRiskPolicy };
