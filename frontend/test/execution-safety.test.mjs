import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executionSafetyError } from '../src/execution-safety.mjs';

test('actual uncertain, reconciling and resolved execution have distinct current messages', () => {
  const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', startup: { lastError: { code: 'ORDER_UNCERTAIN' } },
    currentSafety: { state: 'BLOCKED', blocker: 'ORDER_UNCERTAIN' } };
  assert.equal(executionSafetyError(data).code, 'ORDER_UNCERTAIN');
  data.currentSafety.state = 'VERIFYING'; assert.equal(executionSafetyError(data).code, 'ORDER_RECONCILING');
  data.currentSafety = { state: 'CONFIRMED', blocker: null }; data.startup.resolution = { state: 'RESOLVED' };
  data.state = 'STOPPED'; assert.equal(executionSafetyError(data, { code: 'ORDER_UNCERTAIN' }).code, 'START_FAILURE_RESOLVED');
});

test('historical startup or request errors never claim that an order is currently pending', () => {
  for (const currentSafety of [undefined, { state: 'CONFIRMED', blocker: null }]) {
    const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', executionState: 'CONFIRMED', executionIncidents: [],
      startup: { lastError: { code: 'ORDER_UNCERTAIN' } }, currentSafety };
    assert.equal(executionSafetyError(data).code, 'START_FAILED_HISTORY');
    assert.equal(executionSafetyError(data, { code: 'ORDER_UNCERTAIN' }).code, 'START_FAILED_HISTORY');
  }
});

test('real blockers retain priority and legacy pending evidence is still visible', () => {
  assert.equal(executionSafetyError({ currentSafety: { state: 'BLOCKED', blocker: 'BINANCE_FILL_UNKNOWN' } }, { code: 'ORDER_UNCERTAIN' }).code, 'BINANCE_FILL_UNKNOWN');
  assert.equal(executionSafetyError({ executionState: 'RECONCILIATION_REQUIRED', executionIncidents: [{ reconciliationPending: true }] }).code, 'ORDER_UNCERTAIN');
  assert.equal(executionSafetyError({ state: 'STOPPED', startup: { lastError: { code: 'ORDER_UNCERTAIN' } } }), null);
  assert.deepEqual(executionSafetyError({}, { code: 'DATABASE_LEASE_LOST' }), { code: 'DATABASE_LEASE_LOST' });
});

test('new uncertainty from a failed request survives an older overview until a newer safety snapshot resolves it', () => {
  const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', currentSafety: {
    state: 'CONFIRMED', blocker: null, observedAt: '2026-10-05T18:34:09Z' } };
  const error = { code: 'ORDER_UNCERTAIN', details: { currentSafety: {
    state: 'BLOCKED', blocker: 'ORDER_UNCERTAIN', observedAt: '2026-10-05T18:34:14Z' } } };
  assert.equal(executionSafetyError(data, error).code, 'ORDER_UNCERTAIN');
  data.currentSafety.observedAt = '2026-10-05T18:34:36Z';
  assert.equal(executionSafetyError(data, error).code, 'START_FAILED_HISTORY');
});
