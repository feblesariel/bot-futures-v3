// Synthetic markets, in-memory persistence and forbidden external transports.
// These are functional scenarios, not a historical replay or profitability test.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const {mergePolicy,factoryPolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}),Scanner=service('scanner'),Exit=service('exit'),Execution=service('execution');
const {StrategyEngine}=service('strategies'),{classify}=service('regime'),{micro}=require('./micro-fixture');
const {breakEvenEligible}=service('stop-improvement'),{possibleTriggers}=service('paper-recovery');
const start=Date.UTC(2026,9,12),hour=3600000;
function frames(range=false){return require('../test-support/scalping-fixture').frames(range?'MEAN_REVERSION':'TREND_PULLBACK','LONG',start);}
function ranked(symbol,range=false){
  const policy=mergePolicy(),features=frames(range),regime=classify(features,policy),engine=new StrategyEngine();
  const market={symbol,eligible:true,quoteVolume:1e9,spreadPct:.01,funding:0,settlementAsset:'USDT'};
  const preview=engine.preview(symbol,regime,features,market,policy);
  return {...market,features,regime,selector:preview.selections,...new Scanner().priority(market,features,regime,preview),watchPriorityScore:range?70:95};
}
test('Watch25 reserves four genuine RANGE contexts displaced by the old global ranking',()=>{
  const trends=Array.from({length:30},(_,i)=>ranked('TREND'+i)),ranges=Array.from({length:6},(_,i)=>ranked('RANGE'+i,true));
  const rows=[...trends,...ranges],scanner=new Scanner(),old=[...rows].sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore).slice(0,25);
  assert.equal(old.filter(r=>r.regime.name==='RANGE').length,0,'measured only on this synthetic distribution');
  const resident=new Map(trends.slice(0,25).map(r=>[r.symbol,start-1000]));
  assert.equal(scanner.choose(rows,resident,25,600000,start).filter(r=>r.regime.name==='RANGE').length,0,'unexpired residence is respected before making space for RANGE');
  const current=new Map(trends.slice(0,25).map(r=>[r.symbol,start-600001]));
  const chosen=scanner.choose(rows,current,25,600000,start);
  assert.equal(chosen.length,25);assert.equal(chosen.filter(r=>r.regime.name==='RANGE').length,4);
  assert.equal(new Set(chosen.map(r=>r.symbol)).size,25);
  const repeat=scanner.choose([...rows].reverse(),new Map(chosen.map(r=>[r.symbol,start])),25,600000,start+1000);
  assert.deepEqual(scanner.choose([...rows].reverse(),current,25,600000,start).map(r=>r.symbol),chosen.map(r=>r.symbol),'ties are independent of input order');
  assert.deepEqual(repeat.map(r=>r.symbol).sort(),chosen.map(r=>r.symbol).sort(),'the same residents remain during the promised residence');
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
  for(const capacity of [0,1,5,25,100])assert.ok(new Scanner().choose([...trends,ranked('R',true)],new Map(),capacity,600000,start).length<=Math.min(capacity,50));
});
test('RANGE residence uses its own cutoff, then yields to a materially better RANGE',()=>{
  const ranges=Array.from({length:6},(_,i)=>({...ranked('R'+i,true),watchPriorityScore:70-i}));
  const scanner=new Scanner(),current=new Map([['R5',start-1000]]),rows=[...ranges,...Array.from({length:25},(_,i)=>({...ranked('T'+i),watchPriorityScore:95}))];
  assert.ok(scanner.choose(rows,current,25,600000,start).some(r=>r.symbol==='R5'));
  ranges[5].watchPriorityScore=40;
  assert.equal(scanner.choose(rows,current,25,600000,start).some(r=>r.symbol==='R5'),true);
  assert.equal(scanner.choose(rows,current,25,600000,start+600001).some(r=>r.symbol==='R5'),false);
});
for(const side of ['LONG','SHORT'])test(`scan subscribes RANGE and Mean Reversion ${side} really confirms inside Watch`,async()=>{
  const Engine=service('engine'),e=Object.create(Engine.prototype),p=mergePolicy({watchN:25,topN:100}),strategies=new StrategyEngine(),watched=[];
  const rows=[...Array.from({length:30},(_,i)=>ranked('T'+i)),...Array.from({length:5},(_,i)=>ranked('R'+i,true))];
  resetModels({Position:{findAll:async()=>[{symbol:'OWNED'}]},MarketSnapshot:{create:async()=>{}}});
  Object.assign(e,{binance:{publicRequestCount:0},config:async()=>({mode:'PAPER',state:'PAUSED',settlementAsset:'USDT',policy:p}),
    universe:{total:rows.length,rows,diagnostics:{},refresh:async()=>rows},strategies,scanner:new Scanner(),watchRows:[],watchResidence:new Map(),
    features:new Map(),regimes:new Map(),journal:async()=>{},events:{add:async()=>{}},
    market:{active:true,streams:new Map(),hydrate:async()=>{},features:s=>rows.find(r=>r.symbol===s).features,watch:async s=>watched.push(s)}});
  await e.scan();assert.equal(e.watchRows.length,25);assert.ok(e.watchRows.filter(r=>r.regime.name==='RANGE').length>=4);
  const selected=e.watchRows.find(r=>r.regime.name==='RANGE'),fx=require('../test-support/causal-fixture'),f=fx.frames(side,start),symbol=selected.symbol;
  assert.ok(watched[0].includes(symbol));assert.ok(watched[0].includes('OWNED'));
  for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
  for(const frame of Object.values(f))frame.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:start-60000,compression:.5};
  const price=side==='LONG'?97:103;f['5m'].close=price;
  const regime=classify(f,p),tick=(at,rsi)=>{fx.update(f,price,at);f['5m'].rsi=rsi;return strategies.detectDetailed(symbol,regime,f,{...selected,funding:0,spreadPct:.01},p,at);};
  tick(start,50);const armed=tick(start+1000,side==='LONG'?24:76);assert.equal(armed.opportunities.length,0);assert.ok(armed.outcomes.find(o=>o.strategy==='MEAN_REVERSION').armed);
  const op=tick(start+2000,side==='LONG'?29:71).opportunities.find(o=>o.strategy==='MEAN_REVERSION');assert.ok(op);assert.equal(op.direction,side);
  assert.ok(op.referenceTarget>f['15m'].closedRange.low&&op.referenceTarget<f['15m'].closedRange.high);
  const final=strategies.revalidateOpportunity(op,regime,f,p,start+2000);assert.equal(final.valid,true,final.reason);
  const economics=service('live-fees').economicViability(final.opportunity,p,{mode:'PAPER',quantity:10,now:start+2000});
  assert.equal(economics.accepted,true,economics.reason);assert.ok(economics.evidence.netOutcomes.netGainLossRatio>=1.2);
  const scored=service('scoring').score(final.opportunity,{policy:p,mode:'PAPER',economicContext:{quantity:10,now:start+2000}});assert.ok(scored.score>=p.strategyPolicies.MEAN_REVERSION.minScore,scored.score);
});

function managed(strategy,side='LONG',mode='PAPER',snapshot=require('../test-support/historical-position-snapshot.cjs')()){
  const sign=side==='LONG'?1:-1,bot=row({mode,state:'RUNNING',paperBalance:1000}),orders=[],fills=[],events=[];
  const p=row({id:1,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy,side,entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,
    targetPrice:100+sign*4,quantity:10,remainingQuantity:10,partialTaken:false,initialRiskUsd:20,plannedRiskUsd:20,notional:1000,margin:500,leverage:2,
    fees:0,netPnl:0,grossPnl:0,funding:0,highestPrice:100,lowestPrice:100,openedAt:new Date(start),policySnapshot:structuredClone(snapshot),
    exchangeSnapshot:{tick:'0.0001',step:'0.001'},thesis:{},exitState:{stopUpdates:[]}});
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
    Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p},
    Event:{findOne:async()=>null,create:async values=>events.push(values)},
    Order:{create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;},update:async()=>{}},Fill:{create:async values=>fills.push(values)}});
  const execution=new Execution(noNetwork,{add:async(...args)=>events.push(args)},noNetwork);
  const manager=new Exit(execution,{add:async(...args)=>events.push(args)});manager.trackPosition(p,start);
  return {p,bot,orders,fills,execution,manager,events,sign};
}
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){
  test(`${strategy} ${side}: current partial and confirmed BE preserve remaining native protection`,async () => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  if (md === 'LIVE') {
    const f = require('../test-support/safety-transport-fixture').fixture();
    await f.replace();
    assert.equal(f.remote.get(f.old.clientOrderId).status, 'CANCELED');
    assert.equal(f.p.thesis.stopReplacement.state, 'NEW_STOP_CONFIRMED');
    assert.ok(f.p.thesis.stopReplacement.protectionGapMs >= 0);
    assert.equal(Number(f.p.currentStop), 101);
  } else {
    const r = await require('../test-support/stable-paper-flow').runPaperFlow({
      strategy: st,
      side: sd,
      datetimeRoundTrip: true,
      decisionFlow: true
    });
    assert.equal(r.closedPosition.status, 'CLOSED');
    assert.equal(r.fills.filter(f => f.kind === 'PARTIAL').length || r.orders.filter(o => o.kind === 'PARTIAL' && o.status === 'FILLED').length, 1);
    assert.equal(r.closedPosition.partialTaken, true);
    assert.equal(r.closedPosition.exitState.breakEven.applied, true);
  }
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
  test(`${strategy} ${mode}: current strict TIME_STOP has an exact fill-based deadline and no grace`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const manager = new (svc('exit'))({}, {}),
    p = {
      mode: md,
      entryPrice: 100,
      side: sd,
      thesis: {
        entryFilledAt: new Date(v.now).toISOString()
      },
      openedAt: new Date(v.now - 60000),
      partialTaken: true,
      currentStop: 100,
      exitState: {
        breakEven: {
          applied: true
        }
      }
    },
    rules = v.policy.strategyPolicies[st],
    end = v.now + rules.maxHoldingMinutes * 60000;
  assert.equal(manager.holdingDue(p, rules, 2, end - 1, v.f), false);
  assert.equal(manager.holdingDue(p, rules, 2, end, v.f), true);
  assert.equal(manager.holdingDue(p, {
    ...rules,
    timeStopEnabled: false
  }, 2, end, v.f), false);
  assert.equal(rules.strictHoldingLimit, true);
});
  test(`${strategy} ${mode}: current strict TIME_STOP has an exact fill-based deadline and no grace (2)`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const manager = new (svc('exit'))({}, {}),
    p = {
      mode: md,
      entryPrice: 100,
      side: sd,
      thesis: {
        entryFilledAt: new Date(v.now).toISOString()
      },
      openedAt: new Date(v.now - 60000),
      partialTaken: true,
      currentStop: 100,
      exitState: {
        breakEven: {
          applied: true
        }
      }
    },
    rules = v.policy.strategyPolicies[st],
    end = v.now + rules.maxHoldingMinutes * 60000;
  assert.equal(manager.holdingDue(p, rules, 2, end - 1, v.f), false);
  assert.equal(manager.holdingDue(p, rules, 2, end, v.f), true);
  assert.equal(manager.holdingDue(p, {
    ...rules,
    timeStopEnabled: false
  }, 2, end, v.f), false);
  assert.equal(rules.strictHoldingLimit, true);
});
}
test(`legacy time rules survive but BE still requires confirmed partial`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const manager = new (svc('exit'))({}, {}),
    rules = {
      partialAtR: 1.25,
      partialFraction: .33,
      breakEvenAtR: 1.25,
      timeStopHours: 24
    },
    p = {
      mode: md,
      side: sd,
      entryPrice: 100,
      stopPrice: 98,
      currentStop: 98,
      thesis: {},
      openedAt: new Date(v.now),
      remainingQuantity: 10,
      quantity: 10
    };
  assert.equal(manager.holdingDue(p, rules, 2, v.now + 9 * 3600000, v.f), false);
  assert.equal(manager.timeStopDue(p, rules, .1, v.now + 25 * 3600000, v.f), true);
  assert.equal(svc('stop-improvement').breakEvenEligible(p, 1.25, rules), false, 'legacy snapshots also require a confirmed partial');
  p.partialTaken = true;
  assert.equal(svc('stop-improvement').breakEvenEligible(p, 1.25, rules), true);
  assert.equal(svc('stop-improvement').breakEvenEligible(p, 1.25, {
    ...rules,
    breakEvenAfterPartial: true
  }), true);
});
test('a maximum-age PAPER close not applied cannot announce a closure or acquire a partial milestone',async t=>{
  const now=start+4*hour+1;t.mock.method(Date,'now',()=>now);const x=managed('MEAN_REVERSION');x.p.exitState.lastObservedAt=new Date(now).toISOString();x.manager.durableObservations.set(x.p.id,new Date(now).toISOString());x.manager.trackPosition(x.p,now);let closed=0,attempts=0;
  x.execution.closePaper=async()=>{attempts++;return false;};x.manager.onClosed=async()=>{closed++;};
  await x.manager.onPrice(x.p.symbol,101,now);
  assert.equal(attempts,1,'the time-stop close was actually attempted');assert.equal(closed,0);assert.equal(x.p.status,'OPEN_PROTECTED');assert.equal(x.p.remainingQuantity,10);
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
const old={exitRules:{TREND_PULLBACK:{minScore:61,partialAtR:1.25,timeStopHours:24,maxHoldingHours:0,breakEvenAfterPartial:false}}},before=structuredClone(old);
const merged=service('policy').mergePolicy(old);assert.deepEqual(old,before);assert.equal(service('strategy-policy-update').readiness(merged).ready,false);assert.equal(old.exitRules.TREND_PULLBACK.timeStopHours,24);assert.equal(old.exitRules.TREND_PULLBACK.maxHoldingHours,0);
assert.deepEqual(service('policy-validation').policyIssues(factoryPolicy()),[]);
});
