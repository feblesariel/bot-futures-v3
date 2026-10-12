import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url),WebSocket=require('../../backend/node_modules/ws');

test('history summary follows every filter, full pages and accounting contexts', {timeout:60000}, async()=>{
  const binary=await browserBinary();assert.ok(binary,'Local Edge/Chromium required');
  const dir=await mkdtemp(path.join(os.tmpdir(),'v3-history-summary-'));
  const overview={mode:'PAPER',settlementAsset:'USDT',paperGeneration:2,capital:{accountingGeneration:2},asOf:'2026-10-11T12:00:00Z'};
  const base={mode:'PAPER',settlementAsset:'USDT',paperGeneration:2,status:'CLOSED',symbol:'BTCUSDT',strategy:'TREND_PULLBACK',side:'LONG',closedAt:'2026-10-10T12:00:00Z',closeReason:'TAKE_PROFIT',entryPrice:100,exitPrice:101,leverage:1};
  // Synthetic API only: no .env, DB, production backend or mutation requests.
  const rows=[
    {netPnl:10},
    {strategy:'BREAKOUT',side:'SHORT',symbol:'ETHUSDT',closeReason:'BREAK_EVEN',netPnl:-.1},
    {strategy:'BREAKOUT',closeReason:'MANUAL',netPnl:0},
    {side:'SHORT',symbol:'SOLUSDT',closeReason:'BREAK_EVEN',netPnl:.02,closedAt:'2026-10-09T23:59:59Z'},
    {closeReason:'BREAK_EVEN',netPnl:-1e-12},
    {netPnl:1e-12,closedAt:'2026-10-11T00:00:00Z'},
    {netPnl:null},
    {symbol:'ETHUSDT',netPnl:0},
    ...Array.from({length:22},()=>({netPnl:2})),
    {paperGeneration:1,netPnl:-3},
    {mode:'LIVE',generation:2,netPnl:3},
    {mode:'LIVE',generation:1,netPnl:-3},
    {settlementAsset:'USDC',netPnl:0},
  ].map((row,i)=>({...base,...row,id:i+1}));
  const requests=[],errors=[];let held=null,holdNext=false;
  const server=await createServer({configFile:false,appType:'custom',cacheDir:path.join(dir,'vite-cache'),
    plugins:[{name:'history-summary-fixture',configureServer(s){s.middlewares.use(async(req,res,next)=>{
      const url=new URL(req.url,'http://fixture');
      if(url.pathname==='/__history-summary-test.html'&&!url.searchParams.has('html-proxy')){
        res.setHeader('Content-Type','text/html');
        res.end(await s.transformIndexHtml(url.pathname,'<html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from"react";import{createRoot}from"react-dom/client";import{TradingProvider,useTrading}from"/src/trading-context.jsx";import HistoryPage from"/src/components/history.jsx";import"/src/style.css";function Loaded(){const{data,refresh}=useTrading();window.refreshTrading=refresh;return data?React.createElement("main",{style:{padding:16}},React.createElement(HistoryPage)):null;}createRoot(document.getElementById("root")).render(React.createElement(TradingProvider,{onLogout:()=>{}},React.createElement(Loaded)));</script></html>'));return;
      }
      if(!url.pathname.startsWith('/api/'))return next();
      assert.equal(req.method,'GET','UI never mutates the fixture');
      res.setHeader('Content-Type','application/json');
      if(url.pathname==='/api/overview'){res.end(JSON.stringify(overview));return;}
      assert.equal(url.pathname,'/api/history');
      const q=Object.fromEntries(url.searchParams);requests.push(q);
      let selected=rows.filter(row=>row.mode===q.mode&&row.settlementAsset===overview.settlementAsset&&
        (q.measurement==='all'||(q.mode==='PAPER'?row.paperGeneration===overview.paperGeneration:row.generation===overview.capital.accountingGeneration)));
      const options={strategies:[...new Set(selected.map(r=>r.strategy))],closeReasons:[...new Set(selected.map(r=>r.closeReason))]};
      for(const [key,field]of [['symbol','symbol'],['strategy','strategy'],['direction','side'],['closeReason','closeReason']])if(q[key])selected=selected.filter(r=>key==='symbol'?r.symbol.includes(q[key]):r[field]===q[key]);
      if(q.from)selected=selected.filter(r=>r.closedAt.slice(0,10)>=q.from);
      if(q.to)selected=selected.filter(r=>r.closedAt.slice(0,10)<=q.to);
      const summary={total:selected.length,wins:selected.filter(r=>r.netPnl!=null&&r.netPnl>0).length,losses:selected.filter(r=>r.netPnl!=null&&r.netPnl<0).length,breakeven:selected.filter(r=>r.netPnl!=null&&r.netPnl===0).length,unclassified:selected.filter(r=>r.netPnl==null).length};
      summary.winRate=summary.wins+summary.losses?summary.wins/(summary.wins+summary.losses)*100:null;
      const page=Number(q.page),pageSize=Number(q.pageSize);
      const payload={rows:selected.slice((page-1)*pageSize,page*pageSize),summary,total:selected.length,page,pageSize,pages:Math.max(1,Math.ceil(selected.length/pageSize)),filterOptions:options,asOf:overview.asOf};
      const respond=()=>res.end(JSON.stringify(payload));
      if(holdNext){holdNext=false;held=respond;}else respond();
    });}}],
    server:{host:'127.0.0.1',port:await availablePort(),hmr:false,ws:false},
    optimizeDeps:{include:['react','react-dom/client','axios']},
  });
  let browser,socket,call;
  try{
    await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+dir,origin+'/__history-summary-test.html'],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(dir,'/__history-summary-test.html');
    socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',buffer=>{const event=JSON.parse(buffer);if(event.method==='Runtime.exceptionThrown')errors.push(event.params.exceptionDetails.text);});
    await call('Runtime.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
    const until=async condition=>{for(let i=0;i<160;i++){if(await (typeof condition==='function'?condition():evaluate(condition)))return;await pause(50);}throw Error('Timed out: '+condition);};
    const metrics='[...document.querySelectorAll(".history-summary dd")].map(e=>e.textContent)';
    const expect=async values=>{await until('JSON.stringify('+metrics+')==='+JSON.stringify(JSON.stringify(values)));assert.deepEqual(await evaluate(metrics),values);};
    const change=async(label,value)=>{await evaluate(`(()=>{const e=document.querySelector('[aria-label=${JSON.stringify(label)}]');Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);};
    const clear=async()=>{
      for(const [label,value]of [['Buscar contrato',''],['Estrategia',''],['Dirección',''],['Motivo de cierre',''],['Período','all'],['Medición','current']])await change(label,value);
      await expect(['30','25','2','92,6%']);
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-filters input,.history-filters select")].map(e=>e.value)'),['current','','','','','all']);
    };
    await expect(['30','25','2','92,6%']);
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-summary dt")].map(e=>e.textContent)'),['Operaciones','Ganadas','Perdidas','Win rate'],'BE remains in the API but is absent from the visual summary');
    // Changing a regular filter must not add a grid row or move summary/table.
    // Custom dates deliberately retain their existing extra input row.
    const geometry='[document.querySelector(".history-summary"),document.querySelector(".table-wrap")].map(e=>e.getBoundingClientRect().top+scrollY)';
    for(const width of [1440,1024,390,320]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<600});await pause(70);
      const baseline=await evaluate(geometry);
      assert.equal(await evaluate('document.querySelector(".history-filters button")===null'),true,'no button or reserved element');
      for(const [label,value,expected]of [
        ['Buscar contrato','ETH',['2','0','1','0,0%']],
        ['Estrategia','BREAKOUT',['2','0','1','0,0%']],
        ['Dirección','SHORT',['2','1','1','50,0%']],
        ['Motivo de cierre','BREAK_EVEN',['3','1','2','33,3%']],
        ['Período','7d',['30','25','2','92,6%']],
      ]){
        const before=requests.length;await change(label,value);
        await until(()=>requests.length>before);await expect(expected);
        assert.deepEqual(await evaluate(geometry),baseline,label+' active has stable vertical layout at '+width);
        assert.equal(await evaluate('document.querySelector(".history-filters button")===null'),true,'active filters have no replacement button');
        await clear();assert.deepEqual(await evaluate(geometry),baseline,label+' restored has stable vertical layout at '+width);
      }
    }
    await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    assert.equal(await evaluate('document.querySelectorAll("tbody tr").length'),20,'summary covers all 30 despite 20 visible');
    assert.equal(await evaluate('document.querySelector(".history-filters").nextElementSibling.className'),'history-summary');
    assert.equal(await evaluate('document.querySelector(".history-summary .positive").textContent'),'25');
    assert.equal(await evaluate('document.querySelector(".history-summary .negative").textContent'),'2');
    assert.match(await evaluate('document.querySelector(".history-summary dt").title'),/sin resultado neto confirmado/);
    await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Siguiente").click()');
    await until('document.querySelectorAll("tbody tr").length===10');await expect(['30','25','2','92,6%']);assert.equal(requests.at(-1).page,'2');
    await change('Estrategia','TREND_PULLBACK');await expect(['28','25','1','96,2%']);assert.equal(requests.at(-1).page,'1');await clear();
    await change('Dirección','SHORT');await expect(['2','1','1','50,0%']);await clear();
    await change('Buscar contrato','eth');await expect(['2','0','1','0,0%']);assert.equal(requests.at(-1).symbol,'ETH');await clear();
    await change('Motivo de cierre','BREAK_EVEN');await expect(['3','1','2','33,3%']);await clear();
    await change('Motivo de cierre','MANUAL');await expect(['1','0','0','—']);await clear();
    await change('Período','custom');await change('Desde','2026-10-10');await change('Hasta','2026-10-10');await expect(['28','23','2','92,0%']);
    await change('Estrategia','BREAKOUT');await change('Dirección','SHORT');await change('Motivo de cierre','BREAK_EVEN');await change('Buscar contrato','eth');await expect(['1','0','1','0,0%']);
    assert.equal(requests.at(-1).from,'2026-10-10');assert.equal(requests.at(-1).to,'2026-10-10');await clear();
    await change('Buscar contrato','ZZZ');await expect(['0','0','0','—']);assert.equal(await evaluate('document.body.innerText.includes("No se encontraron operaciones con los filtros seleccionados.")'),true);await clear();
    // While a different filter loads, never show the previous universe's counts.
    holdNext=true;await change('Estrategia','BREAKOUT');await until(metrics+'.every(value=>value==="—")');
    await until(()=>Boolean(held));held();held=null;await expect(['2','0','1','0,0%']);await clear();
    await change('Medición','all');await expect(['31','25','3','89,3%']);await clear();
    overview.mode='LIVE';overview.asOf='2026-10-11T12:00:01Z';await evaluate('window.refreshTrading()');await expect(['1','1','0','100,0%']);assert.equal(requests.at(-1).mode,'LIVE');
    await change('Medición','all');await expect(['2','1','1','50,0%']);
    overview.mode='PAPER';overview.paperGeneration=1;overview.asOf='2026-10-11T12:00:02Z';await evaluate('window.refreshTrading()');await expect(['1','0','1','0,0%']);assert.equal(requests.at(-1).measurement,'current');
    overview.paperGeneration=2;overview.settlementAsset='USDC';overview.asOf='2026-10-11T12:00:03Z';await evaluate('window.refreshTrading()');
    // Parent preserves all-history selection when a measurement selector reappears.
    await expect(['1','0','0','—']);
    for(const width of [1440,768,390,320]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<600});await pause(70);
      assert.equal(await evaluate('document.querySelector(".history-summary").scrollWidth<=document.querySelector(".history-summary").clientWidth'),true,'summary has no overflow at '+width);
      const tops=await evaluate('new Set([...document.querySelectorAll(".history-summary>div")].map(e=>Math.round(e.getBoundingClientRect().top))).size');
      if(width===1440)assert.equal(tops,1,'one compact desktop row');if(width<=390)assert.ok(tops>1,'mobile wraps');
    }
    assert.deepEqual(errors,[]);
  }finally{
    held?.();if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(10000)]);
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
    await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:500});
  }
});
