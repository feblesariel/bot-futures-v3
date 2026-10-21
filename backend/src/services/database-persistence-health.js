const { randomUUID } = require('node:crypto');
const databaseCode = error => String(error?.original?.code || error?.parent?.code || error?.code || '');
function databaseError(error, context = {}) {
  return /^Sequelize(Database|Connection|Host|AccessDenied)/.test(error?.name || '') ||
    /^(ER_|PROTOCOL_|DATABASE_UNAVAILABLE)/.test(databaseCode(error)) ||
    Boolean(context.entity || context.operation === 'RECOVERY_PROBE' || error?.sql || error?.persistenceContext) &&
      /^(ECONN|ETIMEDOUT|EPIPE|ENOTFOUND)/.test(databaseCode(error));
}
class DatabasePersistenceHealth {
  constructor({ now = Date.now, onFailure = () => {} } = {}) {
    Object.assign(this, { now, onFailure });
    this.blocked = false; this.incident = null; this.busy = false; this.seen = new WeakSet();
  }
  failure(error, context = {}) {
    if (!databaseError(error, context) || databaseCode(error) === 'DB_PERSISTENCE_BLOCKED') return false;
    if (this.seen.has(error)) return false;
    this.seen.add(error);
    const at = this.now(), first = !this.blocked;
    if (first) this.incident = { id: randomUUID(), since: new Date(at).toISOString(), failures: 0, revision: 0 };
    const incident = this.incident;
    Object.assign(incident, { lastFailureAt: new Date(at).toISOString(), code: databaseCode(error),
      proofs: 0, failures: incident.failures + 1, revision: incident.revision + 1,
      nextAttemptAt: at + Math.min(30000, 1000 * 2 ** Math.min(incident.failures, 5)) });
    this.blocked = true; this.writeReady = false;
    this.onFailure(error, context, first);
    return first;
  }
  assertWrite(options = {}) {
    if (this.blocked && !this.writeReady && !options.persistenceRecovery && !options.transaction?.persistenceRecovery)
      throw Object.assign(Error('Persistencia pendiente de comprobación y conciliación.'), { code: 'DB_PERSISTENCE_BLOCKED' });
  }
  canProbe() { return this.blocked && !this.busy && this.now() >= this.incident.nextAttemptAt; }
  restore(incident) {
    this.incident = { ...incident, proofs: 0, revision: 0, failures: incident.failures || 1, nextAttemptAt: this.now(), errorReported: true };
    this.blocked = true; this.writeReady = false;
  }
  async verify(probe, reconcile) {
    if (!this.canProbe()) return false;
    this.busy = true;
    const incident = this.incident, revision = incident.revision;
    try {
      if (incident.proofs < 2) await probe(incident, incident.proofs + 1);
      if (this.incident !== incident || incident.revision !== revision) return false;
      incident.proofs = Math.min(2, incident.proofs + 1);
      incident.nextAttemptAt = this.now() + 3000;
      if (incident.proofs < 2) return false;
      this.writeReady = true;
      incident.nextAttemptAt = this.now() + 10000;
      const reconciled = await reconcile(incident);
      if (!reconciled || incident.revision !== revision) return false;
      incident.recoveredAt = new Date(this.now()).toISOString();
      this.blocked = false;
      return true;
    } catch (error) {
      if (!databaseError(error, { operation: 'RECOVERY_PROBE' })) throw error;
      this.failure(error, { operation: 'RECOVERY_PROBE' });
      return false;
    } finally { this.busy = false; }
  }
  snapshot() {
    return { state: this.blocked ? 'DEGRADED' : this.incident ? 'RECOVERED' : 'CONFIRMED',
      blockNewEntries: this.blocked, writesVerified: Boolean(this.writeReady), incident: this.incident && { ...this.incident } };
  }
}
module.exports = { DatabasePersistenceHealth, databaseError, databaseCode };
