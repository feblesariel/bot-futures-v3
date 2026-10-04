const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const {StrategyEngine}=service('strategies');
const {mergePolicy}=service('policy');
const {calculate,calculateStructure}=service('features');
const {classify}=service('regime');
const {score}=service('scoring');
const {volumeEvidence}=service('alpha');
const ExitManager=service('exit'),Learning=service('learning');
const {confidence}=service('learning-confidence');
const {observeExcursion,marketFactorDiagnostics}=service('trade-analytics');
const {policyIssues}=service('policy-validation');
const start=Date.UTC(2025,0,1)+60000;
const trend={name:'TREND_UP',confidence:85,regimeQuality:80,volatility:'NORMAL'};
const market={settlementAsset:'USDT',quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0};
function policy(strategy='TREND_PULLBACK',patch={}){
 return mergePolicy({strategyEngineVersion:'3.1',...patch,strategyPolicies:Object.fromEntries(['TREND_PULLBACK','BREAKOUT','MEAN_REVERSION'].map(name=>[name,{enabled:name===strategy,...patch.strategyPolicies?.[name]}]))});
}
function features(price=101.2){
 const context={close:price,open:100,high:102,low:99,ema20:101.1,ema50:99,ema20Slope:.3,atr:2,atrPct:1,atrPercentile:50,relativeAtrPercentile:50,emaSeparationAtr:1.05,directionalEfficiency:.8,rsi:55,roc5:.3,volumeRatio:1,volumeRatioRaw:1,openTime:start-60000,rangeHigh:101,rangeLow:95,recentLow:99,recentHigh:103,higherLow:true,lowerHigh:false,compression:.6,atrExpansionRatio:1.3,currentAtr:2,referenceAtr:2/1.3,bodyToRange:.8,closeLocation:.9,returns:[]};
 return {'5m':{...context,ema20:100.9},'15m':{...context},'1h':{...context},'4h':{...context}};
}
function tp(engine=new StrategyEngine(),p=policy(),side='LONG'){
 const f=features(),regime=side==='LONG'?trend:{...trend,name:'TREND_DOWN'};
 const set=price=>{for(const frame of Object.values(f))frame.close=side==='LONG'?price:200-price;if(side==='SHORT')for(const frame of Object.values(f))Object.assign(frame,{ema20:200-101.1,ema50:101,roc5:-.3,rsi:45,recentHigh:101,recentLow:97,higherLow:false,lowerHigh:true});if(side==='SHORT')f['5m'].ema20=99.1;};
 set(102);engine.detect('TESTUSDT',regime,f,market,p,start);
 set(100.5);f['5m'].roc5=side==='LONG'?-.2:.2;engine.detect('TESTUSDT',regime,f,market,p,start+30000);
 set(101.2);f['5m'].roc5=side==='LONG'?.3:-.3;
 const detected=engine.detectDetailed('TESTUSDT',regime,f,market,p,start+90000);
 const confirmed=engine.detect('TESTUSDT',regime,f,market,p,start+105000)[0];
 return {engine,p,f,regime,detected,op:confirmed,now:start+105000};
}
function breakout(p=policy('BREAKOUT'),f=features()){
 const engine=new StrategyEngine();engine.detect('TESTUSDT',trend,f,market,p,start);
 return {engine,p,f,op:engine.detect('TESTUSDT',trend,f,market,p,start+15000)[0],now:start+15000};
}
test('Structural entry, stop and target remain fixed; quality score uses seven components',()=>{
 for(const [side,entry,stop,target]of [['LONG',101.2,98.1,108.02000000000002],['SHORT',98.8,101.9,91.97999999999998]]){
  const x=tp(undefined,undefined,side),s=score(x.op);assert.equal(x.op.entryReference,entry);assert.equal(x.op.stopPrice,stop);assert.equal(x.op.targetCandidates[0],target);assert.equal(s.score,78.64);assert.equal(Object.values(s.scoreBreakdown.weights).reduce((a,b)=>a+b,0),100);
 }
 const b=breakout();assert.equal(b.op.entryReference,101.2);assert.equal(b.op.stopPrice,99.8);assert.equal(b.op.targetCandidates[0],104.42000000000002);assert.equal(score(b.op).score,72.29);
});
test('legacy engine policy or opportunity cannot reach Futures execution or persistence',async()=>{
 const Execution=service('execution'),execution=new Execution(noNetwork,noNetwork,noNetwork);resetModels();
 for(const mode of ['PAPER','LIVE'])for(const [op,p]of [[{strategyEngineVersion:'3'},policy()],[{}, {...policy(),strategyEngineVersion:'3'}]])await assert.rejects(execution.open(op,{},p,mode,noNetwork),{code:'REJECTED_ENGINE_VERSION'});
 assert.equal(execution.lock,false);
});
test('V3 Pro is the only engine; legacy config cannot skip real pullback confirmation',()=>{
 const baseline=new StrategyEngine().detect('TESTUSDT',trend,features(),market,mergePolicy(),start);
 assert.equal(baseline.length,0); assert.equal(mergePolicy({strategyEngineVersion:'3'}).strategyEngineVersion,'3.1');
 assert.equal(new StrategyEngine().detect('TESTUSDT',trend,features(),market,policy(),start).length,0);
 const a=mergePolicy({strategyEngineVersion:'3.1'}),b=mergePolicy();
 for(const key of ['maxRiskPerTradePct','maxTotalOpenRiskPct','maxDirectionalRiskPct','maxStrategyRiskPct','maxCorrelatedRiskPct','maxSymbolRiskPct','maxDailyLossPct','maxWeeklyLossPct','maxDrawdownPct','maxLeverage','maxOpenPositions','minimumEffectiveRiskFraction','liquidationSafetyMultiple'])assert.equal(a[key],b[key],key);
 assert.equal(policyIssues(a).length,0);
});
test('Alpha requires an observed correction, subsequent recovery and persistence, LONG and SHORT',()=>{
 for(const side of ['LONG','SHORT']){const x=tp(undefined,undefined,side);assert.equal(x.detected.opportunities.length,0);assert.equal(x.detected.outcomes.find(o=>o.strategy==='TREND_PULLBACK').status,'DETECTED');assert.ok(x.op);assert.equal(x.op.direction,side);assert.equal(x.op.signalStage,'CONFIRMED');assert.ok(x.op.setupTrace.recoveryEventAt>x.op.setupTrace.pullbackStartedAt);assert.ok(x.op.setupTrace.depthAtr>=.35);assert.equal(x.op.setupTrace.confirmationAt,x.now);}
});
test('structural swing is strict by default and EMA50 fallback is explicitly opt-in',()=>{
 const x=tp();x.f['15m'].higherLow=false;
 const before=JSON.stringify(x.engine.alphaPending);
 assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,x.now).valid,false);
 const fallback=policy('TREND_PULLBACK',{strategyPolicies:{TREND_PULLBACK:{requireStructuralSwing:false,allowEma50StructureFallback:true}}});
 assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,fallback,x.now).valid,true);
 assert.equal(JSON.stringify(x.engine.alphaPending),before);
});
test('volume pace waits for reliable elapsed time and treats complete candles as raw volume',()=>{
 const c=policy().strategyPolicies.TREND_PULLBACK,m={openTime:start,volumeRatioRaw:.3};
 assert.equal(volumeEvidence(m,c,start+1000).pace,null);
 assert.ok(Math.abs(volumeEvidence(m,c,start+60000).pace-1.5)<1e-12);
 assert.equal(volumeEvidence(m,c,start+300000).pace,.3);
});
test('lost intrabar condition resets persistence; revalidation does not mutate lifecycle or snapshots',()=>{
 const x=tp(),saved=structuredClone(x.op),state=structuredClone([...x.engine.alphaPending]);
 assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,x.now).opportunity.signalStage,'EXECUTABLE');
 assert.deepEqual(x.op,saved);assert.deepEqual([...x.engine.alphaPending],state);
 x.f['5m'].roc5=-.1;assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,x.now+1).status,'REJECTED_SETUP_NO_LONGER_VALID');
 x.engine.detect('TESTUSDT',trend,x.f,market,x.p,x.now+1);x.f['5m'].roc5=.3;
 assert.equal(x.engine.detect('TESTUSDT',trend,x.f,market,x.p,x.now+2).length,0);
 assert.equal(x.engine.detect('TESTUSDT',trend,x.f,market,x.p,x.now+15002).length,1);
});
test('candle-close confirmation uses closed evidence even while the current candle is open',()=>{
 const p=policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{confirmationMode:'CANDLE_CLOSE'}}}),f=features();
 f['5m'].openTime=start;f['5mClosed']={...f['5m'],volumeRatioRaw:2,openTime:start-300000};
 const engine=new StrategyEngine(),op=engine.detect('TESTUSDT',trend,f,market,p,start)[0];
 assert.ok(op);assert.equal(op.confirmation.candleClosedAt,start);
 assert.equal(engine.revalidateOpportunity(op,trend,f,p,start+1000).valid,true);
 f['5m'].close=100;assert.equal(engine.revalidateOpportunity(op,trend,f,p,start+1000).valid,false);
});
test('breakout hard gates retain compression, participation, direction and extension',()=>{
 const x=breakout();assert.ok(x.op);assert.equal(x.op.breakoutEvidence.referenceAtr,x.f['5m'].referenceAtr);
 for(const [frame,key,value] of [['15m','compression',1.1],['5m','volumeRatioRaw',.01],['5m','close',110],['5m','close',100]]){
  const changed=structuredClone(x.f);changed[frame][key]=value;
  assert.equal(x.engine.revalidateOpportunity(x.op,trend,changed,x.p,x.now).valid,false,key);
 }
 assert.equal(x.engine.revalidateOpportunity(x.op,{...trend,name:'UNCERTAIN'},x.f,x.p,x.now).valid,false);
});
test('runner safety target cannot conceal deteriorated reference reward/risk',()=>{
 const p=policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER'}}}),x=breakout(p);
 assert.equal(x.op.exitPolicy.targetR,8);assert.equal(x.op.exitPolicy.hardStopRequired,true);assert.equal(x.op.scoreExpectedRR,2.3);
 x.f['5m'].close=x.op.referenceTarget-.1;
 assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,p,x.now).valid,false);
});
test('relative ATR uses each historical close; baseline feature and future invariance are retained',()=>{
 const rows=Array.from({length:90},(_,i)=>({openTime:start+i*300000,open:100+i,high:102+i,low:99+i,close:101+i,volume:100}));
 const now=rows.at(-1).openTime+300000,f=calculate(rows,{now}),old=calculateStructure(rows);
 assert.equal(f.atrPercentile,old.atrPercentile);assert.notEqual(f.relativeAtrPercentile,f.atrPercentile);assert.equal(f.relativeATR,f.atr/f.close);
 assert.deepEqual(calculate([...rows,{...rows.at(-1),openTime:now+300000,close:99999,high:99999}],{now}),f);
 assert.ok(f.directionalEfficiency>=0&&f.directionalEfficiency<=1);assert.equal(f.directionalEfficiency,1);assert.equal(f.bodyToRange,1/3);
});
test('Alpha regime quality is continuous; weak or contradictory trend evidence is uncertain',()=>{
 const p=policy(),f=features();assert.equal(classify(f,p).name,'TREND_UP');
 f['1h'].directionalEfficiency=0;f['4h'].directionalEfficiency=0;assert.equal(classify(f,p).name,'UNCERTAIN');
 f['4h'].ema20=98;f['4h'].ema20Slope=-2;assert.equal(classify(f,p).name,'UNCERTAIN');
});
test('dynamic score discriminates setups within a strategy, is deterministic and bounded',()=>{
 const x=breakout(),weak=structuredClone(x.f);weak['15m'].compression=.84;weak['5m'].bodyToRange=.51;weak['5m'].closeLocation=.71;weak['5m'].volumeRatioRaw=.8;
 const a=x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,x.now).opportunity,b=x.engine.revalidateOpportunity(x.op,trend,weak,x.p,x.now).opportunity;
 assert.ok(b);assert.ok(score(a).score>score(b).score);assert.deepEqual(score(a),score(a));
 for(const op of [a,b,{...a,setupQuality:999,momentumQuality:-99}])assert.ok(score(op).score>=0&&score(op).score<=100);
});
test('identical snapshot/policy/abstract state gives identical PAPER/LIVE pre-execution decision',()=>{
 for(const strategy of ['TREND_PULLBACK','BREAKOUT']){
  const a=strategy==='BREAKOUT'?breakout(policy(strategy,{mode:'PAPER'})):tp(undefined,policy(strategy,{mode:'PAPER'}));
  const b=strategy==='BREAKOUT'?breakout(policy(strategy,{mode:'LIVE'})):tp(undefined,policy(strategy,{mode:'LIVE'}));
  const stable=op=>{const {id,...rest}=op;return rest;};
  assert.deepEqual(stable(score(a.op)),stable(score(b.op)));
  assert.deepEqual(stable(a.engine.revalidateOpportunity(a.op,trend,a.f,a.p,a.now).opportunity),stable(b.engine.revalidateOpportunity(b.op,trend,b.f,b.p,b.now).opportunity));
 }
});
test('cluster confidence is deterministic and weak or overlapping evidence cannot produce adjustment',()=>{
 const items=Array.from({length:40},(_,i)=>({symbol:'TEST',closedAt:new Date(start+i*86400000),realizedR:i%2?1:-1}));
 assert.deepEqual(confidence(items,90,start+50*86400000),confidence([...items].reverse(),90,start+50*86400000));
 const l=new Learning(),op={strategyEngineVersion:'3.1',strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'};
 const evidence={key:'strategy:TREND_PULLBACK',strategyEngineVersion:'3.1',confidenceAware:true,eligibleForAdjustment:true,count:100,effectiveSampleSize:80,clusterCount:40,weightedExpectancyR:1,confidenceInterval:[-.2,1.2]};
 assert.equal(l.adjustment([evidence],op).points,0);
 assert.equal(l.adjustment([{...evidence,confidenceInterval:[.2,1.2]}],op).points,3);
 assert.equal(l.adjustment([{...evidence,weightedExpectancyR:-3,confidenceInterval:[-4,-2]}],op).points,-5);
 assert.equal(l.adjustment([{...evidence,clusterCount:1,confidenceInterval:[.2,1.2]}],op).points,0);
 assert.equal(l.adjustment([{...evidence,strategyEngineVersion:'3'}],op).points,0);
});
test('Learning queries segregate version before window limit and retain environment/settlement',async()=>{
 const queries=[];resetModels({Configuration:{findOne:async()=>({paperGeneration:7})},Position:{findAll:async q=>{queries.push(q);return [row({strategy:'TREND_PULLBACK',mode:q.where.mode,versionSnapshot:{strategyEngineVersion:'3'}}),row({strategy:'TREND_PULLBACK',mode:q.where.mode,versionSnapshot:{strategyEngineVersion:'3.1'}})];}}});
 const l=new Learning();for(const mode of ['PAPER','LIVE']){const rows=await l.closedTrades({...policy(),mode,settlementAsset:'USDC'});assert.equal(rows.length,1);assert.equal(rows[0].versionSnapshot.strategyEngineVersion,'3.1');}
 assert.equal(queries[0].where.paperGeneration,7);assert.equal(queries[0].where.settlementAsset,'USDC');assert.equal(queries[1].where.mode,'LIVE');assert.ok(JSON.stringify(queries[0].where[require('sequelize').Op.and]).includes('3.1'));
});

test('productive Learning stats use an outcome aggregator with version/environment/currency isolation',async()=>{
 const p=policy('BREAKOUT',{mode:'PAPER',settlementAsset:'USDC'}),l=new Learning(),now=start+20*86400000;
 const items=Array.from({length:12},(_,i)=>row({symbol:'TESTUSDC',strategy:'BREAKOUT',side:'LONG',mode:'PAPER',settlementAsset:'USDC',closedAt:new Date(start+i*86400000),netPnl:1,realizedR:.5,versionSnapshot:{strategyEngineVersion:'3.1'},thesis:{opportunity:{regime:'TREND_UP',score:85,volatility:1}}}));
 const expected=l.statistics(items,5,p,{},now),original=Date.now;
 resetModels({Configuration:{findOne:async()=>({paperGeneration:1})},Position:{findAll:async()=>items}});
 try{Date.now=()=>now;assert.deepEqual(await l.stats(5,p),expected);}finally{Date.now=original;}
 assert.equal(expected.find(g=>g.key==='strategy:BREAKOUT').count,12);assert.equal(expected.find(g=>g.key==='strategy:BREAKOUT').clusterCount,12);
 const incompatible=[{...items[0],versionSnapshot:{strategyEngineVersion:'3'}},{...items[0],mode:'LIVE'},{...items[0],settlementAsset:'USDT'},{...items[0],closedAt:new Date(now+1)}];
 assert.deepEqual(l.statistics([...items,...incompatible],5,p,{},now),expected);
 assert.equal(l.statistics([],5,p,{},now).length,0);
});
test('excursion milestones retain first crossing, max MFE/MAE and giveback across restart',()=>{
 let state=observeExcursion(null,{price:99,entry:100,stop:98,openedAt:start,at:start+1000});
 state=observeExcursion(state,{price:108,entry:100,stop:98,openedAt:start,at:start+5000,partial:true,target:108});
 const restored=structuredClone(state);state=observeExcursion(restored,{price:102,entry:100,stop:98,openedAt:start,at:start+10000});
 assert.equal(state.reachedR[4],start+5000);assert.equal(state.timings.timeTo1R,5);assert.equal(state.maxMaeR,.5);assert.equal(state.maxMfeR,4);assert.equal(state.givebackR,3);assert.equal(state.timings.timeToPartial,5);assert.equal(state.timings.timeToTarget,5);
});
test('factor analytics align timestamps and remain descriptive without changing risk budgets',()=>{
 const returns=Array.from({length:25},(_,i)=>({time:start+i*300000,value:(i%5-2)/100})),map=new Map([['BTCUSDT',{'5m':{returns}}],['TESTUSDT',{'5m':{returns:returns.map(r=>({...r,value:r.value*2}))}}]]);
 const d=marketFactorDiagnostics(map);assert.equal(d.rows.find(r=>r.symbol==='TESTUSDT').beta,2);assert.equal(d.riskBudgetEffect,'NONE');assert.equal(marketFactorDiagnostics(new Map()).status,'INSUFFICIENT_DATA');
});
test('MR keeps its RSI lifecycle and requires persistent recovery before execution',()=>{
 const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL'};
 f['5m'].open=101;f['15m'].rangeLow=90;
 const tick=(rsi,at)=>{f['5m'].rsi=rsi;return engine.detect('TESTUSDT',regime,f,market,p,at);};
 tick(70,start);tick(76,start+1000);tick(84,start+2000);
 assert.equal(engine.context('TESTUSDT').status,'EXTREME_ARMED');
 assert.equal(tick(76,start+3000).length,0);
 const op=tick(76,start+18000)[0];assert.ok(op);assert.equal(op.direction,'SHORT');assert.equal(op.meanReversionEvidence.extremeRsi,84);
 f['5m'].rsi=82;assert.equal(engine.revalidateOpportunity(op,regime,f,p,start+19000).valid,false);
 assert.equal(engine.revalidateOpportunity(op,trend,f,p,start+19000).valid,false);
});
function managedRunner(mode){
 const p=row({id:1,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy:'BREAKOUT',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:116,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(start),policySnapshot:policy('BREAKOUT',{paperFeePct:0,strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',trailingAtr:1,timeStopHours:0}}}),thesis:{orderNamespace:'alpha-test'},entryFee:0,exitState:{targetPolicy:{mode:'PARTIAL_RUNNER',hardTargetRole:'SAFETY'},stopUpdates:[]}});
 const calls=[],events={add:async()=>{}},execution=new (service('execution'))(noNetwork,events,{send:async()=>{}});
 resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p},Order:{findAll:async()=>[],update:async()=>{}}});
 execution.closePaper=async(position,price,reason,fraction=1)=>{calls.push({reason,fraction});await position.update({remainingQuantity:position.remainingQuantity*(1-fraction),partialTaken:fraction<1||position.partialTaken,status:fraction<1?'OPEN_PROTECTED':'CLOSED'});};
 execution.binance={qQty:async(symbol,qty)=>String(qty)};
 execution.order=async(position,kind,params)=>{assert.equal(kind,'PARTIAL');assert.equal(params.type,'MARKET');assert.equal(params.reduceOnly,true);calls.push({reason:'PARTIAL_TAKE_PROFIT',fraction:Number(params.quantity)/Number(position.remainingQuantity)});return {remote:{status:'FILLED',executedQty:params.quantity}};};
 execution.replaceLiveStop=async(position,next,reason)=>{assert.ok(next>Number(p.currentStop));calls.push({reason});await p.update({currentStop:next,exitState:{...p.exitState,stopUpdates:[...p.exitState.stopUpdates,{price:next,reason}]}});};
 return {p,calls,execution,manager:new ExitManager(execution,events)};
}
test('productive PAPER runner takes a single partial, protects and trails beyond the traditional target after restart',async()=>{
 const x=managedRunner('PAPER');await x.manager.onPrice(x.p.symbol,102,start+1000,{'15m':{atr:.5}});
 assert.equal(x.calls.length,1);assert.equal(x.p.partialTaken,true);assert.equal(x.p.currentStop,100);assert.equal(x.p.exitState.excursion.timings.timeToPartial,1);
 const restarted=new ExitManager(x.execution,{add:async()=>{}});
 await restarted.onPrice(x.p.symbol,105,start+2000,{'15m':{atr:.5}});
 assert.equal(x.calls.length,1);assert.equal(x.p.status,'OPEN_PROTECTED');assert.equal(x.p.currentStop,104.5);assert.equal(x.p.policySnapshot.strategyEngineVersion,'3.1');
 await restarted.onPrice(x.p.symbol,104,start+3000,{'15m':{atr:.5}});
 assert.equal(x.calls.at(-1).reason,'TRAILING_STOP');assert.equal(x.p.status,'CLOSED');
});
test('productive LIVE runner uses existing reduce-only partial and confirmed stop replacement, retaining snapshot on restart',async()=>{
 const x=managedRunner('LIVE');await x.manager.onPrice(x.p.symbol,102,start+1000,{'15m':{atr:.5}});
 assert.equal(x.calls.length,1);assert.equal(x.p.status,'RECONCILING');assert.equal(x.p.partialTaken,true);assert.equal(x.p.currentStop,98);
 // Mock reconciliation confirms the remaining quantity and hard protections.
 await x.p.update({status:'OPEN_PROTECTED'});
 const restarted=new ExitManager(x.execution,{add:async()=>{}});
 await restarted.onPrice(x.p.symbol,105,start+2000,{'15m':{atr:.5}});
 assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);
 assert.ok(x.calls.some(c=>c.reason==='BREAK_EVEN'));assert.ok(x.calls.some(c=>c.reason==='ATR_TRAILING'));assert.equal(x.p.currentStop,104.5);assert.equal(x.p.status,'OPEN_PROTECTED');
 assert.equal(restarted.runnerReady({...x.p,partialTaken:false},x.p.policySnapshot.strategyPolicies.BREAKOUT),false);
 assert.equal(restarted.runnerReady({...x.p,currentStop:99},x.p.policySnapshot.strategyPolicies.BREAKOUT),false);
});
test('LIVE runner still confirms both hard SL and distant safety TP before OPEN_PROTECTED',async()=>{
 const Execution=service('execution'),{orderClientId}=service('live-orders'),p=managedRunner('LIVE').p,open=[],calls=[];
 let entered=false;
 const remote=()=>({symbol:p.symbol,positionAmt:entered?'10':'0',markPrice:'100'});
 const binance={assertTrading:async()=>{},positions:async()=>[remote()],account:async()=>({assets:[{asset:'USDT',availableBalance:'10000'}]}),positionMode:async()=>({dualSidePosition:false}),configure:async()=>{},qQty:async(s,q)=>String(q),validate:async()=>{},commissionRate:async()=>({takerCommissionRate:'0.0004'}),openOrders:async()=>open,orderByClientId:async(s,id)=>open.find(o=>o.clientOrderId===id),trades:async()=>{throw Error('mock accounting temporarily unavailable');}};
 const e=new Execution(binance,{add:async()=>{}},{send:async()=>{}},{validatePostFill:()=>({accepted:true,violations:[]})});
 e.order=async(position,kind,params)=>{calls.push(kind);if(kind==='ENTRY'){entered=true;return {remote:{orderId:'123',status:'FILLED',avgPrice:'100',executedQty:'10'},local:{id:1}};}const o={...params,symbol:p.symbol,status:'NEW',clientOrderId:orderClientId(p,kind),orderId:kind};open.push(o);return {remote:o,local:{id:2}};};
 const op={strategyEngineVersion:'3.1',symbol:p.symbol,direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[116],referenceTarget:104.6};p.settlementAsset='USDT';
 await e.openLive(p,op,{quantity:10,leverage:1,margin:1000},{filters:[{filterType:'PRICE_FILTER',tickSize:'.01'}]},{});
 assert.deepEqual(calls,['ENTRY','SL','TP']);assert.equal(p.status,'OPEN_PROTECTED');assert.equal(open[0].type,'STOP_MARKET');assert.equal(open[0].closePosition,true);assert.equal(Number(open[1].stopPrice),116);assert.equal(p.thesis.executionState.protectionsConfirmed,true);
});

test('LIVE runner never widens the newly confirmed BE stop when the ATR trailing candidate is weaker',async()=>{
 const x=managedRunner('LIVE');await x.p.update({partialTaken:true,remainingQuantity:6.7});
 await x.manager.onPrice(x.p.symbol,105,start+2000,{'15m':{atr:6}});
 assert.deepEqual(x.calls.map(c=>c.reason),['BREAK_EVEN']);assert.equal(x.p.currentStop,100.06);assert.equal(x.p.status,'OPEN_PROTECTED');
});

test('MR confirmation and stateless revalidation have PAPER/LIVE strategic parity',()=>{
 const result=mode=>{
  const engine=new StrategyEngine(),p=policy('MEAN_REVERSION',{mode}),f=features(100),regime={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL'};
  f['5m'].open=101;f['15m'].rangeLow=90;
  let op;for(const [rsi,elapsed] of [[70,0],[76,1000],[84,2000],[76,3000],[76,18000]]){f['5m'].rsi=rsi;op=engine.detect('TESTUSDT',regime,f,market,p,start+elapsed)[0];}
  assert.ok(op);const validated=engine.revalidateOpportunity(op,regime,f,p,start+18000);assert.equal(validated.valid,true);
  const decision=score(validated.opportunity);return {strategy:decision.strategy,direction:decision.direction,score:decision.score,breakdown:decision.scoreBreakdown,stop:decision.stopPrice,targets:decision.targetCandidates,exitPolicy:decision.exitPolicy,confirmation:decision.confirmation};
 };
 assert.deepEqual(result('PAPER'),result('LIVE'));
});
test('invalid runner policies cannot omit partial, BE, trailing, or safe hard target',()=>{
 for(const patch of [{partialAtR:0},{breakEvenAtR:0},{trailingAtR:0},{safetyTargetR:1}])assert.ok(policyIssues(policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',...patch}}})).length);
});
test('closed PAPER/LIVE analytics separate versions, keep pending outcomes out, and use actual recorded exit for giveback',()=>{
 const {closedVersionAnalysis}=service('trade-analytics'),p={symbol:'TEST',strategy:'BREAKOUT',side:'LONG',openedAt:new Date(start),closedAt:new Date(start+1000),entryPrice:100,stopPrice:98,quantity:10,exitPrice:102,mfe:60,mae:10,netPnl:10,realizedR:.5,thesis:{opportunity:{score:85}},versionSnapshot:{strategyEngineVersion:'3.1'}};
 for(const mode of ['PAPER','LIVE']){const result=closedVersionAnalysis([{...p,mode},{...p,mode,netPnl:null},{...p,mode,versionSnapshot:{strategyEngineVersion:'3'}}]);assert.equal(result['3.1'].count,2);assert.equal(result['3.1'].eligibleCount,1);assert.equal(result['3'].eligibleCount,1);assert.equal(result['3.1'].outcomeAnalysis.excursions.reached[3],1);assert.equal(result['3.1'].outcomeAnalysis.excursions.averageGivebackR,2);assert.equal(result['3.1'].outcomeAnalysis.excursions.timings[0].maeBeforeWinnerR,.5);}
});
test('PAPER/LIVE strategic selections restore their own policy without copying or mutating the other environment',()=>{
 const {contextPolicy}=service('policy-context'),paper=mergePolicy({strategyEngineVersion:'3.1'}),live=mergePolicy({strategyEngineVersion:'3',allocatedCapital:200});
 const bot={mode:'PAPER',policy:paper,environmentPolicies:{PAPER:{policy:paper},LIVE:{policy:live}}},original=structuredClone(bot);
 assert.equal(contextPolicy(bot,'LIVE').strategyEngineVersion,'3.1');assert.equal(contextPolicy(bot,'PAPER').strategyEngineVersion,'3.1');
 assert.equal(contextPolicy(bot,'LIVE',{strategyEngineVersion:'3.1'}).allocatedCapital,200);assert.deepEqual(bot,original);
 assert.equal(contextPolicy({...bot,mode:'LIVE',policy:live},'PAPER').strategyEngineVersion,'3.1');
});
test('a queued Alpha batch cannot use an obsolete persistence certificate after intervening ticks reset it',()=>{
 const x=tp(),Engine=service('engine'),engine=Object.create(Engine.prototype),clock=Date.now;
 Object.assign(engine,{strategies:x.engine,market:{fresh:()=>true,timeframeFresh:()=>true,features:()=>x.f},universe:{get:()=>({...market,eligible:true})},features:new Map()});
 try{Date.now=()=>x.now;const proposal=structuredClone(x.op);assert.equal(engine.validateOpportunity(proposal,x.p).valid,true);x.engine.alphaPending.clear();assert.equal(engine.validateOpportunity(proposal,x.p).status,'REJECTED_SETUP_NO_LONGER_VALID');}finally{Date.now=clock;}
});

test('quality is continuous above the participation floor; safety gates still reject',()=>{
 const x=breakout();
 for(const [key,value] of [['atrExpansionRatio',.9],['bodyToRange',.1],['closeLocation',.3],['volumeRatioRaw',.1]]) {
  const f=structuredClone(x.f);f['5m'][key]=value;
  const next=x.engine.revalidateOpportunity(x.op,trend,f,x.p,x.now);
  assert.equal(next.valid,true,key);
  assert.ok(score(next.opportunity).score < score(x.op).score,key+' reduces quality');
 }
 const y=tp();y.f['5m'].rsi=45;
 assert.equal(y.engine.revalidateOpportunity(y.op,trend,y.f,y.p,y.now).valid,true,'RSI is quality, not another trigger gate');
 y.f['5m'].roc5=-.01;assert.equal(y.engine.revalidateOpportunity(y.op,trend,y.f,y.p,y.now).valid,false,'contrary momentum invalidates trigger');
});
test('score quality weights total 100, learning is capped and correlation belongs to risk',()=>{
 const op={regimeConfidence:100,volatilitySuitability:100,setupQuality:100,momentumQuality:100,structureQuality:100,expectedRR:3,liquidityQuality:100,spreadPct:0,funding:0,volumeQuality:100};
 assert.equal(score(op).score,100);
 assert.equal(score(op,{historicalAdjustment:-20}).score,98);
 assert.equal(score({...op,setupQuality:0},{historicalAdjustment:20}).score,82);
 assert.equal(score(op,{correlation:1}).score,100);
});
test('mean reversion needs actual price reversal and room inside the range',()=>{
 const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,volatility:'NORMAL'};
 f['5m'].open=101;f['15m'].rangeLow=90;
 let op;for(const [rsi,elapsed] of [[70,0],[76,1000],[84,2000],[76,3000],[76,18000]]){f['5m'].rsi=rsi;op=engine.detect('TESTUSDT',regime,f,market,p,start+elapsed)[0];}
 assert.ok(op);assert.ok(op.targetCandidates[0] > f['15m'].rangeLow);
 f['5m'].open=99;assert.equal(engine.revalidateOpportunity(op,regime,f,p,start+18000).valid,false);
});

test('RSI recovery waits for price reversal without consuming its candidate',()=>{
 const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,volatility:'NORMAL'};
 f['5m'].open=99;f['15m'].rangeLow=90;
 for(const [rsi,elapsed] of [[70,0],[76,1000],[84,2000],[76,3000]]){f['5m'].rsi=rsi;assert.equal(engine.detect('TESTUSDT',regime,f,market,p,start+elapsed).length,0);}
 const candidate=engine.context('TESTUSDT').candidate;assert.ok(candidate);assert.equal(engine.context('TESTUSDT').status,'EXTREME_ARMED');
 f['5m'].open=101;assert.equal(engine.detect('TESTUSDT',regime,f,market,p,start+4000).length,0);
 const op=engine.detect('TESTUSDT',regime,f,market,p,start+19000)[0];assert.ok(op);assert.equal(op.meanReversionEvidence.candidateId,candidate.candidateId);
});
