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
      const page = targets.find(target => target.type === 'page' && target.url.includes('/__product-test.html'));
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
test('complete product: safe fixture, all screens and responsive widths, presets/custom, restore modal and no manual reconnect', {timeout:90000}, async context=>{
  const binary=await browserBinary();
  if(!binary){context.skip('Se requiere Chromium/Edge local.');return;}
  const {mkdir,writeFile}=await import('node:fs/promises');
  const profile=await mkdtemp(path.join(os.tmpdir(),'v3-product-test-'));
  const screenshots=path.join(os.tmpdir(),'bot-v3-ux-review');await mkdir(screenshots,{recursive:true});
  const {factoryPolicy}=require('../../backend/src/services/policy');
  const profiles=require('../../backend/src/services/risk-profiles');
  const policy=factoryPolicy();
  const watch=['ZEC','ARB','BTC','ETH','SOL','XRP','LINK','AAVE','BNB','PAXG'].map((base,index)=>({symbol:base+'USDT',watchPriorityScore:72.54-index}));
  const config={revision:1,mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',onboardingCompleted:true,paperBalance:5000,paperInitialEquity:5000,policy,factoryPolicy:policy,riskProfiles:profiles.presets,riskProfileLabels:profiles.labels,
    policyFields:require('../../backend/src/services/policy-context').fields,policyLimits:require('../../backend/src/services/policy-validation').policyLimits,configurationAccess:{editable:true,managedOpenPositions:0,canChangeMode:true,canChangeSettlement:true},binance:{credentialsConfigured:false},telegram:{credentialsConfigured:false,enabled:false}};
  const dashboard={mode:'PAPER',settlementAsset:'USDT',state:'STOPPED',engineState:'STOPPED',systemHealth:'READY',policy,positions:[],scan:{total:50,eligible:30,watchlist:watch},capital:{state:'NORMAL',ownPositionCount:0,riskBasis:5000,openRisk:0,cashFreeCapital:5000,availableCapital:5000},portfolio:{longRisk:0,shortRisk:0},market:{state:'STALE'},performance:{},learning:{state:'COLLECTING',sampleCount:12,minimumSampleSize:50},activeDecisions:{rows:[],total:0},finances:{assets:[{asset:'USDT',walletBalance:5000,marginBalance:5000,availableBalance:5000,unrealizedPnl:0}],selected:{marginBalance:5000},summary:{totalMarginBalance:5000}}};
  const scanner={cycleId:'fixture',watchlist:watch,analyzed:watch.map(item=>({...item,cycleId:'fixture'})),rows:watch.map(item=>({...item,eligible:true,quoteVolume:100000000,spreadPct:.02,funding:.0001})),regimes:{}};
  const requests=[],errors=[];
  const script=`import React from 'react';import {createRoot} from 'react-dom/client';import App,{Login,FirstRunWizard} from '/src/App.jsx';import '/src/style.css';sessionStorage.setItem('v3_token','fixture-only');function Fixture(){const [aux,setAux]=React.useState(null);window.fixtureAux=setAux;return aux==='login'?React.createElement(Login,{onLogin(){}}):aux==='wizard'?React.createElement(FirstRunWizard,{config:${JSON.stringify(config)},complete(){throw Error('Fixture must not save onboarding');},busy:false}):React.createElement(App);}createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
  const server=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,cacheDir:path.join(profile,'vite-cache'),plugins:[{name:'safe-product-fixture',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname.startsWith('/api/')){
      requests.push({path:url.pathname,method:req.method});res.setHeader('Content-Type','application/json');
      if(req.method!=='GET'){res.statusCode=403;res.end(JSON.stringify({message:'Las mutaciones no se ejecutan en esta auditoría.'}));return;}
      const result=url.pathname==='/api/config'?config:url.pathname==='/api/dashboard'?dashboard:url.pathname==='/api/scanner'?scanner:url.pathname==='/api/portfolio'?dashboard:url.pathname==='/api/decision-opportunities/counts'?{active:0,executed:0,notExecuted:0,mode:'PAPER',settlementAsset:'USDT'}:{rows:[],total:0,pages:1,page:1};res.end(JSON.stringify(result));return;
    }
    if(['/__product-test.html','/opportunities','/decisions'].includes(url.pathname)&&!url.searchParams.has('html-proxy')){res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(url.pathname,`<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Binance Futures Trading Bot V3</title><div id="root"></div><script type="module">${script}</script></html>`));return;}
    next();
  });}}],server:{host:'127.0.0.1',port:0,hmr:false},optimizeDeps:{include:['react','react-dom/client','axios']},appType:'custom'});
  let browser,socket,call;
  try{
    await server.listen();const pageUrl=`http://127.0.0.1:${server.httpServer.address().port}/__product-test.html`;
    browser=spawn(binary,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,pageUrl],{windowsHide:true,stdio:'ignore'});
    const page=await devtools(profile);socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',buffer=>{const message=JSON.parse(buffer);if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);});
    await call('Runtime.enable');await call('Page.enable');
    const evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression:`(()=>{${expression.startsWith('const ')?expression:'return ('+expression+');'}})()`,returnByValue:true});if(result.exceptionDetails)throw Error((result.exceptionDetails.exception?.description||result.exceptionDetails.text)+' '+errors.join(' | '));return result.result.value;};
    const until=async expression=>{for(let i=0;i<200;i++){if(await evaluate(`Boolean(${expression})`))return;await pause(50);}throw Error('UI pendiente: '+expression+' '+errors.join(' | '));};
    const viewport=width=>call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<600});
    const capture=async(name,width)=>{if(![1366,390].includes(width))return;const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(screenshots,`${name}-${width}.png`),Buffer.from(shot.data,'base64'));};
    await until('document.querySelector(".sidebar nav")');
    for(const [key,label] of [['center','Centro de mando'],['scanner','Mercados'],['decisions','Oportunidades'],['portfolio','Portafolio'],['settings','Configuración'],['help','Ayuda']]){
      await evaluate(`[...document.querySelectorAll('.sidebar nav button')].find(x=>x.textContent===${JSON.stringify(label)}).click()`);
      await until(`document.querySelector('.top h1')?.textContent===${JSON.stringify(label)} && !document.querySelector('.section-loading')`);
      if(key==='scanner'){await until('document.querySelector(".markets-scanner table")');assert.equal(await evaluate('document.querySelectorAll(".active-watch-chip").length'),0);assert.equal(await evaluate('document.body.textContent.includes("Reconectar")'),false);assert.equal(await evaluate('document.querySelectorAll(".markets-scanner tbody tr").length'),10);}
      if(key==='decisions'){assert.equal(await evaluate('location.pathname'),'/opportunities');assert.equal(await evaluate('document.querySelectorAll("[role=tab]").length'),3);assert.equal(await evaluate('document.querySelector("[role=tab][aria-selected=true]").textContent'),'En evaluación0');}
      for(const width of [1366,1440,1920,768,390]){
        await viewport(width);assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false,`${key} overflow ${width}`);
        if(key==='center'){
          assert.equal(await evaluate('getComputedStyle(document.querySelector(".active-watch")).gap'),'10px');
          assert.equal(await evaluate('[...document.querySelectorAll(".active-watch-chip span")].map(x=>x.textContent).join(",")'),'ZEC,ARB,BTC,ETH,SOL,XRP,LINK,AAVE,BNB,PAXG');
          if(width>=1366){assert.equal(await evaluate('document.querySelector(".active-watch").scrollWidth>document.querySelector(".active-watch").clientWidth'),false);assert.equal(await evaluate('new Set([...document.querySelectorAll(".active-watch-chip")].map(x=>Math.round(x.getBoundingClientRect().top))).size'),1);}
        }
        await capture(key,width);
      }
    }
    for(const route of ['/decisions?source=bookmark#evidence','/opportunities']){
      await call('Page.navigate',{url:new URL(route,pageUrl).href});
      await until('document.querySelector(".top h1")?.textContent==="Oportunidades"');
      assert.equal(await evaluate('location.pathname'),'/opportunities');
      assert.equal(await evaluate('document.querySelector("[role=tab][aria-selected=true]").textContent'),'En evaluación0');
      if(route.startsWith('/decisions')){assert.equal(await evaluate('location.search'),'?source=bookmark');assert.equal(await evaluate('location.hash'),'#evidence');}
    }
    await evaluate('[...document.querySelectorAll(".sidebar nav button")].find(x=>x.textContent==="Configuración").click()');await until('document.querySelector(".risk-settings")');
    await evaluate(`const profile=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.value==='AGGRESSIVE'));profile.value='AGGRESSIVE';profile.dispatchEvent(new Event('change',{bubbles:true}));`);
    await until(`[...document.querySelectorAll('.risk-settings input')].some(x=>x.closest('label').textContent.includes('Riesgo máximo por operación')&&x.value==='1')`);
    await evaluate(`const field=[...document.querySelectorAll('.risk-settings input')].find(x=>x.closest('label').textContent.includes('Riesgo máximo por operación'));Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'0.7');field.dispatchEvent(new Event('input',{bubbles:true}));`);
    await until(`[...document.querySelectorAll('select')].some(x=>x.value==='CUSTOM')`);
    await evaluate(`const profile=[...document.querySelectorAll('select')].find(x=>x.value==='CUSTOM');profile.value='AGGRESSIVE';profile.dispatchEvent(new Event('change',{bubbles:true}));`);
    await until(`[...document.querySelectorAll('.risk-settings input')].some(x=>x.closest('label').textContent.includes('Riesgo máximo por operación')&&x.value==='1')`);
    // Remount to discard local edits, then review administrative confirmation.
    await evaluate('[...document.querySelectorAll(".sidebar nav button")].find(x=>x.textContent==="Ayuda").click()');await until('document.querySelector(".glossary-search")');
    await evaluate('[...document.querySelectorAll(".sidebar nav button")].find(x=>x.textContent==="Configuración").click()');await until('document.querySelector(".risk-settings")');
    await evaluate('(()=>{const button=[...document.querySelectorAll("button")].find(x=>x.textContent==="Restaurar configuración predeterminada");button.focus();button.click();})()');await until('document.querySelector("[role=dialog]")');
    assert.match(await evaluate('document.querySelector("[role=dialog]").textContent'),/configuración PAPER[\s\S]*No se borrarán balances, historial, credenciales ni resultados/);
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await until('!document.querySelector("[role=dialog]")');
    assert.equal(await evaluate('document.activeElement.textContent'),'Restaurar configuración predeterminada');
    for(const aux of ['login','wizard']){
      await evaluate(`window.fixtureAux(${JSON.stringify(aux)})`);await until(aux==='login'?'document.querySelector(".login")':'document.querySelector(".wizard")');
      for(const width of [1366,1440,1920,768,390]){await viewport(width);assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false,`${aux} overflow ${width}`);await capture(aux,width);}
      assert.ok(await evaluate('document.body.textContent.includes("Binance Futures Trading Bot V3")'));
      if(aux==='wizard'){for(let i=0;i<4;i++){await evaluate('[...document.querySelectorAll("button")].find(x=>x.textContent==="Continuar").click()');await pause(50);assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false);}assert.ok(await evaluate('document.body.textContent.includes("Moderado")'));}
    }
    assert.deepEqual(errors,[]);assert.ok(requests.every(request=>request.method==='GET'));assert.ok(!requests.some(request=>request.path.includes('reconnect')||request.path.includes('/engine/')));
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser&&browser.exitCode==null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(3000)]);
    const target=path.resolve(profile);assert.equal(path.dirname(target),path.resolve(os.tmpdir()));assert.ok(path.basename(target).startsWith('v3-product-test-'));await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
