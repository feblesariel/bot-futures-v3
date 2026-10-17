// Synthetic markets, in-memory persistence and forbidden external transports.
// These are functional scenarios, not a historical replay or profitability test.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const {mergePolicy,factoryPolicy}=service('policy'),Scanner=service('scanner'),Exit=service('exit'),Execution=service('execution');
const {StrategyEngine}=service('strategies'),{classify}=service('regime'),{micro}=require('./micro-fixture');
const {breakEvenEligible}=service('stop-improvement'),{possibleTriggers}=service('paper-recovery');
const start=Date.UTC(2026,9,12),hour=3600000;
function frames(range=false){
  const base={close:101.4,open:100,high:102,low:99,ema20:101.1,ema50:99,ema20Slope:.3,atr:2,atrPct:1,
    atrPercentile:50,relativeAtrPercentile:50,emaSeparationAtr:1.05,directionalEfficiency:.8,rsi:50,roc5:.3,
    volumeRatio:1,volumeRatioRaw:1,openTime:start-60000,rangeHigh:101,rangeLow:95,recentLow:99,recentHigh:103,
    higherLow:true,lowerHigh:false,compression:.6,atrExpansionRatio:1.3,referenceAtr:1.5,bodyToRange:.8,closeLocation:.9};
  const f=Object.fromEntries(['5m','15m','1h','4h'].map(tf=>[tf,{...base}]));
  if(range){
    f['5m'].close=96.5;
    Object.assign(f['15m'],{rangeLow:90,rangeHigh:110,recentLow:96,recentHigh:104});
    for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0,directionalEfficiency:0});
  }
  return f;
}
function ranked(symbol,range=false){
  const policy=mergePolicy(),features=frames(range),regime=classify(features,policy),engine=new StrategyEngine();
  const market={symbol,eligible:true,quoteVolume:1e9,spreadPct:.01,funding:0,settlementAsset:'USDT'};
  const preview=engine.preview(symbol,regime,features,market,policy);
  return {...market,features,regime,selector:preview.selections,...new Scanner().priority(market,features,regime,preview)};
}
test('Watch25 reserves four genuine RANGE contexts displaced by the old global ranking',()=>{
  const trends=Array.from({length:30},(_,i)=>ranked('TREND'+i)),ranges=Array.from({length:6},(_,i)=>ranked('RANGE'+i,true));
  const rows=[...trends,...ranges],scanner=new Scanner(),old=[...rows].sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore).slice(0,25);
  assert.equal(old.filter(r=>r.regime.name==='RANGE').length,0,'measured only on this synthetic distribution');
  const current=new Map(trends.slice(0,25).map(r=>[r.symbol,start-1000]));
  const chosen=scanner.choose(rows,current,25,600000,start);
  assert.equal(chosen.length,25);assert.equal(chosen.filter(r=>r.regime.name==='RANGE').length,4);
  assert.equal(new Set(chosen.map(r=>r.symbol)).size,25);
  const repeat=scanner.choose([...rows].reverse(),new Map(chosen.map(r=>[r.symbol,start])),25,600000,start+1000);
  assert.deepEqual(repeat.map(r=>r.symbol),chosen.map(r=>r.symbol),'ranking ties and residence are deterministic');
});
for(const available of [0,1,2,4,6])test(`RANGE reservation with ${available} candidates returns unused slots`,()=>{
  const rows=[...Array.from({length:30},(_,i)=>ranked('T'+i)),...Array.from({length:available},(_,i)=>ranked('R'+i,true))];
  const result=new Scanner().choose(rows,new Map(),25,600000,start);
  assert.equal(result.length,25);assert.equal(result.filter(r=>r.regime.name==='RANGE').length,Math.min(available,4));
});
test('RANGE can also win ordinary places; reservation is a floor of coverage, not a cap',()=>{
  const rows=[...Array.from({length:30},(_,i)=>ranked('T'+i)),...Array.from({length:6},(_,i)=>({...ranked('R'+i,true),watchPriorityScore:100}))];
  assert.equal(new Scanner().choose(rows,new Map(),25,600000,start).filter(r=>r.regime.name==='RANGE').length,6);
});
test('Watch ignores ineligible/disabled/uncertain contracts and does not reserve incomplete or high-vol RANGE',()=>{
  const bad=ranked('INELIGIBLE',true);bad.eligible=false;
  const disabled=ranked('DISABLED',true);disabled.selector.forEach(s=>s.eligible=false);
  const uncertain=ranked('UNCERTAIN',true);uncertain.regime.name='UNCERTAIN';uncertain.selector.forEach(s=>s.eligible=false);
  const incomplete=ranked('INCOMPLETE',true);delete incomplete.features['4h'];
  const high=ranked('HIGH',true);high.regime.volatility='HIGH_VOLATILITY';high.selector.forEach(s=>s.eligible=false);
  const trends=Array.from({length:30},(_,i)=>ranked('T'+i));
  const chosen=new Scanner().choose([...trends,bad,disabled,uncertain,incomplete,high],new Map(),25,600000,start);
  assert.equal(chosen.length,25);assert.ok(chosen.every(r=>r.symbol.startsWith('T')));
  for(const capacity of [0,1,5,25,100])assert.ok(new Scanner().choose([...trends,ranked('R',true)],new Map(),capacity,600000,start).length<=Math.min(capacity,25));
});
test('RANGE residence uses its own cutoff, then yields to a materially better RANGE',()=>{
  const ranges=Array.from({length:6},(_,i)=>({...ranked('R'+i,true),watchPriorityScore:70-i}));
  const scanner=new Scanner(),current=new Map([['R5',start-1000]]),rows=[...ranges,...Array.from({length:25},(_,i)=>({...ranked('T'+i),watchPriorityScore:95}))];
  assert.ok(scanner.choose(rows,current,25,600000,start).some(r=>r.symbol==='R5'));
  ranges[5].watchPriorityScore=40;
  assert.equal(scanner.choose(rows,current,25,600000,start).some(r=>r.symbol==='R5'),false);
});
for(const side of ['LONG','SHORT'])test(`scan subscribes RANGE and Mean Reversion ${side} really confirms inside Watch`,async()=>{
  const Engine=service('engine'),e=Object.create(Engine.prototype),p=mergePolicy(),strategies=new StrategyEngine(),watched=[];
  const rows=[...Array.from({length:30},(_,i)=>ranked('T'+i)),...Array.from({length:5},(_,i)=>ranked('R'+i,true))];
  resetModels({Position:{findAll:async()=>[{symbol:'OWNED'}]},MarketSnapshot:{create:async()=>{}}});
  Object.assign(e,{binance:{publicRequestCount:0},config:async()=>({mode:'PAPER',state:'PAUSED',settlementAsset:'USDT',policy:p}),
    universe:{total:rows.length,rows,diagnostics:{},refresh:async()=>rows},strategies,scanner:new Scanner(),watchRows:[],watchResidence:new Map(),
    features:new Map(),regimes:new Map(),journal:async()=>{},events:{add:async()=>{}},
    market:{active:true,streams:new Map(),hydrate:async()=>{},features:s=>rows.find(r=>r.symbol===s).features,watch:async s=>watched.push(s)}});
  await e.scan();assert.equal(e.watchRows.length,25);assert.equal(e.watchRows.filter(r=>r.regime.name==='RANGE').length,4);
  const selected=e.watchRows.find(r=>r.regime.name==='RANGE'),f=structuredClone(selected.features),symbol=selected.symbol;
  assert.ok(watched[0].includes(symbol));assert.ok(watched[0].includes('OWNED'));
  if(side==='SHORT'){f['5m'].close=103.5;f['5m'].roc5=-.3;}
  const regime=classify(f,p),tick=at=>strategies.detectDetailed(symbol,regime,f,selected,p,at);
  tick(start);f['5m'].rsi=side==='LONG'?26:74;const armed=tick(start+1000);assert.equal(armed.opportunities.length,0);assert.equal(armed.detected.length,1);
  f['5m'].rsi=side==='LONG'?35:65;micro(f,start+1000,start+120000,side);
  const op=tick(start+120000).opportunities[0];assert.ok(op);assert.equal(op.direction,side);assert.equal(op.targetCandidates[0],100);
  const final=strategies.revalidateOpportunity(op,regime,f,p,start+120001);assert.equal(final.valid,true,final.reason);
  const score=service('scoring').score(final.opportunity).score;assert.ok(score>=p.strategyPolicies.MEAN_REVERSION.minScore,score);
  const economics=service('live-fees').economicViability(final.opportunity,p,{mode:'PAPER',quantity:1,now:start+120001});
  assert.equal(economics.accepted,true,economics.reason);assert.ok(economics.evidence.expectedNetTargetR>=1.5);
});

function managed(strategy,side='LONG',mode='PAPER',snapshot=mergePolicy()){
  const sign=side==='LONG'?1:-1,bot=row({mode,state:'RUNNING',paperBalance:1000}),orders=[],fills=[],events=[];
  const p=row({id:1,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy,side,entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,
    targetPrice:100+sign*4,quantity:10,remainingQuantity:10,partialTaken:false,initialRiskUsd:20,plannedRiskUsd:20,notional:1000,margin:500,leverage:2,
    fees:0,netPnl:0,grossPnl:0,funding:0,highestPrice:100,lowestPrice:100,openedAt:new Date(start),policySnapshot:structuredClone(snapshot),
    exchangeSnapshot:{tick:'0.0001',step:'0.001'},thesis:{},exitState:{stopUpdates:[]}});
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
    Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p},
    Order:{create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;},update:async()=>{}},Fill:{create:async values=>fills.push(values)}});
  const execution=new Execution(noNetwork,{add:async(...args)=>events.push(args)},noNetwork);
  const manager=new Exit(execution,{add:async(...args)=>events.push(args)});manager.trackPosition(p,start);
  return {p,bot,orders,fills,execution,manager,events,sign};
}
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){
  test(`${strategy} ${side}: actual PAPER partial, then BE, monotone trailing and restart under HARD_TARGET`,async t=>{
    let now=start+1000;t.mock.method(Date,'now',()=>now);const x=managed(strategy,side),rules=x.p.policySnapshot.strategyPolicies[strategy];
    const snapshot=structuredClone(x.p.policySnapshot),price=100+x.sign*1.6001;
    x.manager.marks.set(x.p.symbol,{price,eventTime:now,receivedAt:now});
    await x.manager.onPrice(x.p.symbol,price,now);
    assert.equal(x.p.partialTaken,true);assert.equal(x.fills.length,1);assert.equal(x.orders[0].kind,'PARTIAL');
    assert.ok(Math.abs(x.p.remainingQuantity-10*(1-rules.partialFraction))<1e-10);
    assert.equal(x.p.exitState.breakEven.applied,true);assert.equal(x.p.exitState.breakEven.source,'PARTIAL_CONFIRMED');
    assert.equal(x.events.filter(e=>e[0]==='STOP_UPDATED')[0][3].reason,'BREAK_EVEN');assert.ok((x.p.currentStop-100)*x.sign>0);
    const before=x.p.currentStop;now+=1000;
    const nextPrice=100+x.sign*3.2,current={'15m':{atr:.2,recentLow:102.5,recentHigh:97.5}};
    x.manager.marks.set(x.p.symbol,{price:nextPrice,eventTime:now,receivedAt:now});await x.manager.onPrice(x.p.symbol,nextPrice,now,current);
    assert.ok((x.p.currentStop-before)*x.sign>0);const improved=x.p.currentStop;
    now+=1000;const restarted=new Exit(x.execution,{add:async()=>{}});restarted.trackPosition(x.p,now-1);
    restarted.marks.set(x.p.symbol,{price:nextPrice,eventTime:now,receivedAt:now});
    await restarted.onPrice(x.p.symbol,nextPrice,now,{'15m':{atr:20,recentLow:1,recentHigh:999}});
    assert.equal(x.p.currentStop,improved);assert.equal(x.fills.length,1);assert.deepEqual(x.p.policySnapshot,snapshot);
    assert.equal(x.p.targetPrice,100+x.sign*4);assert.equal(x.p.status,'OPEN_PROTECTED');
  });
  test(`${strategy} ${side}: HARD_TARGET wins over a simultaneous partial milestone in PAPER`,async t=>{
    const now=start+1000;t.mock.method(Date,'now',()=>now);const x=managed(strategy,side);
    x.manager.marks.set(x.p.symbol,{price:x.p.targetPrice,eventTime:now,receivedAt:now});
    await x.manager.onPrice(x.p.symbol,x.p.targetPrice,now);
    assert.equal(x.p.status,'CLOSED');assert.equal(x.orders[0].kind,'CLOSE');assert.equal(x.p.closeReason,'TAKE_PROFIT');
    assert.equal(x.fills.length,1);assert.equal(x.p.partialTaken,false);
  });
}
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const mode of ['PAPER','LIVE']){
  test(`${strategy} ${mode}: stagnation uses current R, strict time boundary and strategy snapshot`,async t=>{
    const x=managed(strategy,'LONG',mode),rules=x.p.policySnapshot.strategyPolicies[strategy],calls=[];let now=start+rules.timeStopHours*hour;
    t.mock.method(Date,'now',()=>now);x.execution.closeLive=async(_p,reason)=>{calls.push(reason);};
    if(mode==='PAPER')x.execution.closePaper=async(_p,_price,reason)=>{calls.push(reason);return true;};
    await x.manager.onPrice(x.p.symbol,100.2,now);assert.deepEqual(calls,[]);
    now++;await x.manager.onPrice(x.p.symbol,100.5,now);assert.deepEqual(calls,[],'exactly .25R does not stagnate');
    now++;await x.manager.onPrice(x.p.symbol,100.49,now);assert.deepEqual(calls,['TIME_STOP']);
  });
  test(`${strategy} ${mode}: absolute cap closes a progressing position before any advanced exit attempt`,async t=>{
    const x=managed(strategy,'LONG',mode),rules=x.p.policySnapshot.strategyPolicies[strategy],calls=[];let now=start+rules.maxHoldingHours*hour;
    t.mock.method(Date,'now',()=>now);
    const close=async(_p,...args)=>{calls.push(mode==='PAPER'?args[1]:args[0]);return true;};
    x.execution.closeLive=close;x.execution.closePaper=close;
    x.p.partialTaken=true;x.p.exitState.breakEven={applied:true};x.p.currentStop=100.1;
    x.execution.replaceLiveStop=async()=>assert.fail('cap must precede trailing');
    await x.manager.onPrice(x.p.symbol,101,now);assert.deepEqual(calls,[]);
    now++;await x.manager.onPrice(x.p.symbol,103,now);assert.deepEqual(calls,['TIME_STOP']);
  });
}
test('old entry snapshots retain original exits and acquire neither a time cap nor the new BE prerequisite',async t=>{
  const rules={partialAtR:1.25,partialFraction:.33,breakEvenAtR:1.25,trailingAtR:1.75,trailingMode:'SWING',timeStopHours:24};
  const snapshot={exitRules:{TREND_PULLBACK:rules}},x=managed('TREND_PULLBACK','LONG','PAPER',snapshot);
  let now=start+9*hour;t.mock.method(Date,'now',()=>now);
  await x.manager.onPrice(x.p.symbol,100.2,now);assert.equal(x.p.status,'OPEN_PROTECTED');assert.equal(x.fills.length,0);
  assert.equal(breakEvenEligible(x.p,1.25,rules),true);assert.equal(breakEvenEligible(x.p,1.25,{...rules,breakEvenAfterPartial:true}),false);
  assert.deepEqual(x.p.policySnapshot,snapshot);
});
test('a maximum-age PAPER close not applied cannot announce a closure or acquire a partial milestone',async t=>{
  const now=start+4*hour+1;t.mock.method(Date,'now',()=>now);const x=managed('MEAN_REVERSION');let closed=0;
  x.execution.closePaper=async()=>false;x.manager.onClosed=async()=>{closed++;};
  await x.manager.onPrice(x.p.symbol,101,now);
  assert.equal(closed,0);assert.equal(x.p.status,'OPEN_PROTECTED');assert.equal(x.p.remainingQuantity,10);
  assert.equal(x.p.partialTaken,false);assert.equal(x.orders.length,0);assert.equal(x.p.currentStop,98);
});
test('absolute cap during PAPER downtime requires recovery review; no missed historical fill is invented',()=>{
  const x=managed('MEAN_REVERSION'),until=start+4*hour+1;
  assert.deepEqual(possibleTriggers(x.p,{low:101,high:101},until).map(t=>t.kind),['MAX_HOLDING_TIME']);
  assert.equal(possibleTriggers(x.p,{low:101,high:101},until-1).some(t=>t.kind==='MAX_HOLDING_TIME'),false);
  delete x.p.policySnapshot.strategyPolicies.MEAN_REVERSION.maxHoldingHours;
  assert.equal(possibleTriggers(x.p,{low:101,high:101},until).some(t=>t.kind==='MAX_HOLDING_TIME'),false);
});
test('ExitManager actually retains PAPER review when the maximum duration passed during downtime',async t=>{
  const now=start+4*hour+1000;t.mock.method(Date,'now',()=>now);const x=managed('MEAN_REVERSION');
  x.p.exitState={lastObservedAt:new Date(now-2000).toISOString(),lastObservedPrice:101};
  x.manager.paperRecovery=new (service('paper-recovery').PaperRecovery)(async()=>[
    {openTime:start+4*hour-60000,closeTime:start+4*hour-1,low:100.9,high:101.1}]);
  x.manager.restorePaper([x.p]);
  await x.manager.onPrice(x.p.symbol,101,now,null,null,{openTime:start+4*hour,low:100.9,high:101.1});
  assert.equal(x.p.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');
  assert.ok(x.p.exitState.recovery.evidence.triggers.some(t=>t.kind==='MAX_HOLDING_TIME'));
  assert.equal(x.p.exitState.recovery.fillsInferred,false);assert.equal(x.fills.length,0);assert.equal(x.orders.length,0);
});
test('persisted values survive defaults, including explicit disabled cap and original exitRules alias',()=>{
  const old={exitRules:{TREND_PULLBACK:{minScore:61,partialAtR:1.25,timeStopHours:24,maxHoldingHours:0,breakEvenAfterPartial:false}}};
  const before=structuredClone(old),merged=mergePolicy(old);assert.deepEqual(old,before);
  for(const [key,value]of Object.entries(old.exitRules.TREND_PULLBACK))assert.equal(merged.strategyPolicies.TREND_PULLBACK[key],value,key);
  const legacy=mergePolicy({strategyPolicies:{TREND_PULLBACK:{timeStopHours:24,breakEvenAtR:1.25,partialAtR:1.25}}});
  assert.equal(legacy.strategyPolicies.TREND_PULLBACK.maxHoldingHours,0);assert.equal(legacy.strategyPolicies.TREND_PULLBACK.breakEvenAfterPartial,false);
  assert.equal(service('policy-validation').policyIssues(legacy).length,0,'legacy 24-hour policy cannot inherit a contradictory 8-hour cap');
  const {policyIssues}=service('policy-validation');assert.equal(policyIssues(factoryPolicy()).length,0);
  for(const value of [-1,25,NaN,Infinity,true,'',1])assert.ok(policyIssues(mergePolicy({strategyPolicies:{TREND_PULLBACK:{maxHoldingHours:value}}})).some(i=>i.field==='TREND_PULLBACK.maxHoldingHours'));
  assert.ok(policyIssues(mergePolicy({strategyPolicies:{BREAKOUT:{breakEvenAfterPartial:'true'}}})).some(i=>i.field==='BREAKOUT.breakEvenAfterPartial'));
});
