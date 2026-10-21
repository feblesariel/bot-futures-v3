const { performance } = require('node:perf_hooks');
class Distribution {
  constructor(limit = 2048) { this.limit = limit; this.values = []; this.count = 0; this.total = 0; this.max = 0; }
  observe(value) { if (!Number.isFinite(value) || value < 0) return; this.count++; this.total += value; this.max = Math.max(this.max, value); this.values[(this.count - 1) % this.limit] = value; }
  snapshot() { const v = [...this.values].sort((a,b) => a-b), p = n => v.length ? v[Math.ceil(v.length*n)-1] : null;
    return { count: this.count, retained: v.length, p50: p(.5), p95: p(.95), p99: p(.99), max: this.count ? this.max : null, mean: this.count ? this.total / this.count : null, scope: 'BOUNDED_RECENT_SAMPLES_LIFETIME_COUNT_MAX' }; }
}
class TechnicalMetrics {
  constructor() { this.counters = {}; this.timings = new Map(); this.sql = new Map(); }
  count(name, amount = 1) { this.counters[name] = (this.counters[name] || 0) + amount; }
  observe(name, value) { if (!this.timings.has(name)) this.timings.set(name, new Distribution()); this.timings.get(name).observe(value); }
  snapshot() { return { counters: { ...this.counters }, timingsMs: Object.fromEntries([...this.timings].map(([k,v]) => [k,v.snapshot()])), sql: Object.fromEntries([...this.sql].map(([k,v]) => [k,{ count:v.count,errors:v.errors,durationMs:v.duration.snapshot() }])) }; }
  install(sequelize) {
    if (!sequelize?.addHook || this.installed) return; this.installed = true;
    const observer=this,queryMethod=sequelize.query;
    if(queryMethod)sequelize.query=async function(...args){
      try{return await queryMethod.apply(this,args);}catch(error){
        observer.count('sqlErrors');
        const sql=String(typeof args[0]==='object'?args[0]?.query:args[0]),operation=/^(SELECT|INSERT|UPDATE|DELETE|COMMIT|START|ROLLBACK|SHOW)\b/i.exec(sql)?.[1]?.toUpperCase()||'OTHER',table=/\b(?:FROM|INTO|UPDATE)\s+`?([A-Za-z_]+)`?/i.exec(sql)?.[1]||'transaction';
        const metric=observer.sql.get(operation+':'+table);if(metric)metric.errors++;
        throw error;
      }
    };
    sequelize.addHook('beforeQuery','technical-observation',(_options,query) => { query.technicalStart = performance.now(); });
    sequelize.addHook('afterQuery','technical-observation',(options,query) => {
      const sql = String(query.sql || ''), operation = /^(SELECT|INSERT|UPDATE|DELETE|COMMIT|START|ROLLBACK|SHOW)\b/i.exec(sql)?.[1]?.toUpperCase() || 'OTHER';
      // Only normalized table/operation labels; SQL values and credentials never enter metrics.
      const table = /\b(?:FROM|INTO|UPDATE)\s+`?([A-Za-z_]+)`?/i.exec(sql)?.[1] || 'transaction';
      const key = operation + ':' + table;
      if (!this.sql.has(key) && this.sql.size < 64) this.sql.set(key,{count:0,errors:0,duration:new Distribution(512)});
      const row = this.sql.get(key); if (row) { row.count++; row.duration.observe(performance.now() - query.technicalStart); if (options?.technicalError) row.errors++; }
    });
  }
}
const metrics = new TechnicalMetrics();
module.exports = { Distribution, TechnicalMetrics, metrics };
