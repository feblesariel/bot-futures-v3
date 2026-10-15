import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createServer, transformWithEsbuild } from "vite";
import {
  browserBinary,
  devtools,
  protocol,
  pause,
  availablePort,
} from "../test-support/browser.mjs";
const require = createRequire(import.meta.url),
  WebSocket = require("../../backend/node_modules/ws");
const formatSource = await readFile(new URL('../src/format.js', import.meta.url), 'utf8');
const { money, signedMoney, signedNumber, measurementReturnPct, drawdownDisplayValue, dataTimestamp, pnlTone, date } = await import(`data:text/javascript;base64,${Buffer.from(formatSource).toString('base64')}`);
const errorsSource = await readFile(new URL('../src/errors.js', import.meta.url), 'utf8');
const { presentStartError } = await import(`data:text/javascript;base64,${Buffer.from(errorsSource).toString('base64')}`);
const settingsSource = await readFile(new URL('../src/settings-schema.js', import.meta.url), 'utf8');
const settingsSchema = await import(`data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`);
test(
  "navigation, market presentation, controls and responsive layouts",
  { timeout: 240000 },
  async () => {
    const binary = await browserBinary();
    assert.ok(binary, "Local Edge/Chromium required");
    // Backend projection helpers consume synthetic rows only. Keep this UI
    // suite independent of .env, Sequelize and the productive account.
    require("../../backend/test/helpers");
    const dir = await mkdtemp(path.join(os.tmpdir(), "v3-ui-")),
      errors = [],
      requests = [], opportunityRequests = [];
    const p = require("../../backend/src/services/policy").factoryPolicy();
    const strategyConfigWrites = [];
    const capitalBaseWrites=[];
    let startFailure = null, startDelay = 0;
    const modeWrites=[];
    const historicalRef=process.env.QA_HISTORICAL_LIVE_REF,virtualSources={};
    if(historicalRef){
      const show=file=>execFileSync('git',['show',historicalRef+':frontend/src/'+file],{cwd:path.resolve(import.meta.dirname,'../..'),encoding:'utf8'});
      virtualSources['virtual:historical-live-start.jsx']=show('components/engine-controls.jsx')
        .replace(/from (["'])\.\.\/errors\1/g,'from "virtual:historical-live-errors.js"')
        .replace(/from (["'])\.\.\/([^"']+)\1/g,'from "/src/$2"')
        .replace(/from (["'])\.\/ui\1/g,'from "/src/components/ui.jsx"');
      virtualSources['virtual:historical-live-errors.js']=show('errors.js');
      virtualSources['virtual:historical-live.css']=show('style.css');
      for(const file of ['api.js','components/design-system.jsx','components/ui.jsx','format.js','execution-safety.mjs','system-status.mjs']){
        const current=await readFile(new URL('../src/'+file,import.meta.url),'utf8');
        assert.equal(current.replace(/\r\n/g,'\n'),show(file).replace(/\r\n/g,'\n'),'unchanged historical LIVE helper '+file);
      }
    }
    let environmentContexts=null,modeSwitchFailure=null,holdNextOverview=null,heldOverview=null;
    let liveMaximum=null;
    let marketPresentationProbe=false;
    let configReadFailure=null, configurationPolicy=null;
    const startConfirmations = [];
    for(const [code,message] of [
      ['PRIVATE_VALIDATION_REQUIRED','validando la conexión'],
      ['LIVE_TRADING_GUARD','deshabilitado en el servidor'],
      ['-2015','credenciales o permisos'],
      ['LIVE_RECONCILIATION_REQUIRED','se está verificando'],
      ['MARKET_NOT_READY','datos de mercado'],
      ['UNKNOWN_TEST_CODE','No se pudo completar la operación'],
    ])assert.ok(presentStartError({code}).message.includes(message),code);
    assert.ok(presentStartError({code:'LIVE_PREFLIGHT_FAILED',details:{checks:[{code:'ALLOCATED_CAPITAL',ok:false}]}}).message.includes('autorización de capital'));
    const f = {
      mode: "PAPER",
      state: "STOPPED",
      configured: true,
      settlementAsset: "USDT",
      policy: { ...p, allocatedCapital: 1000 },
      capital: {
        unrealizedPnl:-12,netPnl:8,accumulatedPnl:0,availableCapital:990,
        botEquity: 1000,
        cashFreeCapital: 1000,
        reservedMargin: 0,
        openRisk: 0,
        accumulatedPnl: 0,
        dayNet: 0,
      },
      positions: [],
      finances: { selected: {} },
      scan: {
        counters: {
          universe: 600,
          eligible: 142,
          analyzed: 50,
          activeWatch: 10,
          opportunitiesInEvaluation: 2,
        },
      },
      market: { state: "NOT_INITIALIZED" },
      activity: [],
      system: {
        state: "OPERATIONAL",
        backend: "CONNECTED",
        database: "CONNECTED",
        credentials: {
          credentialsConfigured: false,
          credentialsState: "NOT_CONFIGURED",
        },
      },
    };
    let connectionsConfigured=false, binanceSaves=0, telegramSaves=0;
    let backendOffline = false;
    const reviewRequests=[],historyRequests=[];
    let historyEmpty=false,sessionAuthenticated=true,historyPresentationProbe=false,historyManualProbe=false;
    const at=new Date().toISOString();
    const position={tickSize:'0.01',id:1,symbol:'BTCUSDT',mode:'PAPER',settlementAsset:'USDT',strategy:'TREND_PULLBACK',side:'LONG',status:'OPEN_PROTECTED',managedByBot:true,entryPrice:60000,currentPrice:60300,markPrice:60300,quantity:.01,remainingQuantity:.01,notional:600,margin:200,leverage:3,initialRiskUsd:12,plannedRiskUsd:12,stopPrice:58800,currentStop:58800,targetPrice:62640,unrealizedPnl:3,currentR:.25,fees:.27,funding:0,netPnl:-.27,openedAt:at,policySnapshot:p,thesis:{initialExecution:{entryPrice:60000,quantity:.01,notional:600,margin:200,leverage:3,riskUsd:12},opportunity:{strategy:'TREND_PULLBACK',regime:'TREND_UP',regimeConfidence:72,score:74,expectedRR:2.2,reasons:['Corrección observada y recuperación de momentum con estructura intacta.']}}};
    position.exitState={stopUpdates:[{reason:'BREAK_EVEN',price:60050,at}]}; position.currentStop=60050;
    position.exitState.excursion={maxMfeR:1.26,maxMaeR:.31,source:'OBSERVED_PRICES'};
    position.mfe=15.12;position.mae=3.72;
    f.positions=[position];
    f.asOf=at; f.paperGeneration=1;
    f.scan.last=new Date(new Date(at).getTime()-300000).toISOString();
    f.system.publicRest={ok:true,at:new Date(new Date(at).getTime()-15000).toISOString()};
    Object.assign(f.capital,{initialEquity:1000,realizedCapital:999.73,realizedBotEquity:999.73,botEquity:1002.73,netPnl:-.27,unrealizedPnl:3,accumulatedPnl:2.73,feesAccumulated:.27,fundingAccumulated:0,closedPositionCount:1,cashFreeCapital:799.73,reservedMargin:200});
    f.capital.closedNetPnlToday = -.27;
    Object.assign(f.capital,{peakBotEquity:1012.73,currentDrawdownUsd:-10,currentDrawdownPct:-10/1012.73*100});
    f.finances.selected.realizedPnlToday = -.27;
    f.history={rows:[{...position,status:'CLOSED',closedAt:at,exitPrice:60300,netPnl:2.7,realizedR:.225,closeReason:'TAKE_PROFIT'}],total:21,pages:2};
    const op={id:7,symbol:'BTCUSDT',strategy:'TREND_PULLBACK',direction:'LONG',status:'EXECUTED',statusLabel:'Ejecutada',score:74,scoreMin:60,detectedAt:at,positionId:1,mode:'PAPER',settlementAsset:'USDT'};
    const opDetail={...op,tickSize:"0.01",participation:.83,conclusion:'Entrada ejecutada y protegida.',regime:{name:'TREND_UP',confidence:72},setupExplanation:position.thesis.opportunity.reasons,checklist:['regime','setup','structure','momentum','volume','confirmation','capital','spread'].map(key=>({key,label:key,state:'PASS'})),tradePlan:{entry:60000,stop:58800,target:62640,rewardRisk:2.2,quantity:.01,notional:600,margin:200,leverage:3,riskUsd:12,riskPct:.24},timeline:[{type:'OPPORTUNITY_CREATED',key:'detected',title:'Tesis detectada',at},{type:'CONFIRMATION_CONFIRMED',key:'confirmed',title:'Confirmación conseguida',at},{type:'OPPORTUNITY_EXECUTED',key:'entry',title:'Entrada ejecutada',at}],technical:{code:'EXECUTED'}};
    const known=new Set(['/api/binance','/api/telegram','/api/logout','/api/session','/api/overview','/api/config','/api/scanner','/api/decision-opportunities/counts','/api/decision-opportunities','/api/decision-opportunities/7','/api/positions/1','/api/positions/21','/api/positions/1/paper-review','/api/portfolio','/api/history','/api/engine/start','/api/engine/stop']);
    const server = await createServer({
      cacheDir:path.join(dir,'vite-cache'),
      root: path.resolve(import.meta.dirname, ".."),
      configFile: false,
      plugins: [
        (await import("@vitejs/plugin-react")).default(),
        {
          name: "fixture",
          resolveId(id){if(id in virtualSources)return '\0'+id;},
          async load(id){
            const source=virtualSources[id.replace(/^\0/,'')];
            if(source && id.endsWith('.jsx'))return (await transformWithEsbuild(source,'historical-live-start.jsx',{loader:'jsx',jsx:'transform'})).code;
            return source;
          },
          configureServer(s) {
            s.middlewares.use(async (req, res, next) => {
              const u = new URL(req.url, "http://local");
              if (u.pathname.startsWith("/api/")) {
                requests.push(u.pathname);
                if(u.pathname==='/api/session'&&!sessionAuthenticated){res.statusCode=401;res.end('{}');return;}
                if (u.pathname === '/api/overview' && backendOffline) { req.socket.destroy(); return; }
                if(u.pathname==='/api/overview' && holdNextOverview){
                  const snapshot=JSON.stringify({...f,at:new Date().toISOString()});
                  heldOverview=()=>{res.setHeader('Content-Type','application/json');res.end(snapshot);};
                  const ready=holdNextOverview;holdNextOverview=null;ready();return;
                }
                if (u.pathname === '/api/config' && req.method==='GET' && configReadFailure) {
                  res.statusCode=503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(configReadFailure));return;
                }
                if(!known.has(u.pathname)){res.statusCode=404;res.end('{}');return;}
                let value = { rows: [], total: 0, pages: 1 };
                if(u.pathname==='/api/positions/1/paper-review'){
                  let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);reviewRequests.push(request);await pause(250);
                  assert.equal(request.expectedRecoveryAt,position.exitState.recovery.at);
                  position.exitState.recovery={...position.exitState.recovery,status:request.action==='CLOSE'?'CLOSED':'RESUMED'};
                  if(request.action==='CLOSE')position.status='CLOSED';value={success:true};
                }
                if(['/api/binance','/api/telegram'].includes(u.pathname)) {
                  for await (const chunk of req) { /* Consume only synthetic test credentials. */ }
                  await pause(600);
                  if(u.pathname==='/api/binance' && ++binanceSaves===1){res.statusCode=400;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:'INVALID_INPUT'}));return;}
                  if(u.pathname==='/api/telegram')telegramSaves++;
                  connectionsConfigured=true;value={ok:true};
                }
                if(['/api/positions/1','/api/positions/21'].includes(u.pathname)) {
                  value={...position,asOf:f.asOf,paperRecoveryLevels:require('../../backend/src/services/paper-recovery').recoveryLevels(position),...require('../../backend/src/services/position-history').projectPositionHistory(position,position.Orders||[],position.Fills||[],[])};
                  const be=value.managementTimeline.find(e=>e.type==='BREAK_EVEN_ACTIVATED');
                  value.managementTimeline.push({...be}); // Duplicate identity tests frontend defense.
                  if(u.pathname.endsWith('/21'))value={...value,id:21,status:'CLOSED',closedAt:at,exitPrice:60300,netPnl:2.7,realizedR:.225,closeReason:'TAKE_PROFIT'};
                  if(historyManualProbe)value={...value,closeReason:'MANUAL_BINANCE_CLOSE',closeOrigin:'BINANCE_EXTERNAL'};
                }
                if(u.pathname === '/api/decision-opportunities') {
                  opportunityRequests.push(Object.fromEntries(u.searchParams));
                  value={rows:[{...op,status:({active:'WATCHING',executed:'EXECUTED',notExecuted:'COOLDOWN'})[u.searchParams.get('status')]}],total:1,pages:1};
                }
                if(u.pathname === '/api/decision-opportunities/7') value=opDetail;
                if(u.pathname === '/api/history') {
                  const query=Object.fromEntries(u.searchParams);historyRequests.push(query);
                  let rows=historyEmpty?[]:Array.from({length:21},(_,i)=>({...position,id:i+1,status:'CLOSED',closedAt:at,exitPrice:60300,netPnl:2.7,realizedR:.225,closeReason:'TAKE_PROFIT',symbol:i===20?'ETHUSDT':'BTCUSDT'}));
                  if(historyPresentationProbe)rows=rows.map((row,i)=>{
                    const reasons=['TAKE_PROFIT','STOP_LOSS','BREAK_EVEN','MANUAL','TRAILING_STOP','TIME_STOP','SAFETY_CLOSE_STOP_REPLACE','MANUAL_BINANCE_CLOSE'];
                    const net=[6,-6,.02,-.1,1,0,-1,.1][i%8];
                    return {...row,side:i%2?'SHORT':'LONG',remainingQuantity:0,netPnl:net,grossPnl:net+.27,realizedR:net/12,
                      closeReason:reasons[i%8],pnlPct:999,
                      ...(i===2?{leverage:1,margin:600,thesis:{...row.thesis,initialExecution:{...row.thesis.initialExecution,leverage:1,margin:600}}}:{}),
                      ...(i===8?{mode:'LIVE',thesis:undefined}:{}),...(i===9?{netPnl:null,grossPnl:null,realizedR:null}:{})};
                  });
                  rows=rows.map(row=>({...row,...require('../../backend/src/services/position-history').projectPositionHistory(row)}));
                  for(const [key,field]of [['symbol','symbol'],['strategy','strategy'],['direction','side'],['closeReason','closeReason']])if(query[key])rows=rows.filter(p=>key==='symbol'?p.symbol.includes(query[key]):p[field]===query[key]);
                  if(query.from)rows=rows.filter(p=>p.closedAt.slice(0,10)>=query.from);if(query.to)rows=rows.filter(p=>p.closedAt.slice(0,10)<=query.to);
                  const total=rows.length,page=Number(query.page||1),pageSize=Number(query.pageSize||20);
                  const summary={total,wins:rows.filter(p=>p.netPnl!=null&&Number(p.netPnl)>0).length,losses:rows.filter(p=>p.netPnl!=null&&Number(p.netPnl)<0).length,breakeven:rows.filter(p=>p.netPnl!=null&&Number(p.netPnl)===0).length,unclassified:rows.filter(p=>p.netPnl==null).length};
                  summary.winRate=summary.wins+summary.losses?summary.wins/(summary.wins+summary.losses)*100:null;
                  value={rows:rows.slice((page-1)*pageSize,page*pageSize),total,summary,page,pageSize,pages:Math.max(1,Math.ceil(total/pageSize)),asOf:f.asOf,filterOptions:{strategies:['TREND_PULLBACK'],closeReasons:['TAKE_PROFIT']}};
                }
                if(u.pathname === '/api/portfolio') value={costs:{fees:99,funding:7,pending:0},statistics:[{key:'strategy:TREND_PULLBACK',count:8,eligibleForAdjustment:false,netPnl:2.7},{key:'strategy:BREAKOUT',count:100,eligibleForAdjustment:true,netPnl:8,winRate:52,profitFactor:1.2,expectancyR:.08,averageWinner:4,averageLoser:-3}]};
                if (u.pathname === "/api/session") value = {ok:true};
                if (u.pathname === "/api/overview")
                  value = { ...f, at: new Date().toISOString() };
                if (u.pathname === '/api/config' && req.method === 'PUT') {
                  let body='';for await(const chunk of req)body+=chunk;
                  const patch=JSON.parse(body);
                  if(patch.mode && environmentContexts){
                    modeWrites.push(patch);
                    if(modeSwitchFailure){res.statusCode=409;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(modeSwitchFailure));return;}
                    Object.assign(f,{mode:patch.mode,policy:environmentContexts[patch.mode].policy,capital:environmentContexts[patch.mode].capital,state:'STOPPED',asOf:new Date().toISOString()});
                  }
                  capitalBaseWrites.push(patch);
                  if(patch.resetInitialBalance===true)Object.assign(f.capital,{accountingGeneration:2,initialEquity:patch.policy?.allocatedCapital ?? f.policy.allocatedCapital,netPnl:0,accumulatedPnl:0,feesAccumulated:0,fundingAccumulated:0,closedNetPnlToday:0,peakBotEquity:patch.policy?.allocatedCapital ?? f.policy.allocatedCapital,currentDrawdownUsd:0,currentDrawdownPct:0});
                  if(patch.policy?.strategyPolicies){
                    strategyConfigWrites.push(patch);
                  }
                  if(patch.policy){
                    require('../../backend/src/services/policy-context').validatePolicyPayload(patch,f.policy,f.mode);
                    f.policy=require('../../backend/src/services/policy').mergePolicy({...f.policy,...patch.policy});
                  }
                }
                if (u.pathname === "/api/config")
                  value = {
                    binance:connectionsConfigured?{credentialsConfigured:true,status:'CONNECTED',apiKeyMasked:'••••TEST',lastVerifiedAt:at,verification:{canTrade:true,positionMode:'ONE_WAY',assets:['USDT']}}:{credentialsConfigured:false},
                    telegram:connectionsConfigured?{credentialsConfigured:true,enabled:true,chatIdMasked:'••••1234',lastVerifiedAt:at}:{credentialsConfigured:false},
                    policyLimits:require("../../backend/src/services/policy-validation").policyLimits,
                    strategyLimits:require("../../backend/src/services/policy-validation").strategyLimits,
                    strategyRsiLimits:require("../../backend/src/services/policy-validation").rsiBounds,
                    strategyRunnerLimits:require("../../backend/src/services/policy-validation").runnerLimits,
                    mode: f.mode,
                    state: f.state,
                    configurationAccess: { editable: f.state === 'STOPPED', reason: f.state === 'STOPPED' ? null : 'Usá STOP para editar.' },
                    resetInitialBalanceSupported:true,
                    capitalBaseAccess:{eligible:f.mode==='LIVE' && ['STOPPED','PAUSED'].includes(f.state) && !f.positions.length,
                      reason:f.positions.length?`Hay ${f.positions.length} posiciones propias abiertas. Cerrá las posiciones antes de resetear.`:f.state==='PAUSED'?'Las entradas están pausadas. Podés iniciar una nueva medición.':null},
                    revision:1,
                    capitalAvailability:liveMaximum,
                    settlementAsset: "USDT",
                    policy: configurationPolicy || f.policy,
                    factoryPolicy: p,
                    liveAvailable: false,
                    riskProfiles:
                      require("../../backend/src/services/risk-profiles")
                        .presets,
                    riskProfileLabels:
                      require("../../backend/src/services/risk-profiles")
                        .labels,
                  };
                if (u.pathname === "/api/scanner")
                  value = {
                    counters: f.scan.counters,
                    last: f.scan.last,
                    regimes: { BTCUSDT: { name: "TREND_UP" } },
                    rows: [
                      {
                        symbol: "BTCUSDT",
                        eligible: true,
                        quoteVolume: 100000000,
                        spreadPct: 0.02,
                        funding: 0.0001,
                        score: 65.5,
                        confidence: 45.6539281,
                        activeWatch: true,
                      },
                    ],
                  };
                if (u.pathname === '/api/scanner' && marketPresentationProbe) {
                  const base=value.rows[0];
                  value.rows=[{...base,confidence:69.01,score:84.42,quoteVolume:67720000},
                    {...base,symbol:'ETHUSDT',activeWatch:false,confidence:7.42,score:5.03,quoteVolume:6120000000},
                    {...base,symbol:'SOLUSDT',confidence:98.84,score:99.96},
                    {...base,symbol:'LTCUSDT',activeWatch:false,confidence:null,score:null}];
                  value.analyzed=[{symbol:'BTCUSDT'},{symbol:'ETHUSDT'},{symbol:'SOLUSDT'}];
                  value.regimes={...value.regimes,ETHUSDT:{name:'RANGE'},SOLUSDT:{name:'TREND_DOWN'},
                    LTCUSDT:{name:'UNCERTAIN',volatility:'HIGH_VOLATILITY'}};
                }
                if (u.pathname === "/api/decision-opportunities/counts")
                  value = { active: 2, executed: 14, notExecuted: 38, funnel:{stages:{detected:54,watching:40,confirmed:26,scorePass:23,strategyViabilityPass:22,riskPass:20,economicsPass:17,executionPass:16,executed:14},terminalCauses:{regime:10,score:8,structure:6,ttl:8,economics:4,risk:2},affectedByCause:{momentum:11,score:8},activeBlockers:{score:1}} };
                if (u.pathname === "/api/engine/start") {
                  let body='';for await(const chunk of req)body+=chunk;
                  startConfirmations.push(JSON.parse(body));
                  const failure=startFailure;
                  if(startDelay)await pause(startDelay);
                  if(failure){res.statusCode=409;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(typeof failure==='string' ? {code:failure,message:'Synthetic start validation failure'} : failure));return;}
                  f.state = "RUNNING";
                  value = { state: f.state };
                }
                if (u.pathname === "/api/engine/stop") {
                  f.state = "STOPPED";
                  value = { state: f.state };
                }
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(value));
                return;
              }
              if(historicalRef && ['/__live-historical.html','/__live-current.html'].includes(u.pathname)){
                const historical=u.pathname.includes('historical'),component=historical?'virtual:historical-live-start.jsx':'/src/components/engine-controls.jsx',css=historical?'virtual:historical-live.css':'/src/style.css';
                res.setHeader('Content-Type','text/html');
                res.end(await s.transformIndexHtml(u.pathname,'<html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from"react";import{createRoot}from"react-dom/client";import{TradingProvider,useTrading}from"/src/trading-context.jsx";import{EngineControls}from"'+component+'";import"'+css+'";function LoadedStart(){return useTrading().data?React.createElement("div",{className:"engine-card"},React.createElement(EngineControls,{compact:true})):null;}createRoot(document.getElementById("root")).render(React.createElement(TradingProvider,{onLogout:()=>{}},React.createElement(LoadedStart)));</script></html>'));
                return;
              }
              if (
                !u.searchParams.has("html-proxy") &&
                (!u.pathname.includes(".") ||
                  u.pathname === "/__product-test.html")
              ) {
                if (
                  u.pathname.startsWith("/@") ||
                  u.pathname.startsWith("/node_modules")
                )
                  return next();
                res.setHeader("Content-Type", "text/html");
                res.end(
                  await s.transformIndexHtml(
                    u.pathname,
                    '<html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import App from"/src/App.jsx";import"/src/style.css";createRoot(document.getElementById("root")).render(React.createElement(App));</script></html>',
                  ),
                );
                return;
              }
              next();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: await availablePort(),
        hmr: false,
        ws: false,
      },
      optimizeDeps: { include: ["react", "react-dom/client", "axios"] },
      appType: "custom",
    });
    let browser, socket, call;
    try {
      await server.listen();
      const origin = "http://127.0.0.1:" + server.httpServer.address().port;
      browser = spawn(
        binary,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--remote-debugging-port=0",
          "--user-data-dir=" + dir,
          origin + "/__product-test.html",
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      const page = await devtools(dir);
      socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r) => socket.once("open", r));
      call = protocol(socket);
      socket.on("message", (b) => {
        const m = JSON.parse(b);
        if (m.method === "Runtime.exceptionThrown")
          errors.push(
            m.params.exceptionDetails.exception?.description ||
              m.params.exceptionDetails.text,
          );
      });
      await call("Runtime.enable");
      await call("Page.enable");
      const evaluate = async (expression) => {
        const r = await call("Runtime.evaluate", {
          expression,
          returnByValue: true,
        });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      };
      const until = async (expression) => {
        for (let i = 0; i < 150; i++) {
          if (await evaluate(expression)) return;
          await pause(50);
        }
        throw Error(
          "UI pending " +
            expression +
            " " +
            errors.join("|") +
            " " +
            (await evaluate("document.body.innerText.slice(0,1200)")),
        );
      };
      // One visual base for both modes; values and LIVE confirmation stay independent.
      async function modalScreenshot(name){
        if(process.env.QA_START_MODALS!=='1')return;
        const shot=await call('Page.captureScreenshot',{format:'png'}),file=path.join(dir,name+'.png');
        await writeFile(file,Buffer.from(shot.data,'base64'));console.log('MODAL_QA_IMAGE '+file);
      }
      // Opt-in forensic comparison loads the actual Git component/CSS in memory.
      // It never changes a checkout or submits an engine request.
      if(historicalRef){
        const startsBeforeHistory=requests.filter(x=>x==='/api/engine/start').length;
        const keys=['mode','state','policy','capital','asOf','systemHealth','degradedReason','startup','activeIncident','currentSafety','reconciliation','engineTransition'];
        const saved=Object.fromEntries(keys.map(key=>[key,f[key]]));
        const cases=[null,'MANAGED_POSITION_OPEN','CONTEXT_BUSY','LIVE_CONFIRMATION_REQUIRED','ENVIRONMENT_CHANGE_ONLY','ENVIRONMENT_MISMATCH','LIVE_ACCOUNT_UNAVAILABLE'];
        for(const [width,height] of [[1440,900],[1024,768],[390,844]])for(const code of cases){
          Object.assign(f,{mode:'LIVE',state:code?'DEGRADED':'STOPPED',policy:{...p,allocatedCapital:98},capital:null,
            asOf:new Date().toISOString(),systemHealth:code?'DEGRADED':'HEALTHY',degradedReason:code?'START_FAILED':null,
            startup:code?{lastError:{code,message:'Synthetic start evidence'}}:null,
            activeIncident:code?{code:'START_FAILED',component:'START',state:'ACTIVE'}:null,
            currentSafety:{state:'CONFIRMED'},reconciliation:null,engineTransition:null});
          const snapshots={};
          for(const variant of ['historical','current']){
            await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
            await call('Page.navigate',{url:origin+'/__live-'+variant+'.html'});
            await until('!!document.querySelector(".engine-operation button")');
            await evaluate('[...document.querySelectorAll(".engine-operation button")].find(b=>b.textContent.trim()==="PLAY").click()');
            await until('!!document.querySelector("[role=dialog]")');
            snapshots[variant]=[];
            for(const accepted of [false,true]){
              if(accepted)await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
              snapshots[variant].push(await evaluate(`(()=>{
                const d=document.querySelector('[role=dialog]'),copy=d.cloneNode(true);
                copy.removeAttribute('aria-labelledby');copy.querySelector('h2').removeAttribute('id');
                const elements=[d,...d.querySelectorAll('*')];
                return {html:copy.outerHTML,styles:elements.map(e=>{const s=getComputedStyle(e);return Object.fromEntries([...s].map(key=>[key,s.getPropertyValue(key)]));}),
                  boxes:elements.map(e=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height};}),
                  controls:[...d.querySelectorAll('input,button')].map(e=>({disabled:e.disabled,checked:e.checked}))};
              })()`));
            }
            if(!code && [1440,390].includes(width))await modalScreenshot('historical-comparison-'+variant+'-'+width);
            await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
          }
          assert.deepEqual(snapshots.current,snapshots.historical,'LIVE matches Git '+historicalRef+' DOM, every computed style, geometry and acknowledgement: '+width+' '+(code||'normal'));
        }
        for(const key of keys){if(saved[key]===undefined)delete f[key];else f[key]=saved[key];}
        assert.equal(requests.filter(x=>x==='/api/engine/start').length,startsBeforeHistory,'historical comparison never submits PLAY');
        console.log('HISTORICAL_LIVE_MATCH '+historicalRef+' 21 cases, unchecked/accepted, exact DOM/styles/geometry');
      }
      async function checkTimestamps(context) {
        const timestamps = await evaluate(`([...document.querySelectorAll('.data-timestamp,.event-timestamp')].map(e=>{
          const style=getComputedStyle(e), localTime=e.dateTime?new Intl.DateTimeFormat('es-AR',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(e.dateTime)):null;
          return {kind:e.className,text:e.textContent,dateTime:e.dateTime,size:style.fontSize,weight:style.fontWeight,lineHeight:style.lineHeight,color:style.color,expectedColor:getComputedStyle(document.documentElement).getPropertyValue('--muted').trim(),localTime};
        }))`);
        for(const item of timestamps) {
          const compact=item.kind.includes('data-timestamp-compact');
          assert.equal(item.size,compact?'10px':'12px',context+' timestamp size');
          assert.equal(item.weight,'400',context+' timestamp weight');
          assert.equal(item.lineHeight,compact?'15px':'18px',context+' timestamp line height');
          if(item.kind.includes('data-timestamp'))assert.equal(item.text,compact?item.localTime:'Actualizado '+item.localTime,context+' exact local freshness time');
          if(!item.dateTime)assert.ok(item.text.includes('Sin registro'),context+' absent event has no invented date');
        }
        assert.ok(new Set(timestamps.filter(item=>!item.kind.includes('event-timestamp-stacked')).map(item=>item.color)).size<=1,context+' metadata colors match');
      }
      async function checkDetailSeparators(context) {
          const borders=await evaluate(`(()=>{
            const modal=document.querySelector('.position-detail,.opportunity-detail'),body=modal.querySelector('.modal-body');
            const visibleBorder=(element,side)=>{
              if(!element)return 0;
              const style=getComputedStyle(element),color=style['border'+side+'Color'];
              return style['border'+side+'Style']==='none'||color==='transparent'||/rgba\\([^)]*,\\s*0\\)$/.test(color)?0:parseFloat(style['border'+side+'Width']);
            };
            const timeline=body.querySelector('.position-timeline'),items=[...timeline.children],last=items.at(-1),section=timeline.closest('.position-section');
            return {
              innerDividers:items.slice(0,-1).map(item=>visibleBorder(item,'Bottom')),
              timelineEnd:visibleBorder(last,'Bottom')+visibleBorder(timeline,'Bottom')+visibleBorder(section,'Bottom')+visibleBorder(section.nextElementSibling,'Top'),
              technicalSections:body.querySelectorAll('.technical,pre').length,
              footer:visibleBorder(body,'Bottom')+visibleBorder(body.lastElementChild,'Bottom')+visibleBorder(modal.querySelector('.modal-footer'),'Top'),
              hasFooter:!!modal.querySelector('.modal-footer'),
              timelineHasNext:!!section.nextElementSibling,
              lastContent:body.lastElementChild.className,
              rowPadding:getComputedStyle(last).padding,
              scroll:getComputedStyle(body).overflowY,
            };
          })()`);
          assert.ok(borders.innerDividers.length>0,context+' multiple timeline events');
          assert.ok(borders.innerDividers.every(width=>width===1),context+' dividers between events remain');
          assert.equal(borders.timelineEnd,borders.timelineHasNext?1:0,context+' no orphan divider after evolution');
          assert.equal(borders.technicalSections,0,context+' technical evidence sections removed');
          assert.ok(/entry-explanation|opportunity-evolution/.test(borders.lastContent),context+' final useful content has no empty evidence wrapper');
          assert.equal(borders.footer,borders.hasFooter?1:0,context+' footer owns its divider');
          assert.equal(borders.rowPadding,'14px 0px',context+' timeline padding unchanged');
          assert.equal(borders.scroll,'auto',context+' body still scrolls');
      }
      async function checkHistoryFilters(width,count) {
        assert.equal(await evaluate('document.querySelector(".history-filters button")===null'),true,'filters have no clear button or replacement');
        const layout=await evaluate(`(()=>{const form=document.querySelector('.history-filters'),controls=[...form.querySelectorAll(':scope>label')].map(e=>e.querySelector('input,select')),rects=controls.map(e=>e.getBoundingClientRect());return {count:controls.length,rows:new Set(rects.map(r=>Math.round(r.top))).size,columns:new Set(rects.map(r=>Math.round(r.left))).size,heights:new Set(rects.map(r=>r.height)).size,minimumWidth:Math.min(...rects.map(r=>r.width)),fits:form.scrollWidth<=form.clientWidth+2};})()`);
        assert.equal(layout.count,count);assert.equal(layout.fits,true,'filters fit without horizontal overflow '+width);assert.equal(layout.heights,1);
        if(width>=1440){assert.equal(layout.rows,1,'all filters share one desktop row');assert.ok(layout.minimumWidth>=130,'comfortable desktop input width');}
        if(width===1280)assert.equal(layout.rows,2,'tablet filters use two rows');
        if(width===390){assert.equal(layout.columns,1);assert.equal(layout.rows,count,'mobile filters stack');}
      }
      async function checkOpportunityFlow(width) {
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".opportunity-flow-stages>div")].map(e=>[e.dataset.stage,e.querySelector("dt").textContent,Number(e.querySelector("dd").textContent)])'),[
          ['detected','Detectadas',54],['confirmed','Confirmadas',26],['scorePass','Score',23],['strategyViabilityPass','Viables',22],
          ['riskPass','Risk',20],['economicsPass','Economics',17],['executionPass','Ejecución',16],['executed','Ejecutadas',14],
        ],'all funnel milestones preserve API counts and order');
        assert.equal(await evaluate('document.querySelector(".opportunity-flow-watching strong").textContent'),'40','watching remains available outside the main milestones');
        assert.equal(await evaluate('document.querySelector(".opportunity-flow .metric")'),null,'milestones use one compact card without nested metric cards');
        const geometry=await evaluate(`(()=>{
          const flow=document.querySelector('.opportunity-flow'),grid=flow.querySelector('.opportunity-flow-stages'),tabs=document.querySelector('.opportunities-card .segmented');
          return{columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,height:flow.getBoundingClientRect().height,
            gridFits:grid.scrollWidth<=grid.clientWidth,tabsFit:tabs.scrollWidth<=tabs.clientWidth,
            labelsFit:[...grid.querySelectorAll('dt')].every(e=>e.scrollWidth<=e.clientWidth),
            stageBounds:[...grid.children].map(e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,right:r.right,bottom:r.bottom};})};
        })()`);
        assert.equal(geometry.columns,width<=360?2:width<=1100?4:8,'responsive milestone grid '+width);
        assert.equal(geometry.gridFits,true,'funnel fits '+width);
        assert.equal(geometry.tabsFit,true,'all tracking tabs fit '+width);
        assert.equal(geometry.labelsFit,true,'milestone labels fit '+width);
        assert.ok(geometry.height<(width<=360?420:width<=1100?290:210),'compact closed funnel height '+width);
        for(const [i,a] of geometry.stageBounds.entries())for(const b of geometry.stageBounds.slice(i+1))assert.ok(Math.min(a.right,b.right)<=Math.max(a.x,b.x)+1||Math.min(a.bottom,b.bottom)<=Math.max(a.y,b.y)+1,'milestones never overlap '+width);
        assert.equal(await evaluate('document.querySelector(".opportunity-flow-reasons").open'),false,'discard details start collapsed');
        assert.equal(await evaluate('document.querySelector(".opportunity-flow-reasons").innerText.includes("Régimen")'),false,'causes do not occupy the collapsed layout');
        await evaluate('document.querySelector(".opportunity-flow-reasons summary").click()');
        assert.equal(await evaluate('document.querySelector(".opportunity-flow-reasons").open'),true);
        assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-causes=terminal] dl>div")].map(e=>[e.querySelector("dt").textContent,Number(e.querySelector("dd").textContent)])'),[
          ['Régimen',10],['Score',8],['TTL',8],['Estructura',6],['Economics',4],['Risk',2],
        ],'all final causes remain available, largest first');
        assert.deepEqual(await evaluate('[...document.querySelectorAll("[data-causes=affected] dl>div")].map(e=>[e.querySelector("dt").textContent,Number(e.querySelector("dd").textContent)])'),[['Momentum',11],['Score',8]],'nonterminal causes preserve their independent counts');
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'expanded causes fit '+width);
        await evaluate('document.querySelector(".opportunity-flow-reasons summary").focus()');
        assert.equal(await evaluate('document.activeElement===document.querySelector(".opportunity-flow-reasons summary")'),true,'discard summary receives keyboard focus');
        await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
        await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
        await until('!document.querySelector(".opportunity-flow-reasons").open');
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".opportunities-card th")].map(e=>e.textContent)'),['Contrato / estrategia','Dirección','Calidad','Estado','Detectada','Detalle']);
        assert.equal(await evaluate('document.querySelector(".opportunities-card [aria-pressed=true]").textContent.trim()'),'Activas (2)');
      }
      async function checkPageFlow(route, width) {
        await checkTimestamps(route+' '+width);
        const flow = await evaluate(`(() => {
          const root = document.querySelector('.workspace-data'), page = document.querySelector('.content');
          const gap = parseFloat(getComputedStyle(page).rowGap);
          const children = [...root.children].filter(e => e.getBoundingClientRect().height > 0 && !['fixed','absolute'].includes(getComputedStyle(e).position));
          const bounds = e => { const r = e.getBoundingClientRect(); return { top:r.top, bottom:r.bottom, left:r.left, right:r.right }; };
          const sections = children.map(e => ({ label:e.querySelector('h1,h2,summary')?.textContent || e.className, ...bounds(e), mt:parseFloat(getComputedStyle(e).marginTop)||0, mb:parseFloat(getComputedStyle(e).marginBottom)||0 }));
          const spacing = sections.slice(1).map((row,i) => ({ before:sections[i].label, after:row.label, actual:row.top-sections[i].bottom, expected:gap+sections[i].mb+row.mt }));
          const overlaps = [...root.querySelectorAll('.bottom-grid,.connections-grid,.metrics,.financial-overview,.financial-operating-stats,.financial-results,.financial-footer,.financial-secondary,.strategy-list,.advanced-body')].flatMap(grid => {
            const rows=[...grid.children].filter(e=>e.getBoundingClientRect().height>0).map(bounds), result=[];
            rows.forEach((a,i)=>rows.slice(i+1).forEach(b=>{ if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1) result.push(grid.className); }));
            return result;
          });
          const escapedBadges = [...root.querySelectorAll('.data-metadata .badge')].filter(e => { const a=bounds(e),b=bounds(e.closest('.card-heading-row'));return a.top<b.top-1||a.bottom>b.bottom+1||a.left<b.left-1||a.right>b.right+1; }).length;
          return { spacing, overlaps, escapedBadges };
        })()`);
        if (process.env.QA_SCREENSHOT_DIR && [1920,1440,390].includes(width)) {
          const shot = await call('Page.captureScreenshot', { format:'png', captureBeyondViewport:true });
          await writeFile(path.join(process.env.QA_SCREENSHOT_DIR, 'flow-'+(route.replaceAll('/','-')||'home')+'-'+width+'.png'), Buffer.from(shot.data,'base64'));
        }
        for (const row of flow.spacing) assert.ok(Math.abs(row.actual-row.expected)<1, `${route} ${width}: ${row.before} → ${row.after}: gap ${row.actual}, expected ${row.expected}`);
        assert.deepEqual(flow.overlaps, [], route+' overlapping grid/accordion children '+width);
        assert.equal(flow.escapedBadges, 0, route+' badges outside section '+width);
        // Visit the complete document, including expanded configuration and the
        // lower dashboard; horizontal overflow is checked throughout the scroll.
        const height = await evaluate('document.documentElement.scrollHeight');
        for (let top=0; top<height; top+=850) {
          await evaluate(`window.scrollTo(0,${top})`); await pause(20);
          assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'), true, route+' scrolled overflow '+width+' at '+top);
        }
        await evaluate('window.scrollTo(0,0)');
      }
      async function checkConnectionModals(width, configured=false) {
        await checkTimestamps('connections '+width);
        const connectionTimes=await evaluate('[...document.querySelectorAll(".connection-card .data-timestamp")].map(e=>({text:e.textContent,dateTime:e.dateTime,title:e.title}))');
        assert.equal(connectionTimes.length,configured?2:0,'only recorded connection checks have a timestamp');
        for(const timestamp of connectionTimes){assert.equal(timestamp.text,dataTimestamp(at));assert.equal(timestamp.dateTime,at);}
        const before=await evaluate('[...document.querySelectorAll(".connection-card")].map(c=>({width:c.getBoundingClientRect().width,height:c.getBoundingClientRect().height}))');
        assert.equal(await evaluate('document.querySelectorAll(".connection-card input,.connection-card details").length'),0,'status cards never contain forms');
        for(const [i,name] of ['Binance','Telegram'].entries()) {
          await evaluate('[...document.querySelectorAll(".connection-card")]['+i+'].querySelectorAll("button")['+(configured?1:0)+'].click()');
          await until('!!document.querySelector(".connection-modal input")');
          assert.equal(await evaluate('document.activeElement===document.querySelector(".connection-modal input")'),true,'focus first field');
          assert.equal(await evaluate('[...document.querySelectorAll(".connection-modal input")].filter(x=>x.type!=="checkbox").every(x=>x.value==="")'),true,'never prefill stored secrets');
          assert.equal(await evaluate('document.querySelector(".connection-modal input[type=password]")!==null'),true);
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".connection-card")].map(c=>({width:c.getBoundingClientRect().width,height:c.getBoundingClientRect().height}))'),before,'opening modal preserves cards');
          assert.equal(await evaluate('document.querySelector(".connection-modal").scrollWidth<=document.querySelector(".connection-modal").clientWidth'),true,'modal width '+width);
          if(configured&&i===0)assert.equal(await evaluate('document.querySelector(".connection-modal input").placeholder'),'••••TEST');
          if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'connection-modal-'+name+'-'+width+'.png'),Buffer.from(shot.data,'base64'));}
          await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
          await until('!document.querySelector("[role=dialog]")');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".connection-card")].map(c=>({width:c.getBoundingClientRect().width,height:c.getBoundingClientRect().height}))'),before,'close preserves cards');
        }
      }
      const sharedChromeByWidth=new Map();
      const pageTitles={'/':'Trading Bot V3','/markets':'Mercados','/opportunities':'Oportunidades','/history':'Historial','/configuration':'Configuración','/connections':'Conexiones'};
      async function checkSharedChrome(route,width){
        const chrome=await evaluate(`(()=>{
          const header=document.querySelector('.page-header'),copy=header.querySelector('.page-header-copy'),h1=header.querySelector('h1'),description=header.querySelector('p'),content=document.querySelector('.content');
          const hs=getComputedStyle(h1),ds=getComputedStyle(description),cs=getComputedStyle(content),bounds=header.getBoundingClientRect();
          return{title:h1.textContent,copyTags:[...copy.children].map(e=>e.tagName),headingCount:document.querySelectorAll('main h1').length,
            emptyActions:!!header.querySelector('.page-actions:empty'),hasActions:!!header.querySelector('.page-actions'),
            h1:{fontSize:hs.fontSize,fontWeight:hs.fontWeight,lineHeight:hs.lineHeight,letterSpacing:hs.letterSpacing},
            description:{fontSize:ds.fontSize,lineHeight:ds.lineHeight,color:ds.color},maxWidth:cs.maxWidth,padding:cs.padding,
            subtitleGap:description.getBoundingClientRect().top-h1.getBoundingClientRect().bottom,
            initialGap:header.nextElementSibling.getBoundingClientRect().top-bounds.bottom,pageGap:parseFloat(cs.rowGap),topInset:bounds.top-content.getBoundingClientRect().top,
            cards:[...document.querySelectorAll('.workspace-data .card')].map(e=>{const s=getComputedStyle(e),head=e.querySelector('.card-head'),row=e.querySelector('.card-heading-row'),title=e.querySelector('.card-head h2');return{padding:s.padding,radius:s.borderRadius,border:s.borderTopWidth,headerGap:head?getComputedStyle(head).marginBottom:null,titleSize:title?getComputedStyle(title).fontSize:null,rowGap:row?getComputedStyle(row).columnGap:null};}),
            nav:[...document.querySelectorAll('.sidebar .nav-item')].map(e=>{const s=getComputedStyle(e),r=e.querySelector('svg').getBoundingClientRect();return{height:s.height,padding:s.padding,gap:s.columnGap,iconWidth:r.width,iconHeight:r.height};})};
        })()`);
        assert.equal(chrome.title,pageTitles[route]);assert.deepEqual(chrome.copyTags,['H1','P'],'only title and description '+route);
        assert.equal(chrome.headingCount,1);assert.equal(chrome.emptyActions,false);assert.equal(chrome.hasActions,route==='/markets');
        assert.ok(Math.abs(chrome.subtitleGap-8)<1,'shared title/description spacing '+route+' '+width);
        assert.ok(Math.abs(chrome.initialGap-chrome.pageGap)<1,'shared header/content spacing '+route+' '+width);
        const reference={h1:chrome.h1,description:chrome.description,maxWidth:chrome.maxWidth,padding:chrome.padding,topInset:chrome.topInset};
        if(sharedChromeByWidth.has(width))assert.deepEqual(reference,sharedChromeByWidth.get(width),'common page header styles '+route+' '+width);else sharedChromeByWidth.set(width,reference);
        for(const card of chrome.cards){assert.deepEqual(card,chrome.cards[0],'shared primary card styles '+route+' '+width);assert.equal(card.headerGap,'24px');}
        for(const item of chrome.nav){assert.deepEqual(item,chrome.nav[0],'common sidebar geometry');assert.equal(item.iconWidth,20);assert.equal(item.iconHeight,20);}
      }
      for (const route of [
        "/",
        "/markets",
        "/opportunities",
        "/history",
        "/configuration",
        "/connections",
      ]) {
        await call("Page.navigate", { url: origin + route });
        await until('document.querySelectorAll(".sidebar nav a").length===6');
        await pause(500);
        if(route==='/')await until('document.body.innerText.includes("Muestra disponible")');
        if(route==='/history')await until('document.querySelectorAll(".history-card tbody tr").length===20');
        if(route==='/opportunities') {
          await until('document.querySelectorAll("main tbody tr").length===1');
          assert.equal(await evaluate('document.querySelectorAll(".opportunity-flow").length'),1,'funnel available');
          assert.ok(await evaluate('document.body.innerText.includes("Flujo de oportunidades")'));
          const previousRequests=opportunityRequests.length;
          f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
          for(let i=0;i<100&&opportunityRequests.length===previousRequests;i++)await pause(100);
          assert.ok(opportunityRequests.length>previousRequests,'overview freshness refetches Opportunities');
          assert.equal(await evaluate('document.querySelectorAll("main tbody tr").length'),1,'refetch replaces rows, never appends them');
          for(const [label,status] of [['Ejecutadas','executed'],['No ejecutadas','notExecuted'],['Activas','active']]) {
            const beforeRequests=opportunityRequests.length;
            await evaluate('[...document.querySelectorAll(".segmented button")].find(b=>b.textContent.startsWith('+JSON.stringify(label)+')).click()');
            for(let i=0;i<100&&opportunityRequests.length===beforeRequests;i++)await pause(100);
            assert.equal(opportunityRequests.at(-1).status,status,'tab uses server lifecycle');
            await until('document.querySelectorAll("main tbody tr").length===1');
            assert.equal(await evaluate('document.querySelectorAll(".opportunities-card [aria-pressed=true]").length'),1,'one selected tab');
            assert.ok(await evaluate('document.querySelector(".opportunities-card [aria-pressed=true]").textContent.startsWith('+JSON.stringify(label)+')'),'selected tab reflects lifecycle');
          }
        }
        if(route==='/configuration') {
          await until('document.querySelectorAll("details").length>0');
          await evaluate('document.querySelectorAll("details").forEach(d=>d.open=true)');
          assert.deepEqual(await evaluate('[...document.querySelectorAll("input")].filter(e=>e.getAttribute("aria-label")==="Score mínimo de la estrategia").map(e=>Number(e.value)).sort((a,b)=>a-b)'),[55,55,56]);
          assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==="Vigencia máxima de recuperación").value'),'10');
          assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==="Vigencia máxima de recuperación").max'),'60');
          assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==="Volumen diario mínimo").value'),'5000000');
          assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==="Volumen diario mínimo").min'),'5000000');
          for(const [label,value,max] of [['Mercados a analizar','100','100'],['Seguimiento activo','25','25']]){
            assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==='+JSON.stringify(label)+').value'),value);
            assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==='+JSON.stringify(label)+').max'),max);
          }
          assert.equal(await evaluate('document.body.innerText.includes("EXPERIMENTAL LIVE")'),false);
          assert.equal(await evaluate('document.body.innerText.includes("Strategy ")'),false);
          assert.equal(await evaluate('document.body.innerText.includes("Activá las estrategias y revisá sus parámetros.")'),true);
          assert.equal(await evaluate('[...document.querySelectorAll("button")].some(e=>e.textContent.includes("Restablecer parámetros estratégicos"))'),false);
          assert.equal(await evaluate('[...document.querySelectorAll("select")].some(e=>[...e.options].some(o=>o.value==="3.2"||o.value==="3.3"))'),false,'configuration has no version selector');
          assert.equal(await evaluate('[...document.querySelectorAll("button")].some(e=>e.textContent.includes("Cargar estrategia"))'),false);
          assert.equal(strategyConfigWrites.length,0,'opening settings never writes configuration');
          assert.equal(await evaluate('document.body.innerText.includes("Control de estrategia")'),false);
          assert.equal(await evaluate('document.body.innerText.includes("Define este control")'),false);
          assert.equal(await evaluate('[...document.querySelectorAll(".content input[name],.content select[name]")].map(e=>e.name).length===new Set([...document.querySelectorAll(".content input[name],.content select[name]")].map(e=>e.name)).size'),true,'every form name and policy path is unique');
          assert.equal(await evaluate('document.querySelector("[name=\\"strategyPolicies.MEAN_REVERSION.targetR\\"]")===null'),true);
          assert.equal(await evaluate('document.querySelector("[name=reinvestmentMode] option[value=MANUAL]")===null'),true);
        }
        await until('document.querySelectorAll(".sidebar nav a").length===6');
        for (const width of route==='/opportunities'?[1920,1440,1280,1024,768,390,320]:[1920,1440,1280,1024,768,390]) {
          await call("Emulation.setDeviceMetricsOverride", {
            width,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await pause(70);
          assert.equal(await evaluate('document.querySelector(".topbar [aria-label=Conexiones]")===null'),true);
          await checkSharedChrome(route,width);
          if(route==='/configuration') {await until('!!document.querySelector(".field-limits")');assert.equal(await evaluate('[...document.querySelectorAll("input")].find(e=>e.getAttribute("aria-label")==="Mercados a analizar").getAttribute("max")'), '100');}
          assert.equal(await evaluate('[...document.querySelectorAll(".sidebar nav a")].some(a=>a.textContent.includes("Portafolio"))'),false);
          if(route==='/configuration')assert.equal(await evaluate('[...document.querySelectorAll(".form-field")].filter(x=>x.querySelector("select,input[type=checkbox],input[type=radio]")).every(x=>!x.querySelector(".field-limits"))'),true,'no limits on choice controls');
          if(route==='/connections')await checkConnectionModals(width);
          if(route==='/connections'&&width>1100)assert.equal(await evaluate('Math.abs(document.querySelectorAll(".connection-card")[0].getBoundingClientRect().height-document.querySelectorAll(".connection-card")[1].getBoundingClientRect().height)<1'),true,'equal connection card heights');
          if(route==='/') {
            assert.equal(await evaluate('[...document.querySelectorAll("main h2")].filter(x=>x.textContent==="Posiciones abiertas").length'),1);
            for(const label of ['Patrimonio del bot','Capital disponible','Margen reservado','Flotante actual','Drawdown actual','Resultado realizado','Resultado total','Capital inicial','Capital realizado','Comisiones acumuladas','Funding acumulado','Drawdown / límite'])assert.equal(await evaluate('([...document.querySelectorAll(".metric>span,dl dt")].filter(x=>x.textContent==='+JSON.stringify(label)+')).length'),1,'unique metric '+label);
            assert.equal(await evaluate('document.querySelector(".history-card")===null'),true,'history moved out of command center');
            assert.equal(await evaluate('document.body.innerText.includes("Capital operativo")||document.body.innerText.includes("Fin del barrido de mercado. El capital se actualiza por separado.")'),false,'removed financial heading and scanner caption');
            assert.equal(await evaluate('document.body.innerText.includes("Muestra insuficiente")&&document.body.innerText.includes("Muestra disponible")'),true,'strategy samples');
            if(width>1100)assert.equal(await evaluate('Math.abs(document.querySelectorAll(".bottom-grid")[0].querySelectorAll("h2")[0].getBoundingClientRect().top-document.querySelectorAll(".bottom-grid")[0].querySelectorAll("h2")[1].getBoundingClientRect().top)<1'),true,'risk/scanner headers aligned');
          }
          if(route==='/')assert.equal(await evaluate('[...document.querySelectorAll(".metric")].find(x=>x.textContent.includes("Flotante actual")).classList.contains("positive")'),true);

          assert.equal(
            await evaluate(
              "document.documentElement.scrollWidth<=innerWidth+2",
            ),
            true,
            route + " overflow " + width,
          );
          assert.equal(
            await evaluate(
              'document.querySelector("main").scrollWidth<=document.querySelector("main").clientWidth+2',
            ),
            true,
            route + " main overflow " + width,
          );
          if (width === 390) {
            await evaluate(
              'document.querySelector(".mobile-menu").click()',
            );
            await pause(250);
            assert.equal(
              await evaluate(
                'document.querySelector(".sidebar").getBoundingClientRect().right<=innerWidth',
              ),
              true,
            );
            await evaluate(
              'document.querySelector(".sidebar-scrim").click()',
            );
            await pause(250);
            assert.equal(await evaluate('document.querySelector(".sidebar").getBoundingClientRect().right<=1'),true,'mobile drawer closes');
          }
          if(route==='/history'){
            assert.equal(await evaluate('!!document.querySelector("[aria-label=Medición]")'),false,'single measurement has no selector');
            assert.equal(historyRequests.at(-1).measurement,'current','hidden selector still queries current measurement');
            await checkHistoryFilters(width,5);
            assert.equal(await evaluate('document.querySelector(".history-overview,.history-count,.history-scope")===null'),true,'legacy technical blocks absent');
            assert.equal(await evaluate('document.querySelector(".history-filters").nextElementSibling.classList.contains("history-summary")'),true,'compact summary between filters and table');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-summary dt")].map(e=>e.textContent)'),['Operaciones','Ganadas','Perdidas','Win rate'],'only the four economic summary metrics render');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-summary dd")].map(e=>e.textContent)'),['21','21','0','100,0%'],'summary includes all results beyond the visible page');
            assert.equal(await evaluate('document.querySelector(".history-summary").scrollWidth<=document.querySelector(".history-summary").clientWidth'),true,'summary wraps without overflow');
            assert.equal(await evaluate('document.querySelector(".history-card").innerText.includes("Generación PAPER")||document.querySelector(".history-card").innerText.includes("Resultado neto por operación")||document.querySelector(".history-card").innerText.includes("20 filas por página")'),false,'no replacement technical summary');
            assert.equal(await evaluate('document.querySelector(".history-card .card-head").nextElementSibling.classList.contains("history-filters")'),true,'filters immediately follow card header');
            assert.equal(await evaluate('new Set([...document.querySelectorAll(".history-filters input,.history-filters select")].map(e=>e.getBoundingClientRect().height)).size'),1,'history control heights match');
            assert.equal(await evaluate('document.querySelectorAll(".history-card tbody tr").length'),20,'bounded server page');
            assert.equal(await evaluate('document.querySelector(".history-card").innerText.includes("Objetivo de beneficio")'),true);
            if(width===390)assert.equal(await evaluate('document.querySelector(".history-card table").getBoundingClientRect().width<=document.querySelector(".history-card").clientWidth'),true,'history mobile cards');
            assert.equal(await evaluate('[...document.querySelectorAll(".sidebar nav a")].map(a=>a.textContent.trim()).join("|")'),'Centro de mando|Mercados|Oportunidades|Historial|Configuración|Conexiones');
          }
          if(route==='/opportunities'){
            await checkOpportunityFlow(width);
            assert.equal(await evaluate('getComputedStyle(document.querySelector(".opportunity-actions-cell")).textAlign'),'right');
            if(width>540)assert.equal(await evaluate('(()=>{const cell=document.querySelector(".opportunity-actions-cell"),button=cell.querySelector("button"),padding=parseFloat(getComputedStyle(cell).paddingRight);return Math.abs(cell.getBoundingClientRect().right-padding-button.getBoundingClientRect().right)<2;})()'),true,'Detail aligns with the right edge of its action column');
          }
          await checkPageFlow(route, width);
          if (route === '/') {
            const finances = await evaluate('Object.fromEntries([...document.querySelectorAll(".financial-card dl > div")].map(e=>[e.querySelector("dt").textContent,e.querySelector("dd").firstChild.textContent]))');
            assert.ok(finances['Resultado realizado'].includes('0,27'), 'net comes from shared overview');
            assert.ok(finances['Comisiones acumuladas'].includes('0,27'), 'fees come from overview, not independent portfolio response');
            assert.ok(finances['Resultado total'].includes('2,73'));
            assert.equal(await evaluate('document.body.innerText.includes("Drawdown actual")'), true);
            assert.equal(await evaluate('document.body.innerText.includes("Resultado de hoy · UTC")'), false);
            assert.equal(await evaluate('document.body.innerText.includes("medición actual")'), true);
            await checkFinancialCard(width);
          }
          if (['/','/opportunities'].includes(route)) {
            await until('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Detalle")');
            await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Detalle").click()');
            await until('document.querySelector("[role=dialog]")?.innerText.includes("Apalancamiento")');
            await checkTimestamps(route+' detail '+width);
            await checkDetailSeparators(route+' detail '+width);
            assert.equal(await evaluate('document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2'),true,route+' detail overflow '+width);
            assert.equal(await evaluate('document.querySelector("[role=dialog]").innerText.includes("Apalancamiento")'),true,'leverage visible');
            assert.equal(await evaluate('document.querySelector("[role=dialog] .contract-link").target'), '_blank');
            if(route==='/') {
              assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion strong")].map(e=>e.textContent)'),['+1,26 R','−0,31 R'],'excursion independent of current R');
              assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion small")].map(e=>e.textContent)'),['+15,12 USDT','−3,72 USDT'],'recorded monetary excursions');
              const beCount='[...document.querySelectorAll(".position-timeline h4")].filter(e=>e.textContent==="Movió la protección al punto de equilibrio").length';
              assert.equal(await evaluate(beCount),1,'duplicate event identity appears once');
              const detailRequests=requests.filter(p=>p==='/api/positions/1').length;
              f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
              await until('document.querySelector(".position-detail .data-timestamp")?.dateTime==='+JSON.stringify(f.asOf));
              assert.ok(requests.filter(p=>p==='/api/positions/1').length>detailRequests,'detail refetched on overview refresh');
              assert.equal(await evaluate(beCount),1,'refetch replaces timeline without appending events');
            }
            if(route==='/opportunities'){
              assert.equal(await evaluate('document.querySelector("[role=dialog] .technical")'),null);
              assert.equal(await evaluate('document.querySelectorAll(".opportunity-quality .metric").length'),3);
              assert.equal(await evaluate('getComputedStyle(document.querySelector(".opportunity-columns")).gridTemplateColumns.split(" ").length'),width<=600?1:2);
              assert.equal(await evaluate('document.querySelectorAll(".opportunity-columns .position-section").length'),2);
              assert.equal(await evaluate('document.querySelector(".opportunity-detail .modal-body").contains(document.querySelector(".modal-footer"))'),false,'footer stays outside scrolling content');
              assert.equal(await evaluate('document.querySelector(".modal-footer button").textContent.trim()'),'Ver posición');
              assert.equal(await evaluate('getComputedStyle(document.querySelector(".modal-footer")).justifyContent'),'flex-end');
              assert.equal(await evaluate('document.querySelector(".opportunity-columns button")===null'),true,'CTA is outside the plan');
              const opportunityGeometry=await evaluate('(()=>{const m=document.querySelector(".opportunity-detail"),s=getComputedStyle(m);return {width:m.getBoundingClientRect().width,maxHeight:s.maxHeight,padding:getComputedStyle(m.querySelector(".modal-body")).padding,overflow:getComputedStyle(m.querySelector(".modal-body")).overflowY};})()');
              await evaluate('document.querySelector(".modal-footer button").click()');await until('!!document.querySelector(".position-detail")');
              await checkDetailSeparators('linked position '+width);
              const positionGeometry=await evaluate('(()=>{const m=document.querySelector(".position-detail"),s=getComputedStyle(m);return {width:m.getBoundingClientRect().width,maxHeight:s.maxHeight,padding:getComputedStyle(m.querySelector(".modal-body")).padding,overflow:getComputedStyle(m.querySelector(".modal-body")).overflowY};})()');
              assert.deepEqual(opportunityGeometry,positionGeometry,'both detail modals share size, padding and scroll');
              assert.ok(requests.includes('/api/positions/1'),'footer opens the linked position');
            }
            if(process.env.QA_SCREENSHOT_DIR && [1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,(route==='/'?'position':'opportunity')+'-detail-'+width+'.png'),Buffer.from(shot.data,'base64'));}
            if(route==='/') {
              await evaluate('document.querySelector(".modal-body").scrollTop=document.querySelector(".modal-body").scrollHeight');
              assert.equal(await evaluate('document.querySelector(".position-timeline").scrollWidth<=document.querySelector(".position-detail").clientWidth'),true,'timeline fits detail');
              if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'position-timeline-'+width+'.png'),Buffer.from(shot.data,'base64'));}
            }
            await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
            await until('!document.querySelector("[role=dialog]")');
          }
          if (process.env.QA_SCREENSHOT_DIR && [1440, 390].includes(width)) {
            const shot = await call("Page.captureScreenshot", {
              format: "png",
              captureBeyondViewport: true,
            });
            await writeFile(
              path.join(
                process.env.QA_SCREENSHOT_DIR,
                (route.replaceAll("/", "-") || "home") + "-" + width + ".png",
              ),
              Buffer.from(shot.data, "base64"),
            );
          }
        }
        if(route==='/opportunities') {
          const original={status:opDetail.status,statusLabel:opDetail.statusLabel,positionId:opDetail.positionId};
          for(const patch of [{status:'WATCHING',statusLabel:'En evaluación',positionId:null},{status:'EXECUTED',statusLabel:'Ejecutada',positionId:null}]){
            Object.assign(opDetail,patch);await evaluate('[...document.querySelectorAll("main button")].find(b=>b.textContent.trim()==="Detalle").click()');await until('!!document.querySelector(".opportunity-detail")');
            assert.equal(await evaluate('document.querySelector(".opportunity-detail .modal-footer")===null'),true,'unexecuted/unlinked opportunity has no action footer');
            assert.equal(await evaluate('document.querySelector(".opportunity-detail").innerText.includes("Ver posición")'),false);
            assert.equal(await evaluate('document.querySelector(".opportunity-detail .technical")'),null,'unexecuted opportunity also omits advanced evidence');
            await evaluate('document.querySelector("[aria-label=Cerrar]").click()');await until('!document.querySelector("[role=dialog]")');
          }
          Object.assign(opDetail,original);
        }
        if(route==='/history') {
          f.paperGeneration=2;f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
          await until('!!document.querySelector("[aria-label=Medición]")');await until('document.querySelectorAll(".history-card tbody tr").length===20');
          for(const width of [1920,1440,1280,390]){await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(70);await checkHistoryFilters(width,6);}
          await evaluate('(()=>{const e=document.querySelector("[aria-label=Medición]");Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,"all");e.dispatchEvent(new Event("change",{bubbles:true}));})()');
          await until('document.querySelectorAll(".history-card tbody tr").length===20');assert.equal(historyRequests.at(-1).measurement,'all','multiple measurements retain all-history access');
          f.mode='LIVE';f.capital.accountingGeneration=2;f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();await until('document.querySelector(".history-card .badge.live")!==null');await until('!!document.querySelector("[aria-label=Medición]")');
          await evaluate('(()=>{const e=document.querySelector("[aria-label=Medición]");Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,"all");e.dispatchEvent(new Event("change",{bubbles:true}));})()');await until('document.querySelectorAll(".history-card tbody tr").length===20');
          f.capital.accountingGeneration=1;f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();await until('!document.querySelector("[aria-label=Medición]")');await until('document.querySelectorAll(".history-card tbody tr").length===20');assert.equal(historyRequests.at(-1).measurement,'current','hidden LIVE selector overrides an old all-history selection');
          f.mode='PAPER';f.paperGeneration=1;f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();await until('document.querySelector(".history-card .badge.paper")!==null');await until('document.querySelectorAll(".history-card tbody tr").length===20');
          await evaluate('[...document.querySelectorAll(".history-card button")].find(b=>b.textContent.trim()==="Siguiente").click()');
          await until('document.querySelector(".history-card").innerText.includes("ETHUSDT")');
          await evaluate('[...document.querySelectorAll(".history-card button")].find(b=>b.textContent.trim()==="Detalle").click()');
          await until('!!document.querySelector("[role=dialog]")');
          await until('!!document.querySelector(".position-excursion")');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion strong")].map(e=>e.textContent)'),['+1,26 R','−0,31 R'],'historical closed excursions remain visible');
          assert.equal(await evaluate('document.querySelector(".position-detail .technical")'),null,'history shares the cleaned position modal');
          await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
          assert.equal(historyRequests.at(-1).page,'2');assert.equal(historyRequests.at(-1).pageSize,'20');
          historyManualProbe=true;
          await evaluate('[...document.querySelectorAll(".history-card button")].find(b=>b.textContent.trim()==="Detalle").click()');
          await until('document.querySelector("[role=dialog]")?.innerText.includes("Cierre manual en Binance")');
          assert.equal(await evaluate('document.querySelector("[role=dialog]").innerText.includes("Origen del cierre: Binance externo/manual")'),true);
          await evaluate('document.querySelector("[aria-label=Cerrar]").click()');historyManualProbe=false;
          const change=async(label,value)=>evaluate(`(()=>{const e=document.querySelector('[aria-label="${label}"]');Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`);
          await change('Estrategia','TREND_PULLBACK');await until('document.querySelectorAll(".history-card tbody tr").length===20');assert.equal(historyRequests.at(-1).page,'1');
          await change('Dirección','LONG');await change('Motivo de cierre','TAKE_PROFIT');await change('Período','7d');
          await until('!!document.querySelector(".history-card tbody")');
          await pause(300);assert.equal(historyRequests.at(-1).strategy,'TREND_PULLBACK');assert.equal(historyRequests.at(-1).direction,'LONG');assert.equal(historyRequests.at(-1).closeReason,'TAKE_PROFIT');assert.equal(historyRequests.at(-1).period,'7d');
          await change('Período','custom');await until('!!document.querySelector("[aria-label=Desde]")');await change('Desde','2027-01-01');await until('document.body.innerText.includes("No se encontraron operaciones con los filtros seleccionados.")');
          await change('Estrategia','');await change('Dirección','');await change('Motivo de cierre','');await change('Período','all');await until('document.querySelectorAll(".history-card tbody tr").length===20');
          await evaluate('(()=>{const e=document.querySelector("[aria-label=\\"Buscar contrato\\"]");e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"ZZZ");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
          await until('document.body.innerText.includes("No se encontraron operaciones con los filtros seleccionados.")');assert.equal(historyRequests.at(-1).symbol,'ZZZ');assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'Buscar contrato','search retains focus after debounce');
          historyEmpty=true;await change('Buscar contrato','');await until('document.body.innerText.includes("No hay operaciones cerradas.")');historyEmpty=false;
        }
        if (route === "/markets")
          assert.equal(
            await evaluate('document.querySelector(".markets-table a").href'),
            "https://www.binance.com/es-AR/futures/BTCUSDT",
          );
        if(route==='/markets') {
          await until('document.querySelector(".watch-volatility")?.textContent.includes("calculando")');
          assert.equal(await evaluate('document.querySelector(".watch-volatility").closest(".metric").querySelector(".badge")===null'),true,'calculating is muted text without a pill');
          f.scan.watchVolatility={asOf:new Date().toISOString(),watchCount:25,highVolatilityWatchCount:19,status:'CURRENT',
            symbols:[{symbol:'BTCUSDT',name:'TREND_UP',volatility:'HIGH_VOLATILITY',fresh:true}]};
          await until('document.querySelector(".watch-volatility")?.textContent==="Alta volatilidad: 19"');
          assert.ok(await evaluate('document.querySelector(".watch-volatility").title.includes("uno de los motivos")'));
          assert.ok(await evaluate('document.querySelector(".markets-table").textContent.includes("Alta volatilidad")'));
          marketPresentationProbe=true;
          f.scan.last=new Date(new Date(f.scan.last).getTime()+60000).toISOString();
          await until('document.querySelectorAll(".markets-table tbody tr").length===4');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-metrics .metric>span")].map(e=>e.textContent)'),['Universo','Elegibles','Analizados','Seguimiento'],'short funnel labels preserve their concepts');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-metrics .metric>strong")].map(e=>e.textContent)'),['600','142','50','25'],'KPI values still come from the same counters');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-table th")].map(e=>e.textContent)'),['Contrato','Volumen','Régimen','Claridad','Prioridad','Estado']);
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-table tbody tr")].map(e=>e.children[3].textContent)'),['69 / 100','7 / 100','99 / 100','—'],'clarity uses integer display without changing stored values');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-table tbody tr")].map(e=>e.children[4].textContent)'),['84,4 / 100','5,0 / 100','100,0 / 100','—'],'Watch Priority uses one decimal and never invents missing values');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-table tbody tr")].slice(0,2).map(e=>e.children[1].textContent)'),['67,72 M USDT','6,12 B USDT'],'compact M/B volume format preserved');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-table tbody tr")].map(e=>e.children[2].textContent)'),['Tendencia alcista','Mercado lateral','Tendencia bajista','Mercado sin dirección clara'],'all regime copies unchanged');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".market-status")].map(e=>[...e.querySelectorAll(".badge")].map(b=>b.textContent))'),[
            ['Watch activo'],['Seguimiento'],['Watch activo'],[]],'the most specific operational state replaces redundant badges');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".market-status")].map(e=>e.querySelector(".market-volatility")?.textContent||"")'),[
            'Alta volatilidad','','','Alta volatilidad']);
          assert.equal(await evaluate('document.querySelector(".watch-volatility").closest(".metric").querySelector(".badge")===null'),true,'watch summary is secondary text without pills');
          assert.equal(await evaluate('[...document.querySelectorAll(".markets-table tbody tr")].every(e=>!e.children[2].querySelector(".badge")&&!e.children[2].textContent.includes("Alta volatilidad"))'),true,'regime column contains only regime');
          assert.equal(await evaluate('[...document.querySelectorAll(".market-volatility")].every(e=>!e.querySelector(".badge")&&getComputedStyle(e).fontSize==="10px"&&getComputedStyle(e).backgroundColor==="rgba(0, 0, 0, 0)")'),true,'volatility is a secondary warning, not another pill');
          assert.equal(await evaluate('document.querySelector(".page-actions button").textContent.trim()'),'Actualizar','refresh copy stays unambiguous within Markets');
          assert.deepEqual(await evaluate('[...document.querySelectorAll(".markets-metrics time")].map(e=>({at:e.dateTime,title:e.title,text:e.textContent}))'),[
            {at:f.scan.last,title:'Último escaneo completado · '+date(f.scan.last)+' · hora local',text:date(f.scan.last).split(' ')[1]},
            {at:f.scan.watchVolatility.asOf,title:'Corte del estado de seguimiento · '+date(f.scan.watchVolatility.asOf)+' · hora local',text:date(f.scan.watchVolatility.asOf).split(' ')[1]}],'scan completion and watch-state snapshot remain separate timestamps');
          for(const width of [1920,1440,1280,1024,768,540,390]){
            await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
            await pause(70);
            assert.ok(await evaluate('(()=>{const e=document.querySelector(".watch-volatility"),m=e.closest(".metric");return e.getBoundingClientRect().right<=m.getBoundingClientRect().right;})()'));
            assert.ok(await evaluate('[...document.querySelectorAll(".market-status")].every(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect(),c=e.closest("td").getBoundingClientRect(),b=[...e.children].map(x=>x.getBoundingClientRect());return s.display==="flex"&&s.flexWrap==="wrap"&&s.gap==="6px"&&r.left>=c.left-1&&r.right<=c.right+1&&b.every(x=>x.left>=r.left-1&&x.right<=r.right+1)&&b.every((x,i)=>b.slice(i+1).every(y=>x.right<=y.left+1||y.right<=x.left+1||x.bottom<=y.top+1||y.bottom<=x.top+1));})'),'status badges wrap without overlap or overflow at '+width);
            const badgeSizes=await evaluate('[...document.querySelectorAll(".market-status .badge")].map(e=>{const s=getComputedStyle(e);return [e.getBoundingClientRect().height,s.fontSize,s.paddingTop,s.paddingBottom,s.paddingLeft,s.paddingRight,s.borderRadius,s.lineHeight];})');
            assert.ok(badgeSizes.every(s=>JSON.stringify(s)===JSON.stringify(badgeSizes[0])),'all status badges have identical sizes at '+width);
            assert.equal(badgeSizes[0][0],22,'status badges keep fixed height');
            const metrics=await evaluate('[...document.querySelectorAll(".markets-metrics .metric")].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),v=e.querySelector("strong"),n=getComputedStyle(v);return{height:r.height,top:r.top,padding:s.padding,size:n.fontSize,labelHeight:e.firstElementChild.getBoundingClientRect().height};})');
            assert.ok(metrics.every(m=>Math.abs(m.height-metrics[0].height)<1&&m.padding===metrics[0].padding&&m.size===metrics[0].size),'all market KPI cards share height, padding and value scale at '+width);
            assert.equal(new Set(metrics.map(m=>Math.round(m.top))).size,width>900?1:2,'four cards on desktop and orderly two-column reflow at '+width);
            assert.ok(await evaluate('[...document.querySelectorAll(".markets-metrics time")].every(e=>parseFloat(getComputedStyle(e).opacity)<1&&getComputedStyle(e).fontSize==="10px")'),'KPI timestamps are secondary');
            assert.ok(await evaluate('[...document.querySelectorAll(".markets-table td")].every(e=>getComputedStyle(e).fontVariantNumeric.includes("tabular-nums"))'),'financial table keeps tabular numbers');
            assert.ok(await evaluate('(()=>{const e=document.querySelector(".markets-table .table-wrap");return e.scrollWidth<=e.clientWidth+2;})()'),'Markets has no additional horizontal table scroll '+width);
            if(width>=1280){
              const statusLayout=await evaluate('(()=>{const e=document.querySelector(".market-status");return {rows:new Set([...e.children].map(e=>{const r=e.getBoundingClientRect();return Math.round((r.top+r.bottom)/2);})).size,width:e.getBoundingClientRect().width,column:e.closest("td").getBoundingClientRect().width,table:e.closest("table").getBoundingClientRect().width,badges:[...e.children].map(x=>({width:x.getBoundingClientRect().width,top:x.getBoundingClientRect().top}))};})()');
              assert.equal(statusLayout.rows,1,'watch badge and secondary volatility share one desktop line at '+width+' '+JSON.stringify(statusLayout));
            }
            await checkPageFlow(route,width);
          }
          f.scan.watchVolatility={...f.scan.watchVolatility,status:'STALE'};
          await until('document.querySelector(".watch-volatility")?.textContent==="Volatilidad: desactualizada"');
          assert.ok(await evaluate('document.querySelector(".market-volatility").title.includes("Dato desactualizado")'),'stale row volatility stays explicit without changing badge height');
          f.scan.watchVolatility={...f.scan.watchVolatility,asOf:new Date().toISOString(),status:'CURRENT',highVolatilityWatchCount:6};
          await until('document.querySelector(".watch-volatility")?.textContent==="Alta volatilidad: 6"');
          f.scan.watchVolatility={...f.scan.watchVolatility,asOf:new Date().toISOString(),status:'CURRENT',highVolatilityWatchCount:0,
            symbols:[{symbol:'BTCUSDT',name:'TREND_UP',volatility:'NORMAL',fresh:true}]};
          await until('document.querySelector(".watch-volatility")?.textContent==="Alta volatilidad: 0"');
          const scannerRequests=requests.filter(p=>p==='/api/scanner').length;
          f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
          await pause(4300);
          assert.equal(requests.filter(p=>p==='/api/scanner').length,scannerRequests,'financial refresh does not invent a completed scan');
          f.scan.last=new Date(new Date(f.scan.last).getTime()+60000).toISOString();
          await until('document.querySelector(".metrics.four .data-timestamp")?.dateTime==='+JSON.stringify(f.scan.last));
          assert.ok(requests.filter(p=>p==='/api/scanner').length>scannerRequests,'Markets refetches after completed scan');
        }
      }

      const savedPositions=f.positions;
      f.positions=[position,{...position,id:2,side:'SHORT',currentR:-.5}];
      historyPresentationProbe=true;
      for(const route of ['/','/history']){
        await call('Page.navigate',{url:origin+route});
        const selector=route==='/'?'.positions-card':'.history-card';
        await until(`document.querySelector('${selector}')?.innerText.includes('SHORT')`);
        for(const width of [1920,1440,1280,1024,768,390]){
          await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(70);
          const badges=await evaluate(`[...document.querySelectorAll('${selector} .direction-badge')].slice(0,2).map(e=>({text:e.textContent,width:e.getBoundingClientRect().width,color:getComputedStyle(e).color,center:getComputedStyle(e).justifyContent,negative:getComputedStyle(e).getPropertyValue('--negative').trim(),positive:getComputedStyle(e).getPropertyValue('--positive').trim(),danger:e.classList.contains('danger'),good:e.classList.contains('good')}))`);
          assert.deepEqual(badges.map(e=>e.text),['LONG','SHORT']);assert.equal(badges[0].width,56);assert.equal(badges[1].width,56);
          assert.equal(badges[0].good,true);assert.equal(badges[1].danger,true);assert.notEqual(badges[0].color,badges[1].color);
          assert.ok(badges.every(e=>e.center==='center'),'centered direction badges '+route+' '+width);
          if(route==='/'){
            assert.equal(await evaluate('document.querySelector(".positions-card").innerText.includes("cantidad")'),false,'quantity removed only from open-position table');
            assert.equal(await evaluate('[...document.querySelectorAll(".positions-card tbody tr")].every(e=>e.children[2].querySelector(".position-exposure-line strong").textContent==="600,00 USDT"&&e.children[2].querySelector(".position-exposure-line span").textContent==="· 3×"&&e.children[2].querySelector("small").textContent==="Margen 200,00 USDT"&&!e.children[2].textContent.includes("nocional"))'),true,'notional and leverage share the first line; margin is the only secondary line');
            assert.equal(await evaluate('document.querySelectorAll(".positions-card tbody tr")[1].children[4].innerText.includes("−0,50R")'),true,'open R has signed compact notation and exactly two decimals');
            assert.equal(await evaluate('document.querySelector(".positions-card .position-roi").textContent'),'· ROI —','missing canonical ROI is not reconstructed from PnL or margin');
          }else{
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card th")].map(e=>e.textContent)'),['Cierre','Contrato','Estrategia','Dirección','Entrada / Salida','Resultado neto','Motivo de cierre',''],'history uses eight coherent grouped columns');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,2).map(e=>{const t=e.children[0].querySelector("time");return{parts:[...t.children].map(c=>c.textContent),dateTime:t.dateTime};})'),Array.from({length:2},()=>({parts:date(at).split(' '),dateTime:at})),'stacked close keeps canonical local date/time and the original instant');
            assert.ok(await evaluate('[...document.querySelectorAll(".history-card .event-timestamp-stacked")].every(e=>{const [day,time]=e.children,d=getComputedStyle(day),t=getComputedStyle(time);return time.getBoundingClientRect().top>=day.getBoundingClientRect().bottom&&e.getBoundingClientRect().height<=32&&d.color!==t.color&&d.fontFamily===t.fontFamily&&d.fontSize==="12px"&&t.fontSize==="10px"&&e.title.includes("hora local");})'),'date is primary and time is muted below without oversized rows');
            assert.ok(await evaluate('[...document.querySelectorAll(".history-card .history-direction")].every(e=>getComputedStyle(e).columnGap==="5px"&&e.querySelectorAll(".badge").length===1&&!e.lastElementChild.classList.contains("badge"))'),'direction and plain leverage use a short consistent gap');
            assert.equal(await evaluate('document.querySelectorAll(".history-card tbody tr")[2].children[3].textContent'),'LONG1×','1× uses the same direction block as leveraged positions');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,2).map(e=>e.children[5].querySelector(".position-result-r").textContent)'),['+0,50R','−0,50R'],'historical R is signed and grouped with final net');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,2).map(e=>e.children[5].querySelector(".position-roi").textContent)'),['· ROI +3,00%','· ROI −3,00%'],'history renders canonical final ROI and ignores floating pnlPct');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,2).map(e=>e.children[3].textContent)'),['LONG3×','SHORT3×'],'leverage is secondary direction text, not another badge');
            assert.deepEqual(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,8).map(e=>e.children[6].textContent)'),['Objetivo de beneficio','Límite de pérdida','Punto de equilibrio','Cierre manual','Protección dinámica','Cierre por tiempo','Cierre de seguridad: fallo de Stop Loss','Cierre manual en Binance'],'human close copies retained');
            assert.ok(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(8,10).every(e=>!e.children[5].querySelector(".position-roi"))'),'history omits ROI without initial margin or net evidence');
            assert.equal(await evaluate('document.querySelectorAll(".history-card tbody tr")[9].children[5].innerText'),'—\n—','missing final result/R do not become zero');
            assert.ok(await evaluate('[...document.querySelectorAll(".history-card tbody tr")].slice(0,2).every(e=>{const result=e.children[5],r=result.querySelector(".position-result-r");return getComputedStyle(r).color!==getComputedStyle(result).color&&r.getBoundingClientRect().top>=result.querySelector(".position-pnl-line").getBoundingClientRect().bottom;})'),'R stays on the second line with softer result color');
            assert.ok(await evaluate('(()=>{const root=document.querySelector(".history-card .table-wrap");return root.scrollWidth<=root.clientWidth+2;})()'),'compact history does not force extra horizontal scroll '+width);
          }
          assert.ok(await evaluate(`[...document.querySelectorAll('${selector} .financial-cell,${selector} .event-timestamp,${selector} .history-direction')].every(e=>getComputedStyle(e).fontVariantNumeric.includes('tabular-nums'))`),'financial values inherit tabular numbers '+route+' '+width);
          await checkPageFlow(route,width);
          if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){
            const clip=await evaluate(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:Math.min(r.height,1100),scale:1};})()`);
            const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'direction-'+(route==='/'?'positions':'history')+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
          }
        }
      }
      f.positions=savedPositions;historyPresentationProbe=false;
      // Render management evidence from the existing backend projection and
      // confirmed orders. No exchange, productive account or trading action.
      const savedManagementPosition=structuredClone(position),managementPositions=f.positions;
      const project=require('../../backend/src/services/position-history').projectPositionHistory;
      const {positionMetrics}=require('../../backend/src/services/accounting');
      const managementFixture=(id,{partial=false,be=false,trailing=false}={})=>{
        const row={...savedManagementPosition,id,stepSize:'0.0001',partialTaken:partial,remainingQuantity:partial ? .0067 : .01,
          currentStop:trailing?60100:be?60050:58800,
          exitState:{excursion:structuredClone(savedManagementPosition.exitState.excursion),breakEven:{eligible:partial,applied:be},stopUpdates:[
            ...(be?[{reason:'BREAK_EVEN',price:60050,at}]:[]),...(trailing?[{reason:'ATR_TRAILING',price:60100,at}]:[])]},
          Orders:partial?[{id:40+id,kind:'PARTIAL',status:'FILLED',filledQuantity:.0033}]:[]};
        const mode=id>2?'LIVE':'PAPER',leverage=id===1?1:id===4?2:3,mark=id%2?60300:59700;
        Object.assign(row,{mode,leverage,margin:row.notional/leverage,plannedRiskUsd:be?0:12,
          exchangeSnapshot:{tick:savedManagementPosition.tickSize,step:row.stepSize,markPrice:mark,unrealizedPnl:id%2?3:-3}});
        return {...positionMetrics(row,mark,true),...project(row,row.Orders)};
      };
      const managementRows=[managementFixture(1),managementFixture(2,{partial:true}),managementFixture(3,{partial:true,be:true}),managementFixture(4,{partial:true,be:true,trailing:true})];
      f.positions=managementRows;
      await call('Page.navigate',{url:origin+'/'});
      await until('document.querySelectorAll(".open-positions-table tbody tr").length===4');
      for(const width of [1920,1440,1280,1024,768,390]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(70);
        const selector=width>1100?'.position-management-cell':'.position-management-mobile';
        assert.deepEqual(await evaluate(`[...document.querySelectorAll('.open-positions-table tbody tr')].map(row=>[...row.querySelectorAll('${selector} .position-management-item')].map(b=>b.textContent.trim()))`),
          [[],['Parcial 33%'],['Parcial 33%','✓BE aplicado'],['Parcial 33%','✓BE aplicado','✓Trailing activo']],'persisted management states '+width);
        assert.ok(await evaluate(`(()=>{const root=document.querySelector('.open-positions-table');return root.scrollWidth<=root.clientWidth+2 && [...root.querySelectorAll('${selector} .position-management-item')].every(b=>{const cell=b.closest('td').getBoundingClientRect(),r=b.getBoundingClientRect();return r.left>=cell.left-1&&r.right<=cell.right+1;});})()`),'management fits without additional horizontal scroll '+width);
        assert.ok(await evaluate(`(()=>{const root=document.querySelector('.open-positions-table'),items=[...root.querySelectorAll('${selector} .position-management-item')];return !root.querySelector('${selector} .badge') && items.every(e=>{const s=getComputedStyle(e);return s.fontSize==='11px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.borderWidth==='0px';}) && [...root.querySelectorAll('${selector} .position-management-active')].every(e=>getComputedStyle(e).color===getComputedStyle(root).getPropertyValue('--muted').trim() || getComputedStyle(e).color===getComputedStyle(root.querySelector('th')).color);})()`),'secondary text, no capsule backgrounds or borders '+width);
        assert.ok(await evaluate(`(()=>{const root=document.querySelector('.open-positions-table'),groups=[...root.querySelectorAll('${selector} .position-management-badges')];return groups.every(g=>{const rows=[...g.children].map(e=>e.getBoundingClientRect());return g.getBoundingClientRect().height<=54&&rows.every((r,i)=>i===0||r.top>=rows[i-1].bottom);}) && !root.querySelector('${selector} .status-dot') && [...root.querySelectorAll('${selector} .position-management-check')].every(e=>{const s=getComputedStyle(e);return e.textContent==='✓'&&e.getAttribute('aria-hidden')==='true'&&s.width==='10px'&&s.fontSize==='10px'&&Number(s.opacity)===.65;});})()`),'compact aligned lines and subtle confirmation checks '+width);
        assert.deepEqual(await evaluate(`[...document.querySelectorAll('.open-positions-table tbody tr')].map(row=>row.querySelectorAll('${selector} .position-management-check').length)`),[0,0,1,2],'eligible-only BE never receives an applied check '+width);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table .position-exposure-line")].map(e=>[e.querySelector("strong").textContent,e.querySelector("span").textContent])'),[['600,00 USDT','· 1×'],['600,00 USDT','· 3×'],['600,00 USDT','· 3×'],['600,00 USDT','· 2×']],'exposure/leverage use existing values for 1x/2x/3x '+width);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table tbody tr")].map(row=>row.children[2].querySelector("small").textContent)'),['Margen 600,00 USDT','Margen 200,00 USDT','Margen 200,00 USDT','Margen 300,00 USDT'],'margin uses the existing DTO without calculations in presentation '+width);
        assert.ok(await evaluate('[...document.querySelectorAll(".position-exposure-line")].every(e=>{const r=e.getBoundingClientRect(),cell=e.closest("td").getBoundingClientRect(),parts=[...e.children].map(c=>c.getBoundingClientRect());return r.right<=cell.right+1&&parts[1].left>=parts[0].right&&Math.abs(parts[0].bottom-parts[1].bottom)<5&&e.parentElement.children.length===2;})'),'exposure and leverage stay together on one line '+width);
        assert.equal(await evaluate(`document.querySelector('.open-positions-table tbody tr ${selector}').textContent.trim()`),width>1100?'—':'','no-management placeholder preserved '+width);
        if(width<541)assert.ok(await evaluate('[...document.querySelectorAll(".position-management-mobile")].filter(e=>e.children.length).every(e=>e.getBoundingClientRect().top>=Math.max(...[...e.parentElement.children].filter(s=>s!==e).map(s=>s.getBoundingClientRect().bottom)))'),'mobile management sits below SL/TP without squeezing prices');
        if(width>1100)assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table th")].slice(4,7).map(h=>h.textContent)'),['PnL / ROI','Protección','Gestión']);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table .position-roi")].map(e=>e.textContent)'),
          ['· ROI +0,50%','· ROI −1,01%','· ROI +1,50%','· ROI −1,00%'],'canonical margin ROI: signed PAPER/LIVE, 1x/2x/3x '+width);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table tbody tr")].map(r=>r.children[4].querySelector("small").textContent)'),
          ['+0,23R · Riesgo restante 12,00 USDT','−0,19R · Riesgo restante 12,00 USDT','+0,23R · Riesgo restante 0,00 USDT','−0,27R · Riesgo restante 0,00 USDT'],'R and canonical remaining risk stay distinct '+width);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".open-positions-table tbody tr")].map(r=>r.children[4].className)'),['positive','negative','positive','negative'],'PnL keeps its sign color '+width);
        assert.ok(await evaluate('(()=>{const root=document.querySelector(".open-positions-table");return [...root.querySelectorAll(".position-roi")].every(e=>{const line=e.parentElement.getBoundingClientRect(),r=e.getBoundingClientRect(),cell=e.closest("td").getBoundingClientRect();return getComputedStyle(e).color===getComputedStyle(e.closest(".financial-cell").querySelector("small")).color&&r.right<=cell.right+1&&Math.abs(r.bottom-line.bottom)<5;});})()'),'ROI stays secondary and on the same line '+width);
        if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){
          const clip=await evaluate('(()=>{const r=document.querySelector(".positions-card").getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()');
          const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
          await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'management-'+width+'.png'),Buffer.from(shot.data,'base64'));
        }
      }
      Object.assign(position,managementRows[1]);
      await evaluate('[...document.querySelectorAll(".open-positions-table button")].find(b=>b.textContent.trim()==="Detalle").click()');
      await until('!!document.querySelector(".position-detail .management-execution")');
      assert.equal(await evaluate('document.querySelector(".management-execution").textContent'),'33% · 0,0033 ejecutados');
      assert.ok(await evaluate('document.querySelector(".management-strip").textContent.includes("Elegible · pendiente de aplicación")'),'eligible BE never shown as applied');
      assert.ok(await evaluate('document.querySelector(".position-fields").textContent.includes("Cantidad restante")'),'confirmed remaining quantity visible in detail');
      const managementMode=f.mode;
      for(const mode of ['PAPER','LIVE'])for(const [index,row] of managementRows.entries()){
        Object.assign(position,structuredClone(row),{id:1,mode});f.mode=mode;
        f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
        await until('document.querySelector(".position-detail .data-timestamp")?.dateTime==='+JSON.stringify(f.asOf));
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion strong")].map(e=>e.textContent)'),['+1,26 R','−0,31 R'],mode+' excursion persists with management fixture '+index);
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion small")].map(e=>e.textContent)'),['+15,12 USDT','−3,72 USDT'],mode+' recorded amounts after partial/BE/trailing '+index);
        assert.equal(await evaluate('document.querySelector(".position-detail .technical")'),null);
      }
      f.mode=managementMode;
      delete position.exitState.excursion;delete position.excursion;delete position.mfe;delete position.mae;
      f.asOf=new Date(new Date(f.asOf).getTime()+1000).toISOString();
      await until('document.querySelector(".position-detail .data-timestamp")?.dateTime==='+JSON.stringify(f.asOf));
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".position-excursion strong")].map(e=>e.textContent)'),['—','—'],'missing evidence never becomes zero or current R');
      assert.equal(await evaluate('document.querySelectorAll(".position-excursion small").length'),0,'no invented monetary excursion');
      await evaluate('document.querySelector(".modal-header button").click()');
      for(const key of Object.keys(position))delete position[key];Object.assign(position,savedManagementPosition);
      f.positions=managementPositions;
      const originalFinancialFixture = structuredClone(f);
      const previousMaximum=liveMaximum;
      Object.assign(f,{mode:'LIVE',state:'PAUSED',positions:[]});
      liveMaximum={settlementAsset:f.settlementAsset,walletBalance:f.policy.allocatedCapital,accountEquity:f.policy.allocatedCapital,
        accountAvailable:f.policy.allocatedCapital,maxAssignableCapital:f.policy.allocatedCapital,observedAt:new Date().toISOString()};
      f.finances.selected.realizedPnlToday=.30;
      const resetButton='[...document.querySelectorAll("button")].find(b=>b.textContent==="Resetear saldo inicial")';
      await call('Page.navigate',{url:origin+'/configuration'});await until('!!('+resetButton+')');
      assert.equal(await evaluate(resetButton+'.disabled'),false,'PAUSED allows explicit reset although ordinary settings are locked');
      assert.ok(await evaluate('document.body.innerText.includes("Las entradas están pausadas. Podés iniciar una nueva medición.")'));
      assert.equal(await evaluate('document.body.innerText.includes("Usá STOP para editar; PAUSE no alcanza.")'),false);
      assert.equal(await evaluate(`!!document.querySelector('[aria-label="Base de rendimiento"]')`),false);
      assert.equal(capitalBaseWrites.length,0,'opening capital controls preserves performance');
      await evaluate(resetButton+'.click()');await until('!!document.querySelector("[role=dialog]")');
      assert.equal(capitalBaseWrites.length,0,'reset requires explicit confirmation');
      assert.ok(await evaluate('document.querySelector("[role=dialog]").textContent.includes("historial y los bloqueos financieros se conservan")'));
      await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent==="Comenzar desde este saldo").click()');
      await until('!document.querySelector("[role=dialog]")');assert.equal(capitalBaseWrites.length,1);assert.equal(capitalBaseWrites[0].resetInitialBalance,true);assert.equal(capitalBaseWrites[0].confirmResetInitialBalance,true);
      await call('Page.navigate',{url:origin+'/'});await until('document.body.innerText.includes("resultado de la medición actual")');
      const drawdownValue='[...document.querySelectorAll(".financial-results > div")].find(e=>e.querySelector("dt").textContent==="Drawdown actual").querySelector("dd").firstChild.textContent';
      assert.equal(await evaluate(drawdownValue),signedMoney(0,f.settlementAsset),'new stage begins at its own peak');
      Object.assign(f.capital,{closedNetPnlToday:.20,netPnl:.20,accumulatedPnl:.20});
      f.finances.selected.realizedPnlToday=.50;
      await call('Page.navigate',{url:origin+'/'});
      await until('document.body.innerText.includes("resultado de la medición actual")');
      assert.equal(await evaluate(drawdownValue),signedMoney(0,f.settlementAsset),'daily closed PnL and account fills cannot replace canonical drawdown');
      f.positions=[{id:101},{id:102}];
      await call('Page.navigate',{url:origin+'/configuration'});await until('!!('+resetButton+')');
      assert.equal(await evaluate(resetButton+'.disabled'),true,'paused exposure still blocks reset');
      assert.ok(await evaluate('document.body.innerText.includes("Hay 2 posiciones propias abiertas. Cerrá las posiciones antes de resetear.")'));
      assert.equal(capitalBaseWrites.length,1);
      Object.assign(f,originalFinancialFixture);
      liveMaximum=previousMaximum;
      const financialCases = [
        {name:'zero-paper',mode:'PAPER',today:0,capital:{initialEquity:1000,realizedCapital:1000,botEquity:1000,cashFreeCapital:1000,reservedMargin:0,netPnl:0,unrealizedPnl:0,accumulatedPnl:0,feesAccumulated:0,fundingAccumulated:0,peakBotEquity:1000,currentDrawdownUsd:0,currentDrawdownPct:0}},
        {name:'positive-paper',mode:'PAPER',today:21.27,capital:{initialEquity:2885,netPnl:19.95085042,accumulatedPnl:28.221234,botEquity:2913.221234,dailyStartBotEquity:2890,peakBotEquity:2920,currentDrawdownUsd:-6.778766,currentDrawdownPct:-6.778766/2920*100}},
        {name:'negative-live',mode:'LIVE',today:-12.4,capital:{initialEquity:2885,netPnl:-12.4,accumulatedPnl:-20.2,botEquity:2864.8,dailyStartBotEquity:2900,peakBotEquity:3000,currentDrawdownUsd:-135.2,currentDrawdownPct:-135.2/3000*100,drawdownPct:99}},
        {name:'peak-denominator',mode:'PAPER',today:20.73,capital:{initialEquity:2885,botEquity:2901,netPnl:17.78,unrealizedPnl:-1.78,accumulatedPnl:16,peakBotEquity:2920,currentDrawdownUsd:-19,currentDrawdownPct:-19/2920*100}},
        {name:'negative-zero',mode:'PAPER',today:0,capital:{currentDrawdownUsd:-0,currentDrawdownPct:-0}},
        {name:'rounded-zero',mode:'PAPER',today:0,capital:{currentDrawdownUsd:-.004,currentDrawdownPct:-.0001}},
        {name:'missing-drawdown',mode:'LIVE',today:21.27,capital:{currentDrawdownUsd:undefined,currentDrawdownPct:undefined,drawdownPct:8}},
        {name:'missing-base',mode:'PAPER',today:21.27,capital:{initialEquity:undefined,netPnl:19.95,accumulatedPnl:28.22}},
        {name:'zero-base',mode:'PAPER',today:0,capital:{initialEquity:0,netPnl:19.95,accumulatedPnl:28.22}},
        {name:'invalid-base',mode:'PAPER',today:0,capital:{initialEquity:'invalid',netPnl:19.95,accumulatedPnl:28.22}},
        {name:'large-live',mode:'LIVE',today:-12345.67,capital:{initialEquity:123456789000,realizedCapital:123469134678.9,botEquity:123469134580.14,cashFreeCapital:123468134678.9,reservedMargin:1000000,netPnl:12345678.9,unrealizedPnl:-98.76,accumulatedPnl:12345580.14,feesAccumulated:9876.54,fundingAccumulated:-12.34,peakBotEquity:123469146925.81,currentDrawdownUsd:-12345.67,currentDrawdownPct:-12345.67/123469146925.81*100}},
        {name:'pending-live',mode:'LIVE',today:undefined,capital:{accountingStatus:'PARTIALLY_VALUED',netPnl:null,unrealizedPnl:0,accumulatedPnl:null,feesAccumulated:null,fundingAccumulated:0,currentDrawdownUsd:null,currentDrawdownPct:null}},
        {name:'missing-timestamp',mode:'PAPER',today:0,asOf:null,capital:{}},
      ];
      for (const fixture of financialCases) {
        Object.assign(f,originalFinancialFixture,{mode:fixture.mode,asOf:Object.hasOwn(fixture,'asOf')?fixture.asOf:'2026-10-04T01:02:03.000Z',capital:{...originalFinancialFixture.capital,...fixture.capital,closedNetPnlToday:fixture.today},finances:{selected:{realizedPnlToday:fixture.today}}});
        await call('Page.navigate',{url:origin+'/'});
        await until('!!document.querySelector(".financial-card")');
        for(const width of [1920,1440,1280,1024,768,390]) {
          await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
          await pause(70);
          await checkFinancialCard(width);
          await checkPageFlow('/',width);
          if(process.env.QA_SCREENSHOT_DIR) {
            const clip=await evaluate('(()=>{const r=document.querySelector(".financial-card").getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()');
            const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
            await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'financial-'+fixture.name+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
          }
        }
      }
      Object.assign(f,originalFinancialFixture);

      const savedExit=structuredClone(position.exitState),savedStatus=position.status;
      const reviewFixture={status:'MANUAL_REVIEW_REQUIRED',at,price:60300,firstFreshAt:at,firstFreshPrice:60300,lastKnownAt:at,lastKnownPrice:60000,fillsInferred:false};
      position.exitState={...savedExit,recovery:reviewFixture};f.positions=[position];
      await call('Page.navigate',{url:origin+'/'});await until('document.body.innerText.includes("Revisión requerida")');
      for(const width of [1920,1440,1280,1024,768,390]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
        await evaluate('[...document.querySelectorAll(".positions-card button")].find(e=>e.textContent.trim()==="Detalle").click()');
        await until('!!document.querySelector(".position-detail .alert button")');
        assert.equal(await evaluate('(() => {const alert=document.querySelector(".position-detail .alert");return alert.querySelector("button").getBoundingClientRect().top-alert.querySelector("p").getBoundingClientRect().bottom>=12;})()'),true,'review detail action spacing '+width);
        if(process.env.QA_SCREENSHOT_DIR){const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'review-notice-'+width+'.png'),Buffer.from(shot.data,'base64'));}
        await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
        await evaluate('[...document.querySelectorAll(".positions-card button")].find(e=>e.textContent.trim()==="Resolver revisión").click()');
        await until('!!document.querySelector(".paper-review-options")');
        await checkTimestamps('paper review '+width);
        assert.equal(await evaluate('document.querySelector(".paper-review-modal").scrollWidth<=document.querySelector(".paper-review-modal").clientWidth+2'),true,'review modal fits '+width);
        assert.equal(await evaluate('[...document.querySelectorAll(".paper-review-options,.paper-review-options>label,.paper-review-modal .modal-body")].every(e=>e.scrollWidth<=e.clientWidth+2)'),true,'review content fits '+width);
        assert.equal(await evaluate('[...document.querySelectorAll(".paper-review-options input")].every(e=>e.getBoundingClientRect().width<=20)'),true,'review choices retain compact controls '+width);
        assert.equal(await evaluate('[...document.querySelectorAll(".paper-review-options input")].map(e=>e.value).join(",")'),'CONTINUE,CLOSE');
        assert.equal(await evaluate('document.querySelector(".paper-review-modal").innerText.includes("sin fills retroactivos")'),true);
        if(process.env.QA_SCREENSHOT_DIR){const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'paper-review-'+width+'.png'),Buffer.from(shot.data,'base64'));}
        await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
      }
      for(const action of ['CONTINUE','CLOSE']){
        position.exitState={...savedExit,recovery:structuredClone(reviewFixture)};position.status='OPEN_PROTECTED';f.positions=[position];f.asOf=new Date().toISOString();
        await call('Page.navigate',{url:origin+'/'});await until('document.body.innerText.includes("Revisión requerida")');
        await evaluate('[...document.querySelectorAll(".positions-card button")].find(e=>e.textContent.trim()==="Resolver revisión").click()');await until('!!document.querySelector(".paper-review-options")');
        await evaluate('document.querySelector(".paper-review-options input[value='+action+']").click()');
        const before=reviewRequests.length;
        await evaluate('[...document.querySelectorAll(".paper-review-modal button")].find(e=>e.textContent.startsWith("Confirmar")).click();[...document.querySelectorAll(".paper-review-modal button")].find(e=>e.textContent.startsWith("Confirmar")).click()');
        await until('!document.querySelector(".paper-review-modal")');assert.equal(reviewRequests.length,before+1,'one explicit resolution request');assert.equal(reviewRequests.at(-1).action,action);
        assert.equal(position.quantity,.01);assert.equal(position.currentStop,60050);
      }
      position.exitState=savedExit;position.status=savedStatus;Object.assign(f,originalFinancialFixture);

      for (const state of ['RUNNING', 'PAUSED', 'STOPPED']) {
        f.state = state;
        await call('Page.navigate', { url: origin + '/configuration' });
        const profileSelect = '[...document.querySelectorAll("select")].find(e=>e.getAttribute("aria-label")==="Perfil de riesgo")';
        await until('!!(' + profileSelect + ')');
        assert.equal(await evaluate('(' + profileSelect + ').disabled'), state !== 'STOPPED', 'profile edit requires STOPPED, including with open positions');
        assert.equal(await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Guardar cambios").matches(":disabled")'), state !== 'STOPPED');
        assert.equal(await evaluate('document.body.innerText.includes("Para guardar el perfil, usá STOP y esperá a que el motor esté Detenido.")'), true);
        assert.equal(await evaluate('document.body.innerText.includes("PAUSE no alcanza")'), false);
        assert.equal(await evaluate('document.body.innerText.includes("Policy efectiva guardada")'), false);
      }
      // Real React controls and reload against the synthetic API only. No bot/DB writes.
      const settingsContext={mode:f.mode,policy:f.policy,state:f.state,asOf:f.asOf};
      f.mode='PAPER';f.state='STOPPED';f.policy=structuredClone(p);f.asOf=new Date().toISOString();
      await call('Page.navigate',{url:origin+'/configuration'});await until('!!document.querySelector("[name=allocatedCapital]")');
      await evaluate('document.querySelectorAll("details").forEach(e=>e.open=true)');
      const expectedSettings=[...['allocatedCapital',...Object.entries(settingsSchema.rootSections).filter(([key])=>key!=='live').flatMap(([,keys])=>keys)].map(key=>({path:key,value:p[key],meta:settingsSchema.futuresFields[key]}))];
      for(const [name,policy] of Object.entries(p.strategyPolicies))expectedSettings.push(...settingsSchema.strategyEntries(name,policy).map(([key,value])=>({path:`strategyPolicies.${name}.${key}`,value,meta:settingsSchema.strategyField(key,value,name)})));
      const actualSettings=await evaluate('[...document.querySelectorAll("input[name],select[name]")].map(e=>({name:e.name,value:e.type==="checkbox"?e.checked:e.value,disabled:e.disabled}))');
      for(const {path,value,meta} of expectedSettings){
        const actual=actualSettings.filter(e=>e.name===path);assert.equal(actual.length,1,path+' rendered once');
        assert.equal(typeof value==='number'?Number(actual[0].value.replace(',','.')):actual[0].value,typeof value==='number'?value*(meta.scale||1):value,path+' binding and displayed unit');
        if(meta.readOnly)assert.equal(actual[0].disabled,true,path+' mandatory policy flag cannot be disabled');
      }
      for(const [width,mobile] of [[1440,false],[390,true]]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile});
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'expanded settings responsive '+width);
      }
      async function changeSetting(name,value){
        await evaluate(`(()=>{const e=[...document.querySelectorAll('[name]')].find(e=>e.name===${JSON.stringify(name)});if(e.type==='checkbox'){if(e.checked!==${JSON.stringify(value)})e.click();}else{Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));}})()`);
      }
      const beforeFingerprint=f.policy.policyFingerprint;
      for(const [name,value] of [['strategyPolicies.BREAKOUT.enabled',false],['strategyPolicies.TREND_PULLBACK.minScore','61'],['strategyPolicies.TREND_PULLBACK.partialFraction','34'],['maxFundingAbs','0,123456789'],['dynamicScoreEnabled',false],['reinvestmentMode','OFF']])await changeSetting(name,value);
      await evaluate('[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="Guardar cambios").click()');
      await until('document.body.innerText.includes("Configuración Futuros guardada.")');
      const uiSave=capitalBaseWrites.at(-1);assert.equal(uiSave.revision,1);
      assert.equal(uiSave.policy.strategyPolicies.BREAKOUT.enabled,false);assert.equal(uiSave.policy.strategyPolicies.TREND_PULLBACK.minScore,61);assert.equal(uiSave.policy.strategyPolicies.TREND_PULLBACK.partialFraction,.34);
      assert.equal(uiSave.policy.maxFundingAbs,.00123456789);assert.equal(uiSave.policy.dynamicScoreEnabled,false);assert.equal(uiSave.policy.reinvestmentMode,'OFF');
      assert.equal('exitRules' in uiSave.policy,false);assert.equal('algorithmContract' in uiSave.policy,false);assert.equal('policyFingerprint' in uiSave.policy,false);
      assert.notEqual(f.policy.policyFingerprint,beforeFingerprint);
      await call('Page.navigate',{url:origin+'/configuration'});await until('!!document.querySelector("[name=allocatedCapital]")');
      for(const [name,value] of [['strategyPolicies.BREAKOUT.enabled',false],['strategyPolicies.TREND_PULLBACK.minScore','61'],['strategyPolicies.TREND_PULLBACK.partialFraction','34'],['maxFundingAbs','0,123456789'],['dynamicScoreEnabled',false],['reinvestmentMode','OFF']]){
        assert.equal(await evaluate(`(()=>{const e=[...document.querySelectorAll('[name]')].find(e=>e.name===${JSON.stringify(name)});return e.type==='checkbox'?e.checked:e.value;})()`),value,name+' round-trip');
      }
      Object.assign(f,settingsContext);
      await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      async function checkFinancialCard(width) {
        const rendered = await evaluate(`(() => {
          const card=document.querySelector('.financial-card');
          const metrics=Object.fromEntries([...card.querySelectorAll('.metric')].map(e=>[e.querySelector('span').textContent,{value:e.querySelector('strong').textContent,tone:e.className}]));
          const stats=Object.fromEntries([...card.querySelectorAll('dl>div')].map(e=>[e.querySelector('dt').textContent,{value:e.querySelector('dd').firstChild.textContent,tone:e.querySelector('dd').className}]));
          return {metrics,stats,title:card.querySelector('h2').textContent,description:card.querySelector('.card-head p').textContent,asOf:card.querySelector('time')?.dateTime||null,time:card.querySelector('time')?.textContent||null,
            columns:getComputedStyle(card.querySelector('.financial-overview')).gridTemplateColumns.split(' ').length,
            heroSize:parseFloat(getComputedStyle(card.querySelector('.financial-hero>strong')).fontSize),operatingSize:parseFloat(getComputedStyle(card.querySelector('.financial-operating .metric>strong')).fontSize),
            operatingCount:card.querySelectorAll('.financial-operating .metric').length,
            heroIsSeparate:card.querySelector('.financial-overview').firstElementChild.classList.contains('financial-hero'),
            resultColumns:getComputedStyle(card.querySelector('.financial-results')).gridTemplateColumns.split(' ').length,
            resultPanels:[...card.querySelectorAll('.financial-results>div')].map(e=>{const s=getComputedStyle(e),box=e.getBoundingClientRect(),label=e.querySelector('dt').getBoundingClientRect(),value=e.querySelector('dd').getBoundingClientRect();return{height:box.height,left:box.left,top:box.top,labelLeft:label.left,valueLeft:value.left,labelBottom:label.bottom,valueTop:value.top,padding:parseFloat(s.paddingLeft),border:s.borderTopWidth,background:s.backgroundColor};}),
            previousTitles:[...document.querySelectorAll('main h2')].filter(e=>['Capital y resultado','Rendimiento'].includes(e.textContent)).length,
            overflow:[card,...card.querySelectorAll('.metric,dl>div')].some(e=>e.scrollWidth>e.clientWidth+2)};
        })()`);
        const c=f.capital, asset=f.settlementAsset;
        assert.equal(rendered.title,'Capital y rendimiento');
        assert.equal(rendered.previousTitles,0,'replaced both financial sections');
        assert.equal(rendered.columns,width>700?2:1,'hero and operating composition '+width);
        assert.equal(rendered.heroIsSeparate,true,'equity is a standalone hero, not a fourth peer stat');
        assert.equal(rendered.operatingCount,3);
        assert.equal(rendered.resultColumns,width>700?3:1,'result panels responsive columns '+width);
        assert.equal(rendered.resultPanels.length,3,'one contained panel per result metric');
        assert.ok(await evaluate(`(()=>{const panels=[...document.querySelectorAll('.financial-results>div')];return document.querySelectorAll('.financial-result-note').length===0&&panels.every(panel=>panel.children.length===2&&panel.querySelector('dd').children.length<=1&&!panel.textContent.includes('Realizado + flotante')&&!panel.textContent.includes('Desde 00:00 UTC'));})()`),'result panels retain their titles and amounts with only an optional secondary percentage '+width);
        const returns=await evaluate(`(()=>{const panels=[...document.querySelectorAll('.financial-results>div')];return panels.map(panel=>{const value=panel.querySelector('dd'),pct=value.querySelector('.financial-result-percent');return pct?{text:pct.textContent,smaller:parseFloat(getComputedStyle(pct).fontSize)<parseFloat(getComputedStyle(value).fontSize),sameColor:getComputedStyle(pct).color===getComputedStyle(value).color,below:pct.getBoundingClientRect().top>value.getBoundingClientRect().top,fontVariant:getComputedStyle(pct).fontVariantNumeric}:null;});})()`);
        for(const [index,result] of [c.netPnl,c.accumulatedPnl].entries()){
          const pct=measurementReturnPct(result,c.initialEquity);
          if(pct===null)assert.equal(returns[index],null,'missing canonical base/result hides return '+width);
          else{
            assert.equal(returns[index].text,signedNumber(pct,'%'));
            assert.ok(returns[index].smaller&&returns[index].sameColor&&returns[index].below,'percentage is secondary, signed and below USDT '+width);
            assert.ok(returns[index].fontVariant.includes('tabular-nums'));
          }
        }
        const drawdownPct=drawdownDisplayValue(c.currentDrawdownPct);
        if(drawdownPct===null)assert.equal(returns[2],null,'missing canonical drawdown stays unavailable '+width);
        else{
          assert.equal(returns[2].text,signedNumber(drawdownPct,'%'),'API percentage is used without initial-capital or Risk fallback '+width);
          assert.ok(returns[2].smaller&&returns[2].sameColor&&returns[2].below,'drawdown percent uses the same secondary style '+width);
        }
        assert.equal(await evaluate('document.body.innerText.includes("Resultado de hoy · UTC")'),false);
        assert.equal(await evaluate('[...document.querySelectorAll(".financial-results dt")].find(e=>e.textContent==="Drawdown actual").title'),'Caída del patrimonio actual respecto del máximo alcanzado durante la medición.');
        assert.ok(await evaluate(`(()=>{const sub=document.querySelector('.financial-hero>small');return sub?.textContent==='Resultado realizado + flotante actual'&&getComputedStyle(sub).textOverflow!=='ellipsis'&&sub.scrollWidth<=sub.clientWidth+1;})()`),'equity explanation remains fully visible '+width);
        assert.ok(await evaluate('(()=>{const labels=[...document.querySelectorAll(".financial-card dt,.financial-operating .metric>span")].filter(e=>["Flotante actual","Resultado realizado","Resultado total","Drawdown actual"].includes(e.textContent));return labels.length===4&&labels.every(e=>getComputedStyle(e).textOverflow!=="ellipsis"&&e.scrollWidth<=e.clientWidth+1);})()'),'all four renamed labels remain fully visible '+width);
        for(const panel of rendered.resultPanels){
          assert.ok(Math.abs(panel.height-rendered.resultPanels[0].height)<1,'result panels equal height '+width);
          assert.ok(panel.padding>=18,'result panels have internal breathing room');
          assert.equal(panel.border,'1px','result panels have a subtle boundary');
          assert.notEqual(panel.background,'rgba(0, 0, 0, 0)','result panels have a contained surface');
          assert.ok(Math.abs(panel.labelLeft-panel.valueLeft)<1,'result labels and values align');
          assert.ok(panel.valueTop-panel.labelBottom>=9,'result value appears below its label');
          if(width>700)assert.ok(Math.abs(panel.top-rendered.resultPanels[0].top)<1,'desktop result panels align');
        }
        assert.ok(rendered.heroSize>rendered.operatingSize*1.35,'equity typography dominates '+width);
        assert.equal(rendered.overflow,false,'financial values fit '+width);
        assert.equal(rendered.asOf,f.asOf,'uses financial asOf, not response time');
        assert.equal(rendered.time,dataTimestamp(f.asOf));
        assert.equal(await evaluate('document.querySelector(".scanner-last-scan .data-timestamp").dateTime'),f.scan.last,'scan retains its actual completion time');
        assert.equal(await evaluate('document.querySelector(".scanner-last-scan .data-timestamp").textContent'),dataTimestamp(f.scan.last),'Scanner uses the same visible update format');
        assert.ok(await evaluate('document.querySelector(".scanner-last-scan .data-timestamp").title.includes("Último escaneo completado")'),'scan source remains available in tooltip');
        assert.equal(await evaluate('document.querySelectorAll(".system-status-card .data-timestamp").length'),f.asOf?1:0,'one timestamp per health card, without inventing missing time');
        assert.equal(await evaluate('!!document.querySelector(".system-status-list .data-timestamp")'),false,'no internal REST timestamp');
        assert.equal(await evaluate('document.querySelector(".scanner-last-scan .metadata-caption")===null'),true,'scanner caption removed without replacement');
        assert.equal(await evaluate('document.querySelector(".financial-operating h3")===null'),true,'operating title removed without replacement');
        assert.equal(await evaluate('(()=>{const rows=[...document.querySelectorAll(".financial-operating .metric")];return rows.every(e=>Math.abs(e.querySelector("span").getBoundingClientRect().left-rows[0].querySelector("span").getBoundingClientRect().left)<1&&Math.abs(e.querySelector("strong").getBoundingClientRect().right-rows[0].querySelector("strong").getBoundingClientRect().right)<1);})()'),true,'operating values and labels aligned '+width);
        assert.equal(await evaluate('getComputedStyle(document.querySelector(".data-metadata")).gap'),'12px','shared badge/timestamp spacing');
        const timestamps=await evaluate('[...document.querySelectorAll(".data-timestamp")].map(e=>({text:e.textContent,fontSize:getComputedStyle(e).fontSize,fontWeight:getComputedStyle(e).fontWeight,lineHeight:getComputedStyle(e).lineHeight,color:getComputedStyle(e).color}))');
        for(const timestamp of timestamps) {
          assert.match(timestamp.text,/^Actualizado \d{2}:\d{2}:\d{2}$/);
          assert.equal(timestamp.fontSize,'12px'); assert.equal(timestamp.fontWeight,'400'); assert.equal(timestamp.lineHeight,'18px');
          assert.equal(timestamp.color,timestamps[0].color,'shared timestamp styling');
        }
        assert.ok(rendered.description.includes('resultado de la medición actual'));
        for(const [label,value]of Object.entries({'Patrimonio del bot':c.botEquity,'Capital disponible':c.cashFreeCapital,'Margen reservado':c.reservedMargin})) {
          assert.equal(rendered.metrics[label].value,money(value,asset));
          assert.ok(!/positive|negative/.test(rendered.metrics[label].tone),'neutral capital '+label);
        }
        assert.equal(rendered.metrics['Flotante actual'].value,signedMoney(c.unrealizedPnl,asset));
        const floatingTone=pnlTone(c.unrealizedPnl);
        assert.equal(/positive|negative/.exec(rendered.metrics['Flotante actual'].tone)?.[0]||'',floatingTone);
        for(const [label,value]of Object.entries({'Resultado realizado':c.netPnl,'Resultado total':c.accumulatedPnl,'Drawdown actual':drawdownDisplayValue(c.currentDrawdownUsd)})) {
          assert.equal(rendered.stats[label].value,signedMoney(value,asset));
          assert.equal(rendered.stats[label].tone,pnlTone(value),'semantic PnL color '+label);
        }
        assert.notEqual(rendered.stats['Drawdown actual'].tone,'positive','drawdown never uses green');
        for(const [label,value]of Object.entries({'Capital inicial':c.initialEquity,'Capital realizado':c.realizedCapital,'Comisiones acumuladas':c.feesAccumulated})) {
          assert.equal(rendered.stats[label].value,label==='Comisiones acumuladas'&&c.accountingStatus==='PARTIALLY_VALUED'?'Valoración pendiente':money(value,asset));
          assert.equal(rendered.stats[label].tone,'','secondary amounts neutral '+label);
        }
        assert.equal(rendered.stats['Funding acumulado'].value,signedMoney(c.fundingAccumulated,asset));
        assert.equal(rendered.stats['Funding acumulado'].tone,'','funding is neutral, sign remains visible');
      }
      connectionsConfigured=true;
      await call('Page.navigate',{url:origin+'/connections'});
      await until('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Verificar conexión")');
      for(const width of [1920,1440,1280,1024,768,390]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(70);
        await checkConnectionModals(width,true);
        if(width>1100){
          assert.equal(await evaluate('Math.abs(document.querySelectorAll(".connection-card")[0].getBoundingClientRect().height-document.querySelectorAll(".connection-card")[1].getBoundingClientRect().height)<1'),true,'configured cards equal height');
          assert.equal(await evaluate('Math.abs(document.querySelectorAll(".connection-actions>button")[0].getBoundingClientRect().top-document.querySelectorAll(".connection-card")[1].querySelector(".connection-actions>button").getBoundingClientRect().top)<1'),true,'principal actions aligned');
          assert.equal(await evaluate('Math.abs(document.querySelectorAll(".connection-card .badge")[0].getBoundingClientRect().top-document.querySelectorAll(".connection-card .badge")[1].getBoundingClientRect().top)<1'),true,'badges aligned');
        }
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'configured connections '+width);

        if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'connections-configured-'+width+'.png'),Buffer.from(shot.data,'base64'));}
      }
      async function fillEditor(values) {
        await evaluate('(()=>{const fields=[...document.querySelectorAll(".connection-modal input")].filter(x=>x.type!=="checkbox");const values='+JSON.stringify(values)+';fields.forEach((field,i)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,values[i]);field.dispatchEvent(new Event("input",{bubbles:true}));});})()');
      }
      await evaluate('document.querySelectorAll(".connection-card")[0].querySelectorAll("button")[1].click()');
      await until('!!document.querySelector(".connection-modal")');
      await fillEditor(['TEST_PUBLIC_KEY','TEST_NEW_SECRET']);
      await evaluate('document.querySelector(".connection-modal form").requestSubmit()');
      await until('document.querySelector(".connection-modal [aria-busy=true]")!==null');
      assert.equal(await evaluate('document.querySelector(".connection-modal button[type=submit]").disabled'),true,'saving locks submit');
      await until('!!document.querySelector(".connection-modal [role=alert]")');
      assert.equal(binanceSaves,1);
      await evaluate('document.querySelector(".connection-modal form").requestSubmit();document.querySelector(".connection-modal form").requestSubmit()');
      await until('!document.querySelector(".connection-modal")');
      assert.equal(binanceSaves,2,'one request per save, no duplicate');
      await until('document.body.innerText.includes("Credenciales guardadas.")');
      await evaluate('document.querySelectorAll(".connection-card")[1].querySelectorAll("button")[1].click()');
      await until('!!document.querySelector(".connection-modal")');
      await fillEditor(['TEST_BOT_TOKEN','TEST_CHAT']);
      await evaluate('document.querySelector(".connection-modal form").requestSubmit()');
      await until('!document.querySelector(".connection-modal")');
      assert.equal(telegramSaves,1);
      for(const i of [0,1]) {
        await evaluate('document.querySelectorAll(".connection-card")['+i+'].querySelectorAll("button")[2].click()');
        await until('!!document.querySelector("[role=dialog]")');
        assert.equal(await evaluate('document.querySelector("[role=dialog] .button.danger").textContent'),'Eliminar');
        await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(x=>x.textContent==="Cancelar").click()');
      }
      const safetyFields = ['mode', 'state', 'degradedReason', 'currentSafety', 'startup', 'executionState', 'executionIncidents'];
      const priorSafety = Object.fromEntries(safetyFields.map(key => [key, f[key]]));
      const pendingOrder = { localOrderId: 62, symbol: 'FILUSDT', operation: 'SL_REPLACE', orderStatus: 'UNKNOWN',
        clientOrderId: 'BOTV3_15_SL_REPLACE_cd68…b3cd', lastLookup: { at, state: 'NOT_FOUND' }, nextRetryAt: at };
      const safetyCases = [
        { state: 'DEGRADED', safety: { state: 'BLOCKED', blocker: 'ORDER_UNCERTAIN', orders: [pendingOrder] }, copy: 'Hay una orden pendiente de verificar con Binance.' },
        { state: 'DEGRADED', safety: { state: 'VERIFYING', blocker: 'ORDER_UNCERTAIN', orders: [pendingOrder] }, copy: 'Verificando la orden con Binance' },
        { state: 'DEGRADED', safety: { state: 'CONFIRMED', blocker: null, orders: [] }, copy: 'No se pudo iniciar Futures LIVE' },
        { state: 'STOPPED', safety: { state: 'CONFIRMED', blocker: null, orders: [] }, resolved: true },
      ];
      for (const cut of safetyCases) {
        Object.assign(f, { mode: 'LIVE', state: cut.state, degradedReason: cut.resolved ? null : 'START_FAILED',
          currentSafety: cut.safety, executionState: 'CONFIRMED', executionIncidents: [],
          startup: { lastError: { code: 'ORDER_UNCERTAIN' }, resolution: cut.resolved ? { state: 'RESOLVED' } : null } });
        await call('Page.navigate', { url: origin + '/' }); await until('!!document.querySelector(".engine-card")');
        if(cut.resolved) {assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),0);continue;}
        await until('document.querySelector(".engine-card").innerText.includes('+JSON.stringify(cut.copy)+')');
        if(cut.safety.orders.length)await evaluate('document.querySelector(".engine-card .technical summary").click()');
        const text = await evaluate('document.querySelector(".engine-card").innerText');
        if (!cut.safety.blocker) assert.ok(!text.includes('Hay una orden pendiente de verificar'), 'historical START error is not a current order warning');
        if (cut.safety.orders.length) {
          assert.ok(text.includes('FILUSDT') && text.includes('SL_REPLACE') && text.includes('NOT_FOUND'));
          assert.ok(text.includes(pendingOrder.clientOrderId), 'only sanitized identifier is rendered');
        }
      }
      for (const key of safetyFields) { if (priorSafety[key] === undefined) delete f[key]; else f[key] = priorSafety[key]; }
      const priorFinancial = { mode: f.mode, policy: f.policy, capital: f.capital, asOf: f.asOf };
      const startRequests = requests.filter(x => x === '/api/engine/start').length;
      // API fixtures only. Open/cancel LIVE confirmation; never submit PLAY.
      const startCuts = [
        { name: 'initial', equity: 98, authorization: 98, operating: 98, riskBasis: 98, reserve: 0, available: 98, reinvestmentMode: 'AUTOMATIC' },
        { name: 'loss-after-stop', equity: 95, authorization: 98, operating: 95, riskBasis: 95, reserve: 0, available: 95, reinvestmentMode: 'AUTOMATIC' },
        { name: 'profit-on', equity: 105, authorization: 105, operating: 105, riskBasis: 105, reserve: 0, available: 105, reinvestmentMode: 'AUTOMATIC' },
        { name: 'profit-off', equity: 105, authorization: 98, operating: 98, riskBasis: 98, reserve: 0, available: 98, reinvestmentMode: 'OFF' },
        { name: 'reserved-margin', equity: 95, authorization: 98, operating: 95, riskBasis: 95, reserve: 20, available: 75, reinvestmentMode: 'AUTOMATIC' },
        { name: 'backend-account-constraints', equity: 95, authorization: 98, operating: 90, riskBasis: 90, reserve: 20, available: 65, reinvestmentMode: 'AUTOMATIC' },
        { name: 'estimated-equity', equity: 95, authorization: 98, operating: 95, riskBasis: 95, reserve: 0, available: 95, reinvestmentMode: 'AUTOMATIC', estimated: true },
        { name: 'unavailable-accounting', missing: true },
      ];
      for (const cut of startCuts) {
        f.mode = 'LIVE'; f.policy = { ...p, allocatedCapital: 98 }; f.asOf = new Date().toISOString();
        f.capital = cut.missing ? null : { authorizedCapital: cut.authorization, botEquity: cut.equity,
          operatingCapital: cut.operating, riskBasis: cut.riskBasis, reservedMargin: cut.reserve,
          availableCapital: cut.available, cashFreeCapital: 75, reinvestmentMode: cut.reinvestmentMode,
          botEquityEstimated: !!cut.estimated, asOf: f.asOf };
        await call('Page.navigate', { url: origin + '/' }); await until('!!document.querySelector(".engine-card")');
        await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
        await until('!!document.querySelector("[role=dialog]")');
        const summary = await evaluate('Object.fromEntries([...document.querySelectorAll("[role=dialog] .confirmation-summary > div")].map(e=>[e.querySelector("span").textContent,e.querySelector("strong").textContent]))');
        const expected = {
          'Capital':money(f.policy.allocatedCapital,'USDT'),
          'Perfil de riesgo':'Moderado','Riesgo por operación':'0,50 %',
        };
        assert.deepEqual(summary, expected, cut.name + ' shows configured capital used by preflight, profile and risk');
        const copy = await evaluate('document.querySelector("[role=dialog]").innerText');
        assert.ok(copy.includes('Iniciar Futures LIVE'));
        assert.ok(copy.includes('El bot comenzará a operar con fondos reales según la configuración actual.'));
        assert.ok(copy.includes('Se utilizarán fondos reales de Binance Futures.'));
        assert.doesNotMatch(copy,/reinversión|Capital autorizado|Patrimonio actual|Capital operativo|Base actual de riesgo|Margen reservado|Margen disponible/);
        assert.equal(await evaluate('!!document.querySelector("[role=dialog] .data-timestamp")'),false);
        const startButton='[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Iniciar LIVE")';
        assert.equal(await evaluate('('+startButton+').disabled'),true,'LIVE requires explicit confirmation');
        await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
        assert.equal(await evaluate('('+startButton+').disabled'),false);
        await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
        assert.equal(await evaluate('('+startButton+').disabled'),true);
        for (const width of [1440, 390]) {
          await call('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
          assert.equal(await evaluate('document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2'), true, cut.name + ' modal width ' + width);
          if(width===1440)assert.equal(await evaluate('document.querySelector("[role=dialog] .modal-body").scrollHeight<=document.querySelector("[role=dialog] .modal-body").clientHeight+2'),true,'compact desktop modal has no vertical scroll');
          if(width===390)assert.equal(await evaluate('getComputedStyle(document.querySelector("[role=dialog] .confirmation-summary")).gridTemplateColumns.split(" ").length'),1,'mobile summary uses one column');
        }
        await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
      }
      for(const [width,height] of [[1920,1080],[1440,1000],[1280,1000],[1024,768],[768,1024],[390,844],[390,600]]) {
        const visuals={},commonHeights={};
        for(const mode of ['LIVE','PAPER']) {
          Object.assign(f,{mode,state:'STOPPED',policy:{...p,allocatedCapital:98},asOf:new Date().toISOString(),
            capital:{authorizedCapital:105,botEquity:95,operatingCapital:90,riskBasis:89,reservedMargin:20,
              availableCapital:65,reinvestmentMode:'OFF',asOf:new Date().toISOString()}});
          await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
          await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card")');
          await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
          await until('!!document.querySelector(".live-start-modal")');
          const view=await evaluate(`(()=>{
            const dialog=document.querySelector('[role=dialog]'),body=dialog.querySelector('.modal-body'),summary=dialog.querySelector('.confirmation-summary');
            const styles=(selector,keys)=>{const s=getComputedStyle(dialog.querySelector(selector));return Object.fromEntries(keys.map(key=>[key,s[key]]));};
            const box=['padding','borderRadius','borderColor','backgroundColor','gap','display','alignItems','justifyContent'];
            const font=['fontFamily','fontSize','fontWeight','lineHeight','color'];
            const ds=getComputedStyle(dialog),r=dialog.getBoundingClientRect();
            const safety=[...body.children].filter(e=>e.matches('.alert,.check-field'));
            return {visual:{container:{width:ds.width,maxWidth:ds.maxWidth,maxHeight:ds.maxHeight,borderRadius:ds.borderRadius,border:ds.border,backgroundColor:ds.backgroundColor,overflow:ds.overflow,display:ds.display,flexDirection:ds.flexDirection},
              header:styles('.modal-header',box),title:styles('.modal-header h2',font),body:styles('.modal-body',[...box,'overflowX','overflowY','overscrollBehavior']),
              grid:styles('.confirmation-summary',box),label:styles('.confirmation-summary span',font),value:styles('.confirmation-summary strong',font),
              footer:styles('.modal-actions',[...box,'borderTop','flexWrap']),
              cancel:styles('.modal-actions .button.ghost',[...box,...font,'minHeight']),start:styles('.modal-actions .button.primary',[...box,...font,'minHeight'])},
              columns:getComputedStyle(summary).gridTemplateColumns.split(' ').length,
              commonHeight:r.height-safety.reduce((sum,e)=>sum+e.getBoundingClientRect().height,0)-safety.length*parseFloat(getComputedStyle(body).gap),
              contained:r.top>=0&&r.bottom<=innerHeight+1&&r.left>=0&&r.right<=innerWidth+1,
              horizontalOverflow:dialog.scrollWidth>dialog.clientWidth+2,verticalOverflow:body.scrollHeight>body.clientHeight+2,
              summary:Object.fromEntries([...summary.children].map(e=>[e.querySelector('span').textContent,e.querySelector('strong').textContent])),
              actions:[...dialog.querySelectorAll('.modal-actions button')].map(e=>e.textContent.trim()),checkbox:!!dialog.querySelector('input[type=checkbox]')};
          })()`);
          visuals[mode]=view.visual;
          commonHeights[mode]=view.commonHeight;
          assert.equal(view.contained,true,mode+' fits viewport '+width+'x'+height);
          assert.equal(view.horizontalOverflow,false,mode+' no horizontal scroll '+width);
          assert.equal(view.columns,width<=600?1:3,mode+' canonical responsive columns '+width);
          assert.deepEqual(view.actions,['Cancelar','Iniciar '+mode]);
          assert.equal(view.checkbox,mode==='LIVE','only LIVE requires real-funds confirmation');
          assert.deepEqual(view.summary,{
            'Capital':money(98,'USDT'),'Perfil de riesgo':'Moderado','Riesgo por operación':'0,50 %',
          },mode+' uses exactly the three canonical LIVE fields');
          assert.doesNotMatch(await evaluate('document.querySelector("[role=dialog]").innerText'),/reinversión|Capital autorizado|Patrimonio actual|Capital operativo|Base actual de riesgo|Margen reservado|Margen disponible/);
          assert.equal(await evaluate('!!document.querySelector("[role=dialog] .data-timestamp")'),false);
          if(width>=1280)assert.equal(view.verticalOverflow,false,mode+' no needless desktop scroll');
          await evaluate('document.querySelector("[role=dialog] .modal-body").scrollTop=1e6');
          assert.equal(await evaluate('(()=>{const b=document.querySelector("[role=dialog] .modal-body"),a=b.querySelector(".modal-actions");return a.getBoundingClientRect().bottom<=b.getBoundingClientRect().bottom+1;})()'),true,mode+' footer reachable by internal scroll');
          if(process.env.QA_SCREENSHOT_DIR&&((width===1440&&height===1000)||(width===390&&height===844))){
            await evaluate('document.querySelector("[role=dialog] .modal-body").scrollTop=0');
            const shot=await call('Page.captureScreenshot',{format:'png'});
            await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'play-'+mode.toLowerCase()+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
          }
          if((width===1440&&height===1000)||(width===390&&height===844)){
            await evaluate('document.querySelector("[role=dialog] .modal-body").scrollTop=0');
            await modalScreenshot('play-'+mode.toLowerCase()+'-'+width);
          }
          await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
        }
        assert.deepEqual(visuals.PAPER,visuals.LIVE,'identical container/header/spacing/grid/typography/footer/buttons '+width+'x'+height);
        if(width>=1280)assert.ok(Math.abs(commonHeights.PAPER-commonHeights.LIVE)<=1,'same compact height except the required LIVE safety blocks');
      }
      const beforeModeChange={mode:f.mode,policy:f.policy,capital:f.capital,state:f.state,asOf:f.asOf,positions:f.positions};
      environmentContexts={PAPER:{policy:{...p,allocatedCapital:98},capital:{...f.capital,botEquity:95}},
        LIVE:{policy:{...p,allocatedCapital:200},capital:{...f.capital,authorizedCapital:205,botEquity:195,operatingCapital:190,riskBasis:189,availableCapital:165}}};
      const contextsBefore=JSON.stringify(environmentContexts);f.mode='PAPER';f.positions=[];
      Object.assign(f,environmentContexts.PAPER);f.state='STOPPED';
      for(const target of ['LIVE','PAPER']){
        await call('Page.navigate',{url:origin+'/configuration'});await until('!!document.querySelector(".environment-card")');
        await evaluate('[...document.querySelectorAll(".environment-card button")].find(b=>b.textContent.startsWith('+JSON.stringify(target)+')).click()');
        await until('!!document.querySelector("[role=dialog]")');
        assert.ok(await evaluate('document.querySelector("[role=dialog]").innerText.includes('+JSON.stringify('Cambiar Futures a '+target)+')'));
        assert.ok(await evaluate('document.querySelector("[role=dialog]").innerText.includes("Esta acción no inicia operaciones.")'));
        assert.equal(await evaluate('!!document.querySelector("[role=dialog] .confirmation-summary")'),false,'environment selection is not PLAY');
        const confirm='[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cambiar entorno")';
        if(target==='LIVE'){
          assert.equal(await evaluate('('+confirm+').disabled'),true);
          await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
        }
        for(const width of [1440,390]){
          await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<600});
          assert.equal(await evaluate('(()=>{const d=document.querySelector("[role=dialog]"),r=d.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+1&&d.scrollWidth<=d.clientWidth+2;})()'),true,'switch '+target+' layout '+width);
          await modalScreenshot('switch-to-'+target.toLowerCase()+'-'+width);
        }
        if(target==='LIVE'){
          modeSwitchFailure={code:'MANAGED_POSITION_OPEN',message:'No se puede cambiar de entorno mientras existen posiciones PAPER propias abiertas o pendientes.',details:{mode:'PAPER',openPositions:1}};
          await evaluate(confirm+'.click()');await until('!!document.querySelector("[role=dialog] [role=alert]")');
          assert.equal(await evaluate('document.querySelector("[role=dialog] [role=alert] h3").textContent'),'No se puede cambiar de entorno');
          assert.equal(await evaluate('document.querySelector("[role=dialog] [role=alert] p").textContent'),modeSwitchFailure.message);
          assert.equal(f.mode,'PAPER');modeSwitchFailure=null;
          // Hold an overview taken before PUT: successful refresh must wait for it and then request the new environment.
          await new Promise(resolve=>{holdNextOverview=resolve;});
        }
        await evaluate(confirm+'.click()');await until('!document.querySelector("[role=dialog]")');
        if(heldOverview){heldOverview();heldOverview=null;}
        await until('document.querySelector(".environment-card .active").textContent.startsWith('+JSON.stringify(target)+')');
        assert.equal(f.state,'STOPPED');assert.equal(JSON.stringify(environmentContexts),contextsBefore,'selection preserves both financial contexts');
        await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".financial-card")');
        await until('[...document.querySelectorAll(".financial-card .badge")].some(b=>b.textContent.includes('+JSON.stringify(target)+'))');
        assert.equal(await evaluate('document.querySelector(".financial-hero>strong").textContent'),money(environmentContexts[target].capital.botEquity,'USDT'),'new environment values rendered');
      }
      assert.equal(modeWrites.length,3,'one rejected change and two successful changes');
      assert.ok(modeWrites.every(body=>!('policy' in body)&&!('resetInitialBalance' in body)&&body.revision===1));
      environmentContexts=null;Object.assign(f,beforeModeChange);
      assert.equal(requests.filter(x => x === '/api/engine/start').length, startRequests, 'modal and context QA sends no start requests');
      if(process.env.QA_START_MODALS==='1'){console.log('MODAL_QA_READY');await pause(30000);}
      // Synthetic local API only: exercise failure/retry without a Binance client or real START.
      f.mode='LIVE';f.state='STOPPED';f.policy={...p,allocatedCapital:98};f.asOf=new Date().toISOString();
      Object.assign(f,{state:'DEGRADED',systemHealth:'DEGRADED',degradedReason:'START_FAILED',currentSafety:{state:'CONFIRMED'},
        startup:{lastError:{code:'MARKET_NOT_READY',message:'Market WS no entregó datos multi-timeframe recientes.'}},
        activeIncident:{code:'START_FAILED',component:'START',state:'ACTIVE'},lastError:{code:'ENGINE_ERROR'},lastRecoveredIncident:{code:'OLD',recoveredAt:f.asOf}});
      await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card .start-error")');
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),1,'one active problem from overlapping backend sources');
      assert.equal(await evaluate('document.querySelector(".system-status-card").innerText.includes("Incidente")'),false,'no historical or duplicate active incident in health');
      await evaluate('document.querySelector(".engine-card .technical summary").click()');
      assert.ok(await evaluate('document.querySelector(".engine-card .technical").innerText.includes("Market WS no entregó datos multi-timeframe recientes.")'));
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),1,'detail does not add an alert');
      await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
      await until('!!document.querySelector("[role=dialog]")');
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),1,'modal owns the single visible alert');
      await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
      f.state='STOPPED';f.systemHealth='HEALTHY';delete f.activeIncident;delete f.degradedReason;
      f.system.lease={status:'HELD'};f.system.reconciliation='VERIFIED';f.market={state:'CONNECTED'};
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card")');
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),0,'historical START/lastError/recovered do not occupy dashboard');
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".system-status-row strong")].map(e=>e.textContent)'),['Precios de mercado · Futuros','Ownership de la base','Binance Futures REST','Conciliación']);
      // Standby is neutral; verification progress and an actual failed START
      // use the same canonical semantics in the topbar, card and PLAY.
      Object.assign(f,{state:'PAUSED',positions:[],systemHealth:'HEALTHY',reconciliation:{state:'NOT_REQUIRED'},market:{state:'DISCONNECTED'},currentSafety:{state:'CONFIRMED'}});
      f.system.state='ATTENTION';f.system.reconciliation='PENDING';
      await call('Page.navigate',{url:origin+'/'});await until('document.body.innerText.includes("Sistema: en espera")');
      assert.equal(await evaluate('document.querySelector(".system-status-card").innerText.includes("En espera")'),true);
      assert.equal(await evaluate('document.querySelector(".system-status-card").innerText.includes("Pendiente de inicio")'),true);
      assert.equal(await evaluate('document.querySelector(".engine-card").innerText.includes("Funcionamiento degradado")'),false);
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),0);
      Object.assign(f,{state:'STARTING',startup:{phase:'WAITING_FOR_RECONCILIATION'},reconciliation:{state:'IN_PROGRESS'},currentSafety:{state:'VERIFYING',blocker:'RECONCILIATION_REQUIRED'}});
      await call('Page.navigate',{url:origin+'/'});await until('document.querySelector(".engine-card")?.innerText.includes("Verificando estado de Binance")');
      assert.equal(await evaluate('document.body.innerText.includes("Sistema: verificando")'),true);
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),0);
      Object.assign(f,{state:'DEGRADED',systemHealth:'DEGRADED',degradedReason:'START_FAILED',
        startup:{lastError:{code:'LIVE_RECONCILIATION_REQUIRED'}},currentSafety:{state:'BLOCKED',blocker:'RECONCILIATION_REQUIRED'},
        activeIncident:{component:'START',code:'LIVE_RECONCILIATION_REQUIRED',state:'ACTIVE'},lastError:{code:'ENGINE_ERROR'},
        reconciliation:{state:'BLOCKED',blocker:'TRADES_OR_EXPOSURE_UNRESOLVED'}});
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card .start-error")');
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),1);
      assert.ok(await evaluate('document.querySelector(".engine-card .start-error").innerText.includes("Verificación de Binance pendiente")'));
      assert.equal(await evaluate('document.querySelector(".engine-card .start-error").getBoundingClientRect().width<=560'),true,'compact dashboard notice');
      await evaluate('document.querySelector(".engine-card .technical summary").click()');
      assert.equal(await evaluate('(()=>{const dd=document.querySelector(".engine-card .technical dd");return getComputedStyle(dd).textAlign==="left"&&getComputedStyle(dd).marginLeft==="0px";})()'),true,'technical code aligned vertically on the left');
      await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
      await until('!!document.querySelector("[role=dialog] .start-error")');
      assert.equal(await evaluate('document.querySelectorAll(".engine-card [role=alert]").length'),1);
      assert.ok(await evaluate('document.querySelector("[role=dialog] .start-error").innerText.includes("No se pudo iniciar Futures LIVE")'));
      assert.equal(await evaluate('document.querySelector("[role=dialog] .technical").open'),false);
      await evaluate('document.querySelector("[role=dialog] .technical summary").click()');
      assert.ok(await evaluate('document.querySelector("[role=dialog] .technical").innerText.includes("RECONCILIATION_REQUIRED")'));
      assert.equal(await evaluate('document.querySelectorAll("[role=dialog] .technical [role=alert]").length'),0);
      await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
      f.state='STOPPED';f.systemHealth='HEALTHY';f.system.state='OPERATIONAL';delete f.reconciliation;delete f.activeIncident;delete f.degradedReason;
      delete f.system.lease;delete f.system.reconciliation;delete f.market;
      delete f.startup;delete f.lastError;delete f.lastRecoveredIncident;delete f.currentSafety;
      startFailure='PRIVATE_VALIDATION_REQUIRED';startDelay=800;
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card")');
      await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
      await until('!!document.querySelector("[role=dialog]")');
      await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
      const begin='[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Iniciar LIVE")';
      await evaluate('(()=>{const b='+begin+';b.click();b.click();})()');
      await until('[...document.querySelectorAll("[role=dialog] button")].some(b=>b.textContent.trim()==="Iniciando…"&&b.disabled)');
      await until('!!document.querySelector(".start-error")');
      assert.equal(requests.filter(x=>x==='/api/engine/start').length,startRequests+1,'double click sends one START');
      assert.equal(startConfirmations.at(-1).confirmLive,true);
      assert.ok((await evaluate('document.querySelector(".start-error").innerText')).includes('Binance todavía está validando la conexión.'));
      assert.equal(await evaluate('document.querySelector(".start-error details").open'),false);
      assert.equal(await evaluate('!!document.querySelector(".start-error > .error-state")'),false);
      startFailure={code:'MARKET_NOT_READY',message:'Market WS no entregó datos multi-timeframe recientes.'};
      await evaluate(begin+'.click()');
      await until('!document.querySelector(".start-error")');
      assert.ok(await evaluate('[...document.querySelectorAll("[role=dialog] [role=status]")].some(e=>e.textContent.includes("Preparando datos de mercado"))'));
      await until('!!document.querySelector(".start-error")');
      assert.ok(await evaluate('document.querySelector(".start-error").textContent.includes("Los datos de mercado todavía no están actualizados.")'));
      assert.equal(await evaluate('document.querySelectorAll(".start-error [role=alert],.start-error .error-state").length'),0,'one compact error, no nested red notices');
      for(const width of [1440,390]) {
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
        const compactHeight=await evaluate('document.querySelector("[role=dialog]").getBoundingClientRect().height');
        assert.equal(await evaluate('document.querySelectorAll("[role=dialog] [role=alert]").length'),1);
        if(width===1440)assert.equal(await evaluate('document.querySelector(".modal-body").scrollHeight<=document.querySelector(".modal-body").clientHeight+2'),true,'normal compact error does not add desktop scrolling');
        await evaluate('document.querySelector(".start-error summary").click()');
        assert.ok(await evaluate('document.querySelector(".start-error details").innerText.includes("Market WS no entregó datos multi-timeframe recientes.")'));
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2&&document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth'),true,'detail wraps at '+width);
        await evaluate('document.querySelector(".start-error summary").click()');
        assert.equal(await evaluate('Math.abs(document.querySelector("[role=dialog]").getBoundingClientRect().height-'+compactHeight+')<2'),true,'collapse restores compact height');
      }
      startFailure=null;
      await evaluate('(()=>{const b='+begin+';b.click();b.click();})()');
      await until('!document.querySelector(".start-error")');
      assert.equal(await evaluate('[...document.querySelectorAll("[role=dialog] button")].some(b=>b.textContent.trim()==="Iniciando…"&&b.disabled)'),true);
      await until('!document.querySelector("[role=dialog]")');
      assert.equal(requests.filter(x=>x==='/api/engine/start').length,startRequests+3,'each retry sends one fresh START');
      assert.equal(f.state,'RUNNING');startDelay=0;f.state='STOPPED';
      f.policy={...f.policy,allocatedCapital:98.13};
      const capitalInput = `document.querySelector('input[aria-label="Capital asignado"]')`;
      await call('Page.navigate',{url:origin+'/configuration'});await until('!!'+capitalInput);
      const maximumButton='[...document.querySelectorAll("button")].find(b=>b.textContent==="Usar máximo disponible")';
      assert.equal(await evaluate(maximumButton+'.disabled'),true,'unconfirmed capital cannot be applied');
      assert.equal(await evaluate(`Number(${capitalInput}.value.replace(',','.'))`),98.13,'persisted capital survives unavailable Binance balance');
      await evaluate(`(()=>{const e=${capitalInput};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"96");e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await until(capitalInput+'.value==="96"');
      liveMaximum={settlementAsset:'USDT',walletBalance:98.11792171,accountEquity:98.46890767,
        accountAvailable:56.59573719,ownedReservedMargin:41.542956,maxAssignableCapital:98.11,observedAt:new Date().toISOString()};
      await until(maximumButton+' && !'+maximumButton+'.disabled');
      assert.equal(await evaluate(capitalInput+'.value'),'96','automatic capital refresh preserves unsaved draft');
      const writesBeforeUnverified=capitalBaseWrites.length;
      configReadFailure={code:'DATABASE_UNAVAILABLE',message:'No se pudo confirmar la configuración.'};
      await until('document.body.innerText.includes("Configuración pendiente de verificación")');
      assert.equal(await evaluate(`!!${capitalInput}||!!document.querySelector('select[aria-label="Perfil de riesgo"]')`),false,'failed authoritative read removes editable fields');
      assert.ok(await evaluate('document.body.innerText.includes("Capital asignado: —")&&document.body.innerText.includes("Perfil: —")'));
      assert.equal(capitalBaseWrites.length,writesBeforeUnverified);
      configReadFailure=null;
      await until('!!'+capitalInput);
      assert.equal(await evaluate(capitalInput+'.value'),'96');
      configurationPolicy={};
      await until('document.body.innerText.includes("Configuración pendiente de verificación")');
      assert.equal(await evaluate('document.querySelectorAll(".content input,.content select").length'),0,'incomplete policy never renders merged defaults');
      configurationPolicy=null;
      await until('!!'+capitalInput);
      assert.equal(await evaluate(capitalInput+'.value'),'96','incomplete responses preserve the authoritative draft');
      startFailure={code:'LIVE_PREFLIGHT_FAILED',message:'Capital configurado superior al máximo utilizable de Binance.',
        details:{checks:[{code:'ALLOCATED_CAPITAL',ok:false,details:{...liveMaximum,allocatedCapital:98.13}}]}};
      await call('Page.navigate',{url:origin+'/configuration'});await until('document.body.innerText.includes("Máximo asignable:")');
      assert.ok(await evaluate('document.body.innerText.includes("98,11 USDT")&&document.body.innerText.includes("56,59573719 USDT")'));
      const savesBeforeMaximum=capitalBaseWrites.length;
      await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent==="Usar máximo disponible").click()');
      await until(`Number(document.querySelector('input[aria-label="Capital asignado"]')?.value.replace(',','.'))===98.11`);
      assert.equal(capitalBaseWrites.length,savesBeforeMaximum,'settings loads a draft maximum without saving or starting');
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-card")');
      await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").click()');
      await until('!!document.querySelector("[role=dialog]")');
      await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
      await evaluate(begin+'.click()');await until('!!document.querySelector(".start-capital-details")');
      assert.ok(await evaluate('document.querySelector(".start-capital-details").textContent.includes("98,13 USDT")&&document.querySelector(".start-capital-details").textContent.includes("98,11 USDT")'));
      for(const width of [1440,390]) {
        await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<600});
        assert.equal(await evaluate('(()=>{const box=document.querySelector(".start-error"),r=e=>e.getBoundingClientRect(),parts=[...box.children];return parts.every((e,i)=>!i||r(parts[i-1]).bottom<=r(e).top+1)&&r(box).bottom<=r(document.querySelector(".modal-actions")).top&&box.scrollWidth<=box.clientWidth;})()'),true,'start error has no overlapping content at '+width);
      }
      await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      const attemptsBeforeMaximum=requests.filter(x=>x==='/api/engine/start').length;
      await evaluate('[...document.querySelectorAll(".start-error button")].find(b=>b.textContent==="Usar máximo disponible").click()');
      await until('!document.querySelector(".start-error")&&document.querySelector("[role=dialog] .confirmation-summary").textContent.includes("98,11 USDT")');
      const maximumSave=capitalBaseWrites.at(-1);
      assert.deepEqual(maximumSave.policy,{allocatedCapital:98.11});assert.equal(maximumSave.resetInitialBalance,undefined);
      assert.equal(requests.filter(x=>x==='/api/engine/start').length,attemptsBeforeMaximum,'applying maximum never automatically starts LIVE');
      assert.equal(await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").checked'),false,'capital change requires new LIVE confirmation');
      await evaluate('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent.trim()==="Cancelar").click()');
      startFailure=null;liveMaximum=null;
      Object.assign(f, priorFinancial);
      await call("Page.navigate", { url: origin + "/" });
      await until('!!document.querySelector(".engine-card")');
      await evaluate(
        '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="PLAY").click()',
      );
      await until('!!document.querySelector("[role=dialog]")');
      assert.equal(
        await evaluate(
          'document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2',
        ),
        true,
      );
      await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
      f.state = 'RUNNING';
      f.runningSince = new Date(Date.now()-8077000).toISOString();
      f.asOf = new Date().toISOString();
      const timerMode = f.mode;
      for(const mode of ['PAPER','LIVE']) {
        f.mode=mode;
        await call('Page.navigate',{url:origin+'/'});
        await until('!!document.querySelector(".engine-runtime strong")');
        const first=await evaluate('document.querySelector(".engine-runtime strong").textContent');
        assert.match(first,/^02:14:\d{2}$/,'timer reconstructs actual running time in '+mode);
        await until('document.querySelector(".engine-runtime strong").textContent!=='+JSON.stringify(first));
        assert.ok(['normal','0px'].includes(await evaluate('getComputedStyle(document.querySelector(".brand small")).letterSpacing')));
      }
      f.runningSince=new Date(Date.now()-(14*86400+18*3600)*1000).toISOString();f.asOf=new Date().toISOString();
      await call('Page.navigate',{url:origin+'/'});await until('!!document.querySelector(".engine-runtime strong")');
      assert.match(await evaluate('document.querySelector(".engine-runtime strong").textContent'),/^14 d 18:00:\d{2}$/,'long runtime displays days without resetting its timestamp');
      f.mode=timerMode;
      await call('Page.navigate',{url:origin+'/'});
      await until('document.querySelector(".engine-card")?.innerText.includes("En marcha")');
      const capitalBeforeDisconnect = await evaluate('document.querySelector(".financial-card").innerText');
      backendOffline = true;
      await until('document.querySelector(".engine-card").innerText.includes("Sin conexión")');
      assert.equal(await evaluate('!!document.querySelector(".engine-runtime")'),false);
      assert.equal(await evaluate('document.querySelector(".engine-card").innerText.includes("Último estado conocido: En marcha")'), true);
      assert.equal(await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="STOP").matches(":disabled")'), true);
      assert.equal(await evaluate('document.querySelector(".financial-card").innerText'), capitalBeforeDisconnect);
      assert.equal(await evaluate('document.querySelector(".engine-card .data-timestamp").textContent'), dataTimestamp(f.asOf));
      f.state = 'STOPPED'; backendOffline = false;
      await until('!document.querySelector("fieldset.workspace-data").disabled');
      assert.equal(await evaluate('document.querySelector(".engine-card").innerText.includes("Detenido")'), true);
      assert.equal(await evaluate('!!document.querySelector(".engine-runtime")'),false);
      assert.equal(await evaluate('[...document.querySelectorAll(".engine-card button")].find(b=>b.textContent.trim()==="PLAY").matches(":disabled")'), false);
      await evaluate('[...document.querySelectorAll(".sidebar button")].find(b=>b.textContent.trim()==="Salir").click()');
      await until('!!document.querySelector(".login-form")');
      sessionAuthenticated=false;const protectedHistoryRequests=historyRequests.length;await call('Page.navigate',{url:origin+'/history'});await until('!!document.querySelector(".login-form")');assert.equal(historyRequests.length,protectedHistoryRequests,'history is protected by session');
      for(const width of [1920,1440,1280,1024,768,390]){
        await call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});await pause(70);
        assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+2'),true,'login '+width);
        assert.equal(await evaluate('document.querySelector(".login-form").getBoundingClientRect().width<=480'),true);
        assert.equal(await evaluate('document.querySelector(".login-story")===null'),true);
        if(process.env.QA_SCREENSHOT_DIR&&[1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,'login-'+width+'.png'),Buffer.from(shot.data,'base64'));}
      }
      assert.deepEqual(errors, []);
      assert.ok(requests.includes("/api/scanner"));
      assert.ok(requests.every(x=>known.has(x)),"No unknown API polling");
      console.log(
        "QA PASS: 6 pages x 6 widths, history filters/pagination, protected session, PAPER confirmation, public contract links",
      );
    } finally {
      if (call) await call("Browser.close").catch(() => {});
      socket?.close();
      await server.close();
      if (browser?.exitCode == null)
        await Promise.race([
          new Promise((r) => browser.once("exit", r)),
          pause(10000),
        ]);
      assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 500,
      });
    }
  },
);
