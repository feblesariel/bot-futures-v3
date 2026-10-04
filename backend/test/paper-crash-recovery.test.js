const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const Exit = service('exit'), Execution = service('execution'), Engine = service('engine');

function fixture(saved = {}) {
  const now = Date.now(), events = [], fills = [], orders = [], bot = row({ mode: 'PAPER', state: 'RUNNING', settlementAsset: 'USDT', paperBalance: 1000, policy: {} });
  const position = row({ id: 1, mode: 'PAPER', settlementAsset:'USDT', symbol: 'TESTUSDT', managedByBot: true, status: 'OPEN_PROTECTED', side: 'LONG', strategy: 'TREND_PULLBACK', entryPrice: 100, quantity: 10, remainingQuantity: 5,
    partialTaken: true, stopPrice: 95, currentStop: 101, targetPrice: 115, margin: 250, notional: 500, highestPrice: 108, lowestPrice: 99, mfe: 80, mae: 10, fees: 0, grossPnl: 0, netPnl: 0,
    policySnapshot: { paperFeePct: 0, paperSlippagePct: 0, paperAdaptiveSlippageMaxPct: 0, strategyEngineVersion: '3.1', strategyPolicies: { TREND_PULLBACK: { timeStopHours: 36 } } },
    openedAt: new Date(now - 3600000), updatedAt: new Date(now - 600000), thesis: {}, exitState: { lastObservedAt:new Date(now-600000).toISOString(),lastObservedPrice:105,partialTaken: true, stopUpdates: [{ reason: 'ATR_TRAILING', price: 101 }], excursion: { maxMfeR: 1.6, maxMaeR: .2, reachedR: {}, timings: {}, source: 'OBSERVED_PRICES' } },
    fundingState: { nextFundingTime: now - 600000, intervalHours: 4, rate: .001 }, ...saved });
  resetModels({ sequelize: { transaction: work => work({ LOCK: { UPDATE: 'UPDATE' } }) }, Configuration: { findOne: async () => bot },
    Position: { findAll: async () => position.status === 'OPEN_PROTECTED' ? [position] : [], findByPk: async () => position },
    Order: { update: async () => {}, create: async v => { const order = { id: orders.length + 1, ...v }; orders.push(order); return order; } },
    Fill: { create: async v => fills.push(v) }, Event:{create:async v=>events.push(v)} });
  const readCandles=async({startTime,endTime})=>Array.from({length:(endTime+1-startTime)/60000},(_,i)=>({openTime:startTime+i*60000,closeTime:startTime+(i+1)*60000-1,low:102,high:106}));
  const eventService = { add: async (...args) => events.push(args) }, execution = new Execution(noNetwork, eventService, noNetwork), exits = new Exit(execution, eventService,()=>{},{readCandles});
  const candle=(price,time)=>({openTime:Math.floor(time/300000)*300000,low:Math.min(price,105),high:Math.max(price,105),close:price});
  const tick=(price,time=now,manager=exits)=>manager.onPrice(position.symbol,price,time,null,null,candle(price,time));
  return { now, bot, position, events, execution, exits, fills, orders, tick, candle };
}

test('engine restart restores persisted PAPER positions and subscriptions before fresh prices', async () => {
  const f = fixture(); const watched = [];
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { config: async () => f.bot, setState: async state => f.bot.update({ state }), restoreCooldowns: async () => {}, exits: f.exits,
    binance: {}, events: { add: async (...args) => f.events.push(args) }, market: { watch: async symbols => watched.push(...symbols) } });
  try { await engine.initialize(); assert.equal(f.bot.state, 'STOPPED'); assert.deepEqual(watched, ['TESTUSDT']); assert.ok(f.exits.recovered.has(1));
    assert.equal(f.position.currentStop, 101); assert.equal(f.position.remainingQuantity, 5); assert.equal(f.position.partialTaken, true);
    assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
  } finally { clearInterval(engine.reconcileTimer); }
});

test('first fresh price is only a baseline; missed funding/fills/accounting are not inferred', async () => {
  const f = fixture(); f.exits.restorePaper([f.position]);
  await f.tick(105);
  assert.equal(f.position.exitState.recovery.status, 'RESUMED'); assert.ok(f.position.fundingState.nextFundingTime > f.now);
  assert.equal(f.position.currentStop, 101); assert.equal(f.position.partialTaken, true); assert.equal(f.fills.length, 0); assert.equal(f.bot.paperBalance, 1000);
  await f.tick(106,f.now+1000);
  assert.equal(f.position.exitState.lastObservedPrice, 106); assert.equal(f.fills.length, 0); assert.equal(f.position.highestPrice, 108);
  const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await f.tick(106,f.now+2000,again);
  assert.equal(f.bot.paperBalance, 1000); assert.equal(f.fills.length, 0);
});

for (const price of [99, 116]) test(`restart beyond a persisted level (${price}) preserves exposure for review`, async () => {
  const f = fixture(); f.exits.restorePaper([f.position]);
  await f.tick(price); await f.tick(price,f.now+1000);
  assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.position.status, 'OPEN_PROTECTED');
  assert.equal(f.position.remainingQuantity, 5); assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
  const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await f.tick(105,f.now+2000,again);
  assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.fills.length, 0);
});

test('a newly observed stop crossing after recovery produces one current fill and one accounting debit', async () => {
  const f = fixture(); f.exits.restorePaper([f.position]); await f.tick(105);
  await f.tick(100,f.now+1000); const balance = f.bot.paperBalance;
  await f.tick(100,f.now+2000);
  assert.equal(f.position.status, 'CLOSED'); assert.equal(f.fills.length, 1); assert.equal(f.orders.length, 1); assert.equal(f.bot.paperBalance, balance);
});

test('a historical stop touch followed by a safe first price remains in review',async()=>{
  const f=fixture();f.exits.paperRecovery.readCandles=async({startTime,endTime})=>Array.from({length:(endTime+1-startTime)/60000},(_,i)=>({openTime:startTime+i*60000,closeTime:startTime+(i+1)*60000-1,low:100,high:106}));
  f.exits.restorePaper([f.position]);await f.tick(105);
  assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.ok(f.position.exitState.recovery.evidence.triggers.some(t=>t.kind==='SL'));assert.equal(f.fills.length,0);
});
test('missing history cannot resume and repeated ticks do not amplify writes',async()=>{
  const f=fixture();let reads=0,writes=0;f.exits.paperRecovery.readCandles=async()=>{reads++;throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'})};
  const update=f.position.update;f.position.update=async function(values){writes++;return update.call(this,values)};
  f.exits.restorePaper([f.position]);await f.tick(105);for(let i=1;i<=100;i++)await f.tick(105,f.now+i);
  assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.equal(reads,1);assert.equal(writes,1);assert.equal(f.fills.length,0);
});
test('a review caused by unavailable history resolves automatically once a complete safe bound exists',async()=>{
  const f=fixture(),read=f.exits.paperRecovery.readCandles;f.exits.paperRecovery.readCandles=async()=>{throw Error('offline')};
  f.exits.restorePaper([f.position]);await f.tick(105);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');
  f.exits.paperRecovery.readCandles=read;await f.tick(105,f.now+60001);
  assert.equal(f.position.exitState.recovery.status,'RESUMED');assert.equal(f.fills.length,0);assert.equal(f.bot.paperBalance,1000);
});
test('a known first-price crossing cannot be erased by later safe endpoints or conflicting OHLC',async()=>{
  const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);await f.tick(105,f.now+60001);
  assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.ok(f.position.exitState.recovery.evidence.triggers.some(t=>t.kind==='TP'));assert.equal(f.fills.length,0);
});
test('a WS observation gap is checked even without a process restart',async()=>{
  const f=fixture();await f.tick(116);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.fills.length,0);
});
test('manual continue preserves quantities and protections and waits for the next fresh tick',async()=>{
  const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);
  const before=JSON.stringify([f.position.quantity,f.position.remainingQuantity,f.position.currentStop,f.position.targetPrice,f.position.policySnapshot,f.bot.paperBalance]);
  const at=f.position.exitState.recovery.at;
  await f.exits.resolvePaperReview(1,'CONTINUE',at,7,()=>({price:105,at:Date.now()}));
  assert.equal(JSON.stringify([f.position.quantity,f.position.remainingQuantity,f.position.currentStop,f.position.targetPrice,f.position.policySnapshot,f.bot.paperBalance]),before);
  assert.equal(f.position.exitState.recovery.status,'RESUMED');assert.equal(f.fills.length,0);
  const resume=new Date(f.position.exitState.recovery.resumeAfter).getTime();await f.tick(100,resume);assert.equal(f.fills.length,0);
  await f.tick(100,resume+1);assert.equal(f.fills.length,1);
});
test('manual PAPER recovery close is idempotent with exactly one current fill and accounting credit',async()=>{
  const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
  const results=await Promise.allSettled([f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()})),f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}))]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
  assert.equal(f.fills.length,1);assert.equal(f.orders.length,1);assert.equal(f.bot.paperBalance,1080);assert.equal(f.position.netPnl,80);assert.equal(f.position.closeReason,'PAPER_RECOVERY_MANUAL');assert.equal(f.position.exitState.recovery.status,'CLOSED');
});
test('manual resolution rejects stale prices, stale review identities and LIVE context',async()=>{
  const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
  await assert.rejects(f.exits.resolvePaperReview(1,'CONTINUE',at,7,()=>({price:105,at:Date.now()-120000})),{code:'MARKET_STALE'});
  await assert.rejects(f.exits.resolvePaperReview(1,'CONTINUE','old',7,()=>({price:105,at:Date.now()})),{code:'PAPER_REVIEW_CONFLICT'});
  f.bot.mode='LIVE';await assert.rejects(f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:105,at:Date.now()})),{code:'PAPER_REVIEW_NOT_AVAILABLE'});assert.equal(f.fills.length,0);
});
test('manual recovery close uses entry cost policy and charges exit fees once',async()=>{
  const f=fixture();f.position.policySnapshot.paperFeePct=.05;f.position.policySnapshot.paperSlippagePct=.1;
  f.position.fees=2;f.position.funding=-1;f.position.netPnl=-3;
  f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
  await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
  const fill=116*.999,gross=(fill-100)*5,fee=fill*5*.0005;
  assert.ok(Math.abs(f.fills[0].price-fill)<1e-10);assert.ok(Math.abs(f.fills[0].realizedPnl-gross)<1e-10);
  assert.ok(Math.abs(f.fills[0].commission-fee)<1e-10);assert.ok(Math.abs(f.position.netPnl-(-3+gross-fee))<1e-10);
  assert.ok(Math.abs(f.bot.paperBalance-(1000+gross-fee))<1e-10);assert.ok(Math.abs(f.position.fees-(2+fee))<1e-10);
  const balance=f.bot.paperBalance;await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
  assert.equal(f.bot.paperBalance,balance);assert.equal(f.fills.length,1);assert.equal(f.events.filter(e=>e.type==='PAPER_REVIEW_RESOLVED').length,1);
});
test('one position in review does not suspend management of another symbol',async()=>{
  const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);
  const healthy=row({...f.position.toJSON(),id:2,symbol:'OTHERUSDT',exitState:{lastObservedAt:new Date(f.now).toISOString(),lastObservedPrice:105},fundingState:{},status:'OPEN_PROTECTED'});
  resetModels({Configuration:{findOne:async()=>f.bot},Position:{findAll:async({where})=>where.symbol==='OTHERUSDT'?[healthy]:[f.position],findByPk:async id=>id===2?healthy:f.position},sequelize:{transaction:work=>work({LOCK:{UPDATE:'UPDATE'}})}});
  await f.exits.onPrice('OTHERUSDT',106,f.now+1000);
  assert.equal(healthy.exitState.lastObservedPrice,106);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');
});
