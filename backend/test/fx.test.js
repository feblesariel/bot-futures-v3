const {test}=require('node:test'),assert=require('node:assert/strict');
const {memory,symbol,fixture,liveAdapter}=require('./fx-fixture');
const {FxStore}=require('../src/services/fx/store'),{FxExecutor}=require('../src/services/fx/execution');
const math=require('../src/services/fx/math'),Inventory=require('../src/services/fx/inventory'),Graph=require('../src/services/fx/graph'),Book=require('../src/services/fx/book');
const {policy}=require('../src/services/fx/policy'),{Opportunities}=require('../src/services/fx/opportunities');
const { operationalState } = require('../src/services/fx/state');

test('exchange clock normalization preserves book age limits including transport uncertainty', () => {
  const SpotMarket=require('../src/services/fx/market'),f=fixture(),now=100000;
  const adapter={synchronizeMarketClock(){},marketClock:{offsetMs:-1800,uncertaintyMs:170,at:now}};
  const market=new SpotMarket(adapter,{now:()=>now});market.p=f.p;
  const book={...f.books.get('USDTARS'),at:now,eventAt:market.eventTime(now-2000)};
  assert.equal(book.eventAt,now-370);assert.equal(math.fresh(book,f.p,now),true);
  book.eventAt=market.eventTime(now-5000);assert.equal(math.fresh(book,f.p,now),false);
  adapter.marketClock.at=now-60001;book.eventAt=market.eventTime(now-2000);
  assert.equal(math.fresh(book,f.p,now),false);
  book.eventAt=now+2000;assert.equal(math.fresh(book,f.p,now),false);
  market.stop();
});
test('public market clock selects the least uncertain measured sample', async () => {
  const Spot=require('../src/services/fx/spot');let now=100000,calls=0;
  const adapter=new Spot(null,{now:()=>now,transport:{request:async()=>{
    const sent=now,rtt=++calls===1?1000:200;now+=rtt;
    return {data:{serverTime:sent+rtt/2-1800},headers:{}};
  }}});
  const clock=await adapter.synchronizeMarketClock();
  assert.equal(clock.offsetMs,-1800);assert.equal(clock.uncertaintyMs,100);
  assert.equal(adapter.calls.length,2);assert.equal(adapter.health.private,'NOT_CHECKED');
});
test('queued REST snapshots age from actual request dispatch, never from queue admission', async () => {
  const Spot=require('../src/services/fx/spot'),SpotMarket=require('../src/services/fx/market');
  let now=100000;
  const snapshot={lastUpdateId:10,bids:[['100','10']],asks:[['101','10']]};
  const adapter=new Spot(null,{now:()=>now,transport:{request:async()=>{now+=100;return {data:snapshot,headers:{}};}}});
  adapter.tail=Promise.resolve().then(()=>{now+=5000;});
  const market=new SpotMarket(adapter,{now:()=>now});market.closed=false;market.p=policy();
  market.books.set('USDTARS',new Book('USDTARS'));
  await market.resync('USDTARS');
  assert.equal(market.views().get('USDTARS').at,105000);
  assert.equal(math.fresh(market.views().get('USDTARS'),market.p,now),true);
  market.stop();
});

test('canonical FX controls never offer PLAY during recovery, running or transitions', () => {
  const row = { state:'STOPPED', bootstrapState:'READY' };
  assert.equal(operationalState(row).state, 'READY');
  assert.equal(operationalState(row).canStart, true);
  for (const options of [{pending:1}, {orphanReserve:true}, {incidents:[{status:'OPEN',severity:'CRITICAL'}]}, {transition:true}])
    assert.equal(operationalState(row,options).canStart,false);
  assert.equal(operationalState(row,{pending:1}).state,'RECOVERY_REQUIRED');
  assert.equal(operationalState({...row,state:'RUNNING'}).canStop,true);
  assert.equal(operationalState({...row,state:'RUNNING'}).canStart,false);
  for (const state of ['STARTING','STOPPING','DEGRADED']) assert.equal(operationalState({...row,state}).canStart,false);
});

test('settled PAPER recovery clears only proven historical incidents; orphan reservations remain blocked', async () => {
  const f=fixture(),mem=memory();await mem.seed();
  const Engine=require('../src/services/fx/engine'),e=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_REQUIRED'}}});e.p=f.p;
  await e.store.patch('EngineState','PAPER',{state:'DEGRADED',reason:'FX_REBALANCE_RECOVERY_REQUIRED'});
  const incident=await e.store.incident('PAPER','FX_REBALANCE_RECOVERY_REQUIRED');
  await e.store.incident('LIVE','FX_ORDER_UNCERTAIN');
  await e.store.ledger('PAPER','USDT',10,1,{type:'ORPHAN'});
  await e.resolveSettledPaperRecovery();assert.equal(incident.status,'OPEN');
  await e.store.ledger('PAPER','USDT',0,-1,{type:'TEST_RECONCILIATION'});
  await e.resolveSettledPaperRecovery();assert.equal(incident.status,'RESOLVED');
  assert.equal((await e.store.get('EngineState','PAPER')).state,'STOPPED');
  assert.equal([...mem.tables.Incident.values()].find(i=>i.mode==='LIVE').status,'OPEN');
  await e.shutdown();
});

test('a stopped observer tick never locks PLAY or configuration while reading engine state', async () => {
  const f=fixture(),mem=memory();await mem.seed();
  const Engine=require('../src/services/fx/engine'),e=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_REQUIRED'}}});e.p=f.p;
  const get=e.store.get.bind(e.store);let release;
  e.store.get=async(name,id)=>{if(name==='EngineState')await new Promise(r=>{release=r;});return get(name,id);};
  const tick=e.tick();assert.equal(e.busy,false);release();await tick;assert.equal(e.busy,false);
  e.store.get=get;await e.shutdown();
});

test('quiet core books expiring between fills cannot trigger repeated ARS allocation', async () => {
  const f=fixture(),mem=memory();await mem.seed();
  const Engine=require('../src/services/fx/engine'),e=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_REQUIRED'}}});
  e.p=f.p;e.executor.sleep=async()=>{};e.schedule=()=>{};
  f.market.ensureFresh=async symbols=>{for(const symbol of symbols){const b=f.books.get(symbol);b.at=b.eventAt=Date.now();}return true;};
  await e.store.patch('Configuration','PAPER',{policy:f.p});
  const execute=e.executor.execute.bind(e.executor);
  e.executor.execute=async args=>{const cycle=await execute(args);for(const b of f.books.values())b.at=b.eventAt=Date.now()-10000;return cycle;};
  await e.start({confirm:true,revision:0,capitalUSDT:100});await e.stop();
  assert.equal(mem.tables.Cycle.size,2);
  assert.equal([...mem.tables.Cycle.values()].filter(c=>c.route.assets.at(-1)==='ARS').length,1);
  const unvalued=Inventory.view([...mem.tables.Inventory.values()],{USDT:1},f.p);
  assert.equal(unvalued.valuationComplete,false);
  assert.equal(Inventory.rebalancePlan(unvalued,f.p,{bootstrap:true}),null);
  await e.shutdown();
});

test('REST refresh keeps the confirmed book visible until its buffered replacement is ready', async () => {
  const SpotMarket=require('../src/services/fx/market'),f=fixture();
  let resolveSnapshot;
  const market=new SpotMarket({depth:()=>new Promise(r=>{resolveSnapshot=r;})});
  market.closed=false;market.p=f.p;
  const old=new Book('USDTARS');old.snapshot({lastUpdateId:10,bids:[['100','10']],asks:[['101','10']]},Date.now());
  market.books.set('USDTARS',old);
  const pending=market.resync('USDTARS');
  assert.equal(market.views().get('USDTARS').ready,true);
  market.syncBooks.get('USDTARS').update({U:11,u:11,b:[['100.5','10']],a:[],E:Date.now()},Date.now());
  resolveSnapshot({lastUpdateId:10,bids:[['100','10']],asks:[['101','10']]});
  await pending;
  assert.equal(market.views().get('USDTARS').bids[0][0],'100.5');
  assert.equal(market.resyncs.size,0);assert.equal(market.syncBooks.size,0);
  market.stop();
});

test('concurrent PLAY and retry after success allocate and bootstrap once; restart preserves inventory', async () => {
  const f=fixture(),mem=memory();await mem.seed();
  const Engine=require('../src/services/fx/engine'),e=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_REQUIRED'}}});
  e.p=f.p;e.executor.sleep=async()=>{};e.schedule=()=>{};
  await e.store.patch('Configuration','PAPER',{policy:f.p});
  const request={confirm:true,revision:0,capitalUSDT:100};
  await Promise.all([e.start(request),e.start(request),e.start(request)]);
  await e.start(request);
  assert.equal(mem.tables.Rebalance.size,1);
  assert.equal([...mem.tables.LedgerEvent.values()].filter(r=>r.type==='CAPITAL_AUTHORIZED').length,1);
  await e.stop();const ledger=mem.tables.LedgerEvent.size;
  const inventory=JSON.stringify([...mem.tables.Inventory.values()].map(r=>[r.asset,r.owned,r.reserved]));
  await e.initialize();
  for (const book of f.books.values()) book.at=book.eventAt=Date.now();
  await e.start(request);await e.stop();
  assert.equal(mem.tables.LedgerEvent.size,ledger);
  assert.equal(JSON.stringify([...mem.tables.Inventory.values()].map(r=>[r.asset,r.owned,r.reserved])),inventory);
  assert.equal((await e.snapshot()).control.state,'READY');
  await e.shutdown();
});

test('PAPER persisted fills reconcile from cycle valuation even when commission market is stale; LIVE remains blocked', async () => {
  for (const mode of ['PAPER','LIVE']) {
    const f=await setup(mode,{policy:{maxRecoveryNotional:100}});
    const original=f.store.applyOrder.bind(f.store);
    let blocked=true;
    f.store.applyOrder=async(...args)=>{if(blocked)throw Object.assign(Error('persist failure'),{code:'FX_FEE_VALUATION_PENDING'});return original(...args);};
    const cycle=await f.execute();assert.equal(cycle.status,'RECOVERY_REQUIRED');
    blocked=false;
    for (const book of f.books.values()) book.at=book.eventAt=Date.now()-10000;
    await f.executor.restart(mode,{recover:false});
    if(mode==='PAPER') {
      assert.equal(f.tables.Fill.size,1);
      assert.ok([...f.tables.Order.values()].every(o=>o.accounted||o.status==='REJECTED'));
      for (const book of f.books.values()) book.at=book.eventAt=Date.now();
      await f.executor.restart(mode);
      assert.ok(cycle.completedAt);assert.equal(cycle.status,'RECOVERED');
      assert.ok([...f.tables.Order.values()].every(o=>o.accounted||o.status==='REJECTED'));
      assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));
      const ledger=f.tables.LedgerEvent.size;await f.executor.restart(mode);assert.equal(f.tables.LedgerEvent.size,ledger);
    } else {assert.equal(cycle.status,'RECOVERY_REQUIRED');assert.equal(f.tables.Fill.size,0);}
  }
});

test('PAPER unsimulated submission after restart is released without a new simulation or private request', async () => {
  const f=await setup();
  f.executor.paper=async()=>{throw Object.assign(Error('process stopped'),{code:'STOPPED_BEFORE_SIMULATION'});};
  const cycle=await f.execute();assert.equal(cycle.status,'RECOVERY_REQUIRED');
  await f.executor.restart('PAPER');
  assert.equal(cycle.status,'FAILED_SAFE');assert.ok(cycle.completedAt);
  assert.equal(f.tables.Fill.size,0);assert.equal(f.adapter.calls.length,0);
  assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));
});

test('aborted bootstrap stops after its first no-fill cycle and does not report completed preparation', async () => {
  const f=fixture(),mem=memory();await mem.seed();
  const Engine=require('../src/services/fx/engine'),e=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_REQUIRED'}}});
  e.p=f.p;e.executor.sleep=async()=>{};e.schedule=()=>{};
  await e.store.patch('Configuration','PAPER',{policy:f.p});
  e.executor.paper=async(order)=>{await order.update({status:'REJECTED'});throw Object.assign(Error('stale'),{code:'FX_BOOK_STALE'});};
  await assert.rejects(e.start({confirm:true,revision:0,capitalUSDT:100}),{code:'FX_BOOK_STALE'});
  assert.equal(mem.tables.Cycle.size,1);
  assert.equal([...mem.tables.Rebalance.values()][0].status,'BLOCKED');
  assert.equal((await e.store.get('EngineState','PAPER')).bootstrapState,'PREPARING');
  assert.ok([...mem.tables.Inventory.values()].every(i=>Number(i.reserved)===0));
  await e.shutdown();
});
async function setup(mode='PAPER',options={}){const fx=fixture(options.policy),mem=memory();await mem.seed();const store=new FxStore(mem.db);await store.fund(mode,100);await store.ledger(mode,'ARS',10000,0,{type:'TEST_SEED'});const adapter=liveAdapter(fx,options),executor=new FxExecutor(store,adapter,fx.market,{sleep:async()=>{},...options.executor});executor.feeCache=fx.fees;executor.permissions=['SPOT'];return {...fx,...mem,store,adapter,executor,mode,execute:(requestKey='test')=>executor.execute({mode,route:fx.route,input:'1000',policy:fx.p,valuation:{ARS:.01,USDT:1,USDC:1,BTC:2},requestKey})};}
test('graph discovers both directions, cycles and excludes non-TRADING / unavailable symbols',()=>{const f=fixture();assert.equal(f.route.legs[0].side,'BUY');assert.equal(f.route.legs[1].side,'SELL');assert.ok(f.graph.routes.some(r=>r.assets.join(',')==='ARS,USDT,USDC,ARS'));const g=new Graph({symbols:f.info.symbols.filter(s=>s.symbol!=='USDCUSDT').concat(symbol('ETH','ARS',{status:'BREAK'}))},f.p,{});assert.ok(!g.symbols.has('ETHARS'));assert.ok(!g.routes.some(r=>r.assets.join(',')==='ARS,USDC,USDT,ARS'));assert.ok(f.graph.routes.every(r=>new Set(r.assets.slice(0,-1)).size===r.legs.length));});
test('edge uses asks for buys, bids for sells, depth, fees, buffer and zero commissions',()=>{const f=fixture(),op=math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees,f.now);assert.ok(op.eligible);assert.ok(Math.abs(op.grossEdgeBps-(100/99.01-1)*10000)<1e-8);assert.equal(op.estimatedFeesBps,30);const zero=math.evaluate(f.route,1000,f.graph,f.books,f.p,Object.fromEntries([...f.graph.symbols.keys()].map(s=>[s,{BUY:0,SELL:0}])),f.now);assert.equal(zero.estimatedFeesBps,0);assert.ok(zero.netEdgeBps>op.netEdgeBps);assert.equal(math.feeRate({standardCommission:{taker:'0.001',buyer:'0.0001'},taxCommission:{taker:'0.0002'}},'BUY'),.0013);});
test('negative edge, stale book, missing fees and shallow depth fail closed',()=>{const f=fixture();f.books.get('USDCARS').asks[0][0]='102';assert.equal(math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees).eligible,false);f.books.get('USDCARS').at-=10000;assert.equal(math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees).reason,'FX_BOOK_STALE');f.books.get('USDCARS').at=Date.now();f.books.get('USDCARS').asks=[['99.01','.1']];assert.equal(math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees).reason,'FX_DEPTH_INSUFFICIENT');assert.equal(math.evaluate(f.route,1000,f.graph,fixture().books,f.p,{}).reason,'FX_FEES_UNAVAILABLE');});
test('decimal tickSize, stepSize, minNotional and side filters reject exact invalid intents',()=>{const s=symbol('USDT','ARS');s.filters[0].tickSize='.1';s.filters[1].stepSize='1';s.filters[2].minNotional='2000';assert.deepEqual(math.checkFilters(s,'1622.1','2'),[]);assert.ok(math.checkFilters(s,'1622.11','2').includes('PRICE_FILTER'));assert.ok(math.checkFilters(s,'1622.1','1.1').includes('LOT_SIZE'));assert.ok(math.checkFilters(s,'1622.1','1').includes('NOTIONAL'));assert.ok(math.checkFilters(s,'1622.1','2',{reference:{side:'BUY',price:'1500',mins:5},accountFilters:[{filterType:'MAX_ASSET',asset:'USDT',limit:'1'}]}).includes('MAX_ASSET'));});
test('official book snapshot buffering, update ID continuity, deletion and gap resync',()=>{const b=new Book('USDTARS');b.update({U:11,u:12,b:[['100','2']],a:[],E:Date.now()},Date.now());assert.equal(b.snapshot({lastUpdateId:10,bids:[['99','1']],asks:[['101','1']]},Date.now()),true);assert.equal(b.view().lastUpdateId,12);b.update({U:13,u:13,b:[['100','0']],a:[],E:Date.now()},Date.now());assert.equal(b.view().bids[0][0],'99');assert.throws(()=>b.update({U:15,u:15,b:[],a:[],E:Date.now()},Date.now()),{code:'FX_BOOK_GAP'});assert.equal(b.ready,false);});
test('PAPER profitable cycle records real simulated quantities, native fees, ledger and actual PnL',async()=>{const f=await setup(),c=await f.execute();assert.equal(c.status,'COMPLETED');assert.ok(Number(c.actual.netPnlUSDT)>0);assert.equal(f.tables.Order.size,3);assert.equal(f.tables.Fill.size,3);assert.equal(f.adapter.calls.length,0);assert.ok([...f.tables.Inventory.values()].every(r=>Number(r.reserved)===0));assert.ok(Number(c.actual.feesUSDT)>0);assert.ok(c.actual.slippageUSDT!=null);assert.equal(c.actual.realized,true);});
test('PAPER change of book between legs records partial execution and protected recovery',async()=>{const f=await setup('PAPER',{executor:{sleep:async()=>{}}});let n=0;f.executor.sleep=async()=>{if(++n===2)f.books.get('USDCUSDT').bids=[['.999','1']];};const c=await f.execute();assert.ok(['RECOVERED','COMPLETED','RECOVERY_REQUIRED'].includes(c.status));assert.ok([...f.tables.Leg.values()].some(l=>l.evidence.partial));assert.equal(f.adapter.calls.length,0);});
test('PAPER unprofitable final preflight sends no orders and safely releases owned capital',async()=>{const f=await setup();f.books.get('USDCARS').asks[0][0]='102';const c=await f.execute();assert.equal(c.status,'FAILED_SAFE');assert.equal(f.tables.Order.size,0);assert.equal(Number((await f.store.get('Inventory','PAPER:ARS')).reserved),0);});
test('LIVE mocked complete cycle persists intent before POST and duplicate request cannot submit twice',async()=>{const f=await setup('LIVE');const submit=f.adapter.submit;f.adapter.submit=async intent=>{assert.ok([...f.tables.Order.values()].some(o=>o.clientOrderId===intent.newClientOrderId&&o.status==='SUBMITTING'));return submit(intent);};const c=await f.execute();assert.equal(c.status,'COMPLETED');const again=await f.execute();assert.equal(again.id,c.id);assert.equal(f.adapter.calls.length,3);assert.ok(f.adapter.calls.every(o=>o.type==='LIMIT'&&o.timeInForce==='IOC'&&o.newClientOrderId.startsWith('fx_')));});
test('LIVE mocked partial fill sizes next leg from actual net quantity and preserves residuals',async()=>{const f=await setup('LIVE',{partial:.5});const c=await f.execute();assert.equal(c.status,'COMPLETED');const first=[...f.tables.Leg.values()].find(l=>l.sequence===0);assert.equal(first.evidence.partial,true);assert.ok(Number(f.adapter.calls[1].quantity)<=Number(first.outputAmount));assert.ok(Number(c.holdings.ARS)>500);});
test('LIVE timeout with order actually filled reconciles without a second POST',async()=>{const f=await setup('LIVE');const submit=f.adapter.submit;let first=true;f.adapter.submit=async i=>{const r=await submit(i);if(first){first=false;throw Object.assign(Error('timeout'),{unknownResult:true});}return r;};const c=await f.execute();assert.equal(c.status,'COMPLETED');assert.equal(f.adapter.calls.length,3);});
test('LIVE timeout without visible order keeps reservation and unknown state; restart never replays POST',async()=>{const f=await setup('LIVE',{failure:async()=>{throw Object.assign(Error('timeout'),{unknownResult:true});}});const c=await f.execute();assert.equal(c.status,'RECOVERY_REQUIRED');assert.equal(f.adapter.calls.length,1);assert.ok(Number((await f.store.get('Inventory','LIVE:ARS')).reserved)>0);await f.executor.restart('LIVE');assert.equal(f.adapter.calls.length,1);assert.equal(c.status,'RECOVERY_REQUIRED');});
test('LIVE rejected first order fails safe; second-leg rejection unwinds with loss separated',async()=>{for(const failAt of [1,2]){const f=await setup('LIVE',{policy:{maxRecoveryCostBps:200},failure:async(i,n)=>{if(n===failAt){if(failAt===2){f.books.get('USDCARS').bids=[['98.8','100000']];f.books.get('USDCUSDT').bids=[['.987','100000']];f.books.get('BTCARS').bids=[['197.6','100000']];}throw Object.assign(Error('reject'),{unknownResult:false,httpStatus:400,binanceCode:-1013});}}});const c=await f.execute();assert.equal(c.status,failAt===1?'FAILED_SAFE':'RECOVERED');if(failAt===2){assert.ok(Number(c.actual.netPnlUSDT)<0);assert.ok(c.actual.recoveryCostUSDT!=null);assert.ok([...f.tables.Leg.values()].some(l=>l.recovery));}}});
test('native commission in an external asset blocks accounting and preserves recovery incident',async()=>{const f=await setup('LIVE'),trades=f.adapter.trades;f.adapter.trades=async(s,id)=>(await trades(s,id)).map(t=>({...t,commission:'1',commissionAsset:'BNB'}));const c=await f.execute();assert.equal(c.status,'RECOVERY_REQUIRED');assert.equal(f.tables.Fill.size,0);assert.equal(f.tables.Inventory.has('LIVE:BNB'),false);});
test('inventory distinguishes ownership, external balances, soft/hard guards and natural preference',()=>{const p=policy(),rows=[{asset:'USDT',owned:60,reserved:10},{asset:'ARS',owned:2000,reserved:0},{asset:'USDC',owned:20,reserved:0}],v=Inventory.view(rows,{USDT:1,ARS:.01,USDC:1},p,{USDT:500});assert.equal(v.items.find(i=>i.asset==='USDT').external,'440');assert.equal(v.items.find(i=>i.asset==='USDT').available,'50');assert.equal(v.items.find(i=>i.asset==='USDT').band,'HARD');const op={eligible:true,route:{assets:['USDT']},expectedNetPnl:1};assert.equal(Inventory.allowsCycle(v,op,p),false);op.route.assets=['ARS'];assert.equal(Inventory.allowsCycle(v,op,p),true);assert.ok(Inventory.preference(v,op)>0);assert.equal(Inventory.rebalancePlan(v,p).reason,'HARD_BAND');assert.ok(Inventory.mismatch(rows,{USDT:{total:450},ARS:{total:2000},USDC:{total:20}},{USDT:440},p,{USDT:1,ARS:.01,USDC:1}).length>0);});
test('capital allocation is idempotent across restart and PAPER/LIVE ledgers never share funds',async()=>{const f=await setup();await f.store.fund('PAPER',100);await f.store.fund('LIVE',25,{USDT:475});assert.equal((await f.store.get('Inventory','PAPER:USDT')).owned,'100');assert.equal((await f.store.get('Inventory','LIVE:USDT')).owned,'25');await assert.rejects(f.store.reserveCycle({id:'bad',mode:'LIVE',startAsset:'USDT',startAmount:26,requestKey:'bad'}),{code:'FX_INSUFFICIENT_OWNED'});});
test('opportunity ticks deduplicate, material changes persist, terminal immutable, payload bounded',async()=>{const f=await setup(),ops=new Opportunities(f.store),inv=Inventory.view([...f.tables.Inventory.values()],{ARS:.01,USDT:1,USDC:1},f.p),op=math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees),now=Date.now();const r=await ops.observe('PAPER',op,f.p,inv,f.books,now),updated=r.updatedAt;for(let i=1;i<100;i++)await ops.observe('PAPER',op,f.p,inv,f.books,now+i*100);assert.equal(f.tables.Opportunity.size,1);assert.equal(r.updatedAt,updated);await ops.expire(now+10000);assert.equal(r.status,'ELIGIBLE');await ops.observe('PAPER',{...op,netEdgeBps:op.netEdgeBps+20},f.p,inv,f.books,now+11000);assert.equal(r.evidence.materialHistory.length,2);assert.ok(Buffer.byteLength(JSON.stringify(r.evidence))<4000);await ops.terminal(r,'EXECUTED','test',now+12000);const terminal=structuredClone(r.toJSON());await ops.terminal(r,'EXPIRED','wrong',now+13000);assert.deepEqual(r.toJSON(),terminal);});
test('FX bootstrap, STOP and simultaneous Futures use separate state and capital',async()=>{const f=fixture({maxRebalanceCostBps:200}),mem=memory();await mem.seed();const Engine=require('../src/services/fx/engine'),futures={state:'RUNNING',allocatedCapital:98},engine=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_CHECKED'}}});engine.p=f.p;engine.executor.sleep=async()=>{};engine.schedule=()=>{};await mem.db.FxConfiguration.findByPk('PAPER').then(r=>r.update({policy:f.p}));const preview=await engine.preview();assert.ok(preview.ready);await engine.start({confirm:true,revision:0,capitalUSDT:100});assert.equal((await engine.store.get('EngineState','PAPER')).state,'RUNNING');const inv=await engine.inventory();assert.ok(inv.items.filter(i=>['ARS','USDT','USDC'].includes(i.asset)).every(i=>Number(i.owned)>0&&Math.abs(i.deviation)<.03));await engine.stop();const count=mem.tables.LedgerEvent.size;await engine.start({confirm:true,revision:0,capitalUSDT:100});await engine.stop();assert.equal(mem.tables.LedgerEvent.size,count);assert.equal(futures.state,'RUNNING');assert.equal(futures.allocatedCapital,98);await engine.shutdown();});
test('four-leg discovery remains bounded and never repeats bridge assets',()=>{const f=fixture({maxRouteLegs:4});assert.ok(f.graph.routes.some(r=>r.legs.length===4));assert.ok(f.graph.routes.length<=300);assert.ok(f.graph.routes.every(r=>new Set(r.assets.slice(0,-1)).size===r.legs.length));});
test('LIVE foreign order identity is rejected and cannot settle into FX ledger',async()=>{const f=await setup('LIVE'),submit=f.adapter.submit;f.adapter.submit=async i=>({...await submit(i),symbol:'EXTERNALUSDT',clientOrderId:'personal'});const query=f.adapter.order;f.adapter.order=async(s,id)=>({...await query(s,id),symbol:'EXTERNALUSDT',clientOrderId:'personal'});f.adapter.orderById=async()=>({symbol:'EXTERNALUSDT',clientOrderId:'personal'});const c=await f.execute();assert.equal(c.status,'RECOVERY_REQUIRED');assert.equal(f.tables.Fill.size,0);assert.equal(f.adapter.calls.length,1);});
test('LIVE restart reconciles a submitted filled first leg and safely unwinds without replaying it',async()=>{const f=await setup('LIVE');const cycle=await f.store.reserveCycle({id:'restart',mode:'LIVE',route:f.route,policy:f.p,valuation:{ARS:.01,USDT:1,USDC:1,BTC:2},startAsset:'ARS',startAmount:1000,requestKey:'restart',kind:'ARBITRAGE'});await f.executor.leg(cycle,f.route.legs[0],1000,0,false);await f.executor.restart('LIVE');assert.equal(cycle.status,'RECOVERED');const firstId=[...f.tables.Order.values()].find(o=>o.legId===[...f.tables.Leg.values()].find(l=>l.sequence===0).id).clientOrderId;assert.equal(f.adapter.calls.filter(i=>i.newClientOrderId===firstId).length,1);assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));});
test('LIVE account mismatch requires explicit external acknowledgement and never rewrites owned',async()=>{const f=await setup('LIVE'),Engine=require('../src/services/fx/engine');f.adapter.apiPermissions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});f.adapter.account=async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'450',locked:'0'},{asset:'ARS',free:'10000',locked:'0'}]});f.adapter.commission=async()=>({standardCommission:{taker:'.001'}});const engine=new Engine(f.db,null,{liveEnabled:true,adapter:f.adapter,market:f.market});engine.mode='LIVE';engine.p=f.p;await (await f.store.get('EngineState','LIVE')).update({state:'DEGRADED',accountBaseline:{USDT:'400'}});await assert.rejects(engine.reconcile({}),{code:'FX_MISMATCH_ACK_REQUIRED'});await engine.reconcile({confirmation:'RECONCILE FX'});assert.equal((await f.store.get('Inventory','LIVE:USDT')).owned,'100');assert.equal((await f.store.get('EngineState','LIVE')).accountBaseline.USDT,'350');f.adapter.account=async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'90',locked:'0'},{asset:'ARS',free:'10000',locked:'0'}]});await assert.rejects(engine.reconcile({confirmation:'RECONCILE FX'}),{code:'FX_OWNED_BALANCE_MISSING'});await engine.shutdown();});
test('API key Spot permission and external BNB discount are checked without orders',async()=>{const f=await setup('LIVE'),Engine=require('../src/services/fx/engine');f.adapter.apiPermissions=async()=>({enableReading:true,enableSpotAndMarginTrading:false});const engine=new Engine(f.db,null,{liveEnabled:true,adapter:f.adapter,market:f.market});engine.mode='LIVE';engine.p=f.p;await assert.rejects(engine.refreshPrivate(f.p,{force:true}),{code:'FX_API_KEY_SPOT_PERMISSION'});f.adapter.apiPermissions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});f.adapter.account=async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'BNB',free:'1',locked:'0'}]});f.adapter.commission=async()=>({standardCommission:{taker:'.001'},discount:{enabledForAccount:true,enabledForSymbol:true,discountAsset:'BNB'}});await assert.rejects(engine.refreshPrivate(f.p,{force:true}),{code:'FX_EXTERNAL_DISCOUNT_ASSET'});assert.equal(f.adapter.calls.length,0);await engine.shutdown();});
test('Spot adapter signs only private requests and pages official order trade history',async()=>{const Spot=require('../src/services/fx/spot'),adapter=new Spot({binance:async()=>({apiKey:'UNIT_ONLY',apiSecret:'UNIT_ONLY'})}),requests=[];adapter.request=async(method,path,params,signed)=>{requests.push({method,path,params,signed});return params.fromId==='0'?Array.from({length:1000},(_,i)=>({id:i})):Array.from({length:3},(_,i)=>({id:1000+i}));};assert.equal((await adapter.trades('BTCUSDT',9)).length,1003);assert.deepEqual(requests.map(r=>r.params.fromId),['0','1000']);assert.ok(requests.every(r=>r.method==='GET'&&r.signed));});
test('HTTP FX mode guards do not inherit Futures mode or trigger financial work on reads',async()=>{const express=require('express'),f=await setup(),Engine=require('../src/services/fx/engine'),engine=new Engine(f.db,null,{market:f.market,adapter:f.adapter});engine.p=f.p;const app=express();app.use(express.json());app.use('/api/fx',require('../src/services/fx/routes')(engine));app.use((error,req,res,next)=>res.status(error.status||500).json({code:error.code}));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;try{const r=await fetch(base+'/api/fx/status?mode=LIVE');assert.equal(r.status,200);assert.equal((await r.json()).mode,'PAPER');assert.equal((await fetch(base+'/api/fx/status?fxMode=LIVE')).status,409);assert.equal((await fetch(base+'/api/fx/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedMode:'LIVE'})})).status,409);assert.equal(f.adapter.calls.length,0);}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await engine.shutdown();}});

test('Spot accounts with native trading groups validate without inventing the SPOT permission',async()=>{const f=await setup('LIVE'),Engine=require('../src/services/fx/engine');f.adapter.apiPermissions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});f.adapter.account=async()=>({canTrade:true,accountType:'SPOT',permissions:['TRD_GRP_073','PRE_MARKET'],balances:[{asset:'USDT',free:'100',locked:'0'}]});f.adapter.commission=async()=>({standardCommission:{taker:'.001'}});const engine=new Engine(f.db,null,{liveEnabled:true,market:f.market,adapter:f.adapter});engine.p=f.p;await engine.refreshPrivate(f.p,{force:true});assert.deepEqual(engine.executor.permissions,['TRD_GRP_073','PRE_MARKET']);assert.ok(!engine.executor.permissions.includes('SPOT'));f.adapter.account=async()=>({canTrade:true,accountType:'MARGIN',permissions:['SPOT'],balances:[]});await assert.rejects(engine.refreshPrivate(f.p,{force:true}),{code:'FX_SPOT_TRADING_PERMISSION'});assert.equal(f.adapter.calls.length,0);await engine.shutdown();});

test('LIVE requires all permission groups and a supported self trade protection before posting',async()=>{for(const restriction of ['GROUP','STP']){const f=await setup('LIVE');const first=f.graph.symbols.get(f.route.legs[0].symbol);if(restriction==='GROUP')first.permissionSets=[['SPOT'],['TRD_GRP_073']];else first.allowedSelfTradePreventionModes=['NONE'];const cycle=await f.execute();assert.equal(cycle.status,'FAILED_SAFE');assert.equal(f.adapter.calls.length,0);assert.equal(f.tables.Order.size,0);assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));}});

test('Spot transport signs GETs and treats a POST timeout as unknown without automatic retry',async()=>{const Spot=require('../src/services/fx/spot'),calls=[],secrets={binance:async()=>({apiKey:'TEST_KEY',apiSecret:'TEST_SECRET'})},adapter=new Spot(secrets,{transport:{async request(r){calls.push(r);if(r.url.endsWith('/time'))return {data:{serverTime:Date.now()},headers:{}};if(r.method==='POST')throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});return {data:{canTrade:true},headers:{}};}}});await adapter.account();const request=calls.at(-1);assert.equal(request.headers['X-MBX-APIKEY'],'TEST_KEY');const {signature,...params}=request.params;assert.equal(signature,require('node:crypto').createHmac('sha256','TEST_SECRET').update(new URLSearchParams(params).toString()).digest('hex'));await assert.rejects(adapter.submit({symbol:'USDTARS',side:'BUY',type:'LIMIT',timeInForce:'IOC',quantity:'1',price:'1600',newClientOrderId:'fx_'+'a'.repeat(28)}),error=>error.unknownResult===true);assert.equal(calls.filter(r=>r.method==='POST').length,1);assert.throws(()=>adapter.submit({type:'MARKET'}),{code:'FX_UNPROTECTED_ORDER'});});

test('Spot rate-limit backoff prevents REST loops after a 429',async()=>{const Spot=require('../src/services/fx/spot');let count=0;const adapter=new Spot(null,{transport:{async request(){count++;throw {response:{status:429,headers:{'retry-after':'120'},data:{code:-1003}}};}}});await assert.rejects(adapter.exchangeInfo(),{code:'FX_SPOT_REQUEST_FAILED'});await assert.rejects(adapter.depth('USDTARS'),{code:'FX_RATE_LIMIT'});assert.equal(count,1);assert.ok(adapter.blockedUntil>Date.now()+110000);});

test('public stream lifecycle buffers before snapshot, handles shutdown and never leaks socket errors',async()=>{const {EventEmitter}=require('node:events'),Market=require('../src/services/fx/market'),f=fixture(),sockets=[];let resolveDepth;const market=new Market({exchangeInfo:async()=>f.info,tickers:async()=>[{symbol:'BTCUSDT',quoteVolume:1e9}],depth:()=>new Promise(r=>{resolveDepth=r;})},{socketFactory:()=>{const socket=new EventEmitter();socket.terminate=()=>socket.emit('error',Error('terminated during handshake'));sockets.push(socket);return socket;}});await market.start(f.p);sockets[0].emit('open');sockets[0].emit('message',Buffer.from(JSON.stringify({data:{e:'depthUpdate',s:'USDTARS',U:11,u:11,b:[['100','3']],a:[],E:Date.now()}})));resolveDepth({lastUpdateId:10,bids:[['100','1']],asks:[['101','1']]});await new Promise(r=>setImmediate(r));sockets[0].emit('message',Buffer.from(JSON.stringify({data:{e:'serverShutdown'}})));assert.equal(sockets.length,2);const generation=market.generation;sockets[0].emit('close');assert.equal(market.generation,generation);assert.doesNotThrow(()=>market.stop());assert.equal(market.state,'STOPPED');});

test('automatic inventory rebalance closes a soft deviation and records before/after and costs',async()=>{const f=await setup('PAPER',{policy:{maxRebalanceCostBps:200}}),Engine=require('../src/services/fx/engine'),engine=new Engine(f.db,null,{market:f.market,adapter:f.adapter});engine.p=f.p;engine.executor.sleep=async()=>{};const before=await engine.inventory();assert.ok(before.items.some(i=>['SOFT','HARD'].includes(i.band)));const row=await engine.rebalance();assert.equal(row.status,'COMPLETED');assert.ok(row.cycles.ids.length>0);assert.ok(row.before.items.some(i=>i.asset==='USDC'&&Number(i.owned)===0));assert.ok(row.after.items.every(i=>Math.abs(i.deviation)<=f.p.softBand));assert.ok(row.costUSDT!=null);assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));assert.equal(f.adapter.calls.length,0);await engine.shutdown();});

test('hard band waits when explicit conversion cost exceeds its limit and cannot worsen ownership',async()=>{const f=await setup('PAPER',{policy:{maxRebalanceCostBps:0}}),Engine=require('../src/services/fx/engine'),engine=new Engine(f.db,null,{market:f.market,adapter:f.adapter});engine.p=f.p;f.books.get('USDCARS').asks=[['103','100000']];f.books.get('USDCUSDT').asks=[['1.03','100000']];const ledgerCount=f.tables.LedgerEvent.size;const row=await engine.rebalance();assert.equal(row.status,'BLOCKED');assert.equal(f.tables.Order.size,0);assert.equal(f.tables.LedgerEvent.size,ledgerCount);assert.ok([...f.tables.Incident.values()].some(i=>i.code==='FX_REBALANCE_COST_GUARD'));await engine.shutdown();});

test('STOP waits for an active executor and preserves owned capital and independent Futures state',async()=>{const f=await setup(),Engine=require('../src/services/fx/engine'),engine=new Engine(f.db,null,{market:f.market,adapter:f.adapter}),futures={state:'RUNNING',health:'HEALTHY'};engine.p=f.p;await (await engine.store.get('EngineState','PAPER')).update({state:'RUNNING'});engine.executor.busy=true;let returned=false;const stopping=engine.stop().then(()=>{returned=true;});await new Promise(r=>setTimeout(r,10));assert.equal(engine.stopRequested,true);assert.equal((await engine.store.get('EngineState','PAPER')).state,'STOPPING');assert.equal(returned,false);engine.executor.busy=false;await stopping;assert.equal((await engine.store.get('EngineState','PAPER')).state,'STOPPED');assert.equal((await engine.store.get('Inventory','PAPER:USDT')).owned,'100');assert.deepEqual(futures,{state:'RUNNING',health:'HEALTHY'});await engine.shutdown();});

test('PAPER and LIVE context changes preserve each policy and cannot switch with a pending cycle',async()=>{const f=await setup(),Engine=require('../src/services/fx/engine'),engine=new Engine(f.db,null,{market:f.market,adapter:f.adapter});engine.p=f.p;await (await engine.store.get('Configuration','LIVE')).update({policy:policy({capitalUSDT:25,minNetEdgeBps:37})});await engine.save({mode:'LIVE',confirmLive:true});assert.equal((await engine.config()).policy.capitalUSDT,25);assert.equal((await engine.config()).policy.minNetEdgeBps,37);await engine.save({mode:'PAPER'});assert.equal((await engine.config()).policy.capitalUSDT,100);await engine.store.reserveCycle({id:'pending-mode',mode:'PAPER',startAsset:'USDT',startAmount:'1',requestKey:'pending-mode'});await assert.rejects(engine.save({mode:'LIVE',confirmLive:true}),{code:'FX_MUST_STOP'});await engine.shutdown();});

test('opportunity creation has a hard per-minute bound across distinct routes',async()=>{const f=await setup(),ops=new Opportunities(f.store),inv=Inventory.view([...f.tables.Inventory.values()],{ARS:.01,USDT:1,USDC:1},f.p),op=math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees),now=Date.now();for(let i=0;i<100;i++)await ops.observe('PAPER',{...op,route:{...op.route,key:'distinct:'+i}},f.p,inv,f.books,now);assert.equal(f.tables.Opportunity.size,6);for(let i=0;i<10;i++)await ops.observe('PAPER',{...op,route:{...op.route,key:'later:'+i}},f.p,inv,f.books,now+60001);assert.equal(f.tables.Opportunity.size,12);});

test('executable size is reduced against depth with bounded work and unchanged edge/fee thresholds',()=>{const f=fixture();f.books.get('USDCARS').asks=[['99.01','3']];assert.equal(math.evaluate(f.route,1000,f.graph,f.books,f.p,f.fees).reason,'FX_DEPTH_INSUFFICIENT');const op=math.executableOpportunity(f.route,1000,f.graph,f.books,f.p,f.fees);assert.ok(op.eligible);assert.ok(Number(op.executableSize)<400);assert.ok(Number(op.executableSize)>250);assert.equal(op.estimatedFeesBps,30);f.books.get('USDCARS').asks=[['102','3']];assert.equal(math.executableOpportunity(f.route,1000,f.graph,f.books,f.p,f.fees).eligible,false);});

test('restart midway through recovery advances sequence and reconstructs cost from already settled fills',async()=>{const f=await setup('LIVE',{policy:{maxRecoveryCostBps:200}}),route=f.graph.routes.find(r=>r.assets.join(',')==='ARS,BTC,USDC,ARS');const cycle=await f.store.reserveCycle({id:'recovery-restart',mode:'LIVE',route,policy:f.p,valuation:{ARS:.01,USDT:1,USDC:1,BTC:2},startAsset:'ARS',startAmount:1000,requestKey:'recovery-restart',kind:'ARBITRAGE'});f.books.get('BTCARS').bids=[['195.9','100000']];f.books.get('BTCARS').asks=[['196','100000']];const first=await f.executor.leg(cycle,route.legs[0],1000,0,false);f.books.get('BTCARS').bids=[['197.6','100000']];f.books.get('BTCARS').asks=[['197.7','100000']];const submit=f.adapter.submit;let partial=true;f.adapter.submit=async intent=>{if(partial){partial=false;const result=await submit({...intent,quantity:String(Number(intent.quantity)/2)});result.quantity=intent.quantity;result.status='EXPIRED';return result;}return submit(intent);};const unwind=f.graph.edges.get('BTC').find(e=>e.to==='ARS');await f.executor.leg(cycle,unwind,first.outputAmount,100,true);await cycle.update({status:'RECOVERY_REQUIRED',recovery:{costUSDT:'0'}});const original=[...f.tables.Order.values()].find(o=>o.legId===[...f.tables.Leg.values()].find(l=>l.sequence===100).id).clientOrderId;await f.executor.restart('LIVE');assert.equal(cycle.status,'RECOVERED');assert.equal(f.adapter.calls.filter(o=>o.newClientOrderId===original).length,1);assert.ok([...f.tables.Leg.values()].some(l=>l.recovery&&l.sequence>100));assert.notEqual(Number(cycle.actual.recoveryCostUSDT),0);assert.equal(Number(cycle.actual.recoveryCostUSDT).toFixed(10),Number(await f.executor.recoveryCost(cycle)).toFixed(10));assert.ok([...f.tables.Inventory.values()].every(i=>Number(i.reserved)===0));});

test('external asset changes are detected even before FX owns any of that asset',()=>{const mismatch=Inventory.mismatch([{asset:'USDT',owned:100}],{USDT:{total:500},BTC:{total:0}},{USDT:400,BTC:1},policy(),{USDT:1,BTC:60000});assert.ok(mismatch.some(i=>i.asset==='BTC'&&i.code==='FX_EXTERNAL_BALANCE_CHANGED'));assert.equal(mismatch.some(i=>i.code==='FX_OWNED_BALANCE_MISSING'),false);});

test('explicit external acknowledgement can recover a pending cycle only after order reconciliation',async()=>{const f=await setup('LIVE'),Engine=require('../src/services/fx/engine');f.adapter.apiPermissions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});f.adapter.account=async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'450',locked:'0'},{asset:'ARS',free:'10000',locked:'0'}]});f.adapter.commission=async()=>({standardCommission:{taker:'.001'}});const engine=new Engine(f.db,null,{liveEnabled:true,adapter:f.adapter,market:f.market});engine.mode='LIVE';engine.p=f.p;await (await f.store.get('EngineState','LIVE')).update({state:'DEGRADED',accountBaseline:{USDT:400}});await f.store.reserveCycle({id:'ack-pending',mode:'LIVE',kind:'ARBITRAGE',route:{assets:['USDT','USDT'],legs:[]},policy:f.p,valuation:{USDT:1},startAsset:'USDT',startAmount:1,requestKey:'ack-pending'});await assert.rejects(engine.reconcile({}),{code:'FX_MISMATCH_ACK_REQUIRED'});assert.equal((await f.store.get('Cycle','ack-pending')).completedAt,null);await engine.reconcile({confirmation:'RECONCILE FX'});assert.equal((await f.store.get('Cycle','ack-pending')).status,'FAILED_SAFE');assert.equal((await f.store.get('Inventory','LIVE:USDT')).owned,'100');assert.equal((await f.store.get('Inventory','LIVE:USDT')).reserved,'0');assert.equal(f.adapter.calls.length,0);await engine.shutdown();});

test('bootstrap conversion preserves unspent integer lots as owned, not a fictitious rebalance loss',async()=>{const f=fixture(),mem=memory();await mem.seed();const Engine=require('../src/services/fx/engine'),engine=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_CHECKED'}}});engine.p=f.p;f.graph.symbols.get('USDTARS').filters[1].stepSize='1';f.graph.symbols.get('USDCUSDT').filters[1].stepSize='1';const inv={rates:{ARS:.01,USDT:1,USDC:1}};const quote=engine.quoteConversion({from:'USDT',to:'ARS',amountUSDT:100/3},inv);assert.ok(quote.costBps<40);assert.ok(Number(quote.output)>=3200);engine.executor.sleep=async()=>{};engine.schedule=()=>{};await (await engine.store.get('Configuration','PAPER')).update({policy:f.p});await engine.start({confirm:true,revision:0,capitalUSDT:100});assert.equal((await engine.store.get('EngineState','PAPER')).bootstrapState,'READY');assert.ok((await engine.inventory()).items.every(i=>Number(i.owned)>0));await engine.shutdown();});

test('tick rounding never extends an IOC limit beyond maximum slippage on either side',()=>{const s=symbol('USDT','ARS');s.filters[0].tickSize='.1';const p=policy(),book={ready:true,bids:[['1622.1','10000']],asks:[['1622.2','10000']],at:Date.now(),eventAt:Date.now()};for(const side of ['BUY','SELL']){const edge={symbol:s.symbol,side,from:side==='BUY'?'ARS':'USDT',to:side==='BUY'?'USDT':'ARS'},leg=math.planLeg(edge,side==='BUY'?10000:10,s,book,p,0),top=Number(side==='BUY'?book.asks[0][0]:book.bids[0][0]),deviation=(Number(leg.price)/top-1)*10000;assert.ok(side==='BUY'?deviation<=p.maxSlippageBps:deviation>=-p.maxSlippageBps);}});

test('integer lot rebalance below 20 USDT transfers useful size and caps cost on actually spent capital',async()=>{const f=fixture(),mem=memory();await mem.seed();const Engine=require('../src/services/fx/engine'),engine=new Engine(mem.db,null,{market:f.market,adapter:{health:{private:'NOT_CHECKED'}}});engine.p=f.p;for(const s of f.graph.symbols.values())if(s.baseAsset==='USDC')s.filters[1].stepSize='1';f.graph.paths=()=>[[f.graph.edges.get('USDT').find(e=>e.to==='USDC')]];const quote=engine.quoteConversion({from:'USDT',to:'USDC',amountUSDT:8},{rates:{ARS:.01,USDT:1,USDC:1,BTC:2}});assert.ok(Number(quote.output)>6);assert.ok(Number(quote.spentUSDT)<8);assert.ok(quote.costBps>9&&quote.costBps<40);engine.p=policy({...f.p,paperFeeBps:45});assert.throws(()=>engine.quoteConversion({from:'USDT',to:'USDC',amountUSDT:8},{rates:{ARS:.01,USDT:1,USDC:1}}),{code:'FX_REBALANCE_COST_GUARD'});await engine.shutdown();});

test('LIVE cancellation persists its alias, reconciles by order ID and accounts partial fills once',async()=>{const f=await setup('LIVE',{partial:.5}),submit=f.adapter.submit;let first=true;f.adapter.submit=async intent=>{const r=await submit(intent);if(first){first=false;r.status='NEW';}return r;};let canceled=0;f.adapter.cancel=async(symbol,clientId,alias)=>{canceled++;const local=[...f.tables.Order.values()].find(o=>o.clientOrderId===clientId);assert.equal(local.result.cancelClientOrderId,alias);const remote=f.adapter.remote.get(clientId);remote.clientOrderId=alias;remote.status='CANCELED';return remote;};const c=await f.execute();assert.equal(c.status,'COMPLETED');assert.equal(canceled,1);assert.equal(f.tables.Fill.size,3);const count=f.tables.LedgerEvent.size;await f.execute();assert.equal(f.tables.LedgerEvent.size,count);assert.equal(f.adapter.calls.length,3);});

test('LIVE missing native commission never becomes an assumed zero fee or completed PnL',async()=>{const f=await setup('LIVE'),trades=f.adapter.trades;f.adapter.trades=async(s,id)=>(await trades(s,id)).map(({commission,...t})=>t);const c=await f.execute();assert.equal(c.status,'RECOVERY_REQUIRED');assert.equal(f.tables.Fill.size,0);assert.equal(f.adapter.calls.length,1);assert.equal(c.actual.netPnlUSDT,undefined);});

test('inverse triangle buys at both asks and sells at the final bid',()=>{const f=fixture(),route=f.graph.routes.find(r=>r.assets.join(',')==='ARS,USDT,USDC,ARS'),op=math.evaluate(route,1000,f.graph,f.books,f.p,f.fees);assert.deepEqual(route.legs.map(l=>l.side),['BUY','BUY','SELL']);assert.ok(Math.abs(op.grossEdgeBps-(99/100.01/1.0001-1)*10000)<1e-8);assert.equal(op.eligible,false);assert.equal(op.reason,'FX_EDGE_BELOW_THRESHOLD');});
