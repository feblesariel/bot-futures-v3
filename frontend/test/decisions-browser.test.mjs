import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const WebSocket = require('../../backend/node_modules/ws');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function browserBinary() {
  const candidates = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  for (const candidate of candidates) try { await access(candidate); return candidate; } catch { /* Try the next local browser. */ }
}
async function devtools(profile) {
  for (let i = 0; i < 100; i++) {
    try {
      const port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(target => target.type === 'page' && target.url.includes('/__decision-test.html'));
      if (page) return page;
    } catch { /* Wait for this test's page, ignoring browser extension targets. */ }
    await pause(100);
  }
  throw Error('El navegador de tests no publicó DevTools a tiempo.');
}
function protocol(socket) {
  let sequence = 0;
  const pending = new Map();
  socket.on('message', buffer => {
    const message = JSON.parse(buffer.toString()), waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    message.error ? waiter.reject(Error(message.error.message)) : waiter.resolve(message.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
}
const activeRows = ['DETECTED', 'WATCHING', 'READY'].map((status, index) => ({ id: index + 1, symbol: ['LINKUSDT', 'XRPUSDT', 'SOLUSDT'][index], strategy: 'MEAN_REVERSION', strategyName: 'Reversión a la media', direction: 'LONG', status, stage: ['CONFIRMANDO', 'OBSERVANDO', 'LISTA'][index], active: true, score: null, humanReason: 'En evaluación', detectedAt: '2026-10-01T07:30:49Z' }));

test('browser verifies active-only defaults, tabs, page 2, detail/help and responsive shared Watch', { timeout: 60000 }, async context => {
  const binary = await browserBinary();
  if (!binary) { context.skip('Instale Chromium/Edge o indique CHROME_BIN para ejecutar la integración visual.'); return; }
  const profile = await mkdtemp(path.join(os.tmpdir(), 'v3-decisions-test-'));
  const apiReads = [], detail = { ...activeRows[0], status: 'REJECTED_SETUP_NO_LONGER_VALID', stage: 'DESCARTADA', active: false, score: 61.59, scoreMin: 73, conclusion: 'No se abrió posición: confirmación perdida.', positionId: 99,
    checklist: [{ key: 'revalidation', label: 'Revalidación', state: 'FAIL', reason: 'Confirmación perdida' }, { key: 'risk', label: 'Riesgo autorizado', state: 'NOT_EVALUATED' }],
    timeline: [{ key: 'reset', title: 'Confirmación perdida', at: '2026-10-01T07:31:08Z', evidence: { failures: [{ reason: 'Recovery RSI perdió su trail', code: 'RSI_RECOVERY_LOST', currentValue: 28.9, requiredValue: 29.46 }] } }], scoreBreakdown: { setup: 7.038 }, policyValues: { minScore: 73, strategy: { confirmationSeconds: 19 } }, technical: { code: 'REJECTED_SETUP_NO_LONGER_VALID', decisionIds: [55] }, missingEvidence: [] };
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, cacheDir: path.join(profile, 'vite-cache'), plugins: [{ name: 'decision-fixture-api', configureServer(vite) { vite.middlewares.use(fixtureMiddleware); } }], server: { host: '127.0.0.1', port: 0, hmr: false }, optimizeDeps: { include: ['react', 'react-dom/client', 'axios'] }, appType: 'custom' });
  const script = `import React from 'react'; import {createRoot} from 'react-dom/client'; import Decisions,{EvaluationMetric} from '/src/components/decisions.jsx'; import ActiveWatch from '/src/components/active-watch.jsx'; import '/src/style.css';
    function Fixture(){const [dashboard,setDashboard]=React.useState({activeDecisions:{rows:${JSON.stringify(activeRows)},total:3}}); window.fixtureDashboard=setDashboard; return React.createElement('div',{className:'shell'},React.createElement('aside',{className:'sidebar'},'Fixtures'),React.createElement('main',{className:'main'},React.createElement(EvaluationMetric,{dashboard,open(){}}),React.createElement('section',{className:'card'},React.createElement(ActiveWatch,{items:${JSON.stringify(['BTC', 'ETH', 'SOL', 'XRP', 'LINK', 'PAXG', 'AAVE', 'BNB', 'HYPE', 'MON'].map(symbol => ({ symbol: symbol + 'USDT', watchPriorityScore: 58.07 })))} })),React.createElement(Decisions,{dashboard,viewPosition(id){window.fixturePosition=id;}})));} createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
  async function fixtureMiddleware(req, res, next) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      apiReads.push({ path: url.pathname, status: url.searchParams.get('status'), page: url.searchParams.get('page') });
      res.setHeader('Content-Type', 'application/json');
      if (/\/decision-opportunities\/\d+$/.test(url.pathname)) res.end(JSON.stringify(detail));
      else { const page = Number(url.searchParams.get('page') || 1); res.end(JSON.stringify({ rows: [{ ...activeRows[0], id: page === 2 ? 22 : 21, symbol: page === 2 ? 'PAGE2USDT' : 'HISTORYUSDT', status: 'EXPIRED', stage: 'EXPIRADA', active: false, humanReason: 'No confirmó a tiempo' }], total: 41, page, pages: 3, pageSize: 20 })); }
      return;
    }
    if (url.pathname === '/__decision-test.html' && !url.searchParams.has('html-proxy')) { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml(url.pathname, `<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">${script}</script></html>`)); return; }
    next();
  }
  let browser, socket, call;
  const browserErrors = [];
  try {
    await server.listen();
    const port = server.httpServer.address().port;
    const pageUrl = `http://127.0.0.1:${port}/__decision-test.html`;
    const document = await fetch(pageUrl); assert.equal(document.status, 200); assert.match(document.headers.get('content-type'), /text\/html/); await document.text();
    browser = spawn(binary, ['--headless=new', '--disable-gpu', '--disable-background-networking', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, pageUrl], { windowsHide: true, stdio: 'ignore' });
    const page = await devtools(profile); socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise(resolve => socket.once('open', resolve)); call = protocol(socket);
    socket.on('message', buffer => { const message = JSON.parse(buffer.toString()); if (message.method === 'Runtime.exceptionThrown') browserErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') browserErrors.push(message.params.entry.text); });
    await call('Runtime.enable'); await call('Log.enable');
    const evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.text); return result.result.value; };
    const until = async expression => { for (let i = 0; i < 200; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(50); } throw Error('La UI no alcanzó el estado esperado: ' + expression + '. ' + browserErrors.join(' | ') + ' ' + await evaluate('JSON.stringify({url:location.href,ready:document.readyState,html:document.documentElement.outerHTML.slice(0,500)})')); };
    await call('Page.enable'); await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until('document.querySelectorAll(".decision-row").length===3');
    assert.equal(apiReads.length, 0); assert.equal(await evaluate('document.querySelector(".evaluation-metric strong").textContent'), '3');
    assert.equal(await evaluate('document.querySelector(".decision-tabs [aria-selected=true]").textContent'), 'En evaluación3');
    for (const width of [1366, 1440, 1920, 1024, 768, 390]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
      assert.equal(await evaluate('new Set([...document.querySelectorAll(".active-watch-chip")].map(x=>Math.round(x.getBoundingClientRect().top))).size'), 1);
      if (width >= 1366) assert.equal(await evaluate('document.querySelector(".active-watch").scrollWidth>document.querySelector(".active-watch").clientWidth'), false);
    }
    await evaluate('document.querySelectorAll("[role=tab]")[3].click()'); await until('document.body.textContent.includes("HISTORYUSDT")');
    await evaluate('[...document.querySelectorAll(".pager button")].find(x=>x.textContent.includes("Siguiente")).click()'); await until('document.body.textContent.includes("PAGE2USDT")');
    assert.ok(apiReads.some(request => request.status === 'expired' && request.page === '2'));
    await evaluate('document.querySelector(".decision-row").click()'); await until('document.querySelector(".decision-detail")');
    assert.equal(await evaluate('document.querySelector(".decision-conclusion").textContent'), detail.conclusion);
    assert.equal(await evaluate('document.querySelector("progress").value'), 61.59);
    await evaluate('document.querySelector(".decision-help").focus()'); assert.equal(await evaluate('getComputedStyle(document.querySelector(".decision-help [role=tooltip]")).display'), 'block');
    await evaluate('[...document.querySelectorAll(".decision-detail summary")].find(x=>x.textContent.includes("desglose")).click()'); assert.ok(await evaluate('document.querySelector(".decision-detail").textContent.includes("7,04")'));
    assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
    await evaluate('[...document.querySelectorAll(".decision-detail button")].find(x=>x.textContent.includes("Ver posición")).click()'); assert.equal(await evaluate('window.fixturePosition'), 99);
    await evaluate('[...document.querySelectorAll(".decision-detail button")].find(x=>x.textContent.includes("Cerrar")).click()');
    await evaluate('document.querySelectorAll("[role=tab]")[0].click(); window.fixtureDashboard({activeDecisions:{rows:[],total:0}})'); await until('document.body.textContent.includes("No hay oportunidades en evaluación.")');
    assert.equal(await evaluate('document.querySelectorAll(".decision-row").length'), 0); assert.equal(await evaluate('document.querySelector(".evaluation-metric strong").textContent'), '0');
  } finally {
    if (call) await call('Browser.close').catch(() => {}); socket?.close();
    await server.close();
    if (browser && browser.exitCode == null) await Promise.race([new Promise(resolve => browser.once('exit', resolve)), pause(3000)]);
    // This unique test-owned directory is the only recursive cleanup target.
    const target = path.resolve(profile), parent = path.resolve(os.tmpdir());
    assert.equal(path.dirname(target), parent); assert.ok(path.basename(target).startsWith('v3-decisions-test-'));
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
