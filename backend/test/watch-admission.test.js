const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,currentPolicy,noNetwork}=require('./helpers');

test('Watch25 fills by market ranking despite disabled strategies, preserving market gates, residence and MR coverage',()=>{
  const scanner=new(service('scanner'))(),now=Date.now();
  const rows=Array.from({length:100},(_,i)=>({symbol:`TEST${String(i).padStart(3,'0')}USDT`,eligible:true,
    watchPriorityScore:100-i,selector:[{strategy:'TREND_PULLBACK',eligible:i<13}],regime:{name:'UNCERTAIN'}}));
  const mr={symbol:'MRUSDT',eligible:true,watchPriorityScore:1,regime:{name:'RANGE',confidence:65},
    selector:[{strategy:'MEAN_REVERSION',eligible:true}],features:Object.fromEntries(['5m','15m','1h','4h']
      .map(tf=>[tf,{close:100,atr:1,rangeLow:99,rangeHigh:101}]))};
  rows.push(mr,{symbol:'INELIGIBLE',eligible:false,watchPriorityScore:1000},
    {symbol:'INVALID_SCORE',eligible:true,watchPriorityScore:NaN},{...rows[0]});
  const resident=rows[26],chosen=scanner.choose(rows,new Map([[resident.symbol,now-1000]]),25,600000,now);
  assert.equal(chosen.length,25);
  assert.equal(new Set(chosen.map(x=>x.symbol)).size,25);
  assert.ok(chosen.includes(mr),'valid MR coverage remains reserved');
  assert.ok(chosen.includes(resident),'near-cutoff resident retains preference');
  assert.ok(chosen.some(r=>r.selector.every(x=>!x.eligible)),'strategically disabled markets remain observable');
  assert.ok(!chosen.some(r=>['INELIGIBLE','INVALID_SCORE'].includes(r.symbol)));
  const ordinary=chosen.filter(r=>r!==mr&&r!==resident);
  assert.deepEqual(ordinary,rows.slice(0,23),'remaining slots keep descending market priority');
  assert.equal(scanner.choose(rows,new Map(),100,600000,now).length,50,'scanner coverage does not raise the current hard limit of 50 active Watch streams');
});

test('new Watch subscription receives ticks and updates UNCERTAIN -> HIGH trend -> normal trend without authorizing entries',async t=>{
  const now=Date.now(),symbol='WATCHUSDT',policy=currentPolicy(),bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',policy};
  let aligned=false,high=true;
  const durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
  const candles=interval=>Array.from({length:120},(_,i)=>{
    const close=interval==='4h'&&!aligned?120-i*.1:100+i*.1;
    const width=interval==='1h'&&!high&&i>=95?1-(i-94)*.03:1;
    const openTime=Math.floor(now/durations[interval])*durations[interval]-(119-i+(['1h','4h'].includes(interval)?1:0))*durations[interval];
    return {openTime,closeTime:openTime+durations[interval]-1,
      open:close,close,high:close+width,low:close-width,volume:i===119?1:1000};
  });
  const callbacks=new Map(),errors=[],results=[],observedPrices=[];
  let entryCalls=0,subscriptionsClosed=0;
  const transport={shadowPublicStreams:false,candles:async({interval})=>candles(interval),
    candlesWs:(s,interval,callback)=>{callbacks.set(`${s}:${interval}`,callback);return ()=>{subscriptionsClosed++;};}};
  const Engine=service('engine'),engine=Object.create(Engine.prototype);
  let tickTask;
  const market=new(service('market'))(transport,(s,c)=>{tickTask=engine.onTick(s,c);return tickTask;},
    (state,_message,error)=>{if(error)errors.push(error);});
  t.after(()=>market.stop());
  const marketRow={symbol,eligible:true,settlementAsset:'USDT',quoteVolume:1e8,spreadPct:.01,funding:0};
  Object.assign(engine,{market,strategies:new(service('strategies').StrategyEngine)(),pendingTicks:new Map(),
    tickBusy:new Set(),analysisBusy:new Set(),features:new Map(),regimes:new Map(),diagnosticSlots:new Map(),
    opportunities:new Map(),config:async()=>bot,universe:{get:()=>marketRow},
    execution:{reconciling:false,open:()=>{entryCalls++;assert.fail('Watch admission must not execute an entry');},binance:noNetwork},
    exits:{onPrice:async(...args)=>observedPrices.push(args)},restoreStrategyEpisodes:async()=>{},
    strategyTransitions:async()=>{},observeDetection:async(_before,result)=>{results.push(result);return true;},
    learningStatistics:async()=>{},journal:async()=>{},
    persistOpportunity:async()=>assert.fail('No signal is valid in these fixtures'),
    decide:async()=>{entryCalls++;assert.fail('No entry decision expected');}});

  await market.hydrate(symbol);
  const regime=service('regime').classify(market.features(symbol));
  assert.equal(regime.name,'UNCERTAIN');
  const preview=engine.strategies.preview(symbol,regime,market.features(symbol),marketRow,policy);
  const chosen=new(service('scanner'))().choose([{...marketRow,regime,selector:preview.selections,watchPriorityScore:70}],new Map(),25,600000);
  assert.equal(chosen.length,1,'UNCERTAIN market enters Watch');
  await market.watch(chosen.map(r=>r.symbol));
  assert.ok(market.streams.has(symbol));
  assert.ok(callbacks.has(`${symbol}:5m`),'new 5m subscription installed');
  let eventTime=now-100;
  async function tick(){
    const row=market.books.get(symbol)['5m'].at(-1);
    callbacks.get(`${symbol}:5m`)({...row,eventTime:++eventTime});
    await new Promise(resolve=>setImmediate(resolve));
    await tickTask;
    assert.equal(errors.length,0);
    assert.equal(market.fresh(symbol),true);
    assert.equal(market.timeframeFresh(symbol),true);
    assert.equal(results.at(-1).opportunities.length,0);
    assert.equal(entryCalls,0);
    assert.equal(engine.decidePromise,undefined);
  }
  await tick();
  assert.equal(engine.regimes.get(symbol).name,'UNCERTAIN');
  assert.ok(results.at(-1).outcomes.every(x=>x.status==='DISABLED'));

  aligned=true;
  await market.hydrate(symbol,['4h']);
  await tick();
  assert.equal(engine.regimes.get(symbol).name,'TREND_UP');
  assert.equal(engine.regimes.get(symbol).volatility,'HIGH_VOLATILITY');
  assert.ok(results.at(-1).selections.some(x=>x.eligible),'HIGH does not veto strategic eligibility');
  assert.ok(results.at(-1).outcomes.some(x=>x.status==='NO_SETUP'),'HIGH observation still requires a valid setup');
  assert.equal(new(service('scanner'))().choose([{...marketRow,regime:engine.regimes.get(symbol),
    selector:results.at(-1).selections,watchPriorityScore:70}],new Map(),25,600000).length,1,'HIGH market enters Watch');

  high=false;
  await market.hydrate(symbol,['1h']);
  await tick();
  assert.equal(engine.regimes.get(symbol).name,'TREND_UP');
  assert.notEqual(engine.regimes.get(symbol).volatility,'HIGH_VOLATILITY');
  assert.ok(results.at(-1).selections.some(x=>x.eligible),'same subscription observes newly eligible regime');
  assert.ok(results.at(-1).outcomes.some(x=>x.status==='NO_SETUP'),'eligibility alone still does not create a trade');
  assert.equal(observedPrices.length,3,'every accepted tick continues through position management');
  assert.equal(subscriptionsClosed,0,'regime updates do not require replacing the subscription');
});
