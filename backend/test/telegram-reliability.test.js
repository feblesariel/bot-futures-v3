const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const { Op } = require('sequelize');
const Notifications = service('operational-notifications');
const { NotificationDelivery } = service('notification-delivery');
const { formatNotification } = service('notification-formatters');
const { partialNet } = service('notification-accounting');

function matches(value, predicate = {}) {
  if (predicate?.attribute?.path) return matches(predicate.attribute.path.split('.').reduce((v,k) => v?.[k], value), predicate.logic);
  if (Array.isArray(predicate)) return predicate.includes(value);
  if (predicate === null || typeof predicate !== 'object' || predicate instanceof Date) return value instanceof Date ? +value === +predicate : value === predicate;
  return Reflect.ownKeys(predicate).every(key => {
    const expected = predicate[key];
    if (key === Op.and) return (Array.isArray(expected) ? expected : [expected]).every(p => matches(value,p));
    if (key === Op.or) return expected.some(p => matches(value,p));
    if (key === Op.in) return expected.includes(value);
    if (key === Op.gte) return value >= expected;
    if (key === Op.lte) return value <= expected;
    if (key === Op.gt) return value > expected;
    if (key === Op.ne) return value !== expected;
    return matches(value?.[key], expected);
  });
}
function fixture() {
  let now = Date.parse('2026-10-22T08:00:00Z'), tail = Promise.resolve();
  const events = [], positions = [], orders = [], fills = [], sent = [], logs = [];
  const telegramConfig=row({enabled:true,notificationPreferences:{},...Object.fromEntries(service('credential-status').credentialFields('telegram').map(k=>[k,'encrypted-fixture']))});
  const bot = {mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,paperAccountStartedAt:new Date(now-3600000)};
  const select = (rows, {where,order,limit} = {}) => {
    const found = rows.filter(r => matches(r,where));
    if (order) found.sort((a,b) => (a.id-b.id)*(order[0][1]==='DESC'?-1:1));
    return found.slice(0,limit ?? found.length);
  };
  resetModels({
    sequelize:{transaction:fn=>{const task=tail.then(()=>fn({LOCK:{UPDATE:'UPDATE'}}));tail=task.catch(()=>{});return task;}},
    Configuration:{findOne:async()=>bot},TelegramConfiguration:{findOne:async()=>telegramConfig},
    Event:{findOne:async options=>select(events,options)[0]||null,findAll:async options=>select(events,options),
      max:async(_field,options)=>Math.max(0,...select(events,options).map(r=>r.id))||null,findByPk:async id=>events.find(r=>r.id===id),
      create:async data=>{const record=row({...data,id:events.length+1,createdAt:new Date(now)});events.push(record);return record;}},
    Position:{findOne:async options=>select(positions,options)[0]||null,findAll:async options=>select(positions,options),findByPk:async id=>positions.find(r=>r.id===id)},
    Order:{findAll:async options=>select(orders,options)},Fill:{findAll:async options=>select(fills,options)},
  });
  const telegram={availability:async()=>service('credential-status').telegramAvailability(telegramConfig),send:async(text,options)=>{sent.push({text,options});return {ok:true,httpStatus:200,messageId:sent.length};}};
  const engine={config:async()=>bot,events:{},execution:{lock:false},positionView:p=>p,market:{fresh:()=>true,snapshot:()=>({watched:[]})},marketReady:()=>true,
    logger:{info:v=>logs.push(v),warn:v=>logs.push(v)}};
  const make=()=>new Notifications(engine,telegram,{now:()=>now});
  const n=make();
  const p=row({id:1,mode:'PAPER',paperGeneration:1,managedByBot:true,symbol:'BTCUSDT',settlementAsset:'USDT',side:'LONG',strategy:'TREND_PULLBACK',
    status:'OPEN_PROTECTED',quantity:100,remainingQuantity:100,entryPrice:100,stopPrice:99,currentStop:99,targetPrice:102,leverage:3,initialRiskUsd:100,
    grossPnl:0,fees:1,funding:0,netPnl:-1,openedAt:new Date(now+1),updatedAt:new Date(now+1),realizedR:null,
    thesis:{initialExecution:{quantity:100,entryPrice:100,margin:10000/3,notional:10000,leverage:3,riskUsd:100},commissionAccounting:{status:'VALUED'},
      executionState:{fillConfirmed:true,protectionsConfirmed:true,historicalFillState:'CONFIRMED'}},fundingState:{events:[],nextFundingTime:now+86400000}});
  positions.push(p);orders.push({id:1,positionId:1,kind:'ENTRY',status:'FILLED',filledQuantity:100,createdAt:p.openedAt});
  fills.push({id:1,positionId:1,orderId:1,side:'BUY',quantity:100,price:100,commission:1,commissionAsset:'USDT',realizedPnl:0,executedAt:p.openedAt});
  const exit=(quantity,gross,kind='CLOSE')=>{
    now+=1000;const id=orders.length+1;orders.push({id,positionId:1,kind,status:'FILLED',filledQuantity:quantity,createdAt:new Date(now)});
    fills.push({id:fills.length+1,positionId:1,orderId:id,side:p.side==='LONG'?'SELL':'BUY',quantity,price:101,commission:1,commissionAsset:'USDT',realizedPnl:gross,executedAt:new Date(now)});
    p.remainingQuantity-=quantity;p.grossPnl+=gross;p.fees+=1;p.netPnl=p.grossPnl-p.fees+p.funding;p.realizedR=p.netPnl/100;p.updatedAt=new Date(now);return id;
  };
  const close=(reason='TAKE_PROFIT',gross=200)=>{exit(p.remainingQuantity,gross);p.status='CLOSED';p.closeReason=reason;p.closedAt=new Date(now);return p;};
  return {n,make,p,bot,engine,telegram,telegramConfig,sent,events,orders,fills,positions,logs,exit,close,now:()=>now,advance:ms=>now+=ms,
    deliveries:category=>events.filter(e=>e.type==='TELEGRAM_DELIVERY'&&(!category||e.metadata.category===category))};
}
const readable=text=>text.replace(/<\/?b>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');

for(const side of ['LONG','SHORT'])test('confirmed opening '+side+' is concise, scoped and deduplicated',async()=>{
  const f=fixture();f.p.side=side;await f.n.observePosition(f.p);await f.n.observePosition(f.p);
  assert.equal(f.sent.length,1);const text=readable(f.sent[0].text);
  assert.match(text,new RegExp((side==='LONG'?'🟢':'🔴')+' NUEVA POSICIÓN '+side));
  assert.match(text,side==='LONG'?/📈 BTCUSDT/:/📉 BTCUSDT/);assert.match(text,/Trend Pullback/);assert.match(text,/Margen: 3.333,33 USDT/);
  assert.match(text,/Apalancamiento: 3x/);assert.match(text,/Nocional: 10.000,00 USDT/);assert.match(text,/Modo PAPER/);
  assert.doesNotMatch(text,/Score|ATR|cantidad|quantity|R:R|ID|Entrada:|SL:|TP:/);
});
test('unconfirmed entry, partial intent and final row without owned exit fills are silent',async()=>{
  const f=fixture();f.p.status='PENDING_ENTRY';await f.n.observePosition(f.p);
  f.p.status='OPEN_PROTECTED';f.n.baselineOpen.add(1);f.orders.push({id:2,positionId:1,kind:'PARTIAL',filledQuantity:33,status:'SUBMITTING'});
  await f.n.observePosition(f.p);f.p.status='CLOSED';f.p.closedAt=new Date(f.now()+1000);f.p.remainingQuantity=0;f.p.realizedR=0;
  await f.n.observePosition(f.p);assert.equal(f.sent.length,0);assert.equal(f.events.find(e=>e.type==='TELEGRAM_PENDING').metadata.blockingReason,'EXIT_FILL_EVIDENCE_INCOMPLETE');
});
test('partial reports actual exit fees plus prorated actual entry fees; pending BE is not confirmed',async()=>{
  const f=fixture();f.n.baselineOpen.add(1);const id=f.exit(33,33,'PARTIAL');f.p.partialTaken=true;f.p.exitState={breakEven:{eligible:true,applied:false}};
  assert.ok(Math.abs(partialNet(f.p,id,f.orders,f.fills)-31.67)<1e-10);
  await f.n.observePosition(f.p);assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/Ganancia neta realizada en el parcial: \+31,67 USDT/);
  assert.match(f.sent[0].text,/BE pendiente/);assert.doesNotMatch(f.sent[0].text,/Stop movido|BREAK-EVEN CONFIRMADO/);
  f.p.exitState.breakEven.applied=false;f.p.status='OPEN_UNPROTECTED';await f.n.observePosition(f.p);assert.equal(f.sent.length,1);
});
test('unknown commission never becomes a fictional partial net',async()=>{
  const f=fixture();f.n.baselineOpen.add(1);f.exit(33,33,'PARTIAL');f.fills[1].commission=null;
  await f.n.observePosition(f.p);assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/pendiente de confirmación/);assert.doesNotMatch(f.sent[0].text,/Ganancia neta/);
});
test('durably confirmed BE sends once independently, without repeating partial PnL',async()=>{
  const f=fixture();f.n.baselineOpen.add(1);f.exit(33,33,'PARTIAL');f.p.partialTaken=true;await f.n.observePosition(f.p);
  f.advance(1000);f.p.currentStop=100.1;f.p.exitState={stopUpdates:[{price:100.1,reason:'BREAK_EVEN',at:new Date(f.now()).toISOString()}]};
  await f.n.onEvent({type:'SL_REPLACE_STATE',metadata:{positionId:1}});assert.equal(f.sent.length,1,'timeline alone is insufficient');
  f.orders.push({id:3,positionId:1,kind:'SL',status:'ACTIVE',stopPrice:100.1});
  await f.n.onEvent({type:'SL_REPLACE_STATE',metadata:{positionId:1}});await f.n.observePosition(f.p);
  assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/🛡️✅ BREAK-EVEN CONFIRMADO/);assert.doesNotMatch(f.sent[1].text,/Ganancia|Resultado neto/);
  assert.equal(f.deliveries('PARTIAL').length,1);assert.equal(f.deliveries('BREAK_EVEN').length,1);
});
for(const reason of ['TAKE_PROFIT','STOP_LOSS','BREAK_EVEN','TIME_STOP','MANUAL','SAFETY_CLOSE_STOP_REPLACE'])
for(const [gross,icon,amount] of [[10,'🟢','+8,00'],[-10,'🔴','−12,00'],[2,'⚪','0,00']])
test('final '+reason+' with '+icon+' result uses whole-position confirmed accounting',async()=>{
  const f=fixture();f.p.side='SHORT';f.fills[0].side='SELL';f.close(reason,gross);
  await f.n.onEvent({type:'POSITION_CLOSED',metadata:{positionId:1}});await f.n.observePosition(f.p);
  assert.equal(f.sent.length,1);const text=f.sent[0].text;assert.match(text,/✅ POSICIÓN CERRADA/);assert.match(text,/🔴 BTCUSDT · SHORT/);
  assert.ok(text.includes(icon+' Resultado neto total: '+amount+' USDT'));assert.match(text,/Modo PAPER/);
});
test('partial and final have independent keys; final includes prior partial, fees and funding once',async()=>{
  const f=fixture();f.n.baselineOpen.add(1);f.exit(33,33,'PARTIAL');f.p.partialTaken=true;await f.n.observePosition(f.p);
  f.p.funding=5;f.p.fundingState.events=[{id:'funding-1',amount:5,at:new Date(f.now()).toISOString()}];f.close('TAKE_PROFIT',134);
  await f.n.observePosition(f.p);await f.n.observePosition(f.p);assert.equal(f.deliveries('CLOSE').length,1);
  assert.match(f.sent[1].text,/Resultado neto total: \+169,00 USDT/);
});
test('unknown final funding/accounting is retained, never labelled definitive',async()=>{
  const f=fixture();f.close();f.p.fundingState.accountingStatus='UNKNOWN';await f.n.observePosition(f.p);
  assert.equal(f.sent.length,0);assert.equal(f.events.find(e=>e.type==='TELEGRAM_PENDING').metadata.state,'WAITING');
});
test('real START and STOP transitions only; open positions remain explicit',async()=>{
  const f=fixture();f.positions.length=0;
  await f.n.onEvent({id:100,type:'ENGINE_STATE_CHANGED',mode:'PAPER',metadata:{from:'STOPPED',to:'STARTING'}});assert.equal(f.sent.length,0);
  await f.n.onEvent({id:101,type:'ENGINE_STATE_CHANGED',mode:'PAPER',metadata:{from:'STARTING',to:'RUNNING'}});
  await f.n.onEvent({id:101,type:'ENGINE_STATE_CHANGED',mode:'PAPER',metadata:{from:'STARTING',to:'RUNNING'}});
  f.positions.push(f.p);f.bot.state='STOPPED';await f.n.onEvent({id:102,type:'ENGINE_STATE_CHANGED',mode:'PAPER',metadata:{from:'RUNNING',to:'STOPPED'}});
  assert.equal(f.sent.length,2);assert.match(f.sent[0].text,/🚀 TRADING BOT V3 INICIADO/);assert.match(f.sent[1].text,/🛑 TRADING BOT V3 DETENIDO/);
  assert.match(f.sent[1].text,/1 posición abierta/);assert.doesNotMatch(f.sent[1].text,/todo cerrado/i);
});
test('important incident, recovery, duplicate events and routine noise',async()=>{
  const f=fixture(),data={mode:'PAPER',settlementAsset:'USDT',reason:'TRANSIENT_DATABASE_ERROR',requiresManualStart:true};
  await f.n.incident('mysql',data,{immediate:true,type:'CRITICAL'});await f.n.incident('mysql',data,{immediate:true,type:'CRITICAL'});
  await f.n.incident('mysql',data,{recovered:true});await f.n.incident('mysql',data,{recovered:true});
  for(const type of ['SCAN_COMPLETED','OPPORTUNITY_CREATED','HEARTBEAT'])await f.n.onEvent({type,metadata:{}});
  assert.equal(f.sent.length,2);assert.match(f.sent[0].text,/MySQL no responde/);assert.match(f.sent[1].text,/MySQL restablecida/);assert.match(f.sent[1].text,/reiniciar PAPER manualmente/);
  await f.n.riskTransition(f.bot,{state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS'});assert.equal(f.sent.length,2);
});
for(const [name,failure] of [['400',{httpStatus:400,retryable:false,errorCode:'TELEGRAM_REJECTED'}],['429',{httpStatus:429,retryable:true,retryAfterMs:9000,errorCode:'RATE_LIMITED'}],['timeout',{retryable:true,ambiguous:true,errorCode:'TIMEOUT'}],['503',{httpStatus:503,retryable:true,ambiguous:true,errorCode:'TELEGRAM_SERVER_ERROR'}]])
test('bounded retry policy for '+name+' survives restart and respects retry_after',async()=>{
  const f=fixture();let posts=0;f.telegram.send=async()=>{posts++;return {ok:false,...failure};};
  const record=await f.n.delivery.register('close:example',f.bot,'CLOSE','message');await f.n.delivery.attempt(record);
  for(let i=0;i<20;i++)await f.n.delivery.drain();assert.equal(posts,1);
  const worker=new NotificationDelivery(f.telegram,{now:f.now});await worker.drain();assert.equal(posts,1);
  if(name==='400'){f.advance(86400000);await worker.drain();assert.equal(posts,1);assert.equal(record.metadata.status,'FAILED');}
  else{if(name==='429'){f.advance(8999);await worker.drain();assert.equal(posts,1);f.advance(1);}else f.advance(1000);
    await worker.drain();assert.equal(posts,2);for(let i=0;i<10;i++){f.advance(100000);await worker.drain();}
    assert.equal(posts,4);assert.equal(record.metadata.attemptCount,4);assert.ok(['FAILED','DELIVERY_UNCONFIRMED'].includes(record.metadata.status));}
});
test('crash after registration before HTTP and expired in-flight attempt recover; SENT and legacy records never repeat',async()=>{
  const f=fixture(),queued=await f.n.delivery.register('queued',f.bot,'CLOSE','queued');
  const crashed=await f.n.delivery.register('in-flight',f.bot,'CLOSE','in-flight');
  await crashed.update({metadata:{...crashed.metadata,status:'SENDING',attemptCount:1,leaseUntil:f.now()+30000,lastAttemptAt:new Date(f.now()).toISOString()}});
  f.events.push(row({id:10,type:'TELEGRAM_DELIVERY',metadata:{key:'legacy',status:'DELIVERY_UNCONFIRMED'}}));
  const worker=new NotificationDelivery(f.telegram,{now:f.now});await worker.drain();assert.equal(f.sent.length,1);assert.equal(queued.metadata.status,'SENT');
  f.advance(30000);await worker.drain();await worker.drain();assert.equal(f.sent.length,2);assert.equal(crashed.metadata.status,'SENT');
});
test('concurrent observers acquire one stable event key and one send lease',async()=>{
  const f=fixture(),worker=new NotificationDelivery(f.telegram,{now:f.now});
  const records=await Promise.all([f.n.delivery.register('same',f.bot,'CLOSE','text'),worker.register('same',f.bot,'CLOSE','text')]);
  assert.equal(records[0].id,records[1].id);await Promise.all([f.n.delivery.attempt(records[0]),worker.attempt(records[1])]);assert.equal(f.sent.length,1);
});
test('restart after durable close before observer recovers new close, first deployment skips old history',async()=>{
  const f=fixture();await f.n.delivery.epoch(f.now());f.close();f.advance(1000);
  const restarted=f.make();restarted.start();try{await restarted.queue;assert.equal(f.deliveries('CLOSE').length,1);}finally{restarted.stop();}
  const old=fixture();old.close();old.advance(60000);const deployment=old.make();deployment.start();try{await deployment.queue;assert.equal(old.sent.length,0);}finally{deployment.stop();}
});
test('dynamic symbols and copy are escaped and bounded; unknown financial data is omitted',()=>{
  const f=fixture();f.p.symbol='<BTC&"USDT>';const text=formatNotification('ENTRY',{position:f.p});
  assert.match(text,/&lt;BTC&amp;"USDT&gt;/);assert.doesNotMatch(text,/<BTC/);assert.ok(text.length<4096);
  assert.equal(formatNotification('BREAK_EVEN',{position:f.p,confirmed:false}),null);
  assert.equal(formatNotification('SCANNER',f.bot),null);
});
test('LIVE partial/replacement remains silent about BE until persisted protection is confirmed',async()=>{
  const f=fixture();f.p.mode=f.bot.mode='LIVE';f.n.baselineOpen.add(1);f.exit(33,33,'PARTIAL');f.p.partialTaken=true;
  f.p.thesis.executionState.reconciliationPending=true;await f.n.observePosition(f.p);assert.equal(f.sent.length,0);
  f.p.thesis.executionState.reconciliationPending=false;await f.n.observePosition(f.p);assert.equal(f.sent.length,1);
  f.advance(1000);f.p.exitState={stopUpdates:[{price:100.1,reason:'BREAK_EVEN',at:new Date(f.now()).toISOString()}]};
  f.orders.push({id:3,positionId:1,kind:'SL',status:'NEW',stopPrice:100.1});f.p.status='RECONCILING';
  await f.n.onEvent({type:'STOP_UPDATED',metadata:{positionId:1}});assert.equal(f.sent.length,1);
  f.p.status='OPEN_PROTECTED';f.p.thesis.executionState.protectionsConfirmed=false;await f.n.observePosition(f.p);assert.equal(f.sent.length,1);
  f.p.thesis.executionState.protectionsConfirmed=true;await f.n.observePosition(f.p);assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/BREAK-EVEN CONFIRMADO/);
});
test('a missing derived R does not block an otherwise reconciled monetary close',async()=>{
  const f=fixture();f.close();f.p.realizedR=null;await f.n.observePosition(f.p);
  assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/Resultado neto total: \+198,00/);assert.equal(f.p.realizedR,null,'read-only notification policy');
});
test('429 cooldown applies to new messages after restart, not just the failed message',async()=>{
  const f=fixture();let posts=0;f.telegram.send=async()=>{posts++;return {ok:false,httpStatus:429,retryable:true,retryAfterMs:9000};};
  const first=await f.n.delivery.register('first',f.bot,'ENTRY','first');await f.n.delivery.attempt(first);
  const restarted=new NotificationDelivery(f.telegram,{now:f.now});const second=await restarted.register('second',f.bot,'CLOSE','second');
  await restarted.attempt(second);assert.equal(posts,1);f.advance(9000);
  f.telegram.send=async()=>{posts++;return {ok:true,messageId:posts};};await restarted.drain();assert.equal(posts,3);
});
test('future retries cannot starve a ready close behind a full batch',async()=>{
  const f=fixture();for(let i=0;i<30;i++){const r=await f.n.delivery.register('future:'+i,f.bot,'ENTRY','future');await r.update({metadata:{...r.metadata,nextAttemptAt:f.now()+60000}});}
  await f.n.delivery.register('ready',f.bot,'CLOSE','ready');await f.n.delivery.drain();assert.deepEqual(f.sent.map(s=>s.text),['ready']);
});
test('incident recovery cancels an obsolete retry and reports recovery after a successful retry',async()=>{
  const f=fixture(),data={mode:'PAPER',settlementAsset:'USDT',reason:'TRANSIENT_DATABASE_ERROR'};
  f.telegram.send=async()=>({ok:false,retryable:true,errorCode:'TIMEOUT',ambiguous:true});
  await f.n.incident('obsolete',data,{immediate:true,type:'CRITICAL'});await f.n.incident('obsolete',data,{recovered:true});
  assert.equal(f.deliveries()[0].metadata.status,'SUPERSEDED');f.advance(60000);await f.n.delivery.drain();assert.equal(f.sent.length,0);
  await f.n.incident('retry-success',data,{immediate:true,type:'CRITICAL'});f.advance(1000);
  f.telegram.send=async text=>{f.sent.push({text});return {ok:true,messageId:f.sent.length};};await f.n.delivery.drain();
  await f.n.incident('retry-success',data,{recovered:true});assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/SISTEMA RECUPERADO/);
});
test('restart recovers a real engine transition committed before notification preparation',async()=>{
  const f=fixture();f.positions.length=0;await f.n.delivery.epoch(f.now());f.advance(1000);
  f.events.push(row({id:f.events.length+1,type:'ENGINE_STATE_CHANGED',mode:'PAPER',createdAt:new Date(f.now()),metadata:{from:'STARTING',to:'RUNNING',settlementAsset:'USDT'}}));
  const restarted=f.make();restarted.start();try{await restarted.queue;assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/TRADING BOT V3 INICIADO/);}finally{restarted.stop();}
});
test('SQL second precision cannot lose a close in the outbox activation second',async()=>{
  const f=fixture();f.advance(500);await f.n.delivery.epoch(f.now());f.close();
  f.p.closedAt=new Date(Math.floor(f.now()/1000)*1000);f.advance(1000);const restarted=f.make();restarted.start();
  try{await restarted.queue;assert.equal(f.deliveries('CLOSE').length,1);}finally{restarted.stop();}
});
test('legacy accounting-pending markers cannot bypass the first deployment cutoff',async()=>{
  const f=fixture();f.close();await f.n.waitPosition(f.p,f.now()-10000,{kind:'FINAL_CLOSE',closedAt:f.p.closedAt});f.advance(60000);
  const deployed=f.make();deployed.start();try{await deployed.queue;await deployed.sweep();assert.equal(f.sent.length,0);assert.equal(f.deliveries().length,0);}finally{deployed.stop();}
});
test('a short-lived confirmed opening is not consumed by the already-closed position state',async()=>{
  const f=fixture();f.advance(1000);const opened={type:'POSITION_OPENED',mode:'PAPER',metadata:{positionId:1},createdAt:new Date(f.now())};
  f.close();await f.n.onEvent(opened);await f.n.onEvent(opened);
  assert.equal(f.deliveries('ENTRY').length,1);assert.equal(f.deliveries('CLOSE').length,1);assert.match(f.sent[0].text,/NUEVA POSICIÓN/);assert.match(f.sent[1].text,/POSICIÓN CERRADA/);
});
test('restart recovers opening and final facts of a short-lived trade in order',async()=>{
  const f=fixture();await f.n.delivery.epoch(f.now());f.advance(1000);
  f.events.push(row({id:f.events.length+1,type:'POSITION_OPENED',mode:'PAPER',metadata:{positionId:1},createdAt:new Date(f.now())}));
  f.close();f.advance(1000);const restarted=f.make();restarted.start();
  try{await restarted.queue;assert.equal(f.deliveries('ENTRY').length,1);assert.equal(f.deliveries('CLOSE').length,1);assert.match(f.sent[0].text,/NUEVA POSICIÓN/);assert.match(f.sent[1].text,/POSICIÓN CERRADA/);}finally{restarted.stop();}
});
test('financial event persistence never waits for a Telegram network promise',async()=>{
  const f=fixture();let resolveSend;f.telegram.send=()=>new Promise(resolve=>{resolveSend=resolve;});
  const Events=service('events'),events=new Events();events.onOperationalEvent=event=>f.n.enqueue(()=>f.n.onEvent(event));
  const persisted=await events.add('POSITION_OPENED','confirmed','INFO',{positionId:1,mode:'PAPER'});
  assert.equal(persisted.type,'POSITION_OPENED');for(let i=0;i<20&&!resolveSend;i++)await new Promise(r=>setImmediate(r));
  assert.ok(resolveSend);resolveSend({ok:true,messageId:1});await f.n.queue;
});

test('HTTP adapter validates Telegram JSON, records safe errors and never leaks credentials',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),filename=require.resolve('../src/services/telegram');
  const requests=[],errors=[],config={enabled:true,status:'CONNECTED',...Object.fromEntries(service('credential-status').credentialFields('telegram').map(k=>[k,'encrypted-fixture']))};let response={status:200,data:{ok:true,result:{message_id:42}}},failure;
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,process:{env:{}},require:name=>{
    if(name==='axios')return {post:async(url,body,options)=>{requests.push({url,body,options});if(failure)throw failure;return response;}};
    if(name==='../models')return {TelegramConfiguration:{findOne:async()=>({...config,update:async()=>{}})}};
    if(name==='../utils/crypto')return {decrypt:()=> 'secret-must-not-be-logged'};
    if(name==='./connection-diagnostics')return {observe:(_a,_b,_c,fn)=>fn()};
    if(name==='./credential-status')return service('credential-status');throw Error(name);
  }});
  const telegram=new module.exports({add:async(...args)=>errors.push(args)});
  assert.equal((await telegram.send('safe',{parseMode:'HTML'})).messageId,42);assert.equal(requests[0].body.parse_mode,'HTML');assert.equal(requests[0].options.timeout,10000);
  for(const status of [400,429,503]){failure={response:{status,data:{parameters:{retry_after:7}}},message:'secret-must-not-be-logged'};
    const result=await telegram.send('safe');assert.equal(result.httpStatus,status);assert.equal(result.retryable,status!==400);assert.equal(result.retryAfterMs,7000);}
  failure={code:'ECONNABORTED',message:'secret-must-not-be-logged'};assert.equal((await telegram.send('safe')).ambiguous,true);
  failure=null;response={status:200,data:{ok:false,error_code:400}};assert.equal((await telegram.send('safe')).retryable,false);
  response={status:200,data:{ok:true}};assert.equal((await telegram.send('safe')).ok,false);
  assert.equal((await telegram.send('x'.repeat(4097))).errorCode,'MESSAGE_TOO_LONG');assert.doesNotMatch(JSON.stringify(errors),/secret-must-not-be-logged/);
});

function dynamicAdapters(f){
  const vm=require('node:vm'),fs=require('node:fs'),models=require('../src/models');let failure;
  class Clock extends Date{constructor(...args){super(...(args.length?args:[f.now()]));}static now(){return f.now();}}
  const load=name=>{const module={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../src/services/'+name),'utf8'),{module,process,Date:Clock,require:dependency=>{
    if(dependency==='../models')return models;
    if(dependency==='./credential-status')return service('credential-status');
    if(dependency==='../utils/crypto')return {encrypt:()=>({ciphertext:'encrypted',iv:'iv',tag:'tag'}),decrypt:()=> 'private-fixture'};
    if(dependency==='./connection-diagnostics')return {observe:(_a,_b,_c,fn)=>fn()};
    if(dependency==='axios')return {post:async(_url,{text},options)=>{f.sent.push({text,options});if(failure)throw failure;return {status:200,data:{ok:true,result:{message_id:f.sent.length}}};}};
    throw Error(dependency);
  }});return module.exports;};
  const adapter=new(load('telegram'))({add:async(...data)=>f.logs.push(data)});
  f.telegram.send=adapter.send.bind(adapter);f.telegram.availability=adapter.availability.bind(adapter);
  return {secrets:new(load('secrets'))(),adapter,fail:error=>failure=error};
}

test('RUNNING OFF -> save credentials -> ON sends future partial, BE and close, never the old entry',async()=>{
  const f=fixture(),{secrets}=dynamicAdapters(f);f.telegramConfig.enabled=false;
  await f.n.observePosition(f.p);await f.n.observePosition(f.p);await f.n.delivery.drain();
  assert.equal(f.bot.state,'RUNNING');assert.equal(f.sent.length,0);assert.equal(f.logs.length,0);
  assert.equal(f.deliveries()[0].metadata.status,'DISABLED');assert.equal(f.deliveries()[0].metadata.attemptCount,0);
  f.advance(2000);await secrets.saveTelegram('new-private-token','new-private-chat',true);f.advance(1000);
  f.exit(35,35,'PARTIAL');await f.n.observePosition(f.p);assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/PARCIAL EJECUTADO/);
  f.advance(1000);f.p.currentStop=100.1;f.p.exitState={stopUpdates:[{price:100.1,reason:'BREAK_EVEN',at:new Date(f.now()).toISOString()}]};
  f.orders.push({id:3,positionId:1,kind:'SL',status:'ACTIVE',stopPrice:100.1});await f.n.observePosition(f.p);
  assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/BREAK-EVEN CONFIRMADO/);
  f.close();await f.n.observePosition(f.p);assert.equal(f.sent.length,3);assert.match(f.sent[2].text,/POSICIÓN CERRADA/);
  assert.ok(f.sent.every(x=>!/NUEVA POSICIÓN/.test(x.text)));assert.equal(f.bot.state,'RUNNING');
});

test('RUNNING ON -> OFF drops pending retries without attempts or retry writes on subsequent sweeps',async()=>{
  const f=fixture(),{secrets,fail}=dynamicAdapters(f);fail({code:'ETIMEDOUT'});
  await f.n.observePosition(f.p);assert.equal(f.deliveries()[0].metadata.status,'RETRY');
  await secrets.saveTelegram(undefined,undefined,false);f.advance(1000);await f.n.delivery.drain();
  assert.equal(f.deliveries()[0].metadata.status,'DISABLED');assert.equal(f.deliveries()[0].metadata.attemptCount,1);
  const before=JSON.stringify(f.events),logs=f.logs.length;
  for(let i=0;i<5;i++){f.advance(60000);await f.n.delivery.drain();await f.n.observePosition(f.p);}
  assert.equal(JSON.stringify(f.events),before);assert.equal(f.logs.length,logs);assert.equal(f.sent.length,1);assert.equal(f.bot.state,'RUNNING');
});

test('activation boundary survives observer restart and excludes an unobserved historical close',async()=>{
  const f=fixture(),{secrets}=dynamicAdapters(f);f.telegramConfig.enabled=false;f.close();f.advance(1000);
  await secrets.saveTelegram(undefined,undefined,true);f.advance(1000);
  const restarted=f.make();restarted.notificationSince=f.now()-10000;
  await restarted.observePosition(f.p);assert.equal(f.sent.length,0);assert.equal(f.deliveries('CLOSE')[0].metadata.status,'DISABLED');
  assert.equal(f.events.find(e=>e.type==='TELEGRAM_PENDING').metadata.state,'DONE','OFF is a normal terminal notification outcome, not a request for manual review');
  const marker=await restarted.delivery.register('old-pending',f.bot,'CLOSE','old',{occurredAt:f.now()-5000});
  await restarted.delivery.attempt(marker);assert.equal(marker.metadata.status,'DISABLED');assert.equal(marker.metadata.attemptCount,0);
});

test('missing and invalid credentials are distinct from normal OFF and from temporary network errors',async()=>{
  const f=fixture(),{adapter,fail}=dynamicAdapters(f);f.telegramConfig.enabled=false;
  assert.equal((await adapter.send('off')).disabled,true);assert.equal(f.telegramConfig.status,undefined);assert.equal(f.logs.length,0);
  f.telegramConfig.enabled=true;f.telegramConfig.tokenIv=null;
  assert.equal((await adapter.availability()).state,'MISSING_CREDENTIALS');
  assert.equal((await adapter.send('missing')).errorCode,'TELEGRAM_CREDENTIALS_REQUIRED');assert.equal(f.sent.length,0);
  await assert.rejects(adapter.send('missing',{strict:true}),{code:'TELEGRAM_CREDENTIALS_REQUIRED'});assert.equal(f.logs.length,0);
  f.telegramConfig.tokenIv='iv';fail({response:{status:401,data:{}}});const invalid=await adapter.send('invalid');
  assert.equal(invalid.retryable,false);assert.equal(f.telegramConfig.status,'INVALID_CREDENTIALS');
  fail({code:'ECONNABORTED'});const timeout=await adapter.send('timeout');assert.equal(timeout.errorCode,'TIMEOUT');assert.equal(timeout.retryable,true);assert.equal(f.telegramConfig.status,'TEMPORARY_ERROR');
  fail(null);await adapter.send('ok');assert.equal(f.telegramConfig.status,'CONNECTED');
  assert.doesNotMatch(JSON.stringify(f.logs),/private-fixture|new-private-token|new-private-chat/);
});

test('activation admits a new confirmed opening and real START/STOP transitions',async()=>{
  const f=fixture(),{secrets}=dynamicAdapters(f);f.telegramConfig.enabled=false;await secrets.saveTelegram(undefined,undefined,true);
  f.advance(1000);f.p.openedAt=new Date(f.now());await f.n.observePosition(f.p);assert.equal(f.sent.length,1);
  await f.n.onEvent({id:500,mode:'PAPER',type:'ENGINE_STATE_CHANGED',createdAt:new Date(f.now()),metadata:{from:'STARTING',to:'RUNNING'}});
  f.bot.state='STOPPED';f.advance(1000);await f.n.onEvent({id:501,mode:'PAPER',type:'ENGINE_STATE_CHANGED',createdAt:new Date(f.now()),metadata:{from:'RUNNING',to:'STOPPED'}});
  assert.equal(f.sent.length,3);assert.match(f.sent[1].text,/INICIADO/);assert.match(f.sent[2].text,/DETENIDO/);
});

test('one shared WS failure across 100 symbols creates one alert and recovery waits for every affected symbol',async()=>{
  const f=fixture(),symbols=Array.from({length:100},(_,i)=>'S'+i+'USDT'),unfresh=new Set(symbols);
  f.engine.market={fresh:s=>!unfresh.has(s),timeframeFresh:()=>true,snapshot:()=>({watched:symbols,globalBlocked:unfresh.size>50})};
  for(const symbol of symbols)await f.n.onEvent({type:'MARKET_SYMBOL_STALE',mode:'PAPER',metadata:{symbol,transport:{shared:true,groupId:8}}});
  assert.equal(f.events.filter(e=>e.type==='TELEGRAM_INCIDENT').length,1);f.advance(10001);
  await f.n.flushIncident(f.events.find(e=>e.type==='TELEGRAM_INCIDENT'));assert.equal(f.sent.length,1);
  for(const symbol of symbols.slice(0,99)){unfresh.delete(symbol);await f.n.onEvent({type:'MARKET_SYMBOL_RECOVERED',metadata:{symbol,transport:{shared:true,groupId:8}}});}
  await f.n.recoverIncidents(f.bot);assert.equal(f.sent.length,1);
  unfresh.clear();await f.n.onEvent({type:'MARKET_SYMBOL_RECOVERED',metadata:{symbol:symbols.at(-1),transport:{shared:true,groupId:8}}});
  await f.n.onEvent({type:'MARKET_SYMBOL_RECOVERED',metadata:{symbol:symbols.at(-1),transport:{shared:true,groupId:8}}});assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/SISTEMA RECUPERADO/);
});
