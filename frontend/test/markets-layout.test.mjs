import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url);

test('Markets retains four truthful cards and contracts without a technical panel, across viewport sizes',{timeout:45000},async t=>{
  const binary=await browserBinary();if(!binary){t.skip('Local browser unavailable');return;}
  const root=await mkdtemp(path.join(os.tmpdir(),'v3-markets-layout-'));
  let browser,socket,call,refreshes=0,scenario='partial';const errors=[];
  const scanAt=new Date().toISOString(),rows=['BTCUSDT','ETHUSDT'].map((symbol,i)=>({symbol,quoteVolume:20000000+i*10000000,settlementAsset:'USDT',score:80-i,confidence:70,activeWatch:true}));
  const counters={universe:524,eligible:192,analyzed:192,target:192,requested:192,subscribed:192,activeWatch:192,websocketConnections:2};
  const server=await createServer({root:path.resolve(import.meta.dirname,'..'),configFile:false,cacheDir:path.join(root,'cache'),
    plugins:[(await import('@vitejs/plugin-react')).default(),{name:'isolated-markets-layout',configureServer(s){s.middlewares.use(async(req,res,next)=>{
      const pathname=new URL(req.url,'http://fixture').pathname;
      if(pathname.startsWith('/api/')){
        const fresh=scenario==='zero'?0:scenario==='missing'?undefined:scenario==='rotating'?144:scenario==='technical-error'?64:scenario==='technical-stale'?72:150;
        const asOf=new Date(Date.now()-(scenario==='stale'?60000:0)).toISOString();let value;
        if(pathname==='/api/overview')value={mode:'PAPER',settlementAsset:'USDT',state:'RUNNING',asOf,scan:{last:scanAt,counters:{...counters,fresh},watchVolatility:{status:'CURRENT',asOf,symbols:[{symbol:'BTCUSDT',name:'TREND_UP',volatility:'HIGH_VOLATILITY',fresh:true}]}},market:{symbols:{BTCUSDT:{fresh:true},ETHUSDT:{fresh:false}}}};
        else if(pathname==='/api/scanner')value={last:scanAt,counters,rows,analyzed:rows,regimes:{BTCUSDT:{volatility:'HIGH_VOLATILITY'}}};
        else if(pathname==='/api/technical/observability'){
          if(scenario==='technical-error'){res.statusCode=503;res.end('{}');return;}
          value={asOf:scenario==='technical-stale'?new Date(Date.now()-60000).toISOString():asOf,readOnly:true,scanner:{...counters,websocketConnections:scenario==='missing-ws'?null:4,fresh:scenario==='technical-stale'?192:fresh},websocket:{connections:scenario==='zero'?0:scenario==='rotating'?3:scenario==='missing-ws'?undefined:4}};
        }else if(pathname==='/api/scanner/refresh'&&req.method==='POST'){refreshes++;value={ok:true};}
        else{res.statusCode=404;res.end('{}');return;}
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));return;
      }
      if(req.url!='/__markets.html')return next();
      const html=`<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
      import React from'react';import{createRoot}from'react-dom/client';import{Markets}from'/src/components/futures.jsx';import{TradingProvider,useTrading}from'/src/trading-context.jsx';import'/src/style.css';
      function View(){const ctx=useTrading();window.__refresh=ctx.refresh;return ctx.data?React.createElement('main',{className:'content'},React.createElement('div',{className:'workspace-data'},React.createElement(Markets))):null;}
      createRoot(document.getElementById('root')).render(React.createElement(TradingProvider,{onLogout:()=>{}},React.createElement(View)));</script></html>`;
      res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/__markets.html',html));
    });}}],server:{host:'127.0.0.1',port:await availablePort(),strictPort:true}});
  try{
    await server.listen();const origin=server.resolvedUrls.local[0].replace(/\/$/,'');assert.notEqual(new URL(origin).port,'3003');
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+root,origin+'/__markets.html'],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(root,'/__markets.html');socket=new(require('../../backend/node_modules/ws'))(target.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',b=>{const m=JSON.parse(b);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});await call('Runtime.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert.equal(r.exceptionDetails,undefined);return r.result.value;};
    const until=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await pause(50);}assert.fail(expression);};
    const values=()=>evaluate(`[...document.querySelectorAll('.markets-metrics .metric>strong')].map(e=>e.textContent)`);
    await until('document.querySelectorAll(".markets-table tbody tr").length===2');
    assert.deepEqual(await values(),['524','192','192','150']);
    assert.equal(await evaluate(`document.querySelectorAll('.markets-metrics .metric')[3].querySelector('small').textContent`),'4 conexiones WS individuales');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.markets-metrics .metric>small')].slice(0,2).map(e=>e.textContent)`),['Contratos disponibles','Cumplen los filtros']);
    assert.equal(await evaluate(`(()=>{const caption=document.querySelector('.market-scan-caption');return caption.textContent==='Último escaneo: '+caption.querySelector('time').textContent;})()`),true);
    assert.equal(await evaluate(`document.querySelectorAll('.markets-metrics .data-timestamp').length`),1);
    assert.equal(await evaluate(`document.querySelectorAll('.markets-metrics .metric')[2].querySelector('time').dateTime`),scanAt);
    assert.equal(await evaluate(`document.querySelectorAll('.page-header .data-timestamp,.page-header .markets-scan-time').length`),0,'last scan appears once inside Analizados');
    assert.equal(await evaluate(`document.querySelector('.markets-metrics').textContent.includes('Volatilidad')`),false);
    assert.deepEqual(await evaluate(`[...document.querySelector('.workspace-data').children].map(e=>e.classList.contains('page-header')?'header':e.classList.contains('markets-metrics')?'metrics':e.querySelector('h2')?.textContent)`),['header','metrics','Contratos']);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.markets-metrics .metric>span')].map(e=>e.textContent)`),['Universo','Elegibles','Analizados','Seguimiento']);
    assert.equal(await evaluate(`document.querySelectorAll('.configuration-note').length`),0);
    for(const text of ['Objetivo:','Solicitados:','Suscriptos:','Confirmados y frescos:','Evaluados recientemente:','Sin datos frescos:','Conexiones WS:'])assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(text)})`),false,text);
    assert.equal(await evaluate(`document.querySelectorAll('.market-status .badge.good').length`),1,'unfresh row is not marked healthy');
    for(const width of [320,375,430,768,1024,1366,1920]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(60);
      const layout=await evaluate(`(()=>({overflow:document.documentElement.scrollWidth>innerWidth,cards:[...document.querySelectorAll('.markets-metrics .metric')].map(e=>{const r=e.getBoundingClientRect();return{top:r.top,left:r.left,right:r.right,width:r.width,height:r.height};}),gap:document.querySelector('.card').getBoundingClientRect().top-document.querySelector('.markets-metrics').getBoundingClientRect().bottom}))()`);
      assert.equal(layout.overflow,false,'overflow at '+width);assert.equal(layout.cards.length,4);assert.ok(layout.gap>=0&&layout.gap<=32);
      assert.ok(layout.cards.every(c=>c.left>=0&&c.right<=width));
      assert.ok(Math.max(...layout.cards.map(c=>c.width))-Math.min(...layout.cards.map(c=>c.width))<1);
      assert.ok(Math.max(...layout.cards.map(c=>c.height))-Math.min(...layout.cards.map(c=>c.height))<1);
      assert.ok(Math.abs(layout.cards[0].top-layout.cards[1].top)<1);
      if(width>900)assert.ok(Math.abs(layout.cards[0].top-layout.cards[3].top)<1);
      const caption=await evaluate(`(()=>{const e=document.querySelector('.market-scan-caption'),time=e.querySelector('time'),s=getComputedStyle(time),other=getComputedStyle(document.querySelector('.markets-metrics .metric>small')),r=document.createRange(),t=document.createRange();r.selectNode(e.firstChild);t.selectNodeContents(time);return {labelTop:r.getBoundingClientRect().top,timeTop:t.getBoundingClientRect().top,font:s.fontSize,otherFont:other.fontSize,color:s.color,otherColor:other.color,fits:e.scrollWidth<=e.clientWidth};})()`);
      assert.equal(caption.font,caption.otherFont);assert.equal(caption.color,caption.otherColor);assert.equal(caption.fits,true,'caption stays inside its card at '+width);
      if(width>=768)assert.ok(Math.abs(caption.labelTop-caption.timeTop)<1,'last scan label and dynamic time share one line at '+width);
      if(process.env.V3_VISUAL_REVIEW_DIR&&[375,768,1366].includes(width)){
        const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(path.join(process.env.V3_VISUAL_REVIEW_DIR,`markets-${width}.png`),Buffer.from(shot.data,'base64'));
      }
    }
    await evaluate(`(()=>{const e=document.querySelector('[aria-label="Buscar contrato"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'ETH');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until('document.querySelectorAll(".markets-table tbody tr").length===1');assert.ok(await evaluate(`document.querySelector('.markets-table').textContent.includes('ETHUSDT')`));
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Actualizar').click()`);await until('!document.querySelector(".page-header button").disabled');assert.equal(refreshes,1);
    for(const [next,expected,ws]of [['rotating','144','3 conexiones WS individuales'],['zero','0','0 conexiones WS individuales'],['missing','—','4 conexiones WS individuales'],['missing-ws','150','Conexiones WS no disponibles'],['technical-stale','72','2 conexiones WS individuales'],['technical-error','64','2 conexiones WS individuales'],['stale','—','Conexiones WS no disponibles']]){
      scenario=next;await evaluate('window.__refresh()');await until(`document.querySelectorAll('.markets-metrics .metric>strong')[3]?.textContent===${JSON.stringify(expected)}&&document.querySelectorAll('.markets-metrics .metric')[3].querySelector('small').textContent===${JSON.stringify(ws)}`);
      assert.deepEqual((await values()).slice(0,3),['524','192','192']);
    }
    assert.equal(await evaluate(`document.querySelectorAll('.market-status .badge.good').length`),0,'old observations are not presented as fresh');
    assert.deepEqual(errors,[]);
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null&&browser)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-markets-layout-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
