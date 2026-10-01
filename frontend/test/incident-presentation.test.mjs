import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';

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
  assert.match(modal,/PnL neto definitivo/);assert.match(modal,/Pendiente de valoración/);assert.match(modal,/No activado/);assert.match(modal,/Detalle técnico y financiero/);assert.match(modal,/Cierre de seguridad/);
  assert.doesNotMatch(modal.split('class="advanced-position"')[0],/-0,07|Finalizado|binance confirmed close|SAFETY_FLATTEN_PROTECTION_UNCONFIRMED/);
  const {commissionView,CommissionDetail}=await server.ssrLoadModule('/src/components/commissions.jsx');
  for(const asset of ['USDT','USDC']){
   const only={settlementAsset:asset,valuationStatus:'VALUED',total:.0321,confirmedTotal:.0321,assets:[{asset,nativeAmount:'0.0321',settlementEquivalent:.0321,valuationStatus:'VALUED'}]};
   assert.deepEqual(commissionView(only),{value:`0,0321 ${asset}`,sub:undefined,pending:false});
   const bnb={asset:'BNB',nativeAmount:'0.00002941',settlementEquivalent:.0226,valuationStatus:'VALUED'};
   const mixed={...only,assets:[bnb,{...only.assets[0],nativeAmount:'0.0095',settlementEquivalent:.0095}]};
   const card=renderToStaticMarkup(React.createElement(Cards,{mode:'LIVE',settlementAsset:asset,account:{commissionSummary:mixed}}));
   assert.match(card,new RegExp(`<strong[^>]*>0,0321 ${asset}</strong>`));assert.match(card,/0,00002941 BNB ≈ 0,0226/);
   assert.match(renderToStaticMarkup(React.createElement(CommissionDetail,{summary:mixed})),/Cobrado en BNB/);
   const bnbOnly={...mixed,total:.0226,assets:[bnb]};assert.doesNotMatch(commissionView(bnbOnly).sub,/cobrados en/);
   const pendingSummary={...mixed,total:null,confirmedTotal:.0095,valuationStatus:'PENDING',assets:[{...bnb,settlementEquivalent:null,valuationStatus:'PENDING',pendingNativeAmount:'0.00000291'},mixed.assets[1],{asset:'XYZ',nativeAmount:'0.002',settlementEquivalent:.01,valuationStatus:'VALUED'}]};
   assert.equal(commissionView(pendingSummary).value,`0,0095 ${asset}`);assert.match(commissionView(pendingSummary).sub,/Confirmados.*Pendiente: 0,00000291 BNB.*XYZ/);
  }
  const open={...position,status:'OPEN_PROTECTED',closeReason:null,openedAt:'2026-09-30T10:00:00Z',initialExposure:{quantity:100,margin:20,notional:20,entryPrice:.2},currentExposure:{quantity:100,margin:20,notional:20,stopPrice:.19,targetPrice:.22},riskEvolution:{initialRiskUsd:1,currentRiskUsd:1},unrealizedResult:{pnl:1.32},entryContext:{opportunity:{score:82,reasons:['Tendencia 1h/4h alineada.','Momentum 5m recuperó LONG.']},allocation:{sizing:{requestedRisk:1}}},Orders:[{exchangeOrderId:'audit-order-123'}],Fills:[{exchangeTradeId:'audit-trade-456'}]};
  const openHtml=renderToStaticMarkup(React.createElement(Detail,{position:open,close:()=>{}}));
  assert.match(openHtml,/PnL no realizado.*\+1,32 USDT/);assert.doesNotMatch(openHtml,/Inicial → Actual/);assert.match(openHtml,/Ver análisis completo/);assert.match(openHtml,/audit-order-123/);assert.match(openHtml,/audit-trade-456/);assert.doesNotMatch(openHtml,/<details[^>]*\sopen/);
  const reduced={...open,currentExposure:{...open.currentExposure,quantity:67,margin:13.4,notional:13.4},managementState:{partial:{state:'COMPLETED',actualPct:33,triggerR:1.5}},riskEvolution:{initialRiskUsd:1,currentRiskUsd:.7}};
  const reducedHtml=renderToStaticMarkup(React.createElement(Detail,{position:reduced,close:()=>{}}));assert.match(reducedHtml,/Inicial → Actual/);assert.match(reducedHtml,/33%.*1,5 R/);
  const definitive={...position,thesis:{commissionAccounting:{status:'VALUED'}},realizedResult:{netPnl:2.47,commissions:.0062,funding:0,commissionValuationStatus:'VALUED'},realizedR:1.34};
  assert.match(renderToStaticMarkup(React.createElement(Detail,{position:definitive,close:()=>{}})),/Resultado final.*\+2,47 USDT/);
 } finally {await server.close();}
});
