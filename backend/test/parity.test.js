// Same snapshots/state through the real final authority; no DB/network clients.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const Engine=service('engine'),Execution=service('execution'),Exit=service('exit');
const {StrategyEngine}=service('strategies'),{mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}),{classify}=service('regime');
const scoring=service('scoring'),{PortfolioRiskEngine}=service('portfolio');
const {assessDepth}=service('binance'),{entryProtection,reductionQuantity}=service('live-orders');
const {validateStopImprovement}=service('stop-improvement');
const economic=service('live-fees').economicViability;
const start=Date.UTC(2026,9,9,0,1),symbol='TESTUSDT';
const metadata={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001',minPrice:'0.0001',maxPrice:'100000'},
  {filterType:'MARKET_LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}],
  brackets:[{notionalFloor:0,notionalCap:1000000,initialLeverage:20,maintMarginRatio:.005}]};
const marketRow={eligible:true,settlementAsset:'USDT',quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0};
const state={state:'NORMAL',capital:1000,botEquity:1000,accountEquity:1000,riskBasis:1000,freeCapital:1000,
  availableRisk:15,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
function features(price=101.4){
  const c={close:price,open:100,high:102,low:99,ema20:101.1,ema50:99,ema20Slope:.3,atr:2,atrPct:1,
    atrPercentile:50,relativeAtrPercentile:50,emaSeparationAtr:1.05,directionalEfficiency:.8,rsi:55,roc5:.3,
    volumeRatio:1,volumeRatioRaw:1,openTime:start-60000,rangeHigh:101,rangeLow:95,recentLow:99,recentHigh:103,
    higherLow:true,lowerHigh:false,compression:.6,atrExpansionRatio:1.3,currentAtr:2,referenceAtr:2/1.3,bodyToRange:.8,closeLocation:.9,returns:[]};
  return {'5m':{...c,ema20:100.9},'15m':{...c},'1h':{...c},'4h':{...c}};
}
function mirror(f){for(const c of Object.values(f)){
  const old={...c};for(const key of ['close','open','ema20','ema50'])c[key]=200-old[key];
  Object.assign(c,{high:200-old.low,low:200-old.high,rangeHigh:200-old.rangeLow,rangeLow:200-old.rangeHigh,
    recentHigh:200-old.recentLow,recentLow:200-old.recentHigh,rsi:100-old.rsi,roc5:-old.roc5,ema20Slope:-old.ema20Slope,
    higherLow:false,lowerHigh:true,closeLocation:1-old.closeLocation});}return f;}
function localSignal(strategy,side,options={}){
  if(strategy==='BREAKOUT'){
    const value=require('../test-support/entry-window-fixture').breakout(side);
    if(options.rollBreakout){Object.assign(value.f['5mClosed'],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0});Object.assign(value.f['5mClosed'].local,{efficiency:.1,compression:1.4,rangeHigh:105,rangeLow:95});value.f['1h'].ema20Slope=0;value.f['1h'].directionalEfficiency=.1;value.f['15m'].directionalEfficiency=.1;}
    return value;
  }
  const x=require('../test-support/scalping-fixture'),policy=x.policy(),strategies=new StrategyEngine(),sign=side==='LONG'?1:-1;
  let f=x.frames(strategy,side,x.now),now=x.now,op;
  if(options.rangeLeg){const m=f['5mClosed'];Object.assign(m,{ema20:100-sign,ema50:100+sign,ema20Slope:-sign*.1,emaSeparationAtr:.5});Object.assign(m.local,{efficiency:.55,upperTouches:3,lowerTouches:3});f['15m'].closedRange={valid:true,rangeLow:98,rangeHigh:102,rangeSource:'CORROBORATED_8_CLOSED_15M',efficiency:.1,lowerTouches:3,upperTouches:3,lastCloseAt:x.now};}
  const tick=(price,elapsed,rsi)=>{
    now=x.now+elapsed;f['5m'].close=side==='LONG'?price:200-price;
    if(rsi!=null)f['5m'].rsi=side==='LONG'?rsi:100-rsi;
    for(const tf of ['5m','15m','1h','4h','5mClosed']){f[tf].lastUpdated=now;f[tf].observedAt=now;}f['5mClosed'].local.lastCloseAt=Math.floor(now/300000)*300000;
    op=strategies.detect(symbol,classify(f,policy),f,marketRow,policy,now)[0];
  };
  if(strategy==='TREND_PULLBACK'){tick(101,0);tick(99.8,30000);tick(99.9,60000);tick(100.2,150000);}
  else if(strategy==='MEAN_REVERSION'){tick(98.5,0,50);tick(98.5,1000,28);}
  else tick(100.5,0);
  if(options.rollBreakout){Object.assign(f['5mClosed'],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0});Object.assign(f['5mClosed'].local,{efficiency:.1,compression:1.4,rangeHigh:105,rangeLow:95});f['1h'].ema20Slope=0;f['1h'].directionalEfficiency=.1;f['15m'].directionalEfficiency=.1;}
  now=x.now+300000;x.certificate(f,now,side,strategy==='TREND_PULLBACK'?100+sign*.45:undefined);
  tick(strategy==='MEAN_REVERSION'?98.5:100.401,300000);
  assert.ok(op,`${strategy} ${side}: actual local detector must confirm`);
  return {op:structuredClone(op),f,policy,strategies,now,capital:300};
}
function signal(strategy='TREND_PULLBACK',side='LONG',options={}){return localSignal(strategy,side,options);}
function normalized(value){return JSON.parse(JSON.stringify(value,(key,v)=>['mode','id','candidateId','policyFingerprint','featureSnapshotId','projectedPaperCost','entrySlippageSource'].includes(key)||key==='at'&&typeof v==='string'?undefined:v));}
async function authority(mode,x,patch=()=>{}){
  const policy=x.policy,op=x.op,positions=[],orders=[],financial=structuredClone(state),exchange=structuredClone(metadata);
  exchange.mode=mode;financial.mode=mode;
  if(x.capital)Object.assign(financial,{capital:x.capital,botEquity:x.capital,accountEquity:x.capital,riskBasis:x.capital,freeCapital:x.capital,availableRisk:x.capital*x.policy.maxTotalOpenRiskPct/100});
  const portfolio=new PortfolioRiskEngine(),engine=Object.create(Engine.prototype);
  let fresh=true;
  const market={books:new Map(),symbolRevision:new Map(),fresh:()=>fresh,timeframeFresh:()=>fresh,diagnose:()=>({fresh}),
    features:()=>x.f,snapshot:()=>({globalFresh:true}),lock:false};
  const bot=row({policy:require('./helpers').currentPolicy(),mode,state:'RUNNING',revision:1,settlementAsset:'USDT',paperBalance:1000,policy});
  const execution=new Execution(noNetwork,{add:async()=>{}},noNetwork,portfolio);execution.lock=true;execution.revision=1;
  portfolio.state=async()=>financial;
  Object.assign(engine,{market,universe:new Map([[symbol,marketRow]]),features:new Map([[symbol,x.f]]),strategies:x.strategies,
    execution,portfolio,learning:new (service('learning'))(),cachedLearning:{stats:[]},config:async()=>bot,financial:async()=>financial,
    liveAccount:{},lastReconciliation:new Date(x.now),liveRecoveryBlocker:()=>null,entryAdmissionEpoch:0,stateEpoch:0,
    opportunityHandoffs:new Set([op.id]),entryAdmissions:new Map(),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})})});
  const config=require('../src/config');config.liveEnabled=true;config.databaseLeaseReady=true;
  const valid=engine.validateOpportunity(op,policy,mode);assert.equal(valid.valid,true,valid.reason);
  Object.assign(op,scoring.score(op,{policy,mode}));const protection=entryProtection(op,exchange);
  Object.assign(op,{stopPrice:protection.stopPrice,targetCandidates:[protection.targetPrice],referenceTarget:protection.targetPrice});
  const plan=portfolio.plan(op,policy,financial,positions,engine.features,exchange);
  assert.equal(plan.accepted,true,plan.reason);
  const ref=op.entryReference;
  const book={T:x.now,bids:[[ref-.0001,10000]],asks:[[ref+.0001,10000]]};
  op.executionLiquidity=assessDepth(book,{direction:op.direction,quantity:plan.quantity,referencePrice:ref,maxSpreadPct:policy.maxSpreadPct,staleMs:60000,now:x.now});
  assert.equal(op.executionLiquidity.accepted,true);
  const p=row({id:1,mode,symbol,managedByBot:true,status:'PENDING_ENTRY',leverage:plan.leverage,quantity:plan.quantity,remainingQuantity:plan.quantity,
    thesis:{opportunity:op},policySnapshot:policy});
  const intent=row({positionId:1,clientOrderId:'isolated',status:'SUBMITTING',quantity:plan.quantity});orders.push(intent);
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Position:{findByPk:async()=>p,findAll:async()=>positions},
    Order:{findAll:async()=>orders,findOne:async()=>intent},Opportunity:{findByPk:async()=>null}});
  engine.entryAdmissions.set(op.id,{op,policy,exchange,plan,riskContext:{},epoch:0,stateEpoch:0,revision:1,symbolRevision:0});
  const fixture={engine,op,plan,p,intent,portfolio,financial,exchange,book,bot,market,stale:()=>fresh=false};patch(fixture);
  const params={quantity:plan.quantity,newClientOrderId:intent.clientOrderId};
  fixture.params=params;
  try{
    const check=await engine.prepareEntryAdmission(p,params,intent);
    if(fixture.defer)return {accepted:true,fixture,check};
    await check.prepare();const result=check();
    return {accepted:true,decision:normalized({admission:p.thesis.finalAdmission,quantity:p.thesis.finalQuantity,
      features:op.featuresSnapshot,regime:classify(x.f,policy),risk:result.risk,plan:result.plan}),fixture,check};
  }catch(error){if(!error.admissionReason&&!error.postNotSent)throw error;return {accepted:false,reason:error.admissionReason||error.code,fixture};}
}
async function pair(t,strategy,side,patch,expected,options={}){
  const a=signal(strategy,side,options),b=signal(strategy,side,options);t.mock.method(Date,'now',()=>a.now);
  const paper=await authority('PAPER',a,patch),live=await authority('LIVE',b,patch);
  assert.equal(paper.accepted,expected,paper.reason);assert.equal(live.accepted,expected,live.reason);
  if(expected){
    // Decision/trigger parity is shared. PAPER risk must now use its known
    // adverse fill; LIVE authorizes a reference and checks the unknown real fill.
    const strategyFeatures=({economicViability,...rest})=>rest;
    assert.deepEqual(strategyFeatures(paper.decision.features),strategyFeatures(live.decision.features));
    assert.deepEqual(paper.decision.regime,live.decision.regime);
    // Integer leverage can also differ when the known PAPER adverse fill moves
    // notional across a margin threshold. Equal-price parity is tested below.
    const sharedAdmission=({plannedRiskUsd,quantity,quantitySteps,leverage,economicViability,depth,...rest})=>rest;
    assert.deepEqual(sharedAdmission(paper.decision.admission),sharedAdmission(live.decision.admission));
    assert.deepEqual(paper.decision.plan.sizing.multipliers,live.decision.plan.sizing.multipliers);
    for(const result of [paper,live]){
      const {plan,risk}=result.decision,op=result.fixture.op;
      assert.equal(risk.accepted,true);
      assert.ok(Number.isInteger(plan.leverage)&&plan.leverage>=1&&plan.leverage<=result.fixture.p.policySnapshot.maxLeverage);
      assert.ok(plan.quantity<=result.fixture.plan.quantity);
      assert.ok(plan.quantity<=result.decision.admission.depth.quantity);
      assert.ok(result.decision.admission.economicViability.netOutcomes.netGainLossRatio>=service('live-fees').netMinimums[strategy]);
      assert.ok(result.decision.admission.economicViability.netOutcomes.estimatedNetTargetGainUsd>0);
      const price=result===paper?service('paper-costs').projectedPaperFill(op,result.fixture.p.policySnapshot).entry:op.entryReference;
      assert.ok(Math.abs(plan.riskUsd-Math.abs(price-op.stopPrice)*plan.quantity)<1e-10);
      assert.ok(Math.abs(plan.margin-price*plan.quantity/plan.leverage)<1e-10);
    }
  }else{assert.ok(paper.reason);assert.equal(paper.reason,live.reason);}
  t.diagnostic(expected?`same PASS: score=${paper.decision.admission.score}, quantity=${paper.decision.admission.quantity}, steps=${paper.decision.admission.quantitySteps}`:`same REJECT: ${paper.reason}`);
  return {paper,live};
}
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`shared final strategy admission with mode-correct sizing: ${strategy} ${side}`,t=>pair(t,strategy,side,()=>{},true));
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`depth-capped ${strategy} ${side}: shared final authority preserves parity and never regrows`,t=>pair(t,strategy,side,f=>{
    const quantity=f.plan.quantity*.7/.1,ref=f.op.entryReference;
    f.op.executionLiquidity=assessDepth({T:Date.now(),bids:[[ref-.0001,quantity]],asks:[[ref+.0001,quantity]]},
      {direction:side,quantity:f.plan.quantity,referencePrice:ref,maxSpreadPct:f.bot.policy.maxSpreadPct,staleMs:60000,now:Date.now(),allowResize:true});
    assert.equal(f.op.executionLiquidity.resized,true);
    const plan=f.portfolio.plan(f.op,f.bot.policy,f.financial,[],f.engine.features,f.exchange);
    assert.equal(plan.accepted,true,plan.reason);Object.assign(f.plan,plan);
    Object.assign(f.p,{leverage:plan.leverage,quantity:plan.quantity,remainingQuantity:plan.quantity});
  },true));
for(const side of ['LONG','SHORT'])test(`compression anchor admits the independently financed breakout in PAPER/LIVE ${side}`,t=>pair(t,'BREAKOUT',side,f=>{
  const validate=f.engine.validateOpportunity.bind(f.engine);f.engine.validateOpportunity=(...args)=>{const result=validate(...args);assert.equal(result.valid,true,result.reason);return result;};
},true,{costCoherentBreakout:true}));
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`depth residual ${strategy} ${side}: both final authorities reject before transport`,t=>pair(t,strategy,side,f=>{
    const ref=f.op.entryReference,visible=f.plan.quantity*.3/.1;
    f.op.executionLiquidity=assessDepth({T:Date.now(),bids:[[ref-.0001,visible]],asks:[[ref+.0001,visible]]},
      {direction:side,quantity:f.plan.quantity,referencePrice:ref,maxSpreadPct:f.bot.policy.maxSpreadPct,staleMs:60000,now:Date.now(),allowResize:true});
    assert.equal(f.op.executionLiquidity.accepted,true);
  },false));
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`SCALP 300 USDT: observed detection through actual PAPER/LIVE final authority: ${strategy} ${side}`,t=>pair(t,strategy,side,()=>{},true,'SCALP'));
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`SCALP ${strategy} ${side}: both final gates reject insufficient executable liquidity`,t=>pair(t,strategy,side,f=>Object.assign(f.op.executionLiquidity,{accepted:false,reason:'REJECTED_EXECUTION_LIQUIDITY'}),false,'SCALP'));
for(const model of ['SCALP'])for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])
  test(`${model} ${strategy} ${side}: canonical admission commits one PAPER fill and both hard protections`,async t=>{
    const x=signal(strategy,side,model);t.mock.method(Date,'now',()=>x.now);const result=await authority('PAPER',x);assert.equal(result.accepted,true);
    const {p,intent,params,op,plan,bot,engine}=result.fixture,orders=[],fills=[];
    Object.assign(p,{side,stopPrice:op.stopPrice,currentStop:op.stopPrice,targetPrice:op.targetCandidates[0],settlementAsset:'USDT',
      exchangeSnapshot:metadata,openedAt:new Date(x.now),fundingState:{},exitState:{stopUpdates:[]}});
    resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
      Position:{findByPk:async()=>p,findAll:async()=>[]},Order:{findOne:async()=>intent,findAll:async()=>[intent],create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;}},
      Fill:{create:async values=>fills.push(values)}});
    await engine.execution.commitPaperFill(p,op,plan,x.policy,intent,params,result.check);
    assert.equal(p.status,'OPEN_PROTECTED');assert.equal(intent.status,'FILLED');assert.equal(fills.length,1);
    assert.deepEqual(orders.map(o=>[o.kind,o.status,o.workingType]),[['SL','ACTIVE','MARK_PRICE'],['TP','ACTIVE','MARK_PRICE']]);
    assert.equal(p.quantity,Number(params.quantity));assert.ok(p.thesis.economicViability.netOutcomes.netGainLossRatio>=service('live-fees').criterion(x.policy,strategy).minimum);
    assert.ok(p.entryFee>0);assert.equal(bot.paperBalance,1000-p.entryFee);
    await assert.rejects(engine.execution.commitPaperFill(p,op,plan,x.policy,intent,params,result.check),{admissionReason:'OWNERSHIP_OR_ADMISSION_LOST'});
    assert.equal(fills.length,1,'replayed execution cannot fill again');
  });
const rejected={
  WRONG_SLOPE:f=>{f.engine.market.features(symbol)['15m'].ema20Slope=-.3;},
  CONTRARY_STRUCTURE:f=>{Object.assign(f.engine.market.features(symbol)['5mClosed'].local,{higherLow:false,lowerHigh:true});},
  EMA_DISTANCE:f=>{const c=f.engine.market.features(symbol);c['5m'].close=c['15m'].ema20+c['15m'].atr*1.18;},
  GROSS_RR:f=>{f.op.referenceTarget=f.op.entryReference+(f.op.entryReference-f.op.stopPrice);f.op.targetCandidates=[f.op.referenceTarget];},
  NET_RR:f=>{f.op.executionLiquidity.expectedPrice=f.op.entryReference+(f.op.direction==='LONG'?1:-1)*.6;},
  STALE:f=>f.stale(),
  RISK_LOCK:f=>{f.financial.state='RISK_LOCKED';},
  CORRELATION:f=>{f.engine.portfolio.exposure=()=>({directionRisk:0,strategyRisk:0,correlatedRisk:100,maxCorrelation:1,pairs:[]});},
  DEPTH:f=>{f.op.executionLiquidity=assessDepth({...f.book,bids:[[f.op.entryReference-.0001,.01]],asks:[[f.op.entryReference+.0001,.01]]},
    {direction:f.op.direction,quantity:f.plan.quantity,referencePrice:f.op.entryReference,maxSpreadPct:.12,staleMs:60000,now:Date.now()});},
  EXPIRED:f=>{f.op.validUntil=Date.now()-1;},
  NOT_MEANINGFUL:f=>{f.financial.availableRisk=.001;},
  CONTRACT_FILTER:f=>{f.exchange.filters.find(c=>c.filterType==='MARKET_LOT_SIZE').minQty='1000';},
  CONFIRMATION_LOST:f=>f.engine.strategies.alphaPending.clear(),
  OWNERSHIP:f=>{f.p.managedByBot=false;},
  TERMINAL_EPISODE:f=>{f.op.lifecycleTerminal=true;},
};
for(const [name,patch]of Object.entries(rejected))test(`same admission rejection: ${name}`,t=>pair(t,'TREND_PULLBACK','LONG',patch,false));
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){
  for(const name of ['STALE','EXPIRED','GROSS_RR','NET_RR','DEPTH','CONFIRMATION_LOST'])
    test(`${strategy} ${side}: both adapters reject ${name}`,t=>pair(t,strategy,side,rejected[name],false));
  for(const [name,patch]of Object.entries({
    UNCLOSED:f=>{f.op.microEntry.candle.closed=false;},
    HISTORICAL:f=>{f.op.microEntry.candle.openTime=f.op.microEntry.startedAt-60000;},
    OLD_CERTIFICATE:f=>{f.op.microEntry.candle.receivedAt=Date.now()-120001;},
    FUTURE:f=>{f.op.microEntry.candle.closeTime=Date.now()+60000;},
  }))test(`${strategy} ${side}: ${name} 1m cannot authorize either adapter`,t=>pair(t,strategy,side,patch,false));
}
for(const strategy of ['TREND_PULLBACK','BREAKOUT'])for(const side of ['LONG','SHORT'])test('HIGH_VOLATILITY final admission remains shared: '+strategy+' '+side,t=>pair(t,strategy,side,f=>{f.engine.market.features(symbol)['1h'].relativeAtrPercentile=85;},true));
test('ambiguous non-contrary Pullback final admission passes with reduced Score',t=>pair(t,'TREND_PULLBACK','LONG',f=>{f.engine.market.features(symbol)['15m'].lowerHigh=true;},true));
test('neutral 4h final admission is shared',t=>pair(t,'TREND_PULLBACK','LONG',f=>{Object.assign(f.engine.market.features(symbol)['4h'],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0,directionalEfficiency:.01});},true));
test('strong opposite 4h final admission blocks both modes',t=>pair(t,'BREAKOUT','LONG',f=>{Object.assign(f.engine.market.features(symbol)['4h'],{ema20:98,ema50:101,ema20Slope:-.5,emaSeparationAtr:1.5,directionalEfficiency:.8});},false));
test('MR relative-only HIGH_VOLATILITY with corroborated range shares both final gates',t=>pair(t,'MEAN_REVERSION','LONG',f=>{f.engine.market.features(symbol)['1h'].relativeAtrPercentile=85;},true));
for(const side of ['LONG','SHORT'])test(`MR ${side}: verified range remains admissible through the final PAPER/LIVE authority during a local directional leg`,t=>pair(t,'MEAN_REVERSION',side,()=>{},true,{rangeLeg:true}));
for(const side of ['LONG','SHORT'])test(`BO ${side}: frozen level remains eligible at the final PAPER/LIVE gate after range rolling`,t=>pair(t,'BREAKOUT',side,()=>{},true,{rollBreakout:true}));

test('same low Score rejection at the final authority',async t=>{
  const original=scoring.score;t.mock.method(scoring,'score',(op,...args)=>({...original(op,...args),...(op.forceLowScore?{score:1}:{})}));
  await pair(t,'TREND_PULLBACK','LONG',f=>{f.op.forceLowScore=true;},false);
});
test('same MR rangePosition rejection',t=>pair(t,'MEAN_REVERSION','LONG',f=>{const e=f.op.localSetup;f.engine.market.features(symbol)['5m'].close=e.rangeLow+.4*(e.rangeHigh-e.rangeLow);},false));
test('same breakout overextension rejection',t=>pair(t,'BREAKOUT','LONG',f=>{f.engine.market.features(symbol)['5m'].close=105;},false));
test('same valid final quantity downsize, integer lot units and durable authority',async t=>{
  const result=await pair(t,'TREND_PULLBACK','LONG',f=>{f.financial.availableRisk=f.plan.riskUsd*.995;},true);
  for(const x of [result.paper,result.live])assert.equal(x.fixture.p.thesis.finalQuantity.reasonCode,'FINAL_QUANTITY_DOWNSIZED');
});
test('economic zero-PAPER-cost regression: both reject 100 / 99.8 / 100.4',()=>{
  const p=mergePolicy({paperFeePct:0,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0}),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},direction:'LONG',entryReference:100,stopPrice:99.8,targetCandidates:[100.4]};
  const a=economic(op,p,{mode:'PAPER',now:start}),b=economic(op,p,{mode:'LIVE',now:start});
  assert.equal(a.accepted,false);assert.equal(a.reason,'NET_RISK_REWARD_INSUFFICIENT');assert.deepEqual(normalized(a),normalized(b));
});
test('quantity regression: prudent margin rejects old 25-unit plan and reserves costs identically on nine units',t=>{
  t.mock.method(Date,'now',()=>start);
  const r=new PortfolioRiskEngine(),p=mergePolicy({maxRiskPerTradePct:.18,maxSymbolRiskPct:.18}),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol,strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,
    stopPrice:99.8,invalidationPrice:99.8,targetCandidates:[101.2],expectedRR:6,volatility:1,spreadPct:.01,validUntil:Date.now()+60000};
  const base=r.plan(op,p,state,[],new Map(),metadata,Date.now());assert.equal(base.quantity,9,base.reason);
  const a=r.prepareAdmissionPlan(op,base,p,state,[],new Map(),metadata),b=r.prepareAdmissionPlan(op,base,p,state,[],new Map(),metadata);
  assert.deepEqual(a,b);assert.equal(a.accepted,true,a.reason);assert.ok(a.quantity<9&&a.quantity>7);assert.equal(r.preparePaperPlan,undefined);
  t.diagnostic(`base=9; both canonical=${a.quantity}`);
});

test('identical explicit account capabilities strengthen fees equally without a PAPER private request',()=>{
  const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},direction:'LONG',entryReference:100,stopPrice:99,targetCandidates:[102]},p=mergePolicy({paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0}),capability={ratePct:.08,source:'EXPLICIT_NORMALIZED_CAPABILITY'};
  const paper=economic(op,p,{mode:'PAPER',feeEstimate:capability,now:start}),live=economic(op,p,{mode:'LIVE',feeEstimate:capability,now:start});
  assert.deepEqual(normalized(paper),normalized(live));assert.equal(paper.evidence.feeRatePct,.08);
});

test('same normalized notional/leverage bracket inputs yield identical sizing and safety decisions',()=>{
  const r=new PortfolioRiskEngine(),p=mergePolicy(),op=signal().op;Object.assign(op,scoring.score(op));
  const financial={...state,freeCapital:30},contract={...metadata,brackets:[{notionalFloor:0,notionalCap:100000,initialLeverage:2,maintMarginRatio:.005}]};
  const a=r.plan(op,p,financial,[],new Map(),contract,start),b=r.plan(op,p,financial,[],new Map(),structuredClone(contract),start);
  assert.deepEqual(a,b);if(a.accepted)assert.ok(a.leverage<=2);else assert.ok(a.reason);
});
test('identical sizing prices produce identical PAPER/LIVE leverage, quantities and risk at an integer boundary',()=>{
 const x=signal('MEAN_REVERSION','SHORT',{rangeLeg:true}),p={...x.policy,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0},op={...x.op,executionLiquidity:undefined},r=new PortfolioRiskEngine();
 Object.assign(op,scoring.score(op));
 const paper=r.plan(op,p,{...state,mode:'PAPER'},[],new Map(),{...metadata,mode:'PAPER'},x.now),live=r.plan(op,p,{...state,mode:'LIVE'},[],new Map(),{...metadata,mode:'LIVE'},x.now);
 assert.deepEqual(paper,live);assert.equal(paper.accepted,true);
});
test('PAPER expiry after async preparation produces ZERO fill and retains durable NOT_SENT intent',async t=>{
  const x=signal(),now=x.now;t.mock.method(Date,'now',()=>now);
  const a=await authority('PAPER',x);assert.equal(a.accepted,true);
  const {p,intent,engine,op,plan}=a.fixture;const execution=engine.execution;let fills=0;
  const check=a.check;execution.entryAdmission=async()=>check;
  // Reuse an already persisted intent, then expire only after guard preparation.
  const prepare=check.prepare;check.prepare=async()=>{await prepare();op.validUntil=now-1;};
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>a.fixture.bot},
    Position:{findByPk:async()=>p},Order:{create:async()=>intent,findOne:async()=>intent},Fill:{create:async()=>{fills++;}}});
  await assert.rejects(execution.openPaper(p,op,plan,x.policy),{postNotSent:true,admissionReason:'EXPIRED'});
  assert.equal(fills,0);assert.equal(intent.status,'NOT_SENT');assert.equal(p.status,'PENDING_ENTRY');
});
for(const side of ['LONG','SHORT'])for(const reason of ['BREAK_EVEN','ATR_TRAILING'])test(`shared stop validator ${side} ${reason}: valid and crossed`,()=>{
  const sign=side==='LONG'?1:-1,p={side,currentStop:100-sign*2},next=100+sign*.12;
  assert.equal(validateStopImprovement(p,next,{markPrice:100+sign,tick:metadata.tick}).accepted,true);
  const crossed=validateStopImprovement(p,next,{markPrice:100,tick:metadata.tick});assert.equal(crossed.accepted,false);assert.equal(crossed.retryable,true);
});
test('partial lot quantization is identical: .863 × .33 = .284, remaining .579',()=>{
  for(const mode of ['PAPER','LIVE']){const q=reductionQuantity({mode,remainingQuantity:.863,exchangeSnapshot:metadata},.33);assert.equal(q.quantity,.284);assert.equal(q.remainingQuantity,.579);}
});
for(const side of ['LONG','SHORT'])test(`milestone HIGH/LOW, boundary and restart parity ${side}`,()=>{
  const states=[];for(const mode of ['PAPER','LIVE']){
    const p=row({id:1,symbol,mode,side,managedByBot:true,status:'OPEN_PROTECTED',entryPrice:100,stopPrice:side==='LONG'?98:102,
      quantity:1,remainingQuantity:1,targetPrice:side==='LONG'?104:96,thesis:{entryFilledAt:new Date(start).toISOString()},exitState:{},openedAt:new Date(start)});
    const manager=new Exit({},{});manager.trackPosition(p,start);
    manager.observeCandle(symbol,{openTime:start-100,high:110,low:90,close:100,eventTime:start+100,observedAt:start+100});
    assert.equal(manager.observedPositions.get(1).excursion?.maxMfeR||0,0);
    manager.observeCandle(symbol,{openTime:start+200,high:side==='LONG'?102.7:100,low:side==='SHORT'?97.3:100,close:100,eventTime:start+300,observedAt:start+300});
    const e=manager.observedPositions.get(1).excursion;assert.ok(e.maxMfeR>=1.25);
    p.exitState.excursion=structuredClone(e);const restart=new Exit({},{});restart.trackPosition(p,start+1000);
    restart.observeCandle(symbol,{openTime:start+200,high:110,low:90,close:100,eventTime:start+500,observedAt:start+1100});
    assert.deepEqual(restart.observedPositions.get(1).excursion,e);states.push(e);
  }assert.deepEqual(states[0],states[1]);
});
for(const side of ['LONG','SHORT'])for(const kind of ['SL','TP'])test(`PAPER ${side} ${kind}: only an observed MARK_PRICE triggers, close alone cannot`,async t=>{
  t.mock.method(Date,'now',()=>start+1000);const long=side==='LONG';let fills=0;
  const p=row({id:1,symbol,mode:'PAPER',side,managedByBot:true,status:'OPEN_PROTECTED',entryPrice:100,stopPrice:long?98:102,
    currentStop:long?98:102,targetPrice:long?104:96,remainingQuantity:1,quantity:1,thesis:{entryFilledAt:new Date(start).toISOString()},exitState:{}});
  resetModels({Position:{findByPk:async()=>p}});
  const manager=new Exit({paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}}),closePaper:async(position,price,reason)=>{fills++;assert.equal(price,100);assert.equal(reason,kind==='SL'?'STOP_LOSS':'TAKE_PROFIT');position.status='CLOSED';return true;}},{},()=>{}, {contractPrice:()=>100});
  manager.trackPosition(p,start);assert.equal(fills,0);
  const price=kind==='SL'?p.stopPrice:p.targetPrice;
  await manager.onMarkPrice(symbol,{price,eventTime:start-1,receivedAt:start+1000});assert.equal(fills,0);
  await manager.onMarkPrice(symbol,{price,eventTime:start+500,receivedAt:start+1000});assert.equal(fills,1);
  await manager.onMarkPrice(symbol,{price,eventTime:start+400,receivedAt:start+1000});assert.equal(fills,1);
});
test('PENDING_ENTRY recovery without durable fill aborts once and releases all exposure without changing cash',async()=>{
  const p=row({id:1,mode:'PAPER',symbol,managedByBot:true,status:'PENDING_ENTRY',quantity:1,remainingQuantity:1,margin:100,plannedRiskUsd:2,thesis:{}});
  let events=0;resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Position:{findAll:async()=>[p],findByPk:async()=>p},
    Fill:{findAll:async()=>[]},Order:{findAll:async()=>[],update:async()=>{}},Event:{create:async()=>events++}});
  const execution=new Execution(noNetwork,{},noNetwork);await execution.recoverPaperPending();await execution.recoverPaperPending();
  assert.equal(p.status,'ENTRY_FAILED');assert.equal(p.remainingQuantity,0);assert.equal(p.margin,0);assert.equal(p.plannedRiskUsd,0);assert.equal(events,1);
});

function managedPosition(mode='PAPER',side='LONG'){
  const long=side==='LONG';return row({id:1,symbol,mode,side,settlementAsset:'USDT',managedByBot:true,status:'OPEN_PROTECTED',strategy:'TREND_PULLBACK',
    entryPrice:100,stopPrice:long?98:102,currentStop:long?98:102,targetPrice:long?104:96,quantity:.863,remainingQuantity:.863,leverage:1,
    margin:86.3,notional:86.3,initialRiskUsd:1.726,plannedRiskUsd:1.726,fees:.05,netPnl:-.05,entryFee:.05,
    openedAt:new Date(start),thesis:{entryFilledAt:new Date(start).toISOString()},exitState:{breakEven:{eligible:true}},
    policySnapshot:mergePolicy(),exchangeSnapshot:structuredClone(metadata)});
}
for(const side of ['LONG','SHORT'])for(const reason of ['BREAK_EVEN','SWING_TRAILING'])for(const crossed of [false,true])
test(`real adapters share stop admission ${side} ${reason} crossed=${crossed}`,async t=>{
  t.mock.method(Date,'now',()=>start+1000);const sign=side==='LONG'?1:-1,candidate=100+sign*.12,mark=crossed?100:100+sign;
  const paper=managedPosition('PAPER',side),orders=[row({id:2,mode:'PAPER',positionId:1,kind:'SL',status:'ACTIVE',stopPrice:paper.currentStop})];
  resetModels({Position:{findByPk:async()=>paper},Order:{update:async values=>orders[0].update(values)}});
  const manager=new Exit({paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},{add:async()=>{}});
  manager.marks.set(symbol,{price:mark,eventTime:start+500,receivedAt:start+1000});
  const applied=await manager.updatePaperStop(paper,candidate,reason);
  assert.equal(applied,!crossed);assert.equal(paper.exitState.breakEven.eligible,true);
  if(crossed){assert.equal(paper.currentStop,side==='LONG'?98:102);assert.notEqual(paper.exitState.breakEven.applied,true);}
  const live=managedPosition('LIVE',side),old={symbol,clientOrderId:'BOTV3_1_SL',status:'NEW',side:side==='LONG'?'SELL':'BUY',type:'STOP_MARKET',
    closePosition:true,positionSide:'BOTH',stopPrice:side==='LONG'?98:102,workingType:'MARK_PRICE'};
  resetModels({Order:{findOne:async()=>row({}),findOrCreate:async({defaults})=>[row(defaults),true]}});
  const adapter={assertTrading:async()=>{},assertPositionExposure:async()=>{},positions:async()=>[{symbol,positionAmt:sign*.863}],
    openOrders:async()=>[old],exchange:async()=>metadata,qPrice:async(_symbol,value)=>service('binance').quantize(value,metadata.tick,'round'),
    markPrice:async()=>({markPrice:mark}),get:async()=>{},signedTime:async()=>start};
  const saga=new (service('stop-replacement').StopReplacement)({binance:adapter,events:{add:async()=>{}}});
  if(crossed)await assert.rejects(saga.prepare(live,candidate,reason),{code:'INVALID_STOP_IMPROVEMENT',retryableStopImprovement:true});
  else{await saga.prepare(live,candidate,reason);assert.equal(Number(live.thesis.stopReplacement.newStop),paper.currentStop);}
});

test('PAPER confirmed partial uses contract lots once, then retains BE eligibility',async t=>{
  t.mock.method(Date,'now',()=>start+1000);const p=managedPosition(),bot=row({paperBalance:1000});let orders=[],fills=[];
  const policy=mergePolicy({paperFeePct:.045,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});p.policySnapshot=policy;
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Position:{findByPk:async()=>p},Configuration:{findOne:async()=>bot},
    Order:{create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;},update:async()=>{}},Fill:{create:async values=>fills.push(values)}});
  const adapter=new Execution(noNetwork,{add:async()=>{}},noNetwork);
  assert.equal(await adapter.closePaper(p,102.6,'PARTIAL_TAKE_PROFIT',.33),true);
  assert.equal(p.remainingQuantity,.579);assert.equal(fills[0].quantity,.284);assert.equal(p.partialTaken,true);
  assert.equal(p.exitState.breakEven.eligible,true);assert.notEqual(p.exitState.breakEven.applied,true);
  assert.equal(await adapter.closePaper(p,102.6,'PARTIAL_TAKE_PROFIT',.33),false);assert.equal(fills.length,1);
});

test('PAPER contract close crossing SL without any MARK_PRICE cannot fabricate a protection fill',async t=>{
  t.mock.method(Date,'now',()=>start+1000);const p=managedPosition();let fills=0;
  resetModels({Position:{findByPk:async()=>p,findAll:async()=>[p]},Configuration:{findOne:async()=>({mode:'PAPER'})}});
  const manager=new Exit({paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}}),closePaper:async()=>{fills++;}},{add:async()=>{}});
  manager.trackPosition(p,start);await manager.onPrice(symbol,97,start+1000);assert.equal(fills,0);assert.equal(p.status,'OPEN_PROTECTED');
});

test('a brief MARK_PRICE SL touch survives reversal and waits for a real fresh contract reference',async t=>{
  t.mock.method(Date,'now',()=>start+1000);const p=managedPosition();let contract=null,fills=0;
  resetModels({Position:{findByPk:async()=>p,findAll:async()=>[p]},Configuration:{findOne:async()=>({mode:'PAPER'})}});
  const manager=new Exit({paperTransaction:async work=>work({LOCK:{UPDATE:'UPDATE'}}),closePaper:async(position,price,reason)=>{
    fills++;assert.equal(price,100);assert.equal(reason,'STOP_LOSS');position.status='CLOSED';return true;}},{add:async()=>{}},()=>{}, {contractPrice:()=>contract});
  manager.trackPosition(p,start);
  await manager.onMarkPrice(symbol,{price:97.9,eventTime:start+500,receivedAt:start+1000});
  assert.equal(fills,0);assert.equal(p.exitState.protectionTrigger.mark.price,97.9);
  await manager.onMarkPrice(symbol,{price:100,eventTime:start+600,receivedAt:start+1000});assert.equal(fills,0);
  contract=100;await manager.onPrice(symbol,contract,start+1000);assert.equal(fills,1);
});

test('stale MARK_PRICE observations never acquire a protection trigger',async t=>{
  t.mock.method(Date,'now',()=>start+100000);const p=managedPosition();
  const manager=new Exit({},{});manager.trackPosition(p,start);
  await manager.onMarkPrice(symbol,{price:97,eventTime:start+1,receivedAt:start+2});
  assert.equal(manager.markObservation(symbol),null);assert.equal(p.exitState.protectionTrigger,undefined);
});

for(const evidence of ['CONFIRMED','INCONSISTENT'])test(`PAPER pending recovery ${evidence} never reapplies cash or invents fills`,async()=>{
  const p=managedPosition();p.status='PENDING_ENTRY';
  const orders=[row({id:3,kind:'ENTRY',status:'FILLED',filledQuantity:.863}),row({id:4,kind:'SL',status:'ACTIVE',workingType:'MARK_PRICE',stopPrice:98}),
    row({id:5,kind:'TP',status:'ACTIVE',workingType:'MARK_PRICE',stopPrice:104})];
  const fills=[{orderId:3,mode:'PAPER',quantity:evidence==='CONFIRMED'?.863:.5,price:100,commission:.05,commissionAsset:'USDT',executedAt:new Date(start)}];
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Position:{findAll:async()=>[p],findByPk:async()=>p},
    Fill:{findAll:async()=>fills},Order:{findAll:async()=>orders},Event:{create:async()=>{}}});
  const execution=new Execution(noNetwork,{},noNetwork);await execution.recoverPaperPending();
  assert.equal(p.status,evidence==='CONFIRMED'?'OPEN_PROTECTED':'MANUAL_REVIEW_REQUIRED');assert.equal(fills.length,1);
  if(evidence==='CONFIRMED'){assert.equal(p.thesis.entryFilledAt,new Date(start).toISOString());assert.equal(p.fees,.05);assert.equal(p.margin,86.3);}
});

test('MARK_PRICE recovery history proves safety only, never fabricates downtime fills',async()=>{
  const p=managedPosition(),from=start,now=start+2000;Object.assign(p.exitState,{lastObservedAt:new Date(from).toISOString(),lastObservedPrice:100});
  const candle={openTime:Math.floor(now/300000)*300000,low:99.5,high:100.5},at=Math.floor(from/60000)*60000;
  const rows=[{openTime:at,closeTime:at+59999,low:99.5,high:100.5}],mark={price:100,eventTime:now,receivedAt:now};
  const recovery=new (service('paper-recovery').PaperRecovery)(async()=>[],async()=>rows);
  const safe=await recovery.assess(p,100,now,candle,mark);assert.equal(safe.safe,true);assert.equal(safe.fillsInferred,false);
  rows[0].low=97;const unsafe=await recovery.assess(p,100,now,candle,mark);assert.equal(unsafe.safe,false);assert.equal(unsafe.markProtection.triggers[0].kind,'SL');
  assert.equal(p.status,'OPEN_PROTECTED');assert.equal(unsafe.fillsInferred,false);
});

test('missing shared final admission marks PAPER intent NOT_SENT, never creates a fill',async()=>{
  const p=managedPosition();p.status='PENDING_ENTRY';const intent=row({id:1,status:'SUBMITTING'});
  resetModels({Order:{create:async()=>intent}});
  const adapter=new Execution(noNetwork,{},noNetwork);
  await assert.rejects(adapter.openPaper(p,{direction:'LONG'},{quantity:1},mergePolicy()),{admissionReason:'ADMISSION_MISSING',postNotSent:true});
  assert.equal(intent.status,'NOT_SENT');
});

test('public mark stream parser and ownership lifecycle require no private client',async t=>{
  const {EventEmitter}=require('node:events');let socket,observations=[],errors=[];
  class Socket extends EventEmitter{static OPEN=1;static CLOSED=3;constructor(){super();socket=this;this.readyState=1;}terminate(){this.readyState=3;}}
  const close=service('candle-stream').markStream(symbol,mark=>observations.push(mark),error=>errors.push(error),{WebSocketClass:Socket});
  socket.emit('message',JSON.stringify({e:'markPriceUpdate',s:symbol,E:Date.now(),p:'100.5'}));
  await new Promise(resolve=>setImmediate(resolve));assert.equal(observations[0].price,100.5);assert.equal(observations[0].source,'PUBLIC_MARK_PRICE_WS');
  socket.emit('message',JSON.stringify({e:'markPriceUpdate',s:'WRONG',E:Date.now(),p:'100'}));assert.equal(errors[0].code,'WS_INVALID_PAYLOAD');close();
  let opened=0,closed=0;const manager=new Exit({}, {},()=>{}, {watchMark:()=>{opened++;return()=>closed++;}});
  manager.trackPosition(managedPosition(),start);manager.trackPosition(row({...managedPosition().toJSON(),id:2}),start);assert.equal(opened,1);
  manager.releasePosition({id:1,symbol});assert.equal(closed,0);manager.releasePosition({id:2,symbol});assert.equal(closed,1);assert.equal(manager.markProbe,null);
});

for(const changed of ['VALID_DOWNSIZE','STALE','EXPIRED','EXPIRED_AT_FILL','DOWNSIZE_AT_FILL','LEVERAGE_CHANGE_AT_FILL','BO_EXPANSION_FINAL','BO_EXPANSION_PRECOMMIT','BO_PENDING_EXPANSION_FINAL','BO_PENDING_EXPANSION_PRECOMMIT'])test(`PAPER real final guard to atomic fill: ${changed}`,async t=>{
  const x=signal(changed.startsWith('BO_')?'BREAKOUT':'TREND_PULLBACK');t.mock.method(Date,'now',()=>x.now);
  const a=await authority('PAPER',x,f=>{f.defer=true;f.financial.availableRisk=f.plan.riskUsd*.995;});
  const {engine,p,intent,bot,op,plan,stale}=a.fixture,orders=[intent],fills=[];
  const matches=(o,where)=>Object.entries(where||{}).every(([key,value])=>typeof value==='object'||o[key]===value);
  resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
    Position:{findByPk:async()=>p,findAll:async()=>[],count:async()=>0,create:async values=>{p.set({...values,id:1,managedByBot:true});return p;}},
    Order:{findAll:async()=>orders,findOne:async({where})=>orders.find(o=>matches(o,where)),create:async values=>{
      if(values.kind==='ENTRY'){intent.set({...values,id:2,positionId:1});return intent;}const o=row({id:orders.length+2,...values});orders.push(o);return o;}},
    Opportunity:{findByPk:async()=>null},Fill:{create:async values=>fills.push(values)}});
  engine.execution.entryAdmission=async(...args)=>{
    const check=await engine.prepareEntryAdmission(...args),prepare=check.prepare;
    check.prepare=async()=>{await prepare();if(changed==='STALE')stale();if(changed==='EXPIRED')op.validUntil=x.now-1;if(changed.startsWith('BO_')&&changed.endsWith('FINAL')){x.f['5m'].high=105;if(changed.includes('PENDING'))x.strategies.detectDetailed(symbol,classify(x.f,x.policy),x.f,marketRow,x.policy,x.now);}};return check;
  };
  engine.execution.telegram={send:async()=>{}};
  engine.execution.lock=false;
  const commit=engine.execution.commitPaperFill.bind(engine.execution);let attempts=0;
  engine.execution.commitPaperFill=async(...args)=>{
    attempts++;if(changed==='EXPIRED_AT_FILL')op.validUntil=x.now-1;
    if(changed.startsWith('BO_')&&changed.endsWith('PRECOMMIT')){x.f['5m'].high=105;if(changed.includes('PENDING'))x.strategies.detectDetailed(symbol,classify(x.f,x.policy),x.f,marketRow,x.policy,x.now);}
    if(changed==='DOWNSIZE_AT_FILL'&&attempts===1)a.fixture.financial.availableRisk*=.999;
    if(changed==='LEVERAGE_CHANGE_AT_FILL'&&attempts===1)a.fixture.financial.availableRisk*=.6;
    return commit(...args);
  };
  if(['VALID_DOWNSIZE','DOWNSIZE_AT_FILL'].includes(changed)){
    const opened=await engine.execution.open(op,plan,x.policy,'PAPER',metadata);
    assert.equal(fills.length,1);assert.ok(fills[0].quantity<=plan.quantity);assert.equal(opened.status,'OPEN_PROTECTED');
    if(changed==='DOWNSIZE_AT_FILL'){assert.equal(attempts,2);assert.ok(fills[0].quantity<opened.thesis.finalQuantity.preparedQuantity);}else assert.equal(fills[0].quantity,opened.thesis.finalQuantity.finalAuthorizedQuantity);
    assert.equal(opened.thesis.finalQuantity.finalAuthorizedQuantitySteps,String(Math.round(fills[0].quantity/.001)));
    assert.equal(opened.thesis.finalQuantity.reasonCode,'FINAL_QUANTITY_DOWNSIZED');
    assert.ok(orders.filter(o=>['SL','TP'].includes(o.kind)).every(o=>o.workingType==='MARK_PRICE'));
  }else if(changed.startsWith('BO_')){
    const originalExpiry=op.validUntil,originalTimestamp=op.timestamp;
    await assert.rejects(engine.execution.open(op,plan,x.policy,'PAPER',metadata),{postNotSent:true,admissionReason:'BREAKOUT_OVEREXPANDED_RETEST_REQUIRED'});
    assert.equal(fills.length,0);assert.equal(intent.status,'NOT_SENT');assert.equal(p.status,'ENTRY_FAILED');assert.equal(op.microEntry.stage,'WAITING_RETEST');assert.equal(op.microEntry.retestRequired,true);
    const record=row({id:7,status:'READY',detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),features:{},decisionHistory:{activeInstance:op.id,lifecycle:[]}});op.dbId=7;
    const models=require('../src/models');models.Opportunity.findByPk=async()=>record;engine.updateOpportunityRecord=async(r,transform)=>{const values=transform(r);if(values)await r.update(values);return r;};
    await engine.rejectOpportunity(op,'REJECTED_SETUP_NO_LONGER_VALID','BREAKOUT_OVEREXPANDED_RETEST_REQUIRED');assert.equal(record.status,'WATCHING');assert.equal(record.finalizedAt,undefined);assert.equal(record.features.microEntry.retestRequired,true);assert.equal(record.validUntil.getTime(),originalExpiry);
    // Reclaim stays near the frozen level and inside this original eight-minute TTL.
    const retryAt=x.now,level=op.breakoutEvidence.level;
    x.f['5m'].high=101;x.now=retryAt+1000;let waiting=x.strategies.detectDetailed(symbol,classify(x.f,x.policy),x.f,marketRow,x.policy,x.now);assert.equal(waiting.opportunities.length,0);
    x.f['5m'].close=level+.02;x.f['5m'].lastUpdated=x.now=retryAt+2000;x.strategies.detectDetailed(symbol,classify(x.f,x.policy),x.f,marketRow,x.policy,x.now);
    x.now=retryAt+120001;require('./micro-fixture').micro(x.f,retryAt+2000,x.now,'LONG',level+.065);x.f['5m'].close=level+.07;
    x.f['15m'].lastUpdated=x.now;x.f['5mClosed'].local.lastCloseAt=Math.floor(x.now/300000)*300000;
    const reclaimed=x.strategies.detectDetailed(symbol,classify(x.f,x.policy),x.f,marketRow,x.policy,x.now).opportunities[0];assert.ok(reclaimed);assert.equal(reclaimed.id,op.id);assert.equal(reclaimed.validUntil,originalExpiry);assert.equal(reclaimed.timestamp,originalTimestamp);assert.equal(reclaimed.microEntry.stage,'RECLAIM_CONFIRMED');
    Object.assign(op,structuredClone(reclaimed));op.dbId=7;const price=x.f['5m'].close;op.executionLiquidity=assessDepth({T:x.now,bids:[[price-.0001,10000]],asks:[[price+.0001,10000]]},{direction:'LONG',quantity:plan.quantity,referencePrice:price,maxSpreadPct:x.policy.maxSpreadPct,staleMs:60000,now:x.now});
    assert.equal(engine.validateOpportunity(op,x.policy,'PAPER').valid,true);Object.assign(op,scoring.score(op));let fresh=engine.portfolio.plan(op,x.policy,a.fixture.financial,[],engine.features,a.fixture.exchange,x.now);fresh=engine.portfolio.prepareAdmissionPlan(op,fresh,x.policy,a.fixture.financial,[],engine.features,a.fixture.exchange);assert.equal(fresh.accepted,true,fresh.reason);Object.assign(plan,fresh);
    op.executionLiquidity=assessDepth({T:x.now,bids:[[price-.0001,10000]],asks:[[price+.0001,10000]]},{direction:'LONG',quantity:plan.quantity,referencePrice:price,maxSpreadPct:x.policy.maxSpreadPct,staleMs:60000,now:x.now});
    engine.execution.commitPaperFill=commit;engine.execution.entryAdmission=(...args)=>engine.prepareEntryAdmission(...args);
    const opened=await engine.execution.open(op,plan,x.policy,'PAPER',metadata);assert.equal(opened.status,'OPEN_PROTECTED');assert.equal(fills.length,1);assert.equal(opened.thesis.strategyEntryEvidence.retestRequired,true);

  }else{
    await assert.rejects(engine.execution.open(op,plan,x.policy,'PAPER',metadata),{postNotSent:true,admissionReason:changed==='STALE'?'MARKET_NOT_FRESH':changed==='LEVERAGE_CHANGE_AT_FILL'?'RISK_ADMISSION_CHANGED':'EXPIRED'});
    assert.equal(fills.length,0);assert.equal(intent.status,'NOT_SENT');assert.equal(p.status,'ENTRY_FAILED');assert.equal(p.plannedRiskUsd,0);assert.equal(p.remainingQuantity,0);
  }
});

for(const mode of ['PAPER','LIVE'])test(`bounded common quantity settlement ${mode} never repeats committed execution`,async()=>{
  const {settleFinalAdmission}=service('live-orders');let prepares=0,dispatches=0;
  const check=()=>{if(prepares<2)throw Object.assign(Error('changed'),{postNotSent:true,admissionReason:'FINAL_QUANTITY_CHANGED'});};
  check.prepare=async()=>prepares++;
  await settleFinalAdmission(check,()=>{dispatches++;});assert.equal(prepares,2);assert.equal(dispatches,1);
  prepares=0;const unstable=()=>{throw Object.assign(Error('changed'),{postNotSent:true,admissionReason:'FINAL_QUANTITY_CHANGED'});};unstable.prepare=async()=>prepares++;
  await assert.rejects(settleFinalAdmission(unstable,()=>assert.fail('never execute')),{admissionReason:'FINAL_QUANTITY_UNSTABLE'});assert.equal(prepares,4);
  const ambiguous=Object.assign(Error('unknown'),{code:'ORDER_UNCERTAIN'});
  await assert.rejects(settleFinalAdmission(()=>{},()=>{dispatches++;throw ambiguous;}),error=>error===ambiguous);assert.equal(dispatches,2);
  const broken=()=>{};broken.prepare=async()=>{throw Object.assign(Error('invalid contract'),{code:'EXCHANGE_FILTER'});};
  await assert.rejects(settleFinalAdmission(broken,()=>assert.fail('never execute')),{code:'EXCHANGE_FILTER',postNotSent:true});
});
