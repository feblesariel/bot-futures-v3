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
function installProcessHandlers({ target = process, logger, shutdown, context = () => ({}), record = () => {} }) {
  let terminating = false;
  const terminate = (reason, error, origin) => {
    const identifiers = {};
    for (const key of ['component', 'operation', 'symbol', 'positionId', 'orderId', 'clientOrderId'])
      if (error?.[key] != null) identifiers[key] = sanitize(error[key]);
    const details = { reason, origin, error: safeException(error), context: { ...context(), ...identifiers } };
    if (error) {
      // Write synchronously before awaiting shutdown or depending on MySQL.
      record(details);
      logger.fatal(details, reason === 'unhandledRejection' ? 'unhandled rejection' : 'uncaught exception');
      target.exitCode = 1;
    }
    if (terminating) return;
    terminating = true;
    Promise.resolve().then(() => shutdown(reason)).catch(failure => {
      const details = { reason: 'SHUTDOWN_FAILED', error: safeException(failure) };
      record(details); logger.fatal(details, 'shutdown failed'); target.exitCode = 1;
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
  fs.mkdirSync(directory, { recursive: true });
  const filename = path.join(directory, 'process-incidents.jsonl');
  return {
    filename,
    record: details => fs.appendFileSync(filename, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...details }) + '\n', { mode: 0o600 }),
    last: () => {
      if (!fs.existsSync(filename)) return null;
      const fd = fs.openSync(filename, 'r');
      try {
        const size = fs.fstatSync(fd).size, buffer = Buffer.alloc(Math.min(size, 65536));
        fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
        const line = buffer.toString().trim().split('\n').at(-1);
        return line ? JSON.parse(line) : null;
      } catch { return { reason: 'INCIDENT_JOURNAL_UNREADABLE' }; }
      finally { fs.closeSync(fd); }
    },
  };
}
module.exports = { safeException, taskBoundary, installProcessHandlers, journal };
