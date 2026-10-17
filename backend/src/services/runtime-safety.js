const fs = require('node:fs');
const path = require('node:path');

function sanitize(value) {
  return String(value ?? '').replace(/(?:https?|wss?):\/\/[^\s)]+/gi, '[URL_REDACTED]')
    .replace(/((?:password|secret|token|apiKey|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}
function safeException(error) {
  const name = /^[A-Za-z0-9_]{1,64}$/.test(String(error?.name || '')) ? error.name : 'Error';
  const code = error?.code || error?.original?.code;
  const message = sanitize(error?.message ?? error);
  const stack = sanitize(error?.stack || `${name}: ${message}`);
  return { name, code: /^[A-Za-z0-9_-]{1,64}$/.test(String(code || '')) ? code : null, message, stack,
    stackFrames: stack.split('\n').slice(1).filter(line => /^\s*at /.test(line)),
    ...(error?.cause && error.cause !== error ? { cause: { name: sanitize(error.cause.name || 'Error'), message: sanitize(error.cause.message || error.cause), stack: sanitize(error.cause.stack || '') } } : {}) };
}
function taskBoundary(task, recover, fatal) {
  return (...args) => Promise.resolve().then(() => task(...args)).catch(error => Promise.resolve().then(() => recover(error)).catch(failure => {
    if (failure instanceof Error && failure !== error && !failure.cause) failure.cause = error;
    throw failure;
  }))
    .catch(error => fatal(error));
}
function installProcessHandlers({ target = process, logger, shutdown, exitOnComplete = false, context = () => ({}), record = () => {} }) {
  let terminating = false;
  const terminate = (reason, error, origin) => {
    const identifiers = {};
    for (const key of ['component', 'operation', 'symbol', 'positionId', 'orderId', 'clientOrderId'])
      if (error?.[key] != null) identifiers[key] = sanitize(error[key]);
    let captured = {};
    try { captured = context(); } catch { captured = { diagnosticError: 'CONTEXT_UNAVAILABLE' }; }
    const details = { reason, origin, error: safeException(error), context: { ...captured, ...identifiers } };
    if (error) {
      // Write synchronously before awaiting shutdown or depending on MySQL.
      try { record(details); } catch { /* Disk failure cannot prevent shutdown. */ }
      try { logger.fatal(details, reason === 'unhandledRejection' ? 'unhandled rejection' : 'uncaught exception'); } catch {}
      target.exitCode = 1;
    }
    if (terminating) return;
    terminating = true;
    // Signal admission closes in this stack, before another request/timer runs.
    let pending;
    try { pending = shutdown(reason); } catch (failure) { pending = Promise.reject(failure); }
    Promise.resolve(pending).then(() => {
      if (exitOnComplete) target.exit(target.exitCode || 0);
    }).catch(failure => {
      const details = { reason: 'SHUTDOWN_FAILED', error: safeException(failure) };
      try { record(details); } catch {}
      try { logger.fatal(details, 'shutdown failed'); } catch {}
      target.exitCode = 1;
      if (exitOnComplete) target.exit(1);
    });
  };
  const handlers = {
    SIGINT: () => terminate('SIGINT'), SIGTERM: () => terminate('SIGTERM'),
    uncaughtException: (error, origin) => terminate('uncaughtException', error, origin),
    unhandledRejection: error => terminate('unhandledRejection', error, 'unhandledRejection'),
  };
  for (const [name, handler] of Object.entries(handlers)) target.on(name, handler);
  return () => { for (const [name, handler] of Object.entries(handlers)) target.removeListener(name, handler); };
}
function journal(directory) {
  try { fs.mkdirSync(directory, { recursive: true }); } catch { /* Record exposes its own failure status. */ }
  const filename = path.join(directory, 'process-incidents.jsonl');
  const append=require('./log-rotation').rotatingAppend(filename,{maxBytes:5*1024*1024});
  const status = { state: 'CONFIRMED', failures: 0, lastErrorCode: null };
  return {
    filename, status,
    record: details => {
        try { append(JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...details }) + '\n', { mode: 0o600 }); status.state = 'CONFIRMED';
          if(append.rotationError){const error=append.rotationError;append.rotationError=null;Object.assign(status,{state:'DEGRADED',failures:status.failures+1,lastErrorCode:error.code||'LOG_ROTATION_FAILED'});} }
      catch (error) { Object.assign(status, { state: 'DEGRADED', failures: status.failures + 1, lastErrorCode: error.code || 'JOURNAL_WRITE_FAILED' }); }
    },
    last: () => {
      let fd;
      try {
        let readable=filename;
        if (!fs.existsSync(readable) || !fs.statSync(readable).size) {
          // Rotation can succeed just before an ENOSPC append failure. Retain
          // the previous incident across restart without reading whole logs.
          const prefix=path.basename(filename)+'.',archives=fs.readdirSync(directory,{withFileTypes:true})
            .filter(e=>e.isFile()&&e.name.startsWith(prefix)&&/^\d+\.\d+\.\d+$/.test(e.name.slice(prefix.length)))
            .sort((a,b)=>Number(b.name.slice(prefix.length).split('.')[0])-Number(a.name.slice(prefix.length).split('.')[0])||Number(b.name.split('.').at(-1))-Number(a.name.split('.').at(-1)));
          if(!archives.length)return null;
          readable=path.join(directory,archives[0].name);
        }
        fd = fs.openSync(readable, 'r');
        const size = fs.fstatSync(fd).size, buffer = Buffer.alloc(Math.min(size, 65536));
        fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
        const line = buffer.toString().trim().split('\n').at(-1);
        return line ? JSON.parse(line) : null;
      } catch { return { reason: 'INCIDENT_JOURNAL_UNREADABLE' }; }
      finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
    },
  };
}
module.exports = { safeException, taskBoundary, installProcessHandlers, journal };
