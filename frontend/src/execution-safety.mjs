// Current execution evidence and a historical HTTP/START error are distinct.
export function executionSafetyError(data, requestError = null) {
  if (requestError && !['ORDER_UNCERTAIN', 'EXECUTION_STATE_UNKNOWN'].includes(requestError.code)) return requestError;
  const responseSafety = requestError?.details?.currentSafety;
  // A failed request can contain newer safety evidence than the last overview.
  // Retain that blocker until a newer overview actually verifies its resolution.
  const safety = responseSafety && !(Date.parse(data.currentSafety?.observedAt) >= Date.parse(responseSafety.observedAt))
    ? responseSafety : data.currentSafety;
  const pending = data.executionIncidents?.some(p => p.reconciliationPending || ['UNKNOWN', 'UNPROTECTED'].includes(p.exposure));
  const uncertain = safety?.blocker === 'ORDER_UNCERTAIN' || (!safety && pending && data.executionState === 'RECONCILIATION_REQUIRED');
  if (uncertain) return { code: safety?.state === 'VERIFYING' ? 'ORDER_RECONCILING' : 'ORDER_UNCERTAIN', details: safety };
  if (safety?.blocker) return { code: safety.blocker, details: safety };
  if (safety?.state === 'VERIFYING' && (requestError || data.startup?.lastError?.code === 'ORDER_UNCERTAIN')) return { code: 'ORDER_RECONCILING' };
  if (data.startup?.resolution?.state === 'RESOLVED' && safety?.state === 'CONFIRMED') return { code: 'START_FAILURE_RESOLVED' };
  if (requestError || data.degradedReason === 'START_FAILED') return { code: 'START_FAILED_HISTORY' };
  return data.state === 'DEGRADED' ? { code: data.recoveryBlocker || data.degradedReason || 'MARKET_WS_STALE' } : null;
}
