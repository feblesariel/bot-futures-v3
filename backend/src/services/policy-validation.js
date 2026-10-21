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
  topN: { exclusiveMinimum: 0, max: 2000, integer: true },
  watchN: { exclusiveMinimum: 0, max: 2000, integer: true },
  wsConnections: { min: 2, max: 16, integer: true },
  minQuoteVolume: { min: 5000000 },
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
  minRiskReward: {min:1.5},
  opportunityTtlMinutes: {exclusiveMinimum:0},
  symbolCooldownMinutes: {min:0},
  minimumEffectiveRiskFraction: { exclusiveMinimum: 0, max: 1 },
  correlationThreshold: { exclusiveMinimum: 0, max: 1 },
  minimumSampleSize: { exclusiveMinimum: 0, integer: true },
  learningWindowTrades: { exclusiveMinimum: 0, integer: true },
  learningHalfLifeDays: { exclusiveMinimum: 0 },
  maxFundingAbs: { min: 0 },
};

const rsiBounds={longExtremeThreshold:{min:0,maxField:'longMediumThreshold',maxFieldExclusive:true},longMediumThreshold:{minField:'longExtremeThreshold',minFieldExclusive:true,maxField:'oversold',maxFieldExclusive:true},oversold:{minField:'longMediumThreshold',minFieldExclusive:true},overbought:{maxField:'shortMediumThreshold',maxFieldExclusive:true},shortMediumThreshold:{minField:'overbought',minFieldExclusive:true,maxField:'shortExtremeThreshold',maxFieldExclusive:true},shortExtremeThreshold:{max:100,minField:'shortMediumThreshold',minFieldExclusive:true}};
// Only effective September strategy parameters; financial limits above stay intact.
const strategyLimits={minScore:{min:1,max:100},pullbackAtr:{exclusiveMinimum:0},recoveryRsiLong:{min:0,max:100},recoveryRsiShort:{min:0,max:100},minVolumeRatio:{min:0},stopAtrBuffer:{exclusiveMinimum:0},maxCompression:{exclusiveMinimum:0},maxExtensionAtr:{exclusiveMinimum:0},extremeValidityMinutes:{exclusiveMinimum:0},cooldownMinutes:{min:0},fixedTrail:{exclusiveMinimum:0},trailMin:{exclusiveMinimum:0},trailMed:{exclusiveMinimum:0},trailMax:{exclusiveMinimum:0},partialAtR:{exclusiveMinimum:0},breakEvenAtR:{exclusiveMinimum:0},trailingAtR:{min:0},trailingAtr:{exclusiveMinimum:0},maxHoldingMinutes:{exclusiveMinimum:0},timeStopHours:{exclusiveMinimum:0},targetR:{exclusiveMinimum:0},partialFraction:{exclusiveMinimum:0,exclusiveMaximum:1}};
const strategyExitLimits={targetR:strategyLimits.targetR,partialFraction:strategyLimits.partialFraction};
Object.assign(strategyLimits,{
  partialAtR:{exclusiveMinimum:0,maxField:'targetR',maxFieldExclusive:true},
  targetR:{exclusiveMinimum:0,minField:'partialAtR',minFieldExclusive:true},
  remainingFraction:{exclusiveMinimum:0,exclusiveMaximum:1},
  breakEvenAtR:{exclusiveMinimum:0,minField:'partialAtR',maxField:'targetR',maxFieldExclusive:true},
  breakEvenStopR:{min:0,maxField:'breakEvenAtR',maxFieldExclusive:true},
});
function policyIssues(policy, { allowUnallocatedCapital = false } = {}) {
  const issues = [], issue=(field,message)=>issues.push({field,message,rule:'STRATEGIC_POLICY'});
  const scanner = require('./scanner-scope').settings(policy);
  if (!['ALL_ELIGIBLE','TOP_N'].includes(scanner.activeScope)) issue('activeScope','Seleccione TODOS LOS ELEGIBLES o TOP N.');
  if (!['AUTOMATIC','MANUAL'].includes(scanner.wsDistribution)) issue('wsDistribution','Seleccione distribución automática o manual.');
  if(typeof policy.learningConfidenceAware!=='boolean')issue('learningConfidenceAware','Debe ser booleano.');
  if(!require('./strategy-policy-update').readiness(policy).ready)issue('strategyModel','La configuración estratégica requiere actualización explícita con STOP.');
  for(const [field,min,max]of [['marginReservePct',15,30],['positionMarginTargetPct',20,35]])if(typeof policy[field]!=='number'||!Number.isFinite(policy[field])||policy[field]<min||policy[field]>max)issue(field,'Reserva/concentración prudencial inválida.');
  for(const [name,defaults]of Object.entries(require('./policy').strategyDefaults)){
    const c=policy.strategyPolicies?.[name];if(!c){issue(name,'Falta configuración estratégica.');continue;}
    for(const [key,value]of Object.entries(defaults))if(typeof c[key]!==typeof value||typeof value==='number'&&!Number.isFinite(c[key]))issue(name+'.'+key,'Tipo o valor estratégico inválido.');
    for(const [field,limit]of Object.entries(strategyLimits))if(c[field]!=null){
      const value=c[field];
      if(typeof value!=='number'||!Number.isFinite(value)||(limit.min!=null&&value<limit.min)||(limit.max!=null&&value>limit.max)||(limit.exclusiveMinimum!=null&&value<=limit.exclusiveMinimum)||(limit.exclusiveMaximum!=null&&value>=limit.exclusiveMaximum))issue(name+'.'+field,'Invalid strategic parameter.');
    }
    if(c.confirmationMode!=='CURRENT_CONDITIONS'||c.exitMode!=='HARD_TARGET'||!['ATR','SWING'].includes(c.trailingMode))issue(name,'Use current 5m conditions, native final target and structural/ATR trailing.');
    if(c.setupTimeframe!=='5m')issue(name+'.setupTimeframe','El timeframe operativo vigente es 5m.');
    for(const message of require('./strategy-profit-plan').issues(c))issue(name,message);
    if(!(c.targetR>c.partialAtR))issue(name+'.partialAtR','Partial must precede the final target.');
    if(name==='MEAN_REVERSION'&&!(0<=c.longExtremeThreshold&&c.longExtremeThreshold<c.longMediumThreshold&&
      c.longMediumThreshold<c.oversold&&c.oversold<c.overbought&&c.overbought<c.shortMediumThreshold&&
      c.shortMediumThreshold<c.shortExtremeThreshold&&c.shortExtremeThreshold<=100))issue(name+'.rsi','Umbrales RSI desordenados o fuera de 0–100.');
  }
  for (const [field, limit] of Object.entries(policyLimits)) {
    const raw = field === 'wsConnections' ? scanner.wsConnections : policy[field], value = Number(raw ?? 0);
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

module.exports = { rsiBounds, strategyLimits, strategyExitLimits, policyLimits, policyIssues, validateRiskPolicy };
