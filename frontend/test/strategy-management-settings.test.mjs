import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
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
test('three causal strategies expose actual management fields and their structural stop units',()=>{
 for(const name of names){const rules=factory.strategyPolicies[name];
  for(const key of ['partialAtR','partialFraction','remainingFraction','targetR','breakEvenEnabled','breakEvenAtR','breakEvenStopR']){assert.equal(schema.strategyField(key,rules[key],name).readOnly,false);assert.ok(schema.strategyEntries(name,rules).some(([k])=>k===key));}
  assert.equal(schema.strategyField('stopAtrBuffer',rules.stopAtrBuffer,name).unit,name==='TREND_PULLBACK'?'ATR5m':'ATR15m');
 }
 assert.deepEqual(names.map(n=>factory.strategyPolicies[n].stopAtrBuffer),[.35,.45,.6]);
});
test('percentage edits stay complementary and independent and save through the real policy adapter',()=>{
 const draft=structuredClone(factory);draft.strategyPolicies.BREAKOUT=schema.strategyValuePatch(draft.strategyPolicies.BREAKOUT,'partialFraction',.45);draft.strategyPolicies.BREAKOUT.targetR=2;
 const saved=require('../../backend/src/services/strategy-policy-update').updatedPolicy(factory,schema.policyPatch(draft,factory));
 assert.equal(saved.strategyPolicies.BREAKOUT.remainingFraction,.55);assert.deepEqual(saved.strategyPolicies.MEAN_REVERSION,factory.strategyPolicies.MEAN_REVERSION);assert.deepEqual(validation.policyIssues(saved),[]);
 for(const bad of [{remainingFraction:.9},{targetR:.5},{breakEvenAfterPartial:false}])assert.throws(()=>require('../../backend/src/services/strategy-policy-update').updatedPolicy(factory,{strategyPolicies:{BREAKOUT:bad}}),{code:'INVALID_POLICY'});
});

test('time switch retains minutes and saves each strategy independently through the real client/server adapters',()=>{
 for(const name of names){
  const draft=structuredClone(factory),before=structuredClone(factory);
  draft.strategyPolicies[name]=schema.strategyValuePatch(draft.strategyPolicies[name],'maxHoldingMinutes',240);
  draft.strategyPolicies[name]=schema.strategyValuePatch(draft.strategyPolicies[name],'timeStopEnabled',false);
  assert.equal(draft.strategyPolicies[name].maxHoldingMinutes,240);
  const saved=require('../../backend/src/services/strategy-policy-update').updatedPolicy(factory,schema.policyPatch(draft,factory));
  assert.equal(saved.strategyPolicies[name].timeStopEnabled,false);assert.equal(saved.strategyPolicies[name].maxHoldingMinutes,240);
  for(const other of names.filter(n=>n!==name))assert.deepEqual(saved.strategyPolicies[other],factory.strategyPolicies[other]);
  assert.deepEqual(factory,before);
 }
});

test('compact settings and management: five responsive widths, real buffer edits and isolated save',{timeout:45000},async t=>{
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
        import React from 'react';import{createRoot}from'react-dom/client';import{StrategyParameters}from'/src/components/settings.jsx';import{AutomaticManagement}from'/src/components/position-detail.jsx';
        import{AdvancedSection,Card}from'/src/components/ui.jsx';import{policyPatch,strategyValuePatch}from'/src/settings-schema.js';import'/src/style.css';
        const original=${JSON.stringify(factory)},limits=${JSON.stringify(validation.strategyLimits)},rsiLimits=${JSON.stringify(validation.rsiBounds)};
        const positions=${JSON.stringify(names.map(name=>({strategy:name,managementState:{source:'POSITION_SNAPSHOT_AND_CONFIRMED_EXECUTION',partial:{state:'PENDING',triggerR:factory.strategyPolicies[name].partialAtR,configuredFraction:factory.strategyPolicies[name].partialFraction,price:.6064},target:{state:'PENDING',triggerR:factory.strategyPolicies[name].targetR,effectiveR:factory.strategyPolicies[name].targetR,currentPrice:.595},breakEven:{state:'PENDING',requiresPartialConfirmation:true,partialConfirmed:false},trailing:{state:'DISABLED'},timeStop:{state:'PENDING',strict:true,minutes:180,remainingMs:10560000}}})))};
        function View(){const[draft,set]=React.useState(original);window.__draft=draft;return <main className="content"><form onSubmit={async e=>{e.preventDefault();await fetch('/__save',{method:'POST',body:JSON.stringify(policyPatch(draft,original))});window.__saved=true;}}>
          <Card title="Estrategias" className="strategy-settings-card"><div className="strategy-list">{Object.entries(draft.strategyPolicies).map(([name,p])=><AdvancedSection key={name} title={name} open><StrategyParameters name={name} policy={p} defaults={original.strategyPolicies[name]} limits={limits} rsiLimits={rsiLimits} onChange={(key,value)=>set(d=>({...d,strategyPolicies:{...d.strategyPolicies,[name]:strategyValuePatch(d.strategyPolicies[name],key,value)}}))}/></AdvancedSection>)}</div></Card><button type="submit">Guardar cambios</button></form><div className="modal position-detail">{positions.map(p=><AutomaticManagement key={p.strategy} position={p}/>)}</div></main>}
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
      const metrics=await evaluate(`(()=>({overflow:document.documentElement.scrollWidth>innerWidth,grids:[...document.querySelectorAll('.strategy-parameter-section')].map(s=>({title:s.querySelector('h3').textContent,columns:getComputedStyle(s.querySelector('.form-grid')).gridTemplateColumns.split(' ').length,fields:[...s.querySelectorAll('input')].map(i=>({key:i.name.split('.').at(-1),disabled:i.disabled})),fits:[...s.querySelectorAll('input')].every(e=>e.getBoundingClientRect().right<=innerWidth)})),management:[...document.querySelectorAll('.management-strip')].map(s=>({columns:getComputedStyle(s).gridTemplateColumns.split(' ').length,rows:s.children.length,fits:[...s.querySelectorAll('dt,dd,span,small')].every(e=>e.getBoundingClientRect().right<=innerWidth),text:s.textContent}))}))()`);
      assert.equal(metrics.overflow,false,`horizontal overflow at ${width}`);assert.equal(metrics.grids.length,6);assert.equal(metrics.management.length,3);
      for(const g of metrics.grids){assert.ok(g.title==='Entrada y setup'||g.title.startsWith('Objetivos'));assert.equal(g.columns,width<=768?1:2);assert.equal(g.fits,true);for(const f of g.fields)assert.equal(f.disabled,false);}
      for(const g of metrics.management){assert.equal(g.columns,2);assert.equal(g.rows,6);assert.equal(g.fits,true);assert.ok(!/previstos|Remanente|nominal|Tras parcial/.test(g.text));}
      if(process.env.V3_VISUAL_REVIEW_DIR&&[320,1366].includes(width)){
        await evaluate('document.querySelector(".position-detail").scrollIntoView({block:"start"})');
        const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
        await writeFile(path.join(process.env.V3_VISUAL_REVIEW_DIR,`management-${width}.png`),Buffer.from(shot.data,'base64'));
      }
    }
    assert.equal(await evaluate('document.querySelectorAll("[name$=partialFraction],[name$=targetR],[name$=maxHoldingMinutes]").length'),9);
    await evaluate(`(()=>{const e=document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'0');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.equal(await evaluate(`document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]').checkValidity()`),false);
    await evaluate(`(()=>{const e=document.querySelector('[name="strategyPolicies.MEAN_REVERSION.stopAtrBuffer"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'0,4');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until('window.__draft.strategyPolicies.MEAN_REVERSION.stopAtrBuffer===0.4');
    for(const [key,value] of [['partialFraction','45'],['targetR','2'],['breakEvenStopR','0,2']])await evaluate(`(()=>{const e=document.querySelector('[name="strategyPolicies.MEAN_REVERSION.${key}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'${value}');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until('window.__draft.strategyPolicies.MEAN_REVERSION.remainingFraction===0.55&&window.__draft.strategyPolicies.MEAN_REVERSION.targetR===2');
    await evaluate('document.querySelector("form").requestSubmit()');await until('window.__saved===true');
    assert.equal(writes.length,1);assert.equal(saved.strategyPolicies.MEAN_REVERSION.stopAtrBuffer,.4);assert.deepEqual(validation.policyIssues(saved),[]);assert.equal(saved.strategyPolicies.MEAN_REVERSION.partialFraction,.45);assert.equal(saved.strategyPolicies.MEAN_REVERSION.breakEvenStopR,.2);
    for(const name of names)for(const key of schema.fixedStrategyFields)assert.equal(saved.strategyPolicies[name][key],factory.strategyPolicies[name][key]);
    assert.deepEqual(errors,[]);
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null&&browser)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-strategy-fields-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
