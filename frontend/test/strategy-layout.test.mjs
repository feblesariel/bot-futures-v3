import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {browserBinary,devtools,protocol,pause,availablePort} from '../test-support/browser.mjs';
const require=createRequire(import.meta.url),WebSocket=require('../../backend/node_modules/ws');
test('strategy margin, accordions, empty Opportunities, keyboard and isolated save at six widths',{timeout:90000},async()=>{
  require('../../backend/test/helpers'); // No productive config, DB or Binance transport.
  const policy=require('../../backend/src/services/policy'),validation=require('../../backend/src/services/policy-validation');
  const factory=policy.factoryPolicy(),root=await mkdtemp(path.join(os.tmpdir(),'v3-layout-'));
  let saved=structuredClone(factory),revision=1,editable=true,opportunityFilter='active',socket,browser,call;
  const writes=[],requests=[],errors=[],baseline=process.env.QA_LAYOUT_BASELINE==='1';
  const server=await createServer({root:path.resolve(import.meta.dirname,'..'),configFile:false,cacheDir:path.join(root,'cache'),
    plugins:[(await import('@vitejs/plugin-react')).default(),{name:'isolated-layout',configureServer(s){s.middlewares.use(async(req,res,next)=>{
      const url=new URL(req.url,'http://fixture');let value;
      if(url.pathname==='/__layout-test.html'){
        res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(url.pathname,'<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import{TradingProvider}from"/src/trading-context.jsx";import{FuturesSettings}from"/src/components/settings.jsx";import{FuturesOpportunities}from"/src/components/futures.jsx";import"/src/style.css";const View=location.search.includes("opportunities")?FuturesOpportunities:FuturesSettings;createRoot(document.getElementById("root")).render(React.createElement(TradingProvider,{onLogout:()=>{}},React.createElement("main",{className:"content"},React.createElement("div",{className:"workspace-data"},React.createElement(View,{connections:()=>{}})))));</script></html>'));return;
      }
      if(!url.pathname.startsWith('/api/'))return next();requests.push(url.pathname);
      if(url.pathname==='/api/overview')value={mode:'PAPER',state:editable?'STOPPED':'RUNNING',asOf:new Date().toISOString(),policy:saved};
      else if(url.pathname==='/api/config'){
        if(req.method==='PUT'){
          let body='';for await(const chunk of req)body+=chunk;const patch=JSON.parse(body);
          assert.ok(editable);require('../../backend/src/services/policy-context').validatePolicyPayload(patch,saved,'PAPER');
          const merged=policy.mergePolicy({...saved,...patch.policy});assert.deepEqual(validation.policyIssues(merged),[]);
          writes.push(patch);saved=merged;revision++;
        }
        value={mode:'PAPER',state:editable?'STOPPED':'RUNNING',settlementAsset:'USDT',revision,policy:saved,factoryPolicy:factory,
          configurationAccess:{editable,reason:editable?null:'Usá STOP para editar.'},policyLimits:validation.policyLimits,strategyLimits:validation.strategyLimits,
          strategyRsiLimits:validation.rsiBounds,strategyRunnerLimits:validation.runnerLimits,
          riskProfiles:require('../../backend/src/services/risk-profiles').presets,riskProfileLabels:require('../../backend/src/services/risk-profiles').labels};
      }else if(url.pathname==='/api/decision-opportunities/counts')value={active:0,executed:0,notExecuted:33};
      else if(url.pathname==='/api/decision-opportunities'){
        opportunityFilter=url.searchParams.get('status');value={rows:opportunityFilter==='notExecuted'?[{id:7,symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',score:null,status:'INVALIDATED',statusLabel:'Señal invalidada',humanReason:'R:R bruto insuficiente',detectedAt:new Date().toISOString()}]:[],pages:1,total:opportunityFilter==='notExecuted'?33:0};
      }else{res.statusCode=404;value={code:'UNEXPECTED_TEST_ENDPOINT'};}
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));
    });}}],server:{host:'127.0.0.1',port:await availablePort(),strictPort:true}});
  try{
    await server.listen();const origin=server.resolvedUrls.local[0].replace(/\/$/,'');assert.ok(!origin.includes(':3003'));
    const binary=await browserBinary();assert.ok(binary);
    browser=spawn(binary,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+root,origin+'/__layout-test.html'],{windowsHide:true,stdio:'ignore'});
    const target=await devtools(root,'/__layout-test.html');socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise(resolve=>socket.once('open',resolve));call=protocol(socket);
    socket.on('message',b=>{const m=JSON.parse(b);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});await call('Runtime.enable');await call('Page.enable');
    const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});assert.equal(r.exceptionDetails,undefined,expression);return r.result.value;};
    const until=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await pause(50);}assert.fail('UI pending '+expression);};
    const shot=async(name,selector)=>{
      if(!process.env.QA_SCREENSHOT_DIR)return;
      const clip=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=(${JSON.stringify(selector)}==='.strategy-list'?e.closest('.card'):e).getBoundingClientRect();return{x:Math.max(0,r.x+scrollX),y:Math.max(0,r.y+scrollY),width:r.width,height:Math.min(r.height,1100),scale:1};})()`);
      const png=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,name+'.png'),Buffer.from(png.data,'base64'));
    };
    await until('!!document.querySelector("[name=marginReservePct]")');
    for(const width of [320,375,430,768,1366,1920]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
      await evaluate('document.querySelectorAll(".strategy-list>details").forEach(d=>d.open=false)');await pause(80);
      const selector='.strategy-list';await shot((baseline?'before':'after')+'-strategies-closed-'+width,selector+'');
      assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'closed overflow '+width);
      if(!baseline){
        assert.equal(await evaluate('document.querySelector(".strategy-margin h3").textContent'),'Gestión del margen');
        assert.equal(await evaluate('document.querySelector(".strategy-margin").getBoundingClientRect().bottom<document.querySelector(".strategy-list").getBoundingClientRect().top'),true,'margin separates strategies');
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".strategy-margin input")].map(e=>e.value)'),['20','30']);
        assert.equal(await evaluate('document.querySelector("[name=regimeMinEfficiency]")===null'),true,'inactive legacy gate hidden');
        assert.equal(await evaluate('(()=>{const input=document.querySelector("[name=marginReservePct]"),label=document.querySelector("label[for=\\""+input.id+"\\"]");label.click();return document.activeElement===input;})()'),true,'label focuses nested numeric input');
        await evaluate('document.querySelector(".strategy-list summary").focus()');
        await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
        assert.equal(await evaluate('document.querySelector(".strategy-list>details").open'),true,'native Enter opens');
        await call('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});await call('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
        assert.equal(await evaluate('document.querySelector(".strategy-list>details").open'),false,'native Space closes');
        const point=await evaluate('(()=>{const s=document.querySelector(".strategy-list summary");s.scrollIntoView({block:"center"});const r=s.getBoundingClientRect();return{x:r.right-12,y:r.top+r.height/2};})()');
        await call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});await call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
        assert.equal(await evaluate('document.querySelector(".strategy-list>details").open'),true,'right edge of header toggles');
        await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        assert.equal(await evaluate('document.activeElement.tagName==="INPUT"'),true,'Tab reaches first strategy control');
      }
      await evaluate('document.querySelectorAll(".strategy-list>details").forEach(d=>d.open=true)');await shot((baseline?'before':'after')+'-strategies-open-'+width,'.strategy-list');
      if(!baseline){assert.equal(await evaluate('getComputedStyle(document.querySelector(".strategy-list .advanced-toggle")).transform'),'none','plus/minus never rotates');assert.equal(await evaluate('getComputedStyle(document.querySelector(".strategy-list .advanced-toggle"),"::after").content'),'"−"');}
      assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'open overflow '+width);
      assert.equal(await evaluate('[...document.querySelectorAll(".strategy-list input")].every(e=>{const r=e.getBoundingClientRect(),f=e.closest(".form-field").getBoundingClientRect();return r.left>=f.left-1&&r.right<=f.right+1;})'),true,'inputs inside fields '+width);
    }
    if(!baseline){
      await evaluate('document.querySelector(".save-bar button").click()');await until('!!document.querySelector(".saved-note")');
      assert.equal(writes.length,1);assert.deepEqual(writes[0].policy,{},'unchanged fields do not enter the patch');
      await evaluate('(()=>{const e=document.querySelector("[name=\\"strategyPolicies.TREND_PULLBACK.maxHoldingMinutes\\"]");e.focus();})()');
      await call('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await call('Input.insertText',{text:'46'});await evaluate('document.activeElement.blur()');await pause(80);
      await evaluate('document.querySelector(".save-bar button").click()');await until('document.querySelector("[name=\\"strategyPolicies.TREND_PULLBACK.maxHoldingMinutes\\"]").value==="46"');
      for(let i=0;i<100&&writes.length<2;i++)await pause(50);assert.equal(writes.length,2);assert.equal(saved.strategyPolicies.TREND_PULLBACK.maxHoldingMinutes,46);assert.equal(saved.marginReservePct,20);assert.equal(saved.positionMarginTargetPct,30);
      for(const key of require('../../backend/src/services/risk-profiles').controlledFields)assert.equal(saved[key],factory[key],'Risk unchanged '+key);
    }
    await call('Page.navigate',{url:origin+'/__layout-test.html?view=opportunities'});await until('!!document.querySelector(".opportunities-card .empty-state")');
    for(const width of [320,375,430,768,1366,1920]){
      await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(60);await shot((baseline?'before':'after')+'-opportunities-empty-'+width,'.opportunities-card');
      assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'empty opportunities overflow '+width);
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".opportunity-tab-count")].map(e=>e.textContent)'),['(0)','(0)','(33)']);
      if(!baseline){assert.ok(await evaluate('document.querySelector(".empty-state").textContent.includes("NO SETUP")'));assert.ok(await evaluate('document.querySelector(".empty-state").getBoundingClientRect().height<300'));}
    }
    if(!baseline){await evaluate('document.querySelector(".opportunity-empty-action").click()');await until('document.querySelectorAll("tbody tr").length===1');assert.equal(opportunityFilter,'notExecuted');assert.equal(await evaluate('document.querySelector(".opportunity-reason").textContent'),'R:R bruto insuficiente');}
    editable=false;await call('Page.navigate',{url:origin+'/__layout-test.html'});await until('!!document.querySelector("[name=marginReservePct]")');assert.equal(await evaluate('document.querySelector("[name=marginReservePct]").disabled'),true);assert.equal(await evaluate('document.querySelector(".save-bar button").disabled'),true);assert.equal(writes.length,baseline?0:2);
    assert.deepEqual(errors,[]);assert.ok(requests.every(p=>['/api/overview','/api/config','/api/decision-opportunities/counts','/api/decision-opportunities'].includes(p)));
  }finally{
    if(call)await call('Browser.close').catch(()=>{});socket?.close();await server.close();if(browser?.exitCode==null)await Promise.race([new Promise(r=>browser.once('exit',r)),pause(10000)]);
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('v3-layout-'));await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:500});
  }
});
