import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {browserBinary,devtools,protocol,pause} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url),{service,resetModels}=require('../../backend/test/helpers');
const React=require('react'),{renderToStaticMarkup:render}=require('react-dom/server');
const file=fileURLToPath(new URL('../src/components/opportunity-detail.jsx',import.meta.url));
const compiled=new Module(file);compiled.filename=file;compiled.paths=Module._nodeModulePaths(dirname(file));
compiled._compile(require('esbuild').buildSync({entryPoints:[file],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'}).outputFiles[0].text,file);
const Component=compiled.exports.default,data=require('../../backend/test-support/paper-session-fa4070a.json');
test('OP actual API projection and modal distinguish fill geometry, final admission ratio and historical minimum',async()=>{
 const p=data.trades.find(t=>t.symbol==='OPUSDT'),op={...p.opportunity,symbol:p.symbol,strategy:'BREAKOUT',direction:'SHORT',mode:'PAPER',settlementAsset:'USDT',positionId:p.id,features:{},score:74.75};
 resetModels({Opportunity:{findOne:async()=>op},Decision:{findAll:async()=>[]},Position:{findOne:async()=>p}});
 const detail=await service('decision-view').opportunityDetail({mode:'PAPER',settlementAsset:'USDT',policy:{minRiskReward:99}},op.id);
 assert.equal(detail.economics.minimum,1.2);assert.equal(detail.economics.state,'APPROVED');
 const html=render(React.createElement(Component,{detail,close(){},viewPosition(){}}));
 for(const text of ['R:R geométrico','3,26','Ratio neto de admisión','1,82','Mínimo neto requerido','1,20','Economía aprobada','Admisión final'])assert.ok(html.includes(text),text);
 assert.ok(html.includes('El mínimo se compara con la ganancia/pérdida neta'));
 assert.ok(!html.includes('99,00'));
});
test('invalid target and missing historical values are explicit; censored Score zero is never rendered as a ratio',()=>{
 const base={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',status:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',features:{},scoreBreakdown:{economics:{netGainLossRatio:0}},decisionHistory:{policySnapshot:{strategyModel:'CAUSAL_STRATEGIES_V1',minRiskReward:1.2},terminal:{rejectionEvidence:{reason:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',economics:{at:1,minRiskReward:1.2,rejectionCause:'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'}}}}};
 const d=service('decision-view').detail(base);d.economics.reasonText='El objetivo final no supera el parcial requerido';
 const html=render(React.createElement(Component,{detail:d,close(){}}));
 assert.ok(html.includes('No calculable'));assert.ok(html.includes('no supera el parcial'));assert.ok(html.includes('1,20'));
 const old=render(React.createElement(Component,{detail:service('decision-view').detail({symbol:'OLDUSDT',status:'EXPIRED'}),close(){}}));
 assert.ok(old.includes('No disponible'));assert.ok(!old.includes('1,20'));
});

test('historical economics modal fits six responsive widths in the real browser',{timeout:45000},async()=>{
 const binary=await browserBinary();assert.ok(binary,'Local Edge/Chromium required');
 const dir=await mkdtemp(path.join(os.tmpdir(),'v3-opportunity-economics-'));
 const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
 const detail={symbol:'OPUSDT',strategy:'BREAKOUT',direction:'SHORT',status:'EXECUTED',positionId:1,settlementAsset:'USDT',score:74.75,scoreMin:70,
  tradePlan:{entry:.11525402229202132,stop:.11597,target:.11292,rewardRisk:3.259909,quantity:14627.7,leverage:1},
  economics:{ratio:1.820912,minimum:1.2,state:'APPROVED',at:'2026-10-23T23:00:00Z',source:'POSITION_FINAL_ADMISSION',stage:'FINAL_ADMISSION'}};
 const html='<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body>'+render(React.createElement(Component,{detail,close(){},viewPosition(){}}))+'</body></html>';
 const server=createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);});
 let browser,socket,call;
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/__opportunity';
  browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+dir,url],{windowsHide:true,stdio:'ignore'});
  const target=await devtools(dir,'/__opportunity'),WebSocket=require('../../backend/node_modules/ws');socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
  for(const width of [320,375,430,600,1366,1920]){
   await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(60);
   const result=await call('Runtime.evaluate',{expression:`(()=>{const m=document.querySelector('.opportunity-detail');return {fits:m.scrollWidth<=m.clientWidth+1,bodyFits:document.documentElement.scrollWidth<=innerWidth+1,labels:[...m.querySelectorAll('dt')].map(e=>e.textContent),text:m.innerText,columns:getComputedStyle(m.querySelector('.opportunity-columns')).gridTemplateColumns.split(' ').length};})()`,returnByValue:true});
   assert.equal(result.exceptionDetails,undefined);const v=result.result.value;assert.equal(v.fits,true,'modal overflow '+width);assert.equal(v.bodyFits,true,'page overflow '+width);
   assert.equal(v.columns,width<=600?1:2);for(const value of ['1,82','1,20','Economía aprobada','Admisi\u00f3n final'])assert.ok(v.text.includes(value),value+' at '+width);
   for(const label of ['R:R geométrico','Ratio neto de admisión','Mínimo neto requerido'])assert.ok(v.labels.includes(label));
  }
 }finally{
  if(call)await call('Browser.close').catch(()=>{});socket?.close();await new Promise(resolve=>server.close(resolve));
  if(browser&&browser.exitCode==null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
  assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('v3-opportunity-economics-'));
  await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:300});
 }
});
