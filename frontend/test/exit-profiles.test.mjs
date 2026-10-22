import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
const require=createRequire(import.meta.url),{currentPolicy,service}=require('../../backend/test/helpers');
const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
const schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const React=require('react'),{renderToStaticMarkup:render}=require('react-dom/server');
const filename=fileURLToPath(new URL('../src/components/settings.jsx',import.meta.url));
const {outputFiles}=require('esbuild').buildSync({entryPoints:[filename],bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'});
const compiled=new Module(filename);compiled.filename=filename;compiled.paths=Module._nodeModulePaths(dirname(filename));compiled._compile(outputFiles[0].text,filename);
const Settings=compiled.exports.StrategyParameters;
const expected={TREND_PULLBACK:[.75,35,1.25,180],MEAN_REVERSION:[.6,50,1.1,60],BREAKOUT:[1,30,1.75,120]};
for(const [name,values]of Object.entries(expected))test(`${name}: editable real form uses backend defaults and correct R, percent and minute units`,()=>{
 const p=currentPolicy(),rules=p.strategyPolicies[name],html=render(React.createElement(Settings,{name,policy:rules,defaults:rules,limits:service('policy-validation').strategyLimits,onChange:()=>{}}));
 for(const [key,value]of [['partialAtR',values[0]],['partialFraction',values[1]],['targetR',values[2]],['maxHoldingMinutes',values[3]],['breakEvenStopR',0]]){
  assert.match(html,new RegExp(`name="strategyPolicies\\.${name}\\.${key}"[^>]*value="${value}"`));
  assert.equal(schema.strategyField(key,rules[key],name).readOnly,false);
 }
 assert.equal(schema.strategyField('partialFraction',rules.partialFraction,name).scale,100);
 assert.equal(schema.strategyField('maxHoldingMinutes',rules.maxHoldingMinutes,name).unit,'min');
 assert.equal(schema.strategyField('targetR',rules.targetR,name).unit,'R');assert.match(html,/BE requiere parcial confirmado/);
});
test('loading exit defaults changes only the draft exits, preserves entries/Risk, and survives the actual save validator',()=>{
 const factory=currentPolicy(),saved=currentPolicy({maxDailyLossPct:2.5});
 for(const c of Object.values(saved.strategyPolicies))Object.assign(c,{partialAtR:.75,partialFraction:.35,remainingFraction:.65,targetR:1.25,breakEvenAtR:.75,maxHoldingMinutes:180});
 saved.strategyPolicies.MEAN_REVERSION.trailMed=9;saved.strategyPolicies.BREAKOUT.enabled=false;
 const before=structuredClone(saved),draft={...saved,strategyPolicies:Object.fromEntries(Object.entries(saved.strategyPolicies).map(([name,rules])=>[name,schema.strategyExitDefaults(rules,factory.strategyPolicies[name])]))};
 assert.deepEqual(saved,before);assert.equal(draft.maxDailyLossPct,2.5);assert.equal(draft.strategyPolicies.MEAN_REVERSION.trailMed,9);assert.equal(draft.strategyPolicies.BREAKOUT.enabled,false);
 const patch=JSON.parse(JSON.stringify(schema.policyPatch(draft,saved)));assert.deepEqual(Object.keys(patch),['strategyPolicies']);
 const reloaded=service('strategy-policy-update').updatedPolicy(saved,patch);
 for(const name of Object.keys(expected))for(const key of service('strategy-profit-plan').fields)assert.equal(reloaded.strategyPolicies[name][key],factory.strategyPolicies[name][key]);
 for(const key of ['allocatedCapital','maxDailyLossPct','maxRiskPerTradePct','maxLeverage','minScore'])assert.equal(reloaded[key],saved[key]);
});
test('independent percentage, partial and BE edits retain complements and do not mutate other strategies',()=>{
 const p=currentPolicy(),before=structuredClone(p),name='MEAN_REVERSION';
 let rules=schema.strategyValuePatch(p.strategyPolicies[name],'partialFraction',.4);assert.equal(rules.remainingFraction,.6);
 rules=schema.strategyValuePatch(rules,'partialAtR',.65);assert.equal(rules.breakEvenAtR,.65);
 rules=schema.strategyValuePatch(rules,'maxHoldingMinutes',75);
 const saved=service('strategy-policy-update').updatedPolicy(p,{strategyPolicies:{[name]:rules}});
 assert.equal(saved.strategyPolicies[name].maxHoldingMinutes,75);assert.deepEqual(saved.strategyPolicies.BREAKOUT,before.strategyPolicies.BREAKOUT);assert.deepEqual(p,before);
});
