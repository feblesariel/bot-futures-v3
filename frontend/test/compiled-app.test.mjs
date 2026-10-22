import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {build} from 'vite';
import {browserBinary,devtools,protocol,pause} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url);

test('production app renders Dashboard, Markets/HIGH_VOLATILITY, settings/strategies, positions and reload without JS exceptions',{timeout:60000},async()=>{
  const binary=await browserBinary();assert.ok(binary,'Real Chromium/Edge required');
  const flow=await require('../../backend/test-support/stable-paper-flow').runPaperFlow();
  const root=await mkdtemp(path.join(os.tmpdir(),'v3-compiled-app-'));
  const dist=process.env.V3_COMPILED_DIST||path.join(root,'dist');
  if(!process.env.V3_COMPILED_DIST)await build({root:path.resolve(import.meta.dirname,'..'),logLevel:'silent',build:{outDir:dist,emptyOutDir:false}});
  const policy=flow.policy,validation=require('../../backend/src/services/policy-validation'),errors=[],requests=[];
  let browser,socket,call;
  const counters={universe:524,eligible:202,analyzed:150,requested:100,fresh:100,activeWatch:100,websocketConnections:3};
  const position={...flow.openPosition,...flow.open,currentPrice:flow.openPosition.entryPrice,tickSize:'.0001',stepSize:'.001'};
  const overview=()=>({asOf:new Date().toISOString(),mode:'PAPER',state:'RUNNING',engineState:'RUNNING',systemHealth:'HEALTHY',settlementAsset:'USDT',paperGeneration:1,policy,
    capital:{state:'NORMAL',initialEquity:10000,botEquity:10000+position.netPnl,realizedCapital:10000+position.netPnl,netPnl:position.netPnl,accumulatedPnl:position.netPnl,unrealizedPnl:0,feesAccumulated:position.fees,fundingAccumulated:0,usedMargin:position.margin,reservedMargin:position.margin,cashFreeCapital:10000-position.margin,availableRisk:100},
    positions:[position],finances:{selected:{}},scan:{last:new Date().toISOString(),counters,watchVolatility:{status:'CURRENT',asOf:new Date().toISOString(),symbols:[{symbol:position.symbol,name:'TREND_UP',volatility:'HIGH_VOLATILITY',fresh:true}]}},
    market:{state:'CONNECTED',globalFresh:true,symbols:{[position.symbol]:{fresh:true}}},activity:[],system:{state:'OPERATIONAL',backend:'CONNECTED',database:'CONNECTED',credentials:{credentialsConfigured:false}},policyValidation:{valid:true}});
  const api=url=>{
    if(url.pathname==='/api/session')return {ok:true};
    if(url.pathname==='/api/overview')return overview();
    if(url.pathname==='/api/config')return {mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',revision:1,policy,factoryPolicy:policy,configurationAccess:{editable:false},policyLimits:validation.policyLimits,strategyLimits:validation.strategyLimits,strategyRsiLimits:validation.rsiBounds,strategyConfiguration:{ready:true,values:policy,updateRequired:false},binance:{},telegram:{}};
    if(url.pathname==='/api/scanner')return {last:new Date().toISOString(),counters,rows:[{symbol:position.symbol,quoteVolume:1e9,settlementAsset:'USDT',activeWatch:true,confidence:95,score:90}],regimes:{}};
    if(url.pathname==='/api/technical/observability')return {asOf:new Date().toISOString(),scanner:counters,websocket:{connections:3}};
    if(url.pathname==='/api/decision-opportunities/counts')return {active:0,executed:1,notExecuted:0};
    if(url.pathname==='/api/portfolio')return {statistics:[],costs:{fees:flow.closedPosition.fees,funding:flow.closedPosition.funding,pending:0}};
    if(url.pathname==='/api/decision-opportunities')return {rows:[],total:0,pages:1};
    if(url.pathname===`/api/positions/${position.id}`)return {...flow.closedPosition,...flow.final,Orders:flow.orders,Fills:flow.fills,asOf:new Date().toISOString()};
    if(url.pathname==='/api/history')return {rows:[{...flow.closedPosition,...flow.final}],total:1,pages:1,summary:{total:1,netPnl:flow.closedPosition.netPnl}};
    throw Error('Unexpected API '+url.pathname);
  };
  const server=createServer(async(req,res)=>{try{
    const url=new URL(req.url,'http://isolated');
    if(url.pathname.startsWith('/api/')){
      requests.push({method:req.method,path:url.pathname});assert.equal(req.method,'GET','compiled smoke must never submit an order, START, STOP or configuration');
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(api(url)));return;
    }
    const file=url.pathname.startsWith('/assets/')?path.join(dist,url.pathname):path.join(dist,'index.html');
    assert.ok(path.resolve(file).startsWith(path.resolve(dist)+path.sep));
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(await readFile(file));
  }catch(error){errors.push(error.message);res.statusCode=500;res.end('{}');}});
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;assert.notEqual(server.address().port,3003);
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+path.join(root,'profile'),origin],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(path.join(root,'profile'),'/');socket=new(require('../../backend/node_modules/ws'))(target.webSocketDebuggerUrl);
    await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',bytes=>{const m=JSON.parse(bytes);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errors.push(m.params.args.map(a=>a.value||a.description).join(' '));});
    await call('Runtime.enable');await call('Page.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});assert.equal(r.exceptionDetails,undefined);return r.result.value;};
    const until=async expression=>{for(let i=0;i<160;i++){if(await evaluate(expression))return;await pause(40);}assert.fail(expression+' '+errors.join('\n'));};
    await until('document.querySelectorAll(".open-positions-table tbody tr").length===1');
    await evaluate('[...document.querySelectorAll(".position-actions button")].find(b=>b.textContent==="Detalle").click()');
    await until('!!document.querySelector(".position-detail")');
    await evaluate('document.querySelector(".position-detail [aria-label=\\"Cerrar\\"]").click()');
    for(const [url,ready]of [['/markets','document.querySelectorAll(".markets-metrics .metric").length===4&&!!document.querySelector(".market-volatility")'],['/configuration','document.querySelectorAll(".strategy-list>details").length===3'],['/connections','document.querySelectorAll(".connection-card").length===2'],['/','document.querySelectorAll(".open-positions-table tbody tr").length===1']]){
      await evaluate(`document.querySelector('nav a[href="${url}"]').click()`);await until(ready);
      if(url==='/configuration'){await evaluate('document.querySelectorAll(".strategy-list>details").forEach(d=>d.open=true)');assert.equal(await evaluate('document.querySelectorAll(".strategy-parameter-section").length'),6);}
      assert.equal(await evaluate('document.querySelector(".fatal-screen")===null'),true);
      await call('Page.reload');await until(ready);
    }
    assert.deepEqual(errors,[]);assert.ok(requests.some(r=>r.path==='/api/positions/'+position.id));assert.ok(requests.every(r=>r.method==='GET'));
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await new Promise(resolve=>server.close(resolve));
    if(browser&&browser.exitCode==null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-compiled-app-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
