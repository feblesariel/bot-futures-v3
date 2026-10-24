import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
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
const at='2026-10-23T23:00:00Z';
function example(strategy,scenario){
 const economic={at:Date.parse(at),partialAtR:1,finalTargetGrossR:.84,admissionCriterion:{kind:'NET_GAIN_LOSS',minimum:1.2}};
 const status={partial:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',reached:'ECONOMIC_TARGET_ALREADY_REACHED',net:'NET_RISK_REWARD_INSUFFICIENT',executed:'EXECUTED',expired:'EXPIRED',missing:'INVALIDATED',active:'WATCHING'}[scenario];
 if(scenario==='partial')economic.rejectionCause='TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL';
 if(scenario==='reached'){economic.rejectionCause='PLANNED_TARGET_AT_OR_BEHIND_FILL';delete economic.partialAtR;delete economic.finalTargetGrossR;}
 if(['net','executed','active'].includes(scenario)){economic.netOutcomes={estimatedNetTargetGainUsd:scenario==='net'?10.8:18.2,estimatedNetStopLossUsd:10,netGainLossRatio:scenario==='net'?1.08:1.82};economic.finalTargetGrossR=scenario==='net'?1.9:3.26;}
 if(scenario==='net')economic.rejectionCause='NET_GAIN_LOSS_BELOW_MINIMUM';
 const op={id:1,symbol:'EXAMPLEUSDT',strategy,direction:'SHORT',mode:'PAPER',settlementAsset:'USDT',status,entryReference:100,stopPrice:101,targetPrice:99.16,expectedRR:.84,score:74.75,detectedAt:at,regime:strategy==='MEAN_REVERSION'?'RANGE':'TREND_DOWN',regimeConfidence:86,
  scoreBreakdown:{economics:{netGainLossRatio:0}},decisionHistory:scenario==='missing'?{}:{policySnapshot:{strategyModel:'CAUSAL_STRATEGIES_V1',minScore:70,minRiskReward:1.2,strategy:{partialAtR:1}},terminal:scenario==='active'?undefined:{rejectionEvidence:{reason:status,stage:'ENTRY_ADMISSION',observedAt:at,economics:economic}}}};
 let detail=service('decision-view').detail(op);
 if(scenario==='active')detail.economics=service('opportunity-economics').project({...op,decisionHistory:{...op.decisionHistory,lifecycle:[{type:'ECONOMICS_APPROVED',at,evidence:{economicViability:economic}}]}});
 if(scenario==='executed'){detail.positionId=1;detail.economics=service('opportunity-economics').project(op,{thesis:{finalAdmission:{at:Date.parse(at),economicViability:economic}}});}
 detail.checklist=[{key:'regime',state:'PASS'},{key:'setup',state:'PASS'},{key:'recovery',state:'PASS'},{key:'structure',state:'PASS'},{key:'momentum',state:'PASS'},{key:'volume',state:scenario==='missing'?'NOT_EVALUATED':'FAIL'}];
 return detail;
}
const htmlFor=detail=>render(React.createElement(Component,{detail,close(){},viewPosition(){}}));
test('OP actual API projection and modal distinguish fill geometry, final admission ratio and historical minimum',async()=>{
 const p=data.trades.find(t=>t.symbol==='OPUSDT'),op={...p.opportunity,symbol:p.symbol,strategy:'BREAKOUT',direction:'SHORT',mode:'PAPER',settlementAsset:'USDT',positionId:p.id,features:{},score:74.75};
 resetModels({Opportunity:{findOne:async()=>op},Decision:{findAll:async()=>[]},Position:{findOne:async()=>p}});
 const detail=await service('decision-view').opportunityDetail({mode:'PAPER',settlementAsset:'USDT',policy:{minRiskReward:99}},op.id);
 assert.equal(detail.economics.minimum,1.2);assert.equal(detail.economics.state,'APPROVED');
 const html=render(React.createElement(Component,{detail,close(){},viewPosition(){}}));
 for(const text of ['R:R geométrico','3,26','Ratio neto de admisión','1,82','Mínimo neto requerido','1,20','Economía aprobada','Admisión final'])assert.ok(html.includes(text),text);
 assert.ok(html.includes('Se compara con el ratio neto, no con el R:R geométrico'));
 assert.ok(!html.includes('99,00'));
});
test('invalid target and missing historical values are explicit; censored Score zero is never rendered as a ratio',()=>{
 const base={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',status:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',features:{},scoreBreakdown:{economics:{netGainLossRatio:0}},decisionHistory:{policySnapshot:{strategyModel:'CAUSAL_STRATEGIES_V1',minRiskReward:1.2},terminal:{rejectionEvidence:{reason:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',economics:{at:1,minRiskReward:1.2,rejectionCause:'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'}}}}};
 const d=service('decision-view').detail(base);d.economics.reasonText='El objetivo final no supera el parcial requerido';
 const html=render(React.createElement(Component,{detail:d,close(){}}));
 assert.ok(html.includes('No calculable'));assert.ok(html.includes('alcanzar primero el Take Profit parcial'));assert.ok(html.includes('1,20'));
 const old=render(React.createElement(Component,{detail:service('decision-view').detail({symbol:'OLDUSDT',status:'EXPIRED'}),close(){}}));
 assert.ok(old.includes('No disponible'));assert.ok(!old.includes('1,20'));
});

for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const scenario of ['partial','reached','net','executed','expired','missing','active'])test(strategy+' '+scenario+': clear historical result, plan first and ordinary rejects without critical styling',()=>{
 const detail=example(strategy,scenario),before=JSON.stringify(detail),html=htmlFor(detail);
 assert.equal(JSON.stringify(detail),before);assert.ok(html.indexOf('Plan de operación')<html.indexOf('>Señal<'));
 assert.ok(!html.includes('badge danger'));assert.ok(!html.includes('class="negative"'));assert.ok(!html.includes('opportunity-decision-critical'));
 if(scenario==='partial')for(const text of ['Operación descartada','0,84 R','Parcial requerido','1,00 R','No calculable','este plan no tiene un ratio neto válido','1,20'])assert.ok(html.includes(text),text);
 if(scenario==='reached'){assert.ok(html.includes('ya había alcanzado o atravesado'));assert.ok(html.includes('No calculable'));assert.ok(!html.includes('Parcial requerido'));}
 if(scenario==='net')for(const text of ['1,08','1,20','no alcanzó el mínimo exigido'])assert.ok(html.includes(text),text);
 if(scenario==='executed'){assert.ok(html.includes('Entrada ejecutada'));assert.ok(html.includes('Ver posición'));assert.ok(!html.includes('Operación descartada'));}
 if(scenario==='expired'){assert.ok(html.includes('Venció el plazo de entrada'));assert.ok(!html.includes('Operación descartada'));}
 if(scenario==='missing'){assert.ok(html.includes('No disponible'));assert.ok(html.includes('No hay una evaluación económica histórica completa'));assert.ok(!html.includes('1,20'));assert.ok(!html.includes('Parcial requerido'));}
 if(scenario==='active'){assert.ok(html.includes('En evaluación'));assert.ok(!html.includes('Operación descartada'));}
});

test('selected historical values remain independent of reference geometry and later policies; critical execution remains distinct',async()=>{
 const detail=example('BREAKOUT','partial');detail.economics.targetGrossR=.73;detail.economics.partialAtR=.91;detail.economics.minimum=1.37;
 detail.policyValues={strategy:{partialAtR:9},minRiskReward:99};detail.tradePlan.rewardRisk=1.05;
 const html=htmlFor(detail);for(const value of ['0,73 R','0,91 R','1,05 R','1,37'])assert.ok(html.includes(value),value);assert.ok(!html.includes('99,00'));assert.ok(!html.includes('9,00 R'));
 const critical=htmlFor({...detail,status:'PROTECTION_FAILED'});assert.ok(critical.includes('opportunity-decision-critical'));assert.ok(critical.includes('Revisión necesaria'));
 const {opportunityOutcome}=await import('../src/opportunity-presentation.mjs');
 const pending=opportunityOutcome({status:'WATCHING'});assert.ok(pending.netExplanation.includes('Todavía no hay'));assert.equal(pending.statusLabel,'En evaluación');
 const score=opportunityOutcome({status:'REJECTED_LOW_SCORE',score:68.4,scoreMin:73});assert.ok(score.comparison.includes('68,40'));assert.ok(score.comparison.includes('73,00'));
 const spread=opportunityOutcome({...detail,status:'REJECTED_SPREAD'});assert.ok(spread.message.includes('compra y venta'));assert.equal(spread.comparison,null,'old economic evidence cannot replace a later spread rejection');
 for(const [status,phrase]of [['REJECTED_LOW_SCORE','puntuación'],['REJECTED_SPREAD','compra y venta'],['REJECTED_STALE','actualizados'],['REJECTED_CORRELATION','movimientos similares'],['REJECTED_RISK_BUDGET','presupuesto de riesgo']]){
  const outcome=opportunityOutcome({status});assert.ok(outcome.message.toLowerCase().includes(phrase));assert.equal(outcome.tone,'caution');
 }
});

test('three strategies and seven outcomes: plan first, neutral rejections and six responsive widths in the real browser',{timeout:60000},async()=>{
 const binary=await browserBinary();assert.ok(binary,'Local Edge/Chromium required');
 const dir=await mkdtemp(path.join(os.tmpdir(),'v3-opportunity-economics-'));
 const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
 const pages=new Map();
 for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const scenario of ['partial','reached','net','executed','expired','missing','active']){
  const key=strategy+'-'+scenario,detail=example(strategy,scenario);
  pages.set(key,'<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body data-example="'+key+'">'+htmlFor(detail)+'</body></html>');
 }
 const first=pages.keys().next().value;
 const server=createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(pages.get(new URL(req.url,'http://localhost').searchParams.get('case'))||pages.get(first));});
 let browser,socket,call;
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/__opportunity';
  browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+dir,url],{windowsHide:true,stdio:'ignore'});
  const target=await devtools(dir,'/__opportunity'),WebSocket=require('../../backend/node_modules/ws');socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
  for(const [key]of pages){
   await call('Page.navigate',{url:url+'?case='+key});let loaded=false;
   for(let retry=0;retry<50;retry++){const r=await call('Runtime.evaluate',{expression:'document.body?.dataset.example',returnByValue:true});if(r.result.value===key){loaded=true;break;}await pause(20);}
   assert.equal(loaded,true,key+' page loaded');
   for(const width of [320,375,430,600,1366,1920]){
    await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(20);
    const result=await call('Runtime.evaluate',{expression:`(()=>{const m=document.querySelector('.opportunity-detail'),p=m.querySelector('.opportunity-plan').getBoundingClientRect(),s=m.querySelector('.opportunity-signal').getBoundingClientRect(),probe=document.createElement('span');probe.style.color='var(--negative)';document.body.append(probe);const red=getComputedStyle(probe).color;probe.remove();return {fits:m.scrollWidth<=m.clientWidth+1,bodyFits:document.documentElement.scrollWidth<=innerWidth+1,labels:[...m.querySelectorAll('dt')].map(e=>e.textContent),text:m.innerText,columns:getComputedStyle(m.querySelector('.opportunity-columns')).gridTemplateColumns.split(' ').length,planFirst:innerWidth<=600?p.bottom<=s.top:p.left<s.left&&p.top===s.top,noRed:[...m.querySelectorAll('*')].every(e=>getComputedStyle(e).color!==red),scrollable:getComputedStyle(m.querySelector('.modal-body')).overflowY==='auto'};})()`,returnByValue:true});
    assert.equal(result.exceptionDetails,undefined);const v=result.result.value,context=key+' '+width;
    assert.equal(v.fits,true,'modal overflow '+context);assert.equal(v.bodyFits,true,'page overflow '+context);assert.equal(v.planFirst,true,'visual plan order '+context);
    assert.equal(v.noRed,true,'ordinary opportunity without critical red '+context);assert.equal(v.scrollable,true,context+' keeps content accessible');assert.equal(v.columns,width<=600?1:2);
    for(const label of ['R:R geométrico','Ratio neto de admisión','Mínimo neto requerido'])assert.ok(v.labels.includes(label));
    if(key.endsWith('-partial'))for(const value of ['0,84 R','1,00 R','No calculable','1,20'])assert.ok(v.text.includes(value),value+' '+context);
    if(process.env.V3_VISUAL_REVIEW_DIR&&key==='BREAKOUT-partial'&&[375,1366].includes(width)){
     const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.V3_VISUAL_REVIEW_DIR,'opportunity-'+width+'.png'),Buffer.from(shot.data,'base64'));
    }
   }
  }
 }finally{
  if(call)await call('Browser.close').catch(()=>{});socket?.close();await new Promise(resolve=>server.close(resolve));
  if(browser&&browser.exitCode==null)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
  assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('v3-opportunity-economics-'));
  await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:300});
 }
});
