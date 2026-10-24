const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const {score}=service('scoring'),fees=service('live-fees'),{StrategyEngine}=service('strategies');
const at=Date.UTC(2026,9,22,0),market={quoteVolume:1e12,topBookNotional:1e6,trades:1e4,spreadPct:.01,funding:0,filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'}]};
const exchange={tick:'0.01',step:'0.1',filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1',maxQty:'100000'}]};
function frames(side='LONG',now=at){const long=side==='LONG';return {
  '5m':{close:100,ema20:long?99:101,rsi:long?55:45,roc5:long?1:-1,volumeRatio:2,elapsedFraction:.5,observedAt:now,atr:2,atrPct:2,openTime:now-now%300000,lastUpdated:now},
  '15m':{close:100,ema20:100,ema50:long?98:102,atr:2,recentLow:97,recentHigh:103,higherLow:long,lowerHigh:!long,compression:.5,rangeHigh:99,rangeLow:101},
  '1h':{atrPct:2},'4h':{}};}
function opportunity(side='LONG',strategy='TREND_PULLBACK'){
 const sign=side==='LONG'?1:-1,p=currentPolicy();return {id:'test',symbol:'TESTUSDT',strategy,direction:side,regime:strategy==='MEAN_REVERSION'?'RANGE':side==='LONG'?'TREND_UP':'TREND_DOWN',
  regimeConfidence:95,setupQuality:85,structureQuality:88,momentumQuality:90,volatilitySuitability:85,liquidityQuality:95,
  quoteVolume:1e9,spreadPct:.01,volatility:2,funding:0,entryReference:100,stopPrice:100-sign*2,invalidationPrice:100-sign*2,
  referenceTarget:100+sign*10,targetCandidates:[100+sign*10],exitTargetConstraint:{price:100+sign*10,knownAt:at-1,observedAt:at},expectedRR:5,featuresSnapshot:{...frames(side),exchangeFilters:exchange.filters},
  timestamp:at,validUntil:at+300000,localSetup:{model:service('scalping').MODEL,strategyRevision:p.strategyRevision,entryContract:service('algorithm-contract').entryPlanConstruction}};
}
for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${mode} ${strategy} ${side}: Score and admission share the canonical configured weighted plan`,()=>{
 const p=currentPolicy(),op=opportunity(side,strategy),before=JSON.stringify(p),context={quantity:11.3,exchange,now:at};
 const economic=fees.economicViability(op,p,{mode,...context}),result=score(op,{policy:p,mode,economicContext:context});
 assert.equal(result.scoreEconomics.netTargetR,economic.evidence.expectedNetTargetR);
 assert.equal(result.scoreEconomics.targetPrice,economic.evidence.targetPrice);
 assert.equal(result.scoreBreakdown.rewardRisk,Number(Math.max(0,Math.min(12,economic.evidence.netOutcomes.netGainLossRatio*4)).toFixed(3)));
 const entry=economic.evidence.expectedEntryPrice;
 assert.equal(economic.evidence.targetPrice,service('live-orders').initialTarget(entry,op.stopPrice,side,p,strategy,exchange,op.referenceTarget,op.exitTargetConstraint));
 assert.equal(result.expectedRR,5);assert.equal(result.referenceTarget,op.referenceTarget);
 assert.ok(result.scoreEconomics.netTargetR<result.scoreEconomics.grossPlanR);assert.equal(JSON.stringify(p),before);assert.equal(p.minScore,70);
 const replay=score(result.scoreSnapshot.input,{...result.scoreSnapshot.options,captureSnapshot:false});assert.equal(replay.score,result.score);
 const changed=currentPolicy({strategyPolicies:{[strategy]:{targetR:2,partialFraction:.2,remainingFraction:.8}}});
 const alternate=score(op,{policy:changed,mode,economicContext:context});assert.notEqual(alternate.scoreEconomics.netTargetR,result.scoreEconomics.netTargetR);
 assert.equal(alternate.scoreEconomics.targetPrice,result.scoreEconomics.targetPrice,'editing the detection cap never moves a frozen structural target');
});
test('waiting price cannot inflate the executable component using an abandoned structural target; costs still matter',()=>{
 const p=currentPolicy(),op={...opportunity(),referenceTarget:104,targetCandidates:[104],exitTargetConstraint:{price:104,knownAt:at-1,observedAt:at}},context={now:at,quantity:10,exchange};
 const initial=score(op,{policy:p,mode:'PAPER',economicContext:context});
 const later=score({...op,expectedRR:23},{policy:p,mode:'PAPER',economicContext:context});
 assert.equal(later.expectedRR,23);assert.equal(later.scoreBreakdown.rewardRisk,initial.scoreBreakdown.rewardRisk);
 assert.equal(later.scoreEconomics.targetPrice,initial.scoreEconomics.targetPrice);
 const costly=score(op,{policy:currentPolicy({liveFeeEstimatePct:.1}),mode:'PAPER',economicContext:context});
 assert.ok(costly.scoreBreakdown.rewardRisk<initial.scoreBreakdown.rewardRisk);
 const final=fees.economicViability(op,p,{mode:'PAPER',...context});
 assert.deepEqual(score(op,{economicResult:final}).scoreEconomics,initial.scoreEconomics);
});
test('missing or invalid current economic context earns no legacy RR points',()=>{
 const op=opportunity();assert.equal(score(op).scoreBreakdown.rewardRisk,0);
 const r=score(op,{economicResult:{accepted:false,reason:'ECONOMIC_COST_EVIDENCE_INVALID',evidence:{}}});
 assert.equal(r.scoreEconomics.valid,false);assert.equal(r.scoreBreakdown.rewardRisk,0);
});
test('MR structural target constraint and lot-rounded partial use the existing economic resolver',()=>{
 const p=currentPolicy(),op={...opportunity('LONG','MEAN_REVERSION'),stopPrice:99,invalidationPrice:99,referenceTarget:101.9,targetCandidates:[101.9],exitTargetConstraint:{price:101.9,knownAt:at-1,observedAt:at}};
 const context={quantity:11.3,exchange,now:at},economic=fees.economicViability(op,p,{mode:'PAPER',...context});
 assert.equal(economic.accepted,true);assert.equal(economic.evidence.targetPrice,101.9);
 const scored=score(op,{policy:p,mode:'PAPER',economicContext:context});
 assert.equal(scored.scoreEconomics.targetPrice,101.9);assert.equal(scored.scoreEconomics.netTargetR,economic.evidence.expectedNetTargetR);
 assert.notEqual(scored.scoreEconomics.partialFraction,.50);assert.equal(scored.expectedRR,5);
});
function mr(side,extreme,trail){
 const p=currentPolicy(),e=new StrategyEngine(),f=require('../test-support/causal-fixture').frames(side,at),regime={name:'RANGE',confidence:95,volatility:'NORMAL'};
 for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
 for(const v of Object.values(f))v.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:at-60000,compression:.5};
 f['5m'].close=side==='LONG'?97:103;
 let raw;for(const [i,rsi]of [50,extreme,extreme+(side==='LONG'?1:-1)*trail].entries()){
   f['5m'].rsi=rsi;f['5m'].lastUpdated=at+i*1000;
   raw=e.detectDetailed('TESTUSDT',regime,f,market,p,at+i*1000).opportunities[0]||raw;
 }
 assert.ok(raw);return {p,e,f,raw,regime};
}
for(const [side,extreme,trail]of [['LONG',24,5],['LONG',20,8],['LONG',15,10],['LONG',6,10],['LONG',6.08,10],['SHORT',76,5],['SHORT',80,8],['SHORT',85,10],['SHORT',94,10]])test(`${side} RSI ${extreme}/${trail}: retain original trail and reject loss at the same 5m input`,()=>{
 const {p,e,f,raw,regime}=mr(side,extreme,trail),evidence=structuredClone(raw.meanReversionEvidence);
 assert.equal(evidence.extremeRsi,extreme);assert.equal(evidence.requiredTrail,trail);
 assert.equal(e.revalidateOpportunity(raw,regime,f,p,at+2001).valid,true);
 const restored=service('alpha').restore({features:{...raw.featuresSnapshot,localSetup:raw.localSetup},decisionHistory:{activeInstance:raw.id},validUntil:new Date(raw.validUntil),detectedAt:new Date(raw.timestamp),entryReference:raw.entryReference,stopPrice:raw.stopPrice,invalidationPrice:raw.stopPrice,targetPrice:raw.referenceTarget,strategy:'MEAN_REVERSION',direction:side,regime:'RANGE'},at+2001);
 assert.equal(e.revalidateOpportunity({...restored,spreadPct:market.spreadPct},regime,f,p,at+2001).valid,true,'restored thesis uses explicit current spread evidence, as engine admission does');
 f['5m'].rsi=extreme+(side==='LONG'?1:-1)*(trail-.01);
 let result=e.revalidateOpportunity(raw,regime,f,p,at+2002);assert.equal(result.valid,false);assert.equal(result.status,'INVALIDATED');assert.match(result.reason,/RSI_RECOVERY_LOST/);
 assert.deepEqual(raw.meanReversionEvidence,evidence);
 const reset=e.detectDetailed('TESTUSDT',regime,f,market,p,at+2002);assert.equal(reset.opportunities.length,0);
 // A transient recovery loss retains the same causal episode and original TTL.
 for(const [i,rsi]of [50,extreme,extreme+(side==='LONG'?1:-1)*trail].entries()){
   f['5m'].rsi=rsi;f['5m'].lastUpdated=at+3000+i*1000;
   const r=e.detectDetailed('TESTUSDT',regime,f,market,p,at+3000+i*1000);
   if(i===2){assert.equal(r.opportunities.length,1);assert.equal(r.opportunities[0].meanReversionEvidence.candidateId,evidence.candidateId);assert.equal(r.opportunities[0].validUntil,raw.validUntil);}
 }
 e.reset('TESTUSDT');
 for(const [i,rsi]of [50,extreme,extreme+(side==='LONG'?1:-1)*trail].entries()){
   f['5m'].rsi=rsi;f['5m'].lastUpdated=at+6000+i*1000;
   const r=e.detectDetailed('TESTUSDT',regime,f,market,p,at+6000+i*1000);
   if(i===2){assert.equal(r.opportunities.length,1);assert.notEqual(r.opportunities[0].meanReversionEvidence.candidateId,evidence.candidateId);}
 }
});
test('MR data stale, future, missing RSI and missing candidate evidence fail closed',()=>{
 const {p,e,f,raw,regime}=mr('LONG',24,5);
 for(const patch of [{lastUpdated:at-60001},{lastUpdated:at+999999},{rsi:NaN}]){
   const changed={...f,'5m':{...f['5m'],...patch}};assert.equal(e.revalidateOpportunity(raw,regime,changed,p,at+2002).valid,false);
 }
 const missing={...raw,meanReversionEvidence:null,featuresSnapshot:{...raw.featuresSnapshot,meanReversionEvidence:null}};
 assert.match(e.revalidateOpportunity(missing,regime,f,p,at+2002).reason,/RSI_RECOVERY_EVIDENCE_MISSING/);
});
for(const side of ['LONG','SHORT'])test(`${side} pullback: proximity at startup is not prior history; actual observed retrace is`,()=>{
 const fx=require('../test-support/causal-fixture'),p=currentPolicy(),e=new StrategyEngine(),f=fx.frames(side,at),regime={name:side==='LONG'?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 assert.equal(e.detectDetailed('TESTUSDT',regime,f,fx.market,p,at).opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);
 const confirmed=fx.pullback(new StrategyEngine(),side,at,p);assert.ok(confirmed.op);assert.ok(confirmed.op.setupEvidence.peakAt<confirmed.op.setupEvidence.extremeAt);
 assert.equal(new StrategyEngine().detectDetailed('TESTUSDT',regime,confirmed.f,fx.market,p,at).opportunities.some(o=>o.strategy==='TREND_PULLBACK'),false);
});
test('optional prior-pullback flag round-trips only when explicit and never changes the factory default',()=>{
 const p=currentPolicy();
 assert.throws(()=>service('policy-context').validatePolicyPayload({policy:{strategyPolicies:{TREND_PULLBACK:{requirePriorPullback:true}}}},p,'PAPER'),{code:'INVALID_STRATEGY_FIELDS'});
 assert.equal(Object.hasOwn(currentPolicy().strategyPolicies.TREND_PULLBACK,'requirePriorPullback'),false);
});
test('breakout counters retain bounded periods and fixed labels, without database or transport calls',()=>{
 resetModels();const {BreakoutObservation}=service('breakout-observation'),b=new BreakoutObservation();
 const checks={RANGE_BREAK:false,COMPRESSION:false,VOLUME:true,EXPANSION:true,EXTENSION:false};
 for(let i=0;i<120;i++){b.selection(i%2?'TREND_UP':'RANGE',Boolean(i%2),at+i*60000);b.filters(checks,at+i*60000);b.stage('CONFIRMED',at+i*60000);b.rejection('RISK_LOCKED',at+i*60000);b.rejection('untrusted-symbol-'+i,at+i*60000);}
 const s=b.snapshot(at+119*60000);assert.equal(s.minutes.length,60);assert.equal(s.total.evaluations,120);assert.equal(s.total['firstFailure.RANGE_BREAK'],120);assert.equal(s.total['stage.RISK_BLOCKED'],120);
 assert.equal(s.total['filter.COMPRESSION.FAIL'],120);assert.ok(Object.keys(s.total).length<30);assert.equal(JSON.stringify(s).includes('untrusted-symbol'),false);
 s.total.evaluations=0;assert.equal(b.snapshot(at+119*60000).total.evaluations,120);
 assert.equal(b.snapshot(at+200*60000).minutes.length,0);
});
test('real Breakout detector reports first failed original gate and reuses confirmed candidates separately',()=>{
 const b=service('breakout-observation').breakoutObservation,before=b.snapshot(at).total,e=new StrategyEngine(),p=currentPolicy(),f=require('../test-support/causal-fixture').frames('LONG',at),r={name:'TREND_UP',confidence:95,volatility:'NORMAL'};
 f['5m'].close=98;e.detectDetailed('X',r,f,market,p,at);
 f['5m'].close=104.5;const first=e.detectDetailed('X',r,f,market,p,at+1);assert.ok(first.opportunities.find(o=>o.strategy==='BREAKOUT'));
 e.detectDetailed('X',r,f,market,p,at+2);const after=b.snapshot(at+2).total;
 assert.equal(after['firstFailure.RANGE_BREAK']-(before['firstFailure.RANGE_BREAK']||0),1);
 assert.equal(after['stage.CONFIRMED']-(before['stage.CONFIRMED']||0),1);
 assert.equal(after['stage.REUSED']-(before['stage.REUSED']||0),1);
});

async function admissionFixture(t,mode,side,strategy='MEAN_REVERSION'){
 t.mock.method(Date,'now',()=>at+2002);
 const x=mr(side,side==='LONG'?24:76,5),p=x.p;let f=x.f;
 let op=x.raw;
 if(strategy!=='MEAN_REVERSION'){
   const fx=require('../test-support/causal-fixture');
   if(strategy==='TREND_PULLBACK'){const result=fx.pullback(new StrategyEngine(),side,at+2000,p);f=result.f;op=result.op;}
   else{f=fx.frames(side,at+2000);f['5m'].close=side==='LONG'?104.5:95.5;op=new StrategyEngine().detectDetailed('TESTUSDT',service('regime').classify(f,p),f,{...fx.market,filters:exchange.filters},p,at+2000).opportunities.find(o=>o.strategy===strategy);}
   assert.ok(op,'causal '+strategy+' fixture');
 }
 for(const tf of ['1h','4h'])Object.assign(f[tf],strategy==='MEAN_REVERSION'?{ema20:100,ema50:100,ema20Slope:0}:{ema20:side==='LONG'?102:98,ema50:100,ema20Slope:2});
 x.e.alphaPending.set(`TESTUSDT:${strategy}`,{raw:structuredClone(op)});
 const financial={mode,state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,availableRisk:300,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,usedMargin:0};
 const portfolio=new(service('portfolio').PortfolioRiskEngine)();portfolio.state=async()=>financial;
 const meta={...structuredClone(exchange),mode,brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:20,maintMarginRatio:.005}]};
 const bot=row.configuration({mode,state:'RUNNING',policy:p,revision:1,settlementAsset:'USDT',paperBalance:10000});
 const engine=Object.create(service('engine').prototype),execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork,portfolio);
 const cfg=require('../src/config');cfg.liveEnabled=true;cfg.databaseLeaseReady=true;
 execution.lock=true;execution.revision=1;
 Object.assign(engine,{execution,portfolio,strategies:x.e,features:new Map([['TESTUSDT',f]]),
   universe:new Map([['TESTUSDT',{...market,eligible:true}]]),config:async()=>bot,financial:async()=>financial,
   market:{books:new Map(),symbolRevision:new Map(),fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>f,snapshot:()=>({globalFresh:true})},
   learning:new(service('learning'))(),cachedLearning:{stats:[]},liveAccount:{},lastReconciliation:new Date(at+2002),liveRecoveryBlocker:()=>null,
   entryAdmissionEpoch:0,stateEpoch:0,entryAdmissions:new Map(),opportunityHandoffs:new Set([op.id]),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})})});
 assert.equal(engine.validateOpportunity(op,p,mode).valid,true);
 Object.assign(op,score(op,{policy:p,mode}));assert.ok(op.score>=70,'a valid current-policy high quality fixture must pass 70');
 const plan=portfolio.plan(op,p,financial,[],engine.features,meta);assert.equal(plan.accepted,true,plan.reason);
 const ref=op.entryReference;
 op.executionLiquidity={accepted:true,at:Date.now(),expectedPrice:ref,worstPrice:ref,maxSlippagePct:1,quantity:plan.quantity,source:'ISOLATED_DEPTH'};
 const position=row({id:1,mode,symbol:'TESTUSDT',side,strategy,managedByBot:true,status:'PENDING_ENTRY',settlementAsset:'USDT',
   leverage:plan.leverage,quantity:plan.quantity,remainingQuantity:plan.quantity,entryPrice:ref,stopPrice:op.stopPrice,currentStop:op.stopPrice,targetPrice:op.referenceTarget,
   policySnapshot:p,exchangeSnapshot:meta,thesis:{opportunity:op},openedAt:new Date(Date.now()),funding:0,fundingState:{accountingStatus:'KNOWN'},exitState:{}});
 const intent=row({id:1,positionId:1,clientOrderId:'isolated',status:'SUBMITTING',quantity:plan.quantity}),orders=[intent],fills=[];
 resetModels({sequelize:{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
   Position:{findByPk:async()=>position,findAll:async()=>[]},
   Order:{findOne:async()=>intent,findAll:async()=>orders,create:async values=>{const o=row({id:orders.length+1,...values});orders.push(o);return o;},update:async values=>{for(const o of orders)if(o.status==='ACTIVE')await o.update(values);}},
   Fill:{create:async values=>{fills.push(values);return values;}}});
 engine.entryAdmissions.set(op.id,{op,policy:p,exchange:meta,plan,riskContext:{},epoch:0,stateEpoch:0,revision:1,symbolRevision:0});
 const params={quantity:String(plan.quantity),newClientOrderId:intent.clientOrderId};
 return {engine,execution,position,intent,params,op,p,f,plan,financial,bot,orders,fills};
}
for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])for(const condition of ['VALID','RSI_LOST','STALE','DAILY_LOSS'])test(`${mode} ${side} real final admission: ${condition}, no real transport`,async t=>{
 const x=await admissionFixture(t,mode,side);
 if(condition==='RSI_LOST')x.f['5m'].rsi=side==='LONG'?22.21:77.79;
 if(condition==='STALE')x.f['5m'].lastUpdated=at-60001;
 if(condition==='DAILY_LOSS')Object.assign(x.financial,{state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS',reason:'daily loss'});
 if(condition!=='VALID'){
   await assert.rejects(async()=>{const guard=await x.engine.prepareEntryAdmission(x.position,x.params,x.intent);await guard.prepare();guard();},error=>{
     const expected=condition==='RSI_LOST'?'RSI_RECOVERY_LOST':condition==='DAILY_LOSS'?'RISK_LOCKED':null;
     if(expected)assert.equal(error.admissionReason,expected);
     return error.postNotSent===true;
   });
   assert.equal(x.fills.length,0);assert.equal(x.intent.status,'SUBMITTING');assert.equal(x.bot.paperBalance,10000);return;
 }
 const guard=await x.engine.prepareEntryAdmission(x.position,x.params,x.intent);await guard.prepare();guard();
 const a=x.position.thesis.finalAdmission,e=a.economicViability;
 assert.equal(a.accepted,true);assert.equal(a.target,e.targetPrice);assert.equal(a.scoreEconomics.netTargetR,e.expectedNetTargetR);
 assert.equal(a.scoreEconomics.quantity,Number(x.params.quantity));assert.equal(a.structuralTarget,x.op.referenceTarget);
 assert.ok(a.score>=70);assert.ok(Number(x.params.quantity)<=x.plan.quantity);
 assert.equal(x.fills.length,0);assert.equal(x.bot.paperBalance,10000);
});
for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${strategy} real PAPER final guard, atomic fill, configured partial and final STOP retain accounted quantities`,async t=>{
 const x=await admissionFixture(t,'PAPER','LONG',strategy),guard=await x.engine.prepareEntryAdmission(x.position,x.params,x.intent);
 await guard.prepare();guard();const policyBefore=JSON.stringify(x.position.policySnapshot);
 await x.execution.commitPaperFill(x.position,x.op,x.plan,x.p,x.intent,x.params,guard);
 assert.equal(x.position.status,'OPEN_PROTECTED');assert.equal(x.fills.length,1);
 assert.equal(x.position.targetPrice,x.position.thesis.finalAdmission.target);
 assert.deepEqual(x.orders.filter(o=>o.kind==='SL'||o.kind==='TP').map(o=>[o.kind,o.status,o.workingType]),[['SL','ACTIVE','MARK_PRICE'],['TP','ACTIVE','MARK_PRICE']]);
 const initial=Number(x.position.quantity),unit=x.position.entryPrice-x.position.stopPrice;
 const fraction=x.p.strategyPolicies[strategy].partialFraction;
 await x.execution.closePaper(x.position,x.position.entryPrice+unit*.8,'PARTIAL_TAKE_PROFIT',fraction);
 assert.equal(x.position.partialTaken,true);assert.equal(x.position.status,'OPEN_PROTECTED');assert.equal(x.fills.length,2);
 const partialQty=x.fills[1].quantity;assert.ok(Math.abs(partialQty/initial-fraction)<=.1/initial);
 await x.execution.closePaper(x.position,x.position.stopPrice,'STOP_LOSS');
 assert.equal(x.position.status,'CLOSED');assert.equal(x.position.remainingQuantity,0);assert.equal(x.fills.length,3);
 assert.ok(Math.abs(x.fills[1].quantity+x.fills[2].quantity-initial)<1e-8);
 const net=x.fills.reduce((sum,f)=>sum+Number(f.realizedPnl||0)-f.commission,0);
 assert.ok(Math.abs(x.position.netPnl-net)<1e-8);assert.ok(Math.abs(x.bot.paperBalance-10000-net)<1e-8);
 assert.equal(JSON.stringify(x.position.policySnapshot),policyBefore);
});
test('technical observability exposes bounded Breakout counters without queries or business mutations',()=>{
 resetModels();let queries=0;
 const engine={analysisBot:{mode:'PAPER',state:'RUNNING',policy:currentPolicy()},watchRows:[],universe:{rows:[],total:0},binance:{},
   market:{snapshot:()=>({symbols:{},globalFresh:true,health:'HEALTHY'})}};
 const observer=new(service('technical-observability'))(engine,{snapshot:()=>({})},{query:()=>{queries++;throw Error('Unexpected SQL');}});
 const result=observer.snapshot();assert.equal(result.readOnly,true);assert.ok(result.breakout.total.evaluations>0);
 assert.ok(result.breakout.minutes.length<=60);assert.equal(queries,0);assert.equal(result.breakout.reset,'PROCESS_RESTART');
});
