const presets = {
  CONSERVATIVE: {
    maxRiskPerTradePct: 0.25,
    maxTotalOpenRiskPct: 0.75,
    maxDirectionalRiskPct: 0.5,
    maxStrategyRiskPct: 0.5,
    maxCorrelatedRiskPct: 0.5,
    maxSymbolRiskPct: 0.25,
    maxDailyLossPct: 1,
    maxWeeklyLossPct: 2,
    maxDrawdownPct: 5,
    maxLeverage: 2,
    maxOpenPositions: 2,
  },
  BALANCED: {
    maxRiskPerTradePct: 0.5,
    maxTotalOpenRiskPct: 1.5,
    maxDirectionalRiskPct: 1.1,
    maxStrategyRiskPct: 0.9,
    maxCorrelatedRiskPct: 0.9,
    maxSymbolRiskPct: 0.5,
    maxDailyLossPct: 2,
    maxWeeklyLossPct: 4,
    maxDrawdownPct: 8,
    maxLeverage: 3,
    maxOpenPositions: 3,
  },
  AGGRESSIVE: {
    maxRiskPerTradePct: 1,
    maxTotalOpenRiskPct: 3,
    maxDirectionalRiskPct: 2.2,
    maxStrategyRiskPct: 1.8,
    maxCorrelatedRiskPct: 1.8,
    maxSymbolRiskPct: 1,
    maxDailyLossPct: 3,
    maxWeeklyLossPct: 6,
    maxDrawdownPct: 12,
    maxLeverage: 5,
    maxOpenPositions: 4,
  },
};
const labels = {CONSERVATIVE:'Conservador',BALANCED:'Moderado',AGGRESSIVE:'Agresivo',CUSTOM:'Personalizado'};
const controlledFields = Object.keys(presets.BALANCED);
function profileName(policy) {
  const name=policy.riskProfile;
  return presets[name] && controlledFields.every(key=>Number(policy[key])===presets[name][key]) ? name : 'CUSTOM';
}
function applyPreset(policy,name) {
  if(!presets[name])throw Object.assign(Error('Perfil de riesgo inválido.'),{status:400,code:'INVALID_RISK_PROFILE'});
  return {...policy,...presets[name],riskProfile:name};
}
module.exports={presets,labels,controlledFields,profileName,applyPreset};
