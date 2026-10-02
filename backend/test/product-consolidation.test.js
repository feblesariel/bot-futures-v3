const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const {Op}=require('sequelize');
const {factoryPolicy,mergePolicy}=service('policy');
const {presets,controlledFields,applyPreset,profileName}=service('risk-profiles');
const {restoreDefaults}=service('restore-defaults');
const Notifications=service('operational-notifications');
const {formatNotification:format}=service('notification-formatters');

function matches(record,query={}) {
  if(query.attribute?.path)return query.attribute.path.split('.').reduce((v,k)=>v?.[k],record)===query.logic;
  return Reflect.ownKeys(query).every(key=>{
    const target=query[key];
    if(key===Op.and)return (Array.isArray(target)?target:[target]).every(item=>matches(record,item));
    if(typeof key==='symbol')return true;
    if(target&&typeof target==='object'&&Op.lt in target)return record[key]<target[Op.lt];
    return record[key]===target;
  });
}
function ledger() {
  const records=[],messages=[];let time=Date.parse('2026-10-01T10:00:00Z'),tail=Promise.resolve();
  const bot=row({singletonKey:1,mode:'LIVE',settlementAsset:'USDT',state:'RUNNING',policy:factoryPolicy(),revision:1});
  resetModels({Configuration:{findOne:async()=>bot},sequelize:{transaction:fn=>{const task=tail.then(()=>fn({LOCK:{UPDATE:'UPDATE'}}));tail=task.catch(()=>{});return task;}},
    Event:{findOne:async({where,order})=>{const found=records.filter(record=>matches(record,where));return order?found.at(-1):found[0];},create:async values=>{const record=row({...values,id:records.length+1,createdAt:new Date(time)});records.push(record);return record;}},
    Position:{findAll:async()=>[]}});
  const engine={events:{},config:async()=>bot,policy:()=>bot.policy,reconcileTimer:1,market:{snapshot:()=>({state:'CONNECTED'})},watchRows:[]};
  const telegram={send:async message=>{messages.push(message);return {ok:true};}};
  const make=()=>new Notifications(engine,telegram,{now:()=>time});
  return {records,messages,engine,telegram,make,bot,advance:ms=>{time+=ms;},now:()=>time};
}

for(const [name,preset] of Object.entries(presets))test(`${name}: exact preset, custom overrides, reselection and unrelated fields`,()=>{
  const current=mergePolicy({strategyEngineVersion:'3.1',topN:50,watchN:10,allocatedCapital:987,reinvestmentMode:'OFF',minScore:83});
  const applied=applyPreset(current,name);
  assert.deepEqual(Object.fromEntries(controlledFields.map(key=>[key,applied[key]])),preset);
  for(const key of Object.keys(current).filter(key=>!controlledFields.includes(key)&&key!=='riskProfile'))assert.deepEqual(applied[key],current[key]);
  assert.equal(profileName(applied),name);
  for(const key of controlledFields){const custom={...applied,[key]:applied[key]+.01};assert.equal(profileName(custom),'CUSTOM');assert.deepEqual(applyPreset(custom,name),applied);}
  for(const key of ['maxDirectionalRiskPct','maxStrategyRiskPct','maxCorrelatedRiskPct'])assert.ok(preset[key]<=preset.maxTotalOpenRiskPct);
  assert.ok(preset.maxSymbolRiskPct<=preset.maxRiskPerTradePct);assert.ok(preset.maxDailyLossPct<=preset.maxWeeklyLossPct);assert.ok(preset.maxWeeklyLossPct<=preset.maxDrawdownPct);
});
test('factory 30/8, Pro and Moderado are canonical; existing policies remain 50/10 and Pro',async()=>{
  const policy=factoryPolicy();assert.equal(policy.topN,30);assert.equal(policy.watchN,8);assert.equal(policy.strategyEngineVersion,'3.1');assert.equal(profileName(policy),'BALANCED');
  const existing=mergePolicy({topN:50,watchN:10,strategyEngineVersion:'3.1'});assert.equal(existing.topN,50);assert.equal(existing.watchN,10);assert.equal(existing.strategyEngineVersion,'3.1');
  const Engine=service('engine');let defaults;
  resetModels({Configuration:{findOrCreate:async args=>{defaults=args.defaults;return [row(args.defaults)];}}});
  await Engine.prototype.config.call({});assert.deepEqual(defaults.policy,policy);
});
test('presets preserve stop sizing and leverage cannot expand risk budget or bypass hard caps',()=>{
  const Risk=service('portfolio').PortfolioRiskEngine,risk=new Risk();
  const op={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,spreadPct:.02,funding:0,volatility:1,validUntil:2000};
  const portfolio={state:'NORMAL',riskBasis:10000,capital:10000,botEquity:10000,accountEquity:10000,freeCapital:10000,availableRisk:1000,openRisk:0,multiplier:1};
  const exchange={filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'.001',minQty:'.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
  for(const name of Object.keys(presets)){
    const policy=applyPreset(factoryPolicy(),name),plan=risk.plan(op,policy,portfolio,[],new Map(),exchange,1000);
    const moreLeverage=risk.plan(op,{...policy,maxLeverage:20},portfolio,[],new Map(),exchange,1000);
    assert.equal(plan.accepted,true);assert.equal(moreLeverage.riskUsd,plan.riskUsd);assert.ok(plan.riskUsd<=portfolio.riskBasis*policy.maxRiskPerTradePct/100);
    const full=risk.plan(op,policy,portfolio,Array.from({length:policy.maxOpenPositions},()=>({managedByBot:true})),new Map(),exchange,1000);assert.equal(full.accepted,false);
  }
});

function restoration(mode='LIVE') {
  const untouched={environmentPolicies:{PAPER:{policy:{topN:50},settlementAsset:'USDC'},LIVE:{policy:{topN:47}}},paperBalance:'124.45',paperInitialEquity:'120',paperGeneration:9,champion:{sample:9},challenger:{sample:2},settlementAsset:'USDC',mode,state:'STOPPED',onboardingCompleted:true};
  const bot=row({...untouched,singletonKey:1,revision:12,policy:mergePolicy({allocatedCapital:120,topN:50,watchN:10,strategyEngineVersion:'3.1',minScore:85,liveFeeEstimatePct:.2,paperFeePct:.1})});
  const before=structuredClone(untouched),events=[];let open=0,jobs=0;const queries=[];
  resetModels({Configuration:{findOne:async()=>bot},sequelize:{transaction:fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Position:{count:async args=>{queries.push(args.where);return open;}},BacktestRun:{count:async()=>jobs},Event:{create:async event=>{events.push(event);return event;}}});
  const engine={binance:noNetwork,contextBusy:false,config:async()=>bot};
  return {bot,before,engine,events,queries,request:{mode,revision:12,confirmation:'RESTORE DEFAULTS'},open:value=>{open=value;},jobs:value=>{jobs=value;}};
}
for(const mode of ['LIVE','PAPER'])test(`restore ${mode}: only active policy, no economic/history/secrets reset`,async()=>{
  const f=restoration(mode);await restoreDefaults(f.engine,{running:false},f.request);
  for(const [key,value] of Object.entries(f.before))assert.deepEqual(f.bot[key],value);
  assert.equal(f.bot.revision,13);assert.equal(f.bot.policy.allocatedCapital,120);assert.equal(f.bot.policy.topN,30);assert.equal(f.bot.policy.watchN,8);
  assert.equal(f.bot.policy.strategyEngineVersion,'3.1');assert.equal(profileName(f.bot.policy),'BALANCED');
  assert.deepEqual(f.bot.policy.strategyPolicies,factoryPolicy().strategyPolicies);assert.equal(f.engine.contextBusy,false);
  assert.equal(f.queries[0].mode,mode);assert.equal(f.queries[0].managedByBot,true);assert.equal(f.events.length,1);assert.equal(f.events[0].metadata.financialReset,false);
  assert.equal(mode==='LIVE'?f.bot.policy.paperFeePct:f.bot.policy.liveFeeEstimatePct,mode==='LIVE'?.1:.2);
});
test('restore blocks RUNNING/PAUSED, positions/uncertainty, Research, transition, stale context and missing confirmation',async()=>{
  for(const state of ['RUNNING','PAUSED','DEGRADED','RECONCILING']){const f=restoration();f.bot.state=state;await assert.rejects(restoreDefaults(f.engine,{},f.request),{code:'ENGINE_MUST_STOP'});assert.equal(f.bot.revision,12);}
  for(const key of ['starting','stopping','contextBusy','maintenancePromise']){const f=restoration();f.engine[key]=true;await assert.rejects(restoreDefaults(f.engine,{},f.request),{code:'CONTEXT_BUSY'});}
  for(const [change,code] of [[f=>f.open(1),'MANAGED_POSITION_OPEN'],[f=>f.jobs(1),'RESEARCH_BUSY'],[f=>f.request.mode='PAPER','CONFIG_CONTEXT_CHANGED'],[f=>f.request.revision=11,'CONFIG_CONTEXT_CHANGED'],[f=>f.request.confirmation='','CONFIRMATION_REQUIRED']]){
    const f=restoration();change(f);const previous=structuredClone(f.bot.policy);await assert.rejects(restoreDefaults(f.engine,{},f.request),{code});assert.deepEqual(f.bot.policy,previous);assert.equal(f.bot.revision,12);assert.equal(f.engine.contextBusy,false);
  }
  const f=restoration();await assert.rejects(restoreDefaults(f.engine,{running:true},f.request),{code:'RESEARCH_BUSY'});
});

for(const type of ['RSI_ARMED','RSI_EXPIRED','RSI_EXTREME_ARMED','RSI_EXTREME_EXPIRED','OPPORTUNITY_CREATED','DETECTED','WATCHING','EXPIRED','REJECTED_LOW_SCORE','SCORE_BELOW_THRESHOLD','SCORE_RECALCULATED','POST_TERMINAL_EVIDENCE','CONFIRMATION_RESET','WATCHLIST_CHANGED','SCAN_COMPLETED','NO_SETUP'])test(`Telegram rejects internal noise ${type}`,async()=>{
  assert.equal(format(type,{symbol:'BTCUSDT'}),null);resetModels();await new Notifications({},noNetwork).onEvent({type});
});
test('Telegram durable claims deduplicate concurrent delivery, restart, retries and polling',async()=>{
  const f=ledger(),first=f.make(),second=f.make();const data={mode:'LIVE',settlementAsset:'USDT',state:'PAUSED'};
  await Promise.all([first.deliver('same','PAUSE',data),second.deliver('same','PAUSE',data)]);
  await f.make().deliver('same','PAUSE',data);assert.equal(f.messages.length,1);assert.equal(f.records.length,1);assert.equal(f.records[0].metadata.status,'SENT');
});
test('notification failure is non-critical and uncertain POST is never retried',async()=>{
  const f=ledger(),before=JSON.stringify(f.bot);let posts=0;f.telegram.send=async()=>{posts++;throw Error('secret stack');};
  await f.make().deliver('failure','START',{mode:'LIVE'});await f.make().deliver('failure','START',{mode:'LIVE'});
  assert.equal(posts,1);assert.equal(f.records[0].metadata.status,'DELIVERY_UNCONFIRMED');assert.equal(JSON.stringify(f.bot),before);assert.ok(!JSON.stringify(f.records).includes('secret'));
});
test('trailing throttles notifications only; BE always has independent stable identity',async()=>{
  const f=ledger(),observer=f.make(),data={position:{id:1,mode:'LIVE',symbol:'BTCUSDT',settlementAsset:'USDT'},update:{reason:'ATR_TRAILING',newStop:100,confirmed:true}};
  await observer.deliver('stop1','STOP',data,{positionId:1,throttle:true});f.advance(1000);
  await observer.deliver('stop2','STOP',data,{positionId:1,throttle:true});assert.equal(f.messages.length,1);assert.equal(f.records[1].metadata.status,'SUPPRESSED');
  await observer.deliver('be','STOP',{...data,update:{...data.update,reason:'BREAK_EVEN'}},{positionId:1});assert.equal(f.messages.length,2);
  f.advance(60000);await observer.deliver('stop3','STOP',data,{positionId:1,throttle:true});assert.equal(f.messages.length,3);
});
test('pause/stop/start and degraded/recovery notify once per persisted state transition',async()=>{
  const f=ledger(),observer=f.make();
  const transition=async(id,to,reason,from='RUNNING')=>observer.onEvent({id,type:'ENGINE_STATE_CHANGED',mode:'LIVE',createdAt:new Date(f.now()),metadata:{from,to,reason,settlementAsset:'USDT',autoRecoverable:true,notificationContext:{policy:factoryPolicy(),analyzedMarkets:30,activeWatch:8}}});
  await transition(1,'RUNNING','RUNNING','STARTING');assert.match(f.messages.at(-1),/Capital V3: 5\.000,00 USDT[\s\S]*Mercados analizados: 30[\s\S]*Active Watch: 8/);
  await transition(2,'PAUSED','PAUSED');assert.match(f.messages.at(-1),/MOTOR PAUSADO/);
  await transition(3,'STOPPED','STOPPED');assert.match(f.messages.at(-1),/MOTOR DETENIDO/);
  f.records.push(row({id:4,type:'ENGINE_STATE_CHANGED',mode:'LIVE',createdAt:new Date(f.now()),metadata:{to:'DEGRADED',reason:'MARKET_WS_STALE'}}));
  await transition(4,'DEGRADED','MARKET_WS_STALE');f.advance(84000);await transition(5,'RUNNING','AUTO_RECOVERY','DEGRADED');
  assert.match(f.messages.at(-1),/MOTOR RECUPERADO[\s\S]*1 min 24 s/);await transition(5,'RUNNING','AUTO_RECOVERY','DEGRADED');assert.equal(f.messages.length,5);
});
test('risk lock polling and restart have one notice until an unlock/new incident',async()=>{
  const f=ledger(),risk={state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS',ownPositionCount:1,riskMetrics:{dailyPnl:-1.98,dailyLossLimit:2}};
  await f.make().observeRisk(f.bot,risk);await f.make().observeRisk(f.bot,risk);assert.equal(f.messages.length,1);assert.match(f.messages[0],/1,98 USDT[\s\S]*2,00 USDT/);
  await f.make().observeRisk(f.bot,{state:'NORMAL'});await f.make().observeRisk(f.bot,risk);assert.equal(f.messages.length,2);
});

test('headless risk observation returns original result and Telegram failures cannot change it',async()=>{
  const f=ledger(),risk={state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS',ownPositionCount:1,riskMetrics:{dailyPnl:-2,dailyLossLimit:2}};
  const args=['LIVE',{settlementAsset:'USDT'},{capital:100},[]];let received;
  const original=async(...values)=>{received=values;return risk;};f.engine.portfolio={state:original};
  f.telegram.send=async()=>{throw Error('transport unavailable');};
  const observer=f.make();observer.start();
  try {
    assert.equal(await f.engine.portfolio.state(...args),risk);assert.deepEqual(received,args);await observer.queue;
    assert.equal(f.records.filter(e=>e.type==='TELEGRAM_DELIVERY').length,1);
    assert.equal(f.records.at(-1).metadata.status,'DELIVERY_UNCONFIRMED');assert.equal(risk.riskLockReason,'DAILY_LOSS');
  } finally {observer.stop();}
  assert.equal(f.engine.portfolio.state,original);
});

test('critical safety-close failure explains problem, attempted action and reconciliation without leaking errors',async()=>{
  const f=ledger(),db=require('../src/models'),p=row({id:7,symbol:'BTCUSDT',status:'OPEN_UNPROTECTED'});
  let query;db.Position={findAll:async options=>{query=options.where;return [];},findByPk:async()=>p};
  await f.make().onEvent({id:9,type:'UNPROTECTED_CLOSE_FAILED',mode:'LIVE',createdAt:new Date(f.now()),message:'private raw error',metadata:{positionId:7,settlementAsset:'USDT'}});
  assert.equal(query.settlementAsset,'USDT');assert.match(f.messages[0],/No se pudo confirmar el cierre de seguridad[\s\S]*Cierre de seguridad intentado[\s\S]*Reconciliando con Binance/);
  assert.doesNotMatch(f.messages[0],/private raw error|protección confirmada/);
});

test('execution degradation prefers known protection failure code and explains ongoing supervision',async()=>{
  const f=ledger(),db=require('../src/models');db.Position.findAll=async()=>[row({id:42,symbol:'BTCUSDT',status:'RECONCILING'})];
  await f.make().onEvent({id:12,type:'ENGINE_STATE_CHANGED',mode:'LIVE',createdAt:new Date(f.now()),metadata:{to:'DEGRADED',component:'EXECUTION',reason:'ENGINE_FAILURE',errorCode:'PROTECTION_UNCONFIRMED',positionIds:[42],requiresManualStart:true}});
  assert.match(f.messages[0],/INCIDENTE DE EJECUCIÓN[\s\S]*No se pudo confirmar la protección inicial[\s\S]*Contrato: BTCUSDT[\s\S]*Nuevas entradas bloqueadas[\s\S]*reconciliación automática supervisa/);
});

test('restore clears transient setups while preserving cooldowns and persisted data',async()=>{
  const f=restoration(),Legacy=service('legacy-rsi');
  const context=new Legacy(),until=Date.now()+600000;context.setCooldown(until);
  f.engine.strategies={contexts:new Map([['BTCUSDT',context]]),invalidate:()=>context.invalidate()};
  f.engine.opportunities=new Map([['candidate',{symbol:'BTCUSDT'}]]);f.engine.cachedLearning={key:'previous-policy'};
  await restoreDefaults(f.engine,{},f.request);
  assert.equal(context.status,'COOLDOWN');assert.equal(context.cooldownUntil,until);assert.equal(f.engine.opportunities.size,0);assert.equal(f.engine.cachedLearning,null);
  assert.deepEqual(f.bot.environmentPolicies,f.before.environmentPolicies);
});
test('visible engine aliases preserve historical internal IDs and do not rewrite snapshots',()=>{
  const {engineDisplayName}=service('product');for(const [id,label] of [['3','Legacy V3 Base'],['3.1','V3 Pro'],['V3','Legacy V3 Base'],['V3.1','V3 Pro']]){
    const snapshot={versionSnapshot:{strategyEngineVersion:id}};const before=JSON.stringify(snapshot);assert.equal(engineDisplayName(id),label);assert.equal(JSON.stringify(snapshot),before);
  }
});

test('LIVE opening waits for owned fill and protection confirmation; never intent, POST or ORDER_UNCERTAIN',async()=>{
  const f=ledger(),observer=f.make(),db=require('../src/models');
  const position=row({id:21,symbol:'BTCUSDT',mode:'LIVE',settlementAsset:'USDT',side:'LONG',strategy:'TREND_PULLBACK',status:'PENDING_ENTRY',managedByBot:true,openedAt:new Date(f.now()),entryPrice:100,stopPrice:98,currentStop:98,targetPrice:104,quantity:1,remainingQuantity:1,initialRiskUsd:2,leverage:2,policySnapshot:factoryPolicy(),thesis:{initialExecution:{quantity:1,entryPrice:100,leverage:2,riskUsd:2},executionState:{fillConfirmed:false,protectionsConfirmed:false}}});
  const orders=[row({id:1,kind:'ENTRY',filledQuantity:1,createdAt:new Date(f.now())})],fills=[row({id:1,orderId:1,quantity:1,price:100,side:'BUY',commission:0.01,commissionAsset:'USDT',executedAt:new Date(f.now())})];
  db.Order={findAll:async()=>orders};db.Fill={findAll:async()=>fills};
  await observer.observePosition(position);assert.equal(f.messages.length,0);
  position.status='OPEN_PROTECTED';await observer.observePosition(position);assert.equal(f.messages.length,0);
  position.thesis.executionState.fillConfirmed=true;await observer.observePosition(position);assert.equal(f.messages.length,0);
  position.thesis.executionState.protectionsConfirmed=true;position.thesis.executionState.orderResolutionState='ORDER_UNCERTAIN';await observer.observePosition(position);assert.equal(f.messages.length,0);
  position.thesis.executionState.orderResolutionState='OPEN_CONFIRMED';f.engine.execution={lock:true};await observer.observePosition(position);assert.equal(f.messages.length,0);
  f.engine.execution.lock=false;position.thesis.postFillRisk={accepted:false};await observer.observePosition(position);assert.equal(f.messages.length,0);
  position.thesis.postFillRisk.accepted=true;db.Fill.findAll=async()=>[];await observer.observePosition(position);assert.equal(f.messages.length,0);
  db.Fill.findAll=async()=>fills;await observer.observePosition(position);assert.equal(f.messages.length,1);assert.match(f.messages[0],/LONG ABIERTO/);
  await observer.observePosition(position);assert.equal(f.messages.length,1);
  position.side='SHORT';position.id=22;await observer.observePosition(position);assert.match(f.messages.at(-1),/SHORT ABIERTO/);
});
test('partial, BE, trailing and LIVE close consume persisted history and do not change position economics',async()=>{
  const f=ledger(),observer=f.make(),db=require('../src/models');
  const position=row({id:31,symbol:'BTCUSDT',mode:'LIVE',settlementAsset:'USDT',side:'LONG',strategy:'TREND_PULLBACK',status:'OPEN_PROTECTED',managedByBot:true,openedAt:new Date(f.now()-60000),entryPrice:100,stopPrice:98,currentStop:101,targetPrice:104,quantity:1,remainingQuantity:.67,initialRiskUsd:2,leverage:2,partialTaken:true,policySnapshot:factoryPolicy(),fees:.02,netPnl:.6,realizedR:.3,funding:-.01,exitState:{stopUpdates:[{price:100.02,reason:'BREAK_EVEN',at:new Date(f.now()).toISOString()},{price:101,reason:'ATR_TRAILING',at:new Date(f.now()+1000).toISOString()}]},thesis:{initialExecution:{quantity:1,entryPrice:100,leverage:2,riskUsd:2},executionState:{fillConfirmed:true,protectionsConfirmed:true},commissionAccounting:{status:'VALUED'}}});
  observer.baselineOpen.add(position.id);
  const orders=[row({id:1,kind:'ENTRY',createdAt:new Date(f.now()-60000)}),row({id:2,kind:'PARTIAL',filledQuantity:.33,createdAt:new Date(f.now())})];
  const fills=[row({id:1,orderId:1,quantity:1,price:100,side:'BUY',commission:.01,commissionAsset:'USDT',executedAt:new Date(f.now()-60000)}),row({id:2,orderId:2,quantity:.33,price:102,realizedPnl:.66,side:'SELL',commission:.01,commissionAsset:'USDT',executedAt:new Date(f.now())})];
  db.Order={findAll:async()=>orders};db.Fill={findAll:async()=>fills};
  const before=JSON.stringify(position);await observer.observePosition(position);await observer.observePosition(position);assert.equal(JSON.stringify(position),before);
  assert.equal(f.messages.length,3);assert.match(f.messages[0],/PARCIAL EJECUTADO[\s\S]*33%[\s\S]*67%[\s\S]*0,01 USDT/);assert.match(f.messages[1],/BREAK-EVEN ACTIVADO/);assert.match(f.messages[2],/TRAILING ACTUALIZADO/);
  position.status='RECONCILING';position.remainingQuantity=0;position.closedAt=new Date(f.now());await observer.observePosition(position);assert.equal(f.messages.length,3);
  position.status='CLOSED';await observer.observePosition(position);assert.equal(f.messages.length,3);
  Object.assign(position.thesis.executionState,{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED'});await observer.observePosition(position);assert.match(f.messages.at(-1),/POSICIÓN CERRADA[\s\S]*Funding: -0,01 USDT[\s\S]*✓ Parcial[\s\S]*✓ Break-even[\s\S]*✓ Trailing/);
  const count=f.messages.length;await f.make().observePosition(position);assert.equal(f.messages.length,count);
});
for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])test(`${strategy}: opening explanation uses only actual strategy evidence and snapshot policy`,()=>{
  const policy=factoryPolicy();policy.minScore=73;policy.strategyPolicies[strategy]={...policy.strategyPolicies[strategy],partialFraction:.27,partialAtR:1.7,breakEvenAtR:1.9,trailingAtR:2.7,timeStopHours:9};
  const op={regime:strategy==='MEAN_REVERSION'?'RANGE':'TREND_UP',score:82.4,meanReversionEvidence:strategy==='MEAN_REVERSION'?{extremeRsi:22.9}:undefined,featuresSnapshot:{'5m':{rsi:28.3}},reasons:strategy==='BREAKOUT'?['Compresión y ruptura de rango confirmadas.','Expansión ATR temporal 1.40x.']:[]};
  const text=format('ENTRY',{position:{symbol:'BTCUSDT',side:'LONG',strategy,policySnapshot:policy,thesis:{opportunity:op}},decisionHistory:{lifecycle:[{type:'CONFIRMATION_STARTED',checks:['regime','setup','recovery','structure','volume','momentum']},{type:'CONFIRMATION_CONFIRMED',evidence:{conditionValidSince:10000,confirmationAt:25000}}]}});
  assert.match(text,/Score 82,4 \/ 73/);assert.match(text,/27% en \+1,7 R[\s\S]*Break-even: \+1,9 R[\s\S]*desde \+2,7 R[\s\S]*9 h/);
  if(strategy==='MEAN_REVERSION')assert.match(text,/Mercado lateral[\s\S]*RSI mínimo 22,9[\s\S]*5,4[\s\S]*15 s/);
  if(strategy==='TREND_PULLBACK')assert.match(text,/Tendencia alcista[\s\S]*Estructura preservada[\s\S]*Momentum 5m recuperado[\s\S]*Volumen compatible/);
  if(strategy==='BREAKOUT')assert.match(text,/Ruptura confirmada[\s\S]*Rango comprimido[\s\S]*Expansión de volatilidad confirmada/);
  const unknown=format('ENTRY',{position:{symbol:'BTCUSDT',side:'LONG',strategy,thesis:{opportunity:{}}}});assert.doesNotMatch(unknown,/✓|Gestión esperada/);
});
test('pending commission suppresses definitive partial/close net and fees; funding remains sourced',()=>{
  const p={symbol:'BTCUSDT',mode:'LIVE',settlementAsset:'USDT',netPnl:1,realizedR:2,funding:-.01,thesis:{commissionAccounting:{status:'PENDING'}}};
  const text=format('CLOSE',{position:p});assert.match(text,/Resultado neto: Pendiente de valoración[\s\S]*Comisiones: Pendientes de valoración[\s\S]*Funding: -0,01 USDT/);assert.doesNotMatch(text,/\+1,00 USDT|Resultado: \+2/);
  assert.match(format('PARTIAL',{position:p,partial:{netPnl:1,commission:null,valuationPending:true}}),/Pendiente de valoración[\s\S]*Comisiones: Pendientes de valoración/);
});
