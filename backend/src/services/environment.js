const db = require('../models');
const { Op } = require('sequelize');
const { initializePaper } = require('./accounting');
const { mergePolicy } = require('./policy');
const active = ['PENDING_ENTRY', 'OPEN_UNPROTECTED', 'OPEN_PROTECTED', 'CLOSING', 'RECONCILING'];
const fault = (message, code) => Object.assign(Error(message), { code, status: 409 });
function scope(bot) { return { mode: bot.mode, settlementAsset: bot.settlementAsset }; }
function paperCapitalPolicy(bot, policy) {
  const capital=Number(bot.paperInitialEquity);
  return Number.isFinite(capital)&&capital>0?mergePolicy({...policy,allocatedCapital:capital}):mergePolicy(policy);
}
function validateAllocation(amount, available) {
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0 || Number(amount) > Math.max(0, Number(available)) + 1e-8)
    throw fault('El capital asignado debe ser positivo y no superar el disponible de Binance.', 'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
}
async function resetPaper(engine, request) {
  const bot = await engine.config();
  if (bot.mode !== 'PAPER' || bot.state !== 'STOPPED' || engine.starting || engine.contextBusy)
    throw fault('Detenga el motor en PAPER antes de reiniciar la simulación.', 'PAPER_RESET_REQUIRES_STOPPED');
  if (request.confirmation !== 'RESET PAPER') throw fault('Escriba RESET PAPER para confirmar la eliminación definitiva.', 'CONFIRMATION_REQUIRED');
  const capital = Number(request.capital), asset = String(request.settlementAsset || bot.settlementAsset).toUpperCase();
  if (!Number.isFinite(capital) || capital <= 0 || !['USDC', 'USDT'].includes(asset)) throw fault('Ingrese un capital positivo y seleccione USDC o USDT.', 'INVALID_PAPER_CAPITAL');
  const openBefore = await db.Position.count({ where: { mode: 'PAPER', status: active } });
  if (openBefore && request.discardOpenPositions !== true) throw fault('Confirme que desea descartar las posiciones PAPER abiertas.', 'PAPER_DISCARD_CONFIRMATION_REQUIRED');
  engine.contextBusy = true;
  try {
    // Wait for in-flight callbacks before removing their records. No exchange
    // calls: open simulated positions are discarded, not executed as closes.
    await engine.clearContext();
    const deleted = await db.sequelize.transaction(async transaction => {
      await bot.reload({ transaction, lock: transaction.LOCK.UPDATE });
      if (bot.state !== 'STOPPED') throw fault('El motor debe permanecer detenido.', 'ENGINE_MUST_STOP');
      const open = await db.Position.count({ where: { mode: 'PAPER', status: active }, transaction });
      if (open && request.discardOpenPositions !== true) throw fault('Confirme también que desea descartar las posiciones PAPER abiertas.', 'PAPER_DISCARD_CONFIRMATION_REQUIRED');
      const ids = (await db.Position.findAll({ attributes: ['id'], where: { mode: 'PAPER' }, transaction })).map(p => p.id);
      if (ids.length && (await db.Order.count({ where: { mode: 'LIVE', positionId: ids }, transaction }) || await db.Fill.count({ where: { mode: 'LIVE', positionId: ids }, transaction }))) throw fault('Hay vínculos inconsistentes PAPER/LIVE. No se eliminó ningún registro.', 'ENVIRONMENT_INTEGRITY');
      const opportunityIds = (await db.Opportunity.findAll({ attributes: ['id'], where: { mode: 'PAPER' }, transaction })).map(p => p.id);
      if ((opportunityIds.length && await db.Decision.count({ where: { mode: 'LIVE', opportunityId: opportunityIds }, transaction })) ||
          (ids.length && (await db.Decision.count({ where: { mode: 'LIVE', positionId: ids }, transaction }) || await db.Opportunity.count({ where: { mode: 'LIVE', positionId: ids }, transaction }))))
        throw fault('Hay vínculos de decisiones inconsistentes PAPER/LIVE. No se eliminó ningún registro.', 'ENVIRONMENT_INTEGRITY');
      const counts = {};
      // Delete children first; protect LIVE even in the presence of bad links.
      const childScope = { mode: 'PAPER' };
      for (const name of ['Fill', 'Order', 'Decision', 'Opportunity', 'Position', 'MarketSnapshot', 'BacktestRun', 'FinancialAccount', 'RiskState', 'Event'])
        counts[name] = await db[name].destroy({ where: name === 'Event' ? { mode: 'PAPER' } : childScope, transaction });
      const policies = { ...(bot.environmentPolicies || {}) };
      const policy = mergePolicy({ ...bot.policy, allocatedCapital: capital });
      // Config versions with PAPER evidence are invalidated, not promoted.
      const champion = { version: `paper-reset-${Date.now()}`, minScore: policy.minScore, scoringWeights: {}, strategyPolicies: policy.strategyPolicies, mode: 'PAPER' };
      const challenger = {};
      policies.PAPER = { policy, settlementAsset: asset, champion, challenger };
      await bot.update({ policy, settlementAsset: asset, champion, challenger, environmentPolicies: policies, revision: bot.revision + 1 }, { transaction });
      await initializePaper(bot, capital, transaction, true);
      return { ...counts, discardedOpenPositions: open };
    });
    await engine.clearContext();
    return { success: true, deleted, mode: 'PAPER', settlementAsset: asset, dashboard: await engine.snapshot() };
  } catch (error) {
    // A rolled-back reset must not strand an existing simulated position.
    try {
      await engine.config();
      const remaining = await db.Position.findAll({ where: { mode: 'PAPER', status: active } });
      if (remaining.length) await engine.market.watch([...new Set(remaining.map(p => p.symbol))]);
      await engine.restoreCooldowns();
      await engine.shadow.load();
    } catch (recoveryError) {
      await engine.events.add('PAPER_RESET_RECOVERY_FAILED', 'No se pudo restaurar el seguimiento PAPER después de cancelar el reset.', 'ERROR', { code: recoveryError.code || 'RECOVERY_FAILED' });
    }
    throw error;
  } finally { engine.contextBusy = false; }
}
async function decisionsPage(bot, query = {}) {
  if (query.environment && query.environment !== bot.mode || query.mode && query.mode !== bot.mode) throw fault('Cambie el modo para consultar el otro entorno.', 'ENVIRONMENT_MISMATCH');
  const page = Math.max(1, Math.trunc(Number(query.page) || 1)), pageSize = Math.min(100, Math.max(1, Math.trunc(Number(query.pageSize) || 20)));
  const where = scope(bot);
  for (const key of ['symbol', 'strategy', 'regime']) if (query[key]) where[key] = String(query[key]).slice(0, 80);
  if (query.outcome || query.status) where.status = (query.outcome || query.status) === 'IMPORTANT' ? { [Op.notIn]: ['NO_SETUP', 'WATCHING'] } : String(query.outcome || query.status);
  if (query.date || query.from || query.to) {
    const from = query.from || query.date, to = query.to || query.date;
    const start = from ? new Date(`${from}T00:00:00Z`) : null, end = to ? new Date(`${to}T23:59:59.999Z`) : null;
    const valid=(value,date)=>!value || /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===value;
    if (!valid(from,start) || !valid(to,end)) throw fault('Seleccione fechas válidas.', 'INVALID_DATE');
    if(start && end && start>end)throw fault('La fecha inicial no puede ser posterior a la final.','INVALID_DATE_RANGE');
    where.createdAt = { ...(start ? { [Op.gte]: start } : {}), ...(end ? { [Op.lte]: end } : {}) };
  }
  const count = await db.Decision.count({ where });
  const ids = await db.Decision.findAll({ attributes: ['id'], where, order: [['createdAt', 'DESC'], ['id', 'DESC']], limit: pageSize, offset: (page - 1) * pageSize, raw: true });
  const records = ids.length ? await db.Decision.findAll({ where: { ...where, id: ids.map(p => p.id) }, attributes: { exclude: ['features', 'scoreBreakdown', 'proposal', 'portfolio'] } }) : [];
  const indexed = new Map(records.map(r => [r.id, r]));
  return { mode: bot.mode, settlementAsset: bot.settlementAsset, rows: ids.map(p => indexed.get(p.id)).filter(Boolean), total: count, page, pageSize, pages: Math.max(1, Math.ceil(count / pageSize)) };
}
module.exports = { active, scope, resetPaper, decisionsPage, validateAllocation, paperCapitalPolicy };
