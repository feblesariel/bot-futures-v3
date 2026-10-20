const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const fixture=require('./fixtures/intraday-5m'),setup=service('intraday-setup'),scalp=service('scalping');
const at=Date.UTC(2026,9,20,12),market={settlementAsset:'USDT',spreadPct:.01,quoteVolume:1e9,liquidityProxy:1e9};
const exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},{filterType:'MIN_NOTIONAL',notional:5}],brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
const policy=()=>currentPolicy({...service('risk-profiles').presets.AGGRESSIVE,allocatedCapital:300});
function scenario(strategy,side){
  const p=policy();for(const [name,c]of Object.entries(p.strategyPolicies))c.enabled=name===strategy;
  const engine=new(service('strategies').StrategyEngine)(),f=fixture.features(at,strategy,side,true);
  const tick=(now,delta=0)=>{fixture.update(f,now,delta);return engine.detectDetailed('TESTUSDT',scalp.classify(f),f,{...market,filters:exchange.filters},p,now);};
  if(strategy==='MEAN_REVERSION'){
    tick(at);f['5m'].rsi=side==='LONG'?25:75;tick(at+1);
    f['5m'].rsi=side==='LONG'?20:80;tick(at+2);f['5m'].rsi=side==='LONG'?28:72;
  }else assert.equal(tick(at).opportunities.length,0,'first quote cannot confirm itself');
  return {p,engine,f,tick};
}
for(const strategy of Object.keys(scalp.overrides))for(const side of ['LONG','SHORT'])test(`${strategy} ${side}: 5m setup, one causal confirmation, unchanged Score70, weighted costs, Risk and PAPER fill`,async()=>{
  const x=scenario(strategy,side),sign=side==='LONG'?1:-1,result=x.tick(at+3001,strategy==='MEAN_REVERSION'?0:sign*.01),op=result.opportunities[0];
  assert.ok(op,JSON.stringify(result.outcomes));assert.equal(op.direction,side);assert.equal(op.localSetup.entryTimeframe,'5m');
  assert.equal(op.featuresSnapshot.volatilityRegime,'HIGH_VOLATILITY');assert.equal(x.f.microCandles,undefined);
  if(strategy!=='MEAN_REVERSION')assert.ok(op.localSetup.confirmation.confirmationAt>(op.localSetup.confirmation.recoveryAt??op.localSetup.confirmation.breakAt));
  const again=x.tick(at+4000).opportunities[0];assert.equal(again.id,op.id);assert.equal(again.stopPrice,op.stopPrice);assert.equal(again.referenceTarget,op.referenceTarget);assert.equal(again.validUntil,op.validUntil);
  const valid=x.engine.revalidateOpportunity(again,scalp.classify(x.f),x.f,x.p,at+4000);assert.equal(valid.valid,true,valid.reason);
  const scored=service('scoring').score(valid.opportunity);assert.ok(scored.score>=70,scored.score);
  const risk=new(service('portfolio').PortfolioRiskEngine)(),port={capital:300,riskBasis:300,botEquity:300,accountEquity:300,freeCapital:300,usedMargin:0,ownPositionCount:0,availableRisk:9,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},state:'NORMAL',multiplier:1,externalExposure:{count:0}};
  let paperPlan;
  for(const mode of ['PAPER','LIVE']){
    const plan=risk.plan(scored,x.p,port,[],new Map(),{...exchange,mode},at+4000);assert.equal(plan.accepted,true,plan.reason);assert.ok(plan.riskUsd<=3);
    const admission=risk.prepareAdmissionPlan(scored,plan,x.p,port,[],new Map(),{...exchange,mode},at+4000);assert.equal(admission.accepted,true,admission.reason);
    const e=service('live-fees').economicViability(scored,x.p,{mode,quantity:admission.quantity,exchange,now:at+4000});assert.equal(e.accepted,true,e.reason);
    assert.equal(e.evidence.exitPlan.legs.length,2);assert.equal(e.evidence.admissionCriterion.kind,'WEIGHTED_EXIT_PLAN_POSITIVE_NET');
    if(mode==='PAPER')paperPlan=admission;
  }
  // Exercise the real PAPER commit and protective records with in-memory DB
  // replacements. There is no Binance transport or production persistence.
  const position=row({id:1,symbol:op.symbol,mode:'PAPER',managedByBot:true,status:'PENDING_ENTRY',side,strategy,exchangeSnapshot:exchange,thesis:{}});
  const intent=row({id:1,clientOrderId:'isolated',status:'SUBMITTING'}),orders=[],fills=[];
  resetModels({Configuration:{findOne:async()=>row({mode:'PAPER',state:'RUNNING'})},Position:{findByPk:async()=>position},Order:{findOne:async()=>intent,create:async v=>{orders.push(v);return row({id:orders.length,...v});}},Fill:{create:async v=>fills.push(v)}});
  const execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);execution.paperTransaction=fn=>fn({LOCK:{UPDATE:'UPDATE'}});
  await execution.commitPaperFill(position,scored,paperPlan,x.p,intent,{quantity:paperPlan.quantity},()=>{});
  assert.equal(fills.length,1);assert.equal(position.status,'OPEN_PROTECTED');assert.ok(orders.some(o=>o.kind==='SL'));assert.ok(orders.some(o=>o.kind==='TP'));
  assert.ok(Math.abs(position.targetPrice-position.entryPrice)>0);assert.equal(position.remainingQuantity,position.quantity);
});
test('5m structure excludes forming/future bars and missing intervals; RSI still uses the forming bar once',()=>{
  const rows=fixture.closed(at),known=setup.summary(rows,1,at,300000);
  assert.deepEqual(setup.summary([...rows,{openTime:at,high:1000,low:1,close:999},{openTime:at+300000,high:2000,low:1,close:1000}],1,at+60000,300000),known);
  assert.equal(setup.summary(rows.slice(1),1,at,300000),null);
  assert.equal(setup.summary(rows,1,at+300000,300000),null,'old but contiguous history is not current structure');
  const gap=rows.map(c=>({...c}));gap[7].openTime++;assert.equal(setup.summary(gap,1,at,300000),null);
  const history=Array.from({length:104},(_,i)=>({...rows[i%16],openTime:at-(120-i)*300000})),all=[...history,...rows,{openTime:at,open:100,high:101,low:99,close:100.2,volume:700}];
  const calculate=service('features').calculate,before=calculate(all,{now:at+60000,durationMs:300000});
  all.at(-1).close=100.5;const after=calculate(all,{now:at+60000,durationMs:300000});assert.notEqual(before.rsi,after.rsi);assert.deepEqual(before.local,after.local);
});
test('local RANGE works inside macro trend; dangerous local expansion and corroborated opposition remain blocked',()=>{
  const f=fixture.features(at),r=scalp.classify(f);assert.equal(r.rangeContext.valid,true);
  Object.assign(f['1h'],{ema20:101,ema50:100,ema20Slope:.1});assert.equal(scalp.classify(f).rangeContext.valid,true);
  Object.assign(f['5m'],{atrExpansionRatio:1.6,directionalEfficiency:.7});assert.equal(scalp.classify(f).rangeContext.valid,false);
  Object.assign(f['1h'],{ema20:98,ema50:100,ema20Slope:-.3,directionalEfficiency:.5});assert.equal(scalp.context(f,policy(),'LONG').valid,false);
  assert.equal(scalp.context(f,policy(),'SHORT').valid,true);
});
test('breakout can start from RANGE and retest is an alternative; no new ATR expansion or trend required',()=>{
  const x=scenario('BREAKOUT','LONG');x.f['5m'].ema20=x.f['5m'].ema50=100;x.f['5m'].ema20Slope=0;
  x.tick(at+1000,-.3);assert.equal(x.engine.intradayObservations.get('TESTUSDT:BREAKOUT').retest,true);
  const result=x.tick(at+4000,.35),op=result.opportunities[0];assert.ok(op,JSON.stringify(result.outcomes));assert.equal(op.breakoutEvidence.mode,'RETEST');
});
test('no duplicate observations, stale/future quotes, weak corrections, overextended breakouts or lost structure authorize ENTRY',()=>{
  for(const strategy of ['TREND_PULLBACK','BREAKOUT']){
    const x=scenario(strategy,'LONG');assert.equal(x.tick(at).opportunities.length,0);
    x.f['5m'].lastUpdated=at+6000;assert.equal(scalp.createSignal(x.engine,'TESTUSDT',{strategy,direction:'LONG'},scalp.classify(x.f),x.f,market,x.p,at+3000).reason,'FEATURES_INCOMPLETE');
    x.f['5m'].lastUpdated=at-60001;assert.equal(scalp.createSignal(x.engine,'TESTUSDT',{strategy,direction:'LONG'},scalp.classify(x.f),x.f,market,x.p,at).reason,'FEATURES_INCOMPLETE');
    x.engine.suspend('TESTUSDT',at+2);assert.equal(x.engine.intradayObservations.size,0);
  }
  const x=scenario('TREND_PULLBACK','LONG');x.f['5m'].local.pullbackLong.extreme=100.9;x.f['5m'].low=100.9;
  assert.equal(x.tick(at+4000).opportunities.length,0);
  const y=scenario('BREAKOUT','LONG');assert.equal(y.tick(at+4000,2).opportunities.length,0);
});
test('explicit 5m adoption changes units/defaults without mutating old policies, Risk or historical exits',()=>{
  const old=policy();for(const c of Object.values(old.strategyPolicies))delete c.setupTimeframe;
  old.strategyPolicies.TREND_PULLBACK.stopAtrBuffer=.45;old.strategyPolicies.BREAKOUT.maxExtensionAtr=1.8;
  const before=structuredClone(old),adopt=service('strategy-policy-update');assert.equal(adopt.readiness(old).ready,false);
  assert.equal(adopt.readiness(service('policy').mergePolicy(old)).ready,false,'a read cannot supply adoption metadata');
  const next=adopt.updatedPolicy(old);assert.equal(adopt.readiness(next).ready,true);assert.deepEqual(old,before);
  assert.equal(next.strategyPolicies.TREND_PULLBACK.stopAtrBuffer,.25);assert.equal(next.strategyPolicies.BREAKOUT.maxExtensionAtr,1);
  for(const key of ['allocatedCapital','maxRiskPerTradePct','maxTotalOpenRiskPct','maxLeverage','maxOpenPositions','marginReservePct','positionMarginTargetPct'])assert.equal(next[key],old[key]);
  assert.deepEqual(service('strategy-profit-plan').matches(next),true);
});
test('price drift waits on the same frozen episode and TTL; broken original recovery is terminal',()=>{
  const x=scenario('TREND_PULLBACK','LONG'),op=x.tick(at+3001,.01).opportunities[0],identity=service('opportunity-lifecycle').episodeStructure(op);
  const drift=x.tick(at+4000,.8);assert.equal(drift.opportunities.length,0);assert.equal(drift.outcomes.find(o=>o.strategy===op.strategy).status,'WATCHING');
  assert.equal(x.engine.alphaPending.get('TESTUSDT:TREND_PULLBACK').raw.id,op.id);
  assert.equal(service('opportunity-lifecycle').transientRejection('INTRADAY_ENTRY_PRICE_OUTSIDE_WINDOW',op),true);
  const returned=x.tick(at+5000,-.8).opportunities[0];assert.equal(returned.id,op.id);assert.equal(returned.validUntil,op.validUntil);assert.equal(returned.stopPrice,op.stopPrice);assert.equal(returned.referenceTarget,op.referenceTarget);
  assert.deepEqual(service('opportunity-lifecycle').episodeStructure(returned),identity);
  x.f['5m'].close=op.localSetup.confirmation.extreme;
  const rejected=x.tick(at+6000);assert.equal(rejected.opportunities.length,0);assert.ok(rejected.outcomes.find(o=>o.strategy===op.strategy).reason.includes('SCALP_RECOVERY_INVALIDATED'));
  assert.equal(x.engine.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
});
test('a delayed computation cannot turn a too-early breakout quote into three seconds of acceptance',()=>{
  const x=scenario('BREAKOUT','LONG');fixture.update(x.f,at+1,.01);
  const result=x.engine.detectDetailed('TESTUSDT',scalp.classify(x.f),x.f,market,x.p,at+6000);
  assert.equal(result.opportunities.length,0);assert.equal(result.outcomes.find(o=>o.strategy==='BREAKOUT').reason,'BREAKOUT_WAIT_ACCEPTANCE');
});
test('breakout never substitutes the far compression edge for a missing local invalidation; an observed retest can supply it',()=>{
  const x=scenario('BREAKOUT','LONG'),state=x.engine.intradayObservations.get('TESTUSDT:BREAKOUT');state.anchor=null;
  const wait=x.tick(at+3001,.01);assert.equal(wait.opportunities.length,0);assert.equal(wait.outcomes.find(o=>o.strategy==='BREAKOUT').reason,'BREAKOUT_LOCAL_INVALIDATION_NOT_OBSERVED');
  assert.equal(x.tick(at+4000,-.46).opportunities.length,0);
  const result=x.tick(at+6000,.45),op=result.opportunities[0];assert.ok(op,JSON.stringify(result.outcomes));
  assert.equal(op.breakoutEvidence.mode,'RETEST');assert.ok(Math.abs(op.breakoutEvidence.anchor-100.45)<1e-9);
  assert.ok(op.stopPrice>state.rangeLow,'stop is behind the actual retest, not the entire box');
});
test('closed edge reference is local and cannot be the last candle on the opposite side of the box',()=>{
  const f=fixture.features(at,'BREAKOUT','LONG'),s=f['5m'].local;
  assert.ok(s.upperAnchor>s.rangeLow);assert.notEqual(s.upperAnchor,s.lastBar.low);
  assert.ok(s.rangeHigh-s.upperAnchor<=setup.rules.maxAnchorDistanceAtr*f['5m'].atr);
});
test('final revalidation rejects missing or future confirmation proof, without new certificates or order transports',()=>{
  for(const strategy of Object.keys(scalp.overrides)){
    const x=scenario(strategy,'LONG'),op=x.tick(at+3001,strategy==='MEAN_REVERSION'?0:.01).opportunities[0];assert.ok(op);
    for(const confirmation of [null,{...op.localSetup.confirmation,confirmationAt:at+60000}]){
      const invalid={...op,localSetup:{...op.localSetup,confirmation}};
      const result=x.engine.revalidateOpportunity(invalid,scalp.classify(x.f),x.f,x.p,at+4000);assert.equal(result.valid,false);assert.ok(result.reason.includes('SETUP_CONFIRMATION_INVALID'));
    }
  }
});
test('restart restores frozen levels but not entry authorization; TTL, fresh price and current thesis are rechecked',()=>{
  const x=scenario('BREAKOUT','LONG'),op=x.tick(at+3001,.01).opportunities[0],alpha=service('alpha');
  const record={id:7,symbol:op.symbol,strategy:op.strategy,direction:op.direction,regime:op.regime,regimeConfidence:op.regimeConfidence,
    features:op.featuresSnapshot,entryReference:op.entryReference,stopPrice:op.stopPrice,invalidationPrice:op.stopPrice,targetPrice:op.referenceTarget,
    detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),decisionHistory:{activeInstance:op.id}};
  const restored=alpha.restore(record,at+4000);assert.ok(restored);assert.equal(restored.confirmation.confirmationAt,null);
  assert.equal(x.engine.revalidateOpportunity(restored,scalp.classify(x.f),x.f,x.p,at+4000).valid,false);
  assert.equal(alpha.restore(record,op.validUntil),null);
  const engine=new(service('strategies').StrategyEngine)();engine.alphaPending=new Map([['TESTUSDT:BREAKOUT',{raw:restored}]]);
  fixture.update(x.f,at+5000);
  const again=engine.detect('TESTUSDT',scalp.classify(x.f),x.f,market,x.p,at+5000)[0];assert.ok(again);
  assert.equal(again.id,op.id);assert.equal(again.timestamp,op.timestamp);assert.equal(again.stopPrice,op.stopPrice);assert.equal(again.referenceTarget,op.referenceTarget);
  fixture.update(x.f,op.validUntil);assert.equal(engine.detect('TESTUSDT',scalp.classify(x.f),x.f,market,x.p,op.validUntil).length,0);
});
test('range Watch coverage uses the local box; ranking weights, capacity and subscriptions are unchanged',()=>{
  const f=fixture.features(at),p=policy(),r=scalp.classify(f),engine=new(service('strategies').StrategyEngine)();
  const scanner=new(service('scanner'))(),preview=engine.preview('RANGEUSDT',r,f,market,p);
  const row={symbol:'RANGEUSDT',eligible:true,regime:r,features:f,selector:preview.selections,watchPriorityScore:1};
  const others=Array.from({length:25},(_,i)=>({symbol:'OTHER'+i,eligible:true,watchPriorityScore:100-i,selector:[{strategy:'BREAKOUT',eligible:true}]}));
  const chosen=scanner.choose([...others,row],new Map(),25,600000,at);assert.equal(chosen.length,25);assert.ok(chosen.some(c=>c.symbol==='RANGEUSDT'));
  assert.equal(p.topN,100);assert.equal(p.watchN,25);assert.equal(p.scanMinutes,3);
});
