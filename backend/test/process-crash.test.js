const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { safeException, installProcessHandlers, taskBoundary, journal } = require('../src/services/runtime-safety');
const stream = require('../src/services/candle-stream');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const turn = () => new Promise(resolve => setImmediate(resolve));

test('installed legacy WS handshake timeout reproduces an uncaught socket error in a child', () => {
  const source = `const net=require('net'),open=require(${JSON.stringify(path.join(path.dirname(require.resolve('binance-api-node')), 'open-websocket.js'))}).default;
    const sockets=new Set(),server=net.createServer(s=>sockets.add(s));let ws;
    process.on('uncaughtException',e=>{console.log(e.stack);ws.close();for(const s of sockets)s.destroy();server.close();process.exit(1);});
    server.listen(0,'127.0.0.1',()=>{ws=open('ws://127.0.0.1:'+server.address().port,{connectionTimeout:30,minReconnectionDelay:4000});});
    setTimeout(()=>process.exit(9),1500).unref();`;
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 3000, windowsHide: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /WebSocket was closed before the connection was established/);
  assert.match(result.stdout, /ReconnectingWebSocket\._disconnect/);
  assert.match(result.stdout, /_handleTimeout/);
});

test('new candle transport survives handshake timeout and closing a connecting socket', async () => {
  const sockets = new Set(), server = net.createServer(socket => sockets.add(socket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const errors = [];
  const WS = require('ws');
  class FastTimeoutSocket extends WS { constructor(url) { super(url, { handshakeTimeout: 25 }); } }
  let close;
  try {
    close = stream('TESTUSDT', '5m', () => assert.fail('No handshake completed'), error => errors.push(error), { WebSocketClass: FastTimeoutSocket, url: `ws://127.0.0.1:${server.address().port}` });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(errors.length, 1); assert.match(errors[0].message, /timed out/);
    close();
    const cancel = stream('TESTUSDT', '5m', () => {}, error => errors.push(error), { url: `ws://127.0.0.1:${server.address().port}` });
    await turn(); cancel(); await turn();
    assert.equal(errors.length, 1, 'intentional close does not report a stale socket error');
  } finally { close?.(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
});

test('malformed WS data is recoverable and valid current candles reach the callback', async () => {
  let socket;
  class FakeSocket extends EventEmitter { constructor() { super(); socket = this; } close() {} }
  const errors = [], candles = [];
  const close = stream('TESTUSDT', '5m', candle => candles.push(candle), e => errors.push(e), { WebSocketClass: FakeSocket });
  socket.emit('message', Buffer.from('{'));
  socket.emit('message', Buffer.from(JSON.stringify({ e: 'kline', s: 'TESTUSDT', k: { i: '5m', t: 1, o: '100', h: '102', l: '99', c: '101', v: '5' } })));
  await turn(); assert.equal(errors.length, 1); assert.equal(candles.length, 1); assert.equal(candles[0].close, '101');
  close(); socket.emit('error', Error('late callback')); assert.equal(errors.length, 1);
});

for (const reason of ['uncaughtException', 'unhandledRejection']) test(`${reason} persists full sanitized stack/context and shuts down once`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v3-crash-'));
  const target = new EventEmitter(), logs = [], calls = [], file = journal(dir);
  const remove = installProcessHandlers({ target, logger: { fatal: (...args) => logs.push(args) }, record: file.record,
    context: () => ({ component: 'POSITION_MANAGER', symbol: 'TESTUSDT', positionId: 7, walletBalance: 1000 }), shutdown: async r => calls.push(r) });
  try {
    const error = Object.assign(Error('invariant broken; token=secret-value'), { code: 'INVARIANT_BROKEN' });
    target.emit(reason, error, 'uncaughtException'); target.emit(reason, error); await turn();
    assert.equal(calls.length, 1); assert.equal(target.exitCode, 1); assert.equal(logs.length, 2);
    const incident = file.last(); assert.equal(incident.reason, reason); assert.equal(incident.context.positionId, 7);
    assert.match(incident.error.stack, /process-crash.test.js/); assert.match(incident.error.message, /invariant broken/);
    assert.doesNotMatch(JSON.stringify(incident), /secret-value/);
  } finally { remove(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('async timer boundary handles recoverable failure and escalates a failed recovery', async () => {
  const recovered = [], fatal = [];
  const job = taskBoundary(async () => { throw Object.assign(Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }); }, e => recovered.push(e.code), e => fatal.push(e));
  await new Promise(resolve => setTimeout(() => { void job().then(resolve); }, 1));
  assert.deepEqual(recovered, ['ER_LOCK_DEADLOCK']); assert.equal(fatal.length, 0);
  await taskBoundary(() => { throw Error('task'); }, () => { throw Error('recovery failed'); }, e => fatal.push(e))();
  assert.equal(fatal[0].message, 'recovery failed');
  assert.equal(fatal[0].cause.message, 'task');
  assert.equal(safeException('string rejection').message, 'string rejection');
});

for (const trigger of ['throw', 'reject']) test(`real Node ${trigger} exits with failure after ordered shutdown`, () => {
  const runtime = require.resolve('../src/services/runtime-safety');
  const source = `const {installProcessHandlers}=require(${JSON.stringify(runtime)});
    installProcessHandlers({logger:{fatal:(details)=>console.log(JSON.stringify(details))},record:()=>{},context:()=>({component:'QA',positionId:7}),shutdown:async reason=>{console.log('shutdown started '+reason);await new Promise(r=>setTimeout(r,5));console.log('shutdown complete');}});
    setTimeout(()=>{${trigger === 'throw' ? "throw Object.assign(Error('fatal QA invariant'),{code:'QA_INVARIANT'});" : "void Promise.reject(Error('QA rejection'));"}},1);`;
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 3000, windowsHide: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /shutdown started/); assert.match(result.stdout, /shutdown complete/);
  assert.match(result.stdout, /"stack":/); assert.match(result.stdout, /"positionId":7/);
});
