const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const {formatNotification:format,price}=service('notification-formatters');
const {credentialView,credentialFields}=service('credential-status');
// Synthetic test key only: these tests cannot load .env, operational DB or account.
require.cache[require.resolve('../src/config')].exports.masterKey=Buffer.alloc(32,1).toString('base64');
const {encrypt,decrypt}=require('../src/utils/crypto');
const secret='SENSITIVE_TEST_VALUE',chat='987654321';
const p={symbol:'BTCUSDT',strategy:'TREND_PULLBACK',side:'LONG',mode:'LIVE',settlementAsset:'USDT',entryPrice:62540.2,currentStop:61980,targetPrice:63800,quantity:.012,baseAsset:'BTC',plannedRiskUsd:.49,leverage:1,tickSize:'.01',versionSnapshot:{strategyEngineVersion:'3.1'},exitState:{targetPolicy:{mode:'PARTIAL_RUNNER'}},thesis:{opportunity:{score:84.6123456789}},apiKey:secret,apiSecret:secret,token:secret,chatId:chat};
function encryptedRecord(kind,enabled=false){
 const values={status:'SAVED',enabled};
 for(const name of kind==='binance'?['apiKey','apiSecret']:['token','chatId']){const e=encrypt(name==='chatId'?chat:secret);Object.assign(values,{[name+'Ciphertext']:e.ciphertext,[name+'Iv']:e.iv,[name+'Tag']:e.tag});}
 return row(values);
}

test('entry formats human locale, direction, version, runner, score and confirmed backend values',()=>{
 const text=format('ENTRY',{position:p});assert.match(text,/🟢 APERTURA LONG · BTCUSDT/);assert.match(text,/Trend Pullback · V3\.1/);assert.match(text,/Entrada: 62\.540,2/);assert.match(text,/Score: 84,6 \/ 100/);assert.match(text,/Runner · TP de seguridad: 63\.800/);assert.match(text,/Cantidad: 0,012 BTC/);assert.match(text,/Riesgo: 0,49 USDT/);assert.match(text,/Modo: LIVE · USDT/);
 assert.match(format('ENTRY',{position:{...p,side:'SHORT'}}),/🔴 APERTURA SHORT/);
 assert.match(format('ENTRY',{position:{...p,settlementAsset:'USDC'}}),/Riesgo: 0,49 USDC/);
 assert.equal(price(.005913,'.000001'),'0,005913');assert.doesNotMatch(format('ENTRY',{position:{symbol:'BTCUSDT'}}),/Score:|Riesgo:|Entrada:|Cantidad:|Leverage:/);
});
test('partial distinguishes net result R from the price trigger and never estimates missing values',()=>{
 const text=format('PARTIAL',{position:p,partial:{closedPct:33,remainingPct:67,price:63420,netPnl:.42,realizedR:.84,triggerR:1.5}});
 for(const expression of [/Cerrado: 33%/,/Resultado parcial: \+0,42 USDT/,/Resultado R: \+0,84 R/,/Nivel alcanzado: \+1,5 R/,/Posición restante: 67%/,/Stop actual: 61\.980/])assert.match(text,expression);
 const pending=format('PARTIAL',{position:p,partial:{netPnl:.42,realizedR:.84,valuationPending:true}});assert.match(pending,/Pendiente de valoración/);assert.doesNotMatch(pending,/\+0,42|Resultado R/);
});
test('stop/BE/trailing use human reasons and only claim protection when confirmed',()=>{
 for(const reason of ['BREAK_EVEN','ATR_TRAILING','SWING_TRAILING','R_BASED_TRAILING']){
  const text=format('STOP',{position:p,update:{reason,previousStop:61980,newStop:62555,confirmed:true}});
  assert.match(text,/Anterior: 61\.980/);assert.match(text,/Nuevo: 62\.555/);assert.match(text,/Protección confirmada/);assert.doesNotMatch(text,/_TRAILING|BREAK_EVEN/);
 }
 assert.doesNotMatch(format('STOP',{position:p,update:{reason:'BREAK_EVEN'}}),/Protección confirmada/);
});
test('close uses net/fees/R from accounting and never labels provisional fees as definitive net',()=>{
 const closed={...p,netPnl:1.84,realizedR:2.3,fees:.08,closeReason:'TRAILING_STOP',openedAt:'2026-10-01T10:00:00Z',closedAt:'2026-10-01T12:17:00Z'};
 const text=format('CLOSE',{position:closed});assert.match(text,/Resultado neto: \+1,84 USDT/);assert.match(text,/Resultado: \+2,3 R/);assert.match(text,/Duración: 2 h 17 min/);assert.match(text,/Comisiones: 0,08 USDT/);assert.match(text,/Motivo: Trailing Stop/);
 assert.match(format('CLOSE',{position:{...closed,netPnl:-1}}),/🔻 CIERRE/);
 const pending=format('CLOSE',{position:{...closed,thesis:{commissionAccounting:{status:'PENDING'}}}});assert.match(pending,/Resultado neto: Pendiente de valoración/);assert.doesNotMatch(pending,/\+1,84|\+2,3|Comisiones: 0,08/);
 assert.match(format('CLOSE',{position:{...closed,netPnl:null}}),/Pendiente de valoración/);
});
test('locks and incidents explain known reason, action and current state without inventing protection or management',()=>{
 assert.match(format('RISK_LOCK',{reason:'DAILY_LOSS',state:'RISK_LOCKED',managingPositions:true}),/Límite diario de pérdida[\s\S]*continúan gestionándose/);
 const degraded=format('DEGRADED',{reason:'MARKET_WS_STALE',state:'DEGRADED',entriesBlocked:true,managingPositions:true,protectionsConfirmed:true});assert.match(degraded,/Datos de mercado desactualizados/);assert.match(degraded,/No se abrirán nuevas posiciones/);assert.match(degraded,/protecciones están confirmadas/);
 const critical=format('CRITICAL',{symbol:'BTCUSDT',reason:'PROTECTION_FAILED',state:'RECONCILING',safetyCloseRequested:true});assert.match(critical,/Protección sin confirmar/);assert.match(critical,/cierre solicitado/);assert.match(critical,/Reconciliando con Binance/);assert.doesNotMatch(critical,/continúan gestionándose|protecciones están confirmadas/);
});
test('all message variants allowlist source fields, omit secrets/raw exceptions and preserve safe fallbacks',()=>{
 for(const type of ['ENTRY','PARTIAL','STOP','CLOSE','RISK_LOCK','DEGRADED','CRITICAL','START','TEST','RSI_ARMED','RSI_EXPIRED']){
  const text=format(type,{...p,position:p,reason:secret,message:secret,error:{stack:secret},direction:'LONG',update:{reason:secret},partial:{}});
  assert.doesNotMatch(text,new RegExp(secret+'|'+chat+'|Ciphertext|apiKey|stack'));assert.ok(text.length<1000);
 }
 assert.equal(format('ENTRY',null),'Trading Bot V3 · no se pudo presentar la notificación.');
 assert.match(format('RSI_ARMED',{symbol:'BTCUSDT',direction:'SHORT',extremeValue:84.645,validityMinutes:15}),/RSI: 84,6[\s\S]*Aún no es una posición abierta/);
});
test('credential views expose safe presence independently from activation and never serialize secret material',()=>{
 for(const kind of ['binance','telegram']){
  const stored=encryptedRecord(kind),view=credentialView(stored,kind);assert.equal(view.credentialsState,'CONFIGURED');assert.equal(view.credentialsConfigured,true);
  if(kind==='telegram'){assert.equal(view.enabled,false);stored.enabled=true;assert.equal(credentialView(stored,kind).credentialsConfigured,true);}
  assert.deepEqual(Object.keys(view).sort(),['credentialsConfigured','credentialsState','status',...(kind==='telegram'?['enabled']:[])].sort());
  const serialized=JSON.stringify(view);for(const field of credentialFields(kind))assert.ok(!serialized.includes(stored[field]));assert.ok(!serialized.includes(secret));
  assert.equal(credentialView(null,kind).credentialsState,'NOT_CONFIGURED');delete stored[credentialFields(kind)[0]];assert.equal(credentialView(stored,kind).credentialsState,'INCOMPLETE');
 }
});
test('empty credentials cannot erase saved Binance/Telegram secrets; activation can be saved without resubmitting secrets',async()=>{
 const Secrets=service('secrets'),s=new Secrets(),b=encryptedRecord('binance'),t=encryptedRecord('telegram');
 resetModels({ExchangeCredential:{findOne:async()=>b},TelegramConfiguration:{findOne:async()=>t}});
 const before=Object.fromEntries(credentialFields('telegram').map(field=>[field,t[field]]));
 await assert.rejects(s.saveBinance('',''),{code:'CREDENTIALS_REQUIRED'});await assert.rejects(s.saveBinance(' ',' '),{code:'CREDENTIALS_REQUIRED'});
 await s.saveTelegram('','',true);assert.equal(t.enabled,true);for(const field of Object.keys(before))assert.equal(t[field],before[field]);
 await s.saveTelegram(undefined,undefined,false);assert.equal(t.enabled,false);assert.equal(decrypt({ciphertext:t.tokenCiphertext,iv:t.tokenIv,tag:t.tokenTag}),secret);
 await assert.rejects(s.saveTelegram('replacement','',true),{code:'CREDENTIALS_REQUIRED'});for(const field of Object.keys(before))assert.equal(t[field],before[field]);
 resetModels({TelegramConfiguration:{findOne:async()=>null}});await assert.rejects(s.saveTelegram('','',true),{code:'CREDENTIALS_REQUIRED'});
});
test('Telegram failure and disabled delivery never throw into trading or leak raw error details',async()=>{
 const Telegram=service('telegram'),axios=require('axios'),original=axios.post,t=encryptedRecord('telegram',true),events=[];
 const sender=new Telegram({add:async(type,message)=>events.push({type,message})});let sends=0;
 try{
  axios.post=async()=>{sends++;throw Object.assign(Error(secret),{response:{status:403},stack:secret});};
  resetModels({TelegramConfiguration:{findOne:async()=>t}});const result=await sender.send(format('ENTRY',{position:p}));assert.equal(result.ok,false);assert.ok(!JSON.stringify(events).includes(secret));
  t.enabled=false;const disabled=await sender.send('message');assert.equal(disabled.disabled,true);assert.equal(sends,1);
  resetModels({TelegramConfiguration:{findOne:async()=>{throw Error(secret);}}});sender.events.add=async()=>{throw Error(secret);};assert.equal((await sender.send('message')).ok,false);
 }finally{axios.post=original;}
});
