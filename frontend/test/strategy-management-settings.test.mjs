import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url);
require('../../backend/test/helpers'); // Forbid productive config, persistence and transports.
const policy=require('../../backend/src/services/policy'),validation=require('../../backend/src/services/policy-validation');
const factory=policy.factoryPolicy(),names=Object.keys(factory.strategyPolicies);
const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
const schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const sections=()=>Object.fromEntries(schema.strategySections.slice(2));

test('all three strategies expose identical stop/management fields and units, retaining individual stops',()=>{
  const expected={'Stop y target':['stopAtrBuffer','targetR'],'Gestión de posición':['partialAtR','partialFraction','breakEvenAfterPartial','breakEvenAtR','trailingAtR','maxHoldingMinutes']};
  for(const name of names){
    const p=factory.strategyPolicies[name];
    for(const [title,include] of Object.entries(sections()))assert.deepEqual(schema.strategyEntries(name,p,include).map(([k])=>k),expected[title]);
    assert.equal(schema.strategyField('stopAtrBuffer',p.stopAtrBuffer,name).unit,'ATR15m');
    assert.equal(schema.strategyField('stopAtrBuffer',p.stopAtrBuffer,name).readOnly,false);
    assert.equal(schema.strategyField('partialFraction',p.partialFraction,name).scale,100);
    assert.equal(schema.strategyField('maxHoldingMinutes',p.maxHoldingMinutes,name).unit,'min');
    assert.ok(!schema.strategyEntries(name,p).some(([k])=>['trailingAtr','timeStopHours','maxHoldingHours'].includes(k)));
  }
  assert.deepEqual(names.map(n=>factory.strategyPolicies[n].stopAtrBuffer),[.35,.45,.6]);
  assert.notEqual(schema.strategyStopCriteria.TREND_PULLBACK.value,schema.strategyStopCriteria.BREAKOUT.value);
});
test('read-only management matches backend equality validation; editable stop values survive the existing policy patch',()=>{
  assert.deepEqual(validation.policyIssues(factory),[]);
  for(const name of names)for(const [key,alternate] of Object.entries({targetR:2,partialAtR:1,partialFraction:.3,breakEvenAtR:1,breakEvenAfterPartial:false,trailingAtR:1,maxHoldingMinutes:120,strictHoldingLimit:false})){
    assert.equal(schema.strategyField(key,factory.strategyPolicies[name][key],name).readOnly,true);
    const changed=structuredClone(factory);changed.strategyPolicies[name][key]=key==='targetR'?factory.strategyPolicies[name][key]+.25:key==='partialFraction'?factory.strategyPolicies[name][key]+.1:alternate;
    assert.ok(validation.policyIssues(changed).length>0,`${name}.${key} is fixed, not freely editable`);
  }
  const draft=structuredClone(factory);draft.strategyPolicies.MEAN_REVERSION.stopAtrBuffer=.4;
  const patch=schema.policyPatch(draft,factory);assert.deepEqual(Object.keys(patch),['strategyPolicies']);
  const saved=require('../../backend/src/services/strategy-policy-update').updatedPolicy(factory,patch);
  assert.equal(saved.strategyPolicies.MEAN_REVERSION.stopAtrBuffer,.4);
  assert.deepEqual(saved.strategyPolicies.TREND_PULLBACK,factory.strategyPolicies.TREND_PULLBACK);
  assert.deepEqual(saved.strategyPolicies.BREAKOUT,factory.strategyPolicies.BREAKOUT);
  assert.equal(saved.allocatedCapital,factory.allocatedCapital);assert.equal(saved.riskProfile,factory.riskProfile);
});

test('shared renderer: five responsive widths, fixed controls, real buffer edits and isolated save',{timeout:45000},async t=>{
  const binary=await browserBinary();if(!binary){t.skip('No test browser available');return;}
  const root=await mkdtemp(path.join(os.tmpdir(),'v3-strategy-fields-'));
  let browser,socket,call,saved=structuredClone(factory);const writes=[],errors=[];
  const server=await createServer({root:path.resolve(import.meta.dirname,'..'),configFile:false,cacheDir:path.join(root,'cache'),
    plugins:[(await import('@vitejs/plugin-react')).default(),{name:'isolated-strategy-fields',configureServer(s){s.middlewares.use(async(req,res,next)=>{
      if(req.url==='/__save'&&req.method==='POST'){
        let body='';for await(const chunk of req)body+=chunk;const patch=JSON.parse(body);
        saved=require('../../backend/src/services/strategy-policy-update').updatedPolicy(saved,patch);writes.push(patch);
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true}));return;
      }
      if(req.url!='/__strategy-fields.html')return next();
      const html=`<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
        import React from 'react';import{createRoot}from'react-dom/client';import{StrategyParameters}from'/src/components/settings.jsx';
        import{AdvancedSection,Card}from'/src/components/ui.jsx';import{policyPatch}from'/src/settings-schema.js';import'/src/style.css';
        const original=${JSON.stringify(factory)},limits=${JSON.stringify(validation.strategyLimits)},rsiLimits=${JSON.stringify(validation.rsiBounds)};
        function View(){const[draft,set]=React.useState(original);window.__draft=draft;return <main className="content"><form onSubmit={async e=>{e.preventDefault();await fetch('/__save',{method:'POST',body:JSON.stringify(policyPatch(draft,original))});window.__saved=true;}}>
          <Card title="Estrategias" className="strategy-settings-card"><div className="strategy-list">{Object.entries(draft.strategyPolicies).map(([name,p])=><AdvancedSection key={name} title={name} open><StrategyParameters name={name} policy={p} defaults={original.strategyPolicies[name]} limits={limits} rsiLimits={rsiLimits} onChange={(key,value)=>set(d=>({...d,strategyPolicies:{...d.strategyPolicies,[name]:{...d.strategyPolicies[name],[key]:value}}}))}/></AdvancedSection>)}</div></Card><button type="submit">Guardar cambios</button></form></main>}
        createRoot(document.getElementById('root')).render(<View/>);</script></html>`;
      const transformed=html.replace(/<script type="module">([\s\S]*?)<\/script>/,(_,code)=>'<script type="module">'+require('esbuild').transformSync(code,{loader:'jsx',format:'esm'}).code+'</script>');
      res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/__strategy-fields.html',transformed));
    });}}],server:{host:'127.0.0.1',port:await availablePort(),strictPort:true}});
  try{
    await server.listen();const origin=server.resolvedUrls.local[0].replace(/\/$/,'');assert.ok(!origin.includes(':3003'));
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+root,origin+'/__strategy-fields.html'],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(root,'/__strategy-fields.html'),WebSocket=require('../../backend/node_modules/ws');socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',b=>{const m=JSON.parse(b);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});await call('Runtime.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});assert.equal(r.exceptionDetails,undefined);return r.result.value;};
    const until=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await pause(50);}assert.fail(expression);};
    await until('document.querySelectorAll(".strategy-list>details").length===3');
    for(const width of [320,375,430,1366,1920]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(60);
      const metrics=await evaluate(`(()=>({overflow:document.documentElement.scrollWidth>innerWidth,grids:[...document.querySelectorAll('.strategy-parameter-section')].filter(s=>['Stop y target','Gestión de posición'].includes(s.querySelector('h3').textContent)).map(s=>({columns:getComputedStyle(s.querySelector('.form-grid')).gridTemplateColumns.split(' ').length,fields:[...s.querySelectorAll('input')].map(i=>({key:i.name.split('.').at(-1),disabled:i.disabled,value:i.type==='checkbox'?i.checked:i.value,min:i.min,max:i.max})),fits:[...s.querySelectorAll('input,output')].every(e=>e.getBoundingClientRect().right<=innerWidth)}))}))()`);
      assert.equal(metrics.overflow,false,`horizontal overflow at ${width}`);assert.equal(metrics.grids.length,6);
      for(const g of metrics.grids){assert.equal(g.columns,width<=768?1:2);assert.equal(g.fits,true);for(const f of g.fields)assert.equal(f.disabled,f.key!=='stopAtrBuffer');}
    }
    const values=await evaluate('[...document.querySelectorAll("[name$=partialFraction]")].map(e=>[e.value,e.min,e.max])');assert.deepEqual(values,names.map(name=>Array(3).fill(String(factory.strategyPolicies[name].partialFraction*100))));
    await evaluate(`(()=>{const e=document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'0');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.equal(await evaluate(`document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]').checkValidity()`),false);
    await evaluate(`(()=>{const e=document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'0,4');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until('window.__draft.strategyPolicies.MEAN_REVERSION.stopAtrBuffer===0.4');
    await evaluate('document.querySelector("form").requestSubmit()');await until('window.__saved===true');
    assert.equal(writes.length,1);assert.equal(saved.strategyPolicies.MEAN_REVERSION.stopAtrBuffer,.4);assert.deepEqual(validation.policyIssues(saved),[]);
    for(const name of names)for(const key of schema.fixedStrategyFields)assert.equal(saved.strategyPolicies[name][key],factory.strategyPolicies[name][key]);
    assert.deepEqual(errors,[]);
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null&&browser)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-strategy-fields-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
