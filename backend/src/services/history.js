const db = require('../models');
const {literal}=require('sequelize');
const { scope } = require('./environment');

// Sort only narrow IDs, never position JSON blobs or a join product of fills
// and orders. Details are loaded on demand by /positions/:id.
async function historyPage(bot, query = {}) {
  return db.sequelize.transaction({ isolationLevel: 'REPEATABLE READ', readOnly: true }, transaction => historyPageRead(bot, query, transaction));
}
async function historyPageRead(bot, query, transaction) {
  const asOf = new Date().toISOString();
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.pageSize, 10) || 20));
  const where = { ...scope(bot), managedByBot: true, status: 'CLOSED' };
  if (bot.mode === 'PAPER') where.paperGeneration = Number(bot.paperGeneration);
  const total = await db.Position.count({ where, transaction });
  const ids = await db.Position.findAll({ attributes: ['id'], where, order: [['closedAt', 'DESC'], ['id', 'DESC']], offset: (page - 1) * pageSize, limit: pageSize, raw: true, transaction });
  const found = ids.length ? await db.Position.findAll({ where: { ...where, id: ids.map(p => p.id) }, attributes: { exclude: ['thesis', 'policySnapshot', 'versionSnapshot', 'exchangeSnapshot', 'fundingState'], include: ['margin','notional','quantity'].map(field=>[literal("JSON_UNQUOTE(JSON_EXTRACT(`thesis`, '$.initialExecution."+field+"'))"),'initial'+field[0].toUpperCase()+field.slice(1)]) }, transaction }) : [];
  const byId = new Map(found.map(p => [p.id, p]));
  return { rows: ids.map(p => byId.get(p.id)).filter(Boolean), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), asOf };
}
module.exports = { historyPage };
