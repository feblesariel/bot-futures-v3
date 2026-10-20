// One editable strategy configuration. Version markers are audit metadata.
// Reads only prepare a preview; persistence requires an explicit STOPPED update.
const { MODEL, overrides } = require('./scalping');
const strategicFields = ['strategyPolicies', 'marginReservePct', 'positionMarginTargetPct', 'minScore', 'opportunityTtlMinutes', 'symbolCooldownMinutes'];
const fault = (message, code) => Object.assign(Error(message), { code, status: 409, postNotSent: true });
const transitioning = engine => Boolean(engine.starting || engine.startPromise || engine.stopping || engine.closeAll?.busy ||
  engine.execution?.lock || engine.execution?.closing?.size || engine.manualPositionActions || engine.decisionBusy ||
  engine.scanPromise || engine.decidePromise || engine.maintenancePromise);
function readiness(policy) {
  const complete = policy?.strategyModel === MODEL && policy?.strategyRevision===require('./live-fees').REVISION && strategicFields.every(key => policy[key] != null) &&
    Object.entries(overrides).every(([name, fields]) => Object.keys(fields).every(key => Object.hasOwn(policy.strategyPolicies?.[name] || {}, key))) &&
    require('./strategy-profit-plan').matches(policy) && Object.values(policy.strategyPolicies).every(c=>c.setupTimeframe==='5m') &&
    policy.algorithmContract?.entryPlanConstruction===require('./algorithm-contract').entryPlanConstruction;
  return { ready: complete, updateRequired: !complete, code: complete ? null : 'STRATEGY_POLICY_UPDATE_REQUIRED',
    message: complete ? null : 'La configuración estratégica requiere actualización. Use STOP y confirme Guardar cambios en Estrategias antes de admitir nuevas entradas.' };
}
function assertCurrent(policy) {
  const state = readiness(policy);
  if (!state.ready) throw fault(state.message, state.code);
}
function configuration(policy) {
  const factory = require('./policy').factoryPolicy();
  const local = policy?.strategyModel === MODEL && policy?.strategyRevision===require('./live-fees').REVISION;
  const recovered=policy?.strategyRevision==='SEPTEMBER_RULES_C54C5D7';
  const managementFields=new Set(require('./strategy-profit-plan').fields),currentManagement=require('./strategy-profit-plan').matches(policy);
  // Explicit adoption only: a saved 15m buffer/extension must not silently
  // acquire 5m units on restart. Preserve other user settings and all finances.
  const timeframeChangedFields=new Set(['setupTimeframe','stopAtrBuffer','maxCompression','maxExtensionAtr']);
  const breakoutEntryChanged=new Set(['maxExtensionAtr','minVolumeRatio']);
  const historicalPullback=policy?.strategyPolicies?.TREND_PULLBACK?.recoveryRsiLong===48&&policy?.strategyPolicies?.TREND_PULLBACK?.recoveryRsiShort===52;
  const strategyPolicies = Object.fromEntries(Object.entries(factory.strategyPolicies).map(([name, defaults]) => [name,
    Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key,
      (!timeframeChangedFields.has(key)||policy?.strategyPolicies?.[name]?.setupTimeframe==='5m') &&
      !(name==='BREAKOUT'&&breakoutEntryChanged.has(key)&&!historicalPullback) &&
      !(name==='TREND_PULLBACK'&&['stopAtrBuffer','recoveryRsiLong','recoveryRsiShort'].includes(key)&&!historicalPullback) &&
      (local&&(!managementFields.has(key)||currentManagement) || key === 'enabled' || recovered&&!managementFields.has(key)) && policy?.strategyPolicies?.[name]?.[key] != null ? policy.strategyPolicies[name][key] : value]))]));
  return { strategyPolicies, minScore:(local||recovered)?policy.minScore:factory.minScore,
    opportunityTtlMinutes:(local||recovered)?policy.opportunityTtlMinutes:factory.opportunityTtlMinutes,
    symbolCooldownMinutes:(local||recovered)?policy.symbolCooldownMinutes:factory.symbolCooldownMinutes, marginReservePct: policy?.marginReservePct ?? factory.marginReservePct,
    positionMarginTargetPct: policy?.positionMarginTargetPct ?? factory.positionMarginTargetPct };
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
  const policy = mergePolicy({ ...previous, ...configuration(previous), ...patch, strategyModel: MODEL,strategyRevision:require('./live-fees').REVISION });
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
