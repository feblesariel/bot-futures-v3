const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture'),s=service('scalping');
const strategy=()=>new(service('strategies').StrategyEngine)();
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
for(const side of ['LONG','SHORT'])test(`${side}: current HTF context accepts aligned and vetoes opposite structure`,() => {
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
for(const side of ['LONG','SHORT'])test(`${side}: observed correction ordering is mandatory; forged timestamps fail`,() => {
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
for(const side of ['LONG','SHORT'])test(`${side}: current 5m evidence needs no retired 1m certificate and rejects future proof`,() => {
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
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${name}: current volume participation survives recovery but rejects insufficient activity`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal(st === 'MEAN_REVERSION' ? 'BREAKOUT' : st, sd);
  const original = b.f['5m'].volumeRatio;
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).valid, true);
  b.f['5m'].volumeRatio = .001;
  assert.match(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).reason, /PARTICIPATION_INSUFFICIENT/);
  b.f['5m'].volumeRatio = original;
  assert.equal(a.revalidate(b.op, b.regime, b.f, b.policy, b.now).valid, true);
});
for(const side of ['LONG','SHORT'])test(`${side}: current breakout expansion and participation remain mandatory`,() => {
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
for(const side of ['LONG','SHORT'])test(`${side}: frozen genuine RANGE is preserved and invalidated by excessive expansion`,() => {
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
for(const side of ['LONG','SHORT'])test(`${side}: rolling current range cannot replace the frozen thesis or rescue a breached stop`,() => {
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
for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])test(`${mode} ${side}: current strict TIME_STOP has an exact fill-based deadline and no grace`,() => {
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
test(`current 5m evidence needs no retired 1m certificate and rejects future proof`,() => {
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
test(`temporary participation failure preserves identity and resumes after valid recovery`,() => {
  const h = require('./helpers'),
    svc = h.service,
    cur = require('../test-support/current-entry-fixture');
  const st = typeof strategy === 'string' ? strategy : typeof name === 'string' && ['BREAKOUT', 'MEAN_REVERSION', 'TREND_PULLBACK'].includes(name) ? name : 'TREND_PULLBACK',
    sd = typeof side === 'string' ? side : 'LONG',
    md = typeof mode === 'string' ? mode : 'PAPER';
  const v = cur.signal(st, sd),
    a = svc('alpha'),
    q = v.sign;
  const b = cur.signal(st === 'MEAN_REVERSION' ? 'BREAKOUT' : st, sd),
    before = [b.op.id, b.op.stopPrice, b.op.referenceTarget, b.op.validUntil],
    volume = b.f['5m'].volumeRatio,
    key = b.op.symbol + ':' + b.op.strategy;
  b.f['5m'].volumeRatio = .001;
  assert.equal(b.strategies.detectDetailed(b.op.symbol, b.regime, b.f, b.market, b.policy, b.now + 1).opportunities.length, 0);
  assert.ok(b.strategies.alphaPending.has(key));
  b.f['5m'].volumeRatio = volume;
  const o = b.strategies.detectDetailed(b.op.symbol, b.regime, b.f, b.market, b.policy, b.now + 2).opportunities.find(o => o.strategy === b.op.strategy);
  assert.ok(o);
  assert.deepEqual([o.id, o.stopPrice, o.referenceTarget, o.validUntil], before);
});

for(const side of ['LONG','SHORT'])test(`${side}: frozen genuine RANGE is preserved and invalidated by excessive expansion (2)`,() => {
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
