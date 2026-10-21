// One editable strategy configuration. Version markers are audit metadata.
// Reads only prepare a preview; persistence requires an explicit STOPPED update.
const { MODEL, overrides } = require('./scalping');
const strategicFields = ['strategyPolicies', 'marginReservePct', 'positionMarginTargetPct', 'minScore', 'opportunityTtlMinutes', 'symbolCooldownMinutes'];
const fault = (message, code) => Object.assign(Error(message), { code, status: 409, postNotSent: true });
const transitioning = engine => Boolean(engine.starting || engine.startPromise || engine.stopping || engine.closeAll?.busy ||
  engine.execution?.lock || engine.execution?.closing?.size || engine.manualPositionActions || engine.decisionBusy ||
  engine.scanPromise || engine.decidePromise || engine.maintenancePromise);
function readiness(policy) {
  // Pre-flag policies retain their enabled timer; a read never upgrades them.
  const complete = policy?.strategyModel === MODEL && policy?.strategyRevision===require('./live-fees').REVISION && strategicFields.every(key => policy[key] != null) &&
    Object.entries(overrides).every(([name, fields]) => Object.keys(fields).every(key => key==='timeStopEnabled'||Object.hasOwn(policy.strategyPolicies?.[name] || {}, key))) &&
    require('./strategy-profit-plan').matches(policy) && Object.values(policy.strategyPolicies).every(c=>c.setupTimeframe==='5m') &&
    policy.algorithmContract?.entryPlanConstruction===require('./algorithm-contract').entryPlanConstruction;
  return { ready: complete, updateRequired: !complete, code: complete ? null : 'STRATEGY_POLICY_UPDATE_REQUIRED',
    message: complete ? null : 'La configuración estratégica requiere actualización. Use STOP y confirme Guardar cambios en Estrategias antes de admitir nuevas entradas.' };
}
function assertCurrent(policy) {
  const state = readiness(policy);
  if (!state.ready) throw fault(state.message, state.code);
}
function configuration(policy={}) {
 const factory=require('./policy').factoryPolicy();
 const current=policy.strategyModel===MODEL&&policy.algorithmContract?.entryPlanConstruction===require('./algorithm-contract').entryPlanConstruction;
 const previousDefaults={TREND_PULLBACK:[.4,1.75],MEAN_REVERSION:[.5,1.5],BREAKOUT:[.3,2]};
 const strategyPolicies=Object.fromEntries(Object.entries(factory.strategyPolicies).map(([name,defaults])=>{
  const saved=policy.strategyPolicies?.[name]||{},rules={...defaults};
  if(current)Object.assign(rules,saved);
  else {
   if(typeof saved.enabled==='boolean')rules.enabled=saved.enabled;
   rules.minScore=saved.minScore??policy.minScore??defaults.minScore;
   const compatibleRsi=['overbought','oversold','dynamicEnabled','fixedTrail','shortMediumThreshold','shortExtremeThreshold','longMediumThreshold','longExtremeThreshold','trailMin','trailMed','trailMax','extremeValidityMinutes','cooldownMinutes'];
   const compatiblePullback=policy.algorithmContract?.trendPullbackTriggerModel==='SEPTEMBER_1H_4H_15M_EMA_STRUCTURE_5M_RSI48_52_ROC';
   const compatible=name==='MEAN_REVERSION'?compatibleRsi:name==='TREND_PULLBACK'&&compatiblePullback?
     ['pullbackAtr','recoveryRsiLong','recoveryRsiShort','minVolumeRatio','stopAtrBuffer']:[];
   for(const key of compatible)if(saved[key]!=null)rules[key]=saved[key];
   const known=previousDefaults[name];
   const oldFactory=saved.partialAtR===.75&&saved.partialFraction===known[0]&&saved.targetR===known[1];
   // Preview only: custom goals survive adoption; known fixed goals get 35/65.
   if(!oldFactory&&saved.partialAtR!=null&&saved.partialFraction!=null&&saved.targetR!=null){
    for(const k of ['partialAtR','partialFraction','targetR','breakEvenAtR','breakEvenStopR','breakEvenEnabled'])if(saved[k]!=null)rules[k]=saved[k];
    rules.remainingFraction=saved.remainingFraction??Number((1-rules.partialFraction).toFixed(12));
    rules.breakEvenEnabled=saved.breakEvenEnabled??Number(saved.breakEvenAtR)>0;
    if(!(rules.breakEvenAtR>0))rules.breakEvenAtR=rules.partialAtR;
   }
  }
  return [name,rules];
 }));
 return {strategyPolicies,...Object.fromEntries(strategicFields.filter(k=>k!=='strategyPolicies').map(k=>[k,policy[k]??factory[k]]))};
}
function updatedPolicy(previous, patch = {}) {
  for (const key of Object.keys(patch)) if (!strategicFields.includes(key))
    throw fault('La actualización estratégica debe guardarse separada de Risk, capital y otros cambios.', 'STRATEGY_UPDATE_ONLY');
  const { mergePolicy, strategyDefaults } = require('./policy');
  if (patch.strategyPolicies != null) for (const [name, rules] of Object.entries(patch.strategyPolicies)) {
    if (!strategyDefaults[name] || !rules || typeof rules !== 'object' || Array.isArray(rules) ||
        Object.keys(rules).some(key => !Object.hasOwn(strategyDefaults[name], key)))
      throw fault('La configuración contiene parámetros estratégicos obsoletos o desconocidos.', 'INVALID_STRATEGY_FIELDS');
  }
  const preview=configuration(previous);
  const strategyPolicies=Object.fromEntries(Object.entries(preview.strategyPolicies).map(([name,rules])=>[name,{...rules,...patch.strategyPolicies?.[name]}]));
  const policy = mergePolicy({ ...previous, ...preview, ...patch, strategyPolicies, strategyModel: MODEL,strategyRevision:require('./live-fees').REVISION });
  require('./policy-validation').validateRiskPolicy(policy, { allowUnallocatedCapital: true });
  assertCurrent(policy);
  return policy;
}
async function updateStrategies(engine, request = {}) {
  const db = require('../models'), cfg = require('../config');
  if (request.confirmation !== 'UPDATE STRATEGIES') throw fault('Confirme la actualización estratégica.', 'CONFIRMATION_REQUIRED');
  if (engine.contextBusy || transitioning(engine) || engine.databaseBlocked || cfg.databaseLeaseReady === false)
    throw fault('Espere a que termine la operación en curso.', 'CONTEXT_BUSY');
  engine.contextBusy = true;
  try {
    const result = await db.sequelize.transaction(async transaction => {
      const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
      if (bot.state !== 'STOPPED') throw fault('Detenga el motor antes de actualizar Estrategias.', 'ENGINE_MUST_STOP');
      if (request.mode !== bot.mode || request.revision == null || Number(request.revision) !== Number(bot.revision))
        throw fault('La configuración cambió. Recargue antes de confirmar.', 'CONFIG_CONTEXT_CHANGED');
      const { pendingWhere, unresolved, protective } = require('./live-execution-state');
      const orders = await db.Order.findAll({ where: { ...pendingWhere, mode: bot.mode }, attributes: ['kind','status'], transaction });
      if (orders.some(order => unresolved(order) && !(bot.mode === 'PAPER' && protective(order.kind) && order.status === 'ACTIVE')))
        throw fault('Hay órdenes propias pendientes de resolución.', 'UNRESOLVED_ORDERS');
      if(await db.Position.count({where:{mode:bot.mode,managedByBot:true,status:['PENDING_ENTRY','OPEN_UNPROTECTED','CLOSING','RECONCILING']},transaction}))
        throw fault('Hay posiciones en transición; espere su resolución.', 'POSITION_TRANSITION_PENDING');
      if (engine.databaseBlocked || cfg.databaseLeaseReady === false)
        throw fault('No se confirmó el ownership de MySQL.', 'DATABASE_LEASE_LOST');
      if(transitioning(engine))throw fault('Comenzó una operación concurrente; vuelva a confirmar.', 'CONTEXT_BUSY');
      const policy = updatedPolicy(bot.policy, request.policy);
      const before = require('./policy').policyFingerprint(bot.policy), previousRevision = Number(bot.revision);
      await bot.update({ policy, revision: previousRevision + 1 }, { transaction });
      await db.Event.create({ mode: bot.mode, type: 'STRATEGY_CONFIGURATION_UPDATED', level: 'INFO',
        message: 'Configuración estratégica vigente guardada explícitamente; snapshots y controles financieros conservados.',
        metadata: { previousRevision, revision: bot.revision, previousFingerprint: before, policyFingerprint: policy.policyFingerprint,
          strategyModel: MODEL, changedFields: strategicFields, financialReset: false } }, { transaction });
      if(transitioning(engine)||engine.databaseBlocked||cfg.databaseLeaseReady===false)
        throw fault('El estado operativo cambió durante la actualización.', 'CONTEXT_BUSY');
      return { success: true, mode: bot.mode, revision: bot.revision, policy };
    });
    const cooldowns = [...(engine.strategies?.contexts?.values() || [])].map(context => [context, context.cooldownUntil]);
    engine.strategies?.invalidate();
    for (const [context, until] of cooldowns) if (until > Date.now()) context.setCooldown(until);
    engine.opportunities?.clear();
    engine.cachedLearning = null;
    engine.entryAdmissionEpoch = (engine.entryAdmissionEpoch || 0) + 1;
    return result;
  } finally { engine.contextBusy = false; }
}
module.exports = { strategicFields, readiness, assertCurrent, configuration, updatedPolicy, updateStrategies };
