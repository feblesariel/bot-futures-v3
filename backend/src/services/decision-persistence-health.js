const { safeException } = require('./runtime-safety');

// Independent of trading permissions/accounting. Critical lifecycle failures
// are degraded immediately: an authoritative transition did not persist.
// Optional timeline telemetry warns on the first failure and degrades when
// another attempt fails before recovery. Only that operation's success clears it.
class DecisionPersistenceHealth {
  constructor(logger, clock = Date.now) {
    this.logger = logger;
    this.clock = clock;
    this.incidents = new Map();
    this.lastError = null;
    this.lastRecoveryAt = null;
  }
  key(context) {
    return [context.mode, context.settlementAsset, context.symbol, context.strategy, context.opportunityId, context.operation].join(':');
  }
  log(level, details) {
    if (this.logger?.[level]) this.logger[level](details, details.type);
    else console.error(JSON.stringify(details));
  }
  failure(error, context, critical = true) {
    this.onFailure?.(error, { ...context, rootLogger: 'DECISION_PERSISTENCE' });
    const key = this.key(context), now = this.clock(), previous = this.incidents.get(key);
    const root = safeException(error);
    const details = { type: 'DECISION_OBSERVATION_ERROR', component: 'DECISION_PERSISTENCE', entity: 'Opportunity', ...context,
      ...(error.persistenceContext || {}), code: root.code || 'PERSISTENCE_FAILED', error: root,
      dbCode: error.original?.code || error.parent?.code || null, sqlState: error.original?.sqlState || null,
      transaction: error.persistenceContext?.transaction || 'NONE',
      retryable: ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'ER_CON_COUNT_ERROR'].includes(root.code) };
    const signature = [root.name, root.code, root.message, details.operation].join(':');
    const incident = previous && previous.signature === signature ? previous : { signature, failures: 0, since: new Date(now).toISOString(), lastLoggedAt: null };
    incident.failures++;
    incident.state = critical || incident.failures > 1 ? 'DEGRADED' : 'WARNING';
    incident.lastAt = new Date(now).toISOString();
    incident.details = details;
    this.incidents.set(key, incident);
    this.lastError = { at: incident.lastAt, ...details };
    // Log the full root once. Repetition is counted and reported every 30s,
    // with no repeated stack or giant SQL/payload. Recovery reports the total.
    if (!previous || previous.signature !== signature) {
      this.log('error', { ...details, at: incident.lastAt, persistenceState: incident.state });
      incident.lastLoggedAt = now;
    } else if (now - incident.lastLoggedAt >= 30000 || incident.failures === 2 && !critical) {
      const { error: ignored, ...metadata } = details;
      this.log('warn', { ...metadata, type: 'DECISION_PERSISTENCE_REPEATED', at: incident.lastAt, failures: incident.failures, since: incident.since, persistenceState: incident.state });
      incident.lastLoggedAt = now;
    }
  }
  success(context) {
    const key = this.key(context), incident = this.incidents.get(key);
    if (!incident) return;
    this.incidents.delete(key);
    this.lastRecoveryAt = new Date(this.clock()).toISOString();
    this.log('info', { type: 'DECISION_PERSISTENCE_RECOVERED', ...context, at: this.lastRecoveryAt, failures: incident.failures, since: incident.since });
  }
  reconcileDatabase() {
    const { databaseError } = require('./database-persistence-health');
    for (const [key, incident] of this.incidents) if (databaseError(incident.details.error)) this.incidents.delete(key);
    this.lastRecoveryAt = new Date(this.clock()).toISOString();
  }
  async run(context, work, critical = true) {
    try { const result = await work(); this.success(context); return result; }
    catch (error) { this.failure(error, context, critical); throw error; }
  }
  snapshot() {
    const incidents = [...this.incidents.values()];
    const state = incidents.some(item => item.state === 'DEGRADED') ? 'DEGRADED' : incidents.length ? 'WARNING' : 'CONFIRMED';
    const compact = details => { const { error, ...metadata } = details; return { ...metadata, error: { name: error.name, code: error.code, message: error.message } }; };
    return { state, lastRecoveryAt: this.lastRecoveryAt, lastError: this.lastError ? compact(this.lastError) : null,
      incidents: incidents.map(item => ({ since: item.since, lastAt: item.lastAt, failures: item.failures, state: item.state, ...compact(item.details) })) };
  }
}
module.exports = DecisionPersistenceHealth;
