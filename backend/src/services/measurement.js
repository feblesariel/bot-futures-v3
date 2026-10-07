const { Op, where, json, fn } = require('sequelize');

// Reporting metadata lives in existing JSON columns; no LIVE migration or
// historical rewrite is needed. Unmarked historical rows belong to generation 1.
async function measurementContext(bot, transaction) {
  if (bot.accountingPeriod) return bot;
  const stage = bot.mode === 'LIVE' ? await require('./accounting').capitalStage(bot, transaction) : null;
  const accountingPeriod = { generation: bot.mode === 'PAPER' ? Number(bot.paperGeneration) || 1 :
    Number(String(stage?.accountKey || '').split(':').at(-1)) || 1, startedAt: stage?.startedAt || bot.paperAccountStartedAt || null };
  return { ...(bot.toJSON ? bot.toJSON() : bot), accountingPeriod };
}

function measurementWhere(bot, entity, allHistory = false) {
  const scope = { mode: bot.mode, settlementAsset: bot.settlementAsset };
  if (allHistory) return scope;
  const generation = Number(bot.accountingPeriod?.generation || 1);
  if (entity === 'Position' && bot.mode === 'PAPER') return { ...scope, paperGeneration: Number(bot.paperGeneration) };
  const column = { Position: 'thesis', Opportunity: 'decisionHistory', Decision: 'proposal' }[entity];
  // Generation 1 includes legacy records. New generations use explicit,
  // immutable ownership of the reporting period, never the closing date.
  if (column && generation > 1) scope[Op.and] = [where(fn('COALESCE', json(`${column}.accountingPeriod.generation`), 1), generation)];
  return scope;
}

module.exports = { measurementContext, measurementWhere };
