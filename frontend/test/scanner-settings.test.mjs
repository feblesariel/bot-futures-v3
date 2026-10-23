import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url);
require('../../backend/test/helpers');
const policy=require('../../backend/src/services/policy'),validation=require('../../backend/src/services/policy-validation');
const schemaSource=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
const {rootSections}=await import(`data:text/javascript;base64,${Buffer.from(schemaSource).toString('base64')}`);

test('Scanner groups align responsively and retain every field, validation and saved value',{timeout:45000},async t=>{
  const binary=await browserBinary();if(!binary){t.skip('Local browser unavailable');return;}
  const root=await mkdtemp(path.join(os.tmpdir(),'v3-scanner-settings-'));
  const factory={...policy.factoryPolicy(),allocatedCapital:1000},writes=[],errors=[];
  const initial={...structuredClone(factory),minQuoteVolume:9000000,maxSpreadPct:.09,maxFundingAbs:.001,scanMinutes:4,watchMinResidenceMinutes:12,symbolCooldownMinutes:22,opportunityTtlMinutes:6};
  let saved=structuredClone(initial),revision=1,browser,socket,call;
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
    const reload=async()=>{
      const loaded=new Promise(resolve=>{const listener=b=>{const m=JSON.parse(b);if(m.method==='Page.loadEventFired'){socket.off('message',listener);resolve();}};socket.on('message',listener);});
      await call('Page.reload');await loaded;await until('!!document.querySelector("[name=activeScope]")');
    };
    const select=async(name,value)=>{await evaluate(`(()=>{const e=document.querySelector('[name="${name}"]');e.value='${value}';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);};
    const number=async(name,value)=>{await evaluate(`(()=>{const e=document.querySelector('[name="${name}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'${value}');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);};
    const text=async(name,value)=>{await evaluate(`(()=>{const e=document.querySelector('[name="${name}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);};
    const responsive=async mode=>{
      for(const width of [320,375,430,768,769,1024,1366,1920]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await pause(60);
        const layout=await evaluate(`(()=>({overflow:document.documentElement.scrollWidth>innerWidth,groups:[...document.querySelectorAll('.scanner-group')].map(g=>({title:g.querySelector('h3').textContent,columns:getComputedStyle(g.querySelector('.scanner-grid')).gridTemplateColumns.split(' ').length,fields:[...g.querySelectorAll('.form-field')].map(f=>{const e=f.querySelector('.input-unit')||f.querySelector('input,select'),r=e.getBoundingClientRect();return {top:r.top,height:r.height,left:r.left,right:r.right,label:f.querySelector('label').getBoundingClientRect().top,linked:!!document.getElementById(f.querySelector('label').htmlFor),unitFits:!f.querySelector('.input-unit')||f.querySelector('input').getBoundingClientRect().right<=f.querySelector('.input-unit>span').getBoundingClientRect().left+1};})})),help:[...document.querySelectorAll('.scanner-settings .field-help p')].map(e=>e.textContent.length)}))()`);
        assert.equal(layout.overflow,false,mode+' overflow at '+width);
        assert.deepEqual(layout.groups.map(g=>g.title),['Alcance y WebSockets','Filtros de mercado','Funcionamiento del scanner','Listas de contratos']);
        assert.ok(layout.help.every(length=>length<=64));
        for(const group of layout.groups){
          assert.equal(group.columns,width<=768?1:2,group.title+' at '+width);
          for(const f of group.fields){assert.ok(Math.abs(f.height-42)<1);assert.ok(f.left>=0&&f.right<=width);assert.equal(f.linked,true);assert.equal(f.unitFits,true);}
          if(width>768)for(let i=0;i+1<group.fields.length;i+=2){assert.ok(Math.abs(group.fields[i].top-group.fields[i+1].top)<1,group.title+' control alignment');assert.ok(Math.abs(group.fields[i].label-group.fields[i+1].label)<1,group.title+' label alignment');}
        }
        if(process.env.V3_VISUAL_REVIEW_DIR&&[375,1366].includes(width)){
          const clip=await evaluate(`(()=>{const e=document.querySelector('.scanner-settings').closest('details');e.scrollIntoView({block:'start'});const r=e.getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
          const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
          await writeFile(path.join(process.env.V3_VISUAL_REVIEW_DIR,`scanner-${mode}-${width}.png`),Buffer.from(shot.data,'base64'));
        }
      }
    };
    await until('!!document.querySelector("[name=activeScope]")');
    await evaluate(`[...document.querySelectorAll('details')].find(e=>e.querySelector('summary')?.textContent.includes('Scanner')).open=true`);
    assert.equal(await evaluate('document.querySelector("[name=activeScope]").value'),'TOP_N');
    assert.equal(await evaluate('!!document.querySelector("[name=watchN]")'),true);
    assert.deepEqual(await evaluate('(()=>{const e=document.querySelector("[name=watchN]");return [e.value,e.readOnly,e.disabled,e.min,e.max];})()'),['30',false,false,'1','50']);
    await select('activeScope','ALL_ELIGIBLE');
    await until('document.querySelector("[name=watchN]").value==="50"');
    assert.deepEqual(await evaluate('(()=>{const e=document.querySelector("[name=watchN]");return [e.readOnly,e.disabled,getComputedStyle(e.closest(".input-unit")).opacity];})()'),[true,true,'0.6']);
    assert.equal(writes.length,0,'mode changes are local and immediate');
    await select('activeScope','TOP_N');
    await until('document.querySelector("[name=watchN]").value==="30"');
    assert.equal(await evaluate('document.querySelector("[name=watchN]").disabled'),false);
    assert.equal(await evaluate('document.querySelector("[name=minQuoteVolume]").value'),'9000000');
    assert.equal(await evaluate('document.querySelector("[name=maxFundingAbs]").value'),'0,1');
    await responsive('all');
    await select('activeScope','TOP_N');await until('!!document.querySelector("[name=watchN]")');
    for(const value of [0,51,1.5]){
      await number('watchN',value);assert.equal(await evaluate('document.querySelector("[name=watchN]").checkValidity()'),false);
    }
    for(const value of [1,50]){
      await number('watchN',value);assert.equal(await evaluate('document.querySelector("[name=watchN]").checkValidity()'),true);
    }
    await select('activeScope','ALL_ELIGIBLE');await select('activeScope','TOP_N');
    await until('document.querySelector("[name=watchN]").value==="50"');
    await number('watchN',40);assert.equal(await evaluate('!!document.querySelector("[name=wsDistribution],[name=wsConnections]")'),false);
    assert.deepEqual((await evaluate(`[...document.querySelectorAll('.scanner-settings input,.scanner-settings select')].map(e=>e.name)`)).sort(),[...rootSections.scanner,'whitelist','blacklist'].sort());
    for(const [name,bad,good]of [['watchN',51,40],['topN',2001,250],['minQuoteVolume',4999999,12000000],['maxSpreadPct',0,.08],['scanMinutes',0,3.5]]){
      await number(name,bad);assert.equal(await evaluate(`document.querySelector('[name="${name}"]').checkValidity()`),false,name+' invalid');
      await number(name,good);assert.equal(await evaluate(`document.querySelector('[name="${name}"]').checkValidity()`),true,name+' valid');
    }
    await number('maxFundingAbs','0,15');await number('watchMinResidenceMinutes',15);await number('symbolCooldownMinutes',25);await number('opportunityTtlMinutes',7);
    await text('whitelist',' btcusdt, ethusdt ');await text('blacklist',' dogeusdt ');
    await responsive('limited');
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,1);assert.equal(saved.activeScope,'TOP_N');assert.equal(saved.watchN,40);
    const expected={...initial,activeScope:'TOP_N',watchN:40,topN:250,minQuoteVolume:12000000,maxSpreadPct:.08,maxFundingAbs:.0015,scanMinutes:3.5,watchMinResidenceMinutes:15,symbolCooldownMinutes:25,opportunityTtlMinutes:7,whitelist:['BTCUSDT','ETHUSDT'],blacklist:['DOGEUSDT']};
    for(const key of [...rootSections.scanner,'whitelist','blacklist'])assert.deepEqual(saved[key],expected[key],key+' saved');
    assert.deepEqual(saved.strategyPolicies,factory.strategyPolicies);
    await call('Page.enable');
    await reload();await until('document.querySelector("[name=watchN]")?.value==="40"');
    assert.equal(await evaluate('document.querySelector("[name=activeScope]").value'),'TOP_N');
    assert.equal(await evaluate('document.querySelector("[name=watchN]").value'),'40');
    for(const [name,value]of Object.entries({topN:'250',minQuoteVolume:'12000000',maxSpreadPct:'0,08',maxFundingAbs:'0,15',scanMinutes:'3,5',watchMinResidenceMinutes:'15',symbolCooldownMinutes:'25',opportunityTtlMinutes:'7',whitelist:'BTCUSDT, ETHUSDT',blacklist:'DOGEUSDT'}))assert.equal(await evaluate(`document.querySelector('[name="${name}"]').value`),value,name+' reloaded');
    await select('activeScope','ALL_ELIGIBLE');
    await until('document.querySelector("[name=watchN]").value==="50"');
    await responsive('all');
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,2);assert.equal(saved.activeScope,'ALL_ELIGIBLE');
    assert.equal(saved.watchN,50);assert.equal(saved.topN,250);
    assert.equal(writes.at(-1).policy.watchN,50,'payload funds the actual ALL_ELIGIBLE capacity');
    await select('activeScope','TOP_N');await until('document.querySelector("[name=watchN]").value==="40"');
    assert.equal(await evaluate('document.querySelector("[name=watchN]").readOnly'),false,'Top N survives saving ALL in this form session');
    await select('activeScope','ALL_ELIGIBLE');
    await reload();await until('document.querySelector("[name=activeScope]")?.value==="ALL_ELIGIBLE"&&document.querySelector("[name=watchN]").value==="50"');
    assert.deepEqual(await evaluate('(()=>{const e=document.querySelector("[name=watchN]");return [e.readOnly,e.disabled];})()'),[true,true]);
    await select('activeScope','TOP_N');await until('document.querySelector("[name=watchN]").value==="30"');
    await number('watchN',10);await number('topN',20);await select('activeScope','ALL_ELIGIBLE');
    await until('document.querySelector("[name=watchN]").value==="50"');
    assert.equal(await evaluate('document.querySelector("[name=topN]").value'),'20','candidate configuration is not silently changed');
    assert.equal(await evaluate('document.querySelector("[name=topN]").min'),'50');
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);
    await until('!!document.querySelector(".error-state")');assert.equal(writes.length,2,'existing backend relation is enforced before PUT');
    await number('topN',250);await select('activeScope','TOP_N');
    await until('document.querySelector("[name=watchN]").value==="10"');
    await number('watchN',40);
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,3);assert.equal(saved.activeScope,'TOP_N');assert.equal(saved.watchN,40);
    await reload();await until('document.querySelector("[name=watchN]")?.value==="40"');
    assert.equal(await evaluate('document.querySelector("[name=activeScope]").value'),'TOP_N');
    assert.equal(await evaluate('document.querySelector("[name=watchN]").disabled'),false);
    saved={...saved,activeScope:'ALL_ELIGIBLE',watchN:17};revision++;
    await reload();await until('document.querySelector("[name=activeScope]")?.value==="ALL_ELIGIBLE"&&document.querySelector("[name=watchN]").value==="50"');
    assert.equal(writes.length,3,'loading legacy ALL does not persist implicitly');
    await select('activeScope','TOP_N');await until('document.querySelector("[name=watchN]").value==="17"');
    await select('activeScope','ALL_ELIGIBLE');
    await evaluate(`[...document.querySelectorAll('button')].find(e=>e.textContent==='Guardar cambios').click()`);await until('document.body.textContent.includes("guardada")');
    assert.equal(writes.length,4);assert.equal(saved.watchN,50);assert.equal(saved.activeScope,'ALL_ELIGIBLE');
    assert.deepEqual(saved.strategyPolicies,factory.strategyPolicies);assert.deepEqual(errors,[]);
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();
    if(browser?.exitCode==null&&browser)await Promise.race([new Promise(resolve=>browser.once('exit',resolve)),pause(5000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-scanner-settings-'));
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
});
