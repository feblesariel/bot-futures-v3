const {defaults,mergePolicy,factoryPolicy}=require('./policy');
const PAPER_ONLY=['paperFeePct','paperSlippagePct','paperAdaptiveSlippageMaxPct'];
const LIVE_ONLY=['liveFeeEstimatePct'];
const LIVE_API_DERIVED=['walletBalance','marginBalance','availableBalance','unrealizedProfit','positionInitialMargin','openOrderInitialMargin','commission','commissionAsset','commissionRate','makerCommissionRate','takerCommissionRate','fundingIncome','tickSize','stepSize','minQty','maxQty','minNotional','leverageBrackets','exchangeFilters','positionAmt','orderId'];
const READ_ONLY_RUNTIME=['policyFingerprint','scoreWeights','strategyModel','strategyRevision','mode','state','paperBalance','paperInitialEquity','engineState','systemHealth','Orders','Fills','Positions','Events'];
const SHARED=[...Object.keys(defaults).filter(key=>!PAPER_ONLY.includes(key)&&!LIVE_ONLY.includes(key)&&key!=='exitRules'&&!READ_ONLY_RUNTIME.includes(key)),'reinvestmentMode'];
const category=key=>PAPER_ONLY.includes(key)?'PAPER_ONLY':LIVE_ONLY.includes(key)?'LIVE_ONLY':LIVE_API_DERIVED.includes(key)?'LIVE_API_DERIVED':READ_ONLY_RUNTIME.includes(key)||key==='exitRules'?'READ_ONLY_RUNTIME':SHARED.includes(key)?'SHARED':null;
const fields=Object.fromEntries([...new Set([...SHARED,...PAPER_ONLY,...LIVE_ONLY,...LIVE_API_DERIVED,...READ_ONLY_RUNTIME,'exitRules'])].map(key=>[key,{category:category(key),source:LIVE_API_DERIVED.includes(key)?'BINANCE':PAPER_ONLY.includes(key)?'PAPER_SIMULATION':LIVE_ONLY.includes(key)?'V3_SAFETY_ESTIMATE':READ_ONLY_RUNTIME.includes(key)?'RUNTIME':'V3_POLICY',editable:['PAPER_ONLY','LIVE_ONLY','SHARED'].includes(category(key))}]));
function validatePolicyPayload(body,current,targetMode) {
  const values=body?.policy || {};
  if(values.strategyPolicies != null)for(const [name,rules] of Object.entries(values.strategyPolicies)){
    const allowed=require('./policy').strategyDefaults[name];
    if(!allowed||!rules||typeof rules!=='object'||Array.isArray(rules)||Object.keys(rules).some(key=>!Object.hasOwn(allowed,key)))
      throw Object.assign(Error('Parámetros estratégicos obsoletos o desconocidos.'),{status:400,code:'INVALID_STRATEGY_FIELDS'});
  }
  for(const key of Object.keys(values)) {
    // Legacy clients may echo the retired values; normalization discards them.
    if(require('./policy').retiredMarginFields.includes(key))continue;
    const kind=category(key);
    if(!kind)throw Object.assign(Error(`Campo de política no reconocido: ${key}.`),{status:400,code:'UNKNOWN_POLICY_FIELD'});
    if(kind==='LIVE_API_DERIVED'||kind==='READ_ONLY_RUNTIME'&&key!=='exitRules')throw Object.assign(Error(`El campo ${key} proviene de Binance o del estado del sistema y es de sólo lectura.`),{status:400,code:'POLICY_FIELD_READ_ONLY'});
    if(key==='exitRules'&&JSON.stringify(values[key])!==JSON.stringify(current?.exitRules))throw Object.assign(Error('exitRules es un alias de compatibilidad; edite strategyPolicies.'),{status:400,code:'POLICY_FIELD_READ_ONLY'});
    if((kind==='PAPER_ONLY'&&targetMode==='LIVE'||kind==='LIVE_ONLY'&&targetMode==='PAPER')&&JSON.stringify(values[key])!==JSON.stringify(current?.[key]))
      throw Object.assign(Error(`${key} no se puede modificar en modo ${targetMode}.`),{status:409,code:'POLICY_MODE_MISMATCH'});
  }
  for(const key of LIVE_API_DERIVED)if(Object.prototype.hasOwnProperty.call(body||{},key))throw Object.assign(Error(`${key} es un dato Binance de sólo lectura.`),{status:400,code:'POLICY_FIELD_READ_ONLY'});
}
function contextPolicy(bot,targetMode,patch={}){
  const base=targetMode===bot.mode?bot.policy:bot.environmentPolicies?.[targetMode]?.policy||{...factoryPolicy(targetMode),allocatedCapital:targetMode==='PAPER'?Number(bot.paperBalance):0};
  const common=require('./shared-strategy-policy');
  if(common.installed(bot))common.assertReady(bot);
  return mergePolicy({...base,...(common.installed(bot)?bot.environmentPolicies.sharedStrategies.values:{}),...patch});
}
// Only explicit configuration transactions call this. Reads never repair DB
// copies, upgrade snapshots, authorize capital or change the selected preset.
function savedEnvironments(bot,policy=bot.policy,mode=bot.mode,settlementAsset=bot.settlementAsset){
  return require('./shared-strategy-policy').environments(bot,policy,mode,settlementAsset);
}
function assertRevision(bot,revision){
  if(revision==null||!Number.isSafeInteger(Number(revision))||Number(revision)!==Number(bot.revision))
    throw Object.assign(Error('La configuración cambió o falta su revisión. Recargue antes de guardar.'),{code:'CONFIG_CONTEXT_CHANGED',status:409});
}
module.exports={fields,category,PAPER_ONLY,LIVE_ONLY,SHARED,LIVE_API_DERIVED,READ_ONLY_RUNTIME,validatePolicyPayload,contextPolicy,savedEnvironments,assertRevision};
