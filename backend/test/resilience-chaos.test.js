const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const {FaultInjector,kinds}=require('../test-support/fault-injection');
const {fixture}=require('../test-support/live-resilience-fixture');
const {assertLiveInvariants}=require('../test-support/live-invariants');
const Execution=service('execution');
const Engine=service('engine');
const {executionFixture}=require('../test-support/execution-fixture');

for(const purpose of ['ENTRY','SL','TP','PARTIAL','CLOSE','SL_REPLACE'])test(`timeout after accept ${purpose}: original client ID survives restart, exactly one POST`,async()=>{
  const faults=new FaultInjector().inject('ORDER_TIMEOUT_AFTER_ACCEPT','afterAccept'),f=executionFixture(faults);
  const protective=purpose.startsWith('SL')||purpose==='TP';if(purpose!=='ENTRY')f.venue.quantity=100;
  const params=protective?{type:purpose==='TP'?'TAKE_PROFIT_MARKET':'STOP_MARKET',side:'SELL',closePosition:true,stopPrice:90,workingType:'MARK_PRICE',positionSide:'BOTH'}:
    {type:'MARKET',side:purpose==='ENTRY'?'BUY':'SELL',quantity:purpose==='PARTIAL'?'37':'100',...(purpose==='ENTRY'?{}:{reduceOnly:true})};
  await f.e.order(f.p,purpose,params);assert.equal(f.venue.posts,1);
  const restarted=new Execution(f.b,{add:async()=>{}},{send:async()=>{}});await restarted.order(f.p,purpose,params);
  assert.equal(f.venue.posts,1);assert.equal(f.orders.length,1);assertLiveInvariants({orders:f.orders});
});

test('DB ACK write loss after accepted ENTRY: restart links original order instead of repeating POST',async()=>{
  const f=executionFixture(new FaultInjector().inject('DB_DOWN','ackWrite'));
  await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ECONNREFUSED'});
  assert.equal(f.orders[0].status,'SUBMITTING');assert.equal(f.venue.posts,1);
  await new Execution(f.b,{add:async()=>{}},{send:async()=>{}}).order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'});
  assert.equal(f.orders[0].status,'FILLED');assert.equal(f.venue.posts,1);
});
for(const kind of ['DB_DOWN','DB_DEADLOCK'])test(`${kind} before durable intent: zero POST`,async()=>{
  const f=executionFixture(new FaultInjector().inject(kind,'intent'));await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}));assert.equal(f.venue.posts,0);
});
test('durable intent before POST and missing lookup stays uncertain across restart',async()=>{
  const f=executionFixture(new FaultInjector().inject('NETWORK_DOWN','beforePost'));await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}));
  await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ORDER_UNCERTAIN'});assert.equal(f.venue.posts,0);
});
for(const purpose of ['ENTRY','PARTIAL','CLOSE'])test(`progressive ${purpose} fills 37 + 42 + 21 retain one order and unique fills, regardless of delivery order`,async()=>{
  const f=executionFixture(new FaultInjector().inject('PARTIAL_FILL','fill',{quantity:37}));
  if(purpose!=='ENTRY')f.venue.quantity=100;
  const params={type:'MARKET',side:purpose==='ENTRY'?'BUY':'SELL',quantity:'100',...(purpose==='ENTRY'?{}:{reduceOnly:true})};
  await f.e.order(f.p,purpose,params);const id=f.orders[0].clientOrderId;
  assert.equal(f.orders[0].status,'PARTIALLY_FILLED');f.venue.advance(id,42);f.venue.advance(id,21);
  const trades=await f.venue.trades(),unique=service('live-trades').uniqueTrades([...trades.slice().reverse(),trades[0]]);
  assert.equal(unique.reduce((s,t)=>s+Number(t.qty),0),100);assert.equal(unique.length,3);assert.equal(f.venue.posts,1);
  await f.e.order(f.p,purpose,params);assert.equal(f.orders[0].status,'FILLED');assert.equal(f.venue.quantity,purpose==='ENTRY'?100:0);assertLiveInvariants({orders:f.orders,fills:unique});
});

test('duplicate and out-of-order fills run through real LIVE accounting without duplicating fees, PnL or quantity',async()=>{
  const f=fixture();try{f.trades.push({...f.trades[0]});f.trades.reverse();await f.e.reconcileLive();
    assert.equal(f.p.thesis.commissionAccounting.convertedTotal,0.006785+0.00226873);assert.equal(f.p.grossPnl,0.08651);
    assert.equal(f.p.remainingQuantity,8.4);assert.equal(f.p.thesis.executionState.reconciliationPending,false);
    assertLiveInvariants({positions:[f.p],orders:f.orders,fills:service('live-trades').uniqueTrades(f.trades),financial:{botEquity:98+f.p.netPnl}});
  }finally{f.cleanup();}
});
test('contradictory duplicate trade aborts accounting, preserves confirmed native protection',async()=>{
  const f=fixture();try{f.trades.push({...f.trades[0],qty:'999'});await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});
    assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.protective.length,2);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
  }finally{f.cleanup();}
});
for(const fault of ['NETWORK_DOWN','REST_TIMEOUT','AUTH_FAIL','RATE_LIMIT'])test(`${fault} during reconciliation: no entries; a later pass proves native protections and fills`,async()=>{
  const f=fixture(),injector=new FaultInjector().inject(fault,'positions');f.bot.state='RUNNING';const positions=f.e.binance.positions;
  f.e.binance.positions=async()=>{injector.check('positions');return positions();};
  try{await assert.rejects(f.e.reconcileLive());assert.equal(f.e.reconciliationStatus(f.bot).state,'RETRY_WAIT');
    assert.equal(f.protective.length,2);await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    assert.equal(f.p.thesis.executionState.reconciliationPending,false);
  }finally{f.cleanup();}
});
test('every documented injector is deterministic and records its injection point',()=>{
  for(const kind of kinds){const a=new FaultInjector(47),b=new FaultInjector(47);assert.equal(a.random(),b.random());a.inject(kind,'point');assert.equal(a.take('other'),null);assert.equal(a.take('point').kind,kind);assert.equal(a.trace.length,1);}
});
module.exports={executionFixture};

test('restart after ENTRY fill before SL: confirmed owned naked exposure requests exactly one safety close',async()=>{
  const f=fixture();let closes=0;try{
    f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
    f.e.execution.flattenUnprotected=async p=>{closes++;assert.equal(p.remainingQuantity,8.4);assert.equal(p.exchangeSnapshot.slOrderId,null);
      f.orders.push(row({id:99,kind:'CLOSE',status:'SUBMITTING',positionId:15,mode:'LIVE',symbol:p.symbol,clientOrderId:'BOTV3_15_CLOSE_pending'}));};
    await f.e.reconcileLive();assert.equal(closes,1);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    await f.e.reconcileLive();assert.equal(closes,1);assert.equal(f.p.status,'OPEN_UNPROTECTED');
  }finally{f.cleanup();}
});
test('restart naked exposure with missing fill or foreign trade cannot authorize a guessed close',async()=>{
  for(const missing of [true,false]){const f=fixture();try{f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
    if(missing)f.trades.shift();else f.trades.push({...f.trades[0],id:999,orderId:888,qty:'1'});
    f.e.execution.flattenUnprotected=()=>assert.fail('ownership not proven');await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
  }finally{f.cleanup();}}
});
test('an ambiguous existing safety CLOSE blocks creating another emergency MARKET',async()=>{
  const f=executionFixture();f.orders.push(row({kind:'CLOSE',status:'SUBMITTING',positionId:1,mode:'LIVE',clientOrderId:'original'}));
  const models=require('../src/models');models.Order.findOne=async()=>f.orders[0];
  await assert.rejects(f.e.flattenUnprotected(f.p),{code:'ORDER_UNCERTAIN'});assert.equal(f.venue.posts,0);
});

test('Binance funding replay is idempotent; shortened REST history cannot erase proved payments',async()=>{
  const f=fixture();try{const payment={tranId:7,incomeType:'FUNDING_FEE',symbol:f.p.symbol,time:Date.now()-100000,income:'-.15',asset:'USDT'};
    f.e.binance.income=async()=>[payment];await f.e.reconcileLive();assert.equal(f.p.funding,-.15);const net=f.p.netPnl;
    await f.e.reconcileLive();assert.equal(f.p.fundingState.events.length,1);assert.equal(f.p.netPnl,net);
    f.e.binance.income=async()=>[];await f.e.reconcileLive();assert.equal(f.p.funding,-.15);assert.equal(f.p.netPnl,net);
    f.e.binance.income=async()=>[{...payment,income:'10'}];await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});assert.equal(f.p.funding,-.15);
  }finally{f.cleanup();}
});

test('restart after partial fill before local flag: native fills restore partialTaken and prevent a second partial',async()=>{
  const f=fixture();try{f.p.partialTaken=false;f.orders[1].status='EXPIRED';const remote=f.remotes.get(f.orders[1].clientOrderId);remote.status='EXPIRED';
    await f.e.reconcileLive();assert.equal(f.p.partialTaken,true);assert.equal(f.p.remainingQuantity,8.4);
    const execution=new Execution({},f.e.events);execution.exclusive=task=>task();require('../src/models').Position.findByPk=async()=>f.p;
    assert.equal(await execution.closeLiveFraction(f.p,.5),false);assert.equal(f.protective.length,2);
  }finally{f.cleanup();}
});

test('manual Binance leverage/margin change remains a real blocker across passes, preserving native protections',async()=>{
  const f=fixture();try{const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,marginType:'cross',leverage:'5'}));
    await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_POSITION_CONFIGURATION_CHANGED');
    assert.equal(f.p.thesis.liveConfiguration.leverage,1);assert.equal(f.p.leverage,5);assert.equal(f.protective.length,2);
    await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_POSITION_CONFIGURATION_CHANGED');
    f.e.binance.positions=async()=>(await positions()).map(p=>({...p,marginType:'isolated'}));await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
  }finally{f.cleanup();}
});

test('unknown SL intent without a confirmed hard stop cannot prevent safety close of proved owned exposure',async()=>{
  const f=fixture();let closes=0;try{f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
    f.orders.push(row({id:999,kind:'SL',status:'SUBMITTING',mode:'LIVE',positionId:15,symbol:f.p.symbol,clientOrderId:'BOTV3_15_SL_pending',createdAt:new Date()}));
    f.e.execution.flattenUnprotected=async()=>{closes++;};await f.e.reconcileLive();assert.equal(closes,1);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    assert.equal(f.orders.at(-1).status,'SUBMITTING');assert.equal(f.orders.at(-1).clientOrderId,'BOTV3_15_SL_pending');
  }finally{f.cleanup();}
});

test('read-only LIVE preflight cannot initiate stop recovery or emergency close; maintenance retains safety authority',async()=>{
  const f=fixture();let closes=0,replacements=0;
  try{
    f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
    f.e.execution.flattenUnprotected=async()=>{closes++;};
    f.e.execution.recoverStopReplacements=async()=>{replacements++;return [];};
    f.e.binance.privateDiagnostic=async()=>({canTrade:true,positionMode:'ONE_WAY',multiAssetsMargin:false,
      assets:[{asset:'USDT'}],exchangeSample:{tick:.0001,step:.1,brackets:1}});
    f.e.financial=async()=>({});f.e.portfolio={state:async()=>({externalExposure:{compatible:true,count:0},
      usedMargin:0,accountAvailable:200,accountEquity:200,state:'NORMAL'})};
    const result=await Engine.prototype.liveReadiness.call(f.e,f.e.policy(f.bot));
    assert.equal(result.readOnly,true);assert.equal(result.ready,false);
    assert.equal(closes,0);assert.equal(replacements,0);assert.equal(f.p.status,'OPEN_UNPROTECTED');
    await f.e.reconcileLive();assert.equal(closes,1);assert.equal(replacements,1);
  }finally{f.cleanup();}
});

test('read-only reconciliation leaves owned orphan protections untouched and reports the blocker',async()=>{
  const f=fixture();try{
    f.e.binance.positions=async()=>[];f.trades[1].qty='12.5';f.orders[1].filledQuantity=12.5;
    f.remotes.get(f.orders[1].clientOrderId).executedQty=12.5;
    f.e.binance.cancel=()=>assert.fail('diagnostic cannot cancel');
    await f.e.reconcileLive({safetyActions:false});
    assert.equal(f.protective.length,2);assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_ORPHAN_PROTECTION_PENDING');
  }finally{f.cleanup();}
});

test('disabled LIVE reconciliation cannot initiate emergency close or stop replacement',async()=>{
  const f=fixture(),cfg=require('../src/config');try{
    cfg.liveEnabled=false;f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
    f.e.execution.flattenUnprotected=()=>assert.fail('disabled LIVE cannot close');
    f.e.execution.recoverStopReplacements=()=>assert.fail('disabled LIVE cannot replace');
    await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
  }finally{cfg.liveEnabled=true;f.cleanup();}
});

test('one native quantity step without owned fills is an actual blocker, even with historically confirmed protection',async()=>{
  const f=fixture();try{
    const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,positionAmt:'8.5'}));
    await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    assert.equal(f.p.thesis.executionState.reconciliationPending,true);assert.equal(f.protective.length,2);
  }finally{f.cleanup();}
});

test('large exposure cannot turn a whole executable lot into relative quantity tolerance',async()=>{
  const f=fixture();try{
    f.p.quantity=10000000;f.p.remainingQuantity=9999995.9;f.trades[0].qty='10000000';
    f.orders[0].filledQuantity=10000000;f.remotes.get(f.orders[0].clientOrderId).executedQty=10000000;
    const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,positionAmt:'9999995.9001'}));
    f.e.binance.exchange=async()=>({marginAsset:'USDT',step:'.0001',tick:'.0001'});
    await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_EXPOSURE_EVIDENCE_MISMATCH');
    assert.equal(f.p.remainingQuantity,9999995.9);assert.equal(f.protective.length,2);
  }finally{f.cleanup();}
});

test('restart after partial ENTRY uses owned fills before treating increased native quantity as external exposure',async()=>{
  const f=fixture();try{
    f.p.quantity=8;f.p.remainingQuantity=3.9;f.p.thesis.executionState.reconciliationPending=true;
    f.orders[0].status='PARTIALLY_FILLED';f.orders[0].filledQuantity=8;
    await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    assert.equal(f.orders[0].status,'FILLED');assert.equal(f.p.quantity,12.5);assert.equal(f.p.remainingQuantity,8.4);
    assert.equal(f.p.thesis.executionState.reconciliationPending,false);assert.equal(f.protective.length,2);
  }finally{f.cleanup();}
});

test('terminal partially filled ENTRY preserves EXPIRED status while confirming owned exposure and protection',async()=>{
  const f=fixture();try{
    f.orders[0].status='EXPIRED';f.remotes.get(f.orders[0].clientOrderId).status='EXPIRED';
    f.p.thesis.executionState.reconciliationPending=true;f.p.thesis.executionState.orderStatus='PARTIALLY_FILLED';
    await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
    assert.equal(f.orders[0].status,'EXPIRED');assert.equal(f.p.thesis.executionState.orderStatus,'EXPIRED');
    assert.equal(f.p.thesis.executionState.fillConfirmed,true);assert.equal(f.p.thesis.executionState.reconciliationPending,false);
    assert.equal(f.p.remainingQuantity,8.4);assert.equal(f.protective.length,2);
  }finally{f.cleanup();}
});

test('restart between confirmed SL and absent TP follows existing both-protections policy without canceling the hard stop first',async()=>{
  const f=fixture();let closes=0;try{
    f.protective.splice(1);f.orders.splice(3);f.p.thesis.stopReplacement=null;
    f.e.execution.flattenUnprotected=async()=>{closes++;assert.equal(f.protective[0].type,'STOP_MARKET');};
    await f.e.reconcileLive();assert.equal(closes,1);assert.equal(f.protective.length,1);
    assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
  }finally{f.cleanup();}
});

for(const error of [Object.assign(Error('Service Unavailable.'),{status:503}),
  Object.assign(Error('Internal error; unable to process your request. Please try again.'),{status:503}),
  Object.assign(Error('overload'),{code:-1008}),Object.assign(Error('auth'),{code:-2015})])
test(`documented rejection ${error.code||error.message} records no acceptance and never repeats POST`,async()=>{
  const f=executionFixture();let posts=0;f.b.get=async()=>({futuresOrder:async()=>{posts++;throw error;}});
  await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'BINANCE_ORDER_REJECTED'});
  assert.equal(posts,1);assert.equal(f.orders[0].status,'REJECTED');assert.equal(f.orders[0].filledQuantity,0);
  const resolver=service('order-resolution'),history=[];Object.defineProperty(history,'evidenceComplete',{value:true});
  const resolved=resolver.resolveEntry({remote:null,localStatus:'REJECTED',binanceCode:resolver.rejectionCode(error),
    allOrders:history,allTrades:[],openOwnedOrders:[],flat:true,ageMs:60000,attempts:2});
  assert.equal(resolved.state,'NO_FILL_CONFIRMED');
});

test('503 unknown-result variant stays uncertain; complete paginated history does not become an artificial blocker',async()=>{
  const f=executionFixture();let posts=0;f.b.get=async()=>({futuresOrder:async()=>{posts++;throw Object.assign(Error('Unknown error, please check your request or try again later.'),{status:503});}});
  await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ORDER_UNCERTAIN'});
  assert.equal(posts,1);assert.equal(f.orders[0].status,'SUBMITTING');
  assert.equal(service('live-execution-state').unresolved(f.orders[0]),true);
  const history=Array.from({length:1200},()=>({}));Object.defineProperty(history,'evidenceComplete',{value:true});
  const result=service('order-resolution').resolveEntry({remote:null,localStatus:'REJECTED',binanceCode:-1111,
    allOrders:history,allTrades:[],openOwnedOrders:[],flat:true,ageMs:60000,attempts:2});assert.equal(result.state,'NO_FILL_CONFIRMED');
});
