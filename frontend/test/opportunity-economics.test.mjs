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
const realExamples=require('../test-support/opportunity-copy-examples.json').examples;
const at='2026-10-23T23:00:00Z';
function example(strategy,scenario){
 const economic={at:Date.parse(at),partialAtR:1,finalTargetGrossR:.84,admissionCriterion:{kind:'NET_GAIN_LOSS',minimum:1.2}};
 const status={partial:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',reached:'ECONOMIC_TARGET_ALREADY_REACHED',net:'NET_RISK_REWARD_INSUFFICIENT',executed:'EXECUTED',expired:'EXPIRED',missing:'INVALIDATED',active:'WATCHING',risk:'REJECTED_INSUFFICIENT_MEANINGFUL_RISK'}[scenario];
 if(scenario==='partial')economic.rejectionCause='TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL';
 if(scenario==='reached'){economic.rejectionCause='PLANNED_TARGET_AT_OR_BEHIND_FILL';delete economic.partialAtR;delete economic.finalTargetGrossR;}
 if(['net','executed','active'].includes(scenario)){economic.netOutcomes={estimatedNetTargetGainUsd:scenario==='net'?10.8:18.2,estimatedNetStopLossUsd:10,netGainLossRatio:scenario==='net'?1.08:1.82};economic.finalTargetGrossR=scenario==='net'?1.9:3.26;}
 if(scenario==='net')economic.rejectionCause='NET_GAIN_LOSS_BELOW_MINIMUM';
 const expectedRR=economic.finalTargetGrossR??.84;
 Object.assign(economic,{entryReference:100,expectedEntryPrice:100,stopPrice:101,targetPrice:100-expectedRR});
 const op={id:1,symbol:'EXAMPLEUSDT',strategy,direction:'SHORT',mode:'PAPER',settlementAsset:'USDT',status,entryReference:100,stopPrice:101,targetPrice:100-expectedRR,expectedRR,score:74.75,detectedAt:at,regime:strategy==='MEAN_REVERSION'?'RANGE':'TREND_DOWN',regimeConfidence:86,
  scoreBreakdown:{economics:{netGainLossRatio:0}},decisionHistory:scenario==='missing'?{}:{policySnapshot:{strategyModel:'CAUSAL_STRATEGIES_V1',minScore:70,minRiskReward:1.2,strategy:{partialAtR:1}},terminal:scenario==='active'?undefined:{rejectionEvidence:{reason:status,stage:'ENTRY_ADMISSION',observedAt:at,economics:economic}}}};
 let detail=service('decision-view').detail(op);
 if(scenario==='active')detail.economics=service('opportunity-economics').project({...op,decisionHistory:{...op.decisionHistory,lifecycle:[{type:'ECONOMICS_APPROVED',at,evidence:{economicViability:economic}}]}});
 if(scenario==='executed'){detail.positionId=1;detail.economics=service('opportunity-economics').project(op,{thesis:{finalAdmission:{at:Date.parse(at),economicViability:economic}}});}
 detail.checklist=[{key:'regime',state:'PASS'},{key:'setup',state:'PASS'},{key:'recovery',state:'PASS'},{key:'structure',state:'PASS'},{key:'momentum',state:'PASS'},{key:'volume',state:scenario==='missing'?'NOT_EVALUATED':'FAIL'}];
 if(scenario==='risk')detail.allocation={plan:{reason:status,sizing:{quantity:3173,authorizedNotional:137.10533,margin:137.10533,leverage:1,requestedRiskUsd:28.9,authorizedRiskUsd:2.60186}}};
 return detail;
}
const htmlFor=detail=>render(React.createElement(Component,{detail,close(){},viewPosition(){}}));

test('a risk budget rejection before quantity sizing hides unfinished allocation fields',()=>{
 const detail=example('BREAKOUT','risk');
 detail.allocation.plan.sizing={requestedRiskUsd:28.9,authorizedRiskUsd:0};
 const html=htmlFor(detail);
 assert.ok(!html.includes('opportunity-allocation'));assert.ok(!html.includes('Pendiente'));
});

test('a recorded depth constraint explains the risk floor; an earlier plan cannot explain the terminal rejection',()=>{
 const detail=example('BREAKOUT','risk');
 Object.assign(detail.allocation.plan.sizing,{bindingConstraint:'EXECUTABLE_DEPTH',effectiveRiskFraction:.0900297578,minimumEffectiveRiskFraction:.5});
 const html=htmlFor(detail);
 for(const text of ['La profundidad limitó el tamaño de entrada','9,00%','50,00%','Riesgo dimensionado'])assert.ok(html.includes(text),text);
 detail.allocation.plan.reason='APPROVED';
 assert.ok(!htmlFor(detail).includes('La profundidad limitó el tamaño de entrada'));
});
test('OP actual API projection and modal distinguish fill geometry, final admission ratio and historical minimum',async()=>{
 const p=data.trades.find(t=>t.symbol==='OPUSDT'),op={...p.opportunity,symbol:p.symbol,strategy:'BREAKOUT',direction:'SHORT',mode:'PAPER',settlementAsset:'USDT',positionId:p.id,features:{},score:74.75};
 resetModels({Opportunity:{findOne:async()=>op},Decision:{findAll:async()=>[]},Position:{findOne:async()=>p}});
 const detail=await service('decision-view').opportunityDetail({mode:'PAPER',settlementAsset:'USDT',policy:{minRiskReward:99}},op.id);
 assert.equal(detail.economics.minimum,1.2);assert.equal(detail.economics.state,'APPROVED');
 const html=render(React.createElement(Component,{detail,close(){},viewPosition(){}}));
 for(const text of ['R:R geométrico','3,26','Ratio neto de admisión','1,82','Mínimo neto requerido','1,20','Evaluación antes de entrar'])assert.ok(html.includes(text),text);
 assert.ok(!html.includes('opportunity-metric-description'));
 assert.ok(!html.includes('99,00'));
});
test('invalid target and missing historical values are explicit; censored Score zero is never rendered as a ratio',()=>{
 const base={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',status:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',features:{},scoreBreakdown:{economics:{netGainLossRatio:0}},decisionHistory:{policySnapshot:{strategyModel:'CAUSAL_STRATEGIES_V1',minRiskReward:1.2},terminal:{rejectionEvidence:{reason:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',economics:{at:1,minRiskReward:1.2,rejectionCause:'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'}}}}};
 const d=service('decision-view').detail(base);d.economics.reasonText='El objetivo final no supera el parcial requerido';
 const html=render(React.createElement(Component,{detail:d,close(){}}));
 assert.ok(html.includes('No calculable'));assert.ok(html.includes('El objetivo de ganancia está demasiado cerca'));assert.ok(html.includes('1,20'));
 const old=render(React.createElement(Component,{detail:service('decision-view').detail({symbol:'OLDUSDT',status:'EXPIRED'}),close(){}}));
 assert.ok(old.includes('No disponible'));assert.ok(!old.includes('1,20'));
});

for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const scenario of ['partial','reached','net','executed','expired','missing','active','risk'])test(strategy+' '+scenario+': clear historical result, plan first and ordinary rejects without critical styling',()=>{
 const detail=example(strategy,scenario),before=JSON.stringify(detail),html=htmlFor(detail);
 assert.equal(JSON.stringify(detail),before);assert.ok(html.indexOf('Plan de operación')<html.indexOf('>Señal<'));
 assert.ok(!html.includes('badge danger'));assert.ok(!html.includes('class="negative"'));assert.ok(!html.includes('opportunity-decision-critical'));
 assert.equal((html.match(/aria-label="Resultado de la oportunidad"/g)||[]).length,1);assert.ok(!html.includes('opportunity-metric-description'));
 if(scenario!=='risk'){assert.ok(!html.includes('opportunity-allocation'));assert.ok(!html.includes('Pendiente'));}
 if(scenario==='partial')for(const text of ['El objetivo de ganancia está demasiado cerca','0,84 R','primera toma de ganancias','1,00 R','No calculable','1,20'])assert.ok(html.includes(text),text);
 if(scenario==='reached'){assert.ok(html.includes('El precio ya había llegado al objetivo'));assert.ok(html.includes('No calculable'));assert.ok(!html.includes('Primera toma de ganancias'));}
 if(scenario==='net')for(const text of ['1,08','1,20','La ganancia prevista no alcanza'])assert.ok(html.includes(text),text);
 if(scenario==='executed'){assert.ok(html.includes('La operación se abrió'));assert.ok(html.includes('Ver posición'));assert.ok(!html.includes('Por eso el bot decidió no entrar'));}
 if(scenario==='expired'){assert.ok(html.includes('Se terminó el tiempo para entrar'));assert.ok(!html.includes('Por eso el bot decidió no entrar'));}
 if(scenario==='missing'){assert.ok(html.includes('No disponible'));assert.ok(!html.includes('Pendiente'));assert.ok(!html.includes('1,20'));assert.ok(!html.includes('Primera toma de ganancias'));}
 if(scenario==='risk')for(const text of ['28,90 USDT','2,60 USDT','3.173','137,11','Dimensionamiento evaluado','Riesgo dimensionado'])assert.ok(html.includes(text),text);
 if(scenario==='active'){assert.ok(html.includes('En evaluación'));assert.ok(!html.includes('Operación descartada'));}
});

test('selected historical values remain independent of reference geometry and later policies; critical execution remains distinct',async()=>{
 const detail=example('BREAKOUT','partial');detail.economics.targetGrossR=.73;detail.economics.pricing.target=99.27;detail.economics.partialAtR=.91;detail.economics.minimum=1.37;
 detail.policyValues={strategy:{partialAtR:9},minRiskReward:99};detail.tradePlan.rewardRisk=1.05;
 const html=htmlFor(detail);for(const value of ['0,73 R','0,91 R','1,05 R','1,37'])assert.ok(html.includes(value),value);assert.ok(!html.includes('99,00'));assert.ok(!html.includes('9,00 R'));
 const critical=htmlFor({...detail,status:'PROTECTION_FAILED'});assert.ok(critical.includes('opportunity-decision-critical'));assert.ok(critical.includes('Hay un problema de ejecución o protección'));
 const {opportunityOutcome}=await import('../src/opportunity-presentation.mjs');
 const pending=opportunityOutcome({status:'WATCHING'});assert.ok(pending.netExplanation.includes('todavía no guardó'));assert.equal(pending.statusLabel,'En evaluación');
 const score=opportunityOutcome({status:'REJECTED_LOW_SCORE',score:68.4,scoreMin:73});assert.ok(score.comparison.includes('68,40'));assert.ok(score.comparison.includes('73,00'));
 const spread=opportunityOutcome({...detail,status:'REJECTED_SPREAD'});assert.ok(spread.message.includes('compra'));assert.equal(spread.category,'market');assert.ok(!spread.message.includes('primera toma'),'old economic evidence cannot replace a later spread rejection');
 for(const [status,phrase]of [['REJECTED_LOW_SCORE','puntuación'],['REJECTED_SPREAD','compra'],['REJECTED_STALE','datos'],['REJECTED_CORRELATION','riesgo'],['REJECTED_RISK_BUDGET','riesgo']]){
  const outcome=opportunityOutcome({status});assert.ok(outcome.message.toLowerCase().includes(phrase));assert.equal(outcome.tone,'caution');
 }
});

for(const row of realExamples)test(row.symbol+': real rejection explains the recorded evaluation, without replacing the original plan',async()=>{
 const before=JSON.stringify(row);resetModels({Opportunity:{findOne:async()=>row},Decision:{findAll:async()=>[]}});
 const detail=await service('decision-view').opportunityDetail({mode:'PAPER',settlementAsset:'USDT',policy:{minRiskReward:99}},row.id);
 const {opportunityOutcome,opportunityRatio}=await import('../src/opportunity-presentation.mjs'),view=opportunityOutcome(detail),economic=row.decisionHistory.terminal.rejectionEvidence.economics;
 assert.equal(view.title,'El objetivo de ganancia está demasiado cerca');
 assert.ok(view.message.includes('necesita un recorrido de '+opportunityRatio(economic.partialAtR)+' R'));
 assert.ok(view.message.includes('sólo ofrecía '+opportunityRatio(economic.finalTargetGrossR)+' R'));
 assert.ok(view.comparison.includes('antes de simular la entrada'));assert.ok(view.comparison.includes('precio de entrada estimado'));
 assert.equal(detail.tradePlan.rewardRisk,row.expectedRR,'do not alter stored plan R:R');assert.equal(detail.economics.targetGrossR,economic.finalTargetGrossR);
 assert.equal(detail.economics.pricing.evaluatedEntry,economic.expectedEntryPrice);assert.equal(detail.economics.at,row.decisionHistory.terminal.rejectionEvidence.observedAt);
 const html=htmlFor(detail);assert.ok(html.includes(opportunityRatio(economic.finalTargetGrossR)+' R'));assert.ok(html.includes(opportunityRatio(row.expectedRR)+' R'));assert.ok(!html.includes('99,00'));
 assert.equal(JSON.stringify(row),before);
});

test('USUSDT 0.06 versus 0.15: the same target/stop, reference price versus adverse simulated entry, with exact source times',()=>{
 const row=realExamples.find(r=>r.symbol==='USUSDT'),e=row.decisionHistory.terminal.rejectionEvidence.economics;
 const referenceRR=(e.entryReference-e.targetPrice)/(e.stopPrice-e.entryReference),entryRR=(e.expectedEntryPrice-e.targetPrice)/(e.stopPrice-e.expectedEntryPrice);
 assert.ok(Math.abs(referenceRR-Number(row.expectedRR))<1e-8);assert.ok(Math.abs(entryRR-e.finalTargetGrossR)<1e-12);
 assert.ok(Math.abs(e.entryReference*(1-e.projectedPaperCost.slippagePct/100)-e.expectedEntryPrice)<1e-15);
 assert.equal(referenceRR.toFixed(2),'0.15');assert.equal(entryRR.toFixed(2),'0.06');assert.equal(e.partialAtR,.75);
 assert.ok(Math.abs(Number(row.stopPrice)-e.stopPrice)<1e-12);assert.equal(Number(row.targetPrice),e.targetPrice);
 const created=row.decisionHistory.lifecycle.find(event=>event.type==='OPPORTUNITY_CREATED');assert.equal(Date.parse(row.decisionHistory.terminal.rejectionEvidence.observedAt)-Date.parse(created.at),578);
 assert.equal(e.finalFill,null,'a simulated projection is not an executed trade');
});

for(const [symbol,strategy]of [['SANDUSDT','BREAKOUT'],['APTUSDT','BREAKOUT'],['OPUSDT','BREAKOUT'],['ZECUSDT','MEAN_REVERSION']])test(symbol+': actual admitted opportunity keeps its historical ratio, minimum and plain explanation',async()=>{
 const p=data.trades.find(t=>t.symbol===symbol),op={...p.opportunity,symbol,strategy,direction:p.side,mode:'PAPER',settlementAsset:'USDT',positionId:p.id,features:{}};
 resetModels({Opportunity:{findOne:async()=>op},Decision:{findAll:async()=>[]},Position:{findOne:async()=>p}});
 const detail=await service('decision-view').opportunityDetail({mode:'PAPER',settlementAsset:'USDT',policy:{minRiskReward:99}},op.id);
 const {opportunityOutcome}=await import('../src/opportunity-presentation.mjs'),outcome=opportunityOutcome(detail);
 assert.equal(outcome.title,'La operación se abrió');assert.equal(outcome.category,'executed');assert.ok(outcome.comparison.includes('cumplió el mínimo'));
 assert.equal(detail.economics.ratio,p.thesis.finalAdmission.economicViability.netOutcomes.netGainLossRatio);assert.equal(detail.economics.minimum,1.2);
 assert.ok(!htmlFor(detail).includes('99,00'));
});

for(const [code,category]of [
 ['ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','profit'],['ECONOMIC_TARGET_ALREADY_REACHED','profit'],['NET_RISK_REWARD_INSUFFICIENT','profit'],['REJECTED_LOW_RR','profit'],
 ['REJECTED_LOW_SCORE','market'],['INVALIDATED','market'],['REJECTED_SETUP_NO_LONGER_VALID','market'],['REJECTED_SPREAD','market'],['REJECTED_FUNDING','market'],['REJECTED_STALE','market'],['REJECTED_REGIME','market'],['REJECTED_EXECUTION_LIQUIDITY','market'],
 ['COOLDOWN','risk'],['REJECTED_CAPITAL','risk'],['REJECTED_INSUFFICIENT_CAPITAL','risk'],['REJECTED_CORRELATION','risk'],['REJECTED_MAX_POSITIONS','risk'],['REJECTED_EXTERNAL_POSITION_CONFLICT','risk'],['REJECTED_SYMBOL_CONCENTRATION','risk'],['REJECTED_RISK','risk'],['REJECTED_RISK_BUDGET','risk'],['REJECTED_INSUFFICIENT_MEANINGFUL_RISK','risk'],['REJECTED_DIRECTIONAL_RISK','risk'],['REJECTED_STRATEGY_RISK','risk'],['REJECTED_EXPOSURE','risk'],['REJECTED_LIQUIDATION_SAFETY','risk'],['REJECTED_EXCHANGE_FILTER','risk'],
 ['ECONOMIC_COST_EVIDENCE_INVALID','information'],['ECONOMIC_GEOMETRY_INVALID','information'],['ECONOMIC_EXIT_PLAN_INVALID','information'],['ECONOMIC_PARTIAL_QUANTITY_INVALID','risk'],
 ['REJECTED_EXECUTION','technical'],['ORDER_UNCERTAIN','technical'],['PROTECTION_FAILED','technical'],['REJECTED_POST_FILL_RISK','technical'],
])test(code+': brief cause title, plain explanation and correct kind of rejection',async()=>{
 const {opportunityOutcome}=await import('../src/opportunity-presentation.mjs');const view=opportunityOutcome({status:code});
 assert.equal(view.category,category);assert.ok(view.title.length<85);assert.ok(view.message.length>25);
 assert.ok(!/geometría|ratio no calculable|parcial requerido|[A-Z]+_[A-Z_]+/i.test(view.title+' '+view.message));
 if(category!=='technical')assert.equal(view.critical,false);
});

test('specific conditions and same-evaluation risk/liquidity figures are explained without inferring missing data',async()=>{
 const {opportunityOutcome}=await import('../src/opportunity-presentation.mjs');
 const signal=opportunityOutcome({status:'INVALIDATED',technical:{reasons:'PARTICIPATION_INSUFFICIENT'}});assert.equal(signal.title,'Faltó volumen para confirmar la señal');
 const max=opportunityOutcome({status:'REJECTED_MAX_POSITIONS',policyValues:{maxOpenPositions:3}});assert.ok(max.comparison.includes('3 posiciones'));assert.equal(opportunityOutcome({status:'REJECTED_MAX_POSITIONS'}).comparison,null);
 const risk=opportunityOutcome({status:'REJECTED_RISK_BUDGET',settlementAsset:'USDT',allocation:{plan:{reason:'REJECTED_RISK_BUDGET',sizing:{requestedRiskUsd:12,authorizedRiskUsd:3}}}});assert.ok(risk.comparison.includes('12,00 USDT'));assert.ok(risk.comparison.includes('3,00 USDT'));
 const liquidity=opportunityOutcome({status:'REJECTED_EXECUTION_LIQUIDITY',allocation:{plan:{reason:'REJECTED_EXECUTION_LIQUIDITY',sizing:{depthSizing:{requestedQuantity:120,maximumExecutableQuantity:40}}}}});assert.ok(liquidity.comparison.includes('120,00 unidades'));assert.ok(liquidity.comparison.includes('40,00'));
 const earlier={reason:'APPROVED',sizing:{requestedRiskUsd:12,authorizedRiskUsd:3,depthSizing:{requestedQuantity:120,maximumExecutableQuantity:40}}};
 for(const status of ['REJECTED_RISK_BUDGET','REJECTED_EXECUTION_LIQUIDITY'])assert.equal(opportunityOutcome({status,allocation:{plan:earlier}}).comparison,null,'an earlier approved plan is not the rejection evidence');
});

test('three strategies and eight outcomes: plan first, compact details and six responsive widths in the real browser',{timeout:60000},async()=>{
 const binary=await browserBinary();assert.ok(binary,'Local Edge/Chromium required');
 const dir=await mkdtemp(path.join(os.tmpdir(),'v3-opportunity-economics-'));
 const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
 const pages=new Map();
 for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const scenario of ['partial','reached','net','executed','expired','missing','active','risk']){
  const key=strategy+'-'+scenario,detail=example(strategy,scenario);
  pages.set(key,'<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body data-example="'+key+'">'+htmlFor(detail)+'</body></html>');
 }
 for(const row of [...realExamples,require('../../backend/test-support/audited-admission-examples.json').near]){const key='REAL-'+row.symbol,detail=service('decision-view').detail(row);pages.set(key,'<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><body data-example="'+key+'">'+htmlFor(detail)+'</body></html>');}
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
    const lines=await call('Runtime.evaluate',{expression:`[...document.querySelectorAll('.opportunity-levels dd')].map(el=>{const range=document.createRange();range.selectNodeContents(el);return range.getClientRects().length;})`,returnByValue:true});
    assert.ok(lines.result.value.every(count=>count===1),'price digits stay on one line '+context);
    for(const label of ['R:R geométrico','Ratio neto de admisión','Mínimo neto requerido'])assert.ok(v.labels.includes(label));
    if(key.endsWith('-partial'))for(const value of ['0,84 R','1,00 R','No calculable','1,20'])assert.ok(v.text.includes(value),value+' '+context);
    if(key==='REAL-NEARUSDT'){assert.ok(v.text.includes('0,69 R'));assert.ok(v.text.includes('4,61057788'));assert.ok(!v.text.includes('1,24 R'),'detection is collapsed');}
    if(process.env.V3_VISUAL_REVIEW_DIR&&['BREAKOUT-partial','BREAKOUT-risk','BREAKOUT-executed','BREAKOUT-expired','BREAKOUT-missing','REAL-USUSDT','REAL-NEARUSDT'].includes(key)&&[320,375,1366].includes(width)){
     const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.V3_VISUAL_REVIEW_DIR,'opportunity-'+key+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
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
