const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const { Op } = require('sequelize');
const view = service('decision-view');
const { isActiveOpportunity } = service('opportunity-lifecycle');
const bot = { mode: 'LIVE', settlementAsset: 'USDT' };
const records = [
  ['DETECTED', 'En evaluación'], ['WATCHING', 'En evaluación'], ['READY', 'En evaluación'],
  ['EXECUTED', 'Entrada ejecutada'], ['REJECTED', 'Setup rechazado'],
  ['REJECTED_LOW_SCORE', 'Score insuficiente'], ['INVALIDATED', 'Cambio de contexto'],
  ['EXPIRED', 'Expirada sin confirmar'], ['COOLDOWN', 'Cooldown vigente'],
].map(([status, reason], index) => ({ id: index + 1, ...bot, status, detectedAt: new Date(2026, 9, 1, 12, index), decisionHistory: { terminal: { code: status, reason }, lifecycle: [{ key: String(index), type: 'EVIDENCE', evidence: { value: index } }] } }));
const select = (data, where) => data.filter(item => item.mode === where.mode && item.settlementAsset === where.settlementAsset && (!where.status || (typeof where.status === 'string' ? item.status === where.status : Array.isArray(where.status) ? where.status.includes(item.status) : !where.status[Op.notIn].includes(item.status))));

test('No ejecutadas groups every non-executed terminal without altering reasons or evidence', async () => {
  const data = structuredClone(records), before = structuredClone(data), queries = [];
  data.push({ ...data[5], id: 90, mode: 'PAPER' }, { ...data[5], id: 91, settlementAsset: 'USDC' });
  resetModels({ Opportunity: {
    count: async ({ where }) => select(data, where).length,
    findAll: async query => { queries.push(query); const selected=select(data,query.where).filter(item=>!query.where.id||query.where.id.includes(item.id));if(query.order)selected.sort((a,b)=>b.detectedAt-a.detectedAt||b.id-a.id);return selected.slice(query.offset||0,(query.offset||0)+(query.limit??selected.length)).map(row); },
  } });
  const page = await view.opportunitiesPage(bot, { status: 'notExecuted', page: 1, pageSize: 20 });
  assert.deepEqual(page.rows.map(item => item.status), ['COOLDOWN', 'EXPIRED', 'INVALIDATED', 'REJECTED_LOW_SCORE', 'REJECTED']);
  assert.equal(page.total, 5);
  assert.equal(page.rows.find(item => item.status === 'EXPIRED').humanReason, view.summary(before[7]).humanReason);
  assert.equal(view.detail(data[7]).technical.reasons, 'Expirada sin confirmar');
  assert.equal(view.detail(data[6]).technical.reasons, 'Cambio de contexto');
  assert.equal(page.rows.find(item => item.status === 'REJECTED_LOW_SCORE').humanReason, 'Score insuficiente');
  assert.deepEqual(data.slice(0, records.length), before);
  assert.deepEqual(queries[0].order, [['detectedAt', 'DESC'], ['id', 'DESC']]);
  const executed = await view.opportunitiesPage(bot, { status: 'executed' });
  assert.deepEqual(executed.rows.map(item => item.id), [4]);
});

test('historical grouping uses bounded SQL pagination, stable newest-first order and context filters', async () => {
  const queries = [];
  resetModels({ Opportunity: { count: async () => 1001, findAll: async query => { queries.push(query); return []; } } });
  const page = await view.opportunitiesPage(bot, { status: 'notExecuted', page: 2, pageSize: 20, symbol: 'STXUSDT', strategy: 'TREND_PULLBACK' });
  assert.equal(page.pages, 51); assert.equal(page.total, 1001);
  assert.equal(queries[0].offset, 20); assert.equal(queries[0].limit, 20);
  assert.equal(queries[0].where.symbol, 'STXUSDT'); assert.equal(queries[0].where.strategy, 'TREND_PULLBACK');
  assert.equal(queries[0].where.mode, 'LIVE'); assert.equal(queries[0].where.settlementAsset, 'USDT');
  await view.opportunitiesPage(bot, { status: 'notExecuted', pageSize: 10000 });
  assert.equal(queries[1].limit, 100);
});

test('backend counts aggregate SQL groups using the same active predicate as Centro de mando', async () => {
  let query;
  resetModels({ Opportunity: { findAll: async value => {
    query = value;
    return records.map(item => ({ status: item.status, total: String(item.id) }));
  } } });
  const counts = await view.opportunitiesCounts(bot);
  assert.equal(counts.active, records.filter(isActiveOpportunity).reduce((sum, item) => sum + item.id, 0));
  assert.equal(counts.active, 6); assert.equal(counts.executed, 4); assert.equal(counts.notExecuted, 35);
  assert.deepEqual(query.where, bot); assert.deepEqual(query.group, ['status']); assert.equal(query.raw, true);
  assert.equal(query.attributes.length, 2); assert.equal(counts.mode, 'LIVE'); assert.equal(counts.settlementAsset, 'USDT');
  resetModels({ Opportunity: { findAll: async () => [] } });
  const empty = await view.opportunitiesCounts(bot);
  assert.equal(empty.active + empty.executed + empty.notExecuted, 0);
});
