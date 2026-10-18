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

const contextBounds={min:0,max:1};
const rsiBounds={longExtremeThreshold:{min:0,maxField:'longMediumThreshold',maxFieldExclusive:true},longMediumThreshold:{minField:'longExtremeThreshold',minFieldExclusive:true,maxField:'oversold',maxFieldExclusive:true},oversold:{minField:'longMediumThreshold',minFieldExclusive:true},overbought:{maxField:'shortMediumThreshold',maxFieldExclusive:true},shortMediumThreshold:{minField:'overbought',minFieldExclusive:true,maxField:'shortExtremeThreshold',maxFieldExclusive:true},shortExtremeThreshold:{max:100,minField:'shortMediumThreshold',minFieldExclusive:true}};
const runnerLimits={safetyTargetR:{minField:'targetR',max:20},partialAtR:{exclusiveMinimum:0},breakEvenAtR:{exclusiveMinimum:0},trailingAtR:{minField:'partialAtR'}};
const strategyBounds = [['minScore',1,100],['recoveryFreshnessMinutes',1,60],['minParticipationRatio',.05,1],['confirmationSeconds',1,300],['minVolumePaceElapsedSeconds',30,300],['minPullbackDepthAtr',.1,5],['minPullbackDurationSeconds',1,3600],['minAtrExpansionRatio',.1,5],['minBodyToRange',.1,1],['minCloseLocation',.5,1]];
const strategyExitLimits={targetR:{exclusiveMinimum:1},stopAtrBuffer:{exclusiveMinimum:0},partialFraction:{exclusiveMinimum:0,exclusiveMaximum:1},timeStopHours:{exclusiveMinimum:0},maxHoldingHours:{min:0,max:24}};
const strategyLimits={...Object.fromEntries(strategyBounds.map(([field,min,max])=>[field,{min,max}])),...strategyExitLimits,viabilityCloseLocation:{min:.25,maxField:'minCloseLocation',maxFieldExclusive:true},minExtensionAtr:{min:.15,maxField:'maxExtensionAtr'},maxRangePositionLong:{exclusiveMinimum:0,max:.4},minRangePositionShort:{min:.6,exclusiveMaximum:1},pullbackAtr:{exclusiveMinimum:0},maxExtensionAtr:{exclusiveMinimum:0}};
const scalpBounds=[['timeStopMinutes',5,45],['maxHoldingMinutes',10,60],['continuationReviewMinutes',5,20],['continuationMinMfeR',.25,1],['localStopBufferAtr',.05,.5],['minLocalStopAtr',.2,1],['maxLocalStopAtr',.5,2],['maxTargetAtr5m',1,4],['microMinBodyRatio',.2,.8],['microMinCloseLocation',.55,.95],['microMinRangeAtr',.05,.5],['microMaxRangeAtr',.5,2],['microMinVolumeRatio',.2,2],['microMaxAgeSeconds',15,120]];
Object.assign(strategyLimits,Object.fromEntries(scalpBounds.map(([field,min,max])=>[field,{min,max}])),{minLocalPullbackAtr:{min:.4,max:1.5},partialAtR:{min:0}});
function policyIssues(policy, { allowUnallocatedCapital = false } = {}) {
  const issues = [];
  const issue=(field,message)=>issues.push({field,message,rule:'STRATEGIC_POLICY'});
  if((!Number.isFinite(Number(policy.regimeMinTimeframeEfficiency))||Number(policy.regimeMinTimeframeEfficiency)<.1||Number(policy.regimeMinTimeframeEfficiency)>1))issue('regimeMinTimeframeEfficiency','El piso de eficiencia 1h debe estar entre 0.10 y 1.');
  {
    for(const field of ['regimeMinSeparationAtr','regimeMinEfficiency'])if(!Number.isFinite(Number(policy[field]))||Number(policy[field])<contextBounds.min||Number(policy[field])>contextBounds.max)issue(field,'Calidad mínima de régimen fuera de rango 0–1.');
    if(typeof policy.learningConfidenceAware!=='boolean')issue('learningConfidenceAware','Debe ser booleano.');
    if(policy.strategyModel!=null&&policy.strategyModel!==require('./scalping').MODEL)issue('strategyModel','Modelo experimental desconocido.');
    const scalp=require('./scalping').enabled(policy);
    if(scalp)for(const [field,min,max] of [['marginReservePct',15,30],['positionMarginTargetPct',20,35]])if(typeof policy[field]!=='number'||!Number.isFinite(policy[field])||policy[field]<min||policy[field]>max)issue(field,'Reserva/concentración prudencial inválida.');
    for(const [name,c] of Object.entries(policy.strategyPolicies||{})){
      if(scalp){
        for(const [field,min,max]of scalpBounds)if(typeof c[field]!=='number'||!Number.isFinite(c[field])||c[field]<min||c[field]>max)issue(name+'.'+field,`${field} fuera de rango ${min}–${max}.`);
        if(c.timeStopMinutes>c.maxHoldingMinutes||c.continuationReviewMinutes>c.timeStopMinutes||c.minLocalStopAtr>c.maxLocalStopAtr||c.microMinRangeAtr>c.microMaxRangeAtr)issue(name,'Plazos o geometría local incompatibles.');
        if(c.partialAtR<0||!Number.isFinite(c.partialAtR))issue(name+'.partialAtR','Use 0 para salida completa o un R positivo.');
        if(c.trailingTimeframe!=='5m'||c.exitMode!=='HARD_TARGET')issue(name,'Scalping requiere trailing local 5m y target nativo final.');
        if(c.trailingMode!=='ATR'||c.confirmationMode!=='PERSISTENCE')issue(name,'Scalping evalúa el precio actual, CLOSED 1m y trailing ATR5m.');
        for(const field of ['targetR','partialFraction','breakEvenAtR','trailingAtR','trailingAtr'])if(c[field]!=null&&(!Number.isFinite(c[field])||c[field]<=0||(field==='partialFraction'&&c[field]>=1)))issue(name+'.'+field,'Parámetro de salida inválido.');
        if(c.partialAtR===0&&c.breakEvenAfterPartial===true)issue(name+'.breakEvenAfterPartial','Sin parcial no puede exigirse su confirmación para BE.');
        const specific=name==='BREAKOUT'?[['maxCompression',.3,1.2],['maxExtensionAtr',.15,1.5]]:name==='MEAN_REVERSION'?[['extremeValidityMinutes',1,30]]:[];
        for(const [field,min,max]of specific)if(typeof c[field]!=='number'||!Number.isFinite(c[field])||c[field]<min||c[field]>max)issue(name+'.'+field,`${field} fuera de rango ${min}–${max}.`);
        if(name==='TREND_PULLBACK'&&!(c.minLocalPullbackAtr>=.4&&c.minLocalPullbackAtr<=1.5))issue(name+'.minLocalPullbackAtr','Profundidad local fuera de rango 0.4–1.5.');
        if(name==='TREND_PULLBACK'&&c.minPullbackDurationSeconds<90)issue(name+'.minPullbackDurationSeconds','Pullback local requiere al menos 90 segundos observados.');
      }
      if(c.breakEvenAfterPartial!=null&&typeof c.breakEvenAfterPartial!=='boolean')issue(name+'.breakEvenAfterPartial','Debe ser booleano.');
      if(c.maxHoldingHours!=null&&(!Number.isFinite(Number(c.maxHoldingHours))||typeof c.maxHoldingHours==='boolean'||c.maxHoldingHours===''||Number(c.maxHoldingHours)<0||Number(c.maxHoldingHours)>24||Number(c.maxHoldingHours)>0&&Number(c.maxHoldingHours)<Number(c.timeStopHours)))issue(name+'.maxHoldingHours','El máximo debe ser 0 (sin límite) o estar entre timeStopHours y 24 horas.');
      if(name==='TREND_PULLBACK'&&c.recoveryFreshnessMinutes==null)issue(name+'.recoveryFreshnessMinutes','La recuperación requiere una vigencia máxima explícita.');
      if(name==='BREAKOUT'&&(!Number.isFinite(Number(c.viabilityCloseLocation)) || Number(c.viabilityCloseLocation)<.25 || Number(c.viabilityCloseLocation)>=Number(c.minCloseLocation)))issue(name+'.viabilityCloseLocation','El piso de viabilidad debe ser al menos 0.25 e inferior a la referencia de calidad.');
      if(name==='BREAKOUT'&&(!Number.isFinite(Number(c.minExtensionAtr))||Number(c.minExtensionAtr)<.15||Number(c.minExtensionAtr)>Number(c.maxExtensionAtr)))issue(name+'.minExtensionAtr','La extensión mínima debe ser al menos 0.15 ATR e inferior o igual al máximo.');
      if(name==='MEAN_REVERSION'&&(!Number.isFinite(Number(c.maxRangePositionLong))||!Number.isFinite(Number(c.minRangePositionShort))||!(c.maxRangePositionLong>0&&c.maxRangePositionLong<=.4&&c.minRangePositionShort>=.6&&c.minRangePositionShort<1)))issue(name+'.rangePosition','Los extremos viables requieren LONG >0 y <=0.40; SHORT >=0.60 y <1.');
      if(!['PERSISTENCE','CANDLE_CLOSE','STRUCTURAL'].includes(c.confirmationMode))issue(name+'.confirmationMode','Modo de confirmación inválido.');
      if(c.confirmationMode==='STRUCTURAL'&&name!=='TREND_PULLBACK')issue(name+'.confirmationMode','La confirmación estructural corresponde a Trend Pullback.');
      for(const [field,min,max] of strategyBounds)if(c[field]!=null&&(!Number.isFinite(Number(c[field]))||c[field]<min||c[field]>max))issue(name+'.'+field,`${field} fuera de rango ${min}–${max}.`);
      if(name==='TREND_PULLBACK'&&['requireStructuralSwing','allowEma50StructureFallback'].some(field=>typeof c[field]!=='boolean'))issue(name,'Política estructural debe ser explícita.');
      if(!['HARD_TARGET','PARTIAL_RUNNER'].includes(c.exitMode))issue(name+'.exitMode','Política de salida inválida.');
      if(c.exitMode==='PARTIAL_RUNNER'&&(name==='MEAN_REVERSION'||!(c.safetyTargetR>=c.targetR&&c.safetyTargetR<=runnerLimits.safetyTargetR.max)||!(c.partialAtR>runnerLimits.partialAtR.exclusiveMinimum&&c.partialFraction>0&&c.partialFraction<1&&c.breakEvenAtR>runnerLimits.breakEvenAtR.exclusiveMinimum&&c.trailingAtR>=c.partialAtR)))issue(name+'.exitMode','Runner requiere parcial, BE, trailing y target distante de seguridad.');
    }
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

module.exports = { contextBounds, rsiBounds, runnerLimits, strategyLimits, strategyExitLimits, policyLimits, policyIssues, validateRiskPolicy };
