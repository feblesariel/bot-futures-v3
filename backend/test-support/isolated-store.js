// Install BEFORE loading services. Never loads .env, Sequelize connections,
// credentials, production DB or an HTTP server.
function isolatedStore() {
  const models = {}, data = {}, ids = {}, cfg = { databaseLeaseReady: true, liveEnabled: false,
    staleMs: 60000, recycleMs: 0, reconcileMs: 10000, orderPoll: 1 };
  for (const [name, exports] of [['../src/models', models], ['../src/config', cfg]]) {
    const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports };
  }
  const { Op } = require('sequelize');
  const match = (row, where = {}) => Reflect.ownKeys(where).every(key => {
    const want = where[key];
    if (key === Op.or) return want.some(w => match(row, w));
    if (key === Op.and) return want.every(w => match(row, w));
    if (Array.isArray(want)) return want.includes(row[key]);
    if (want && typeof want === 'object' && !(want instanceof Date)) return Reflect.ownKeys(want).every(op =>
      op === Op.ne ? row[key] !== want[op] : op === Op.notIn ? !want[op].includes(row[key]) :
      op === Op.in ? want[op].includes(row[key]) : op === Op.gte ? row[key] >= want[op] : op === Op.lt ? row[key] < want[op] : false);
    return row[key] === want;
  });
  function row(values) {
    return Object.assign({ async update(v) { Object.assign(this,v); return this; }, set(v) { Object.assign(this,v); },
      async reload() { return this; }, toJSON() { return Object.fromEntries(Object.entries(this).filter(([,v])=>typeof v!=='function')); } }, values);
  }
  for (const name of ['Configuration','Position','Order','Fill','Event','FinancialAccount','RiskState']) {
    data[name] = []; ids[name] = 0;
    models[name] = {
      async create(values) { const r = row({ id: ++ids[name], createdAt: new Date(), ...values }); data[name].push(r); return r; },
      async findAll({ where = {}, limit } = {}) { return data[name].filter(r => match(r,where)).slice(0,limit); },
      async findOne(options) { return (await this.findAll(options))[0] || null; },
      async findByPk(id) { return data[name].find(r=>r.id===id) || null; },
      async findOrCreate({ where, defaults = {} }) { const r = await this.findOne({where}); return r ? [r,false] : [await this.create({...defaults,...where}),true]; },
      async update(values,options) { for(const r of await this.findAll(options))await r.update(values); },
      async count(options) { return (await this.findAll(options)).length; },
    };
  }
  models.sequelize = { async transaction(work) { return work({ LOCK: { UPDATE: 'UPDATE' } }); }, async authenticate() {}, async close() {} };
  return { models, data, cfg, row };
}
module.exports = { isolatedStore };
