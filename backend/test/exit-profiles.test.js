const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const plan=service('strategy-profit-plan'),update=service('strategy-policy-update'),Exit=service('exit');
const at=Date.UTC(2026,9,22,12),expected={TREND_PULLBACK:[.75,.25,.75,2.5,180],MEAN_REVERSION:[.6,.1,.9,2.5,60],BREAKOUT:[1,.25,.75,3,120]};
const names=Object.keys(expected),keys=['partialAtR','partialFraction','remainingFraction','targetR','maxHoldingMinutes'];
const exchange={tick:'0.01',step:'0.1',filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1',maxQty:'100000'}]};
function oldPolicy(){const p=currentPolicy({allocatedCapital:10000});for(const c of Object.values(p.strategyPolicies))Object.assign(c,{partialAtR:.75,partialFraction:.35,remainingFraction:.65,targetR:1.25,breakEvenAtR:.75,maxHoldingMinutes:180});return p;}
function position(strategy,mode='PAPER',side='LONG',snapshot=currentPolicy()){
 const sign=side==='LONG'?1:-1,c=snapshot.strategyPolicies[strategy];
 return row({id:1,symbol:'TESTUSDT',strategy,mode,side,managedByBot:true,status:'OPEN_PROTECTED',entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,
  targetPrice:100+sign*2*c.targetR,quantity:100,remainingQuantity:100,initialRiskUsd:200,plannedRiskUsd:200,entryFee:4.5,fees:4.5,funding:0,
  partialTaken:false,openedAt:new Date(at-30000),thesis:{entryFilledAt:new Date(at).toISOString(),liveFeeEstimate:{ratePct:.06}},
  policySnapshot:structuredClone(snapshot),exchangeSnapshot:exchange,exitState:{},highestPrice:100,lowestPrice:100});
}
test('factory, fallback, new installation preview and validation agree on the three experimental profiles',()=>{
 for(const p of [currentPolicy(),service('policy').mergePolicy({...currentPolicy(),strategyPolicies:undefined}),{...currentPolicy(),...update.configuration({})}]){
  assert.deepEqual(service('policy-validation').policyIssues(p),[]);assert.equal(update.readiness(p).ready,true);
  for(const name of names){const c=p.strategyPolicies[name];assert.deepEqual(keys.map(k=>c[k]),expected[name]);
   assert.equal(c.breakEvenEnabled,true);assert.equal(c.breakEvenAfterPartial,true);assert.equal(c.breakEvenStopR,0);assert.equal(c.breakEvenAtR,c.partialAtR);
   assert.equal(c.timeStopEnabled,true);assert.equal(c.trailingAtR,0);assert.equal(c.strictHoldingLimit,true);assert.equal(c.minScore,name==='MEAN_REVERSION'?68:70);}
 }
});
for(const legacy of [false,true])test(`saved uniform profile survives merge and preview, obsolete marker=${legacy}`,()=>{
 const saved=oldPolicy();if(legacy){saved.strategyModel='DYNAMIC_INTRADAY_V1';saved.algorithmContract={entryPlanConstruction:'OLD'};}
 saved.strategyPolicies.MEAN_REVERSION.timeStopEnabled=false;
 const before=JSON.stringify(saved),merged=service('policy').mergePolicy(saved),preview=update.configuration(saved);
 for(const name of names)for(const key of plan.fields){assert.equal(merged.strategyPolicies[name][key],saved.strategyPolicies[name][key]);assert.equal(preview.strategyPolicies[name][key],saved.strategyPolicies[name][key]);}
 assert.equal(JSON.stringify(saved),before);
});
test('even obsolete factory-like exit values are explicit settings; missing complements alone can be derived',()=>{
 const saved=oldPolicy();saved.strategyModel='OLD';Object.assign(saved.strategyPolicies.BREAKOUT,{partialFraction:.3,remainingFraction:.7,targetR:2,maxHoldingMinutes:333});
 const copy=structuredClone(saved),preview=update.configuration(saved);
 assert.equal(preview.strategyPolicies.BREAKOUT.targetR,2);assert.equal(preview.strategyPolicies.BREAKOUT.maxHoldingMinutes,333);assert.deepEqual(saved,copy);
 delete saved.strategyPolicies.BREAKOUT.remainingFraction;delete saved.strategyPolicies.BREAKOUT.breakEvenAtR;
 assert.equal(update.configuration(saved).strategyPolicies.BREAKOUT.remainingFraction,.7);
 assert.equal(update.configuration(saved).strategyPolicies.BREAKOUT.breakEvenAtR,.75);
});
test('independent edits retain other strategies, entry thresholds and financial limits; invalid plans still fail',()=>{
 const p=currentPolicy(),before=structuredClone(p),edited=update.updatedPolicy(p,{strategyPolicies:{MEAN_REVERSION:{partialAtR:.65,breakEvenAtR:.65,partialFraction:.4,remainingFraction:.6,targetR:1.4,maxHoldingMinutes:70}}});
 assert.deepEqual(edited.strategyPolicies.TREND_PULLBACK,p.strategyPolicies.TREND_PULLBACK);assert.deepEqual(edited.strategyPolicies.BREAKOUT,p.strategyPolicies.BREAKOUT);
 for(const k of ['minScore','maxDailyLossPct','maxRiskPerTradePct','maxLeverage'])assert.equal(edited[k],p[k]);
 for(const k of ['oversold','overbought','trailMin','trailMed','trailMax'])assert.equal(edited.strategyPolicies.MEAN_REVERSION[k],p.strategyPolicies.MEAN_REVERSION[k]);
 for(const bad of [{partialAtR:1.2},{partialFraction:.6},{breakEvenAfterPartial:false},{breakEvenStopR:.6},{maxHoldingMinutes:0},{timeStopEnabled:'true'}])
  assert.throws(()=>update.updatedPolicy(p,{strategyPolicies:{MEAN_REVERSION:bad}}),{code:'INVALID_POLICY'});
 assert.deepEqual(p,before);
});
for(const name of names)for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])test(`${name} ${mode} ${side}: weighted Score, cost plan, lot quantities and native TP share the effective policy`,()=>{
 const p=currentPolicy(),sign=side==='LONG'?1:-1,c=p.strategyPolicies[name],op={strategy:name,symbol:'TESTUSDT',direction:side,entryReference:100,stopPrice:100-sign*2,
  exitTargetConstraint:{price:100+sign*2*c.targetR,knownAt:at-1,observedAt:at},referenceTarget:100+sign*2*c.targetR,targetCandidates:[100+sign*2*c.targetR],expectedRR:c.targetR,spreadPct:.01,quoteVolume:1e9,volatility:1,funding:0,
  featuresSnapshot:{exchangeFilters:exchange.filters,'5m':{volumeRatio:2}}};
 const context={quantity:100,exchange,now:at},econ=service('live-fees').economicViability(op,p,{mode,...context});assert.equal(econ.accepted,true,econ.reason);
 const score=service('scoring').score(op,{policy:p,mode,economicContext:context}),e=econ.evidence;
 assert.equal(score.scoreEconomics.netTargetR,e.expectedNetTargetR);assert.equal(score.scoreEconomics.targetPrice,e.targetPrice);
 assert.equal(e.exitPlan.legs[0].quantity,expected[name][1]*100);assert.equal(e.exitPlan.legs[1].quantity,expected[name][2]*100);
 assert.equal(e.targetPrice,service('live-orders').initialTarget(e.expectedEntryPrice,op.stopPrice,side,p,name,exchange,op.referenceTarget,op.exitTargetConstraint));
 assert.equal(e.exitPlan.partialAtR,expected[name][0]);assert.equal(e.exitPlan.costAdjustedBreakEvenPrice,Number(service('binance').quantize(e.expectedEntryPrice+sign*service('live-fees').breakEvenBuffer({strategy:name,side,entryPrice:e.expectedEntryPrice,stopPrice:op.stopPrice,quantity:100,remainingQuantity:100*(1-c.partialFraction),entryFee:e.expectedEntryFeeUsd,policySnapshot:p,thesis:{opportunity:op,liveFeeEstimate:{ratePct:e.feeRatePct}}}),exchange.tick,'round')));
 assert.equal(score.expectedRR,c.targetR);assert.ok(e.expectedNetTargetR<e.grossRiskReward);
});
test('smaller MR goals cannot bypass canonical negative-net admission',()=>{
 const p=currentPolicy(),op={strategy:'MEAN_REVERSION',direction:'LONG',entryReference:100,stopPrice:99.99,referenceTarget:101,targetCandidates:[101],spreadPct:.01,quoteVolume:1e9,funding:0,featuresSnapshot:{exchangeFilters:exchange.filters}};
 const e=service('live-fees').economicViability(op,p,{mode:'PAPER',quantity:100,exchange,now:at});assert.equal(e.accepted,false);
 assert.equal(service('scoring').score(op,{economicResult:e}).scoreBreakdown.rewardRisk,0);
});
for(const name of names)for(const mode of ['PAPER','LIVE'])test(`${name} ${mode}: snapshot deadline survives restart and starts at the confirmed fill`,()=>{
 const p=position(name,mode),rules=p.policySnapshot.strategyPolicies[name],duration=expected[name][4]*60000;
 for(const manager of [new Exit({}),new Exit({})])for(const value of [-1,0,2]){
  assert.equal(manager.holdingDue(p,rules,value,at+duration-1),false);
  assert.equal(manager.holdingDue(p,rules,value,at+duration),true);
 }
 const restored=JSON.parse(JSON.stringify(p)),level=service('paper-recovery').recoveryLevels(restored).find(l=>l.kind==='MAX_HOLDING_TIME');
 assert.equal(Date.parse(level.at),at+duration);
 const old=position(name,mode,'LONG',oldPolicy()),oldRules=old.policySnapshot.strategyPolicies[name];
 assert.equal(new Exit({}).holdingDue(old,oldRules,0,at+60*60000),false);assert.equal(new Exit({}).holdingDue(old,oldRules,0,at+180*60000),true);
});
for(const name of names)for(const mode of ['PAPER','LIVE'])test(`${name} ${mode}: real opening adapter freezes all management fields before later edits`,async()=>{
 const p=currentPolicy(),c=p.strategyPolicies[name],original=structuredClone(p),op={strategy:name,symbol:'TESTUSDT',direction:'LONG',entryReference:100,stopPrice:98,invalidationPrice:98,
  exitTargetConstraint:{price:100+2*c.targetR,knownAt:at-1,observedAt:at},referenceTarget:100+2*c.targetR,targetCandidates:[100+2*c.targetR],funding:0,spreadPct:.01,quoteVolume:1e9,featuresSnapshot:{exchangeFilters:exchange.filters},localSetup:{model:service('scalping').MODEL,strategyRevision:p.strategyRevision,entryContract:p.algorithmContract.entryPlanConstruction}};
 resetModels({Position:{count:async()=>0,create:async values=>row({id:1,...values})},Order:{findAll:async()=>[]},Configuration:{findOne:async()=>({paperGeneration:1})}});
 const execution=new(service('execution'))(noNetwork,{add:async()=>{}},noNetwork);execution.openPaper=async()=>{};execution.openLive=async()=>{};
 const opened=await execution.open(op,{quantity:100,notional:10000,margin:10000,leverage:1,riskUsd:200},p,mode,exchange);
 p.strategyPolicies[name].maxHoldingMinutes=5;p.strategyPolicies[name].targetR=3;p.strategyPolicies[name].partialFraction=.1;
 const restarted=JSON.parse(JSON.stringify(opened));assert.deepEqual(restarted.policySnapshot,original);
});
for(const name of names)for(const mode of ['PAPER','LIVE'])test(`${name} ${mode}: actual manager dispatches TIME_STOP at its confirmed-fill deadline`,async()=>{
 const p=position(name,mode),deadline=at+expected[name][4]*60000,calls=[];
 resetModels({Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p}});
 const execution={closePaper:async(_p,_price,reason)=>{calls.push(reason);p.status='CLOSED';return true;},closeLive:async(_p,reason)=>{calls.push(reason);p.status='CLOSED';return true;}};
 const manager=new Exit(execution,{add:async()=>{}});manager.flush=async()=>{};manager.recoveryGate=async()=>false;manager.applyFunding=async p=>p;
 await manager.onPrice(p.symbol,100,deadline-1);assert.deepEqual(calls,[]);
 await manager.onPrice(p.symbol,100,deadline);assert.deepEqual(calls,['TIME_STOP']);
});
for(const name of names)for(const mode of ['PAPER','LIVE'])for(const confirmed of [false,true])test(`${name} ${mode}: BE waits for confirmed partial and confirmed replacement, partial confirmed=${confirmed}`,async()=>{
 const p=position(name,mode),rules=p.policySnapshot.strategyPolicies[name],calls=[];
 resetModels({Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>[p],findByPk:async()=>p}});
 const partial=async(_p,fraction)=>{calls.push(['PARTIAL',fraction]);if(confirmed){p.partialTaken=true;p.remainingQuantity=100*(1-fraction);}return confirmed;};
 const replace=async(_p,next)=>{assert.equal(p.partialTaken,true);assert.notEqual(p.exitState.breakEven?.applied,true);calls.push(['REPLACE',next]);p.currentStop=next;p.exitState.breakEven={...p.exitState.breakEven,applied:true};};
 const execution={closePaper:async(p,_price,reason,fraction)=>{assert.equal(reason,'PARTIAL_TAKE_PROFIT');return partial(p,fraction);},closeLiveFraction:partial,replaceLiveStop:replace};
 const manager=new Exit(execution,{add:async()=>{}});manager.flush=async()=>{};manager.recoveryGate=async()=>false;manager.applyFunding=async p=>p;manager.retainBreakEven=async()=>{};manager.observePartial=async()=>{};manager.updatePaperStop=replace;
 await manager.onPrice(p.symbol,100+2*rules.partialAtR-.001,at+1000);assert.equal(calls.length,0);
 await manager.onPrice(p.symbol,100+2*rules.partialAtR+.001,at+1001);
 assert.deepEqual(calls[0],['PARTIAL',expected[name][1]]);assert.equal(calls.filter(c=>c[0]==='REPLACE').length,confirmed?1:0);
 assert.equal(service('stop-improvement').breakEvenApplied(p),confirmed);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: explicit profile save and full-default restore use existing guarded persistence, no financial reset`,async()=>{
 const old=oldPolicy(),snapshot=structuredClone(old),bot=row({mode,state:'STOPPED',revision:7,policy:old,paperBalance:9689.84782766,paperInitialEquity:10000,paperGeneration:1,environmentPolicies:{OTHER:{policy:oldPolicy()}}}),events=[];
 bot.environmentPolicies={...service('shared-strategy-policy').initial(bot.policy),...bot.environmentPolicies};
 const baseline=JSON.stringify({balance:bot.paperBalance,initial:bot.paperInitialEquity,generation:bot.paperGeneration,other:bot.environmentPolicies.OTHER});
 resetModels({sequelize:{transaction:fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},Order:{findAll:async()=>[]},Position:{count:async()=>0},Event:{create:async e=>events.push(e)}});
 const engine={execution:{},strategies:{contexts:new Map(),invalidate(){}},opportunities:new Map()};
 await update.updateStrategies(engine,{mode,revision:7,confirmation:'UPDATE STRATEGIES',policy:{strategyPolicies:Object.fromEntries(names.map(name=>[name,{...plan.plans[name]}]))}});
 for(const name of names)assert.deepEqual(keys.map(k=>bot.policy.strategyPolicies[name][k]),expected[name]);
 for(const key of ['minScore','maxDailyLossPct','maxRiskPerTradePct','maxLeverage','allocatedCapital'])assert.equal(bot.policy[key],snapshot[key]);
 await service('restore-defaults').restoreDefaults(engine,{mode,revision:8,confirmation:'RESTORE DEFAULTS'});
 for(const name of names){const values=[...expected[name]];if(mode==='PAPER'&&name==='MEAN_REVERSION'){values[1]=.1;values[2]=.9;}assert.deepEqual(keys.map(k=>bot.policy.strategyPolicies[name][k]),values);}
 assert.equal(JSON.stringify({balance:bot.paperBalance,initial:bot.paperInitialEquity,generation:bot.paperGeneration,other:bot.environmentPolicies.OTHER}),baseline);
 assert.ok(events.every(e=>e.metadata.financialReset===false));assert.equal(snapshot.strategyPolicies.MEAN_REVERSION.maxHoldingMinutes,180);
});
