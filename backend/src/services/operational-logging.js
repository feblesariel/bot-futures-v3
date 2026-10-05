const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');

function resilientDestination(filename, io = fs) {
  const status = { state: 'CONFIRMED', failures: 0, lastErrorCode: null, lastFailureAt: null };
  const failed = error => Object.assign(status, { state: 'DEGRADED', failures: status.failures + 1,
    lastErrorCode: /^[A-Z0-9_]+$/.test(String(error.code)) ? error.code : 'LOG_WRITE_FAILED', lastFailureAt: new Date().toISOString() });
  const stream = new Writable({ write(chunk, _encoding, done) {
    try { io.mkdirSync(path.dirname(filename), { recursive: true }); io.appendFileSync(filename, chunk); status.state = 'CONFIRMED'; }
    catch (error) { failed(error); }
    done(); // A logging error must not become a financial callback error.
  } });
  return { stream, status, failed };
}
function resilientLogger(logger, failed) {
  return new Proxy(logger, { get(target, key) {
    const value = target[key];
    if (typeof value !== 'function') return value;
    return (...args) => { try { return value.apply(target, args); } catch (error) { failed(error); } };
  } });
}
module.exports = { resilientDestination, resilientLogger };
