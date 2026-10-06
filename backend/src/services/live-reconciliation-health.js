// Observability never releases the execution gate: a timed-out pass may still
// be reading/persisting evidence, so a second pass or LIVE mutation must wait.
class LiveReconciliationHealth {
  constructor({ retryMs = 30000, timeoutMs = 180000, onTimeout = () => {} } = {}) {
    Object.assign(this, { retryMs, timeoutMs, onTimeout });
    this.value = { state: 'NOT_REQUIRED', reason: null, blocker: null, blockers: [], startedAt: null,
      lastAttemptAt: null, lastError: null, retryAt: null, resolvedAt: null, attempts: 0 };
  }
  begin() {
    const at = new Date().toISOString();
    Object.assign(this.value, { state: 'IN_PROGRESS', startedAt: this.value.startedAt || at,
      lastAttemptAt: at, retryAt: null, resolvedAt: null, attempts: this.value.attempts + 1 });
    this.timer = setTimeout(() => {
      Object.assign(this.value, { state: 'MANUAL_REVIEW_REQUIRED', blocker: 'RECONCILIATION_TIMEOUT',
        lastError: { code: 'RECONCILIATION_TIMEOUT' }, retryAt: null });
      Promise.resolve().then(() => this.onTimeout()).catch(() => {});
    }, this.timeoutMs);
    this.timer.unref?.();
  }
  verifyExternal(position) {
    Object.assign(this.value, { state: 'VERIFYING', reason: 'EXTERNAL_POSITION_CHANGE',
      verifying: { positionId: position.id, symbol: position.symbol } });
  }
  finish(blockers = [], { resolutions = [] } = {}) {
    clearTimeout(this.timer);
    const at = new Date().toISOString();
    Object.assign(this.value, { state: blockers.length ? 'BLOCKED' : 'CONFIRMED',
      reason: blockers[0]?.reason || null, blocker: blockers[0]?.reason || null,
      blockers, lastError: null, retryAt: new Date(Date.now() + this.retryMs).toISOString(),
      resolvedAt: blockers.length ? null : at, verifying: null,
      resolvedAs: blockers.length ? null : resolutions.at(-1)?.resolvedAs || this.value.resolvedAs || null,
      resolutions: resolutions.map(item => ({ ...item })) });
  }
  fail(error) {
    clearTimeout(this.timer);
    const code = /^[A-Za-z0-9_-]{1,64}$/.test(String(error?.code || '')) ? String(error.code) : 'RECONCILIATION_FAILED';
    Object.assign(this.value, { state: 'RETRY_WAIT', reason: code, blocker: code,
      blockers: [], lastError: { code }, retryAt: new Date(Date.now() + this.retryMs).toISOString(), resolvedAt: null });
  }
  snapshot() { return { ...this.value, resolvedAs: this.value.state === 'CONFIRMED' ? this.value.resolvedAs || null : null,
    blockers: this.value.blockers.map(item => ({ ...item })) }; }
}
module.exports = LiveReconciliationHealth;
