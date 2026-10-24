import {test} from 'node:test';import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {opportunityOutcome,opportunityTradePlan} from '../src/opportunity-presentation.mjs';
const require=createRequire(import.meta.url),React=require('react'),{renderToStaticMarkup:render}=require('react-dom/server');
const {service}=require('../../backend/test/helpers'),data=require('../../backend/test-support/audited-admission-examples.json');
function component(name){const file=fileURLToPath(new URL('../src/components/'+name+'.jsx',import.meta.url)),m=new Module(file);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m._compile(require('esbuild').buildSync({entryPoints:[file],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'}).outputFiles[0].text,file);return m.exports.default;}
const Modal=component('opportunity-detail'),State=component('opportunity-state');
test('actual NEAR #124: rejection prices and geometric R share the terminal evaluation; detection stays historical',()=>{
 const row=data.near,before=JSON.stringify(row),detail=service('decision-view').detail(row),plan=opportunityTradePlan(detail),e=row.decisionHistory.terminal.rejectionEvidence.economics;
 assert.equal(detail.economics.source,'TERMINAL_REJECTION');assert.equal(plan.basis,'REJECTION_EVALUATION');
 assert.equal(plan.entry,4.610577877263155);assert.equal(plan.stop,4.628759689446);assert.equal(plan.target,4.598);
 assert.ok(Math.abs((4.615-4.598)/(4.628759689446-4.615)-1.235493)<1e-8);
 assert.ok(Math.abs(plan.rewardRisk-.6917834777229711)<1e-12);assert.equal(plan.rewardRisk,e.finalTargetGrossR);
 assert.equal(plan.at,new Date(e.at).toISOString());assert.equal(plan.evaluationReference,4.612);
 assert.equal(plan.historical.entry,'4.615000000000');assert.equal(plan.historical.rewardRisk,'1.23549300');
 assert.equal(detail.economics.ratio,null);assert.equal(detail.economics.minimum,1.2);
 assert.equal(detail.score,72.65);assert.equal(detail.regime.confidence,94);assert.equal(detail.regime.name,'TREND_DOWN');
 const html=render(React.createElement(Modal,{detail,close(){}})),primary=html.split('Plan de operación')[1].split('<details')[0];
 for(const text of ['4,61057788','0,69 R','Entrada estimada al descartar'])assert.ok(primary.includes(text),text);
 assert.ok(!primary.includes('1,24 R'));assert.ok(!primary.includes('4,61500000'));
 for(const text of ['Detección original','R:R de detección','1,24 R','4,61500000','Referencia antes de costos','4,61200000'])assert.ok(html.includes(text),text);
 assert.ok(opportunityOutcome(detail).message.includes('0,69 R'));assert.equal(JSON.stringify(row),before);
});
test('actual row and modal use the same canonical cause and terminal evidence',()=>{
 const row=data.near,summary=service('decision-view').summary(row),detail=service('decision-view').detail(row),table=opportunityOutcome(summary),modal=opportunityOutcome(detail);
 assert.equal(table.causeCode,modal.causeCode);assert.equal(table.shortReason,'Objetivo demasiado cercano');assert.equal(table.title,modal.title);
 assert.deepEqual(summary.economics,detail.economics);assert.deepEqual(summary.technical,{
  code:detail.technical.code,reasons:detail.technical.reasons,effectiveCode:detail.technical.effectiveCode});
 const html=render(React.createElement(State,{opportunity:summary}));assert.ok(html.includes(table.shortReason));assert.ok(!html.includes('El objetivo final no supera'));
});
for(const [code,short]of [['NET_RISK_REWARD_INSUFFICIENT','Ganancia potencial insuficiente'],['REJECTED_LOW_SCORE','Puntuación insuficiente'],['REJECTED_EXECUTION_LIQUIDITY','Profundidad insuficiente'],['EXPIRED','Señal vencida'],['ECONOMIC_TARGET_ALREADY_REACHED','Objetivo ya alcanzado']])test(code+': list and modal keep matching short/long reasons',()=>{
 const row={...structuredClone(data.near),status:code,decisionHistory:{...data.near.decisionHistory,terminal:{code,reason:code}}};
 const a=opportunityOutcome(service('decision-view').summary(row)),b=opportunityOutcome(service('decision-view').detail(row));assert.equal(a.shortReason,short);assert.equal(a.causeCode,b.causeCode);assert.equal(a.title,b.title);
});
test('an old approved risk/economic snapshot cannot replace a later critical or market failure',()=>{
 for(const status of ['PROTECTION_FAILED','ORDER_UNCERTAIN','REJECTED_POST_FILL_RISK']){
  const detail={status,technical:{effectiveCode:'NET_RISK_REWARD_INSUFFICIENT'},economics:{reason:'NET_GAIN_LOSS_BELOW_MINIMUM'},allocation:{plan:{reason:'APPROVED'}}};
  const view=opportunityOutcome(detail);assert.equal(view.critical,true);assert.equal(view.statusLabel,'Incidencia de ejecución');
 }
 const detail={status:'REJECTED_SPREAD',economics:{reason:'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'}};assert.equal(opportunityOutcome(detail).causeCode,'REJECTED_SPREAD');
});
test('missing rejection prices remain unavailable; later policies never backfill the plan',()=>{
 const detail=service('decision-view').detail(data.near);delete detail.economics.pricing;detail.policyValues={minRiskReward:99};
 const p=opportunityTradePlan(detail);assert.equal(p.entry,null);assert.equal(p.stop,null);assert.equal(p.target,null);assert.equal(p.rewardRisk,null);
 assert.equal(detail.economics.minimum,1.2);assert.equal(p.historical.entry,data.near.entryReference);
});
test('execution geometry stays at the actual fill; prior admission R is a distinct historical value',()=>{
 const d={status:'EXECUTED',tradePlan:{entry:101,stop:99,target:104,rewardRisk:1.5},economics:{source:'POSITION_FINAL_ADMISSION',targetGrossR:4,pricing:{evaluatedEntry:100,stop:99,target:104}}};
 assert.equal(opportunityTradePlan(d).rewardRisk,1.5);assert.equal(opportunityTradePlan(d).entry,101);assert.equal(opportunityTradePlan(d).basis,'EXECUTION');
});
