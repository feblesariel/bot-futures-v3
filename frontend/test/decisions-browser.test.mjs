import {availablePort} from '../test-support/browser.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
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
const activeRows = ['DETECTED', 'WATCHING', 'READY'].map((status, index) => ({ id: index + 1, symbol: ['LINKUSDT', 'XRPUSDT', 'SOLUSDT'][index], strategy: 'MEAN_REVERSION', strategyName: 'Reversión a la media', direction: 'LONG', status, stage: ['CONFIRMANDO', 'OBSERVANDO', 'LISTA'][index], active: true, score: index === 0 ? 57.331928 : null, humanReason: 'En evaluación', detectedAt: '2026-10-01T21:39:57Z' }));

test('browser verifies active-only defaults, tabs, page 2, detail/help and responsive shared Watch', { timeout: 60000 }, async context => {
  const binary = await browserBinary();
  if (!binary) { context.skip('Instale Chromium/Edge o indique CHROME_BIN para ejecutar la integración visual.'); return; }
  const profile = await mkdtemp(path.join(os.tmpdir(), 'v3-decisions-test-'));
  const screenshots=path.join(os.tmpdir(),'bot-v3-decision-ui-review');await mkdir(screenshots,{recursive:true});
  const apiReads = [], detail = { ...activeRows[0], symbol:'USELESSUSDT',strategy:'TREND_PULLBACK',strategyName:'Pullback de tendencia',strategyEngineVersion:'3.1',direction:'SHORT',status:'REJECTED_LOW_SCORE',stage:'DESCARTADA',active:false,score:57.331928,scoreMin:70,conclusion:'No se abrió posición: score insuficiente.',positionId:99,
    detectedAt:'2026-10-01T21:25:44Z',finalizedAt:'2026-10-01T21:34:11Z',regime:{name:'TREND_DOWN',confidence:38.034},
    checklist:['regime','setup','structure','momentum','volume'].map(key=>({key,label:key,state:'PASS'})).concat([{key:'risk',label:'Riesgo autorizado',state:'NOT_EVALUATED'}]),
    timeline:[
      {key:'created',type:'OPPORTUNITY_CREATED',title:'Oportunidad creada',at:'2026-10-01T21:25:44Z'},
      {key:'start',type:'CONFIRMATION_STARTED',title:'Confirmación iniciada',at:'2026-10-01T21:25:44Z',evidence:{mode:'PERSISTENCE',requiredMs:507155,conditionValidSince:1790889944000}},
      {key:'confirmed',type:'CONFIRMATION_CONFIRMED',title:'Confirmación conseguida',at:'2026-10-01T21:26:00Z'},
      {key:'score',type:'SCORE_CALCULATED',title:'Score calculado',at:'2026-10-01T21:34:09Z',evidence:{score:57.331928,snapshotId:'a'.repeat(64),snapshot:{id:'a'.repeat(64),input:{regimeConfidence:38.034123456,featuresSnapshot:{'5m':{close:169.61,ema20:169.623237}}},options:{weights:{regime:14}}}}},
      {key:'revalidation',type:'REVALIDATION_APPROVED',title:'Revalidación aprobada',at:'2026-10-01T21:34:10Z'},
      {key:'terminal',type:'OPPORTUNITY_REJECTED',code:'REJECTED_LOW_SCORE',title:'Descartada por score',reason:'Score menor al mínimo.',at:'2026-10-01T21:34:11Z'},
      {key:'auxiliary',type:'OPPORTUNITY_REJECTED',code:'REJECTED_STALE',title:'Descarte auxiliar por datos stale',reason:'Datos de mercado desactualizados.',at:'2026-10-01T21:34:13Z'}
    ],scoreBreakdown:{setup:7.038},policyValues:{minScore:70,strategy:{confirmationSeconds:19,confirmationMode:'PERSISTENCE'}},technical:{code:'REJECTED_LOW_SCORE',reasons:'Score menor al mínimo.',decisionIds:[55]},missingEvidence:[]};
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, cacheDir: path.join(profile, 'vite-cache'), plugins: [{ name: 'decision-fixture-api', configureServer(vite) { vite.middlewares.use(fixtureMiddleware); } }], server: { host: '127.0.0.1', port: await availablePort(), hmr: false, ws: false }, optimizeDeps: { include: ['react', 'react-dom/client', 'axios'] }, appType: 'custom' });
  const script = `import React from 'react'; import {createRoot} from 'react-dom/client'; import Decisions,{EvaluationMetric} from '/src/components/decisions.jsx'; import ActiveWatch from '/src/components/active-watch.jsx'; import '/src/style.css';import {date} from '/src/format.js';window.fixtureDate=date;
    function Fixture(){const [dashboard,setDashboard]=React.useState({activeDecisions:{rows:${JSON.stringify(activeRows)},total:3}}); window.fixtureDashboard=setDashboard; return React.createElement('div',{className:'shell'},React.createElement('aside',{className:'sidebar'},'Fixtures'),React.createElement('main',{className:'main'},React.createElement(EvaluationMetric,{dashboard,open(){}}),React.createElement('section',{className:'card'},React.createElement(ActiveWatch,{items:${JSON.stringify(['BTC', 'ETH', 'SOL', 'XRP', 'LINK', 'PAXG', 'AAVE', 'BNB', 'HYPE', 'MON'].map(symbol => ({ symbol: symbol + 'USDT', watchPriorityScore: 58.07 })))} })),React.createElement(Decisions,{dashboard,viewPosition(id){window.fixturePosition=id;}})));} createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
  async function fixtureMiddleware(req, res, next) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      apiReads.push({ method:req.method, path: url.pathname, status: url.searchParams.get('status'), page: url.searchParams.get('page') });
      res.setHeader('Content-Type', 'application/json');
      if(req.method!=='GET'){res.statusCode=403;res.end(JSON.stringify({message:'Fixture de sólo lectura'}));return;}
      if (url.pathname === '/api/decision-opportunities/counts') res.end(JSON.stringify({ active: 999, executed: 7, notExecuted: 41, mode: 'LIVE', settlementAsset: 'USDT' }));
      else if (/\/decision-opportunities\/\d+$/.test(url.pathname)) res.end(JSON.stringify(detail));
      else {
        const page = Number(url.searchParams.get('page') || 1), executed = url.searchParams.get('status') === 'executed';
        const rows = executed ? [{ ...activeRows[0], id: 20, symbol: 'EXECUTEDUSDT', status: 'EXECUTED', stage: 'EJECUTADA', active: false, humanReason: 'Entrada ejecutada' }] : page === 2 ? [{ ...activeRows[0], id: 22, symbol: 'PAGE2USDT', status: 'EXPIRED', stage: 'EXPIRADA', active: false, humanReason: 'No confirmó a tiempo' }] : ['REJECTED_LOW_SCORE', 'INVALIDATED', 'EXPIRED'].map((status, index) => ({ ...activeRows[0], id: 21 + index, symbol: ['HISTORYUSDT', 'INVALIDATEDUSDT', 'EXPIREDUSDT'][index], status, stage: status === 'EXPIRED' ? 'EXPIRADA' : 'DESCARTADA', active: false, humanReason: ['Score insuficiente', 'Setup invalidado', 'Expirada sin confirmar'][index] }));
        res.end(JSON.stringify({ rows, total: executed ? 7 : 41, page, pages: executed ? 1 : 3, pageSize: 20 }));
      }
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
    const capture=async(name)=>{const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(screenshots,name+'.png'),Buffer.from(shot.data,'base64'));};
    await call('Page.enable');
    await call('Emulation.setTimezoneOverride', { timezoneId: 'America/Argentina/Buenos_Aires' });
    await call('Page.reload');
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until('document.querySelectorAll(".decision-row").length===3');
    await until('document.querySelectorAll("[role=tab]")[2].textContent==="No ejecutadas41"');
    assert.ok(apiReads.every(request => request.path === '/api/decision-opportunities/counts')); assert.equal(await evaluate('document.querySelector(".evaluation-metric strong").textContent'), '3');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("[role=tab]")].map(x=>x.textContent)'), ['En evaluación3', 'Ejecutadas7', 'No ejecutadas41']);
    assert.equal(await evaluate('document.querySelector(".decision-tabs [aria-selected=true]").textContent'), 'En evaluación3');
    let desktopTracks;
    for (const width of [1366, 1440, 1920, 1024, 768, 390]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
      if(width<600)assert.equal(await evaluate('document.querySelector(".decision-tabs").scrollWidth>document.querySelector(".decision-tabs").clientWidth'),false,'All three tabs and counts fit mobile without horizontal scrolling');
      assert.equal(await evaluate('document.querySelector(".decision-time").textContent===window.fixtureDate("2026-10-01T21:39:57Z")'),true);
      assert.equal(await evaluate('document.querySelector(".decision-time").textContent'),'01/10/2026 18:39:57');
      assert.equal(await evaluate('document.querySelector(".decision-score").firstChild.textContent'),'57,33');
      assert.equal(await evaluate('(()=>{const range=document.createRange();range.selectNodeContents(document.querySelector(".decision-time"));return new Set([...range.getClientRects()].map(r=>Math.round(r.top))).size;})()'),1);
      if(width>=1366){
        assert.equal(await evaluate('document.querySelector(".decision-result").getBoundingClientRect().width>=document.querySelector(".decision-strategy").getBoundingClientRect().width'),true);
        assert.equal(await evaluate('getComputedStyle(document.querySelector(".decision-row")).gridTemplateColumns.split(" ").length'),7);
        const geometry = await evaluate('(()=>{const row=document.querySelector(".decision-row"),head=document.querySelector(".decision-columns"),style=getComputedStyle(row),tracks=style.gridTemplateColumns.split(" ").map(parseFloat),right=row.getBoundingClientRect().right-parseFloat(style.paddingRight);return {tracks,header:getComputedStyle(head).gridTemplateColumns.split(" ").map(parseFloat),used:tracks.reduce((sum,size)=>sum+size,0)+6*parseFloat(style.columnGap),available:row.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),last:row.lastElementChild.getBoundingClientRect().right,right};})()');
        assert.deepEqual(geometry.tracks,geometry.header);
        assert.ok(Math.abs(geometry.used-geometry.available)<1,'Columns fill the available width');
        assert.ok(Math.abs(geometry.last-geometry.right)<1,'Result reaches the right table edge');
        if(width===1366)desktopTracks=geometry.tracks;
        if(width===1920)assert.ok(geometry.tracks.every((size,index)=>size>desktopTracks[index]),'Every column shares additional desktop space');
      }else assert.equal(await evaluate('getComputedStyle(document.querySelector(".decision-columns")).display'),'none');
      if([1366,390].includes(width))await capture('table-'+width);
      assert.equal(await evaluate('new Set([...document.querySelectorAll(".active-watch-chip")].map(x=>Math.round(x.getBoundingClientRect().top))).size'), 1);
      if (width >= 1366) assert.equal(await evaluate('document.querySelector(".active-watch").scrollWidth>document.querySelector(".active-watch").clientWidth'), false);
    }
    await evaluate('document.querySelectorAll("[role=tab]")[1].click()'); await until('document.body.textContent.includes("EXECUTEDUSDT")');
    assert.equal(await evaluate('document.body.textContent.includes("HISTORYUSDT")'), false);
    await evaluate('document.querySelectorAll("[role=tab]")[2].click()'); await until('document.body.textContent.includes("HISTORYUSDT")');
    assert.equal(await evaluate('document.body.textContent.includes("EXECUTEDUSDT")'), false);
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".decision-result")].map(x=>x.textContent)'), ['Score insuficiente', 'Setup invalidado', 'Expirada sin confirmar']);
    await evaluate('[...document.querySelectorAll(".pager button")].find(x=>x.textContent.includes("Siguiente")).click()'); await until('document.body.textContent.includes("PAGE2USDT")');
    assert.ok(apiReads.some(request => request.status === 'notExecuted' && request.page === '2'));
    await evaluate('document.querySelector(".decision-row").click()'); await until('document.querySelector(".decision-detail")');
    assert.equal(await evaluate('document.querySelector(".decision-conclusion").textContent'),'No se abrió una posición porque el score final fue 57,33, inferior al mínimo requerido de 70,00.');
    assert.equal(await evaluate('document.querySelector(".decision-date").textContent'),'01/10/2026 18:25:44');
    assert.equal(await evaluate('document.querySelector(".decision-score-card strong").textContent'),'57,33 / 100');
    assert.equal(await evaluate('document.querySelector(".decision-score-card small").textContent'),'Mínimo requerido: 70,00');
    assert.ok(await evaluate('[...document.querySelectorAll(".decision-overview .metric > span")].some(label=>label.textContent==="Duración")'));
    assert.equal(await evaluate('document.querySelector("progress").value'),57.331928);
    assert.equal(await evaluate('document.querySelector(".decision-score-composition").open'),false);
    assert.equal(await evaluate('document.querySelector(".decision-technical").open'),false);
    assert.equal(await evaluate('document.querySelector(".decision-timeline").textContent.includes("stale")'),false);
    assert.equal(await evaluate('document.querySelectorAll(".decision-timeline > li").length'),5);
    for(const width of [1366,1440,1920,1024,768,390,360]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:width<600?640:900,deviceScaleFactor:1,mobile:width<600});
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false);
      assert.equal(await evaluate('document.querySelector(".decision-detail").scrollWidth>document.querySelector(".decision-detail").clientWidth'),false);
      assert.equal(await evaluate('document.querySelector(".decision-detail").scrollTop'),0);
      assert.equal(await evaluate('(()=>{const conclusion=document.querySelector(".decision-conclusion").getBoundingClientRect(),modal=document.querySelector(".decision-detail").getBoundingClientRect();return conclusion.top>=modal.top&&conclusion.bottom<=modal.bottom;})()'),true);
      if([1366,390].includes(width))await capture('detail-'+width);
    }
    await evaluate('document.querySelector(".decision-help").focus()');assert.equal(await evaluate('getComputedStyle(document.querySelector(".decision-help [role=tooltip]")).display'),'block');
    await evaluate('document.querySelector(".decision-score-composition > summary").click()');assert.equal(await evaluate('document.querySelector(".decision-score-composition").open'),true);assert.ok(await evaluate('document.querySelector(".decision-score-composition").textContent.includes("7,04")'));
    await evaluate('document.querySelector(".decision-technical > summary").click()');
    await evaluate('[...document.querySelectorAll(".decision-technical summary")].find(x=>x.textContent.includes("Registro completo")).click()');
    assert.ok(await evaluate('document.querySelector(".decision-technical").textContent.includes("PERSISTENCE")'));
    assert.ok(await evaluate('document.querySelector(".decision-technical").textContent.includes("507.155")'));
    assert.ok(await evaluate('document.querySelector(".decision-technical").textContent.includes("Descarte auxiliar por datos stale")'));
    await evaluate('[...document.querySelectorAll(".decision-technical summary")].find(x=>x.textContent.includes("Inputs y pesos exactos")).click()');
    assert.ok(await evaluate('document.querySelector(".decision-technical pre").textContent.includes("38.034123456")'));
    const technicalOverflow=await evaluate('(()=>{const modal=document.querySelector(".decision-detail"),box=modal.getBoundingClientRect();return {overflow:modal.scrollWidth>modal.clientWidth,nodes:[...modal.querySelectorAll("*")].filter(x=>x.getBoundingClientRect().right>box.right).slice(0,8).map(x=>({tag:x.tagName,className:x.className,width:x.getBoundingClientRect().width,text:x.textContent.slice(0,40)}))};})()');
    assert.equal(technicalOverflow.overflow,false,JSON.stringify(technicalOverflow.nodes));
    assert.equal(await evaluate('document.querySelector(".decision-timeline").textContent.includes("Descarte auxiliar")'),false);
    await evaluate('[...document.querySelectorAll(".decision-detail button")].find(x=>x.textContent.includes("Ver posición")).click()'); assert.equal(await evaluate('window.fixturePosition'), 99);
    await evaluate('[...document.querySelectorAll(".decision-detail button")].find(x=>x.textContent.includes("Cerrar")).click()');
    await evaluate('document.querySelectorAll("[role=tab]")[0].click(); window.fixtureDashboard({activeDecisions:{rows:[],total:0}})'); await until('document.body.textContent.includes("No hay oportunidades en evaluación.")');
    assert.ok(apiReads.every(request=>request.method==='GET'));
    assert.equal(await evaluate('document.querySelectorAll(".decision-row").length'), 0); assert.equal(await evaluate('document.querySelector(".evaluation-metric strong").textContent'), '0');
    assert.equal(await evaluate('document.querySelector(".decision-tabs [aria-selected=true]").textContent'), 'En evaluación0');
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
