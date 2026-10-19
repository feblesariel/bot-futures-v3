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
  topN: { exclusiveMinimum: 0, max: 100, integer: true },
  watchN: { exclusiveMinimum: 0, max: 25, maxField: 'topN', integer: true },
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
  minimumEffectiveRiskFraction: { exclusiveMinimum: 0, max: 1 },
  correlationThreshold: { exclusiveMinimum: 0, max: 1 },
  minimumSampleSize: { exclusiveMinimum: 0, integer: true },
  learningWindowTrades: { exclusiveMinimum: 0, integer: true },
  learningHalfLifeDays: { exclusiveMinimum: 0 },
  maxFundingAbs: { min: 0 },
};

const rsiBounds={longExtremeThreshold:{min:0,maxField:'longMediumThreshold',maxFieldExclusive:true},longMediumThreshold:{minField:'longExtremeThreshold',minFieldExclusive:true,maxField:'oversold',maxFieldExclusive:true},oversold:{minField:'longMediumThreshold',minFieldExclusive:true},overbought:{maxField:'shortMediumThreshold',maxFieldExclusive:true},shortMediumThreshold:{minField:'overbought',minFieldExclusive:true,maxField:'shortExtremeThreshold',maxFieldExclusive:true},shortExtremeThreshold:{max:100,minField:'shortMediumThreshold',minFieldExclusive:true}};
const strategyBounds = [['minScore',1,100],['recoveryFreshnessMinutes',1,60],['minParticipationRatio',.05,1],['minVolumePaceElapsedSeconds',30,300],['minPullbackDurationSeconds',0,0],['minAtrExpansionRatio',.1,5],['minVolumeRatio',.05,2]];
const strategyExitLimits={targetR:{exclusiveMinimum:1},partialFraction:{exclusiveMinimum:0,exclusiveMaximum:1}};
const scalpBounds=[['timeStopMinutes',5,120],['maxHoldingMinutes',10,180],['continuationReviewMinutes',5,60],['continuationGraceMinutes',0,30],['continuationMinMfeR',.25,1],['localStopBufferAtr',.05,.5],['minLocalStopAtr',.2,1],['maxLocalStopAtr',.5,2.5],['maxTargetAtr5m',1,6],['microMinBodyRatio',.2,.8],['microMinCloseLocation',.55,.95],['microMinRangeAtr',.05,.5],['microMaxRangeAtr',.5,2],['microMinVolumeRatio',.2,2],['microMaxAgeSeconds',15,120]];
const strategyLimits={...Object.fromEntries([...strategyBounds,...scalpBounds].map(([field,min,max])=>[field,{min,max}])),...strategyExitLimits,
  minPriorImpulseAtr:{min:.8,max:3},minLocalPullbackAtr:{min:.3,max:1.4},partialAtR:{min:0},minExtensionAtr:{min:.10,maxField:'maxExtensionAtr'},maxExtensionAtr:{min:.15,max:1.5},
  maxCompression:{min:.3,max:1.2},extremeValidityMinutes:{min:1,max:30},maxRangePositionLong:{exclusiveMinimum:0,max:.4},minRangePositionShort:{min:.6,exclusiveMaximum:1}};
function policyIssues(policy, { allowUnallocatedCapital = false } = {}) {
  const issues = [], issue=(field,message)=>issues.push({field,message,rule:'STRATEGIC_POLICY'});
  if(typeof policy.learningConfidenceAware!=='boolean')issue('learningConfidenceAware','Debe ser booleano.');
  if(!require('./strategy-policy-update').readiness(policy).ready)issue('strategyModel','La configuración estratégica requiere actualización explícita con STOP.');
  for(const [field,min,max]of [['marginReservePct',15,30],['positionMarginTargetPct',20,35]])if(typeof policy[field]!=='number'||!Number.isFinite(policy[field])||policy[field]<min||policy[field]>max)issue(field,'Reserva/concentración prudencial inválida.');
  for(const [name,defaults]of Object.entries(require('./policy').strategyDefaults)){
    const c=policy.strategyPolicies?.[name];if(!c){issue(name,'Falta configuración estratégica.');continue;}
    for(const [key,value]of Object.entries(defaults))if(typeof c[key]!==typeof value||typeof value==='number'&&!Number.isFinite(c[key]))issue(name+'.'+key,'Tipo o valor estratégico inválido.');
    for(const [field,min,max]of [...strategyBounds,...scalpBounds])if(c[field]!=null&&(typeof c[field]!=='number'||!Number.isFinite(c[field])||c[field]<min||c[field]>max))issue(name+'.'+field,field+' fuera de rango '+min+'–'+max+'.');
    if(c.timeStopMinutes>c.maxHoldingMinutes||c.continuationReviewMinutes>c.timeStopMinutes||c.minLocalStopAtr>c.maxLocalStopAtr||c.microMinRangeAtr>c.microMaxRangeAtr)issue(name,'Plazos o geometría local incompatibles.');
    if(c.partialAtR<0||!Number.isFinite(c.partialAtR))issue(name+'.partialAtR','Use 0 para salida completa o un R positivo.');
    if(c.trailingTimeframe!=='5m'||c.trailingMode!=='ATR'||c.exitMode!=='HARD_TARGET'||c.confirmationMode!=='PERSISTENCE')issue(name,'Se requiere CLOSED 1m, target nativo final y trailing ATR5m.');
    for(const field of ['targetR','partialFraction','breakEvenAtR','trailingAtR','trailingAtr'])if(c[field]!=null&&(!Number.isFinite(c[field])||c[field]<=0||(field==='partialFraction'&&c[field]>=1)))issue(name+'.'+field,'Parámetro de salida inválido.');
    if(name!=='MEAN_REVERSION'&&!(c.targetR>1))issue(name+'.targetR','El target debe superar 1R.');
    if(c.partialAtR===0&&c.breakEvenAfterPartial===true)issue(name+'.breakEvenAfterPartial','Sin parcial no puede exigirse confirmación para BE.');
    if(name==='TREND_PULLBACK'&&!(c.minPriorImpulseAtr>=.8&&c.minPriorImpulseAtr<=3))issue(name+'.minPriorImpulseAtr','Impulso previo fuera de rango 0,8–3 ATR5m.');
    if(name==='TREND_PULLBACK'&&!(c.minLocalPullbackAtr>=.3&&c.minLocalPullbackAtr<=1.4))issue(name+'.minLocalPullbackAtr','Profundidad local fuera de rango 0,30–1,40 ATR5m.');
    const specific=name==='BREAKOUT'?[['maxCompression',.3,1.2],['minExtensionAtr',.10,c.maxExtensionAtr],['maxExtensionAtr',.15,1.5]]:name==='MEAN_REVERSION'?[['extremeValidityMinutes',1,30],['maxRangePositionLong',.01,.4],['minRangePositionShort',.6,.99]]:[];
    for(const [field,min,max]of specific)if(typeof c[field]!=='number'||!Number.isFinite(c[field])||c[field]<min||c[field]>max)issue(name+'.'+field,field+' fuera de rango.');
    if(name==='MEAN_REVERSION'&&!(0<=c.longExtremeThreshold&&c.longExtremeThreshold<c.longMediumThreshold&&
      c.longMediumThreshold<c.oversold&&c.oversold<c.overbought&&c.overbought<c.shortMediumThreshold&&
      c.shortMediumThreshold<c.shortExtremeThreshold&&c.shortExtremeThreshold<=100))issue(name+'.rsi','Umbrales RSI desordenados o fuera de 0–100.');
  }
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

module.exports = { rsiBounds, strategyLimits, strategyExitLimits, policyLimits, policyIssues, validateRiskPolicy };
