import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import postcss from 'postcss';

test('responsive layout keeps uniform performance boxes, unbroken time and shared protection at supported widths',async()=>{
 const stylesheet=postcss.parse(await readFile(new URL('../src/style.css',import.meta.url),'utf8'));
 const styles=(selectors,width)=>{
  const result={};
  stylesheet.walkRules(rule=>{
   if(!rule.selectors.some(selector=>selectors.includes(selector)))return;
   for(let parent=rule.parent;parent;parent=parent.parent){
    if(parent.type!=='atrule'||parent.name!=='media')continue;
    const min=parent.params.match(/min-width:\s*(\d+)px/),max=parent.params.match(/max-width:\s*(\d+)px/);
    if((min&&width<Number(min[1]))||(max&&width>Number(max[1])))return;
   }
   rule.walkDecls(declaration=>{result[declaration.prop]=declaration.value;});
  });return result;
 };
 for(const [width,columns] of [[320,1],[375,2],[768,2],[1440,4]]){
  const grid=styles(['.command-performance .metrics.compact','.command-performance .performance-metrics'],width);
  assert.equal(grid.display,'grid');assert.equal(grid['grid-auto-rows'],'135px');assert.match(grid['grid-template-columns'],columns===1?/minmax\(0,\s*1fr\)/:new RegExp(`repeat\\(${columns},\\s*minmax\\(0,\\s*1fr\\)\\)`));
  const box=styles(['.metric','.command-performance .metric','.command-performance .performance-metrics > .metric'],width);
  assert.equal(box.height,'100%');assert.equal(box.padding,'var(--space-2) var(--space-3)');assert.equal(box['min-width'],'0');assert.equal(box['box-sizing'],'border-box');
  const time=styles(['.position-timeline time','.position-detail .position-timeline time'],width);assert.equal(time['white-space'],'nowrap');assert.equal(time.width,'8ch');
  const timeline=styles(['.position-timeline li','.position-detail .position-timeline li'],width);assert.equal(timeline['grid-template-columns'],'max-content minmax(0,1fr)');
  const protection=styles(['.position-fields > .position-protection'],width);assert.equal(protection.display,'flex');assert.equal(protection['grid-column'],'1 / -1');
  assert.equal(styles(['.protection-pair > span'],width)['white-space'],'nowrap');
  const overview=styles(['.command-overview'],width);assert.equal(overview['align-items'],'stretch');
  const activity=styles(['.engine-activity'],width);assert.equal(activity['min-width'],'0');assert.match(activity['grid-template-columns'],/minmax\(0,1fr\)/);
  const body=styles(['.engine-activity-body'],width);assert.equal(body.display,'grid');assert.equal(body['grid-template-columns'],'1em minmax(0,1fr)');
  assert.equal(styles(['.engine-activity-body small'],width)['grid-column'],'2');assert.equal(styles(['.confidence-value'],width)['white-space'],'nowrap');
 }
 for(const width of [320,375,768,1366,1440,1920]){
  const fields=styles(['.form-grid','.strategy-group .strategy-grid'],width);
  assert.match(fields['grid-template-columns'],width<=850?/^minmax\(0,1fr\)$/:/^repeat\(2, minmax\(0, 1fr\)\)$/);
  assert.equal(styles(['.strategy-field input','.strategy-field select'],width).height,'42px');assert.equal(styles(['.strategy-field'],width)['min-width'],'0');
  assert.equal(styles(['.strategy-groups'],width).width,'100%');assert.equal(styles(['.strategy-groups'],width)['max-inline-size'],undefined);
  assert.equal(styles(['.strategy-field'],width).width,'100%');
  for(const selector of ['.strategy-field input','.strategy-field select']){assert.equal(styles([selector],width).width,'100%');assert.equal(styles([selector],width)['max-width'],'100%');}
  assert.equal(styles(['.strategy-group .strategy-grid:not(:has(> .strategy-toggle)) > .strategy-field:last-child:nth-child(odd)'],width)['grid-column'],'1 / -1');
 }
 // Every principal value inherits the same typography, including commissions.
 assert.equal(styles(['.command-performance .commission-metric strong'],1440)['font-size'],undefined);
});

test('performance renders four compact cards and consistent pending/valued results',async()=>{
 const server=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true},appType:'custom'});
 try {
  const {default:Cards}=await server.ssrLoadModule('/src/components/performance-cards.jsx');
  const fees=[{asset:'BNB',amount:'0.00004498'}],pending={netPnl:-.07,valuationPending:1,pendingFees:fees};
  const html=renderToStaticMarkup(React.createElement(Cards,{mode:'LIVE',account:{feesNativeToday:fees,valuationPending:true},performance:{days7:pending,days30:pending}}));
  assert.equal((html.match(/<strong/g)||[]).length,4);assert.match(html,/0,00004498 BNB/);assert.match(html,/Pendiente/);assert.match(html,/Fee BNB por valorar/);assert.doesNotMatch(html,/-0,07|Pendiente de valoración/);
  const valued=renderToStaticMarkup(React.createElement(Cards,{mode:'LIVE',account:{feesNativeToday:fees,feesToday:.0344510816},performance:{days7:{netPnl:-.0668710816},days30:{netPnl:-.0668710816}}}));
  assert.match(valued,/-0,07 USDT/);assert.doesNotMatch(valued,/>Pendiente</);
  const {default:Detail}=await server.ssrLoadModule('/src/components/position-detail.jsx');
  const position={id:1,symbol:'PUMPUSDT',mode:'LIVE',status:'CLOSED',settlementAsset:'USDT',closeReason:'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED',netPnl:-.07,realizedResult:{netPnl:-.07,grossPnl:-.03242,commissionValuationStatus:'PENDING'},thesis:{commissionAccounting:{status:'PENDING',feesNative:fees,commissions:[]}},managementState:{timeStop:{hours:36,state:'NOT_TRIGGERED'}},managementTimeline:[{id:'close:1:3',type:'POSITION_CLOSED',reason:'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED',data:{netPnl:-.07,grossPnl:-.03242,exitPrice:.005905}}]};
  const modal=renderToStaticMarkup(React.createElement(Detail,{position,close:()=>{}}));
  const alphaModal=renderToStaticMarkup(React.createElement(Detail,{position:{...position,versionSnapshot:{strategyEngineVersion:'3.1'}},close:()=>{}}));
  assert.match(alphaModal,/V3 Pro/);assert.doesNotMatch(alphaModal,/Detalle técnico y financiero|Ver análisis completo/);
  assert.match(modal,/Resultado final/);assert.match(modal,/Pendiente/);assert.match(modal,/No activado/);assert.match(modal,/Cierre de seguridad/);
  assert.doesNotMatch(modal,/-0,07|Finalizado|binance confirmed close|SAFETY_FLATTEN_PROTECTION_UNCONFIRMED|Ver análisis completo|Detalle técnico y financiero|<details/);
  const {commissionView,CommissionDetail,feeCardAmount}=await server.ssrLoadModule('/src/components/commissions.jsx');
  for(const asset of ['USDT','USDC']){
   const only={settlementAsset:asset,valuationStatus:'VALUED',total:.0321,confirmedTotal:.0321,assets:[{asset,nativeAmount:'0.0321',settlementEquivalent:.0321,valuationStatus:'VALUED'}]};
   assert.deepEqual(commissionView(only),{value:`0,0321 ${asset}`,sub:undefined,pending:false});
   const bnb={asset:'BNB',nativeAmount:'0.00002941',settlementEquivalent:.0226,valuationStatus:'VALUED'};
   const mixed={...only,assets:[bnb,{...only.assets[0],nativeAmount:'0.0095',settlementEquivalent:.0095}]};
   const card=renderToStaticMarkup(React.createElement(Cards,{mode:'LIVE',settlementAsset:asset,account:{commissionSummary:mixed}}));
   assert.match(card,new RegExp(`<strong[^>]*>0,03 ${asset}</strong>`));assert.match(card,/0,00002941 BNB ≈ 0,0226/);assert.doesNotMatch(card,/Comisiones Binance hoy|>0,0000 (USDT|USDC)</);
   assert.equal(feeCardAmount(1.274,asset),`1,27 ${asset}`);assert.equal(feeCardAmount(.18,asset),`0,18 ${asset}`);assert.equal(feeCardAmount(0,asset),`0,00 ${asset}`);assert.equal(feeCardAmount(.000001,asset),`< 0,01 ${asset}`);
   const tinyCard=renderToStaticMarkup(React.createElement(Cards,{settlementAsset:asset,account:{feesToday:.000001}}));assert.match(tinyCard,new RegExp(`&lt; 0,01 ${asset}`));
   assert.match(renderToStaticMarkup(React.createElement(CommissionDetail,{summary:mixed})),/Cobrado en BNB/);
   const bnbOnly={...mixed,total:.0226,assets:[bnb]};assert.doesNotMatch(commissionView(bnbOnly).sub,/cobrados en/);
   const pendingSummary={...mixed,total:null,confirmedTotal:.0095,valuationStatus:'PENDING',assets:[{...bnb,settlementEquivalent:null,valuationStatus:'PENDING',pendingNativeAmount:'0.00000291'},mixed.assets[1],{asset:'XYZ',nativeAmount:'0.002',settlementEquivalent:.01,valuationStatus:'VALUED'}]};
   assert.equal(commissionView(pendingSummary).value,`0,0095 ${asset}`);assert.match(commissionView(pendingSummary).sub,/Confirmados.*Pendiente: 0,00000291 BNB.*XYZ/);
  }
  const open={...position,status:'OPEN_PROTECTED',closeReason:null,openedAt:'2026-09-30T10:00:00Z',initialExposure:{quantity:100,margin:20,notional:20,entryPrice:.2},currentExposure:{quantity:100,margin:20,notional:20,stopPrice:.19,targetPrice:.22},riskEvolution:{initialRiskUsd:1,currentRiskUsd:1},unrealizedResult:{pnl:1.32},entryContext:{opportunity:{score:82,reasons:['Tendencia 1h/4h alineada.','Momentum 5m recuperó LONG.']},allocation:{sizing:{requestedRisk:1}}},Orders:[{exchangeOrderId:'audit-order-123'}],Fills:[{exchangeTradeId:'audit-trade-456'}]};
  const openHtml=renderToStaticMarkup(React.createElement(Detail,{position:open,close:()=>{}}));
  assert.match(openHtml,/class="position-protection"/);assert.match(openHtml,/<small>SL<\/small> 0,19/);assert.match(openHtml,/<small>TP<\/small> 0,22/);
  const movedHtml=renderToStaticMarkup(React.createElement(Detail,{position:{...open,currentExposure:{...open.currentExposure,stopPrice:1.2999,targetPrice:1.4094},stopPrice:99,targetPrice:100},close:()=>{}}));
  assert.match(movedHtml,/<small>SL<\/small> 1,2999/);assert.match(movedHtml,/<small>TP<\/small> 1,4094/);assert.doesNotMatch(movedHtml,/<small>SL<\/small> 99/);
  assert.match(openHtml,/PnL no realizado.*\+1,32 USDT/);assert.match(openHtml,/Por qué entró/);assert.match(openHtml,/82.*100/);assert.doesNotMatch(openHtml,/Inicial → Actual|Ver análisis completo|audit-order-123|audit-trade-456|<details/);
  const reduced={...open,currentExposure:{...open.currentExposure,quantity:67,margin:13.4,notional:13.4},managementState:{partial:{state:'COMPLETED',actualPct:33,triggerR:1.5}},riskEvolution:{initialRiskUsd:1,currentRiskUsd:.7}};
  const reducedHtml=renderToStaticMarkup(React.createElement(Detail,{position:reduced,close:()=>{}}));assert.match(reducedHtml,/Inicial → Actual/);assert.match(reducedHtml,/33%.*1,5 R/);
  const runnerHtml=renderToStaticMarkup(React.createElement(Detail,{position:{...reduced,exitPolicy:{mode:'PARTIAL_RUNNER',hardTargetRole:'SAFETY'}},close:()=>{}}));assert.match(runnerHtml,/Runner.*TP es un límite de seguridad/);assert.doesNotMatch(reducedHtml,/TP es un límite de seguridad/);
  const definitive={...position,thesis:{commissionAccounting:{status:'VALUED'}},realizedResult:{netPnl:2.47,commissions:.0062,funding:0,commissionValuationStatus:'VALUED'},realizedR:1.34};
  assert.match(renderToStaticMarkup(React.createElement(Detail,{position:definitive,close:()=>{}})),/Resultado final.*\+2,47 USDT/);
  const {default:ContractLink}=await server.ssrLoadModule('/src/components/contract-link.jsx');
  const {binanceFuturesUrl,availableCapitalView,ownOpenPositions}=await server.ssrLoadModule('/src/operation-ux.js');
  for(const symbol of ['WLDUSDT','NEARUSDT','PUMPUSDT','BTCUSDC']){
   assert.equal(binanceFuturesUrl(symbol),`https://www.binance.com/en/futures/${symbol}`);
   const link=renderToStaticMarkup(React.createElement(ContractLink,{symbol,timeframe:'5m'}));assert.match(link,/target="_blank"/);assert.match(link,/rel="noopener noreferrer"/);assert.doesNotMatch(link,/interval=|timeframe=|\?/);
  }
  assert.equal(binanceFuturesUrl('../bad'),null);
  assert.equal(availableCapitalView({cashFreeCapital:30.96,freeCapital:30.96},'USDT').sub,undefined);
  assert.equal(availableCapitalView({cashFreeCapital:30.96,freeCapital:30.955},'USDT').sub,undefined);
  assert.equal(availableCapitalView({cashFreeCapital:30.96,freeCapital:28.41},'USDT').sub,'Capacidad operativa actual: 28,41 USDT');
  assert.equal(availableCapitalView({cashFreeCapital:30.96,freeCapital:28.41},'USDC').sub,'Capacidad operativa actual: 28,41 USDC');
  const {default:CloseAllButton,CloseAllConfirmation,CloseAllResults}=await server.ssrLoadModule('/src/components/close-all.jsx');
  const own={id:1,symbol:'WLDUSDT',mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',status:'OPEN_PROTECTED'};
  const positions=[own,{...own,id:2,managedByBot:false},{...own,id:3,settlementAsset:'USDC'},{...own,id:4,mode:'PAPER'},{...own,id:5,managedByBot:null},{...own,id:6,strategy:'IMPORTED'}];
  assert.deepEqual(ownOpenPositions(positions,'LIVE','USDT').map(p=>p.id),[1]);
  assert.equal(renderToStaticMarkup(React.createElement(CloseAllButton,{positions:[],mode:'LIVE',asset:'USDT'})),'');
  assert.match(renderToStaticMarkup(React.createElement(CloseAllButton,{positions,mode:'LIVE',asset:'USDT'})),/Cerrar todas/);
  assert.match(renderToStaticMarkup(React.createElement(CloseAllButton,{positions,mode:'LIVE',asset:'USDT',busy:'closeAll'})),/disabled/);
  const confirmation=renderToStaticMarkup(React.createElement(CloseAllConfirmation,{positions:[own],mode:'LIVE',asset:'USDT',confirm:()=>{},cancel:()=>{}}));assert.match(confirmation,/reduce-only/);assert.match(confirmation,/WLDUSDT/);assert.match(confirmation,/Cerrar 1 posición/);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(CloseAllConfirmation,{positions:[own],mode:'PAPER',asset:'USDT',confirm:()=>{},cancel:()=>{}})),/reduce-only/);
  const result=renderToStaticMarkup(React.createElement(CloseAllResults,{operation:{state:'PARTIAL',entriesPaused:true,results:[{positionId:1,symbol:'WLDUSDT',status:'CLOSED'},{positionId:2,symbol:'NEARUSDT',status:'RECONCILING',message:'Confirmación pendiente'}]}}));assert.match(result,/Cerrada ✓/);assert.match(result,/Confirmación pendiente/);assert.doesNotMatch(result,/Todo cerrado/);
  const {default:Activity}=await server.ssrLoadModule('/src/components/engine-activity.jsx');
  for(const [type,message] of [['SCANNING','Actualizando mercados elegibles'],['POSITION_LIMIT_REACHED','Límite de posiciones alcanzado'],['PAUSED','Entradas pausadas'],['STOPPED','Motor detenido']]){
   const content=renderToStaticMarkup(React.createElement(Activity,{activity:{type,message,validUntil:new Date(Date.now()+15000).toISOString()}}));assert.match(content,new RegExp(message));assert.match(content,new RegExp(`data-activity="${type}"`));
  }
  assert.equal(renderToStaticMarkup(React.createElement(Activity,{activity:{type:'DEGRADED',message:'Funcionamiento degradado'}})),'');
  const stale=renderToStaticMarkup(React.createElement(Activity,{activity:{type:'EVALUATING_OPPORTUNITY',message:'Evaluando oportunidad en BTCUSDT',validUntil:new Date(0).toISOString()}}));assert.match(stale,/Actividad sin actualizar/);assert.doesNotMatch(stale,/BTCUSDT/);
  const {StrategyVersionField}=await server.ssrLoadModule('/src/App.jsx');
  for(const version of ['3','3.1']){
   const field=renderToStaticMarkup(React.createElement(StrategyVersionField,{policy:{strategyEngineVersion:version},setPolicy:()=>assert.fail('render cannot change configuration')}));
   assert.match(field,new RegExp(`value="${version.replace('.','\\.')}" selected=""`));assert.match(field,/no inicia operaciones/);
  }
  const {pages,redirectResearch}=await server.ssrLoadModule('/src/navigation.js');
  assert.ok(!pages.some(([key,label])=>/research/i.test(key+label)));assert.equal(pages[0][0],'center');
  for(const location of [{pathname:'/research',hash:''},{pathname:'/research/old',hash:''},{pathname:'/',hash:'#/research'}]){
   const redirects=[];assert.equal(redirectResearch(location,{replaceState:(...args)=>redirects.push(args)}),'center');assert.equal(redirects.length,1);assert.equal(redirects[0][2],'/');
  }
  assert.equal(redirectResearch({pathname:'/',hash:''},{replaceState:()=>assert.fail('unrelated route must remain unchanged')}),null);
  const {Scanner,Settings}=await server.ssrLoadModule('/src/App.jsx');
  const markets=renderToStaticMarkup(React.createElement(Scanner,{data:{rows:[{symbol:'BTCUSDT',eligible:true},{symbol:'ETHUSDT',eligible:true}],regimes:{BTCUSDT:{confidence:9.391492797849}}}}));
  assert.match(markets,/class="confidence-value">9,4 \/ 100/);assert.match(markets,/class="confidence-value">—<\/span>/);assert.doesNotMatch(markets,/9\.391492797849|—\/100/);
  const {default:Credentials}=await server.ssrLoadModule('/src/components/credential-status.jsx');
  for(const [state,label] of [['CONFIGURED','✓ Configurado'],['INCOMPLETE','Incompleto'],['NOT_CONFIGURED','Sin configurar']])assert.match(renderToStaticMarkup(React.createElement(Credentials,{connection:{credentialsState:state}})),new RegExp(label));
  const policy={strategyEngineVersion:'3.1',strategyPolicies:{MEAN_REVERSION:{enabled:true,dynamicEnabled:true},TREND_PULLBACK:{enabled:true},BREAKOUT:{enabled:true}}};
  for(const enabled of [false,true]){
   const html=renderToStaticMarkup(React.createElement(Settings,{config:{mode:'LIVE',state:'RUNNING',policy,settlementAsset:'USDT',binance:{credentialsConfigured:true,credentialsState:'CONFIGURED'},telegram:{credentialsConfigured:true,credentialsState:'CONFIGURED',enabled}},action:()=>assert.fail('render cannot mutate configuration')}));
   assert.equal((html.match(/✓ Configurado/g)||[]).length,2);assert.match(html,/Credenciales cifradas\. El diagnóstico valida Binance sin enviar órdenes/);
   assert.match(html,/Envía aperturas, gestión, cierres y alertas del motor/);assert.doesNotMatch(html,/Las claves se cifran|Recibe aperturas, parciales/);
   const telegram=html.slice(html.indexOf('<h2>Telegram</h2>'));assert.equal(/type="checkbox" checked=""/.test(telegram),enabled);
   assert.doesNotMatch(telegram,/value="[^\"]+"/);assert.match(telegram,/Guardar Telegram/);
  }
  const {default:Strategies}=await server.ssrLoadModule('/src/components/strategy-settings.jsx');
  const strategyHtml=renderToStaticMarkup(React.createElement(Strategies,{policy,setPolicy:()=>assert.fail('render cannot change policy')}));
  assert.equal((strategyHtml.match(/<details>/g)||[]).length,3);assert.doesNotMatch(strategyHtml,/<details open|style="width|Expansi\?n/);
  for(const concept of ['RSI / extremos','Recovery / trail','Validez / cooldown','Pullback','Estructura','Recovery / confirmation','Volumen','Rango / compression','Calidad de vela','Extensión / confirmation','Salidas'])assert.ok(strategyHtml.includes(concept),concept);
  const {default:Research}=await server.ssrLoadModule('/src/components/research.jsx');
  const research=renderToStaticMarkup(React.createElement(Research,{config:{mode:'LIVE',settlementAsset:'USDC',policy:{strategyEngineVersion:'3.1'}}}));
  assert.match(research,/BTCUSDC/);assert.match(research,/Comparar V3 Base \/ V3 Pro/);assert.match(research,/Capturar observación Top20 \/ 30 \/ 50/);assert.match(research,/no selecciona ni activa/);
 } finally {await server.close();}
});
