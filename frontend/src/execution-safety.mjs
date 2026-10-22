// Current execution evidence and a historical HTTP/START error are distinct.
function recoveryError(data) {
  // A busy scanner delays validation; it is not the cause of a WS/DB incident.
  const code = data.recoveryBlocker === 'SCANNER_BUSY' && data.degradedReason
    ? data.degradedReason : data.recoveryBlocker || data.degradedReason || 'MARKET_WS_STALE';
  return {code,...(code==='SCANNER_BUSY'?{tone:'warn'}:{})};
}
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
  if (safety?.blocker) return safety.blocker==='SCANNER_BUSY' ? {...recoveryError(data),details:safety} : { code: safety.blocker, details: safety };
  if (safety?.state === 'VERIFYING' && (requestError || data.startup?.lastError?.code === 'ORDER_UNCERTAIN')) return { code: 'ORDER_RECONCILING' };
  if (data.startup?.resolution?.state === 'RESOLVED' && safety?.state === 'CONFIRMED') return { code: 'START_FAILURE_RESOLVED' };
  if (requestError || data.degradedReason === 'START_FAILED') return { code: 'START_FAILED_HISTORY' };
  return data.state === 'DEGRADED' ? recoveryError(data) : null;
}

// One presentation source for the command center and PLAY, without changing
// any admission/safety gate. Recovered and historical failures are excluded.
export function operationalError(data, requestError = null) {
  if (requestError?.code==='SCANNER_BUSY') {
    const active=data.activeIncident && !['RECOVERED','HISTORICAL'].includes(data.activeIncident.state);
    const resolved=data.state==='RUNNING' && data.systemHealth==='HEALTHY' && !data.degradedReason && !data.recoveryBlocker &&
      !data.databasePersistence?.blockNewEntries && !data.currentSafety?.blocker && !active &&
      Date.parse(data.asOf)>Date.parse(requestError.observedAt);
    const incidentWins=active && data.activeIncident.code!=='SCANNER_BUSY' ||
      data.degradedReason && data.degradedReason!=='SCANNER_BUSY';
    requestError=resolved||incidentWins?null:{...requestError,message:requestError.message,tone:'warn'};
  }
  const startFailure = error => data.currentSafety?.state==='CONFIRMED' && ['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN'].includes(error?.code)
    ? {code:data.recoveryBlocker || 'START_FAILED',message:`Último inicio: ${error.code}. La ejecución actual está verificada.`,start:true}
    : {...error,start:true};
  const safetyError = executionSafetyError(data, requestError);
  const current = executionSafetyError(data,requestError?{code:'ORDER_UNCERTAIN',details:requestError.details}:null);
  const starting=data.state==='STARTING' || data.engineTransition==='STARTING';
  const routineVerification=!requestError && ['PAUSED','STOPPED'].includes(data.state) && !data.activeIncident &&
    ['IN_PROGRESS','VERIFYING'].includes(data.reconciliation?.state) && data.currentSafety?.state==='VERIFYING';
  if(routineVerification && !data.currentSafety.blocker && !data.currentSafety.orders?.length && !data.currentSafety.position)return null;
  const waiting=starting && !data.currentSafety?.orders?.length && !data.currentSafety?.position &&
    (!data.activeIncident || data.activeIncident.component==='START') &&
    (!data.currentSafety?.blocker || ['RECONCILIATION_REQUIRED','RECONCILIATION_IN_PROGRESS'].includes(data.currentSafety.blocker));
  if(waiting)return null;
  if ((data.currentSafety?.blocker || requestError?.details?.currentSafety?.blocker || ['ORDER_UNCERTAIN','ORDER_RECONCILING'].includes(current?.code)) &&
      current && !['START_FAILURE_RESOLVED','START_FAILED_HISTORY'].includes(current.code)) return current;
  // A specific response to this PLAY owns its diagnostic. Current exchange
  // safety above still takes priority; an older incident cannot mask the HTTP.
  if (requestError?.endpoint==='/engine/start' && requestError.code && requestError.code!=='ENGINE_ERROR')
    return {...requestError,message:requestError.message,start:true};
  if (data.activeIncident && !['RECOVERED','HISTORICAL'].includes(data.activeIncident.state)) {
    const incident=data.activeIncident;
    const start=incident.component==='START' || data.degradedReason==='START_FAILED';
    const cause=start && data.startup?.lastError?.code ? data.startup.lastError : incident;
    const fallback=data.recoveryBlocker==='SCANNER_BUSY'?recoveryError(data).code:data.recoveryBlocker;
    const code=cause.code || incident.code || fallback || 'ENGINE_ERROR';
    const error={code,message:cause.message,...(code==='SCANNER_BUSY'?{tone:'warn'}:{})};
    return start ? startFailure(error) : error;
  }
  if (data.stopReplacements?.some(p=>p.manualReview)) return {code:'SAFETY_CLOSE_FAILED'};
  if (data.state==='STARTING' || data.engineTransition==='STARTING') return null;
  if (requestError && !['START_FAILURE_RESOLVED','START_FAILED_HISTORY'].includes(safetyError?.code) && requestError.code!=='ENGINE_ERROR') return {...requestError,message:requestError.message,start:requestError.endpoint==='/engine/start'};
  if (data.degradedReason==='START_FAILED' && data.startup?.resolution?.state!=='RESOLVED') {
    return startFailure({...data.startup?.lastError,code:data.startup?.lastError?.code || data.recoveryBlocker || 'START_FAILED'});
  }
  if (requestError && !['START_FAILURE_RESOLVED','START_FAILED_HISTORY'].includes(safetyError?.code)) return {...requestError,message:requestError.message,start:requestError.endpoint==='/engine/start'};
  if (safetyError && !['START_FAILURE_RESOLVED','START_FAILED_HISTORY'].includes(safetyError.code)) return safetyError;
  if (data.stopReplacements?.length) return {code:'SL_REPLACE_ACTIVE',tone:'warn'};
  if (data.accountingWarnings?.length) return {code:'LIVE_ACCOUNTING_INVALID',tone:'warn'};
  return null;
}
