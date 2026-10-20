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
  const snapshot=currentPolicy();for(const rules of Object.values(snapshot.strategyPolicies))Object.assign(rules,{targetR:1.25,partialFraction:.5});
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
  for(const text of ['TP parcial','+0,75R','101,50','50% inicial','5 previstos','TP final','102,50','+1,25R nominal','Remanente actual 10','Tras parcial: 5','después de confirmar TP parcial','Trailing stop','Desactivado','Máximo 180 min (3 h)','Restan 2 h 59 min'])assert.ok(html.includes(text),text+'\n'+html);
  assert.ok(!html.includes('36 h'));assert.ok(!html.includes('Protección dinámica'));
  assert.equal(response.managementState.timeStop.source,'maxHoldingMinutes');assert.deepEqual(p,before);
});
test('historical36h is rendered as a conditional evaluation, never replaced with new defaults',()=>{
  const p=position();p.policySnapshot={exitRules:{TREND_PULLBACK:{timeStopHours:36,partialAtR:1,partialFraction:.33,targetR:2.2,breakEvenAtR:1,trailingAtR:2}}};
  const {html}=render(p);assert.ok(html.includes('2.160 min (36 h)'));assert.ok(html.includes('Sólo si R &lt; 0,25'));
  assert.ok(html.includes('+2,2R nominal'));assert.ok(!html.includes('Máximo 180'));
});
test('confirmed partial refreshes residual and BE remains pending until the protection is applied',()=>{
  const p=position();p.partialTaken=true;p.remainingQuantity=5;p.exitState.breakEven={eligible:true};
  const order={id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5};
  let {html}=render(p,[order]);assert.ok(html.includes('5 ejecutados'));assert.ok(html.includes('Remanente actual 5'));
  assert.ok(html.includes('parcial confirmado; aplicación pendiente'));assert.ok(!html.includes('Remanente actual 10'));
  p.currentStop=100.2;p.exitState.stopUpdates=[{at:new Date(at+2000).toISOString(),price:100.2,reason:'BREAK_EVEN'}];
  html=render(p,[order]).html;assert.ok(html.includes('Activo · SL 100,20'));assert.ok(!html.includes('aplicación pendiente'));
});
test('modal preserves the backend in-flight partial state without promoting it to a completed partial or active BE',()=>{
  const p=position();p.exitState.breakEven={eligible:true};
  const {html,response}=render(p,[{id:2,kind:'PARTIAL',status:'PARTIALLY_FILLED',filledQuantity:2}]);
  assert.equal(response.managementState.partial.state,'ACTIVE');assert.ok(html.includes('Activo · +0,75R'));
  assert.ok(html.includes('después de confirmar TP parcial'));assert.ok(!html.includes('aplicación pendiente'));
});
test('closed final TP shows executed residual and time stop distinguishes an actual timed close',()=>{
  const p=position();p.partialTaken=true;p.remainingQuantity=0;p.status='CLOSED';p.closeReason='TAKE_PROFIT';p.closedAt=new Date(at+30000).toISOString();
  const orders=[{id:2,kind:'PARTIAL',status:'FILLED',filledQuantity:5},{id:3,kind:'CLOSE',status:'FILLED',filledQuantity:5}];
  let html=render(p,orders).html;assert.ok(html.includes('TP final'));assert.ok(html.includes('Ejecutado · Nivel 102,50 · +1,25R nominal · 5 ejecutados'));
  assert.ok(!html.includes('Restan '));assert.ok(html.includes('No ejecutado · Máximo 180'));
  p.closeReason='TIME_STOP';html=render(p,orders).html;assert.ok(html.includes('Ejecutado · Máximo 180'));
});
test('missing snapshot does not create management defaults or a fabricated BE status',()=>{
  const p=position();p.policySnapshot={};p.exchangeSnapshot={};
  const {html}=render(p);assert.ok(html.includes('Dato no disponible'));
  assert.ok(!html.includes('+0,75R'));assert.ok(!html.includes('180 min'));assert.ok(!html.includes('Desactivado'));
});
