const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const Execution=service('execution'),Engine=service('engine');
const {valueCommissions,valuedFillCommission,pendingError,pendingMessage}=service('commissions');
const {AccountingService}=service('accounting');
const {projectPositionHistory}=service('position-history');
const {mergePolicy}=service('policy');
const time=Date.parse('2026-09-30T13:01:58.102Z');
const trade=(asset='BNB',amount='0.00002087')=>({id:413590511,orderId:14264412616,symbol:'SOLUSDC',side:'SELL',price:'121.6200',qty:'0.37',realizedPnl:'0',commission:amount,commissionAsset:asset,time});
const quote=request=>({asset:request.asset,settlementAsset:request.settlementAsset,asOf:request.at,price:900,source:'VERIFIED_FILL_TIMESTAMP_RATE',reference:'fixture-rate-evidence'});
test('settlement-asset commission is valued without price conversion',async()=>{
  const value=await valueCommissions([trade('USDC','0.02')],'USDC',{},()=>assert.fail('price conversion not needed'));
  assert.equal(value.convertedTotal,0.02);assert.equal(value.status,'VALUED');assert.equal(value.commissions[0].asset,'USDC');
});
test('foreign commission uses an auditable rate at the fill timestamp',async()=>{
  const value=await valueCommissions([trade()],'USDC',{},quote);
  assert.equal(value.convertedTotal,0.00002087*900);assert.equal(value.commissions[0].amount,'0.00002087');assert.equal(value.commissions[0].conversionPrice,900);
  const replay=await valueCommissions([trade()],'USDC',value,()=>assert.fail('durable evidence must be reused'));
  assert.deepEqual(replay,value);
});
test('foreign commission without reliable conversion remains native and pending',async()=>{
  const value=await valueCommissions([trade()],'USDC');
  assert.equal(value.status,'PENDING');assert.equal(value.convertedTotal,null);assert.equal(value.commissions[0].convertedAmount,null);assert.equal(value.commissions[0].asset,'BNB');
});
test('current, wrong-pair and unattributed prices cannot pretend historical precision',async()=>{
  for(const modify of [q=>({...q,asOf:q.asOf+1}),q=>({...q,settlementAsset:'USDT'}),q=>({...q,reference:''}),q=>({...q,price:NaN})]) {
    const value=await valueCommissions([trade()],'USDC',{},r=>modify(quote(r)));assert.equal(value.status,'PENDING');
  }
});
test('mixed currency fees never become a summed settlement amount',async()=>{
  const value=await valueCommissions([trade(),{...trade('USDC','0.02'),id:2}],'USDC');
  assert.equal(value.convertedTotal,null);assert.equal(value.knownConvertedTotal,0.02);assert.equal(value.commissions.length,2);
});
test('persisted DECIMAL trailing zeros retain verified price conversion evidence',async()=>{
  const accounting=await valueCommissions([trade()],'USDC',{},quote);
  const fill={exchangeTradeId:String(trade().id),commission:'0.000020870000',commissionAsset:'BNB',executedAt:new Date(time)};
  assert.equal(valuedFillCommission(fill,{settlementAsset:'USDC',thesis:{commissionAccounting:accounting}}),0.00002087*900);
});

function executionFixture({asset='BNB',resolver,entryStatus='FILLED',qty='0.37',failStop=false,unconfirmedStop=false}={}) {
  let exposure=0,seq=15;
  const positions=[],intents=[],fills=[],sent=[],records=[],remotes=new Map();
  resetModels({
    Position:{count:async({where})=>positions.filter(p=>where.status.includes(p.status)&&(!where.symbol||where.symbol===p.symbol)).length,create:async values=>{const p=row({id:5,...values});positions.push(p);return p;}},
    Order:{findOne:async()=>intents.find(o=>o.kind==='CLOSE'&&!['CANCELED','CANCELLED','REJECTED','EXPIRED','NOT_SENT'].includes(o.status)),findAll:async()=>intents,findOrCreate:async({where,defaults})=>{const existing=intents.find(o=>o.clientOrderId===where.clientOrderId);if(existing)return[existing,false];const o=row({id:seq++,...defaults,clientOrderId:where.clientOrderId});intents.push(o);return[o,true];}},
    Fill:{findOrCreate:async({where,defaults})=>{const existing=fills.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(existing)return[existing,false];const f=row({...defaults});fills.push(f);return[f,true];}},
  });
  const protective=()=>[...remotes.values()].filter(o=>o.type==='STOP_MARKET'||o.type==='TAKE_PROFIT_MARKET');
  const binance={
    assertTrading:async()=>{},positions:async()=>exposure?[{symbol:'SOLUSDC',positionSide:'BOTH',positionAmt:String(exposure),markPrice:'121.62'}]:[],
    account:async()=>({assets:[{asset:'USDC',availableBalance:'1000'}]}),positionMode:async()=>({dualSidePosition:false}),configure:async()=>{},validate:async()=>{},qQty:async(_symbol,value)=>String(value),
    orderByClientId:async(symbol,id)=>unconfirmedStop && intents.find(o=>o.clientOrderId===id)?.kind==='SL'?null:remotes.get(id)||null,
    submit:async(params,position,purpose)=>{
      sent.push(purpose);
      if(purpose==='SL'&&failStop)throw Object.assign(Error('Stop rejected'),{code:'PROTECTION_REJECTED'});
      let remote={...params,orderId:String(14264412616+sent.length),clientOrderId:params.newClientOrderId,status:'NEW',executedQty:'0',avgPrice:'0'};
      if(purpose==='ENTRY'){remote={...remote,status:entryStatus,executedQty:qty,avgPrice:Number(qty)?'121.62':'0'};exposure=-Number(qty);}
      if(purpose==='CLOSE'){remote={...remote,status:'FILLED',executedQty:params.quantity,avgPrice:'121.63'};exposure=0;}
      remotes.set(params.newClientOrderId,remote);return remote;
    },
    poll:async(symbol,id,clientId)=>remotes.get(clientId),openOrders:async()=>protective().filter(o=>!unconfirmedStop || o.type!=='STOP_MARKET'),
    trades:async()=>[{...trade(asset),orderId:remotes.get(intents.find(o=>o.kind==='ENTRY').clientOrderId).orderId}],
  };
  const execution=new Execution(binance,{add:async(...args)=>records.push(args)},{send:async()=>{}},{validatePostFill:()=>({accepted:true,violations:[]})});
  execution.commissionResolver=resolver;
  execution.protectionWait=async()=>{};
  const policy=mergePolicy({settlementAsset:'USDC',maxOpenPositions:3}),op={symbol:'SOLUSDC',settlementAsset:'USDC',direction:'SHORT',strategy:'MEAN_REVERSION',entryReference:121.59,stopPrice:122.26,targetCandidates:[120.23]},plan={quantity:0.37,notional:44.9883,margin:44.9883,leverage:1,riskUsd:0.2463};
  return{execution,positions,intents,fills,sent,records,remotes,open:()=>execution.open(op,plan,policy,'LIVE',{}),params:{op,plan,policy}};
}
test('fill with settlement fee reaches protected state and stores actual commissions',async()=>{
  const f=executionFixture({asset:'USDC'}),p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.entryFee,0.00002087);assert.equal(f.fills.length,1);assert.deepEqual(f.sent,['ENTRY','SL','TP']);
});
test('fill with reliable foreign fee conversion reaches net post-fill risk check',async()=>{
  const f=executionFixture({resolver:quote}),p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.entryFee,0.00002087*900);assert.equal(p.thesis.commissionAccounting.status,'VALUED');
});
test('fill plus provider failure keeps confirmed SL/TP, stores native fee, and never flattens',async()=>{
  const f=executionFixture({resolver:async()=>{throw Error('historical provider unavailable');}}),p=await f.open();
  assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.netPnl,null);assert.equal(p.fees,null);assert.equal(p.thesis.commissionAccounting.status,'PENDING');assert.equal(p.thesis.executionState.protectionsConfirmed,true);assert.equal(f.fills[0].commissionAsset,'BNB');assert.deepEqual(f.sent,['ENTRY','SL','TP']);
});
test('order rejected before fill never sends protection or flatten',async()=>{
  const f=executionFixture({entryStatus:'REJECTED',qty:'0'});await assert.rejects(f.open(),{code:'REJECTED_ENTRY_NO_FILL'});assert.deepEqual(f.sent,['ENTRY']);assert.equal(f.positions[0].status,'RECONCILING');
});
test('accepted order without fill remains uncertain and never invents exposure',async()=>{
  const f=executionFixture({entryStatus:'NEW',qty:'0'});await assert.rejects(f.open(),{code:'EXECUTION_STATE_UNKNOWN'});assert.deepEqual(f.sent,['ENTRY']);assert.equal(f.positions[0].thesis.executionFailure.code,'EXECUTION_STATE_UNKNOWN');
});
test('confirmed fill with stop failure follows reduce-only emergency close',async()=>{
  const f=executionFixture({failStop:true});await assert.rejects(f.open(),{code:'PROTECTION_REJECTED'});assert.deepEqual(f.sent,['ENTRY','SL','CLOSE']);assert.equal(f.remotes.get(f.intents.find(o=>o.kind==='CLOSE').clientOrderId).reduceOnly,true);assert.equal(f.positions[0].status,'RECONCILING');
});
test('protection absent from both REST views after bounded retries preserves safety close reason',async()=>{
 const f=executionFixture({unconfirmedStop:true});await assert.rejects(f.open(),{code:'PROTECTION_UNCONFIRMED'});
 assert.deepEqual(f.sent,['ENTRY','SL','CLOSE']);assert.equal(f.positions[0].closeReason,'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED');assert.equal(f.positions[0].thesis.safetyClose.cause,'PROTECTION_UNCONFIRMED');
});
test('eventual active protection confirmation succeeds within bounded read retries without flatten',async()=>{
 const p={id:5,symbol:'SOLUSDC',managedByBot:true,stopPrice:122.26,thesis:{}},waits=[];let reads=0;
 const stop={symbol:p.symbol,clientOrderId:'BOTV3_5_SL',orderId:'99',type:'STOP_MARKET',side:'BUY',positionSide:'BOTH',closePosition:true,stopPrice:'122.26',status:'NEW'};
 const execution=Object.create(Execution.prototype);Object.assign(execution,{binance:{positions:async()=>[{symbol:p.symbol,positionAmt:'-0.37'}],openOrders:async()=>++reads===3?[stop]:[],orderByClientId:async()=>null},events:{add:async()=>{}},protectionWait:async ms=>waits.push(ms),flattenUnprotected:()=>assert.fail('no flatten')});
 await execution.confirmProtections(p,['SL']);assert.equal(reads,3);assert.deepEqual(waits,[250,500]);
});
test('partial fill is recorded before emergency close uses actual filled quantity',async()=>{
  const f=executionFixture({entryStatus:'PARTIALLY_FILLED',qty:'0.1'});await assert.rejects(f.open(),{code:'EXECUTION_STATE_UNKNOWN'});assert.equal(f.positions[0].quantity,0.1);assert.equal(f.intents.find(o=>o.kind==='CLOSE').quantity,'0.1');
});
test('fresh execution service after error recovers persisted entry with zero duplicate MARKET calls',async()=>{
  const f=executionFixture(),p=await f.open();
  const restarted=new Execution(f.execution.binance,f.execution.events,{send:async()=>{}});
  await restarted.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
  await f.execution.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
  assert.equal(f.sent.filter(kind=>kind==='ENTRY').length,1);assert.equal(f.intents.filter(o=>o.kind==='ENTRY').length,1);
});

function reconciliationFixture({trades=[trade(),{...trade(),id:413590692,orderId:14264418977,side:'BUY',realizedPnl:'-0.0037',time:time+10110}],entryStatus='FILLED',missingEntry=false,noIntent=false,remoteOpen=false,resolver,auditCode=null}={}) {
  const p=row({id:5,mode:'LIVE',symbol:'SOLUSDC',settlementAsset:'USDC',side:'SHORT',strategy:'MEAN_REVERSION',managedByBot:true,status:'RECONCILING',quantity:0.37,remainingQuantity:0.37,margin:44.9994,notional:44.9994,plannedRiskUsd:0.2368,initialRiskUsd:0.2368,entryPrice:121.62,openedAt:new Date(time-3000),thesis:{},exchangeSnapshot:{},policySnapshot:{}});
  const intents=noIntent?[]:[row({id:15,kind:'ENTRY',mode:'LIVE',positionId:5,clientOrderId:'BOTV3_5_ENTRY',exchangeOrderId:missingEntry?null:'14264412616',status:missingEntry?'SUBMITTING':'FILLED'})];
  if(trades.some(t=>t.side==='BUY'))intents.push(row({id:18,kind:'CLOSE',positionId:5,clientOrderId:'BOTV3_5_CLOSE_1790773327488',exchangeOrderId:'14264418977',status:'FILLED'}));
  const persisted=[],records=[],transitions=[];
  resetModels({Position:{findAll:async()=>p.status==='ENTRY_FAILED'?[]:[p]},Order:{findAll:async()=>intents},Event:{findAll:async()=>auditCode?[{id:18,metadata:{clientOrderId:'BOTV3_5_ENTRY',errorCode:String(auditCode)}}]:[]},Fill:{findOrCreate:async({where,defaults})=>{const found=persisted.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(found)return[found,false];const f=row({...defaults});persisted.push(f);return[f,true];}}});
  const remote={symbol:'SOLUSDC',positionSide:'BOTH',positionAmt:'-0.37',entryPrice:'121.62',markPrice:'121.62',leverage:1};
  const orders=['SL','TP'].map((kind,i)=>({symbol:'SOLUSDC',orderId:String(99+i),clientOrderId:`BOTV3_5_${kind}`,side:'BUY',positionSide:'BOTH',closePosition:true,type:i?'TAKE_PROFIT_MARKET':'STOP_MARKET',stopPrice:i?'120.23':'122.26'}));
  const bot=row({mode:'LIVE',state:'RUNNING'}),engine=Object.create(Engine.prototype);
  Object.assign(engine,{binance:{account:async()=>({assets:[],positions:[]}),positions:async()=>remoteOpen?[remote]:[],openOrders:async()=>remoteOpen?orders:[],allOrders:async()=>[],trades:async()=>trades,income:async()=>[],exchange:async()=>({marginAsset:'USDC',step:'0.01'}),orderByClientId:async()=>missingEntry?null:{status:entryStatus,orderId:'14264412616',executedQty:trades.length?'0.37':'0'}},events:{add:async(...args)=>records.push(args)},execution:{commissionResolver:resolver},config:async()=>bot,positionClosed:async()=>records.push(['CLOSED']),degrade:async(...args)=>{transitions.push(args);bot.state='DEGRADED';},setState:async state=>{bot.state=state;}});
  return{engine,p,intents,persisted,records,transitions,bot};
}
test('incident replay: balanced native BNB fills finalize flat position before accounting warning',async()=>{
  const f=reconciliationFixture();await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.quantity,0.37);assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.margin,0);assert.equal(f.p.notional,0);assert.equal(f.p.plannedRiskUsd,0);assert.equal(f.p.grossPnl,-0.0037);assert.equal(f.p.netPnl,null);assert.equal(f.persisted.length,2);assert.equal(f.engine.accountingWarnings[0].exposure,'NONE');assert.equal(f.transitions.length,0);
  await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='CLOSED').length,1);assert.equal(f.persisted.length,2);
  assert.equal(f.p.thesis.executionState.orderResolutionState,'CLOSE_CONFIRMED');assert.equal(f.p.thesis.executionState.historicalFillState,'CONFIRMED');assert.deepEqual(f.engine.executionIncidents,[]);
});

test('A: accepted ENTRY whose POST times out is found by the same ID and reaches SL then TP with one fill/accounting application',async()=>{
  const f=executionFixture({asset:'USDC'}),b=f.execution.binance,originalSubmit=b.submit;
  const transport=new (service('binance'))({}, {add:async()=>{}});
  Object.assign(transport,{assertTrading:async()=>{},assertPositionExposure:async()=>{},qQty:b.qQty,orderByClientId:b.orderByClientId,
    get:async()=>({futuresOrder:async params=>{await originalSubmit(params,{id:5},'ENTRY');throw Object.assign(Error('response timeout after accepted POST'),{code:'ETIMEDOUT'});}})});
  require('../src/models').Order.findOne=async({where})=>f.intents.find(o=>o.clientOrderId===where.clientOrderId);
  b.submit=(params,position,purpose)=>purpose==='ENTRY'?transport.submit(params,position,purpose):originalSubmit(params,position,purpose);
  const p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(f.positions.length,1);assert.equal(f.fills.length,1);
  assert.deepEqual(f.sent,['ENTRY','SL','TP']);assert.equal(p.thesis.commissionAccounting.status,'VALUED');
  const restarted=new Execution(b);await restarted.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
  b.income=async()=>[];const accounting=Object.create(Engine.prototype);Object.assign(accounting,{binance:b,execution:f.execution,events:{add:async()=>{}}});
  await accounting.syncLiveAccounting(p);const fees=p.fees;await accounting.syncLiveAccounting(p);
  assert.equal(f.sent.filter(kind=>kind==='ENTRY').length,1);assert.equal(f.fills.length,1);assert.equal(p.fees,fees);
});

test('session -4130 replay resolves only audited protective rejections once, preserving unknown orphan intents',async()=>{
  const f=reconciliationFixture({resolver:quote});
  const rejected=row({id:20,positionId:5,symbol:'SOLUSDC',kind:'SL_REPLACE',status:'SUBMITTING',clientOrderId:'BOTV3_5_SL_REPLACE_A',createdAt:new Date(time)});
  const unknown=row({id:21,positionId:5,symbol:'SOLUSDC',kind:'SL_REPLACE',status:'SUBMITTING',clientOrderId:'BOTV3_5_SL_REPLACE_B',createdAt:new Date(time)});
  f.intents.push(rejected,unknown);
  const lookup=f.engine.binance.orderByClientId;
  f.engine.binance.orderByClientId=async(s,id,algo)=>algo?null:lookup(s,id);
  // Explicitly match Sequelize's JSON predicate without reading a real DB.
  require('../src/models').Event.findOne=async({where})=>where[require('sequelize').Op.and].logic===rejected.clientOrderId?{id:99,metadata:{errorCode:'-4130'}}:null;
  await f.engine.reconcileLive();assert.equal(rejected.status,'REJECTED');assert.equal(unknown.status,'SUBMITTING');assert.equal(f.p.status,'CLOSED');
  assert.equal(f.engine.unresolvedExecutionOrders.some(o=>o.id===21),true);
  await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='EXECUTION_INTENT_RESOLVED').length,1);assert.equal(f.persisted.length,2);
});

test('resolved execution failure pauses without START, even while BNB accounting remains pending',async()=>{
 for(const legacy of [false,true]){
 const f=reconciliationFixture();f.bot.state='DEGRADED';
 const since=new Date();
 Object.assign(f.engine,{stateEpoch:0,setState:Engine.prototype.setState,degradation:{reason:'ENGINE_FAILURE',component:'EXECUTION',errorCode:'UNKNOWN',positionIds:legacy?[]:[5],since},lastError:'Hard Stop no confirmado'});
 f.p.status='CLOSED';f.p.thesis.executionFailure={code:'UNKNOWN',at:new Date(since.getTime()-42).toISOString()};
 f.p.thesis.executionState={orderResolutionState:'AWAITING_RECONCILIATION',historicalFillState:'UNKNOWN'};
 await f.engine.reconcileLive();
 assert.equal(f.bot.state,'PAUSED');assert.equal(f.engine.degradation,null);assert.equal(f.engine.lastError,null);assert.equal(f.p.status,'CLOSED');assert.equal(f.p.netPnl,null);assert.deepEqual(f.engine.executionIncidents,[]);
 f.engine.market={snapshot:()=>({state:'CONNECTED',watched:['SOLUSDC']}),fresh:()=>true,features:()=>({})};
 const health=f.engine.recoveryStatus(f.bot);assert.equal(health.executionState,'CONFIRMED');assert.equal(health.accountingState,'PARTIALLY_VALUED');assert.equal(health.degradedReason,null);
 }
});

test('reconciliation does not clear unrelated engine failures or resume LIVE trading',async()=>{
 const f=reconciliationFixture();f.bot.state='DEGRADED';
 Object.assign(f.engine,{stateEpoch:0,setState:Engine.prototype.setState,degradation:{reason:'ENGINE_FAILURE',component:'EXECUTION',errorCode:'UNKNOWN',positionIds:[99],since:new Date()}});
 await f.engine.reconcileLive();assert.equal(f.bot.state,'DEGRADED');assert.ok(f.engine.degradation);
});
test('order absent from point lookup but present in allOrders links earlier entry and reconstructs balanced fills',async()=>{
  const f=reconciliationFixture({missingEntry:true});
  f.engine.binance.allOrders=async()=>[{clientOrderId:'BOTV3_5_ENTRY',orderId:'14264412616',status:'FILLED',executedQty:'0.37',avgPrice:'121.62'}];
  await f.engine.reconcileLive();
  assert.equal(f.intents[0].exchangeOrderId,'14264412616');assert.equal(f.p.status,'CLOSED');assert.equal(f.persisted.length,2);
  assert.equal(f.p.grossPnl,-0.0037);assert.equal(f.p.remainingQuantity,0);
});
test('userTrades foreign commission persists native data, and verified conversion restores net',async()=>{
  const f=reconciliationFixture({resolver:quote});await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.fees,2*0.00002087*900);assert.equal(f.persisted[0].commissionAsset,'BNB');assert.equal(f.engine.accountingWarnings.length,0);assert.equal(f.p.netPnl,-0.0037-2*0.00002087*900);
});
test('legacy foreign SL reference cannot block confirmed close accounting or erase the safety cause',async()=>{
 const f=reconciliationFixture({resolver:quote});f.p.status='CLOSED';f.p.closeReason='BINANCE_CONFIRMED_CLOSE';f.p.thesis.executionFailure={message:'Hard Stop no confirmado por REST; no se continúa a Take Profit.'};
 f.intents.push(row({id:20,kind:'SL',clientOrderId:'BOTV3_5_SL',exchangeOrderId:'old-algo',status:'EXPIRED'}));
 const lookup=f.engine.binance.orderByClientId;
 f.engine.binance.orderByClientId=async(symbol,id,algo)=>algo?Promise.reject(Object.assign(Error('foreign LIT order'),{code:'BINANCE_ORDER_IDENTITY_MISMATCH',responseSymbol:'LITUSDT',exchangeOrderId:'old-algo'})):lookup(symbol,id);
 require('../src/models').Event.findAll=async()=>[{type:'UNPROTECTED_AUTO_CLOSE',metadata:{positionId:5}}];
 await f.engine.reconcileLive();assert.equal(f.p.closeReason,'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED');assert.equal(f.intents.at(-1).status,'INVALID_REFERENCE');assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');
 await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='LIVE_PROTECTION_IDENTITY_MISMATCH').length,1);
});
test('protected live position plus unvalued native fee remains RUNNING with an accounting warning',async()=>{
  const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.remainingQuantity,0.37);assert.equal(f.engine.accountingWarnings[0].exposure,'PROTECTED');assert.equal(f.transitions.length,0);assert.equal(f.bot.state,'RUNNING');assert.ok(f.p.thesis.commissionAccounting.provisionalReserve>0);
});
test('later historical valuation invalidates Learning cache and keeps fills idempotent',async()=>{
  const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();
  f.engine.cachedLearning={at:Date.now(),stats:['old']};f.engine.execution.commissionResolver=quote;
  await f.engine.reconcileLive();assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');assert.equal(f.engine.cachedLearning,null);assert.equal(f.persisted.length,1);assert.equal(f.engine.accountingWarnings.length,0);assert.equal(f.records.filter(e=>e[0]==='COMMISSION_VALUED').length,1);
  await f.engine.reconcileLive();assert.equal(f.persisted.length,1);assert.equal(f.records.filter(e=>e[0]==='COMMISSION_VALUED').length,1);
});
test('missing previously observed userTrades preserves native commission evidence and blocks as FILL_UNKNOWN',async()=>{
  const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();const native=JSON.parse(JSON.stringify(f.p.thesis.commissionAccounting.commissions));
  f.engine.binance.trades=async()=>[];await f.engine.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.thesis.commissionAccounting.status,'FILL_UNKNOWN');assert.deepEqual(f.p.thesis.commissionAccounting.commissions,native);assert.equal(f.transitions.at(-1)[0],'BINANCE_FILL_UNKNOWN');
});
test('persisted native fee conflicting with Binance blocks accounting and leaves confirmed protection intact',async()=>{
  const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();f.persisted[0].commissionAsset='USDC';
  await assert.rejects(f.engine.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});assert.equal(f.p.status,'OPEN_PROTECTED');
});
test('confirmed entry quantity exceeding userTrades stays protected with FILL_UNKNOWN, never zero-valued',async()=>{
  const f=reconciliationFixture({remoteOpen:true,trades:[{...trade('USDC','0.01'),qty:'0.1'}]});
  await f.engine.reconcileLive();
  assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.thesis.commissionAccounting.status,'FILL_UNKNOWN');
  assert.equal(f.p.entryFee,null);assert.equal(f.p.fees,null);assert.equal(f.p.netPnl,null);
  assert.equal(f.transitions[0][0],'BINANCE_FILL_UNKNOWN');assert.equal(f.engine.accountingWarnings[0].exposure,'PROTECTED');
});
test('terminal rejected intent without fills frees provisional slot, capital, margin and risk',async()=>{
  const f=reconciliationFixture({trades:[],entryStatus:'REJECTED'});await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');for(const key of ['quantity','remainingQuantity','margin','notional','plannedRiskUsd'])assert.equal(f.p[key],0);assert.equal(f.intents[0].status,'REJECTED');assert.equal(f.p.thesis.executionState.fillConfirmed,false);assert.equal(f.bot.state,'RUNNING');
});
test('provisional position created before any intent finalizes as not sent',async()=>{
  const f=reconciliationFixture({trades:[],noIntent:true});await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');assert.equal(f.p.thesis.executionState.orderStatus,'NOT_SENT');
});
test('accepted no-fill and missing ambiguous exchange order keep the slot under manual review',async()=>{
  for(const args of [{entryStatus:'NEW'},{missingEntry:true}]) {
    const f=reconciliationFixture({trades:[],...args});await f.engine.reconcileLive();assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.p.remainingQuantity,0.37);assert.equal(f.bot.state,'RECONCILING');
  }
});
test('incident replay: persisted -1111 audit plus two flat Binance history reads finalizes no-fill once',async()=>{
  const f=reconciliationFixture({trades:[],missingEntry:true,auditCode:-1111});
  await f.engine.reconcileLive();assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.p.remainingQuantity,0.37);
  await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.margin,0);assert.equal(f.p.plannedRiskUsd,0);
  assert.equal(f.p.thesis.executionState.orderResolutionState,'NO_FILL_CONFIRMED');assert.equal(f.p.thesis.executionState.rejectAuditEventId,18);
  assert.equal(f.intents[0].status,'REJECTED');assert.equal(f.records.filter(e=>e[0]==='LIVE_ENTRY_FINALIZED_NO_FILL').length,1);
  await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='LIVE_ENTRY_FINALIZED_NO_FILL').length,1);
});
test('pending accounting without a documented reserve still blocks financial risk',async()=>{
  resetModels({Position:{findAll:async()=>[{id:5,thesis:{commissionAccounting:{status:'PENDING'}}}]}});
  await assert.rejects(new AccountingService().snapshot({mode:'LIVE',settlementAsset:'USDC'}, {}, []),{code:'ACCOUNTING_RESERVE_UNAVAILABLE'});
});
test('daily reporting and position history never display BNB as USDC fees or net',async()=>{
  const position={id:5,mode:'LIVE',symbol:'SOLUSDC',settlementAsset:'USDC',side:'SHORT',managedByBot:true,quantity:0.37,entryPrice:121.62,remainingQuantity:0,thesis:{}};
  const fill={...trade(),exchangeTradeId:String(trade().id),quantity:'0.37',price:121.62,executedAt:new Date(time),positionId:5,orderId:15,Position:position};
  resetModels({Position:{},Fill:{findAll:async()=>[fill]},Order:{findAll:async()=>[{id:15,kind:'ENTRY'}]}});
  const presentation=await new AccountingService().presentation({mode:'LIVE',settlementAsset:'USDC'}, {}, [{asset:'USDC'}],new Date(time+1000));
  assert.equal(presentation.selected.feesToday,null);assert.equal(presentation.selected.realizedMovementsToday[0].commissions,null);assert.equal(presentation.selected.realizedMovementsToday[0].nativeCommissions[0].asset,'BNB');
  const history=projectPositionHistory(position,[{id:15,kind:'ENTRY'}],[fill]);assert.equal(history.realizedResult.commissions,null);assert.equal(history.realizedResult.netPnl,null);
});
test('health separates partial valuation from execution degradation and manual START',async()=>{
  const engine=Object.create(Engine.prototype),bot=row({mode:'LIVE',state:'RUNNING',settlementAsset:'USDC'});
  Object.assign(engine,{config:async()=>bot,stateEpoch:0,events:{add:async()=>{}},market:{snapshot:()=>({state:'CONNECTED',watched:['SOLUSDC']}),fresh:()=>true,features:()=>({})},accountingWarnings:[{positionId:5,exposure:'NONE'}]});
  await engine.fail(pendingError([5]),'EXECUTION');
  const health=engine.recoveryStatus(bot);assert.equal(health.degradedReason,null);assert.equal(health.degradedComponent,null);assert.equal(health.lastError,null);assert.equal(health.requiresManualStart,false);assert.equal(health.accountingState,'PARTIALLY_VALUED');assert.equal(health.accountingWarnings[0].exposure,'NONE');assert.equal(bot.state,'RUNNING');
});
test('restart initializes reconciliation without entering or duplicating MARKET',async()=>{
  const f=reconciliationFixture(),engine=f.engine;
  resetModels({ExchangeCredential:{count:async()=>1},Position:{findAll:async({where})=>where.status === 'OPEN_PROTECTED'?[]:[f.p]},Order:{findAll:async()=>f.intents},Fill:{findOrCreate:async({defaults})=>[row(defaults),true]}});
  engine.degrade=async()=>{}; // Production degradation requires RUNNING.
  Object.assign(engine,{restoreCooldowns:async()=>{},market:noNetwork,binance:{...engine.binance,submit:()=>assert.fail('restart must not submit')},stateEpoch:0});
  engine.exits = { restorePaper() {} };
  await engine.initialize();clearInterval(engine.reconcileTimer);
  assert.equal(f.p.status,'CLOSED');assert.equal(f.p.remainingQuantity,0);assert.equal(f.bot.state,'STOPPED');assert.equal(engine.accountingWarnings[0].exposure,'NONE');
});
test('START after missing fill evidence blocks before timers or a new MARKET',async()=>{
  const f=reconciliationFixture(),engine=f.engine;
  f.bot.state='DEGRADED';f.bot.policy=mergePolicy({allocatedCapital:100});
  Object.assign(engine,{validatePolicy:()=>{},livePreflight:async()=>{await engine.reconcileLive();throw Object.assign(Error('missing fills'),{code:'BINANCE_FILL_UNKNOWN'});},market:{stop:()=>{}}});
  resetModels({Position:{findAll:async()=>[f.p],count:async()=>0},Order:{findAll:async()=>f.intents},Fill:{findOrCreate:async({defaults})=>[row(defaults),true]}});
  await assert.rejects(engine.start(true),{code:'BINANCE_FILL_UNKNOWN'});
  assert.equal(engine.scanTimer,undefined);assert.equal(f.p.status,'CLOSED');assert.equal(engine.starting,false);assert.equal(f.bot.state,'DEGRADED');
});
test('restart emergency close: negative point lookup falls back to allOrders, attributes owned fills once and finalizes accounting',async()=>{
  const source=[{...trade(),commissionAsset:'USDC',commission:'0.022'},{...trade(),id:413590692,orderId:14264418977,side:'BUY',realizedPnl:'-0.0037',commissionAsset:'USDC',commission:'0.022',time:time+10110}];
  const f=reconciliationFixture({trades:source}),close=f.intents.find(o=>o.kind==='CLOSE');
  await close.update({exchangeOrderId:null,status:'SUBMITTING'});
  f.p.thesis.stopReplacement={version:2,state:'EXCHANGE_FLAT_ACCOUNTING_PENDING',at:new Date(time-3000).toISOString(),clientOrderId:'BOTV3_5_SL_REPLACE',closeClientOrderId:close.clientOrderId};f.p.closeReason='SAFETY_CLOSE_STOP_REPLACE';
  f.engine.binance.orderByClientId=async(_s,id)=>id==='BOTV3_5_ENTRY'?{status:'FILLED',orderId:'14264412616',executedQty:'.37'}:null;
  f.engine.binance.allOrders=async()=>[{symbol:'SOLUSDC',clientOrderId:close.clientOrderId,orderId:'14264418977',status:'FILLED',executedQty:'.37',avgPrice:'121.62'}];
  f.engine.execution.events=f.engine.events;
  await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');assert.equal(f.persisted.length,2);
  const fees=f.p.fees;await f.engine.reconcileLive();assert.equal(f.persisted.length,2);assert.equal(f.p.fees,fees);assert.equal(f.records.filter(e=>e[0]==='SAFETY_POSITION_CLOSED').length,1);
});
