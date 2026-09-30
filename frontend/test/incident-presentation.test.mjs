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
  assert.equal((html.match(/<strong/g)||[]).length,4);assert.match(html,/0,00004498 BNB/);assert.match(html,/Equivalente: pendiente/);assert.match(html,/Fee BNB por valorar/);assert.doesNotMatch(html,/-0,07|Pendiente de valoración/);
  const valued=renderToStaticMarkup(React.createElement(Cards,{mode:'LIVE',account:{feesNativeToday:fees,feesToday:.0344510816},performance:{days7:{netPnl:-.0668710816},days30:{netPnl:-.0668710816}}}));
  assert.match(valued,/-0,07 USDT/);assert.doesNotMatch(valued,/>Pendiente</);
  const {default:Detail}=await server.ssrLoadModule('/src/components/position-detail.jsx');
  const position={id:1,symbol:'PUMPUSDT',mode:'LIVE',status:'CLOSED',settlementAsset:'USDT',closeReason:'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED',netPnl:-.07,realizedResult:{netPnl:-.07,grossPnl:-.03242,commissionValuationStatus:'PENDING'},thesis:{commissionAccounting:{status:'PENDING',feesNative:fees,commissions:[]}},managementState:{timeStop:{hours:36,state:'NOT_TRIGGERED'}},managementTimeline:[{id:'close:1:3',type:'POSITION_CLOSED',reason:'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED',data:{netPnl:-.07,grossPnl:-.03242,exitPrice:.005905}}]};
  const modal=renderToStaticMarkup(React.createElement(Detail,{position,close:()=>{}}));
  assert.match(modal,/PnL neto definitivo/);assert.match(modal,/Pendiente de valoración/);assert.match(modal,/No activado/);assert.doesNotMatch(modal,/-0,07|Finalizado|binance confirmed close/);
 } finally {await server.close();}
});
