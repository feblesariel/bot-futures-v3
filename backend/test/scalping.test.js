const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const x=require('../test-support/scalping-fixture'),scalp=service('scalping'),micro=service('micro-entry'),alpha=service('alpha'),{mergePolicy,factoryPolicy}=service('policy');
const {PortfolioRiskEngine}=service('portfolio'),Exit=service('exit'),economic=service('live-fees').economicViability;
test(`current policy requires explicit adoption and preserves selected risk profile`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const p = h.currentPolicy(),
    raw = svc('policy').mergePolicy({}),
    saved = JSON.stringify(raw);
  assert.equal(svc('strategy-policy-update').readiness(raw).ready, false);
  assert.equal(svc('strategy-policy-update').readiness(p).ready, true);
  assert.equal(JSON.stringify(raw), saved);
  assert.deepEqual(Object.fromEntries(Object.entries(p.strategyPolicies).map(([k, c]) => [k, c.minScore])), {
    MEAN_REVERSION: 68,
    TREND_PULLBACK: 70,
    BREAKOUT: 70
  });
  for (const k of svc('risk-profiles').controlledFields) assert.equal(p[k], svc('risk-profiles').presets.BALANCED[k]);
});
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: current 5m evidence needs no retired 1m certificate and rejects future proof`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
  v.f.microCandles = [];
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true, 'retired minute cannot be required by the current strategy');
  const bad = structuredClone(v.op);
  bad.setupEvidence.knownAt = v.now + 1;
  assert.equal(a.revalidate(bad, v.regime, v.f, v.policy, v.now).valid, false);
});
test(`current HTF context accepts aligned and vetoes opposite structure`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
  const bad = structuredClone(v.f);
  Object.assign(bad['4h'], {
    ema20: 100 - q * 4,
    ema50: 100,
    ema20Slope: -q
  });
  assert.equal(a.revalidate(v.op, svc('regime').classify(bad), bad, v.policy, v.now).valid, false);
  assert.equal(v.policy.minRiskReward, 1.2);
});
test(`current HTF context accepts aligned and vetoes opposite structure (2)`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
  const bad = structuredClone(v.f);
  Object.assign(bad['4h'], {
    ema20: 100 - q * 4,
    ema50: 100,
    ema20Slope: -q
  });
  assert.equal(a.revalidate(v.op, svc('regime').classify(bad), bad, v.policy, v.now).valid, false);
  assert.equal(v.policy.minRiskReward, 1.2);
});
test(`missing causal evidence or breached geometry cannot authorize entry`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  const bad = structuredClone(v.op);
  delete bad.setupEvidence;
  bad.featuresSnapshot = {};
  assert.equal(a.revalidate(bad, v.regime, v.f, v.policy, v.now).valid, false);
  v.f['5m'].close = v.op.stopPrice - q;
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, false);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test(`observed correction ordering is mandatory; forged timestamps fail`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const e = v.op.setupEvidence;
  assert.ok(e.peakAt < e.extremeAt && e.extremeAt < e.recoveryAt && e.recoveryAt <= e.knownAt);
  assert.ok(e.depth >= e.minimumDepth);
  const bad = structuredClone(v.op);
  bad.setupEvidence.extremeAt = e.peakAt;
  assert.equal(a.revalidate(bad, v.regime, v.f, v.policy, v.now).valid, false);
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, true);
});
for(const change of ['future','open','stale','doji'])test(`micro rejects ${change} certificates without historical price substitution`,()=>{
 const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1);f.microCandles=f.microCandles.slice(-1);
 if(change==='future')c.closeTime=x.now+60000;if(change==='open')c.closed=false;if(change==='stale')c.receivedAt=x.now-91000;
 if(change==='doji')c.close=c.open+.000001;if(change==='thin')c.volume=.01;
 assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
test('directional HIGH_VOL is eligible; MR HIGH_VOL and dangerous expansion are rejected',()=>{
 const {f,p}=x.opportunity();f['5m'].relativeAtrPercentile=95;const r=service('regime').classify(f,p),s=new(service('selector'))().select({regime:r,features:f,policy:p});
 assert.equal(s.find(r=>r.strategy==='TREND_PULLBACK').eligible,true);assert.equal(s.find(r=>r.strategy==='MEAN_REVERSION').eligible,false);
});
test(`current breakout expansion and participation remain mandatory`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('BREAKOUT', sd);
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  b.f['5m'].atrExpansionRatio = 1.049;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /BREAKOUT_EXPANSION_LOST/);
  b.f['5m'].atrExpansionRatio = 1.3;
  b.f['5m'].volumeRatio = .001;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /PARTICIPATION_INSUFFICIENT/);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test(`confirmed intervening obstacle vetoes the frozen target without extending it`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  v.f['5mClosed'].structuralReferences = [{
    side: q > 0 ? 'RESISTANCE' : 'SUPPORT',
    price: v.op.entryReference + q * .01,
    knownAt: v.now - 1
  }];
  assert.match(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).reason, /STRUCTURAL_TARGET_OBSTRUCTED/);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test(`current cost-inclusive floor rejects a tiny plan without moving its stop or target`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const op = {
    ...v.op,
    entryReference: 100,
    stopPrice: 100 - q * .01,
    referenceTarget: 100 + q * .025,
    targetCandidates: [100 + q * .025],
    exitTargetConstraint: {
      price: 100 + q * .025,
      knownAt: 0,
      observedAt: v.now
    },
    spreadPct: .02
  };
  const before = [op.stopPrice, op.referenceTarget];
  for (const mode of ['PAPER', 'LIVE']) {
    const r = svc('live-fees').economicViability(op, v.policy, {
      mode,
      quantity: 10,
      now: v.now
    });
    assert.equal(r.accepted, false);
    assert.ok(/^ECONOMIC_|NET_RISK/.test(r.reason));
  }
  assert.deepEqual([op.stopPrice, op.referenceTarget], before);
});
test('tiny nominal targets fail costs; PAPER/LIVE both evaluate the complete exit plan',()=>{
 const p=x.policy(),op={strategy:'BREAKOUT',direction:'LONG',entryReference:100,stopPrice:99.9,targetCandidates:[100.2],spreadPct:.02,quoteVolume:1e8,volatility:1};
 for(const mode of ['PAPER','LIVE'])assert.equal(economic(op,p,{mode,quantity:10}).accepted,false);
});
test('BCH risk quantity uses automatic leverage without the former margin quota',()=>{
 const p=x.policy(),portfolio=x.portfolio(),risk=new PortfolioRiskEngine(),op={symbol:'AUSDT',strategy:'MEAN_REVERSION',direction:'SHORT',entryReference:276.33,invalidationPrice:277.49,stopPrice:277.49,referenceTarget:275.054,targetCandidates:[275.054],expectedRR:1.1,score:80,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=risk.plan(op,p,portfolio,[],new Map(),x.exchange,x.now);assert.equal(r.accepted,true,r.reason);
 assert.equal(r.leverage,2);assert.ok(r.margin>90);assert.ok(r.margin<=portfolio.freeCapital);assert.ok(r.riskUsd<=3);
 assert.ok(r.sizing.marginAllocation.projectedMargin+r.sizing.marginAllocation.technicalBuffer<=portfolio.freeCapital);
});
for(const score of [60,62,75,85,95])test(`quality score ${score}: bounded risk and no artificially required margin`,()=>{
 const p=x.policy(),portfolio=x.portfolio(),op={symbol:'AUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:99,invalidationPrice:99,expectedRR:2,score,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=new PortfolioRiskEngine().plan(op,p,portfolio,[],new Map(),x.exchange,x.now);
 if(score<p.strategyPolicies.TREND_PULLBACK.minScore)assert.equal(r.accepted,false);else{assert.equal(r.accepted,true,r.reason);assert.ok(r.riskUsd<=3);assert.ok(r.margin<=portfolio.freeCapital);assert.ok(r.leverage<=5);}
});
for(const count of [1,2,3,4])test(`portfolio ${count} prior positions preserves position, direction and correlation budgets`,()=>{
 const p=x.policy(),port=x.portfolio(),positions=Array.from({length:count},(_,i)=>({id:i,symbol:'P'+i,managedByBot:true,strategy:'BREAKOUT',side:i%2?'SHORT':'LONG',entryPrice:100,stopPrice:99,remainingQuantity:.5,initialRiskUsd:.5}));
 Object.assign(port,{usedMargin:count*40,freeCapital:300-count*40,openRisk:count*.5,longRisk:Math.ceil(count/2)*.5,shortRisk:Math.floor(count/2)*.5,strategyRisk:{BREAKOUT:count*.5}});
 const op={symbol:'AUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,invalidationPrice:99,stopPrice:99,expectedRR:2,score:75,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=new PortfolioRiskEngine().plan(op,p,port,positions,new Map(),x.exchange,x.now);
 if(count===4)assert.equal(r.reason,'REJECTED_MAX_POSITIONS');else if(r.accepted){assert.ok(r.margin<=service('automatic-margin').availableCapital(port));assert.ok(r.riskUsd+port.openRisk<=9);}
});
test(`current strict TIME_STOP has an exact fill-based deadline and no grace`,() => {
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
test(`invalid profit-plan edits reject atomically`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const p = h.currentPolicy(),
    before = JSON.stringify(p);
  for (const patch of [{
    targetR: .1
  }, {
    partialFraction: 1
  }, {
    remainingFraction: .99
  }, {
    maxHoldingMinutes: -1
  }]) assert.throws(() => svc('strategy-policy-update').updatedPolicy(p, {
    strategyPolicies: {
      TREND_PULLBACK: patch
    }
  }), {
    code: 'INVALID_POLICY'
  });
  assert.equal(JSON.stringify(p), before);
});
test(`high-volatility classification does not bypass opposite HTF structure`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  v.f['1h'].atrPercentile = 95;
  const r = svc('regime').classify(v.f);
  assert.equal(r.volatility, 'HIGH_VOLATILITY');
  assert.equal(r.name, v.regime.name);
  assert.equal(a.revalidate(v.op, r, v.f, v.policy, v.now).valid, true);
  v.f['4h'].ema20 = v.f['4h'].ema50;
  assert.equal(a.revalidate(v.op, svc('regime').classify(v.f), v.f, v.policy, v.now).valid, false);
});

test('Learning separates the new model in a bounded scalar PK read; accounting keeps older financial results',async()=>{
 const queries=[],old={id:1,strategy:'BREAKOUT',closedAt:new Date(x.now-1000),strategyModel:undefined,thesis:{},netPnl:-2,realizedR:-1},recent={...old,id:2,strategyModel:scalp.MODEL,strategyContract:service('algorithm-contract').operatingStrategyContract};
 resetModels({Position:{max:async()=>2,findAll:async q=>{queries.push(q);return[old,recent];}}});
 const learning=new(service('learning'))(),p={...x.policy(),mode:'LIVE',settlementAsset:'USDT'};
 assert.equal((await learning.closedTrades(p)).length,2,'financial history is never filtered by strategy design');
 assert.equal((await learning.closedTrades(p,{strategyCohort:true},['strategy','closedAt'])).length,1);
 const q=queries.at(-1);assert.equal(q.order,undefined);assert.deepEqual(q.where.id[require('sequelize').Op.between],[1,2]);assert.equal(q.limit,2000);assert.equal(q.where[require('sequelize').Op.and],undefined);
 assert.ok(q.attributes.some(a=>Array.isArray(a)&&a[1]==='strategyModel'));assert.ok(!q.attributes.includes('policySnapshot'));
});
test('a delayed historical CLOSED candle cannot become fresh by receiving it now',()=>{
 const {op,f,p}=x.opportunity(),c=f.microCandles.at(-1);Object.assign(c,{openTime:x.now-180000,closeTime:x.now-120000,receivedAt:x.now});
 assert.equal(micro.advance(op,f,p,x.now).ready,false);
});
test(`future source timestamps reject without altering frozen geometry`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  v.f['5m'].lastUpdated = v.now + 1;
  v.f.microCandles = [{
    closed: true,
    close: 999,
    receivedAt: v.now
  }];
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).valid, false);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test('restart retains compact local thesis, discards micro trigger and preserves original TTL',()=>{
 const {op,f,p,regime}=x.opportunity();op.microEntry=micro.advance(op,f,p,x.now);
 const record={id:4,symbol:op.symbol,strategy:op.strategy,direction:op.direction,regime:op.regime,features:{...op.featuresSnapshot,setupTrace:op.setupTrace,microEntry:op.microEntry},decisionHistory:{activeInstance:op.id},detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),entryReference:op.entryReference,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,invalidationPrice:op.invalidationPrice};
 const restored=micro.restore(record,x.now);assert.deepEqual(restored.localSetup,op.localSetup);assert.equal(restored.validUntil,op.validUntil);assert.equal(micro.advance(restored,f,p,x.now).ready,false);assert.equal(alpha.revalidate(restored,regime,f,p,x.now).valid,false);
});
test(`frozen genuine RANGE is preserved and invalidated by excessive expansion`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('MEAN_REVERSION', sd);
  assert.equal(b.op.regime, 'RANGE');
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).valid, true);
  const frozenRange = structuredClone(b.op.setupEvidence.range);
  b.f['5m'].atrExpansionRatio = 1.6;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /RANGE_INVALIDATED/);
  assert.deepEqual(b.op.setupEvidence.range, frozenRange);
});
test(`causal RSI recovery requires actual configured trail and remains revalidatable`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('MEAN_REVERSION', sd),
    e = b.op.meanReversionEvidence;
  assert.ok(e.actualPullback >= e.requiredTrail);
  assert.ok(e.enteredAt <= e.signalAt);
  const before = structuredClone(b.op.setupEvidence.range);
  b.f['5m'].rsi = sd === 'LONG' ? e.extremeRsi - 1 : e.extremeRsi + 1;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /RSI_RECOVERY_LOST/);
  assert.deepEqual(b.op.setupEvidence.range, before);
});
test(`current Watch residence cannot be preempted by ranking`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const Scanner = svc('scanner'),
    scan = new Scanner(),
    rows = Array.from({
      length: 26
    }, (_, i) => ({
      symbol: 'S' + i,
      eligible: true,
      watchPriorityScore: 100 - i
    })),
    held = new Map([['S25', v.now]]);
  assert.ok(scan.choose(rows, held, 25, 600000, v.now + 1).some(r => r.symbol === 'S25'));
  assert.ok(!scan.choose(rows, held, 25, 600000, v.now + 600001).some(r => r.symbol === 'S25'));
});

function exits(mode,rules){
 const changes=[],closes=[],p=row({id:1,mode,symbol:'TESTUSDT',managedByBot:true,status:'OPEN_PROTECTED',strategy:'TREND_PULLBACK',side:'LONG',entryPrice:100,stopPrice:99,currentStop:99,targetPrice:102,quantity:3,remainingQuantity:3,highestPrice:100,lowestPrice:100,entryFee:.18,openedAt:new Date(x.now),thesis:{entryFilledAt:new Date(x.now).toISOString(),opportunity:{localSetup:{invalidationLevel:99.5},spreadPct:.01}},policySnapshot:{strategyPolicies:{TREND_PULLBACK:rules}},exitState:{stopUpdates:[]},fundingState:{},exchangeSnapshot:{tick:'.0001'}});
 const close=async(_p,price,reason,fraction=1)=>{closes.push({price,reason,fraction});if(fraction===1)p.status='CLOSED';else{p.partialTaken=true;p.remainingQuantity*=1-fraction;}return p;};
 const execution={paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}}),closePaper:close,closeLive:async(_p,reason)=>close(p,null,reason),closeLiveFraction:async(_p,fraction,reason)=>close(p,null,reason,fraction),replaceLiveStop:async(_p,next,reason)=>{
  const v=service('stop-improvement').validateStopImprovement(p,next,{markPrice:e.marks.get(p.symbol)?.price,tick:'.0001'});if(!v.accepted)return false;p.currentStop=v.next;p.exitState.stopUpdates.push({reason,price:v.next});changes.push(reason);return true;}};
 resetModels({Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>p.status==='CLOSED'?[]:[p],findByPk:async()=>p},Order:{update:async()=>changes.push('PAPER_STOP')},sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})}});
 const e=new Exit(execution,{add:async()=>{}});e.trackPosition(p,x.now);
 // Date.now is injected by these tests; native new Date() uses the host clock.
 // Align only the fixture's confirmed timestamp, keeping the real stop writer.
 const paperStop=e.updatePaperStop.bind(e);e.updatePaperStop=async(...args)=>{const changed=await paperStop(...args);if(changed)p.exitState.stopUpdates.at(-1).at=new Date(Date.now()).toISOString();return changed;};
 const tick=async(price,at)=>{const f=x.frames('TREND_PULLBACK','LONG',at);f['5m'].atr=.4;f['5m'].close=price;e.marks.set(p.symbol,{price,eventTime:at,receivedAt:at});await e.onPrice(p.symbol,price,at,f);};
 return {e,p,changes,closes,tick,execution};
}
for(const mode of ['PAPER','LIVE'])for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${mode} ${name}: current strict TIME_STOP has an exact fill-based deadline and no grace`,() => {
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
for(const mode of ['PAPER','LIVE'])test(`${mode}: current partial and confirmed BE preserve remaining native protection`,async () => {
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
for(const mode of ['PAPER','LIVE'])test(`${mode}: current partial and confirmed BE preserve remaining native protection (2)`,async () => {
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

test(`rolling current range cannot replace the frozen thesis or rescue a breached stop`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('BREAKOUT', sd);
  const before = [b.op.id, b.op.stopPrice, b.op.referenceTarget, b.op.validUntil];
  b.f['15m'].closedRange = {
    high: 999,
    low: 1,
    knownAt: b.now
  };
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).valid, true);
  assert.deepEqual([b.op.id, b.op.stopPrice, b.op.referenceTarget, b.op.validUntil], before);
  b.f['5m'].close = b.op.stopPrice;
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).valid, false);
});
test(`expired opportunity cannot revalidate or restore`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  assert.equal(a.revalidate(v.op, v.regime, v.f, v.policy, v.op.validUntil).valid, false);
  assert.equal(a.restore({
    status: 'EXPIRED',
    features: v.op.featuresSnapshot
  }, v.now), null);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test(`causal RSI recovery requires actual configured trail and remains revalidatable (2)`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('MEAN_REVERSION', sd),
    e = b.op.meanReversionEvidence;
  assert.ok(e.actualPullback >= e.requiredTrail);
  assert.ok(e.enteredAt <= e.signalAt);
  const before = structuredClone(b.op.setupEvidence.range);
  b.f['5m'].rsi = sd === 'LONG' ? e.extremeRsi - 1 : e.extremeRsi + 1;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /RSI_RECOVERY_LOST/);
  assert.deepEqual(b.op.setupEvidence.range, before);
});
test('a recovered position cannot be called no-continuation from unobserved downtime MFE',() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const f = svc('trade-analytics').observeExcursion;
  const at = v.now,
    p = {
      price: 101,
      entry: 100,
      stop: 98,
      openedAt: at,
      at: at - 1
    };
  const e = f(null, p);
  assert.equal(e?.maxMfeR || 0, 0);
  const first = f(null, {
    ...p,
    at: at + 1000
  });
  const saved = JSON.parse(JSON.stringify(first)),
    next = f(saved, {
      ...p,
      price: 102,
      at: at + 2000
    });
  assert.equal(next.maxMfeR, 1);
  assert.equal(next.timings.timeTo1R, 2);
});
test('a market observation gap disables MFE-based early exit without removing native protection',async t=>{
 let at=x.now+10000;t.mock.method(Date,'now',()=>at);const f=exits('LIVE',x.policy().strategyPolicies.TREND_PULLBACK);await f.tick(99.9,at);
 at=x.now+13*60000;await f.tick(99.9,at);assert.equal(f.closes.length,0);assert.equal(f.p.currentStop,99);assert.equal(f.p.status,'OPEN_PROTECTED');
 assert.equal(f.e.observedPositions.get(f.p.id).continuationCoverageLost,true);
});
test(`causal RSI recovery requires actual configured trail and remains revalidatable (3)`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal('MEAN_REVERSION', sd),
    e = b.op.meanReversionEvidence;
  assert.ok(e.actualPullback >= e.requiredTrail);
  assert.ok(e.enteredAt <= e.signalAt);
  const before = structuredClone(b.op.setupEvidence.range);
  b.f['5m'].rsi = sd === 'LONG' ? e.extremeRsi - 1 : e.extremeRsi + 1;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /RSI_RECOVERY_LOST/);
  assert.deepEqual(b.op.setupEvidence.range, before);
});
test(`structural evidence and stale-market veto preserve causality`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const bars = Array.from({
    length: 80
  }, (_, i) => ({
    openTime: v.now - (80 - i) * 300000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1
  }));
  const refs = svc('structural-references');
  assert.deepEqual(refs.extract(bars.filter((_, i) => i !== 76), 1, v.now, 300000), []);
  assert.ok(a.revalidate(v.op, v.regime, {
    ...v.f,
    '5m': {
      ...v.f['5m'],
      lastUpdated: v.now - 60001
    }
  }, v.policy, v.now).valid === false);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: trailing cadence and quantization preserve monotone protection`,() => {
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
    pos = {
      id: 1,
      side: 'LONG',
      currentStop: 100,
      exitState: {
        stopUpdates: [{
          at: new Date(v.now).toISOString(),
          price: 100
        }]
      },
      exchangeSnapshot: {
        tick: '.01'
      }
    },
    f = {
      '5m': {
        atr: 1,
        close: 102,
        lastUpdated: v.now + 1000
      }
    };
  assert.equal(manager.trailingPrice(pos, {
    trailingTimeframe: '5m',
    trailingAtr: 1
  }, 102, 100, 2, f, v.now + 1000), 100);
});
test(`failed improvement cannot consume a successful stop milestone`,() => {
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
      id: 1,
      side: 'LONG',
      currentStop: 100,
      exitState: {},
      exchangeSnapshot: {
        tick: '.01'
      }
    },
    f = {
      '5m': {
        atr: 1,
        close: 102,
        lastUpdated: v.now + 1000
      }
    };
  manager.observedPositions.set(1, {
    trailingAttemptAt: v.now
  });
  assert.equal(manager.trailingPrice(p, {
    trailingTimeframe: '5m',
    trailingAtr: 1
  }, 102, 100, 2, f, v.now + 1000), 100);
  assert.equal(p.currentStop, 100);
});
for(const side of ['LONG','SHORT'])test(`${side}: terminal evidence is immutable across persistence and presentation`,async () => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const op = {
      ...v.op,
      dbId: 7
    },
    runtime = Object.create(svc('engine').prototype),
    r = runtime.entryEconomics({
      ...op,
      referenceTarget: op.entryReference + q * .01,
      targetCandidates: [op.entryReference + q * .01]
    }, v.policy, {
      mode: md,
      quantity: 3,
      now: v.now
    });
  assert.equal(r.accepted, false);
  const e = svc('decision-observability').netEconomicsRejection(op, r.evidence, r.reason, 'FINAL_REVALIDATION');
  assert.equal(e.stage, 'FINAL_REVALIDATION');
  assert.equal(e.quantity, 3);
  assert.equal(e.projectedFillAtRejection, r.evidence.projectedFill);
  assert.equal(e.opportunityId, 7);
});
test(`stop-noise constraints reject without moving the structural stop`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const before = [v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil];
  v.f['5m'].close = v.op.stopPrice + q * .01 * v.f['5m'].atr;
  assert.match(a.revalidate(v.op, v.regime, v.f, v.policy, v.now).reason, /FROZEN_STOP_NOISE_INSUFFICIENT/);
  assert.deepEqual([v.op.id, v.op.stopPrice, v.op.referenceTarget, v.op.validUntil], before);
});
test('legacy terminal detail selects latest pre-terminal failure and excludes future or other instances',()=>{
 const v=service('decision-view'),op={id:7,status:'INVALIDATED',strategy:'TREND_PULLBACK',features:{viabilityEvidence:{at:10,rewardRisk:{grossRR:2}}},decisionHistory:{activeInstance:'a',terminal:{at:new Date(100).toISOString(),reason:'Confirmación perdida: SCALP_GEOMETRY_INVALID'},lifecycle:[
  {instance:'a',type:'CONFIRMATION_RESET',at:new Date(80).toISOString(),evidence:{viabilityEvidence:{at:80,rewardRisk:{grossRR:1.2}}}},
  {instance:'a',type:'OPPORTUNITY_INVALIDATED',at:new Date(100).toISOString(),evidence:{viabilityEvidence:{at:10,rewardRisk:{grossRR:2}}}},
  {instance:'b',at:new Date(90).toISOString(),evidence:{viabilityEvidence:{at:90,rewardRisk:{grossRR:99}}}},
  {instance:'a',at:new Date(101).toISOString(),evidence:{viabilityEvidence:{at:101,rewardRisk:{grossRR:99}}}},
 ]}};
 assert.equal(v.detail(op).technical.viabilityEvidence.rewardRisk.grossRR,1.2);assert.equal(v.detail(op).technical.viabilityEvidenceSource,'REJECTION_OBSERVATION');assert.equal(v.summary(op).humanReason,'R:R bruto insuficiente o invalidación atravesada');
 assert.equal(op.features.viabilityEvidence.rewardRisk.grossRR,2);
 const incomplete=structuredClone(op);incomplete.decisionHistory.lifecycle=incomplete.decisionHistory.lifecycle.filter(e=>e.type!=='CONFIRMATION_RESET');
 assert.equal(v.detail(incomplete).technical.viabilityEvidenceSource,'LAST_AVAILABLE_SNAPSHOT');assert.ok(v.detail(incomplete).missingEvidence.some(s=>s.includes('valores exactos')));
});
