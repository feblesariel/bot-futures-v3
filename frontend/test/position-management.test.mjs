import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
const require=createRequire(import.meta.url);
const {service,currentPolicy}=require('../../backend/test/helpers');
const {projectPositionHistory}=service('position-history');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
// Compile just this component dependency tree in memory: no Vite dist, server,
// DB, production .env, transport calls or generated checkout artifacts.
const filename=fileURLToPath(new URL('../src/components/position-detail.jsx',import.meta.url));
const {outputFiles}=require('esbuild').buildSync({entryPoints:[filename],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'});
const compiled=new Module(filename);compiled.filename=filename;compiled.paths=Module._nodeModulePaths(dirname(filename));compiled._compile(outputFiles[0].text,filename);
const {AutomaticManagement}=compiled.exports;
const at=Date.UTC(2026,9,20,2,50,53,392);
function position(){
  const snapshot=currentPolicy();for(const rules of Object.values(snapshot.strategyPolicies))Object.assign(rules,{targetR:1.25,partialFraction:.5,remainingFraction:.5});
  return {id:1,mode:'PAPER',symbol:'TESTUSDT',strategy:'TREND_PULLBACK',side:'LONG',status:'OPEN_PROTECTED',managedByBot:true,
    entryPrice:100,stopPrice:98,currentStop:98,targetPrice:102.5,quantity:10,remainingQuantity:10,leverage:1,
    policySnapshot:snapshot,partialTaken:false,openedAt:new Date(at+1000).toISOString(),
    thesis:{entryFilledAt:new Date(at).toISOString()},exchangeSnapshot:{tick:'0.01',step:'0.1'},tickSize:'0.01',stepSize:'0.1',exitState:{stopUpdates:[]}};
}
function render(p,orders=[],fills=[]){
  const response={...p,...projectPositionHistory(p,orders,fills,[],new Date(at+60000)),Orders:orders,Fills:fills};
  return {response,html:renderToStaticMarkup(React.createElement(AutomaticManagement,{position:JSON.parse(JSON.stringify(response))}))};
}
test('real modal renders canonical API180min and both TP legs without the old36h fallback',()=>{
  const p=position(),before=structuredClone(p),{html,response}=render(p);
  for(const text of ['TP parcial','Pendiente · +0,75R · 50%','Precio: 101,50','TP final','Precio: 102,50','Pendiente · +1,25R','Pendiente de parcial','Trailing stop','Desactivado','Restan 2 h 59 min'])assert.ok(html.includes(text),text+'\n'+html);
  assert.doesNotMatch(html,/previstos|Remanente actual|Tras parcial|nominal|Sólo lectura/);
  assert.ok(!html.includes('36 h'));assert.ok(!html.includes('Protección dinámica'));
  assert.equal(response.managementState.timeStop.source,'maxHoldingMinutes');assert.deepEqual(p,before);
});
test('historical36h is rendered as a conditional evaluation, never replaced with new defaults',()=>{
  const p=position();p.policySnapshot={exitRules:{TREND_PULLBACK:{timeStopHours:36,partialAtR:1,partialFraction:.33,targetR:2.2,breakEvenAtR:1,trailingAtR:2}}};
  const {html}=render(p);assert.ok(html.includes('Revisión en 1 d 12 h'));assert.ok(html.includes('Revisión: 36 h'));assert.ok(html.includes('Si R &lt; 0,25'));
  assert.ok(html.includes('+1,25R'),'effective target stays authoritative, even with a different historical nominal R');assert.ok(!html.includes('180'));
});
test('confirmed partial refreshes residual and BE remains pending until the protection is applied',()=>{
  const p=position();p.partialTaken=true;p.remainingQuantity=5;p.exitState.breakEven={eligible:true};
  const order={id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5};
  let {html,response}=render(p,[order]);assert.ok(html.includes('Ejecutado · +0,75R · 50%'));assert.equal(response.managementState.target.remainingQuantity,5);
  assert.ok(html.includes('Pendiente de aplicar'));assert.ok(!html.includes('Remanente actual'));
  p.currentStop=100.2;p.exitState.stopUpdates=[{at:new Date(at+2000).toISOString(),price:100.2,reason:'BREAK_EVEN'}];
  html=render(p,[order]).html;assert.ok(html.includes('Activo'));assert.ok(html.includes('SL: 100,20'));assert.ok(!html.includes('Pendiente de aplicar'));
});
test('modal preserves the backend in-flight partial state without promoting it to a completed partial or active BE',()=>{
  const p=position();p.exitState.breakEven={eligible:true};
  const {html,response}=render(p,[{id:2,kind:'PARTIAL',status:'PARTIALLY_FILLED',filledQuantity:2}]);
  assert.equal(response.managementState.partial.state,'PARTIAL');assert.ok(html.includes('Parcial · +0,75R'));
  assert.ok(html.includes('Pendiente de parcial'));assert.ok(!html.includes('Pendiente de aplicar'));
});
test('closed final TP shows executed residual and time stop distinguishes an actual timed close',()=>{
  const p=position();p.partialTaken=true;p.remainingQuantity=0;p.status='CLOSED';p.closeReason='TAKE_PROFIT';p.closedAt=new Date(at+30000).toISOString();
  const orders=[{id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5},{id:3,kind:'CLOSE',status:'FILLED',filledQuantity:5}];
  let html=render(p,orders).html;assert.ok(html.includes('TP final'));assert.ok(html.includes('Ejecutado · +1,25R'));assert.ok(html.includes('Precio: 102,50'));
  assert.ok(!html.includes('Restan '));assert.ok(html.includes('No ejecutado'));assert.ok(html.includes('Máximo: 3 h'));
  p.closeReason='TIME_STOP';html=render(p,orders).html;assert.match(html,/Cierre por tiempo<\/dt><dd><span>Ejecutado<\/span>/);
});
test('missing snapshot does not create management defaults or a fabricated BE status',()=>{
  const p=position();p.policySnapshot={};p.exchangeSnapshot={};
  const {html}=render(p);assert.ok(html.includes('Dato no disponible'));
  assert.ok(!html.includes('+0,75R'));assert.ok(!html.includes('180 min'));assert.ok(!html.includes('Desactivado'));
});

for(const [strategy,fraction,r,partialR]of [['TREND_PULLBACK',.35,1.25,.75],['MEAN_REVERSION',.50,1.10,.60],['BREAKOUT',.30,1.75,1]])test(`${strategy}: compact summary displays the effective differentiated plan without quantity clutter`,()=>{
  const p=position();p.strategy=strategy;p.policySnapshot=currentPolicy();Object.assign(p.policySnapshot.strategyPolicies[strategy],{partialAtR:partialR,partialFraction:fraction,remainingFraction:1-fraction,targetR:r});p.targetPrice=100+2*r;
  const {html,response}=render(p);
  assert.ok(html.includes(`Pendiente · +${String(partialR).replace('.',',')}R · ${fraction*100}%`));assert.ok(html.includes(`Pendiente · +${String(r).replace('.',',')}R`));
  assert.doesNotMatch(html,/previstos|Tras parcial|nominal/);
  assert.equal(response.managementState.target.remainingQuantity,10,'the API quantities are preserved');
});

test('structurally capped MR target displays backend effective R, not the nominal snapshot value',()=>{
  const p=position();p.strategy='MEAN_REVERSION';p.policySnapshot=currentPolicy();p.targetPrice=101.8;
  const {html}=render(p);assert.ok(html.includes('+0,9R'));assert.ok(html.includes('Precio: 101,80'));assert.ok(!html.includes('+1,5R'));
});

test('failed break-even and expired time stop remain visible; invalid values never become defaults',()=>{
  const {response}=render(position());
  response.managementState.breakEven={state:'FAILED',errorCode:'PROTECTION_REJECTED'};
  response.managementState.timeStop={state:'DUE',strict:true,minutes:180,remainingMs:0};
  let html=renderToStaticMarkup(React.createElement(AutomaticManagement,{position:response}));
  assert.ok(html.includes('Fallido'));assert.ok(html.includes('PROTECTION_REJECTED'));assert.ok(html.includes('Vencido · cierre pendiente'));assert.ok(!html.includes('Restan'));
  response.managementState.target={state:'PENDING',currentPrice:-1,effectiveR:null,triggerR:2};
  response.managementState.timeStop={state:'UNAVAILABLE',minutes:-1,hours:36};
  html=renderToStaticMarkup(React.createElement(AutomaticManagement,{position:response}));
  assert.ok(html.includes('Precio: no disponible'));assert.ok(html.includes('R no disponible'));assert.ok(!html.includes('+2R'));assert.ok(!html.includes('36 h'));
});

test('existing stop replacement failure is not simplified into a pending BE',()=>{
  const p=position();p.partialTaken=true;p.remainingQuantity=5;
  p.thesis.stopReplacement={reason:'BREAK_EVEN',state:'MANUAL_REVIEW_REQUIRED',errorCode:'SAFETY_CLOSE_FAILED'};
  const {html}=render(p,[{id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5}]);
  assert.ok(html.includes('Fallido · revisar protección'));assert.ok(html.includes('SAFETY_CLOSE_FAILED'));assert.ok(!html.includes('Pendiente de parcial'));
});

for(const mode of ['PAPER','LIVE'])for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const closed of [false,true])test(mode+' '+strategy+' '+(closed?'closed':'open')+': modal uses its own 35/65 snapshot and real protection state',()=>{
 const p=position();p.mode=mode;p.strategy=strategy;p.policySnapshot=currentPolicy();p.targetPrice=102.5;
 // These rows explicitly represent the former uniform 35/65 snapshot, not
 // the defaults for a newly opened MR or Breakout position.
 for(const rules of Object.values(p.policySnapshot.strategyPolicies))Object.assign(rules,{partialAtR:.75,partialFraction:.35,remainingFraction:.65,targetR:1.25,breakEvenAtR:.75,maxHoldingMinutes:180});
 const orders=[{id:1,kind:'SL',status:closed?'CANCELED':mode==='PAPER'?'ACTIVE':'NEW',stopPrice:98}];
 if(closed){p.status='CLOSED';p.closeReason='TAKE_PROFIT';p.remainingQuantity=0;p.partialTaken=true;p.closedAt=new Date(at+30000).toISOString();orders.push({id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:3.5},{id:3,kind:'TP',status:'FILLED',filledQuantity:6.5,stopPrice:102.5});}
 const before=structuredClone(p),{html,response}=render(p,orders);assert.ok(html.includes('35%'));assert.ok(html.includes('65%'));assert.equal(response.managementState.target.triggerR,1.25);assert.equal(response.managementState.stop.state,closed?'CLOSED':'PROTECTED');assert.deepEqual(p,before);
});

test('cancelled and rejected native orders remain explicit in the modal',()=>{
 for(const [status,state]of [['CANCELED','CANCELED'],['REJECTED','FAILED']]){
  const p=position(),{response,html}=render(p,[{id:1,kind:'SL',status,stopPrice:98},{id:2,kind:'PARTIAL',status,filledQuantity:0},{id:3,kind:'TP',status,filledQuantity:0,stopPrice:102.5}]);
  assert.equal(response.managementState.partial.state,state);assert.equal(response.managementState.target.state,state);assert.equal(response.managementState.stop.state,state);assert.ok(html.includes(state==='FAILED'?'Fallido':'Cancelado'));assert.ok(!html.includes('En ejecucion'));
 }
});
