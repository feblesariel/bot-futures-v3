// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "alpha-engine": () => {
    // Retired 15m entry contracts are replaced by scalping/scalp-lifecycle/parity suites.
    // Historical management, Learning, financial and observation regressions remain here.
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const {StrategyEngine}=service('strategies');
    const {mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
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
     return mergePolicy({...patch,strategyPolicies:Object.fromEntries(['TREND_PULLBACK','BREAKOUT','MEAN_REVERSION'].map(name=>[name,{enabled:name===strategy,...patch.strategyPolicies?.[name]}]))});
    }
    function features(price=101.4){
     const context={close:price,open:100,high:102,low:99,ema20:101.1,ema50:99,ema20Slope:.3,atr:2,atrPct:1,atrPercentile:50,relativeAtrPercentile:50,emaSeparationAtr:1.05,directionalEfficiency:.8,rsi:55,roc5:.3,volumeRatio:1,volumeRatioRaw:1,openTime:start-60000,rangeHigh:101,rangeLow:95,recentLow:99,recentHigh:103,higherLow:true,lowerHigh:false,compression:.6,atrExpansionRatio:1.3,currentAtr:2,referenceAtr:2/1.3,bodyToRange:.8,closeLocation:.9,returns:[]};
     return {'5m':{...context,ema20:100.9},'15m':{...context},'1h':{...context},'4h':{...context}};
    }
    test('factory configuration requires real pullback confirmation and passes policy validation',()=>{
     const p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy();assert.equal(policyIssues(p).length,0);
     assert.equal(new StrategyEngine().detect('TESTUSDT',trend,features(),market,p,start).length,0);
     assert.equal(p.policyFingerprint,({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).policyFingerprint(p));
    });
    for(const side of ['LONG','SHORT']){



    }


    test('volume pace waits for reliable elapsed time and treats complete candles as raw volume',()=>{const {volumeEvidence}=service('alpha');assert.ok(Math.abs(volumeEvidence({volumeRatio:.3,elapsedFraction:.001}).pace-1.5)<1e-12);assert.equal(volumeEvidence({volumeRatio:.3,elapsedFraction:1}).pace,.3);assert.equal(volumeEvidence({}).reliable,false);});

    test('closed 5m cannot substitute for a closed 1m structural certificate',()=>{const x=require('../test-support/current-entry-fixture').signal();x.f.microCandles=[];assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);x.f['5m'].rsi=NaN;x.f.microCandles=[{closed:true,close:999}];assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,false);});


    test('relative ATR uses each historical close; baseline feature and future invariance are retained',()=>{
     const rows=Array.from({length:90},(_,i)=>({openTime:start+i*300000,open:100+i,high:102+i,low:99+i,close:101+i,volume:100}));
     const now=rows.at(-1).openTime+300000,f=calculate(rows,{now}),old=calculateStructure(rows);
     assert.equal(f.atrPercentile,old.atrPercentile);assert.notEqual(f.relativeAtrPercentile,f.atrPercentile);assert.equal(f.relativeATR,f.atr/f.close);
     assert.deepEqual(calculate([...rows,{...rows.at(-1),openTime:now+300000,close:99999,high:99999}],{now}),f);
     assert.ok(f.directionalEfficiency>=0&&f.directionalEfficiency<=1);assert.equal(f.directionalEfficiency,1);assert.equal(f.bodyToRange,1/3);
    });



    test('cluster confidence is deterministic and weak or overlapping evidence cannot produce adjustment',()=>{
     const items=Array.from({length:40},(_,i)=>({symbol:'TEST',closedAt:new Date(start+i*86400000),realizedR:i%2?1:-1}));
     assert.deepEqual(confidence(items,90,start+50*86400000),confidence([...items].reverse(),90,start+50*86400000));
     const l=new Learning(),op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'};
     const evidence={key:'strategy:TREND_PULLBACK',confidenceAware:true,eligibleForAdjustment:true,count:100,effectiveSampleSize:80,clusterCount:40,weightedExpectancyR:1,confidenceInterval:[-.2,1.2]};
     assert.equal(l.adjustment([evidence],op).points,0);
     assert.equal(l.adjustment([{...evidence,confidenceInterval:[.2,1.2]}],op).points,3);
     assert.equal(l.adjustment([{...evidence,weightedExpectancyR:-3,confidenceInterval:[-4,-2]}],op).points,-5);
     assert.equal(l.adjustment([{...evidence,clusterCount:1,confidenceInterval:[.2,1.2]}],op).points,0);

    });
    test('Learning queries retain environment, PAPER generation, settlement and bounded window without a policy catalog',async()=>{
     const queries=[];resetModels({Configuration:{findOne:async()=>({paperGeneration:7})},Position:{findAll:async q=>{queries.push(q);return [row({strategy:'TREND_PULLBACK',mode:q.where.mode})];}}});
     const l=new Learning();for(const mode of ['PAPER','LIVE'])assert.equal((await l.closedTrades({...policy(),mode,settlementAsset:'USDC'})).length,1);
     assert.equal(queries[0].where.paperGeneration,7);assert.equal(queries[0].where.settlementAsset,'USDC');assert.equal(queries[1].where.mode,'LIVE');assert.equal(queries[1].where.paperGeneration,undefined);
     for(const q of queries){assert.equal(q.limit,500);assert.equal(q.where[require('sequelize').Op.and],undefined);}
    });

    test('productive Learning stats use an outcome aggregator with environment/currency isolation',async()=>{
     const p=policy('BREAKOUT',{mode:'PAPER',settlementAsset:'USDC'}),l=new Learning(),now=start+20*86400000;
     const items=Array.from({length:12},(_,i)=>row({symbol:'TESTUSDC',strategy:'BREAKOUT',side:'LONG',mode:'PAPER',settlementAsset:'USDC',closedAt:new Date(start+i*86400000),netPnl:1,realizedR:.5,thesis:{opportunity:{regime:'TREND_UP',score:85,volatility:1}}}));
     const expected=l.statistics(items,5,p,{},now),original=Date.now;
     resetModels({Configuration:{findOne:async()=>({paperGeneration:1})},Position:{max:async()=>12,findAll:async()=>items.map((p,i)=>({...p,id:i+1,strategyModel:service('scalping').MODEL,strategyContract:service('algorithm-contract').operatingStrategyContract}))}});
     try{Date.now=()=>now;assert.deepEqual(await l.stats(5,p),expected);}finally{Date.now=original;}
     assert.equal(expected.find(g=>g.key==='strategy:BREAKOUT').count,12);assert.equal(expected.find(g=>g.key==='strategy:BREAKOUT').clusterCount,12);
     const incompatible=[{...items[0],mode:'LIVE'},{...items[0],settlementAsset:'USDT'},{...items[0],closedAt:new Date(now+1)}];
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

    function managedRunner(mode){
     const p=row({id:1,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy:'BREAKOUT',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:116,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(start),policySnapshot:require('../test-support/historical-position-snapshot.cjs')({paperFeePct:0,strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',trailingAtr:1,timeStopHours:0}}}),thesis:{orderNamespace:'alpha-test'},entryFee:0,exitState:{targetPolicy:{mode:'PARTIAL_RUNNER',hardTargetRole:'SAFETY'},stopUpdates:[]}});
     const stopRows=[row({mode:'PAPER',positionId:1,kind:'SL',status:'ACTIVE',clientOrderId:'BOTV3_1_SL',stopPrice:98})];const calls=[],events={add:async()=>{}},execution=new (service('execution'))(noNetwork,events,{send:async()=>{}});
     resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p},Order:{findAll:async()=>mode==='PAPER'?stopRows:[],update:async()=>{},findOne:async({where})=>stopRows.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),findOrCreate:async({where,defaults})=>{let o=stopRows.find(o=>o.clientOrderId===where.clientOrderId);if(!o){o=row({...defaults,...where});stopRows.push(o);}return [o,true];}}});
     execution.closePaper=async(position,price,reason,fraction=1)=>{calls.push({reason,fraction});await position.update({remainingQuantity:position.remainingQuantity*(1-fraction),partialTaken:fraction<1||position.partialTaken,status:fraction<1?'OPEN_PROTECTED':'CLOSED'});};
     execution.binance={exchange:async()=>({step:'0.001',tick:'0.0001'}),qQty:async(symbol,qty)=>String(qty)};
     execution.order=async(position,kind,params)=>{assert.equal(kind,'PARTIAL');assert.equal(params.type,'MARKET');assert.equal(params.reduceOnly,true);calls.push({reason:'PARTIAL_TAKE_PROFIT',fraction:Number(params.quantity)/Number(position.remainingQuantity)});return {remote:{status:'FILLED',executedQty:params.quantity}};};
     execution.replaceLiveStop=async(position,next,reason)=>{assert.ok(next>Number(p.currentStop));calls.push({reason});await p.update({currentStop:next,exitState:{...p.exitState,stopUpdates:[...p.exitState.stopUpdates,{price:next,reason}]}});};
     const manager=new ExitManager(execution,events),onPrice=ExitManager.prototype.onPrice;
     // Explicit mark observations and deterministic clock for this management fixture.
     const tick=async function(symbol,price,now,...rest){this.marks.set(symbol,{price,eventTime:now,receivedAt:now});this.trackPosition(p,start);const wall=Date.now;Date.now=()=>now;try{return await onPrice.call(this,symbol,price,now,...rest);}finally{Date.now=wall;}};
     manager.onPrice=tick;return {p,calls,execution,manager,tick};
    }
    test('productive PAPER runner takes a single partial, protects and trails beyond the traditional target after restart',async()=>{
     const x=managedRunner('PAPER');await x.manager.onPrice(x.p.symbol,102,start+1000,{'15m':{atr:.5}});
     assert.equal(x.calls.length,1);assert.equal(x.p.partialTaken,true);assert.equal(x.p.currentStop,100.06);assert.equal(x.p.exitState.excursion.timings.timeToPartial,1);
     const restarted=new ExitManager(x.execution,{add:async()=>{}});restarted.onPrice=x.tick;
     await restarted.onPrice(x.p.symbol,105,start+2000,{'15m':{atr:.5}});
     assert.equal(x.calls.length,1);assert.equal(x.p.status,'OPEN_PROTECTED');assert.equal(x.p.currentStop,104.5);
     await restarted.onPrice(x.p.symbol,104,start+3000,{'15m':{atr:.5}});
     assert.equal(x.calls.at(-1).reason,'TRAILING_STOP');assert.equal(x.p.status,'CLOSED');
    });
    test('productive LIVE runner uses existing reduce-only partial and confirmed stop replacement, retaining snapshot on restart',async()=>{
     const x=managedRunner('LIVE');await x.manager.onPrice(x.p.symbol,102,start+1000,{'15m':{atr:.5}});
     assert.equal(x.calls.length,2);assert.equal(x.calls[1].reason,'BREAK_EVEN');assert.equal(x.p.status,'RECONCILING');assert.equal(x.p.partialTaken,true);assert.ok(x.p.currentStop>100);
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
     const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:p.symbol,direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[116],referenceTarget:104.6};p.settlementAsset='USDT';
     await e.openLive(p,op,{quantity:10,leverage:1,margin:1000},{filters:[{filterType:'PRICE_FILTER',tickSize:'.01'}]},{});
     assert.deepEqual(calls,['ENTRY','SL','TP']);assert.equal(p.status,'OPEN_PROTECTED');assert.equal(open[0].type,'STOP_MARKET');assert.equal(open[0].closePosition,true);assert.equal(Number(open[1].stopPrice),116);assert.equal(p.thesis.executionState.protectionsConfirmed,true);
    });

    test('LIVE runner never widens the newly confirmed BE stop when the ATR trailing candidate is weaker',async()=>{
     const x=managedRunner('LIVE');await x.p.update({partialTaken:true,remainingQuantity:6.7});
     await x.manager.onPrice(x.p.symbol,105,start+2000,{'15m':{atr:6}});
     assert.deepEqual(x.calls.map(c=>c.reason),['BREAK_EVEN']);assert.equal(x.p.currentStop,100.06);assert.equal(x.p.status,'OPEN_PROTECTED');
    });


    test('invalid runner policies cannot omit partial, BE, trailing, or safe hard target',()=>{
     for(const patch of [{partialAtR:0},{breakEvenAtR:0},{trailingAtR:0},{safetyTargetR:1}])assert.ok(policyIssues(policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',...patch}}})).length);
    });
    test('closed PAPER/LIVE analytics exclude pending results and retain actual recorded exit and excursions',()=>{
     const {closedTradeAnalysis}=service('trade-analytics'),p={symbol:'TEST',strategy:'BREAKOUT',side:'LONG',openedAt:new Date(start),closedAt:new Date(start+1000),entryPrice:100,stopPrice:98,quantity:10,exitPrice:102,mfe:60,mae:10,netPnl:10,realizedR:.5,thesis:{opportunity:{score:85}}};
     for(const mode of ['PAPER','LIVE']){const result=closedTradeAnalysis([{...p,mode},{...p,mode,netPnl:null}]);assert.equal(result.count,2);assert.equal(result.eligibleCount,1);assert.equal(result.pendingOrIncompleteCount,1);assert.equal(result.outcomeAnalysis.excursions.reached[3],1);assert.equal(result.outcomeAnalysis.excursions.averageGivebackR,2);assert.equal(result.outcomeAnalysis.excursions.timings[0].maeBeforeWinnerR,.5);}
    });
    test('PAPER/LIVE settings retain independent policies without mutating the other environment',()=>{
     const {contextPolicy}=service('policy-context'),paper=mergePolicy({allocatedCapital:500}),live=mergePolicy({allocatedCapital:200});
     const bot={mode:'PAPER',policy:paper,environmentPolicies:{PAPER:{policy:paper},LIVE:{policy:live}}},original=structuredClone(bot);
     assert.equal(contextPolicy(bot,'LIVE').allocatedCapital,200);assert.equal(contextPolicy(bot,'PAPER').allocatedCapital,500);
     assert.equal(contextPolicy(bot,'LIVE',{minScore:57}).minScore,57);assert.deepEqual(bot,original);
     assert.equal(contextPolicy({...bot,mode:'LIVE',policy:live},'PAPER').allocatedCapital,500);
    });



    test('score quality weights total 100, learning is capped and correlation belongs to risk',()=>{const op={regimeConfidence:100,volatilitySuitability:100,setupQuality:100,momentumQuality:100,structureQuality:100,expectedRR:3,liquidityQuality:100,spreadPct:0,funding:0,featuresSnapshot:{'5m':{volumeRatio:1.5}}};assert.equal(Object.values(service('scoring').DEFAULT_WEIGHTS).reduce((a,b)=>a+b),100);assert.equal(score(op).score,96);assert.equal(score(op,{historicalAdjustment:-20}).score,94);assert.equal(score({...op,setupQuality:0},{historicalAdjustment:20}).score,86);assert.equal(score(op,{correlation:1}).score,92);});












    test('breakout viability is symmetric and grades the interval between floor and quality reference',()=>{for(const side of ['LONG','SHORT']){const x=require('../test-support/current-entry-fixture').signal('BREAKOUT',side);assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.policy,x.now).valid,true);x.f['5m'].volumeRatio=.001;assert.match(service('alpha').revalidate(x.op,x.regime,x.f,x.policy,x.now).reason,/PARTICIPATION_INSUFFICIENT/);}});

    for(const side of ['LONG','SHORT'])test(`${side} excursion freezes at actual exposure end, removing delayed REST observations and preserving extreme timestamps`,()=>{
     const {freezePositionExcursion}=service('trade-analytics'),sign=side==='LONG'?1:-1;
     const observe=(previous,price,elapsed)=>observeExcursion(previous,{price:100+sign*price,entry:100,stop:100-sign*2,openedAt:start,at:start+elapsed,partial:false,target:100+sign*8});
     let excursion=observe(null,1.8,1000);excursion=observe(excursion,-1,2000);
     excursion=observe(excursion,10,4000);excursion=observe(excursion,-10,5000);
     const p={side,entryPrice:100,stopPrice:100-sign*2,quantity:10,openedAt:new Date(start),exitState:{excursion,lastObservedAt:new Date(start+5000).toISOString(),lastObservedPrice:100-sign*10}};
     const frozen=freezePositionExcursion(p,new Date(start+2500),100-sign*2);
     assert.ok(Math.abs(frozen.mfe-18)<1e-10);assert.equal(frozen.mae,20);assert.ok(Math.abs(frozen.exitState.excursion.maxMfeR-.9)<1e-10);
     assert.equal(frozen.exitState.excursion.maxMaeR,1);assert.equal(frozen.exitState.excursion.maxMfeAt,start+1000);
     assert.equal(frozen.exitState.excursion.maxMaeAt,start+2500);assert.equal(frozen.exitState.excursion.reachedR[1],undefined);
     assert.equal(frozen.exitState.excursion.reachedR[.8],start+1000);assert.equal(frozen.exitState.excursion.timings.timeToTarget,undefined);
     assert.equal(frozen.exitState.excursion.exposureBounded,true);assert.equal(frozen.exitState.lastObservedAt,new Date(start+2500).toISOString());
     assert.deepEqual(observe(frozen.exitState.excursion,20,6000),frozen.exitState.excursion,'late tick cannot change frozen statistics');
     assert.deepEqual(freezePositionExcursion({...p,exitState:frozen.exitState},new Date(start+2500),100),{});
    });
    test('legacy excursions do not pretend their old extrema have known timestamps or rewrite existing closed rows',()=>{
     const {freezePositionExcursion}=service('trade-analytics');
     const p={entryPrice:100,stopPrice:98,quantity:10,openedAt:new Date(start),exitState:{excursion:{maxMfeR:2,maxMaeR:1,source:'OBSERVED_PRICES',reachedR:{},timings:{}}}};
     assert.deepEqual(freezePositionExcursion(p,new Date(start+2000),98),{});
     const observed=observeExcursion(p.exitState.excursion,{price:101,entry:100,stop:98,openedAt:start,at:start+1000});
     const frozen=freezePositionExcursion(p,new Date(start+2000),98,observed);
     assert.equal(frozen.exitState.excursion.exposureBounded,false);assert.equal(frozen.mfe,undefined);assert.equal(frozen.exitState.excursion.maxMfeR,2);
    });
    test('Learning retains confidence gates with current policy outcomes',()=>{
     const p=policy('TREND_PULLBACK',{mode:'LIVE'}),l=new Learning(),at=Date.now(),items=Array.from({length:16},(_,i)=>row({symbol:'TESTUSDT',strategy:'TREND_PULLBACK',side:'LONG',mode:'LIVE',closedAt:new Date(at-i*86400000),netPnl:1,realizedR:1}));
     const stats=l.statistics(items,p.minimumSampleSize,p,{},at);
     assert.equal(stats.find(x=>x.key==='strategy:TREND_PULLBACK').count,16);assert.equal(l.adjustment(stats,{strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'}).points,0);
    });



    function mirrored(f){const copy=structuredClone(f);for(const m of Object.values(copy)){
     const high=m.high,low=m.low,rHigh=m.rangeHigh,rLow=m.rangeLow,recentHigh=m.recentHigh,recentLow=m.recentLow;
     Object.assign(m,{close:200-m.close,open:200-m.open,high:200-low,low:200-high,ema20:200-m.ema20,ema50:200-m.ema50,rsi:100-m.rsi,
      rangeHigh:200-rLow,rangeLow:200-rHigh,recentHigh:200-recentLow,recentLow:200-recentHigh,roc5:-m.roc5,ema20Slope:-m.ema20Slope,closeLocation:1-m.closeLocation,higherLow:false,lowerHigh:true});
    }return copy;}

    test('mirrored LONG/SHORT breakouts have identical normalized score and no extra floor penalty',()=>{
const fx=require('../test-support/scalping-fixture'),scores=['LONG','SHORT'].map(side=>{const v=fx.opportunity('BREAKOUT',side);v.op.microEntry=service('micro-entry').advance(v.op,v.f,v.p,fx.now);Object.assign(v.op,service('alpha').qualities(v.op,v.f,v.regime,v.p.strategyPolicies.BREAKOUT,fx.now));return score(v.op).score;});assert.equal(scores[0],scores[1]);
});
    function meanReversionFixture(side='SHORT'){
     const p=policy('MEAN_REVERSION',{}),regime={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL'},engine=new StrategyEngine(),base=features(97.8);
     Object.assign(base['15m'],{rangeLow:90,rangeHigh:110,recentLow:97,recentHigh:103,atr:.5});base['5m'].open=96;const f=side==='LONG'?base:mirrored(base);
     f['1h'].directionalEfficiency=0;f['4h'].directionalEfficiency=0;
     const tick=(rsi,elapsed)=>{f['5m'].rsi=rsi;return engine.detect('TESTUSDT',regime,f,market,p,start+elapsed);};
     tick(side==='SHORT'?67:33,0);tick(side==='SHORT'?72:28,1000);assert.equal(engine.context('TESTUSDT').status,'EXTREME_ARMED');
     tick(side==='SHORT'?77:23,2000);assert.equal(tick(side==='SHORT'?70:30,3000).length,0);
     assert.equal(tick(side==='SHORT'?70:30,17999).length,0);require('./micro-fixture').micro(f,start+1000,start+120000,side);const op=tick(side==='SHORT'?70:30,120000)[0];assert.ok(op);
     return {p,regime,engine,f,op};
    }



    test('history filters and Learning remain scoped to environment and measurement without strategy versions',async()=>{
     const queries=[],p=policy('BREAKOUT',{mode:'LIVE',settlementAsset:'USDT'}),l=new Learning();
     resetModels({Position:{findAll:async q=>{queries.push(q);return [];}},Configuration:{findOne:async()=>({mode:'LIVE',settlementAsset:'USDT'})}});
     await l.closedTrades(p);assert.equal(queries[0].where.mode,'LIVE');assert.equal(queries[0].where.settlementAsset,'USDT');assert.equal(queries[0].where[require('sequelize').Op.and],undefined);
     const where=service('history').historyWhere({mode:'LIVE',settlementAsset:'USDT',accountingPeriod:{generation:2}},{strategy:'BREAKOUT',direction:'SHORT'});
     assert.equal(where.filtered.strategy,'BREAKOUT');assert.equal(where.filtered.side,'SHORT');assert.equal(where.filtered.mode,'LIVE');assert.ok(where.filtered[require('sequelize').Op.and]);
     const evidence={key:'strategy:BREAKOUT',confidenceAware:true,eligibleForAdjustment:true,count:100,clusterCount:40,effectiveSampleSize:80,weightedExpectancyR:1,confidenceInterval:[.2,1.2]};
     assert.equal(l.adjustment([evidence],{strategy:'BREAKOUT'}).points,3);
    });
    test('decision gates use 60/58/58 at admission and final execution; equality passes and falling below rejects',async t=>{
     const Engine=service('engine'),{factoryPolicy,strategyMinScore}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
     for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const phase of ['AT_THRESHOLD','BELOW_ADMISSION','BELOW_FINAL']){
      const p=factoryPolicy(),threshold=strategyMinScore(p,strategy),bot=row.configuration({mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:p,revision:1}),e=Object.create(Engine.prototype),rejected=[],opened=[],observed=[];let planned=false;
      const quality=q=>({regimeConfidence:q,volatilitySuitability:q,setupQuality:q,momentumQuality:q,structureQuality:q,expectedRR:3*q/100,scoreExpectedRR:3*q/100,liquidityQuality:q,spreadPct:.12*(1-q/100),funding:(1-q/100)/500,holdingHorizonHours:8,volumeQuality:q});
      const signal={id:'threshold-'+strategy,symbol:'TESTUSDT',strategy,direction:'LONG',regime:'TREND_UP',...quality(phase==='BELOW_ADMISSION'?threshold-.01:threshold),entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104],referenceTarget:104,exitTargetConstraint:{price:104,knownAt:0,observedAt:Date.now()},featuresSnapshot:{},validUntil:Date.now()+60000};
      resetModels({Position:{findAll:async()=>[],findOne:async()=>null}});
      Object.assign(e,{config:async()=>bot,binance:{exchange:async()=>({tick:'0.01',step:'0.001'}),exchangeWithBrackets:async()=>({}),executionLiquidity:async()=>({accepted:true,at:Date.now(),worstPrice:100,maxSlippagePct:.12})},reconcileLive:async()=>{},fail:async error=>{throw error;},features:new Map(),opportunities:new Map(),market:{lock:false},closeAll:{busy:false},learning:new Learning(),learningStatistics:async()=>{e.cachedLearning={stats:[]};},financial:async()=>({}),validateOpportunity:op=>{if(planned&&phase==='BELOW_FINAL')Object.assign(op,quality(threshold-.01));return {valid:true};},observeOpportunity:(op,event)=>observed.push(event),rejectOpportunity:async(op,status)=>rejected.push(status),journal:async()=>{},finalizeOpportunity:async()=>{},universe:{get:()=>({tick:'0.01',step:'0.001'})},strategies:{context:()=>({holdPosition(){}}),pullbackTrace:{states:new Map()}},portfolio:{state:async()=>({}),exposure:()=>({maxCorrelation:0}),plan:()=>{planned=true;return {accepted:true,quantity:1};}},execution:{open:async()=>{opened.push(strategy);return {id:1};}}});
      // This fixture isolates Score gates; financial sizing is exercised by
      // depth-sizing/parity tests through the real PortfolioRiskEngine.
      e.portfolio.prepareAdmissionPlan=(op,plan)=>plan;
      const scoring=service('scoring'),original=scoring.score,stub=t.mock.method(scoring,'score',(op,...args)=>({...original(op,...args),score:phase==='BELOW_ADMISSION'||phase==='BELOW_FINAL'&&planned?threshold-.01:threshold}));
      await e.decide(signal);stub.mock.restore();
      assert.equal(opened.length,phase==='AT_THRESHOLD'?1:0,strategy+' '+phase);assert.deepEqual(rejected,phase==='AT_THRESHOLD'?[]:['REJECTED_LOW_SCORE']);
      assert.equal(observed.find(event=>event.type==='EVALUATION_STARTED').evidence.policySnapshot.minScore,threshold);
      assert.equal(observed.some(event=>event.type==='SCORE_APPROVED'),phase!=='BELOW_ADMISSION');
     }
    });
    test('Top100 hydration stays at 400 bounded public calls with four scanner workers',async()=>{
     const Market=service('market'),p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),now=Date.now(),rows=Array.from({length:120},(_,i)=>({openTime:now-(120-i)*14400000,open:100+i*.1,high:101+i*.1,low:99+i*.1,close:100.5+i*.1,volume:100}));let calls=0,active=0,peak=0,index=0;
     const market=new Market({candles:async args=>{assert.equal(args.limit,120);calls++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return require('../test-support/rest-market-rows')(args.interval,120,now);}},()=>{},()=>{});
     await Promise.all(Array.from({length:4},async()=>{while(index<100)await market.hydrate('TEST'+index++);}));
     assert.equal(calls,400);assert.ok(peak<=16);assert.equal(calls*2,800);assert.equal(market.books.size,100);
    });
    test('accepted fleeting observations survive Engine coalescing, execute one partial and preserve BE on restart, mirrored',async()=>{
     for(const side of ['LONG','SHORT']){
      const x=managedRunner('LIVE'),sign=side==='LONG'?1:-1;
      Object.assign(x.p,{side,strategy:'TREND_PULLBACK',stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*4,
       thesis:{...x.p.thesis,entryFilledAt:new Date(start).toISOString()},policySnapshot:require('../test-support/historical-position-snapshot.cjs')({strategyPolicies:{TREND_PULLBACK:{timeStopHours:0}}})});
      x.execution.replaceLiveStop=async(p,next,reason)=>{assert.ok((next-p.currentStop)*sign>0);x.calls.push({reason});await p.update({currentStop:next,exitState:{...p.exitState,stopUpdates:[...p.exitState.stopUpdates,{price:next,reason}]}});};
      x.manager.trackPosition(x.p,start);
      const Engine=service('engine'),e=Object.create(Engine.prototype);Object.assign(e,{exits:x.manager,pendingTicks:new Map(),tickBusy:new Set([x.p.symbol])});
      await e.onTick(x.p.symbol,{close:100+sign*2.5,eventTime:start+1000,observedAt:start+1000});
      await e.onTick(x.p.symbol,{close:100+sign*.5,eventTime:start+2000,observedAt:start+2000});
      assert.equal(e.pendingTicks.get(x.p.symbol).close,100+sign*.5);
      assert.equal(x.manager.observedPositions.get(x.p.id).excursion.reachedR['1.25'],start+1000);
      await x.manager.onPrice(x.p.symbol,100+sign*.5,start+3000);
      assert.equal(x.p.partialTaken,true);assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);assert.equal(x.calls.filter(c=>c.reason==='BREAK_EVEN').length,1);
      assert.equal(x.p.exitState.excursion.maxMfeR,1.25);
      x.p.status='OPEN_PROTECTED';const restarted=new ExitManager(x.execution,{add:async()=>{}});
      const partialTime=x.p.exitState.excursion.timings.timeToPartial;
      await restarted.onPrice(x.p.symbol,100+sign*.5,start+4000);assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);assert.equal(x.p.exitState.excursion.timings.timeToPartial,partialTime);
     }
    });
    test('milestone accumulator rejects pre-fill, stale and duplicate observations, ignores candle extrema and retains unexecuted eligibility',async()=>{
     const x=managedRunner('LIVE');Object.assign(x.p,{strategy:'TREND_PULLBACK',thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:require('../test-support/historical-position-snapshot.cjs')()});
     x.manager.trackPosition(x.p,start);
     for(const [price,at,seen]of [[103,start-1,start],[103,start,start],[103,start+1,start+60002],[101,start+1000,start+1000],[103,start+999,start+1001]])x.manager.observePrice(x.p.symbol,price,at,seen);
     assert.equal(x.manager.observedPositions.get(1).excursion.maxMfeR,.5);
     const original=x.execution.closeLiveFraction;x.execution.closeLiveFraction=async()=>false;
     x.manager.observePrice(x.p.symbol,102.5,start+2000,start+2000);
     await x.manager.onPrice(x.p.symbol,101,start+3000,null,null,{high:999,low:1,eventTime:start+3000});
     assert.equal(x.p.partialTaken,undefined);assert.equal(x.p.exitState.excursion.reachedR['1.25'],start+2000);
     x.execution.closeLiveFraction=original;const restarted=new ExitManager(x.execution,{add:async()=>{}});
     await restarted.onPrice(x.p.symbol,101,start+4000);assert.equal(x.p.partialTaken,true);
     const none=managedRunner('LIVE');none.p.thesis={entryFilledAt:new Date(start).toISOString()};none.manager.trackPosition(none.p,start);
     await none.manager.onPrice(none.p.symbol,100,start+1000,null,null,{high:999,low:1,eventTime:start-1});assert.equal(none.calls.length,0);
     await none.manager.onPrice(none.p.symbol,103,start+60002,null,null,{eventTime:start+1,observedAt:start+60002});assert.equal(none.calls.length,0);assert.equal(none.manager.observedPositions.get(1).excursion,null);
     const legacy=managedRunner('LIVE');Object.assign(legacy.p,{mfe:90,mae:80,highestPrice:109,lowestPrice:92});legacy.manager.trackPosition(legacy.p,start);
     legacy.manager.observePrice(legacy.p.symbol,101,start+1000,start+1000);const checkpoint=legacy.manager.checkpoints.get(1);
     assert.deepEqual(checkpoint.values,{mfe:90,mae:80,highestPrice:109,lowestPrice:92});assert.equal(checkpoint.excursion.reachedR['1.25'],undefined,'legacy aggregates cannot invent milestone timestamps');
    });
    test('checkpoint retains an ingested milestone through restart before any management evaluation, without inventing a fill',async()=>{
     const x=managedRunner('LIVE');Object.assign(x.p,{strategy:'TREND_PULLBACK',thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:require('../test-support/historical-position-snapshot.cjs')()});
     x.manager.trackPosition(x.p,start);x.manager.observePrice(x.p.symbol,102.5,start+1000,start+1000);
     await x.manager.flushAll();assert.equal(x.calls.length,0);assert.equal(x.p.partialTaken,undefined);assert.equal(x.p.exitState.excursion.reachedR['1.25'],start+1000);
     const restarted=new ExitManager(x.execution,{add:async()=>{}});await restarted.onPrice(x.p.symbol,101,start+2000);
     assert.equal(x.p.partialTaken,true);assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);assert.equal(x.calls.filter(c=>c.reason==='BREAK_EVEN').length,1);
    });
    test('post-fill OHLC high/low acquires fleeting eligibility with close below threshold, LONG/SHORT mirrored',async()=>{
     for(const side of ['LONG','SHORT']){
      const x=managedRunner('LIVE'),sign=side==='LONG'?1:-1;
      Object.assign(x.p,{side,strategy:'TREND_PULLBACK',stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*4,
       thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:require('../test-support/historical-position-snapshot.cjs')({strategyPolicies:{TREND_PULLBACK:{timeStopHours:0}}})});
      x.execution.replaceLiveStop=async(p,next,reason)=>{x.calls.push({reason});await p.update({currentStop:next,exitState:{...p.exitState,stopUpdates:[...p.exitState.stopUpdates,{price:next,reason}]}});};
      x.manager.trackPosition(x.p,start);
      const Engine=service('engine'),e=Object.create(Engine.prototype);Object.assign(e,{exits:x.manager,pendingTicks:new Map(),tickBusy:new Set([x.p.symbol])});
      const candle={openTime:start+300000,high:side==='LONG'?102.924:100,low:side==='SHORT'?97.076:100,close:100+sign*.5,eventTime:start+301000,observedAt:start+301000};
      await e.onTick(x.p.symbol,candle);
      assert.equal(x.manager.observedPositions.get(1).excursion.reachedR['1.25'],candle.eventTime);
      assert.equal(x.calls.length,0,'observation does not claim execution');
      await e.onTick(x.p.symbol,{...candle,high:100.5,low:99.5,close:100,eventTime:start+302000,observedAt:start+302000});
      await x.manager.flushAll();
      assert.equal(x.p.partialTaken,undefined);assert.equal(x.p.exitState.excursion.maxMfeR,1.4620000000000033);
      assert.equal(x.p.exitState.excursion.extrema.favorable[0].source,'POST_FILL_OHLC');
      assert.equal(x.p.exitState.excursion.extrema.favorable[0].candleOpenTime,candle.openTime);
      const restarted=new ExitManager(x.execution,{add:async()=>{}});
      await restarted.onPrice(x.p.symbol,100+sign*.5,start+303000);
      await restarted.onPrice(x.p.symbol,100+sign*.5,start+304000);
      assert.equal(x.p.partialTaken,true);assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);
      assert.equal(x.calls.filter(c=>c.reason==='BREAK_EVEN').length,1);
     }
    });
    test('OHLC never imports pre-entry, stale, out-of-order or restart downtime extrema, mirrored',()=>{
     for(const side of ['LONG','SHORT']){
      const x=managedRunner('LIVE'),sign=side==='LONG'?1:-1;
      Object.assign(x.p,{side,stopPrice:100-sign*2,targetPrice:100+sign*4,thesis:{entryFilledAt:new Date(start).toISOString()}});
      x.manager.trackPosition(x.p,start);
      const crossing={high:103,low:97,close:100,eventTime:start+1000,observedAt:start+1000};
      x.manager.observeCandle(x.p.symbol,{...crossing,openTime:start-100000});
      assert.equal(x.manager.observedPositions.get(1).excursion.maxMfeR,0);
      for(const candle of [{...crossing,openTime:start+1,eventTime:start-1},
       {...crossing,openTime:start+1,observedAt:start+61001},
       {...crossing,openTime:start+1,eventTime:start+999}])x.manager.observeCandle(x.p.symbol,candle);
      assert.equal(x.manager.observedPositions.get(1).excursion.reachedR['1.25'],undefined);
      const restarted=new ExitManager(x.execution,{add:async()=>{}});restarted.trackPosition(x.p,start+2000);
      restarted.observeCandle(x.p.symbol,{...crossing,openTime:start+1,eventTime:start+3000,observedAt:start+3000});
      assert.equal(restarted.observedPositions.get(1).excursion.maxMfeR,0,'candle overlaps unobserved downtime');
      restarted.observeCandle(x.p.symbol,{...crossing,openTime:start+2001,eventTime:start+4000,observedAt:start+4000});
      assert.equal(restarted.observedPositions.get(1).excursion.reachedR['1.25'],start+4000);
     }
    });

    for(const side of ['LONG','SHORT']){



    }


    test('scanner scope defaults to all eligible and explicit TOP N counts are bounded integers',()=>{
     const p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),{policyLimits}=service('policy-validation');
     assert.equal(policyLimits.topN.max,2000);assert.equal(policyLimits.watchN.max,50);
     assert.equal(policyIssues(p).length,0);
     for(const patch of [{topN:2001},{watchN:2001},{topN:0},{watchN:0},{topN:99.5},{watchN:24.5},{topN:NaN},{watchN:Infinity}])assert.ok(policyIssues({...p,...patch}).length,JSON.stringify(patch));
     for(const patch of [{topN:25,watchN:25},{topN:1,watchN:1},{topN:100,watchN:25}])assert.equal(policyIssues({...p,...patch}).length,0);
     assert.deepEqual([p.scanMinutes,p.minQuoteVolume,p.watchMinResidenceMinutes,p.maxSpreadPct,p.maxFundingAbs],[3,5e6,10,.12,.002]);
    });
    test('universe admits 5M, diagnoses every gate and ranks suitability without megacap volume dominance',async()=>{
      const Universe=service('universe'),p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),symbols=[],tickers=[],books=[],funding=[];
      assert.equal(p.minQuoteVolume,5e6);assert.equal(p.topN,250);assert.equal(p.watchN,30);assert.equal(p.scanMinutes,3);
      const filters=[{filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'LOT_SIZE',minQty:'.01',maxQty:'1000',stepSize:'.01'},{filterType:'MIN_NOTIONAL',notional:'5'}];
      assert.equal(Universe.validFilters([...filters,{filterType:'MARKET_LOT_SIZE',stepSize:'0'}]),true,'matches Binance LOT_SIZE fallback');
      assert.equal(Universe.validFilters([...filters.slice(0,2),{filterType:'NOTIONAL',minNotional:'5'}]),true);
      function add(symbol,volume=5e6,spread=.01,rate=0,extra={}){
        symbols.push({symbol,quoteAsset:'USDT',marginAsset:'USDT',contractType:'PERPETUAL',status:'TRADING',filters,...extra});
        tickers.push({symbol,lastPrice:100,quoteVolume:volume,count:100000,highPrice:105,lowPrice:95,closeTime:start});
        books.push({symbol,bidPrice:100-spread/2,askPrice:100+spread/2,bidQty:100,askQty:100,time:start});funding.push({symbol,lastFundingRate:rate,time:start});
      }
      add('BOUNDARY');add('SMALL',10e6);add('MEGA',1e10,.11);add('LOW',5e6-1);add('SPREAD',6e6,.13);add('FUNDING',6e6,.01,.0021);add('DATA',6e6,.01,0,{filters:[]});add('STATUS',6e6,.01,0,{status:'SETTLING'});add('SETTLEMENT',6e6,.01,0,{marginAsset:'USDC'});add('STALE');books.at(-1).time=start-60001;
      symbols.push(symbols[0]);
      const u=new Universe({exchangeInfo:async()=>({symbols}),tickerBulk:async()=>tickers,bookBulk:async()=>books,fundingBulk:async()=>funding});
      const all=await u.refresh({...p,activeScope:'TOP_N',topN:3},start);assert.deepEqual(all.map(x=>x.symbol),['SMALL','BOUNDARY','MEGA']);const top=await u.refresh({...p,activeScope:'TOP_N',topN:2,watchN:2},start);assert.deepEqual(top.map(x=>x.symbol),['SMALL','BOUNDARY']);assert.equal(u.get('MEGA').eligible,true);
      for(const [symbol,reason]of [['LOW','LOW_VOLUME'],['SPREAD','WIDE_SPREAD'],['FUNDING','EXTREME_FUNDING'],['DATA','INVALID_DATA'],['STALE','INVALID_DATA']])assert.equal(u.get(symbol).reason,reason,symbol);
      for(const key of ['excludedByVolume','excludedBySpread','excludedByFunding','excludedByStatus','excludedBySettlement'])assert.equal(u.diagnostics[key],1,key);
      assert.equal(u.diagnostics.excludedByData,2);assert.equal(u.diagnostics.eligibleByLiquidity,3);assert.equal(new Set(u.rows.map(x=>x.symbol)).size,u.rows.length);
      assert.ok(policyIssues({...p,minQuoteVolume:4999999}).some(x=>x.field==='minQuoteVolume'));
    });
    test('Watch uses capped liquidity, replaces clearly inferior residents and retains stable close candidates',()=>{
      const Scanner=service('scanner'),scanner=new Scanner(),f=features(),regime={confidence:70},preview={proximity:60};
      assert.deepEqual(scanner.priority({...market,quoteVolume:20e6},f,regime,preview),scanner.priority({...market,quoteVolume:1e10},f,regime,preview));
      const rows=Array.from({length:35},(_,i)=>({symbol:'TEST'+String(i).padStart(2,'0'),watchPriorityScore:90-i}));
      const selected=scanner.choose([...rows,rows[0]],new Map([['TEST29',start-1000],['TEST25',start-1000]]),25,600000,start);
      assert.equal(selected.length,25);assert.equal(new Set(selected.map(x=>x.symbol)).size,25);assert.equal(selected.some(x=>x.symbol==='TEST25'),true);assert.equal(selected.some(x=>x.symbol==='TEST29'),true);
      const inferior={symbol:'WORST',watchPriorityScore:20};assert.equal(scanner.choose([...rows,inferior],new Map([['WORST',start-600001]]),25,600000,start).some(x=>x.symbol==='WORST'),false);
    });
    test('execution depth validates order size, both sides, spread, slippage and freshness with one public GET',async()=>{
      const Binance=service('binance'),{assessDepth}=Binance,p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy();
      const book={T:start,E:start,bids:[[99.99,100],[99.98,100]],asks:[[100.01,100],[100.02,100]]},options={direction:'LONG',quantity:1,referencePrice:100,maxSpreadPct:.12,staleMs:60000,now:start};
      assert.equal(assessDepth(book,options).accepted,true);assert.equal(assessDepth(book,{...options,direction:'SHORT'}).accepted,true);
      assert.equal(assessDepth(book,{...options,quantity:21}).accepted,false);
      assert.equal(assessDepth({...book,asks:[[100.2,100]]},options).accepted,false);
      assert.equal(assessDepth(book,{...options,referencePrice:99}).accepted,false);
      assert.equal(assessDepth(book,{...options,now:start+60001}).accepted,false);
      assert.equal(assessDepth({...book,T:start+2000},options).accepted,false);
      for(const invalid of [{...book,bids:[]},{...book,asks:[[100.01,-1]]},{...book,asks:[[100.02,100],[100.01,100]]},{...book,bids:[[100.5,100]]}])assert.equal(assessDepth(invalid,options).accepted,false);
      const client=new Binance({},{});client.filters.set('TESTUSDT',{symbol:'TESTUSDT',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT'});client.filtersUpdatedAt=Date.now();let calls=0;client.publicRest=async url=>{calls++;assert.equal(url,'/fapi/v1/depth?symbol=TESTUSDT&limit=20');return {...book,T:Date.now()};};
      const result=await client.executionLiquidity('TESTUSDT','LONG',1,p,100);assert.equal(result.accepted,true);assert.equal(calls,1);assert.equal(result.plannedOrderNotional,100);
    });
    test('official Unicode contracts reach the unchanged depth gate; exact metadata membership authorizes both modes',async()=>{
      const Binance=service('binance'),p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),client=new Binance({},{}),symbol='币安人生USDT';
      assert.equal(/^[A-Z0-9]{1,32}$/.test(symbol),false,'regression: the old guard rejected Opportunity 181');
      const symbols=[symbol,'BTCUSDT','ETHUSDT','DOGEUSDT'].map(symbol=>({symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',filters:[
        {filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'LOT_SIZE',stepSize:'.001',minQty:'.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}]}));
      let metadataReads=0;client.publicClient={futuresExchangeInfo:async()=>{metadataReads++;return {symbols};}};
      const info=await client.exchangeInfo();assert.deepEqual(info.symbols,symbols);
      let book={bids:[[99.99,100]],asks:[[100.01,100]]};const paths=[];
      client.publicRest=async path=>{paths.push(path);const url=new URL(path,'https://fapi.binance.com');assert.equal(url.pathname,'/fapi/v1/depth');assert.equal(url.searchParams.get('limit'),'20');return {...book,T:Date.now()};};
      for(const mode of ['PAPER','LIVE'])for(const name of [symbol,'BTCUSDT','ETHUSDT','DOGEUSDT']){
        const result=await client.executionLiquidity(name,'LONG',1,p,100);
        assert.equal(result.accepted,true,`${mode}: ${name}`);assert.equal(new URL(paths.at(-1),'https://fapi.binance.com').searchParams.get('symbol'),name);
      }
      assert.ok(paths[0].includes(encodeURIComponent(symbol)));assert.equal(metadataReads,1,'reuse scanner metadata, no extra ExchangeInfo/depth requests');
      book={bids:[[99.99,1]],asks:[[100.01,1]]};
      for(const direction of ['LONG','SHORT']){const result=await client.executionLiquidity(symbol,direction,1,p,100);assert.equal(result.accepted,false);assert.equal(result.reason,'REJECTED_EXECUTION_LIQUIDITY');assert.match(result.detail,/10%/);}
      const before=paths.length;
      for(const invalid of ['',null,undefined,{},'FAKEUSDT','币安人生usdt','币安人生USDT\n','BTCUSDT\0','BTCUSDT\u202e','BTCUSDT/../order','BTCUSDT?limit=1000','BTCUSDT&symbol=ETHUSDT','%42TCUSDT',' BTCUSDT','ＢTCUSDT']){
        await assert.rejects(client.executionLiquidity(invalid,'LONG',1,p,100),{code:'REJECTED_EXECUTION_LIQUIDITY'});
        await assert.rejects(client.candles({symbol:invalid,interval:'5m'}),{code:'INVALID_SYMBOL'});
        await assert.rejects(client.markCandles({symbol:invalid,interval:'1m'}),{code:'INVALID_SYMBOL'});
        await assert.rejects(client.markPrice(invalid),{code:'INVALID_SYMBOL'});
        await assert.rejects(client.fundingHistory(invalid,1,2),{code:'INVALID_SYMBOL'});
        assert.throws(()=>client.candlesWs(invalid,'5m',()=>{},()=>{}),{code:'INVALID_SYMBOL'});
        assert.throws(()=>client.markPriceWs(invalid,()=>{},()=>{}),{code:'INVALID_SYMBOL'});
      }
      assert.equal(paths.length,before,'invalid inputs never reach symbol-specific HTTP');assert.equal(metadataReads,1);
      assert.equal(client.assertKnownSymbol(symbol).symbol,symbol);
      assert.equal(await client.qQty(symbol,1.2349),'1.234');assert.equal(await client.qPrice(symbol,100.013),'100.01');
      await client.validate(symbol,1,100);await assert.rejects(client.validate(symbol,.0001,100),{code:'EXCHANGE_FILTER'});
      await assert.rejects(client.validate(symbol,1,1),{code:'EXCHANGE_FILTER'});
    });
    test('public symbol requests preserve Unicode identity and encode queries; cold metadata fetches coalesce',async()=>{
      const Binance=service('binance'),client=new Binance({},{}),symbol='币安人生USDT',calls=[];let metadataReads=0;
      const metadata={symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',filters:[{filterType:'PRICE_FILTER',tickSize:'.001'},{filterType:'LOT_SIZE',stepSize:'1',minQty:'1',maxQty:'10000'}]};
      client.publicClient={futuresExchangeInfo:async()=>{metadataReads++;await new Promise(resolve=>setImmediate(resolve));return {symbols:[metadata]};},
        futuresCandles:async args=>{calls.push(args);return [];},futuresMarkPrice:async args=>{calls.push(args);return {symbol:args.symbol,markPrice:'100'};}};
      await Promise.all([client.candles({symbol,interval:'5m'}),client.markPrice(symbol)]);assert.equal(metadataReads,1);assert.equal(calls.length,2);assert.ok(calls.every(args=>args.symbol===symbol));
      client.publicRest=async path=>{const url=new URL(path,'https://fapi.binance.com');assert.equal(url.searchParams.get('symbol'),symbol);assert.ok(path.includes(encodeURIComponent(symbol)));return [];};
      await client.markCandles({symbol,interval:'1m',limit:2});await client.fundingHistory(symbol,1,2);
      // Refresh replaces the official set; an absent contract cannot survive in an old allowlist.
      client.publicClient.futuresExchangeInfo=async()=>({symbols:[]});await client.exchangeInfo();
      await assert.rejects(client.exchange(symbol),{code:'INVALID_SYMBOL'});
    });
    test('Unicode kline and mark streams encode the path and retain exact payload identity',async()=>{
      const {EventEmitter}=require('node:events'),stream=service('candle-stream'),symbol='币安人生USDT',sockets=[];
      class Socket extends EventEmitter{constructor(url){super();this.url=url;sockets.push(this);}terminate(){}}
      const received=[],errors=[],onError=error=>errors.push(error);
      const candleClose=stream(symbol,'5m',value=>received.push(value),onError,{WebSocketClass:Socket});
      const markClose=stream.markStream(symbol,value=>received.push(value),onError,{WebSocketClass:Socket});
      assert.equal(sockets[0].url,`wss://fstream.binance.com/market/ws/${encodeURIComponent('币安人生usdt')}@kline_5m`);
      assert.equal(sockets[1].url,`wss://fstream.binance.com/market/ws/${encodeURIComponent('币安人生usdt')}@markPrice@1s`);
      sockets[0].emit('message',JSON.stringify({e:'kline',s:symbol,E:start,k:{i:'5m',t:start-60000,o:'100',h:'101',l:'99',c:'100',v:'10'}}));
      sockets[1].emit('message',JSON.stringify({e:'markPriceUpdate',s:symbol,E:start,p:'100'}));
      await new Promise(resolve=>setImmediate(resolve));assert.equal(received.length,2);assert.equal(errors.length,0);
      sockets[1].emit('message',JSON.stringify({e:'markPriceUpdate',s:'FAKEUSDT',E:start,p:'100'}));assert.equal(errors[0].code,'WS_INVALID_PAYLOAD');
      candleClose();markClose();
    });
    test('cold metadata is not an invalid contract; failed bootstrap never reaches depth',async()=>{
      const Binance=service('binance'),client=new Binance({},{}),symbol='币安人生USDT',p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy();
      for(const name of [symbol,'BTCUSDT','ETHUSDT','DOGEUSDT']){
        assert.throws(()=>client.assertKnownSymbol(name),{code:'EXCHANGE_METADATA_NOT_READY'});
        assert.throws(()=>client.candlesWs(name,'5m',()=>{},()=>{}),{code:'EXCHANGE_METADATA_NOT_READY'});
        assert.throws(()=>client.markPriceWs(name,()=>{},()=>{}),{code:'EXCHANGE_METADATA_NOT_READY'});
      }
      assert.throws(()=>client.assertKnownSymbol('BTCUSDT?symbol=FAKE'),{code:'INVALID_SYMBOL'});
      client.publicClient={futuresExchangeInfo:async()=>{throw Error('fixture unavailable');}};
      client.publicRest=async()=>{throw Error('depth must not be called without metadata');};
      await assert.rejects(client.executionLiquidity(symbol,'LONG',1,p,100),{code:'EXCHANGE_METADATA_NOT_READY'});
      assert.equal(client.snapshot().exchangeInfoReady,false);
    });
    test('scan cycles coalesce instead of overlapping',async()=>{
      const Engine=service('engine'),e=Object.create(Engine.prototype);let resolve,calls=0;e.performScan=()=>{calls++;return new Promise(r=>{resolve=r;});};
      const first=e.scan(),second=e.scan();assert.equal(calls,1);resolve('done');assert.deepEqual(await Promise.all([first,second]),['done','done']);assert.equal(e.scanPromise,null);
    });
    test('completed scan counts valid analyses rather than failed hydration attempts',async()=>{
      const Engine=service('engine'),Scanner=service('scanner'),p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),e=Object.create(Engine.prototype),saved=[];
      const rows=['GOOD','BAD'].map(symbol=>({...market,symbol,eligible:true,exclusionReasons:[]}));
      resetModels({Position:{findAll:async()=>[]},MarketSnapshot:{create:async x=>saved.push(x)}});
      Object.assign(e,{binance:{publicRequestCount:0},config:async()=>({mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',policy:p}),
        universe:{total:2,rows,diagnostics:{eligibleByLiquidity:2,excludedByData:0},refresh:async()=>rows},
        market:{active:false,streams:new Map(),hydrate:async symbol=>{if(symbol==='BAD')throw Error('fixture incomplete candles');},features:()=>features()},
        strategies:{preview:()=>({selections:[{strategy:'TREND_PULLBACK',eligible:true}],proximity:30})},scanner:new Scanner(),watchRows:[],watchResidence:new Map(),features:new Map(),regimes:new Map(),journal:async()=>{},events:{add:async()=>{}}});
      const scan=await e.scan();assert.equal(scan.analyzed,1);assert.equal(e.lastAnalyzedCount,1);assert.equal(saved.length,1);assert.equal(scan.eligible,2,'first-filter eligibility is independent of hydration');
      assert.equal(e.scanDiagnostics.analyzedAttempted,2);assert.equal(e.scanDiagnostics.excludedByData,1);assert.deepEqual(e.scanDiagnostics.analysisDataFailures,['BAD']);assert.equal(rows[1].eligible,true);assert.equal(e.watchRows.length,1,'a failed hydration cannot occupy strategic Watch');
    });
    test('Top100 scan coalesces, keeps four workers and subscribes Watch25 plus open positions',async()=>{
      const Engine=service('engine'),Scanner=service('scanner'),p=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).mergePolicy({activeScope:'TOP_N',topN:100,watchN:25}),e=Object.create(Engine.prototype),saved=[],watched=[];
      const rows=Array.from({length:100},(_,i)=>({...market,symbol:'TEST'+i,eligible:true,exclusionReasons:[]}));let calls=0,active=0,peak=0;
      resetModels({Position:{findAll:async()=>[{symbol:'PROTECTED_A'},{symbol:'PROTECTED_B'},{symbol:'TEST0'}]},MarketSnapshot:{create:async x=>saved.push(x)}});
      Object.assign(e,{binance:{publicRequestCount:0},config:async()=>({mode:'PAPER',state:'PAUSED',settlementAsset:'USDT',policy:p}),
        universe:{total:100,rows,diagnostics:{eligibleByLiquidity:100,excludedByData:0},refresh:async policy=>{assert.equal(policy.topN,100);return rows;}},
        market:{active:true,streams:new Map(),hydrate:async()=>{calls++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;},features:()=>features(),watch:async symbols=>watched.push(symbols)},
        strategies:{preview:()=>({selections:[{strategy:'TREND_PULLBACK',eligible:true}],proximity:30})},scanner:new Scanner(),watchRows:[],watchResidence:new Map(),features:new Map(),regimes:new Map(),journal:async()=>{},events:{add:async()=>{}}});
      const results=await Promise.all([e.scan(),e.scan()]);assert.deepEqual(results[0],results[1]);assert.equal(results[0].analyzed,100);assert.equal(calls,100);assert.equal(saved.length,100);assert.equal(peak,4);
      assert.equal(e.watchRows.length,25);assert.equal(new Set(e.watchRows.map(x=>x.symbol)).size,25);assert.equal(watched.length,1);assert.equal(watched[0].length,27);assert.equal(new Set(watched[0]).size,27);
      for(const symbol of ['PROTECTED_A','PROTECTED_B','TEST0'])assert.ok(watched[0].includes(symbol));assert.equal(e.scanPromise,null);
    });

  },
  "risk": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service}=require('./helpers');
    const {PortfolioRiskEngine,correlationDetails,positionRisk}=service('portfolio');
    const {mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const {policyIssues}=service('policy-validation');
    const risk=new PortfolioRiskEngine();
    const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,spreadPct:0.02,funding:0,volatility:1,validUntil:2000};
    const base={state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,availableRisk:150,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
    const exchange={filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
    function plan(portfolio={},policy={},candidate={},positions=[]) {return risk.plan({...op,...candidate},mergePolicy(policy),{...base,...portfolio},positions,new Map(),exchange,1000);}
    test('stop defines risk and notional before minimum integer leverage',()=>{
      const p=plan();assert.equal(p.accepted,true);assert.equal(p.riskUsd,50);assert.equal(p.notional,2500);assert.equal(p.leverage,1);
      const wider=plan({}, {}, {stopPrice:96,invalidationPrice:96,targetCandidates:[108.8]});assert.equal(wider.riskUsd,p.riskUsd);assert.equal(wider.notional,1250);
      const marginLimited=plan({freeCapital:3500});assert.equal(marginLimited.leverage,1);assert.equal(marginLimited.quantity,p.quantity);
    });
    test('10000 account rejects 22.53 notional residual after directional cap',()=>{
      const p=plan({longRisk:109.5494});assert.equal(p.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(p.sizing.bindingConstraint,'MAX_DIRECTIONAL_RISK');assert.equal(p.sizing.requestedRiskUsd,50);assert.ok(p.sizing.effectiveRiskFraction<0.01);
    });
    test('relative policy accepts a small account and rejects capital/step residual',()=>{
      const p=plan({capital:100,riskBasis:100,freeCapital:100,availableRisk:1.5},{},{entryReference:10,stopPrice:9.8,invalidationPrice:9.8,targetCandidates:[10.44]});assert.equal(p.accepted,true);assert.ok(p.notional<100);
      const insufficient=plan({freeCapital:5});assert.equal(insufficient.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.ok(insufficient.sizing.effectiveRiskFraction<.15);
      const empty=plan({freeCapital:0});assert.equal(empty.reason,'REJECTED_INSUFFICIENT_CAPITAL');assert.equal(empty.sizing.authorizedRiskUsd,0);
      const rounded=risk.plan(op,mergePolicy(),base,[],new Map(),{filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'20',minQty:'1'}]},1000);assert.equal(rounded.accepted,true);assert.ok(rounded.riskUsd<=rounded.sizing.requestedRiskUsd);
    });
    test('each cap leaves an explicit binding constraint and safe quantity',()=>{
      for(const [constraint,portfolio,policy] of [
        ['MAX_TOTAL_OPEN_RISK',{availableRisk:30},{}],
        ['MAX_DIRECTIONAL_RISK',{longRisk:80},{}],
        ['MAX_STRATEGY_RISK',{strategyRisk:{TREND_PULLBACK:60}},{}],
        ['MAX_SYMBOL_RISK',{}, {maxSymbolRiskPct:0.3}],
      ]) {const p=plan(portfolio,policy);assert.equal(p.accepted,true);assert.equal(p.sizing.bindingConstraint,constraint);assert.ok(p.riskUsd<=30+1e-8);}
    });
    test('unknown same-side correlation remains null and consumes correlated budget',()=>{
      const p=plan({}, {maxStrategyRiskPct:1.5,maxDirectionalRiskPct:1.5}, {}, [{id:7,symbol:'OTHERUSDT',side:'LONG',strategy:'BREAKOUT',plannedRiskUsd:80}]);
      assert.equal(p.accepted,true);assert.equal(p.riskUsd,10);assert.ok(p.sizing.effectiveRiskFraction>=.15);assert.equal(p.sizing.bindingConstraint,'MAX_CORRELATED_RISK');assert.equal(p.exposure.pairs[0].correlation,null);assert.equal(p.exposure.pairs[0].positionId,7);assert.equal(p.exposure.pairs[0].conservativeAssumption,true);
    });
    test('post-fill checks fees, directional/symbol limits, RR and meaningful fraction',()=>{
      const policy=mergePolicy(),p=plan();
      const check=(fields={})=>risk.validatePostFill({op,fillPrice:100,quantity:p.quantity,leverage:p.leverage,policy,portfolio:base,positions:[],featureMap:new Map(),exchange,plan:p,...fields});
      assert.equal(check().accepted,true);
      assert.ok(check({fillPrice:100.1,entryCommission:1}).violations.includes('MAX_RISK_PER_TRADE'));
      assert.ok(check({quantity:0.1}).violations.includes('INSUFFICIENT_MEANINGFUL_RISK'));
      assert.ok(check({portfolio:{...base,longRisk:100}}).violations.includes('MAX_DIRECTIONAL_RISK'));
      assert.ok(check({policy:mergePolicy({maxSymbolRiskPct:0.1})}).violations.includes('MAX_SYMBOL_RISK'));
      assert.ok(check({fillPrice:Number(op.targetCandidates[0])+.01}).violations.includes('INVALID_TARGET_OR_RR'));
    });
    test('common conservative admission costs are reserved before size; hard caps stay intact',()=>{
      const policy=mergePolicy(),candidate={...op,referenceTarget:104.4,exitTargetConstraint:{price:104.4,knownAt:1000,observedAt:1000}},p=plan(),prepared=risk.prepareAdmissionPlan(candidate,p,policy,base,[],new Map(),exchange);
      assert.equal(prepared.accepted,true);assert.equal(prepared.sizing.requestedRiskUsd,p.sizing.requestedRiskUsd);assert.ok(prepared.quantity<p.quantity);assert.equal(prepared.estimatedPostFill.accepted,true);
      assert.ok(prepared.estimatedPostFill.actualRisk<=prepared.estimatedPostFill.riskBasisAfterFill*policy.maxRiskPerTradePct/100+1e-8);
    });
    test('correlation aligns/deduplicates timestamps and never invents missing evidence',()=>{
      const a=Array.from({length:25},(_,i)=>({time:1000+i*3600000,value:(i%5)/100}));
      assert.equal(correlationDetails(a,a.slice(10)).status,'INSUFFICIENT_DATA');
      const b=a.map(x=>({...x,value:x.value*2})).reverse();
      assert.ok(Math.abs(correlationDetails(a,b).value-1)<1e-12);assert.equal(correlationDetails(a,[...b,...b]).sample,25);
      assert.equal(correlationDetails(a,[]).value,null);assert.equal(positionRisk({plannedRiskUsd:0,notional:1000}),0);
    });
    test('hard counts and leverage must be integers; fraction is validated',()=>{
      for(const freeCapital of [NaN,Infinity,null])assert.equal(plan({freeCapital}).reason,'REJECTED_RISK');
      for(const patch of [{maxOpenPositions:2.5},{maxLeverage:1.5},{minimumEffectiveRiskFraction:0},{minimumEffectiveRiskFraction:1.1}])assert.ok(policyIssues(mergePolicy(patch)).length);
    });

    test('published numeric strategy bounds are exactly the validation boundaries',()=>{
     const {strategyLimits}=service('policy-validation');
     for(const [key,limit] of Object.entries(strategyLimits).filter(([,x])=>x.min!=null&&x.max!=null)){
      for(const [value,invalid] of [[limit.min,false],[limit.max,false],[limit.min-.001,true],[limit.max+.001,true]]){
       const name=Object.keys(service('policy').strategyDefaults).find(name=>Object.hasOwn(service('policy').strategyDefaults[name],key));if(!name)continue;const p=mergePolicy();p.strategyPolicies[name][key]=value;assert.equal(policyIssues(p).some(x=>x.field===name+'.'+key),invalid,key+' '+value);
      }
     }
    });

  },
  "risk-profile-transition": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const Engine = service('engine'), ExitManager = service('exit'), Execution = service('execution');
    const { PortfolioRiskEngine } = service('portfolio');
    const { mergePolicy } = ({...service('policy'),mergePolicy:require('./helpers').currentPolicy}), { applyPreset } = service('risk-profiles');
    const events = { async add() {} };
    const policy = profile => applyPreset(mergePolicy({ allocatedCapital: 10000 }), profile);
    const op={localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:require('./helpers').currentPolicy().strategyRevision,entryContract:service('algorithm-contract').entryPlanConstruction}, symbol: 'NEWUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90, entryReference: 100, stopPrice: 98, invalidationPrice: 98, targetCandidates: [104.4],referenceTarget:104.4,exitTargetConstraint:{price:104.4,knownAt:0,observedAt:Date.now()}, expectedRR: 2.2, spreadPct: .02, funding: 0, volatility: 1, validUntil: Date.now() + 60000 };
    const exchange = { tick:'0.01',step:'0.001',filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '10000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] };

    function fixture(profile = 'BALANCED', risks = [20, 20, 20]) {
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), mode: 'PAPER', settlementAsset: 'USDT', state: 'RUNNING', revision: 1, policy: policy(profile), paperBalance: 10000 });
      const positions = risks.map((risk, i) => row({ id: i + 1, symbol: `OLD${i}USDT`, mode: 'PAPER', settlementAsset: 'USDT', status: 'OPEN_PROTECTED', managedByBot: true, strategy: 'TREND_PULLBACK', side: 'LONG', entryPrice: 100, quantity: risk / 2, remainingQuantity: risk / 2, notional: risk * 50, margin: risk * 50 / 3, leverage: 3, initialRiskUsd: risk, plannedRiskUsd: risk, stopPrice: 98, currentStop: 98, targetPrice: 104.4, openedAt: new Date(), highestPrice: 100, lowestPrice: 100, policySnapshot: {...structuredClone(bot.policy),strategyPolicies:require('../test-support/historical-position-snapshot.cjs')().strategyPolicies}, thesis: {}, exitState: {} }));
      const fills = [], orders = [], watched = [], closes = [];
      resetModels({
        sequelize: { authenticate: async () => {}, transaction: async work => work({ LOCK: { UPDATE: 'UPDATE' } }) },
        Configuration: { findOne: async () => bot },
        Event:{findOne:async()=>null,create:async values=>row(values)},
        RiskState: { findOrCreate: async () => [row({ baseEquity: 10000, peakEquity: 10000, state: 'NORMAL' })] },
        Position: { findAll: async ({ where }) => positions.filter(p => where.status === 'CLOSED' ? false : !where.symbol || p.symbol === where.symbol), findByPk: async id => positions.find(p => p.id === id), count: async ({ where }) => positions.filter(p => !where.symbol || p.symbol === where.symbol).length, create: async values => { const p = row({ id: positions.length + 1,managedByBot:true, ...structuredClone(values) }); positions.push(p); return p; } },
        Order: { create: async values => { const order = row({ id: orders.length + 1, ...values }); orders.push(order); return order; }, findOne:async({where})=>orders.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),
          findOrCreate:async({where,defaults})=>{const old=orders.find(o=>o.clientOrderId===where.clientOrderId);if(old)return[old,false];const order=row({...defaults,...where});orders.push(order);return[order,true];},update: async () => {} },
        Fill: { create: async values => fills.push(values) },
      });
      const exitExecution = new Execution(noNetwork, events, noNetwork);
      exitExecution.closePaper = async (p, price, reason, fraction) => { closes.push({ id: p.id, reason, fraction }); await p.update({ partialTaken: fraction < 1, remainingQuantity: p.remainingQuantity * (1 - fraction) }); };
      const exits = new ExitManager(exitExecution, events);
      const onPrice=exits.onPrice.bind(exits);
      exits.onPrice=async(symbol,price,now=Date.now(),...args)=>{
        const clock=Date.now;Date.now=()=>now;
        try{exits.marks.set(symbol,{price,eventTime:now,receivedAt:now});return await onPrice(symbol,price,now,...args);}finally{Date.now=clock;}
      };
      const engine = Object.create(Engine.prototype);
      Object.assign(engine, { config: async () => bot, events, exits, binance: {}, opportunities: new Map(), stateEpoch: 0, execution: {}, market: { connected: true, snapshot:()=>({state:'CONNECTED',globalFresh:true}),watch: async symbols => watched.push(symbols), fresh: () => true, features: () => ({ '5m': {} }), stop: () => assert.fail('positions must remain subscribed') }, scan: async () => {}, snapshot: async () => ({ state: bot.state }), watchRows: [], restoreCooldowns: async () => {} });
      const risk = new PortfolioRiskEngine();
      engine.portfolio=risk;engine.financial=async()=>({capital:10000,accountEquity:10000,botEquity:10000,initialEquity:10000,accountAvailable:10000,peakBotEquity:10000});
      const state = () => risk.state('PAPER', engine.policy(bot), { capital: 10000, accountEquity: 10000, botEquity: 10000, initialEquity: 10000, accountAvailable: 10000, peakBotEquity: 10000 }, positions);
      const plan = async (candidate = op) => risk.plan(candidate, engine.policy(bot), await state(), positions, new Map(), exchange);
      const save = async profile => { engine.validatePolicy(policy(profile)); await bot.update({ policy: policy(profile), revision: bot.revision + 1 }); };
      return { bot, positions, watched, fills, orders, closes, exits, engine, state, plan, save };
    }
    const financialSnapshot = p => structuredClone(Object.fromEntries(['entryPrice', 'quantity', 'remainingQuantity', 'notional', 'margin', 'leverage', 'initialRiskUsd', 'plannedRiskUsd', 'stopPrice', 'currentStop', 'targetPrice', 'policySnapshot'].map(key => [key, p[key]])));

    test('Moderado STOP → Agresivo PLAY preserves three positions and admits a fourth under the new preset', async () => {
      const f = fixture(), before = f.positions.map(financialSnapshot);
      try {
        await f.engine.stop(); assert.equal(f.bot.state, 'STOPPED');
        await f.save('AGGRESSIVE'); await f.engine.start();
        assert.equal(f.bot.state, 'RUNNING'); assert.deepEqual(f.positions.map(financialSnapshot), before);
        assert.deepEqual(f.watched.at(-1), f.positions.map(p => p.symbol));
        assert.equal((await f.state()).openRisk, 60); assert.equal((await f.state()).availableRisk, 240);
        const plan = await f.plan(); assert.equal(plan.accepted, true); assert.equal(plan.sizing.maxRiskPerTradePct, 1);
        const execution = new Execution(noNetwork, events, { async send() {} });
        execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});
        const opened = await execution.open(op, plan, f.engine.policy(f.bot), 'PAPER', exchange);
        assert.equal(opened.policySnapshot.riskProfile, 'AGGRESSIVE'); assert.equal(opened.policySnapshot.maxLeverage, 5);
        assert.equal(opened.quantity, plan.quantity); assert.equal(opened.leverage, plan.leverage);
        assert.deepEqual(f.positions.slice(0, 3).map(financialSnapshot), before);
        assert.equal(f.fills.length, 1); assert.equal(f.orders.length, 3);
      } finally { clearInterval(f.engine.scanTimer); }
    });

    test('Agresivo STOP → Moderado PLAY leaves over-budget positions protected and blocks new entries', async () => {
      const f = fixture('AGGRESSIVE', [60, 60, 60]), before = f.positions.map(financialSnapshot);
      try {
        await f.engine.stop(); await f.save('BALANCED'); await assert.rejects(f.engine.start(),{code:'RISK_LOCKED'});
        const state = await f.state(); assert.equal(f.bot.state, 'STOPPED'); assert.equal(state.openRisk, 180);
        assert.equal(state.riskLockReason, 'MAX_V3_OPEN_RISK'); assert.equal((await f.plan()).reason, 'RISK_LOCKED');
        for (const p of f.positions) await f.exits.onPrice(p.symbol, 100.2);
        assert.deepEqual(f.positions.map(financialSnapshot), before); assert.equal(f.closes.length, 0);
        assert.equal(f.exits.checkpoints.size, 3); assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0);
      } finally { clearInterval(f.engine.scanTimer); }
    });

    test('changing profile alone never adjusts stops or targets, including while PAUSED/STOPPED', async () => {
      const f = fixture(), before = f.positions.map(financialSnapshot);
      await f.engine.pause(); assert.equal(f.bot.state, 'PAUSED');
      await f.engine.stop(); await f.save('AGGRESSIVE');
      assert.deepEqual(f.positions.map(financialSnapshot), before); assert.equal(f.orders.length, 0); assert.equal(f.closes.length, 0);
    });

    test('ExitManager uses persisted entry partial/BE/trailing/time-stop rules despite conflicting global rules', async () => {
      const f = fixture(), p = f.positions[0];
      f.orders.push(row({mode:'PAPER',positionId:p.id,symbol:p.symbol,kind:'SL',status:'ACTIVE',clientOrderId:'BOTV3_'+p.id+'_SL',stopPrice:98}));
      await f.engine.stop(); await f.save('AGGRESSIVE');
      f.bot.policy.strategyPolicies.TREND_PULLBACK = { partialAtR: .1, partialFraction: .9, breakEvenAtR: .1, trailingAtR: .1, trailingMode: 'R_BASED', timeStopHours: .001 };
      await f.exits.onPrice(p.symbol, 101, Date.now() + 10000); assert.equal(f.closes.length, 0); assert.equal(p.currentStop, 98);
      await f.exits.onPrice(p.symbol, 103, Date.now() + 11000);
      assert.equal(f.closes[0].fraction, .33); assert.equal(f.closes[0].reason, 'PARTIAL_TAKE_PROFIT');
      // Entry fee estimate 6bp + exit fee/slippage 11bp, solved including the
      // exit price denominator; the old 12bp flat shortcut is no longer used.
      assert.ok(Math.abs(p.currentStop-(100+(.06+100*.0011)/(1-.0011)))<1e-11); assert.equal(p.policySnapshot.riskProfile, 'BALANCED');
      const timed = f.positions[1]; timed.openedAt = new Date(Date.now() - 37 * 3600000);timed.exitState.lastObservedAt=new Date(Date.now()-1).toISOString();timed.exitState.lastObservedPrice=100;
      await f.exits.onPrice(timed.symbol, 100.1); assert.equal(f.closes.at(-1).reason, 'TIME_STOP');
      f.bot.policy.strategyPolicies.TREND_PULLBACK.trailingAtR = 100;
      await f.exits.onPrice(p.symbol, 104, Date.now(), { '15m': { atr: 1, recentLow: 103.5 } });
      assert.equal(p.currentStop, 103.25); assert.equal(p.exitState.stopUpdates.at(-1).reason, 'SWING_TRAILING');
    });

    test('restart restores each original entry policy independently of current global profile', async () => {
      const f = fixture(), before = f.positions.map(financialSnapshot);
      await f.engine.stop(); await f.save('AGGRESSIVE');
      // Reload persisted JSON into fresh model instances; discard ExitManager runtime.
      const reloaded = f.positions.map(p => row(JSON.parse(JSON.stringify(p.toJSON()))));
      f.positions.splice(0, 3, ...reloaded);
      f.engine.exits = new ExitManager(f.exits.execution, events);
      try {
        await f.engine.initialize(); assert.equal(f.bot.state, 'STOPPED');
        assert.deepEqual(f.positions.map(financialSnapshot), before);
        assert.equal(f.engine.exits.recovered.size, 3);
        const now=Date.now();
        f.positions[0].exitState={...f.positions[0].exitState,lastObservedAt:new Date(now-1000).toISOString(),lastObservedPrice:100};
        await f.engine.exits.onPrice(f.positions[0].symbol, 100.1,now,null,null,{openTime:Math.floor(now/300000)*300000,low:100,high:100.1});
        assert.equal(f.positions[0].exitState.recovery.status, 'RESUMED'); assert.equal(f.closes.length, 0);
        assert.equal(f.fills.length, 0); assert.equal(f.bot.policy.riskProfile, 'AGGRESSIVE');
      } finally { clearInterval(f.engine.reconcileTimer); }
    });



    test('changing settings preserves open position policySnapshot and new entries persist effective policy fingerprint',async()=>{
      const f=fixture('BALANCED',[20]),old=f.positions[0];old.policySnapshot=mergePolicy({strategyPolicies:{TREND_PULLBACK:{partialAtR:1.5,breakEvenAtR:1.5}}});
      const original=structuredClone(old.policySnapshot);f.bot.policy=mergePolicy({...f.bot.policy,strategyPolicies:mergePolicy({}).strategyPolicies});
      await f.exits.onPrice(old.symbol,102.5,Date.now());assert.equal(f.closes.length,0);assert.equal(old.currentStop,98);
      const candidate={...op,targetCandidates:[104.5],referenceTarget:104.5,exitTargetConstraint:{price:104.5,knownAt:0,observedAt:Date.now()},expectedRR:2.25},plan=await f.plan(candidate);assert.equal(plan.accepted,true);
      const execution=new Execution(noNetwork,events,{async send(){}}),p=f.engine.policy(f.bot);p.strategyPolicies.TREND_PULLBACK.partialAtR=.8;p.strategyPolicies.TREND_PULLBACK.breakEvenAtR=.8;p.strategyPolicies.TREND_PULLBACK.breakEvenAfterPartial=true;p.policyFingerprint=service('policy').policyFingerprint(p);
      execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});
      const opened=await execution.open(candidate,plan,p,'PAPER',exchange);
      assert.equal(opened.policySnapshot.regimeMinTimeframeEfficiency,undefined);assert.equal(opened.policySnapshot.strategyPolicies.MEAN_REVERSION.minScore,68);assert.equal(opened.policySnapshot.strategyPolicies.MEAN_REVERSION.oversold,25);
      assert.equal(opened.policySnapshot.policyFingerprint,({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).policyFingerprint(opened.policySnapshot));
      p.strategyPolicies.TREND_PULLBACK.partialAtR=99;assert.equal(opened.policySnapshot.strategyPolicies.TREND_PULLBACK.partialAtR,.8);assert.deepEqual(old.policySnapshot,original);
      const entry=Number(opened.entryPrice),unit=Math.abs(entry-Number(opened.stopPrice));await f.exits.onPrice(opened.symbol,entry+unit*1.3,Date.now());assert.equal(f.closes.at(-1).id,opened.id);assert.equal(opened.partialTaken,true);
    });
    test('restrictive direction/strategy/correlation budgets apply to the candidate, not automatic portfolio liquidation', async () => {
      for (const [field, expected] of [['maxDirectionalRiskPct', 'MAX_DIRECTIONAL_RISK'], ['maxStrategyRiskPct', 'MAX_STRATEGY_RISK'], ['maxCorrelatedRiskPct', 'MAX_CORRELATED_RISK']]) {
        const f = fixture('AGGRESSIVE', [60, 60]);
        await f.engine.stop(); await f.save('BALANCED');
        // Isolate each admission budget without changing production presets.
        Object.assign(f.bot.policy, { maxDirectionalRiskPct: 3, maxStrategyRiskPct: 3, maxCorrelatedRiskPct: 3, [field]: .9 });
        const before = f.positions.map(financialSnapshot), rejected = await f.plan();
        assert.equal(rejected.accepted, false); assert.equal(rejected.sizing.bindingConstraint, expected);
        const other = await f.plan({ ...op, direction: 'SHORT', strategy: 'BREAKOUT', stopPrice: 102, invalidationPrice: 102, targetCandidates: [95.6], referenceTarget:95.6 });
        assert.equal(other.accepted, true,JSON.stringify(other)); assert.deepEqual(f.positions.map(financialSnapshot), before);
      }
    });

  },
  "exits": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const ExitManager=service('exit'),Execution=service('execution');
    const {mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const events={async add(){}},telegram={async send(){}};
    function setup(rules={}) {
      const policy=require('../test-support/historical-position-snapshot.cjs')({paperFeePct:.04,strategyPolicies:{MEAN_REVERSION:rules}}),calls=[];
      const p=row({id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',strategy:'MEAN_REVERSION',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,exchangeSnapshot:{tick:'0.00000001',step:'0.001'},stopPrice:98,currentStop:98,targetPrice:110,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(0),policySnapshot:policy,thesis:{},exitState:{}});
      const orders=[row({mode:'PAPER',positionId:1,kind:'SL',status:'ACTIVE',clientOrderId:'BOTV3_1_SL',stopPrice:98})];
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Event:{findOne:async()=>null,create:async v=>row(v)},Configuration:{async findOne(){return {mode:'PAPER'};}},Position:{async findAll(){return p.status==='OPEN_PROTECTED'?[p]:[];},async findByPk(){return p;}},Order:{findOne:async({where})=>orders.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),findOrCreate:async({where,defaults})=>{const old=orders.find(o=>o.clientOrderId===where.clientOrderId);if(old)return[old,false];const o=row({...defaults,...where});orders.push(o);return[o,true];},async update(){}}});
      const execution=new Execution(noNetwork,events,telegram);
      execution.closePaper=async(position,price,reason,fraction)=>{calls.push({price,reason,fraction});position.remainingQuantity*=1-fraction;position.partialTaken ||= fraction<1;position.status=position.remainingQuantity>0?'OPEN_PROTECTED':'CLOSED';};
      const manager=new ExitManager(execution,events);
      const onPrice=manager.onPrice.bind(manager);manager.onPrice=async(symbol,price,now,...rest)=>{manager.marks.set(symbol,{price,eventTime:now,receivedAt:now});manager.trackPosition(p,0);manager.durableObservations.set(p.id,new Date(now-1).toISOString());const original=Date.now;Date.now=()=>now;try{return await onPrice(symbol,price,now,...rest);}finally{Date.now=original;}};
      return {manager,p,calls};
    }
    test('production PAPER partial runs once, BE includes fees and MFE keeps initial quantity',async()=>{
      const {manager,p,calls}=setup({trailingAtR:0,timeStopHours:0});
      await manager.onPrice(p.symbol,102,1000);
      assert.equal(calls.length,1);assert.equal(calls[0].fraction,.5);assert.equal(p.remainingQuantity,5);assert.equal(p.quantity,10);assert.equal(p.currentStop,100.12);
      await manager.onPrice(p.symbol,103,2000);
      assert.equal(calls.length,1);assert.equal(p.mfe,30);assert.equal(p.plannedRiskUsd,0);
    });
    test('production trailing never widens stop and SWING requires current structure',async()=>{
      const {manager,p}=setup({partialAtR:0,breakEvenAtR:0,trailingAtR:1,trailingAtr:2,timeStopHours:0});
      await manager.onPrice(p.symbol,104,1000,{'15m':{atr:1}});
      assert.equal(p.currentStop,102);
      assert.equal(await manager.updatePaperStop(p,101,'ATR_TRAILING'),false);
      assert.equal(manager.trailingPrice(p,{trailingMode:'SWING'},104,100,2,null),102);
      assert.equal(manager.trailingPrice(p,{trailingMode:'SWING'},104,100,2,{'15m':{atr:1,recentLow:103}}),102.75);
    });
    test('hard target takes precedence over partial/BE/trailing on the same price event',async()=>{
      const {manager,p,calls}=setup();p.targetPrice=104;
      await manager.onPrice(p.symbol,104,1000,{'15m':{atr:1}});
      assert.deepEqual(calls,[{price:104,reason:'TAKE_PROFIT',fraction:1}]);assert.equal(p.currentStop,98);
    });
    test('production time stop closes only after expiry with less than 0.25R',async()=>{
      const {manager,p,calls}=setup({partialAtR:0,breakEvenAtR:0,trailingAtR:0,timeStopHours:1});
      await manager.onPrice(p.symbol,100.6,3600001);assert.equal(calls.length,0);
      await manager.onPrice(p.symbol,100.2,3600002);assert.equal(calls[0].reason,'TIME_STOP');
    });
    test('actual PAPER partial and final close preserve historical snapshot and realize each fee once',async()=>{
      const policy=mergePolicy({paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});let balance=1000,id=0;
      const initial={quantity:10,entryPrice:100,notional:1000,margin:500,leverage:2,riskUsd:20,source:'CONFIRMED_PAPER_FILL'};
      const p=row({id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,strategy:'MEAN_REVERSION',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,quantity:10,remainingQuantity:10,exchangeSnapshot:{tick:'0.00000001',step:'0.001'},notional:1000,margin:500,leverage:2,plannedRiskUsd:20,initialRiskUsd:20,fees:0,netPnl:0,grossPnl:0,exitState:{},policySnapshot:policy,thesis:{initialExecution:initial}});
      const fills=[];
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne({lock}){assert.equal(lock,'UPDATE');return {paperBalance:balance,async update(v){balance=v.paperBalance;}};}},Position:{async findByPk(){return p;}},Order:{async create(v){return {id:++id,...v};},async update(){}},Fill:{async create(v){fills.push(v);}}});
      const execution=new Execution(noNetwork,events,telegram);
      await execution.closePaper(p,102,'PARTIAL_TAKE_PROFIT',.5);
      assert.equal(p.remainingQuantity,5);assert.equal(p.quantity,10);assert.equal(p.notional,500);assert.equal(p.margin,250);assert.equal(p.plannedRiskUsd,10);
      await execution.closePaper(p,104,'TAKE_PROFIT');
      assert.equal(p.remainingQuantity,0);assert.equal(p.notional,0);assert.equal(p.margin,0);assert.deepEqual(p.thesis.initialExecution,initial);
      assert.equal(fills.length,2);assert.ok(Math.abs(p.netPnl-29.588)<1e-9);assert.ok(Math.abs(balance-1029.588)<1e-9);
      assert.equal(p.exitState.executionCosts.length,2);assert.equal(p.exitState.executionCosts[1].orderId,2);
      assert.equal(await execution.closePaper(p,104,'TAKE_PROFIT'),false);assert.equal(fills.length,2);
    });
    test('funding and queued manual close re-read position under lock and preserve both cash events',async()=>{
      const policy=mergePolicy({paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});let balance=1000,release;
      const stored={id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,strategy:'MEAN_REVERSION',side:'LONG',status:'OPEN_PROTECTED',entryPrice:100,quantity:10,remainingQuantity:10,exchangeSnapshot:{tick:'0.01',step:'0.001'},notional:1000,margin:1000,plannedRiskUsd:20,initialRiskUsd:20,fees:0,netPnl:0,grossPnl:0,funding:0,fundingState:{nextFundingTime:1,rate:.001,intervalHours:1},policySnapshot:policy,thesis:{},exitState:{}};
      const read=()=>({...stored,async update(v){Object.assign(stored,v);Object.assign(this,v);return this;}});
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne({lock}){assert.equal(lock,'UPDATE');return {paperBalance:balance,async update(v){balance=v.paperBalance;}};}},Position:{async findByPk(id,options){if(options)assert.equal(options.lock,'UPDATE');return read();}},Order:{async create(v){return {id:1,...v};},async update(){}},Fill:{async create(){}}});
      const execution=new Execution(noNetwork,events,telegram),manager=new ExitManager(execution,events);
      execution.paperAccountingQueue=new Promise(resolve=>{release=resolve;});
      const funding=manager.applyFunding(read(),100,2),closing=execution.closePaper(read(),100,'MANUAL');release();
      await Promise.all([funding,closing]);
      assert.equal(stored.funding,-1);assert.ok(Math.abs(stored.netPnl+1.4)<1e-9);assert.ok(Math.abs(balance-998.6)<1e-9);assert.equal(stored.remainingQuantity,0);
    });
    test('shutdown checkpoint preserves a partial and stop adjustment made after the observed price', async () => {
      const { manager, p } = setup({ trailingAtR: 0, timeStopHours: 0 });
      await manager.onPrice(p.symbol, 102, 1000);
      const stop = p.currentStop, updates = structuredClone(p.exitState.stopUpdates);
      await manager.flushAll();
      assert.equal(p.currentStop, stop); assert.equal(p.partialTaken, true);
      assert.deepEqual(p.exitState.stopUpdates, updates);
      assert.equal(p.exitState.lastObservedPrice, 102);
    });

  },
  "opportunity-episode": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row } = require('./helpers');
    const Engine = service('engine');
    const lifecycle = service('opportunity-lifecycle');

    function fixture() {
      const records = [], bot = { mode: 'PAPER', settlementAsset: 'USDT' };
      const matches = (record, where) => Object.entries(where).every(([key, value]) => Array.isArray(value) ? value.includes(record[key]) : record[key] === value);
      resetModels({ Opportunity: {
        max: async (field, { where }) => { const rows = records.filter(record => matches(record, where)); return rows.length ? Math.max(...rows.map(record => record[field])) : null; },
        findOne: async ({ where }) => [...records].reverse().find(record => matches(record, where)) || null,
        findByPk: async id => records.find(record => record.id === id),
        findAll: async ({ where }) => records.filter(record => matches(record, where)),
        findOrCreate: async ({ defaults }) => {
          const record = row({ id: records.length + 1, ...defaults, async reload() { return this; } });
          records.push(record);
          return [record, true];
        },
      } });
      const engine = Object.create(Engine.prototype);
      Object.assign(engine, {
        config: async () => bot, policy: () => ({ minScore: 70 }),
        cycleId: 'scan-1', opportunities: new Map(), events: { add: async () => {} },
        strategies: { alphaPending: new Map(), pullbackTrace: { states: new Map() }, contexts: new Map() },
      });
      const now = Date.now(), trace = { direction: 'LONG', trendDetectedAt: now - 10000, pullbackStartedAt: now - 5000 };
      engine.strategies.pullbackTrace.states.set('NIGHTUSDT', trace);
      const signal = (id, score, setupTrace = trace) => ({ id, symbol: 'NIGHTUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', regime: 'TREND_UP', score, setupTrace: { ...setupTrace }, timestamp: now, validUntil: now + 300000, invalidationPrice: 9, featuresSnapshot: { setupTrace: { ...setupTrace } } });
      const observe = async (before, reason, price = 10) => {
        await engine.observeDetection({ pending: new Map(before ? [['NIGHTUSDT:TREND_PULLBACK', before]] : []) }, { outcomes: [{ strategy: 'TREND_PULLBACK', direction: 'LONG', status: 'NO_SETUP', reason }], opportunities: [] }, 'NIGHTUSDT', { '5m': { close: price } }, {}, now + 1000, bot);
        await Promise.all([...engine.observationJobs || []]);
      };
      return { engine, records, signal, observe, trace, bot };
    }

    test('NIGHTUSDT TP LONG: A, transient reset, B and score updates share one episode; structural reset then C creates exactly two', async () => {
      const f = fixture(), a = f.signal('A', 61);
      const first = await f.engine.persistOpportunity(a, 'WATCHING');
      const initialAt = first.detectedAt, initialExpiry = first.validUntil;
      await f.observe(a, 'Recovery de momentum no vigente');
      assert.equal(first.status, 'DETECTED');
      assert.equal(first.finalizedAt, undefined);
      const b = f.signal('B');
      f.engine.cycleId = 'scan-2';
      await f.engine.persistOpportunity(b, 'DETECTED');
      b.score = 62;
      await f.engine.persistOpportunity(b, 'WATCHING');
      await f.engine.persistOpportunity(b, 'WATCHING');
      assert.equal(b.dbId, first.id);
      assert.equal(f.records.length, 1);
      assert.equal(first.score, 62);
      assert.equal(first.detectedAt, initialAt);
      assert.equal(first.validUntil, initialExpiry);
      assert.equal(first.cycleId, 'scan-1');
      assert.equal(first.decisionHistory.lifecycle.filter(e => e.type === 'OPPORTUNITY_CREATED').length, 1);
      assert.equal(first.decisionHistory.lifecycle.filter(e => e.type === 'SIGNAL_REARMED').length, 1);
      assert.deepEqual([...new Set(first.decisionHistory.lifecycle.map(e => e.instance))], ['A', 'B']);
      await f.engine.finalizeOpportunity(a, 'INVALIDATED', {}, null, 'Observación tardía de A');
      assert.equal(first.status, 'WATCHING');
      await f.observe(b, 'Invalidación atravesada', 8);
      assert.equal(first.status, 'INVALIDATED');
      assert.equal(first.decisionHistory.episode.resetComplete, true);
      const nextTrace = { ...f.trace, trendDetectedAt: f.trace.trendDetectedAt + 20000, pullbackStartedAt: f.trace.pullbackStartedAt + 20000 };
      f.engine.strategies.pullbackTrace.states.set('NIGHTUSDT', nextTrace);
      const c = f.signal('C', 63, nextTrace);
      await f.engine.persistOpportunity(c, 'WATCHING');
      assert.equal(f.records.length, 2);
      assert.notEqual(c.dbId, a.dbId);
      assert.match(first.opportunityKey, /:episode:/);
      assert.equal(first.opportunityKey.includes(':signal:'), false);
    });

    test('TP recovery expiry terminates only the old thesis; continuation cannot duplicate it and a new correction can',async()=>{
      const f=fixture(),a=f.signal('A',61),first=await f.engine.persistOpportunity(a,'WATCHING');
      f.engine.strategies.pullbackTrace.states.delete('NIGHTUSDT');
      await f.observe(a,'Recovery de pullback vencida o timestamp inválido');
      assert.equal(first.status,'INVALIDATED');assert.equal(first.positionId,null);
      await f.engine.persistOpportunity(f.signal('B',66),'WATCHING');assert.equal(f.records.length,1);
      const nextTrace={...f.trace,trendDetectedAt:f.trace.trendDetectedAt+1000,pullbackStartedAt:f.trace.pullbackStartedAt+1000};f.engine.strategies.pullbackTrace.states.set('NIGHTUSDT',nextTrace);
      const next=f.signal('C',66,nextTrace);await f.engine.persistOpportunity(next,'WATCHING');await f.engine.persistOpportunity(f.signal('D',68,nextTrace),'WATCHING');assert.equal(f.records.length,2);assert.equal(first.status,'INVALIDATED');
    });

    test('PAPER/LIVE sort-memory regression aggregates active ids and loads complete evidence by PK',async()=>{
      for(const mode of ['PAPER','LIVE']){
        const f=fixture();f.bot.mode=mode;f.bot.accountingPeriod={generation:1};
        const model=require('../src/models').Opportunity,find=model.findOne,max=model.max,byPk=model.findByPk;
        let aggregates=0,fallbacks=0,loads=0;
        model.max=async(field,options)=>{assert.equal(field,'id');assert.equal(options.order,undefined);aggregates++;return max(field,options);};
        model.findOne=async options=>{assert.deepEqual(options.attributes,['id']);assert.equal(options.where.status,undefined);fallbacks++;return find(options);};
        model.findByPk=async id=>{loads++;return byPk(id);};
        await f.engine.persistOpportunity(f.signal('A',61),'WATCHING');
        await f.engine.persistOpportunity(f.signal('A',62),'WATCHING');
        assert.equal(aggregates,3);assert.equal(fallbacks,0);assert.equal(loads,1);
        assert.equal(f.records.length,1);assert.equal(f.records[0].score,62);
      }
    });

    test('concurrent persistence is context-scoped, terminal episodes cannot resurrect without a real reset', async () => {
      const f = fixture(), a = f.signal('A'), b = f.signal('B');
      await Promise.all([f.engine.persistOpportunity(a, 'DETECTED'), f.engine.persistOpportunity(b, 'DETECTED')]);
      assert.equal(f.records.length, 1);
      await f.engine.finalizeOpportunity(b, 'EXECUTED', {}, 7, 'Ejecutada');
      const duplicate = f.signal('new-signal-same-structure', 80);
      await f.engine.persistOpportunity(duplicate, 'WATCHING');
      assert.equal(duplicate.lifecycleTerminal, true);
      assert.equal(f.records.length, 1);
      const other = { ...f.signal('other-context'), settlementAsset: 'USDC' };
      await f.engine.persistOpportunity(other, 'DETECTED');
      assert.equal(f.records.length, 2);
      assert.notEqual(lifecycle.identity(f.bot, a), lifecycle.identity(f.bot, other));
    });

    test('re-arm cannot replace an episode already handed off to execution or erase its position ownership', async () => {
      const f = fixture(), a = f.signal('A', 80);
      const record = await f.engine.persistOpportunity(a, 'READY');
      f.engine.opportunityHandoffs = new Set(['A']);
      const b = f.signal('B', 81);
      await f.engine.persistOpportunity(b, 'WATCHING');
      assert.equal(record.decisionHistory.activeInstance, 'A');
      assert.equal(record.status, 'READY');
      assert.equal(b.lifecycleTerminal, true);
      await f.observe(a, 'Recovery de momentum no vigente');
      assert.equal(record.status, 'READY');
      await f.engine.finalizeOpportunity(a, 'EXECUTED', {}, 42, 'Ejecutada');
      assert.equal(record.status, 'EXECUTED');
      assert.equal(record.positionId, 42);
      assert.equal(f.records.length, 1);
    });

    test('strategy episode boundaries use pullback trace, breakout range and RSI reset, not a time deduplication window', () => {
      const f = fixture(), result = { outcomes: [{ strategy: 'BREAKOUT', eligible: true }] };
      const breakout = { symbol: 'NIGHTUSDT', strategy: 'BREAKOUT', direction: 'LONG', features: { breakoutEvidence: { level: 10, rangeHigh: 10, rangeLow: 5 } } };
      assert.equal(lifecycle.episodeResetReason(breakout, f.engine.strategies, result, { '5m': { close: 11 }, '15m': { rangeHigh: 10, rangeLow: 5 } }), null);
      assert.equal(lifecycle.episodeResetReason(breakout, f.engine.strategies, result, { '5m': { close: 9 }, '15m': { rangeHigh: 10, rangeLow: 5 } }), null, 'intrabar return only resets confirmation');
      f.engine.strategies.contexts.set('NIGHTUSDT', { status: 'WAITING_RESET' });
      assert.equal(lifecycle.episodeResetReason({ symbol: 'NIGHTUSDT', strategy: 'MEAN_REVERSION', direction: 'LONG' }, f.engine.strategies, { outcomes: [] }, {}), 'RSI_CANDIDATE_RESET');
      assert.equal(lifecycle.transientRejection('Recovery de momentum no vigente; Volume pace insuficiente o todavía no fiable', f.signal('A')), true);
      assert.equal(lifecycle.transientRejection('Invalidación atravesada; Recovery de momentum no vigente', f.signal('A')), false);
    });

    test('terminal episode ignores later confirmation noise while retaining earlier delayed evidence',async()=>{
     const f=fixture(),op=f.signal('A',70),record=await f.engine.persistOpportunity(op,'READY');
     await f.engine.finalizeOpportunity(op,'EXECUTED',{},42,'Ejecutada');
     // JSON is the authoritative millisecond boundary. finalizedAt is only a
     // reporting column and can be written a millisecond later (or DATETIME(0)
     // restoration can coarsen it); do not fabricate a post-terminal event.
     const terminal=Date.parse(record.decisionHistory.terminal.at);
     assert.ok(Number.isFinite(terminal));
     f.engine.observeOpportunity(op,{key:'late-reset',type:'CONFIRMATION_RESET',at:new Date(terminal+1000).toISOString()});
     f.engine.observeOpportunity(op,{key:'earlier-evidence',type:'CONFIRMATION_CONFIRMED',at:new Date(terminal-1).toISOString()});
     await Promise.all([...f.engine.observationJobs]);
     assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('late-reset')),false);
     assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('earlier-evidence')),true);
     assert.equal(record.status,'EXECUTED');assert.equal(record.positionId,42);
    });

  },
});
