const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row } = require('./helpers');
const Engine = service('engine'), ledger = service('live-execution-state'), proof = service('manual-binance-intervention');
const cfg = require('../src/config');

function fixture() {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const entryAt = 1791238064466, closeAt = 1791244321580;
  const p = row({ id: 17, mode: 'LIVE', symbol: 'ZROUSDT', side: 'LONG', strategy: 'TEST', managedByBot: true,
    settlementAsset: 'USDT', status: 'OPEN_PROTECTED', quantity: 4.1, remainingQuantity: 4.1, entryPrice: 2.0969,
    initialRiskUsd: .17015, leverage: 1, currentStop: 2.0554, stopPrice: 2.0554, targetPrice: 2.1881,
    margin: 8.59729, partialTaken: false, openedAt: new Date(1791238061000), fundingState: { events: [] },
    thesis: { executionState: { fillConfirmed: true, exposure: 'PROTECTED', protectionsConfirmed: true },
      initialExecution: { quantity: 4.1, entryPrice: 2.0969, source: 'CONFIRMED_BINANCE_FILL' } },
    exchangeSnapshot: { positionSide: 'BOTH', step: '.1' } });
  const orders = [row({ id: 68, mode: 'LIVE', positionId: 17, symbol: p.symbol, kind: 'ENTRY', status: 'FILLED',
    clientOrderId: 'BOTV3_17_ENTRY_sanitized', exchangeOrderId: '7203285190', filledQuantity: 4.1 }),
    ...['SL','TP'].map((kind,i)=>row({ id:69+i,mode:'LIVE',positionId:17,symbol:p.symbol,kind,status:'NEW',
      clientOrderId:`BOTV3_17_${kind}_sanitized`,exchangeOrderId:String(2000001490725338+i) }))];
  const trades = [
    { id:431399999,orderId:7203285190,symbol:p.symbol,side:'BUY',positionSide:'BOTH',qty:'3.2',price:'2.0969',commission:'0.00335504',commissionAsset:'USDT',realizedPnl:'0',time:entryAt },
    { id:431400000,orderId:7203285190,symbol:p.symbol,side:'BUY',positionSide:'BOTH',qty:'0.9',price:'2.0969',commission:'0.00094360',commissionAsset:'USDT',realizedPnl:'0',time:entryAt },
    { id:431451667,orderId:7203860178,symbol:p.symbol,side:'SELL',positionSide:'BOTH',qty:'4.1',price:'2.1385',commission:'0.00438392',commissionAsset:'USDT',realizedPnl:'0.17056000',time:closeAt },
  ];
  const remote = [
    {orderId:'7203285190',symbol:p.symbol,clientOrderId:orders[0].clientOrderId,status:'FILLED',side:'BUY',positionSide:'BOTH',type:'MARKET',executedQty:'4.1',origQty:'4.1',avgPrice:'2.0969',time:entryAt,updateTime:entryAt},
    {orderId:'7203860178',symbol:p.symbol,clientOrderId:'aos_sanitized_external_close',status:'FILLED',side:'SELL',positionSide:'BOTH',type:'MARKET',reduceOnly:true,executedQty:'4.1',origQty:'4.1',avgPrice:'2.1385',time:closeAt,updateTime:closeAt},
  ];
  const positions = [p], fills = [], events = [], income = [], open = [], canceled = [];
  const bot = row({ mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:{scanMinutes:5} });
  let quantity = 0, crash = null;
  const native = ()=>({symbol:p.symbol,positionAmt:String(quantity),positionSide:'BOTH',entryPrice:quantity? '2.0969':'0',markPrice:'2.14',leverage:'1',marginType:'isolated'});
  resetModels({ sequelize:{authenticate:async()=>{}},
    Position:{ findAll:async({where})=>positions.filter(r=>(!where.symbol||r.symbol===where.symbol)&&
      (!where.status||(Array.isArray(where.status)?where.status.includes(r.status):r.status===where.status))),
      create:async defaults=>{const created=row({id:18,...defaults,thesis:{}});positions.push(created);return created;}, count:async()=>0 },
    Order:{findAll:async({where})=>where.positionId?orders.filter(o=>o.positionId===where.positionId):orders.filter(ledger.unresolved),
      findOrCreate:async({where,defaults})=>{let o=orders.find(o=>o.clientOrderId===where.clientOrderId);if(!o){o=row({id:orders.length+68,...where,...defaults});orders.push(o);}if(crash==='ORDER'){crash=null;throw Error('SIMULATED_CRASH_AFTER_OBSERVATION');}return[o];},
      update:async(values,{where})=>{orders.filter(o=>o.clientOrderId===where.clientOrderId).forEach(o=>Object.assign(o,values));} },
    Fill:{findOrCreate:async({where,defaults})=>{if(crash==='FILL'){crash=null;throw Error('SIMULATED_DB_WRITE_FAILURE');}let f=fills.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(!f){f=row({...where,...defaults});fills.push(f);}return[f];}},
    Event:{findOne:async()=>null,findAll:async()=>[]},ExchangeCredential:{count:async()=>1},
  });
  const e=Object.create(Engine.prototype);
  Object.assign(e,{config:async()=>bot,stateEpoch:0,events:{add:async(...args)=>{events.push(args);}},execution:{revision:0,closing:new Set()},
    binance:{account:async()=>({assets:[],positions:[]}),positions:async()=>[native()],openOrders:async()=>open,
      trades:async(symbol,args)=>trades.filter(t=>t.time>=args.startTime&&t.time<=args.endTime),income:async()=>income,allOrders:async()=>remote,
      exchange:async()=>({marginAsset:'USDT',step:'.1',tick:'.0001'}),
      orderByClientId:async(symbol,id)=>remote.find(r=>r.clientOrderId===id)||(ledger.protective(orders.find(o=>o.clientOrderId===id)?.kind)?{symbol,clientOrderId:id,status:'EXPIRED',orderId:orders.find(o=>o.clientOrderId===id)?.exchangeOrderId}:null),
      cancel:async order=>{canceled.push(order.clientOrderId);open.splice(open.indexOf(order),1);}},
    positionClosed:async()=>{},market:{snapshot:()=>({state:'CONNECTED',watched:['ZROUSDT']}),fresh:()=>true,features:()=>({'5m':{}})},
    scanTimer:1,reconcileTimer:1,lastScan:new Date(),watchRows:[{symbol:p.symbol}],policy:()=>({scanMinutes:5}),validatePolicy:()=>{},
    financial:async()=>({initialEquity:98}),portfolio:{state:async()=>({state:'NORMAL'})},
    liveReadiness:async()=>{await e.reconcileLive();return{checks:[{code:'ACCOUNT_TRADING',ok:!e.latestReconciliationBlockers.length},{code:'RISK_UNLOCKED',ok:true}]};},
  });
  return {e,p,orders,trades,remote,positions,fills,events,income,open,canceled,bot,
    quantity:value=>{quantity=value;}, crash:value=>{crash=value;},
    prove:()=>proof.proveReduction({position:p,ownedTrades:trades.slice(0,2),allTrades:trades,remoteOrders:remote,remoteQuantity:quantity,peers:positions})};
}
const near=(actual,expected)=>assert.ok(Math.abs(Number(actual)-expected)<1e-10,`${actual} != ${expected}`);

test('exact sanitized incident: external 7203860178 closes 4.1 ZRO with native fees/PnL, no financial POST, recovery eligible',async()=>{
  const f=fixture();await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');near(f.p.remainingQuantity,0);near(f.p.margin,0);near(f.p.plannedRiskUsd,0);
  assert.equal(f.p.closeReason,'MANUAL_BINANCE_CLOSE');near(f.p.exitPrice,2.1385);near(f.p.grossPnl,.17056);near(f.p.fees,.00868256);near(f.p.netPnl,.16187744);
  assert.equal(f.p.closedAt.toISOString(),'2026-10-05T23:52:01.580Z');assert.equal(f.fills.length,3);assert.equal(f.orders.length,4);
  assert.equal(f.p.thesis.executionState.historicalFillState,'CONFIRMED');assert.equal(f.p.thesis.executionState.reconciliationPending,false);
  assert.deepEqual(f.e.latestReconciliationBlockers,[]);assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,'MANUAL_BINANCE_CLOSE');
  assert.equal(f.e.currentLiveSafety(f.bot).blocker,null);assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_CLOSE').length,1);
  f.e.reconciliationHealth().fail({code:'READ_TIMEOUT'});
  assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,null,'historical resolution must not appear as current success during a new failure');
});

test('multiple fills use weighted exit; duplicate/out-of-order replay and restart remain idempotent',async()=>{
  const f=fixture(),t=f.trades.pop();f.trades.push({...t,qty:'2',price:'2.13',commission:'0.002',realizedPnl:'.0662'},
    {...t,id:t.id+1,qty:'2.1',price:'2.14',commission:'0.0021',realizedPnl:'.09051',time:t.time+1});
  f.remote[1].avgPrice=String((2*2.13+2.1*2.14)/4.1);f.remote[1].updateTime=t.time+1;
  f.trades.push({...f.trades[2]});f.trades.reverse();await f.e.reconcileLive();near(f.p.exitPrice,Number(f.remote[1].avgPrice));
  const fees=f.p.fees;await f.e.reconcileLive();assert.equal(f.p.thesis.manualBinanceIntervention.state,'CONFIRMED',JSON.stringify(f.p.thesis.manualBinanceIntervention));near(f.p.fees,fees);assert.equal(f.fills.length,4);assert.equal(f.orders.length,4);
});

test('manual partial reduction retains ownership of remainder and native closePosition protections',async()=>{
  const f=fixture();f.trades[2].qty='1.2';f.trades[2].commission='0.0012831';f.trades[2].realizedPnl='.04992';f.remote[1].executedQty=f.remote[1].origQty='1.2';f.quantity(2.9);
  f.open.length=0;f.open.push(...f.orders.filter(o=>ledger.protective(o.kind)).map(o=>({symbol:f.p.symbol,clientOrderId:o.clientOrderId,orderId:o.exchangeOrderId,type:o.kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',stopPrice:o.kind==='SL'?'2.0554':'2.1881',side:'SELL',status:'NEW',closePosition:true,workingType:'MARK_PRICE',positionSide:'BOTH'})));
  await f.e.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');near(f.p.remainingQuantity,2.9);near(f.p.quantity,4.1);
  assert.equal(f.p.thesis.executionState.exposure,'PROTECTED');assert.equal(f.canceled.length,0);assert.equal(f.e.latestReconciliationBlockers.length,0);
  assert.equal(f.p.partialTaken,false,'external reduction must not change the strategy partial policy');
  await f.e.reconcileLive();assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_PARTIAL').length,1);
});

for(const issue of ['ADD','REVERSAL_FILL','MISSING_FILL','OLD_FILL','UNKNOWN_ORDER','TIMESTAMP','AMBIGUOUS_INTENT','OTHER_POSITION'])test(`${issue}: no unsafe attribution`,async()=>{
  const f=fixture();
  if(issue==='ADD'){f.trades[2].side=f.remote[1].side='BUY';f.quantity(8.2);}
  if(issue==='REVERSAL_FILL'){f.trades[2].qty=f.remote[1].executedQty=f.remote[1].origQty='4.3';f.remote[1].reduceOnly=false;f.quantity(-.2);}
  if(issue==='MISSING_FILL')f.trades[2].qty='4';
  if(issue==='OLD_FILL')f.trades[2].time=Date.parse(f.p.openedAt)-1000;
  if(issue==='UNKNOWN_ORDER')f.remote.pop();
  if(issue==='TIMESTAMP')f.trades[2].time=f.trades[0].time;
  if(issue==='AMBIGUOUS_INTENT')f.orders.push(row({id:75,positionId:17,mode:'LIVE',symbol:f.p.symbol,kind:'CLOSE',status:'SUBMITTING',clientOrderId:'BOTV3_17_CLOSE_ambiguous'}));
  if(issue==='OTHER_POSITION')f.positions.push(row({id:19,symbol:f.p.symbol,side:'LONG',status:'OPEN_PROTECTED',managedByBot:false,exchangeSnapshot:{positionSide:'BOTH'}}));
  const accounting=await f.e.syncLiveAccounting(f.p,{remoteQuantity:issue==='ADD'?8.2:issue==='REVERSAL_FILL'?-.2:0,peers:f.positions});
  assert.notEqual(accounting.manualIntervention?.state,'CONFIRMED');assert.equal(f.orders.filter(o=>proof.observed(o.kind)).length,0);assert.equal(f.fills.length,2);
});

test('flat without any exit fill remains unresolved, entry evidence is not rewritten as close',async()=>{
  const f=fixture();f.trades.pop();await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.historicalFillState,'UNKNOWN');
  assert.equal(f.e.latestReconciliationBlockers[0].reason,'TRADES_OR_EXPOSURE_UNRESOLVED');assert.equal(f.p.closeReason,undefined);
});

test('separately proven close then opposite external entry: own CLOSED, opposite IMPORTED, recovery blocked',async()=>{
  const f=fixture(),at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,qty:'.2',realizedPnl:'0',commission:'0.00021',time:at});
  f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_short_entry',reduceOnly:false,executedQty:'.2',origQty:'.2',time:at,updateTime:at});f.quantity(-.2);
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.positions.find(p=>p.id===18).managedByBot,false);assert.equal(f.positions.find(p=>p.id===18).side,'SHORT');
  assert.equal(f.fills.length,3);assert.equal(f.p.thesis.executionState.exchangeCurrentlyFlat,false);assert.equal(f.e.latestReconciliationBlockers[0].reason,'EXTERNAL_POSITION_CONFLICT');
});

for(const boundary of ['ORDER','FILL'])test(`crash at ${boundary}: next pass reconstructs original observation without duplicates`,async()=>{
  const f=fixture();f.crash(boundary);await assert.rejects(f.e.reconcileLive());assert.equal(f.p.status,'OPEN_PROTECTED');
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.orders.length,4);assert.equal(f.fills.length,3);near(f.p.netPnl,.16187744);
});

test('flat own orphan cleanup checks persisted identity and never cancels unrelated external orders',async()=>{
  const f=fixture();f.open.push({symbol:f.p.symbol,orderId:f.orders[1].exchangeOrderId,clientOrderId:f.orders[1].clientOrderId,type:'STOP_MARKET',status:'NEW'},
    {symbol:f.p.symbol,orderId:'foreign-protection',clientOrderId:'external_unrelated',type:'STOP_MARKET',status:'NEW'});
  await f.e.reconcileLive({safetyActions:false});assert.equal(f.canceled.length,0);assert.equal(f.e.latestReconciliationBlockers[0].reason,'LIVE_ORPHAN_PROTECTION_PENDING');
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.deepEqual(f.canceled,[f.orders[1].clientOrderId]);assert.equal(f.open[0].clientOrderId,'external_unrelated');
});

test('funding evidence remains native and net includes entry/exit fees and real funding',async()=>{
  const f=fixture();f.income.push({incomeType:'FUNDING_FEE',tranId:1,time:f.trades[0].time+1000,income:'-.0001',asset:'USDT'});
  await f.e.reconcileLive();near(f.p.funding,-.0001);near(f.p.netPnl,.16177744);
});

test('resolved manual close resumes prior authorized RUNNING session only after shared safety gates pass',async()=>{
  const f=fixture();await f.e.setState('RECONCILING','manual change',{reason:'RECONCILIATION_REQUIRED',component:'LIVE_RECONCILIATION',autoRecoverable:true,positionIds:[17],expectedFrom:'RUNNING'});
  await f.e.reconcileLive();f.e.lastReconciliation=new Date();await f.e.recoverDegraded();assert.equal(f.bot.state,'RUNNING');assert.equal(f.e.degradation,null);
  assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,'MANUAL_BINANCE_CLOSE');
});

test('resolved manual close cannot resume when risk gate fails',async()=>{
  const f=fixture();await f.e.setState('RECONCILING','manual change',{reason:'RECONCILIATION_REQUIRED',component:'LIVE_RECONCILIATION',autoRecoverable:true,positionIds:[17],expectedFrom:'RUNNING'});
  await f.e.reconcileLive();f.e.liveReadiness=async()=>({checks:[{code:'RISK_UNLOCKED',ok:false}]});await f.e.recoverDegraded();assert.notEqual(f.bot.state,'RUNNING');
});

test('a bot-like prefix without durable order identity blocks cleanup and future entries',async()=>{
  const f=fixture();f.open.push({symbol:f.p.symbol,orderId:'unproved',clientOrderId:'BOTV3_17_SL_unproved',status:'NEW'});
  await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.canceled.length,0);
  assert.equal(f.e.latestReconciliationBlockers[0].identityUnproven,true);
});

test('liquidation-looking system orders are not labeled as voluntary manual close',async()=>{
  const f=fixture();f.remote[1].clientOrderId='autoclose-system';assert.equal(f.prove().state,'BLOCKED');
});

test('contradictory duplicate positionSide cannot hide evidence under the same fill ID',()=>{
  const f=fixture();f.trades.push({...f.trades[2],positionSide:'SHORT'});assert.throws(()=>f.prove(),{code:'LIVE_ACCOUNTING_INVALID'});
});

test('confirmed manual partial followed by owned TP preserves TAKE_PROFIT origin',async()=>{
  const f=fixture();f.trades[2].qty='1.2';f.remote[1].executedQty=f.remote[1].origQty='1.2';
  const at=f.trades[2].time+1000;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,qty:'2.9',time:at});
  f.e.binance.orderByClientId=async(symbol,id)=>id===f.orders[2].clientOrderId?{symbol,clientOrderId:id,status:'FINISHED',orderId:f.orders[2].exchangeOrderId,actualOrderId:'7203860179'}:
    f.remote.find(r=>r.clientOrderId===id)||{symbol,clientOrderId:id,status:'EXPIRED',orderId:f.orders[1].exchangeOrderId};
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.closeReason,'TAKE_PROFIT');
  assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_CLOSE').length,0);
});

test('history/timeline expose real origin and preserve weighted fill evidence',async()=>{
  const f=fixture();await f.e.reconcileLive();const view=service('position-history').projectPositionHistory(f.p,f.orders,f.fills);
  assert.equal(view.closeOrigin,'BINANCE_EXTERNAL');assert.equal(view.closeReason,'MANUAL_BINANCE_CLOSE');
  assert.ok(view.managementTimeline.some(e=>e.type==='MANUAL_BINANCE_CLOSE'));near(view.initialExposure.quantity,4.1);
});

test('historical accounting after restart preserves millisecond fill cutoff despite SQL timestamp truncation',async()=>{
  const f=fixture();await f.e.reconcileLive();f.p.closedAt=new Date(Math.floor(f.p.closedAt.getTime()/1000)*1000);f.p.netPnl=null;
  const later=f.trades[2].time+1000;f.trades.push({...f.trades[2],id:431451669,orderId:999,side:'BUY',qty:'.2',time:later});
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');near(f.p.netPnl,.16187744);assert.equal(f.fills.length,3);
  assert.equal(f.p.thesis.executionState.closedFillAt,'2026-10-05T23:52:01.580Z');
});

test('exposure changes between history and final REST check: no finalization or management of unknown exposure',async()=>{
  const f=fixture();let calls=0;f.e.binance.positions=async()=>[{symbol:f.p.symbol,positionSide:'BOTH',positionAmt:++calls===1?'0':'4.1'}];
  await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.exposure,'UNKNOWN');
  assert.equal(f.p.thesis.executionState.reconciliationPending,true);assert.equal(f.canceled.length,0);
  assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXPOSURE_CHANGED_DURING_VERIFICATION');
});

test('persisted manual fill with contradictory price/PnL cannot silently overwrite financial history',async()=>{
  const f=fixture();await f.e.reconcileLive();f.fills.find(r=>r.exchangeTradeId==='431451667').price=99;
  await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});near(f.p.netPnl,.16187744);
});

test('external add then reduction back to original quantity remains blocked despite matching net exposure',async()=>{
  const f=fixture();f.trades[2].side=f.remote[1].side='BUY';f.remote[1].reduceOnly=false;
  const at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,side:'SELL',time:at});
  f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_undo_add',side:'SELL',reduceOnly:true,time:at,updateTime:at});f.quantity(4.1);
  await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.exposure,'UNKNOWN');
  assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXTERNAL_ADD');assert.equal(f.orders.filter(o=>proof.observed(o.kind)).length,0);
});

test('unrelated external opening order survives cleanup and keeps the closed position under reconciliation watch',async()=>{
  const f=fixture();f.open.push({symbol:f.p.symbol,orderId:'external-opening',clientOrderId:'external_limit',side:'BUY',type:'LIMIT',status:'NEW',reduceOnly:false});
  await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.thesis.manualBinanceIntervention.externalOrdersState,'PENDING');
  await f.e.reconcileLive();assert.equal(f.e.latestReconciliationBlockers[0].reason,'EXTERNAL_POSITION_CONFLICT');assert.equal(f.canceled.length,0);
  f.open.length=0;await f.e.reconcileLive();assert.equal(f.p.thesis.manualBinanceIntervention.externalOrdersState,'RESOLVED');assert.deepEqual(f.e.latestReconciliationBlockers,[]);
});

test('a later manual add blocks ownership without erasing a previously reconciled manual partial or its fees',async()=>{
  const f=fixture();f.trades[2].qty=f.remote[1].executedQty=f.remote[1].origQty='1.2';f.trades[2].commission='0.0012831';f.trades[2].realizedPnl='0.04992';f.quantity(2.9);
  f.open.push(...f.orders.filter(o=>ledger.protective(o.kind)).map(o=>({symbol:f.p.symbol,clientOrderId:o.clientOrderId,orderId:o.exchangeOrderId,type:o.kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',stopPrice:o.kind==='SL'?'2.0554':'2.1881',side:'SELL',status:'NEW',closePosition:true,workingType:'MARK_PRICE',positionSide:'BOTH'})));
  await f.e.reconcileLive();const booked=f.p.netPnl,fees=f.p.fees;
  const at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,side:'BUY',qty:'.2',realizedPnl:'0',time:at});
  f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_add_after_partial',side:'BUY',reduceOnly:false,executedQty:'.2',origQty:'.2',time:at,updateTime:at});f.quantity(3.1);
  await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXTERNAL_ADD');
  near(f.p.netPnl,booked);near(f.p.fees,fees);near(f.p.grossPnl,.04992);near(f.p.remainingQuantity,2.9);
});
