import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
const require=createRequire(import.meta.url);
const {currentPolicy,service}=require('../../backend/test/helpers');
const React=require('react'),{renderToStaticMarkup:render}=require('react-dom/server');
function component(path,name){
 const filename=fileURLToPath(new URL(path,import.meta.url));
 const {outputFiles}=require('esbuild').buildSync({entryPoints:[filename],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'});
 const compiled=new Module(filename);compiled.filename=filename;compiled.paths=Module._nodeModulePaths(dirname(filename));compiled._compile(outputFiles[0].text,filename);
 return compiled.exports[name];
}
const Settings=component('../src/components/settings.jsx','StrategyParameters');
const Management=component('../src/components/position-detail.jsx','AutomaticManagement');
const limits=service('policy-validation').strategyLimits;
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT']){
 test(name+': real settings show the strategy deadline or disabled without a minute input',()=>{
  const defaults=currentPolicy().strategyPolicies[name];
  const show=policy=>render(React.createElement(Settings,{name,policy,defaults,limits,onChange:()=>{}}));
  const enabled=show(defaults);
  assert.match(enabled,/Cierre automático por tiempo/);assert.match(enabled,/value="true" selected=""/);
  assert.match(enabled,/Desactivado \(sin límite de tiempo\)/);assert.match(enabled,/Tiempo máximo de posición/);
  assert.match(enabled,new RegExp('name="strategyPolicies\\.[A-Z_]+\\.maxHoldingMinutes"[^>]*value="'+{TREND_PULLBACK:180,MEAN_REVERSION:60,BREAKOUT:120}[name]+'"'));
  const disabled=show({...defaults,timeStopEnabled:false});
  assert.match(disabled,/value="false" selected=""/);assert.match(disabled,/Sin límite de tiempo/);
  assert.doesNotMatch(disabled,/name="[^"]+maxHoldingMinutes"/);
 });
 test(name+': real modal has disabled label without timer, deadline or countdown',()=>{
  const p={id:1,strategy:name,mode:'PAPER',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,stopPrice:98,currentStop:98,
   targetPrice:102.5,quantity:10,remainingQuantity:10,partialTaken:false,openedAt:'2026-10-01T00:00:00Z',
   policySnapshot:currentPolicy({strategyPolicies:{[name]:{timeStopEnabled:false}}}),thesis:{},exitState:{},exchangeSnapshot:{tick:'.01',step:'.1'}};
  const before=structuredClone(p);Object.assign(p,service('position-history').projectPositionHistory(p,[],[],[],new Date('2026-10-21T00:00:00Z')));
  const html=render(React.createElement(Management,{position:p}));
  assert.match(html,/Cierre por tiempo<\/dt><dd><span>Desactivado<\/span>/);assert.match(html,/Sin límite de tiempo/);
  assert.doesNotMatch(html,/Restan|Revisión en|Máximo:|Vencido/);
  assert.match(html,/TP parcial/);assert.match(html,/TP final/);assert.match(html,/Break-even/);assert.match(html,/>Stop</);
  assert.deepEqual(p.policySnapshot,before.policySnapshot);
 });
}
