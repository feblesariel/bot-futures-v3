const db = require('../models');
const { active } = require('./environment');
const { factoryPolicy } = require('./policy');
const { validateRiskPolicy } = require('./policy-validation');
const fault = (message, code) => Object.assign(Error(message), { code, status: 409 });

// Administrative policy replacement only. Never use resetPaper/clearContext,
// reconciliation, accounting or exchange methods here.
async function restoreDefaults(engine, research, request = {}) {
  if (engine.contextBusy || engine.starting || engine.stopping || engine.closeAll?.busy || engine.execution?.lock || engine.maintenancePromise)
    throw fault('Espere a que termine la operación en curso.', 'CONTEXT_BUSY');
  if (research?.running) throw fault('Espere a que termine Research.', 'RESEARCH_BUSY');
  if (request.confirmation !== 'RESTORE DEFAULTS') throw fault('Confirme la restauración de configuración.', 'CONFIRMATION_REQUIRED');
  engine.contextBusy = true;
  try {
    const result = await db.sequelize.transaction(async transaction => {
      const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
      if (bot.state !== 'STOPPED') throw fault('El motor debe estar detenido.', 'ENGINE_MUST_STOP');
      if (request.mode !== bot.mode || Number(request.revision) !== Number(bot.revision))
        throw fault('El contexto o la configuración cambió. Actualice antes de confirmar.', 'CONFIG_CONTEXT_CHANGED');
      if (research?.running || await db.BacktestRun.count({ where: { status: 'RUNNING' }, transaction }))
        throw fault('Hay un trabajo incompatible en curso.', 'RESEARCH_BUSY');
      if (await db.Position.count({ where: { mode: bot.mode, managedByBot: true, status: [...active, 'MANUAL_REVIEW_REQUIRED'] }, transaction }))
        throw fault('Hay posiciones propias abiertas o pendientes de reconciliación.', 'MANAGED_POSITION_OPEN');
      const policy = factoryPolicy();
      // Authorizations and economics are operational state, never defaults.
      policy.allocatedCapital = bot.policy.allocatedCapital;
      // Context-specific costs belonging to the other mode remain untouched.
      const excluded = bot.mode === 'LIVE' ? require('./policy-context').PAPER_ONLY : require('./policy-context').LIVE_ONLY;
      for (const key of excluded) if (Object.hasOwn(bot.policy, key)) policy[key] = bot.policy[key];
      validateRiskPolicy(policy, { allowUnallocatedCapital: bot.mode === 'LIVE' });
      await bot.update({ policy, revision: Number(bot.revision) + 1 }, { transaction });
      await db.Event.create({ mode: bot.mode, type: 'POLICY_DEFAULTS_RESTORED', level: 'INFO', message: 'Configuración predeterminada restaurada; datos económicos conservados.', metadata: { mode: bot.mode, revision: bot.revision, financialReset: false } }, { transaction });
      return { success: true, mode: bot.mode, revision: bot.revision, policy };
    });
    // Discard only transient setup/cache state from the previous policy.
    // Keep cooldown deadlines and every persisted Opportunity/Decision.
    const cooldowns=[...(engine.strategies?.contexts?.values() || [])].map(context=>[context,context.cooldownUntil]);
    engine.strategies?.invalidate();
    for(const [context,until] of cooldowns)if(until>Date.now())context.setCooldown(until);
    engine.opportunities?.clear();
    engine.cachedLearning=null;
    return result;
  } finally { engine.contextBusy = false; }
}
module.exports = { restoreDefaults };
