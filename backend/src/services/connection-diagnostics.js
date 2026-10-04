const { AsyncLocalStorage } = require('node:async_hooks');
const diagnostics = require('node:diagnostics_channel');

// Connection metadata only: never URLs, paths, headers, query strings or credentials.
const context = new AsyncLocalStorage();
const attempts = [];
let nextId = 0;
let mysqlTarget = null;

function safeHost(value) {
  const host = String(value || 'unknown');
  return /^[a-zA-Z0-9.:[\]-]{1,253}$/.test(host) ? host : 'redacted';
}

function observe(component, operation, host, fn, retry = 0) {
  return context.run({ component, operation, host: safeHost(host), retry }, fn);
}

function configure({ mysqlHost, mysqlPort }) {
  mysqlTarget = { host: safeHost(mysqlHost), port: Number(mysqlPort) || 3306 };
}

// Passive listeners do not consume socket errors or change connection behavior.
diagnostics.channel('net.client.socket').subscribe(({ socket }) => {
  if (!socket) return;
  const current = context.getStore() || {};
  const item = { id: ++nextId, component: current.component || 'unattributed',
    operation: current.operation || 'tcp-connect', host: current.host || 'unknown',
    protocol: 'tcp', port: null, retry: current.retry || 0, state: 'CREATED', at: Date.now() };
  attempts.push(item);
  if (attempts.length > 40) attempts.shift();
  socket.on('lookup', (_error, _address, _family, hostname) => { item.host = safeHost(hostname); });
  socket.on('connectionAttempt', (address, port) => {
    item.address = safeHost(address); item.port = Number(port) || null; item.state = 'CONNECTING';
    if (item.component === 'unattributed' && item.port === mysqlTarget?.port) {
      item.component = 'mysql-pool'; item.operation = 'tcp-connect'; item.host = mysqlTarget.host;
    }
  });
  socket.on('connectionAttemptFailed', (address, port, _family, error) => {
    item.address = safeHost(address); item.port = Number(port) || null;
    item.state = 'FAILED'; item.errorCode = String(error?.code || 'UNKNOWN');
  });
  socket.on('connectionAttemptTimeout', (address, port) => {
    item.address = safeHost(address); item.port = Number(port) || null; item.state = 'TIMEOUT';
  });
  socket.once('connect', () => {
    item.state = 'CONNECTED'; item.address = safeHost(socket.remoteAddress); item.port = Number(socket.remotePort) || item.port;
    if (item.host === 'unknown') item.host = item.address;
    if (item.component === 'unattributed' && item.port === mysqlTarget?.port) {
      item.component = 'mysql-pool'; item.host = mysqlTarget.host;
    }
  });
});

function snapshot() {
  const now = Date.now();
  const relevant = attempts.filter(item => ['CREATED', 'CONNECTING', 'FAILED', 'TIMEOUT'].includes(item.state));
  return [...new Map([...relevant.slice(-20), ...attempts.slice(-20)].map(item => [item.id, item])).values()]
    .map(({ at, ...item }) => ({ ...item, elapsedMs: now - at }));
}

module.exports = { configure, observe, snapshot, currentContext: () => context.getStore() || null };
