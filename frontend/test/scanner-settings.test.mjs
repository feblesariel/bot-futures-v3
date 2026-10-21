import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url);
require('../../backend/test/helpers');
const policy=require('../../backend/src/services/policy'),validation=require('../../backend/src/services/policy-validation');

test('Scanner settings save and reload both scopes and WS distribution through the existing policy adapter',{timeout:45000},async t=>{
  const binary=await browserBinary();if(!binary){t.skip('Local browser unavailable');return;}
  const root=await mkdtemp(path.join(os.tmpdir(),'v3-scanner-settings-'));
  const factory={...policy.factoryPolicy(),allocatedCapital:1000},writes=[],errors=[];
  let saved=structuredClone(factory),revision=1,browser,socket,call;
  const server=await createServer({root:path.resolve(import.meta.dirname,'..'),configFile:false,cacheDir:path.join(root,'cache'),
    plugins:[(await import('@vitejs/plugin-react')).default(),{name:'isolated-scanner-settings',configureServer(s){s.middlewares.use(async(req,res,next)=>{
      if(req.url.startsWith('/api/')){
        let value;
        if(req.url==='/api/overview')value={mode:'PAPER',state:'STOPPED',asOf:new Date().toISOString()};
        else if(req.url==='/api/config'){
          if(req.method==='PUT'){
            let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);
            assert.equal(request.revision,revision);assert.equal(request.settlementAsset,'USDT');
            const context=require('../../backend/src/services/policy-context');
            context.validatePolicyPayload(request,saved,'PAPER');
            const next=policy.mergePolicy(context.contextPolicy({mode:'PAPER',policy:saved},'PAPER',request.policy));
            assert.deepEqual(validation.policyIssues(next),[]);
            saved=JSON.parse(JSON.stringify(next));revision++;writes.push(request);value={ok:true};
          }else value={mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',revision,policy:saved,factoryPolicy:factory,policyLimits:validation.policyLimits,
            strategyLimits:validation.strategyLimits,strategyRsiLimits:validation.rsiBounds,configurationAccess:{editable:true},strategyConfiguration:{updateRequired:false}};
        }else{res.statusCode=404;res.end('{}');return;}
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));return;
      }
      if(req.url!='/__scanner.html')return next();
      const html=`<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
      import React from 'react';import{createRoot}from'react-dom/client';import{FuturesSettings}from'/src/components/settings.jsx';import{TradingProvider}from'/src/trading-context.jsx';import'/src/style.css';
      createRoot(document.getElementById('root')).render(React.createElement(TradingProvider,{onLogout:()=>{}},React.createElement('main',{className:'content'},React.createElement(FuturesSettings,{}))));</script></html>`;
      res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/__scanner.html',html));
    });}}],server:{host:'127.0.0.1',port:await availablePort(),strictPort:true}});
  try{
    await server.listen();const origin=server.resolvedUrls.local[0].replace(/\/$/,'');assert.ok(!origin.includes(':3003'));
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+root,origin+'/__scanner.html'],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(root,'/__scanner.html');socket=new(require('../../backend/node_modules/ws'))(target.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',b=>{const m=JSON.parse(b);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});await call('Runtime.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});assert.equal(r.exceptionDetails,undefined);return r.result.value;};
    const until=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await pause(50);}assert.fail(expression);};
    const select=async(name,value)=>{await evaluate(`(()=>{const e=document.querySelector('[name="${name}"]');e.value='${value}';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);};
    const number=async(name,value)=>{await evaluate(`(()=>{const e=document.querySelector('[name="${name}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'${value}');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);};
    await until('!!document.querySelector("[name=activeScope]")');
    await evaluate(`[...document.querySelectorAll('details')].find(e=>e.querySelector('summary')?.textContent.includes('Scanner')).open=true`);
    assert.equal(await evaluate('document.querySelector("[name=activeScope]").value'),'ALL_ELIGIBLE');
    assert.equal(await evaluate('!!document.querySelector("[name=watchN]")'),false);
    for(const width of [320,375,768,1366,1920]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(60);
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false,'overflow at '+width);
    }
    await select('activeScope','TOP_N');await until('!!document.querySelector("[name=watchN]")');
    await number('watchN',100);await select('wsDistribution','MANUAL');await until('!!document.querySelector("[name=wsConnections]")');await number('wsConnections',4);
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,1);assert.equal(saved.activeScope,'TOP_N');assert.equal(saved.watchN,100);assert.equal(saved.wsDistribution,'MANUAL');assert.equal(saved.wsConnections,4);
    assert.deepEqual(saved.strategyPolicies,factory.strategyPolicies);
    await call('Page.enable');
    const loaded=new Promise(resolve=>{const listener=b=>{const m=JSON.parse(b);if(m.method==='Page.loadEventFired'){socket.off('message',listener);resolve();}};socket.on('message',listener);});
    await call('Page.reload');await loaded;await until('document.querySelector("[name=watchN]")?.value==="100"');
    assert.equal(await evaluate('document.querySelector("[name=activeScope]").value'),'TOP_N');
    assert.equal(await evaluate('document.querySelector("[name=watchN]").value'),'100');
    await select('activeScope','ALL_ELIGIBLE');await select('wsDistribution','AUTOMATIC');
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,2);assert.equal(saved.activeScope,'ALL_ELIGIBLE');assert.equal(saved.wsDistribution,'AUTOMATIC');
    assert.deepEqual(saved.strategyPolicies,factory.strategyPolicies);assert.deepEqual(errors,[]);
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null&&browser)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-scanner-settings-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
