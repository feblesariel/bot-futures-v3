// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "alpha-engine": () => {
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
     return mergePolicy({...patch,strategyPolicies:Object.fromEntries(['TREND_PULLBACK','BREAKOUT','MEAN_REVERSION'].map(name=>[name,{enabled:name===strategy,...patch.strategyPolicies?.[name]}]))});
    }
    function features(price=101.4){
     const context={close:price,open:100,high:102,low:99,ema20:101.1,ema50:99,ema20Slope:.3,atr:2,atrPct:1,atrPercentile:50,relativeAtrPercentile:50,emaSeparationAtr:1.05,directionalEfficiency:.8,rsi:55,roc5:.3,volumeRatio:1,volumeRatioRaw:1,openTime:start-60000,rangeHigh:101,rangeLow:95,recentLow:99,recentHigh:103,higherLow:true,lowerHigh:false,compression:.6,atrExpansionRatio:1.3,currentAtr:2,referenceAtr:2/1.3,bodyToRange:.8,closeLocation:.9,returns:[]};
     return {'5m':{...context,ema20:100.9},'15m':{...context},'1h':{...context},'4h':{...context}};
    }
    function tp(engine=new StrategyEngine(),p=policy(),side='LONG',regimePatch={}){
     const f=features(),regime={...(side==='LONG'?trend:{...trend,name:'TREND_DOWN'}),...regimePatch};
     const set=price=>{for(const frame of Object.values(f))frame.close=side==='LONG'?price:200-price;if(side==='SHORT')for(const frame of Object.values(f))Object.assign(frame,{ema20:200-101.1,ema50:101,ema20Slope:-.3,roc5:-.3,rsi:45,recentHigh:101,recentLow:97,higherLow:false,lowerHigh:true});if(side==='SHORT')f['5m'].ema20=99.1;};
     set(102);engine.detect('TESTUSDT',regime,f,market,p,start);
     set(100.5);f['5m'].roc5=side==='LONG'?-.2:.2;engine.detect('TESTUSDT',regime,f,market,p,start+30000);
     set(101.2);f['5m'].roc5=side==='LONG'?.3:-.3;
     const detected=engine.detectDetailed('TESTUSDT',regime,f,market,p,start+90000);
     assert.equal(engine.detect('TESTUSDT',regime,f,market,p,start+104999).length,0);
     require('./micro-fixture').micro(f,start+90000,start+210000,side,side==='LONG'?100.5:99.5);
     const confirmed=engine.detect('TESTUSDT',regime,f,market,p,start+210000)[0];
     return {engine,p,f,regime,detected,op:confirmed,now:start+210000};
    }
    function breakout(p=policy('BREAKOUT'),f=features(101.4)){
     const engine=new StrategyEngine();engine.detect('TESTUSDT',trend,f,market,p,start);
     require('./micro-fixture').micro(f,start,start+60000);
     return {engine,p,f,op:engine.detect('TESTUSDT',trend,f,market,p,start+60000)[0],now:start+60000};
    }
    test('Structural entry, stop and target remain fixed; quality score uses seven components',()=>{
     for(const [side,entry,stop,target]of [['LONG',101.2,98.1,107.40000000000002],['SHORT',98.8,101.9,92.59999999999998]]){
      const x=tp(undefined,undefined,side),s=score(x.op);assert.equal(x.op.entryReference,entry);assert.equal(x.op.stopPrice,stop);assert.equal(x.op.targetCandidates[0],target);assert.ok(s.score>=0&&s.score<=100);assert.equal(Object.values(s.scoreBreakdown.weights).reduce((a,b)=>a+b,0),100);
     }
     const b=breakout();assert.equal(b.op.entryReference,101.4);assert.equal(b.op.stopPrice,100);assert.equal(b.op.targetCandidates[0],104.20000000000002);assert.equal(score(b.op).score,74.14);
    });

    test('factory configuration requires real pullback confirmation and passes policy validation',()=>{
     const p=service('policy').factoryPolicy();assert.equal(policyIssues(p).length,0);
     assert.equal(new StrategyEngine().detect('TESTUSDT',trend,features(),market,p,start).length,0);
     assert.equal(p.policyFingerprint,service('policy').policyFingerprint(p));
    });
    for(const side of ['LONG','SHORT']){
     test(`TP ${side}: cached 15m distance .85 cannot authorize an executable price at 1.18 ATR`,()=>{
      const x=tp(undefined,undefined,side),sign=side==='LONG'?1:-1;
      Object.assign(x.f['15m'],{ema20:100,atr:1,close:100+sign*.85,lastUpdated:x.now-26000,observedAt:x.now-1});
      x.f['5m'].close=100+sign*1.18;
      const original=structuredClone(x.f),result=x.engine.revalidateOpportunity(x.op,x.regime,x.f,x.p,x.now);
      assert.equal(result.valid,false);assert.equal(result.status,'REJECTED_SETUP_NO_LONGER_VALID');
      assert.equal(result.reason,'Estructura o distancia EMA inválida');
      const e=result.viabilityEvidence.setup;
      assert.ok(Math.abs(Math.abs(x.f['15m'].close-100)-.85)<1e-12);
      assert.ok(Math.abs(e.emaDistanceAtr15m-1.18)<1e-12);assert.equal(e.emaDistanceAtr,e.emaDistanceAtr15m);
      assert.equal(e.emaDistanceResult,'FAIL');assert.equal(e.currentExecutablePrice,x.f['5m'].close);
      assert.equal(e.distancePriceReference,x.f['5m'].close);assert.equal(e.priceSource,'CURRENT_5M_EXECUTION_REFERENCE');
      assert.equal(e.ema20_15m,100);assert.equal(e.atr15m,1);
      assert.equal(e.contextReceivedAt,x.now-26000);assert.equal(e.contextObservedAt,x.now-26000);
      assert.equal(e.recomputedAt,x.now-1);assert.equal(e.evaluatedAt,x.now);
      assert.deepEqual(x.f,original,'revalidation never projects EMA/ATR or overwrites source times');
     });
     test(`TP ${side}: similar executable and cached prices pass, including exactly 1 ATR`,()=>{
      const x=tp(undefined,undefined,side),sign=side==='LONG'?1:-1;
      Object.assign(x.f['15m'],{ema20:100,atr:1,close:100+sign*.85});
      x.f['5m'].ema20=100;
      for(const distance of [.85,1]){
       x.f['5m'].close=100+sign*distance;
       const result=x.engine.revalidateOpportunity(x.op,x.regime,x.f,x.p,x.now);
       assert.equal(result.valid,true);assert.equal(result.opportunity.entryReference,x.f['5m'].close);
       const e=result.opportunity.revalidation.viabilityEvidence.setup;
       assert.equal(e.emaDistanceResult,'PASS');assert.equal(e.contextReceivedAt,null,'recompute is not a fabricated receipt');
       assert.ok(Math.abs(e.emaDistanceAtr15m-distance)<1e-12);
      }
     });
     test(`TP ${side}: invalid structural EMA/ATR fails safely with distance evidence`,()=>{
      for(const patch of [{ema20:NaN},{ema20:Infinity},{atr:0},{atr:-1},{atr:NaN}]){
       const x=tp(undefined,undefined,side);Object.assign(x.f['15m'],patch);
       const result=x.engine.revalidateOpportunity(x.op,x.regime,x.f,x.p,x.now);
       assert.equal(result.valid,false);assert.match(result.reason,/Features numéricas inválidas/);
       assert.equal(result.viabilityEvidence.setup.emaDistanceResult,'FAIL');assert.equal(result.viabilityEvidence.setup.emaDistanceAtr15m,null);
      }
     });
    }
    test('Alpha requires an observed correction, subsequent recovery and persistence, LONG and SHORT',()=>{
     for(const side of ['LONG','SHORT']){const x=tp(undefined,undefined,side);assert.equal(x.detected.opportunities.length,0);assert.equal(x.detected.outcomes.find(o=>o.strategy==='TREND_PULLBACK').status,'DETECTED');assert.ok(x.op);assert.equal(x.op.direction,side);assert.equal(x.op.signalStage,'CONFIRMED');assert.ok(x.op.setupTrace.recoveryEventAt>x.op.setupTrace.pullbackStartedAt);assert.ok(x.op.setupTrace.depthAtr>=.35);assert.equal(x.op.setupTrace.confirmationAt,x.now);}
    });
    test('non-contrary ambiguous structure lowers quality without requiring an EMA50 fallback',()=>{
     const x=tp(),good=score(x.op).score;x.f['15m'].higherLow=false;
     const before=structuredClone(x.op),result=x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,x.now);
     assert.equal(result.valid,true);assert.ok(score(result.opportunity).score<good);assert.deepEqual(x.op,before);
     const legacy=policy('TREND_PULLBACK',{strategyPolicies:{TREND_PULLBACK:{requireStructuralSwing:true,requireUnambiguousStructure:true,allowEma50StructureFallback:false}}});
     assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,legacy,x.now).valid,true);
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
     assert.equal(x.engine.detect('TESTUSDT',trend,x.f,market,x.p,x.now+2).length,1);
     assert.equal(x.engine.detect('TESTUSDT',trend,x.f,market,x.p,x.now+15002).length,1);
    });
    test('closed 5m cannot substitute for a closed 1m structural certificate',()=>{
     const p=policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{confirmationMode:'CANDLE_CLOSE'}}}),f=features();
     f['5mClosed']={...f['5m'],volumeRatioRaw:2,openTime:start-300000};
     const engine=new StrategyEngine();assert.equal(engine.detect('TESTUSDT',trend,f,market,p,start).length,0);
     assert.equal(engine.detect('TESTUSDT',trend,f,market,p,start+15000).length,0);
     require('./micro-fixture').micro(f,start,start+60000);const op=engine.detect('TESTUSDT',trend,f,market,p,start+60000)[0];assert.ok(op);
     assert.equal(op.confirmation.candleClosedAt,start+60000);
    });
    test('breakout hard gates retain compression, participation, direction and extension',()=>{
     const x=breakout();assert.ok(x.op);assert.equal(x.op.breakoutEvidence.referenceAtr,x.f['5m'].referenceAtr);
     for(const [frame,key,value] of [['15m','compression',1.101],['5m','volumeRatioRaw',.01],['5m','close',110],['5m','close',100]]){
      const changed=structuredClone(x.f);changed[frame][key]=value;
      assert.equal(x.engine.revalidateOpportunity(x.op,trend,changed,x.p,x.now).valid,false,key);
     }
     assert.equal(x.engine.revalidateOpportunity(x.op,{...trend,name:'UNCERTAIN'},x.f,x.p,x.now).valid,false);
    });
    test('runner safety target cannot conceal deteriorated reference reward/risk',()=>{
     const p=policy('BREAKOUT',{strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER'}}}),x=breakout(p);
     assert.equal(x.op.exitPolicy.targetR,8);assert.equal(x.op.exitPolicy.hardStopRequired,true);assert.equal(x.op.scoreExpectedRR,2);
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
      const stable=op=>JSON.parse(JSON.stringify(op,(key,value)=>['id','policyFingerprint','featureSnapshotId'].includes(key)?undefined:value));
      assert.deepEqual(stable(score(a.op)),stable(score(b.op)));
      assert.deepEqual(stable(a.engine.revalidateOpportunity(a.op,trend,a.f,a.p,a.now).opportunity),stable(b.engine.revalidateOpportunity(b.op,trend,b.f,b.p,b.now).opportunity));
     }
    });
    test('cluster confidence is deterministic and weak or overlapping evidence cannot produce adjustment',()=>{
     const items=Array.from({length:40},(_,i)=>({symbol:'TEST',closedAt:new Date(start+i*86400000),realizedR:i%2?1:-1}));
     assert.deepEqual(confidence(items,90,start+50*86400000),confidence([...items].reverse(),90,start+50*86400000));
     const l=new Learning(),op={strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'};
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
     resetModels({Configuration:{findOne:async()=>({paperGeneration:1})},Position:{findAll:async()=>items}});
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
    test('MR RSI arms; price reversal, not RSI recovery, confirms',()=>{
     const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,regimeQuality:60,volatility:'NORMAL'};
     f['5m'].open=101;Object.assign(f['15m'],{rangeLow:90,rangeHigh:101,recentHigh:101});
     const tick=(rsi,at)=>{f['5m'].rsi=rsi;return engine.detect('TESTUSDT',regime,f,market,p,at);};
     tick(67,start);tick(76,start+1000);tick(84,start+2000);
     assert.equal(engine.context('TESTUSDT').status,'EXTREME_ARMED');assert.equal(tick(75,start+18000).length,0);
     require('./micro-fixture').micro(f,start+1000,start+120000,'SHORT',100.01);
     const op=tick(84,start+120000)[0];assert.ok(op);assert.equal(op.direction,'SHORT');assert.equal(op.targetCandidates[0],95.5);
     f['5m'].rsi=85;assert.equal(engine.revalidateOpportunity(op,regime,f,p,start+120001).valid,true,'no RSI recovery hard gate');
     assert.equal(engine.revalidateOpportunity(op,trend,f,p,start+120001).valid,false);
    });
    function managedRunner(mode){
     const p=row({id:1,symbol:'TESTUSDT',mode,managedByBot:true,status:'OPEN_PROTECTED',strategy:'BREAKOUT',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:116,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(start),policySnapshot:policy('BREAKOUT',{paperFeePct:0,strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',trailingAtr:1,timeStopHours:0}}}),thesis:{orderNamespace:'alpha-test'},entryFee:0,exitState:{targetPolicy:{mode:'PARTIAL_RUNNER',hardTargetRole:'SAFETY'},stopUpdates:[]}});
     const calls=[],events={add:async()=>{}},execution=new (service('execution'))(noNetwork,events,{send:async()=>{}});
     resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>({mode})},Position:{findAll:async()=>p.status==='OPEN_PROTECTED'?[p]:[],findByPk:async()=>p},Order:{findAll:async()=>[],update:async()=>{}}});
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
     const op={symbol:p.symbol,direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[116],referenceTarget:104.6};p.settlementAsset='USDT';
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
      f['5m'].open=101;f['15m'].rangeLow=90;f['15m'].recentHigh=101;
      let op;for(const [rsi,elapsed] of [[67,0],[76,1000],[84,2000],[75,3000],[75,18000]]){f['5m'].rsi=rsi;op=engine.detect('TESTUSDT',regime,f,market,p,start+elapsed)[0];}
      require('./micro-fixture').micro(f,start+1000,start+120000,'SHORT');op=engine.detect('TESTUSDT',regime,f,market,p,start+120000)[0];
      assert.ok(op);const validated=engine.revalidateOpportunity(op,regime,f,p,start+120000);assert.equal(validated.valid,true);
      const decision=score(validated.opportunity);return {strategy:decision.strategy,direction:decision.direction,score:decision.score,breakdown:decision.scoreBreakdown,stop:decision.stopPrice,targets:decision.targetCandidates,exitPolicy:decision.exitPolicy,confirmation:decision.confirmation};
     };
     assert.deepEqual(result('PAPER'),result('LIVE'));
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
     assert.equal(score({...op,setupQuality:0},{historicalAdjustment:20}).score,87);
     assert.equal(score(op,{correlation:1}).score,100);
    });
    test('mean reversion needs actual price reversal and room inside the range',()=>{
     const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,volatility:'NORMAL'};
     f['5m'].open=101;f['15m'].rangeLow=90;f['15m'].recentHigh=101;
     let op;for(const [rsi,elapsed] of [[67,0],[76,1000],[84,2000],[75,3000],[75,18000]]){f['5m'].rsi=rsi;op=engine.detect('TESTUSDT',regime,f,market,p,start+elapsed)[0];}
      require('./micro-fixture').micro(f,start+1000,start+120000,'SHORT');op=engine.detect('TESTUSDT',regime,f,market,p,start+120000)[0];
     assert.ok(op);assert.ok(op.targetCandidates[0] > f['15m'].rangeLow);
     f['5m'].open=99;assert.equal(engine.revalidateOpportunity(op,regime,f,p,start+18000).valid,false);
    });

    test('RSI recovery waits for price reversal without consuming its candidate',()=>{
     const p=policy('MEAN_REVERSION'),engine=new StrategyEngine(),f=features(100),regime={name:'RANGE',confidence:65,volatility:'NORMAL'};
     f['5m'].open=99;f['15m'].rangeLow=90;f['15m'].recentHigh=101;
     for(const [rsi,elapsed] of [[67,0],[76,1000],[84,2000],[75,3000]]){f['5m'].rsi=rsi;assert.equal(engine.detect('TESTUSDT',regime,f,market,p,start+elapsed).length,0);}
     const candidate=engine.context('TESTUSDT').candidate;assert.ok(candidate);assert.equal(engine.context('TESTUSDT').status,'EXTREME_ARMED');
     f['5m'].open=101;assert.equal(engine.detect('TESTUSDT',regime,f,market,p,start+4000).length,0);
     require('./micro-fixture').micro(f,start+1000,start+120000,'SHORT');const op=engine.detect('TESTUSDT',regime,f,market,p,start+120000)[0];assert.ok(op);assert.equal(op.meanReversionEvidence.candidateId,candidate.candidateId);
    });

    test('canonical defaults have fixed Score weights, current strategic values and unchanged risk/scanner/Learning',()=>{
     const {factoryPolicy,policyFingerprint,SCORE_WEIGHTS}=service('policy'),p=factoryPolicy();
     assert.equal(p.minScore,52);assert.deepEqual(SCORE_WEIGHTS,{regime:10,setup:15,momentum:30,structure:10,rewardRisk:20,liquidity:10,volume:5});
     assert.equal(p.topN,100);assert.equal(p.watchN,25);assert.equal(p.scanMinutes,3);assert.equal(p.minQuoteVolume,5e6);assert.equal(p.symbolCooldownMinutes,20);
     assert.equal(p.minimumSampleSize,50);assert.equal(p.learningWindowTrades,500);assert.equal(p.learningHalfLifeDays,90);assert.equal(p.learningConfidenceAware,true);
     for(const [key,value]of Object.entries(service('risk-profiles').presets.BALANCED))assert.equal(p[key],value,key);
     assert.equal(p.policyFingerprint,policyFingerprint(p));assert.equal(policyIssues(p).length,0);
     assert.deepEqual(mergePolicy(JSON.parse(JSON.stringify(p))),p);
     const tp=p.strategyPolicies.TREND_PULLBACK,mr=p.strategyPolicies.MEAN_REVERSION,bo=p.strategyPolicies.BREAKOUT;
     assert.deepEqual([tp.minScore,tp.confirmationSeconds,tp.minPullbackDepthAtr,tp.pullbackAtr,tp.minPullbackDurationSeconds,tp.recoveryRsiLong,tp.recoveryRsiShort,tp.minVolumeRatio],[62,15,.25,1,90,48,52,.35]);
     assert.deepEqual([mr.minScore,mr.confirmationSeconds,mr.overbought,mr.oversold,mr.shortMediumThreshold,mr.shortExtremeThreshold,mr.longMediumThreshold,mr.longExtremeThreshold,mr.trailMin,mr.trailMed,mr.trailMax,mr.fixedTrail,mr.maxRangePositionLong,mr.minRangePositionShort],[60,15,68,32,74,80,26,20,5,7,9,5,.3,.7]);
     assert.deepEqual([bo.minScore,bo.confirmationSeconds,bo.viabilityCloseLocation,bo.minExtensionAtr,bo.maxExtensionAtr,p.regimeMinTimeframeEfficiency],[62,10,.25,.15,.8,.1]);
    });
    test('strategy thresholds override fallback and are persisted as the actual decision threshold',()=>{
     const {factoryPolicy,strategyMinScore}=service('policy'),{policyEvidence}=service('opportunity-lifecycle'),p=factoryPolicy();
     for(const [name,min]of [['TREND_PULLBACK',62],['MEAN_REVERSION',60],['BREAKOUT',62]]){assert.equal(strategyMinScore(p,name),min);assert.equal(policyEvidence(p,name).minScore,min);assert.equal(policyEvidence(p,name).globalMinScore,52);}
     delete p.strategyPolicies.TREND_PULLBACK.minScore;assert.equal(strategyMinScore(p,'TREND_PULLBACK'),52);
     assert.equal(strategyMinScore(policy(),'TREND_PULLBACK'),54);
     for(const value of [0,101,NaN])assert.ok(policyIssues(mergePolicy({strategyPolicies:{BREAKOUT:{minScore:value}}})).some(x=>x.field==='BREAKOUT.minScore'));
    });


    test('TP freshness rejects stale, future and missing recovery timestamps without rewriting original evidence',()=>{
     const x=tp(undefined,policy('TREND_PULLBACK',{opportunityTtlMinutes:20})),at=x.op.setupTrace.recoveryEventAt,original=structuredClone(x.op);
     const fresh=structuredClone(x.op);require('./micro-fixture').micro(x.f,at,at+600000,'LONG',100.5);fresh.microEntry.candle=x.f.microCandles[0];assert.equal(x.engine.revalidateOpportunity(fresh,trend,x.f,x.p,at+600000).valid,true);
     assert.equal(x.engine.revalidateOpportunity(x.op,trend,x.f,x.p,at+600001).valid,false);
     for(const timestamp of [undefined,NaN,x.now+100000]){const op=structuredClone(x.op);op.setupTrace.recoveryEventAt=timestamp;assert.equal(x.engine.revalidateOpportunity(op,trend,x.f,x.p,x.now).valid,false);}
     assert.deepEqual(x.op,original);
     const restored=new StrategyEngine(),saved=JSON.parse(JSON.stringify(x.op));assert.equal(restored.revalidateOpportunity(saved,trend,x.f,x.p,at+600001).valid,false);
     const state=JSON.parse(JSON.stringify(x.engine.pullbackTrace.states.get('TESTUSDT')));state.samples.at(-1).at=at+600000;restored.pullbackTrace.states.set('TESTUSDT',state);
     const result=restored.detectDetailed('TESTUSDT',trend,x.f,market,x.p,at+600001);assert.match(result.outcomes.find(o=>o.strategy==='TREND_PULLBACK').reason,/timestamp/);assert.equal(restored.pullbackTrace.states.has('TESTUSDT'),false);
     assert.equal(restored.detect('TESTUSDT',trend,x.f,market,x.p,at+600002).length,0,'continued recovery is not new evidence');
    });
    test('expired TP thesis requires a new observed correction before a fresh recovery can trigger',()=>{
     const x=tp(undefined,policy('TREND_PULLBACK',{opportunityTtlMinutes:20})),at=x.op.setupTrace.recoveryEventAt+600001;
     x.engine.pullbackTrace.states.get('TESTUSDT').samples.at(-1).at=at-1;
     x.engine.detect('TESTUSDT',trend,x.f,market,x.p,at);
     assert.equal(x.engine.alphaPending.has('TESTUSDT:TREND_PULLBACK'),false);
     const tick=(price,roc,elapsed)=>{for(const frame of Object.values(x.f))frame.close=price;x.f['5m'].roc5=roc;return x.engine.detect('TESTUSDT',trend,x.f,market,x.p,at+elapsed);};
     assert.equal(tick(102,.3,1000).length,0);assert.equal(tick(102.1,.3,2000).length,0);
     tick(100.5,-.2,10000);assert.equal(tick(101.2,.3,40000).length,0);
     require('./micro-fixture').micro(x.f,at+40000,at+150000,'LONG',100.5);const next=tick(101.2,.3,150000)[0];assert.ok(next);assert.ok(next.setupTrace.pullbackStartedAt>x.op.setupTrace.recoveryEventAt);assert.equal(next.setupTrace.recoveryEventAt,at+40000);
    });

    test('breakout admits moderate quality references while keeping viability, extension and regime hard gates',()=>{
     const p=policy('BREAKOUT'),f=features(101.4);Object.assign(f['15m'],{compression:.9});Object.assign(f['5m'],{volumeRatioRaw:.09,openTime:start-300000,atrExpansionRatio:.9,bodyToRange:.4,closeLocation:.6});
     const x=breakout(p,f);assert.ok(x.op);assert.equal(x.op.confirmation.requiredMs,0);
     const tooFar=structuredClone(f);tooFar['5m'].close=110;assert.equal(x.engine.revalidateOpportunity(x.op,trend,tooFar,p,x.now).valid,false);
     assert.equal(x.engine.revalidateOpportunity(x.op,{...trend,name:'RANGE'},f,p,x.now).valid,false);
    });
    test('breakout viability is symmetric and grades the interval between floor and quality reference',()=>{
     const p=policy('BREAKOUT',{}),scores=[];
     for(const side of ['LONG','SHORT']){
      const f=features(),regime=side==='LONG'?trend:{...trend,name:'TREND_DOWN'};
      if(side==='SHORT')for(const m of Object.values(f)){
       const high=m.high,low=m.low,rHigh=m.rangeHigh,rLow=m.rangeLow,recentHigh=m.recentHigh,recentLow=m.recentLow;
       Object.assign(m,{close:200-m.close,open:200-m.open,high:200-low,low:200-high,ema20:200-m.ema20,ema50:200-m.ema50,
        rangeHigh:200-rLow,rangeLow:200-rHigh,recentHigh:200-recentLow,recentLow:200-recentHigh,
        roc5:-m.roc5,ema20Slope:-m.ema20Slope,closeLocation:1-m.closeLocation,higherLow:false,lowerHigh:true});
      }
      const engine=new StrategyEngine();engine.detect('TESTUSDT',regime,f,market,p,start);
      require('./micro-fixture').micro(f,start,start+60000,side);const op=engine.detect('TESTUSDT',regime,f,market,p,start+60000)[0];assert.ok(op);scores.push(score(op).score);
      const revalidate=(location,patch={})=>{const fresh=structuredClone(f);Object.assign(fresh['5m'],patch,{closeLocation:side==='LONG'?location:1-location});return engine.revalidateOpportunity(op,regime,fresh,p,start+60001);};
      for(const location of [0,.249])assert.equal(revalidate(location).valid,false);
      for(const location of [.25,.4,.6,.9])assert.equal(revalidate(location).valid,true);
      assert.ok(revalidate(.6).opportunity.momentumQuality>revalidate(.4).opportunity.momentumQuality);
      for(const patch of [{bodyToRange:0},{bodyToRange:.05},{atrExpansionRatio:.01},{atrExpansionRatio:.5}])assert.equal(revalidate(.8,patch).valid,true,'body and expansion remain quality references');
      for(const patch of [{bodyToRange:-.1},{bodyToRange:1.1},{atrExpansionRatio:0}])assert.equal(revalidate(.8,patch).valid,false,'impossible feature values are rejected');
      const before=structuredClone(op);assert.equal(revalidate(0).valid,false);assert.deepEqual(op,before,'fresh final frame overrides the saved good close without rewriting the snapshot');
      const {qualities}=service('alpha'),c=p.strategyPolicies.BREAKOUT;
      assert.deepEqual(qualities(op,f,regime,c,start+11000),qualities(op,f,regime,{...c,viabilityCloseLocation:.35},start+11000),'floor introduces no score penalty');
      assert.deepEqual(score(op).scoreBreakdown.weights,{regime:10,setup:15,momentum:30,structure:10,rewardRisk:20,liquidity:10,volume:5});
     }
     assert.equal(scores[0],scores[1],'mirrored LONG/SHORT inputs have identical normalized score');
    });
    test('viability floor is fingerprinted, below quality reference and completed when a setting is omitted',()=>{
     const {factoryPolicy,policyFingerprint}=service('policy'),p=factoryPolicy();
     assert.equal(p.strategyPolicies.BREAKOUT.viabilityCloseLocation,.25);
     const old=structuredClone(p);delete old.strategyPolicies.BREAKOUT.viabilityCloseLocation;
     assert.equal(mergePolicy(old).strategyPolicies.BREAKOUT.viabilityCloseLocation,.25);
     assert.notEqual(policyFingerprint(old),p.policyFingerprint);
     for(const value of [0,.24,.6,NaN]){const invalid=mergePolicy({...p,strategyPolicies:{BREAKOUT:{viabilityCloseLocation:value}}});assert.ok(policyIssues(invalid).some(i=>i.field==='BREAKOUT.viabilityCloseLocation'));}
    });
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

    test('configuration saves current policy parameters without migration or a preset, validating hard floors',()=>{
     const p=service('policy').factoryPolicy();assert.equal(policyIssues(p).length,0);
     for(const bad of [{regimeMinTimeframeEfficiency:.09},{strategyPolicies:{BREAKOUT:{minExtensionAtr:.14}}},{strategyPolicies:{MEAN_REVERSION:{maxRangePositionLong:.41}}},{strategyPolicies:{MEAN_REVERSION:{minRangePositionShort:.59}}}])assert.ok(policyIssues(mergePolicy({...p,...bad})).length);
     const modified=mergePolicy({...p,strategyPolicies:{...p.strategyPolicies,TREND_PULLBACK:{...p.strategyPolicies.TREND_PULLBACK,minScore:61}}});
     assert.equal(modified.strategyPolicies.TREND_PULLBACK.minScore,61);assert.notEqual(modified.policyFingerprint,p.policyFingerprint);assert.equal(p.strategyPolicies.TREND_PULLBACK.minScore,62);
    });
    for(const side of ['LONG','SHORT'])test(`TP ${side}: depth .249/.25, EMA 1 ATR, 15-second recovery and CLOSED 1m use fresh evidence`,()=>{
     const p=policy('TREND_PULLBACK',{}),x=tp(undefined,p,side),now=x.now;
     assert.ok(x.op);assert.equal(x.op.confirmation.requiredMs,0);
     const revalidate=(patch,trace={},price)=>{const f=structuredClone(x.f),op=structuredClone(x.op);Object.assign(f['15m'],patch);Object.assign(op.setupTrace,trace);if(price!=null)f['5m'].close=price;return x.engine.revalidateOpportunity(op,x.regime,f,p,now);};
     assert.equal(revalidate({}, {maxPullbackDepth:.249*x.f['15m'].atr}).valid,false);
     assert.equal(revalidate({}, {maxPullbackDepth:.25*x.f['15m'].atr}).valid,true);
     assert.equal(revalidate({}, {},x.f['15m'].ema20+(side==='LONG'?1:-1)*x.f['15m'].atr*1.001).valid,false);
     assert.equal(revalidate({}, {pullbackDurationMs:14999}).valid,false);
     assert.equal(revalidate({}, {pullbackDurationMs:15000}).valid,true);
     const early=structuredClone(x.op);early.confirmation.confirmationAt=now-1;early.confirmation.conditionValidSince=now-14999;
     assert.equal(x.engine.revalidateOpportunity(early,x.regime,x.f,p,now).valid,true);
     const final=revalidate({});assert.equal(final.opportunity.featuresSnapshot.viabilityEvidence.setup.emaDistanceAtr,Math.abs(x.f['5m'].close-x.f['15m'].ema20)/x.f['15m'].atr);
     assert.equal(final.opportunity.revalidation.viabilityEvidence.at,now);
     const rsi=structuredClone(x.f);rsi['5m'].rsi=side==='LONG'?35:65;
     assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,rsi,p,now).valid,true,'RSI is a quality reference');
     for(const change of [{higherLow:false,lowerHigh:false}])assert.equal(revalidate(change).valid,true,'ambiguous non-contrary structure is quality');
    });
    function mirrored(f){const copy=structuredClone(f);for(const m of Object.values(copy)){
     const high=m.high,low=m.low,rHigh=m.rangeHigh,rLow=m.rangeLow,recentHigh=m.recentHigh,recentLow=m.recentLow;
     Object.assign(m,{close:200-m.close,open:200-m.open,high:200-low,low:200-high,ema20:200-m.ema20,ema50:200-m.ema50,rsi:100-m.rsi,
      rangeHigh:200-rLow,rangeLow:200-rHigh,recentHigh:200-recentLow,recentLow:200-recentHigh,roc5:-m.roc5,ema20Slope:-m.ema20Slope,closeLocation:1-m.closeLocation,higherLow:false,lowerHigh:true});
    }return copy;}
    for(const side of ['LONG','SHORT'])test(`BO ${side}: location .25 and extension .15 are inclusive; references remain soft and max 1.50 stays`,()=>{
     const p=policy('BREAKOUT',{}),f=side==='LONG'?features(101.4):mirrored(features(101.4)),regime=side==='LONG'?trend:{...trend,name:'TREND_DOWN'},engine=new StrategyEngine();
     engine.detect('TESTUSDT',regime,f,market,p,start);require('./micro-fixture').micro(f,start,start+60000,side);const op=engine.detect('TESTUSDT',regime,f,market,p,start+60000)[0];assert.ok(op);
     const check=(location,extension,patch={})=>{const fresh=structuredClone(f),sign=side==='LONG'?1:-1;Object.assign(fresh['5m'],patch,{closeLocation:side==='LONG'?location:1-location});
      if(extension!=null)fresh['5m'].close=op.breakoutEvidence.level+sign*extension*fresh['5m'].atr;
      // Keep the original target far enough away when testing the independent extension maximum.
      const proposal={...op,referenceTarget:op.breakoutEvidence.level+sign*30};return engine.revalidateOpportunity(proposal,regime,fresh,p,start+60001);};
     assert.equal(check(.249,.15).valid,false);assert.equal(check(.25,.149).valid,false);assert.equal(check(.25,.15).valid,true);
     assert.equal(check(.6,1.50).valid,true);assert.equal(check(.6,1.501).valid,false);
     for(const patch of [{bodyToRange:0},{bodyToRange:.05},{atrExpansionRatio:.01}])assert.equal(check(.3,.3,patch).valid,true);
     const good=check(.6,.3),mediocre=check(.3,.3);assert.ok(good.opportunity.momentumQuality>mediocre.opportunity.momentumQuality);
     assert.ok(Math.abs(good.opportunity.featuresSnapshot.viabilityEvidence.setup.extensionAtr-.3)<1e-12);
     assert.equal(op.featuresSnapshot.viabilityEvidence.setup.minimumCloseLocation,.25);
    });
    test('mirrored LONG/SHORT breakouts have identical normalized score and no extra floor penalty',()=>{
     const p=policy('BREAKOUT',{}),ops=[];
     for(const side of ['LONG','SHORT']){const f=side==='LONG'?features(101.4):mirrored(features(101.4)),regime=side==='LONG'?trend:{...trend,name:'TREND_DOWN'},e=new StrategyEngine();e.detect('TESTUSDT',regime,f,market,p,start);require('./micro-fixture').micro(f,start,start+60000,side);ops.push(e.detect('TESTUSDT',regime,f,market,p,start+60000)[0]);}
     assert.equal(score(ops[0]).score,score(ops[1]).score);
     const {qualities}=service('alpha'),c=p.strategyPolicies.BREAKOUT;assert.deepEqual(qualities(ops[0],features(),trend,c,start+10000),qualities(ops[0],features(),trend,{...c,minExtensionAtr:.3,viabilityCloseLocation:.35},start+10000));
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
    for(const side of ['LONG','SHORT'])test(`MR ${side}: RSI 68/32, recovery 5/7/9, fresh range position and CLOSED reversal`,()=>{
     const x=meanReversionFixture(side),c=x.p.strategyPolicies.MEAN_REVERSION,state=x.engine.context('TESTUSDT');
     for(const [short,long,trail]of [[68,32,5],[74,26,7],[80,20,9]])assert.equal(state.trail(side==='SHORT'?short:long,side,c),trail);
     assert.equal(state.trail(side==='SHORT'?90:10,side,{...c,dynamicEnabled:false}),5);
     assert.equal(x.op.confirmation.requiredMs,0);assert.equal(x.op.meanReversionEvidence.rangeLow,90);assert.equal(x.op.meanReversionEvidence.rangeHigh,110);
     const check=position=>{const f=structuredClone(x.f);f['5m'].close=90+position*20;return x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,start+120001);};
     const boundary=side==='LONG'?.4:.6;
     assert.equal(check(boundary).valid,true);assert.equal(check(side==='LONG'?.401:.599).valid,false);assert.equal(check(.5).valid,false);
     const next=check(boundary).opportunity;assert.ok(Math.abs(next.meanReversionEvidence.rangePosition-boundary)<1e-12);assert.equal(next.meanReversionEvidence.rangeObservedAt,x.op.meanReversionEvidence.rangeObservedAt);assert.equal(next.meanReversionEvidence.currentRangeObservedAt,start+120001);assert.equal(next.featuresSnapshot.viabilityEvidence.setup.rangeLow,90);
     for(const range of [{rangeLow:100,rangeHigh:100},{rangeLow:NaN,rangeHigh:110},{rangeLow:110,rangeHigh:90}]){const f=structuredClone(x.f);Object.assign(f['15m'],range);assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,start+120001).valid,false);}
     const reversed=structuredClone(x.f);reversed['5m'].close=side==='LONG'?96:104;assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,reversed,x.p,start+120001).valid,false);
     const outside=structuredClone(x.f);outside['5m'].rsi=side==='LONG'?26:74;assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,outside,x.p,start+120001).valid,true);
    });
    test('MR mirrors RSI/range/reversal quality for LONG and SHORT',()=>{
     const a=meanReversionFixture('LONG'),b=meanReversionFixture('SHORT');assert.ok(Math.abs(a.op.meanReversionEvidence.rangePosition-(1-b.op.meanReversionEvidence.rangePosition))<1e-12);
     assert.equal(score(a.op).score,score(b.op).score);assert.equal(a.op.meanReversionEvidence.trail,b.op.meanReversionEvidence.trail);
    });
    test('primary efficiency is required; weak 4h is context, incomplete context still rejects',()=>{
     for(const strategy of ['BREAKOUT','TREND_PULLBACK']){
      const x=strategy==='BREAKOUT'?breakout():tp(),f=structuredClone(x.f);
      f['4h'].directionalEfficiency=.01;
      assert.equal(classify(f,x.p).name,'TREND_UP');assert.equal(x.engine.revalidateOpportunity(x.op,classify(f,x.p),f,x.p,x.now).valid,true);
      f['1h'].directionalEfficiency=.099;assert.equal(x.engine.revalidateOpportunity(x.op,classify(f,x.p),f,x.p,x.now).valid,false);
      f['1h'].directionalEfficiency=.5;f['4h'].directionalEfficiency=undefined;assert.equal(x.engine.revalidateOpportunity(x.op,trend,f,x.p,x.now).valid,false);
     }
     const x=meanReversionFixture();assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,x.f,x.p,start+120001).valid,true);
    });
    test('history filters and Learning remain scoped to environment and measurement without strategy versions',async()=>{
     const queries=[],p=policy('BREAKOUT',{mode:'LIVE',settlementAsset:'USDT'}),l=new Learning();
     resetModels({Position:{findAll:async q=>{queries.push(q);return [];}},Configuration:{findOne:async()=>({mode:'LIVE',settlementAsset:'USDT'})}});
     await l.closedTrades(p);assert.equal(queries[0].where.mode,'LIVE');assert.equal(queries[0].where.settlementAsset,'USDT');assert.equal(queries[0].where[require('sequelize').Op.and],undefined);
     const where=service('history').historyWhere({mode:'LIVE',settlementAsset:'USDT',accountingPeriod:{generation:2}},{strategy:'BREAKOUT',direction:'SHORT'});
     assert.equal(where.filtered.strategy,'BREAKOUT');assert.equal(where.filtered.side,'SHORT');assert.equal(where.filtered.mode,'LIVE');assert.ok(where.filtered[require('sequelize').Op.and]);
     const evidence={key:'strategy:BREAKOUT',confidenceAware:true,eligibleForAdjustment:true,count:100,clusterCount:40,effectiveSampleSize:80,weightedExpectancyR:1,confidenceInterval:[.2,1.2]};
     assert.equal(l.adjustment([evidence],{strategy:'BREAKOUT'}).points,3);
    });
    test('decision gates use 60/58/58 at admission and final execution; equality passes and falling below rejects',async()=>{
     const Engine=service('engine'),{factoryPolicy,strategyMinScore}=service('policy');
     for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const phase of ['AT_THRESHOLD','BELOW_ADMISSION','BELOW_FINAL']){
      const p=factoryPolicy(),threshold=strategyMinScore(p,strategy),bot={mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:p,revision:1},e=Object.create(Engine.prototype),rejected=[],opened=[],observed=[];let planned=false;
      const quality=q=>({regimeConfidence:q,volatilitySuitability:q,setupQuality:q,momentumQuality:q,structureQuality:q,expectedRR:3*q/100,scoreExpectedRR:3*q/100,liquidityQuality:q,spreadPct:.12*(1-q/100),funding:(1-q/100)/500,holdingHorizonHours:8,volumeQuality:q});
      const signal={id:'threshold-'+strategy,symbol:'TESTUSDT',strategy,direction:'LONG',regime:'TREND_UP',...quality(phase==='BELOW_ADMISSION'?threshold-.01:threshold),entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104],featuresSnapshot:{},validUntil:Date.now()+60000};
      resetModels({Position:{findAll:async()=>[],findOne:async()=>null}});
      Object.assign(e,{config:async()=>bot,binance:{exchange:async()=>({tick:'0.01',step:'0.001'}),exchangeWithBrackets:async()=>({}),executionLiquidity:async()=>({accepted:true,at:Date.now(),worstPrice:100,maxSlippagePct:.12})},reconcileLive:async()=>{},fail:async error=>{throw error;},features:new Map(),opportunities:new Map(),market:{lock:false},closeAll:{busy:false},learning:new Learning(),learningStatistics:async()=>{e.cachedLearning={stats:[]};},financial:async()=>({}),validateOpportunity:op=>{if(planned&&phase==='BELOW_FINAL')Object.assign(op,quality(threshold-.01));return {valid:true};},observeOpportunity:(op,event)=>observed.push(event),rejectOpportunity:async(op,status)=>rejected.push(status),journal:async()=>{},finalizeOpportunity:async()=>{},universe:{get:()=>({tick:'0.01',step:'0.001'})},strategies:{context:()=>({holdPosition(){}}),pullbackTrace:{states:new Map()}},portfolio:{state:async()=>({}),exposure:()=>({maxCorrelation:0}),plan:()=>{planned=true;return {accepted:true,quantity:1};}},execution:{open:async()=>{opened.push(strategy);return {id:1};}}});
      await e.decide(signal);
      assert.equal(opened.length,phase==='AT_THRESHOLD'?1:0,strategy+' '+phase);assert.deepEqual(rejected,phase==='AT_THRESHOLD'?[]:['REJECTED_LOW_SCORE']);
      assert.equal(observed.find(event=>event.type==='EVALUATION_STARTED').evidence.policySnapshot.minScore,threshold);
      assert.equal(observed.some(event=>event.type==='SCORE_APPROVED'),phase!=='BELOW_ADMISSION');
     }
    });
    test('Top100 hydration stays at 400 bounded public calls with four scanner workers',async()=>{
     const Market=service('market'),p=service('policy').factoryPolicy(),now=Date.now(),rows=Array.from({length:120},(_,i)=>({openTime:now-(120-i)*14400000,open:100+i*.1,high:101+i*.1,low:99+i*.1,close:100.5+i*.1,volume:100}));let calls=0,active=0,peak=0,index=0;
     const market=new Market({candles:async args=>{assert.equal(args.limit,120);calls++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return rows;}},()=>{},()=>{});
     await Promise.all(Array.from({length:4},async()=>{while(index<p.topN)await market.hydrate('TEST'+index++);}));
     assert.equal(calls,400);assert.ok(peak<=16);assert.equal(calls*2,800);assert.equal(market.books.size,100);
    });
    test('accepted fleeting observations survive Engine coalescing, execute one partial and preserve BE on restart, mirrored',async()=>{
     for(const side of ['LONG','SHORT']){
      const x=managedRunner('LIVE'),sign=side==='LONG'?1:-1;
      Object.assign(x.p,{side,strategy:'TREND_PULLBACK',stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*4,
       thesis:{...x.p.thesis,entryFilledAt:new Date(start).toISOString()},policySnapshot:policy('TREND_PULLBACK',{strategyPolicies:{TREND_PULLBACK:{timeStopHours:0}}})});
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
     const x=managedRunner('LIVE');Object.assign(x.p,{strategy:'TREND_PULLBACK',thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:policy()});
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
     const x=managedRunner('LIVE');Object.assign(x.p,{strategy:'TREND_PULLBACK',thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:policy()});
     x.manager.trackPosition(x.p,start);x.manager.observePrice(x.p.symbol,102.5,start+1000,start+1000);
     await x.manager.flushAll();assert.equal(x.calls.length,0);assert.equal(x.p.partialTaken,undefined);assert.equal(x.p.exitState.excursion.reachedR['1.25'],start+1000);
     const restarted=new ExitManager(x.execution,{add:async()=>{}});await restarted.onPrice(x.p.symbol,101,start+2000);
     assert.equal(x.p.partialTaken,true);assert.equal(x.calls.filter(c=>c.reason==='PARTIAL_TAKE_PROFIT').length,1);assert.equal(x.calls.filter(c=>c.reason==='BREAK_EVEN').length,1);
    });
    test('post-fill OHLC high/low acquires fleeting eligibility with close below threshold, LONG/SHORT mirrored',async()=>{
     for(const side of ['LONG','SHORT']){
      const x=managedRunner('LIVE'),sign=side==='LONG'?1:-1;
      Object.assign(x.p,{side,strategy:'TREND_PULLBACK',stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*4,
       thesis:{entryFilledAt:new Date(start).toISOString()},policySnapshot:policy('TREND_PULLBACK',{strategyPolicies:{TREND_PULLBACK:{timeStopHours:0}}})});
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
    test('Pullback quality and contrary viability are mirrored; one micro certificate confirms',()=>{
     for(const side of ['LONG','SHORT']){
      const x=tp(undefined,undefined,side),sign=side==='LONG'?1:-1,good=score(x.op).score;
      for(const slope of [0,-sign*.04]){const f=structuredClone(x.f);f['15m'].ema20Slope=slope;const r=x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,x.now);assert.equal(r.valid,true);assert.ok(score(r.opportunity).score<good);}
      for(const slope of [-sign*.3,NaN]){const f=structuredClone(x.f);f['15m'].ema20Slope=slope;const r=x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,x.now);assert.equal(r.valid,false);assert.match(r.reason,/PULLBACK_LOCAL_MOMENTUM_CONTRARY/);}
      for(const flags of [{higherLow:true,lowerHigh:true},{higherLow:false,lowerHigh:false}]){const f=structuredClone(x.f);Object.assign(f['15m'],flags);const r=x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,x.now);assert.equal(r.valid,true);assert.ok(score(r.opportunity).score<good);}
      const missing=structuredClone(x.f);delete missing['15m'].higherLow;assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,missing,x.p,x.now).valid,false,'missing data is not ambiguous structure');
      const f=structuredClone(x.f);Object.assign(f['15m'],{higherLow:side==='SHORT',lowerHigh:side==='LONG'});const r=x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,x.now);assert.equal(r.valid,false);assert.match(r.reason,/PULLBACK_STRUCTURE_CONTRARY/);
     }
    });
    for(const side of ['LONG','SHORT']){
     test(`TP ${side}: HIGH_VOLATILITY confirms with a real pullback and CLOSED micro`,()=>{
      const x=tp(undefined,undefined,side,{volatility:'HIGH_VOLATILITY'});assert.ok(x.op);
      assert.equal(x.engine.revalidateOpportunity(x.op,x.regime,x.f,x.p,x.now).valid,true);
      const incomplete=structuredClone(x.f);incomplete.microCandles=[];const op=structuredClone(x.op);delete op.microEntry;
      assert.equal(x.engine.revalidateOpportunity(op,x.regime,incomplete,x.p,x.now).valid,false);
     });
     test(`BO ${side}: HIGH_VOLATILITY and compression 1.05 admit acceptance without a retest`,()=>{
      const f=side==='LONG'?features():mirrored(features()),p=policy('BREAKOUT'),engine=new StrategyEngine();
      f['1h'].relativeAtrPercentile=90;f['15m'].compression=1.05;const regime=classify(f,p);
      assert.equal(regime.volatility,'HIGH_VOLATILITY');assert.equal(regime.name,side==='LONG'?'TREND_UP':'TREND_DOWN');
      const first=engine.detectDetailed('TESTUSDT',regime,f,market,p,start).detected[0];assert.ok(first);
      require('./micro-fixture').micro(f,start,start+60000,side);const op=engine.detect('TESTUSDT',regime,f,market,p,start+60000)[0];
      assert.ok(op);assert.equal(op.microEntry.stage,'ACCEPTANCE_CONFIRMED');assert.equal(op.microEntry.retestAt,undefined);
      assert.equal(op.confirmation.requiredMs,0);assert.equal(op.id,first.id);
      assert.equal(engine.revalidateOpportunity(op,regime,f,p,start+60000).valid,true);
     });
     for(const strategy of ['TREND_PULLBACK','BREAKOUT'])test(`${strategy} ${side}: neutral/weak 4h passes; strong opposite 4h vetoes`,()=>{
      const x=strategy==='TREND_PULLBACK'?tp(undefined,undefined,side):(()=>{
       const f=side==='LONG'?features():mirrored(features()),p=policy('BREAKOUT'),engine=new StrategyEngine(),regime=classify(f,p);
       engine.detect('TESTUSDT',regime,f,market,p,start);require('./micro-fixture').micro(f,start,start+60000,side);
       return {f,p,engine,regime,now:start+60000,op:engine.detect('TESTUSDT',regime,f,market,p,start+60000)[0]};})();
      const sign=side==='LONG'?1:-1,f=structuredClone(x.f),initial=classify(f,x.p).regimeQuality;
      Object.assign(f['4h'],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0,directionalEfficiency:.01});
      const neutral=classify(f,x.p);assert.equal(neutral.name,x.regime.name);assert.ok(neutral.regimeQuality<initial);
      assert.equal(x.engine.revalidateOpportunity(x.op,neutral,f,x.p,x.now).valid,true);
      Object.assign(f['4h'],{ema20:100-sign,ema50:100+sign,ema20Slope:-sign*.1,emaSeparationAtr:1,directionalEfficiency:.1});
      assert.equal(x.engine.revalidateOpportunity(x.op,classify(f,x.p),f,x.p,x.now).valid,true,'weak opposition is quality');
      Object.assign(f['4h'],{ema20Slope:-sign*.5,directionalEfficiency:.8});
      assert.equal(x.engine.selectorResult(x.regime,f,x.p).find(item=>item.strategy===strategy).eligible,false);
      assert.equal(classify(f,x.p).name,'UNCERTAIN');const rejected=x.engine.revalidateOpportunity(x.op,x.regime,f,x.p,x.now);
      assert.equal(rejected.valid,false);assert.match(rejected.reason,/HTF_STRONGLY_OPPOSED/,'a supplied regime cannot bypass the veto');
     });
    }
    test('8-minute TTL is frozen through repeated confirmations; stale, RR and economics still block',()=>{
     const x=breakout(),expires=x.op.validUntil,identity=x.op.id;
     assert.equal(expires-x.op.timestamp,8*60000);
     require('./micro-fixture').micro(x.f,start+6*60000,start+7*60000);
     const next=x.engine.detect('TESTUSDT',trend,x.f,market,x.p,start+7*60000)[0];assert.equal(next.id,identity);assert.equal(next.validUntil,expires);
     assert.equal(x.engine.revalidateOpportunity(next,trend,x.f,x.p,expires).valid,false);
     const far=structuredClone(x.f);far['5m'].close=103.9;const bad=x.engine.revalidateOpportunity(next,trend,far,x.p,start+7*60000);assert.equal(bad.valid,false);assert.match(bad.reason,/RR actual insuficiente/);
     const risk=new (service('portfolio').PortfolioRiskEngine)();assert.equal(risk.plan({...next,score:100},x.p,{state:'RISK_LOCKED',reason:'DAILY_LOSS'},[],new Map()).reason,'RISK_LOCKED');
     assert.equal(service('live-fees').economicViability({...next,entryReference:100,stopPrice:99.9,referenceTarget:100.2,targetCandidates:[100.2]},x.p).reason,'NET_RISK_REWARD_INSUFFICIENT');
     const Engine=service('engine'),e=Object.create(Engine.prototype);e.market={fresh:()=>false};assert.equal(e.validateOpportunity({...next,validUntil:Date.now()+60000},x.p,'PAPER').status,'REJECTED_STALE');
    });
    test('economic admission uses one minimum, mirrored costs, and all three strategies without changing targets',()=>{
     const {economicViability}=service('live-fees'),p=mergePolicy();
     for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const direction of ['LONG','SHORT']){
      const sign=direction==='LONG'?1:-1,op={strategy,direction,entryReference:100,stopPrice:100-sign*2,targetCandidates:[100+sign*4]};
      const low=economicViability(op,p);assert.equal(low.accepted,true);assert.ok(low.evidence.expectedNetTargetR>=1.5);assert.ok(low.evidence.expectedEntryFeeUsd>0);assert.equal(low.evidence.expectedFundingCostUsd,null);
      const high=economicViability(op,{...p,liveFeeEstimatePct:1});assert.equal(high.accepted,false);assert.equal(high.reason,'NET_RISK_REWARD_INSUFFICIENT');
      assert.equal(economicViability({...op,targetCandidates:[100+sign*2]},p).reason,'REJECTED_LOW_RR');
      assert.equal(economicViability(op,p,{feeEstimate:{ratePct:0}}).evidence.feeRatePct,p.liveFeeEstimatePct,'zero cannot weaken the canonical floor');
      assert.equal(economicViability(op,p,{liquidity:{accepted:true,expectedPrice:100+sign*.3,source:'PUBLIC_DEPTH_20'}}).accepted,true);
      const depth=economicViability(op,p,{liquidity:{accepted:true,expectedPrice:100+sign*.45,source:'PUBLIC_DEPTH_20'}});assert.equal(depth.accepted,false);
      const mr={...op,targetCandidates:[100+sign*3.2]};assert.equal(economicViability(mr,p).evidence.grossRiskReward,1.6000000000000014);
     }
     const xaut={direction:'SHORT',entryReference:4109.89,stopPrice:4115.98,targetCandidates:[4097.75]};assert.equal(economicViability(xaut,p).reason,'NET_RISK_REWARD_INSUFFICIENT');
     const hbar={direction:'SHORT',entryReference:.09265,stopPrice:.09305,targetCandidates:[.09197]};assert.equal(economicViability(hbar,p).reason,'NET_RISK_REWARD_INSUFFICIENT');
     const exhausted=economicViability({direction:'LONG',entryReference:100,stopPrice:99.9,targetCandidates:[100.2]},{...p,liveFeeEstimatePct:1});assert.ok(exhausted.evidence.expectedNetTargetProfitUsd<=0);assert.equal(exhausted.accepted,false);
     assert.equal(mergePolicy().policyFingerprint,mergePolicy().policyFingerprint);assert.notEqual(mergePolicy({...p,strategyPolicies:{TREND_PULLBACK:{requireLocalMomentumAlignment:true}}}).policyFingerprint,p.policyFingerprint);
    });
    test('scanner limits accept 100/25 and enforce integer counts and Watch within Top',()=>{
     const p=service('policy').factoryPolicy(),{policyLimits}=service('policy-validation');
     assert.equal(policyLimits.topN.max,100);assert.equal(policyLimits.watchN.max,25);
     assert.equal(policyIssues(p).length,0);
     for(const patch of [{topN:101},{watchN:26},{topN:24,watchN:25},{topN:0},{watchN:0},{topN:99.5},{watchN:24.5},{topN:NaN},{watchN:Infinity}])assert.ok(policyIssues({...p,...patch}).length,JSON.stringify(patch));
     for(const patch of [{topN:25,watchN:25},{topN:1,watchN:1},{topN:100,watchN:25}])assert.equal(policyIssues({...p,...patch}).length,0);
     assert.deepEqual([p.scanMinutes,p.minQuoteVolume,p.watchMinResidenceMinutes,p.maxSpreadPct,p.maxFundingAbs],[3,5e6,10,.12,.002]);
    });
    test('universe admits 5M, diagnoses every gate and ranks suitability without megacap volume dominance',async()=>{
      const Universe=service('universe'),p=service('policy').factoryPolicy(),symbols=[],tickers=[],books=[],funding=[];
      assert.equal(p.minQuoteVolume,5e6);assert.equal(p.topN,100);assert.equal(p.watchN,25);assert.equal(p.scanMinutes,3);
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
      const top=await u.refresh({...p,topN:2},start);assert.deepEqual(top.map(x=>x.symbol),['SMALL','BOUNDARY']);assert.equal(u.get('MEGA').eligible,true);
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
      const inferior={symbol:'WORST',watchPriorityScore:20};assert.equal(scanner.choose([...rows,inferior],new Map([['WORST',start-1000]]),25,600000,start).some(x=>x.symbol==='WORST'),false);
    });
    test('execution depth validates order size, both sides, spread, slippage and freshness with one public GET',async()=>{
      const Binance=service('binance'),{assessDepth}=Binance,p=service('policy').factoryPolicy();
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
      const Binance=service('binance'),p=service('policy').factoryPolicy(),client=new Binance({},{}),symbol='币安人生USDT';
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
      const Binance=service('binance'),client=new Binance({},{}),symbol='币安人生USDT',p=service('policy').factoryPolicy();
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
      const Engine=service('engine'),Scanner=service('scanner'),p=service('policy').factoryPolicy(),e=Object.create(Engine.prototype),saved=[];
      const rows=['GOOD','BAD'].map(symbol=>({...market,symbol,eligible:true,exclusionReasons:[]}));
      resetModels({Position:{findAll:async()=>[]},MarketSnapshot:{create:async x=>saved.push(x)}});
      Object.assign(e,{binance:{publicRequestCount:0},config:async()=>({mode:'PAPER',state:'STOPPED',settlementAsset:'USDT',policy:p}),
        universe:{total:2,rows,diagnostics:{eligibleByLiquidity:2,excludedByData:0},refresh:async()=>rows},
        market:{active:false,streams:new Map(),hydrate:async symbol=>{if(symbol==='BAD')throw Error('fixture incomplete candles');},features:()=>features()},
        strategies:{preview:()=>({selections:[{strategy:'TREND_PULLBACK',eligible:true}],proximity:30})},scanner:new Scanner(),watchRows:[],watchResidence:new Map(),features:new Map(),regimes:new Map(),journal:async()=>{},events:{add:async()=>{}}});
      const scan=await e.scan();assert.equal(scan.analyzed,1);assert.equal(e.lastAnalyzedCount,1);assert.equal(saved.length,1);assert.equal(scan.eligible,1);
      assert.equal(e.scanDiagnostics.analyzedAttempted,2);assert.equal(e.scanDiagnostics.excludedByData,1);assert.deepEqual(e.scanDiagnostics.analysisDataFailures,['BAD']);assert.equal(rows[1].reason,'INSUFFICIENT_DATA');
    });
    test('Top100 scan coalesces, keeps four workers and subscribes Watch25 plus open positions',async()=>{
      const Engine=service('engine'),Scanner=service('scanner'),p=service('policy').factoryPolicy(),e=Object.create(Engine.prototype),saved=[],watched=[];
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
    const {mergePolicy}=service('policy');
    const {policyIssues}=service('policy-validation');
    const risk=new PortfolioRiskEngine();
    const op={symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,spreadPct:0.02,funding:0,volatility:1,validUntil:2000};
    const base={state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,availableRisk:150,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
    const exchange={filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
    function plan(portfolio={},policy={},candidate={},positions=[]) {return risk.plan({...op,...candidate},mergePolicy(policy),{...base,...portfolio},positions,new Map(),exchange,1000);}
    test('stop defines risk and notional before minimum integer leverage',()=>{
      const p=plan();assert.equal(p.accepted,true);assert.equal(p.riskUsd,50);assert.equal(p.notional,2500);assert.equal(p.leverage,1);
      const wider=plan({}, {}, {stopPrice:96,invalidationPrice:96,targetCandidates:[108.8]});assert.equal(wider.riskUsd,p.riskUsd);assert.equal(wider.notional,1250);
      const marginLimited=plan({freeCapital:1300});assert.equal(marginLimited.leverage,2);
    });
    test('10000 account rejects 22.53 notional residual after directional cap',()=>{
      const p=plan({longRisk:109.5494});assert.equal(p.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(p.sizing.bindingConstraint,'MAX_DIRECTIONAL_RISK');assert.equal(p.sizing.requestedRiskUsd,50);assert.ok(p.sizing.effectiveRiskFraction<0.01);
    });
    test('relative policy accepts a small account and rejects capital/step residual',()=>{
      const p=plan({capital:100,riskBasis:100,freeCapital:100,availableRisk:1.5},{},{entryReference:10,stopPrice:9.8,invalidationPrice:9.8,targetCandidates:[10.44]});assert.equal(p.accepted,true);assert.ok(p.notional<100);
      const insufficient=plan({freeCapital:5});assert.equal(insufficient.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(insufficient.sizing.bindingConstraint,'AVAILABLE_CAPITAL');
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
      assert.equal(p.reason,'REJECTED_INSUFFICIENT_MEANINGFUL_RISK');assert.equal(p.sizing.bindingConstraint,'MAX_CORRELATED_RISK');assert.equal(p.exposure.pairs[0].correlation,null);assert.equal(p.exposure.pairs[0].positionId,7);assert.equal(p.exposure.pairs[0].conservativeAssumption,true);
    });
    test('post-fill checks fees, directional/symbol limits, RR and meaningful fraction',()=>{
      const policy=mergePolicy(),p=plan();
      const check=(fields={})=>risk.validatePostFill({op,fillPrice:100,quantity:p.quantity,leverage:p.leverage,policy,portfolio:base,positions:[],featureMap:new Map(),exchange,plan:p,...fields});
      assert.equal(check().accepted,true);
      assert.ok(check({fillPrice:100.1,entryCommission:1}).violations.includes('MAX_RISK_PER_TRADE'));
      assert.ok(check({quantity:0.1}).violations.includes('INSUFFICIENT_MEANINGFUL_RISK'));
      assert.ok(check({portfolio:{...base,longRisk:100}}).violations.includes('MAX_DIRECTIONAL_RISK'));
      assert.ok(check({policy:mergePolicy({maxSymbolRiskPct:0.1})}).violations.includes('MAX_SYMBOL_RISK'));
      assert.ok(check({fillPrice:104}).violations.includes('INVALID_TARGET_OR_RR'));
    });
    test('common conservative admission costs are reserved before size; hard caps stay intact',()=>{
      const policy=mergePolicy(),p=plan(),prepared=risk.prepareAdmissionPlan(op,p,policy,base,[],new Map(),exchange);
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
       const p=Object.hasOwn(service('policy').strategyDefaults.TREND_PULLBACK,key)?mergePolicy({}):service('policy').factoryPolicy();p.strategyPolicies.TREND_PULLBACK[key]=value;assert.equal(policyIssues(p).some(x=>x.field==='TREND_PULLBACK.'+key),invalid,key+' '+value);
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
    const { mergePolicy } = service('policy'), { applyPreset } = service('risk-profiles');
    const events = { async add() {} };
    const policy = profile => applyPreset(mergePolicy({ allocatedCapital: 10000 }), profile);
    const op = { symbol: 'NEWUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90, entryReference: 100, stopPrice: 98, invalidationPrice: 98, targetCandidates: [104.4], expectedRR: 2.2, spreadPct: .02, funding: 0, volatility: 1, validUntil: Date.now() + 60000 };
    const exchange = { tick:'0.01',step:'0.001',filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '.001', minQty: '.001', maxQty: '10000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] };

    function fixture(profile = 'BALANCED', risks = [20, 20, 20]) {
      const bot = row({ mode: 'PAPER', settlementAsset: 'USDT', state: 'RUNNING', revision: 1, policy: policy(profile), paperBalance: 10000 });
      const positions = risks.map((risk, i) => row({ id: i + 1, symbol: `OLD${i}USDT`, mode: 'PAPER', settlementAsset: 'USDT', status: 'OPEN_PROTECTED', managedByBot: true, strategy: 'TREND_PULLBACK', side: 'LONG', entryPrice: 100, quantity: risk / 2, remainingQuantity: risk / 2, notional: risk * 50, margin: risk * 50 / 3, leverage: 3, initialRiskUsd: risk, plannedRiskUsd: risk, stopPrice: 98, currentStop: 98, targetPrice: 104.4, openedAt: new Date(), highestPrice: 100, lowestPrice: 100, policySnapshot: structuredClone(bot.policy), thesis: {}, exitState: {} }));
      const fills = [], orders = [], watched = [], closes = [];
      resetModels({
        sequelize: { authenticate: async () => {}, transaction: async work => work({ LOCK: { UPDATE: 'UPDATE' } }) },
        Configuration: { findOne: async () => bot },
        RiskState: { findOrCreate: async () => [row({ baseEquity: 10000, peakEquity: 10000, state: 'NORMAL' })] },
        Position: { findAll: async ({ where }) => positions.filter(p => where.status === 'CLOSED' ? false : !where.symbol || p.symbol === where.symbol), findByPk: async id => positions.find(p => p.id === id), count: async ({ where }) => positions.filter(p => !where.symbol || p.symbol === where.symbol).length, create: async values => { const p = row({ id: positions.length + 1,managedByBot:true, ...structuredClone(values) }); positions.push(p); return p; } },
        Order: { create: async values => { const order = row({ id: orders.length + 1, ...values }); orders.push(order); return order; }, findOne:async({where})=>orders.find(o=>o.clientOrderId===where.clientOrderId),update: async () => {} },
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
        await f.engine.stop(); await f.save('BALANCED'); await f.engine.start();
        const state = await f.state(); assert.equal(f.bot.state, 'RUNNING'); assert.equal(state.openRisk, 180);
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
      await f.engine.stop(); await f.save('AGGRESSIVE');
      f.bot.policy.strategyPolicies.TREND_PULLBACK = { partialAtR: .1, partialFraction: .9, breakEvenAtR: .1, trailingAtR: .1, trailingMode: 'R_BASED', timeStopHours: .001 };
      await f.exits.onPrice(p.symbol, 101, Date.now() + 10000); assert.equal(f.closes.length, 0); assert.equal(p.currentStop, 98);
      await f.exits.onPrice(p.symbol, 103, Date.now() + 11000);
      assert.equal(f.closes[0].fraction, .33); assert.equal(f.closes[0].reason, 'PARTIAL_TAKE_PROFIT');
      assert.equal(p.currentStop, 100.12); assert.equal(p.policySnapshot.riskProfile, 'BALANCED');
      const timed = f.positions[1]; timed.openedAt = new Date(Date.now() - 37 * 3600000);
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
      const candidate={...op,targetCandidates:[104],expectedRR:2},plan=await f.plan(candidate);assert.equal(plan.accepted,true);
      const execution=new Execution(noNetwork,events,{async send(){}}),p=f.engine.policy(f.bot);
      execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});
      const opened=await execution.open(candidate,plan,p,'PAPER',exchange);
      assert.equal(opened.policySnapshot.regimeMinTimeframeEfficiency,.1);assert.equal(opened.policySnapshot.strategyPolicies.MEAN_REVERSION.maxRangePositionLong,.4);
      assert.equal(opened.policySnapshot.policyFingerprint,service('policy').policyFingerprint(opened.policySnapshot));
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
    const {mergePolicy}=service('policy');
    const events={async add(){}},telegram={async send(){}};
    function setup(rules={}) {
      const policy=mergePolicy({paperFeePct:.04,strategyPolicies:{MEAN_REVERSION:rules}}),calls=[];
      const p=row({id:1,symbol:'TESTUSDT',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',strategy:'MEAN_REVERSION',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,exchangeSnapshot:{tick:'0.00000001',step:'0.001'},stopPrice:98,currentStop:98,targetPrice:110,plannedRiskUsd:20,initialRiskUsd:20,highestPrice:100,lowestPrice:100,openedAt:new Date(0),policySnapshot:policy,thesis:{},exitState:{}});
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(){return {mode:'PAPER'};}},Position:{async findAll(){return p.status==='OPEN_PROTECTED'?[p]:[];},async findByPk(){return p;}},Order:{async update(){}}});
      const execution=new Execution(noNetwork,events,telegram);
      execution.closePaper=async(position,price,reason,fraction)=>{calls.push({price,reason,fraction});position.remainingQuantity*=1-fraction;position.partialTaken ||= fraction<1;position.status=position.remainingQuantity>0?'OPEN_PROTECTED':'CLOSED';};
      const manager=new ExitManager(execution,events);
      const onPrice=manager.onPrice.bind(manager);manager.onPrice=async(symbol,price,now,...rest)=>{manager.marks.set(symbol,{price,eventTime:now,receivedAt:now});manager.trackPosition(p,0);const original=Date.now;Date.now=()=>now;try{return await onPrice(symbol,price,now,...rest);}finally{Date.now=original;}};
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
     const terminal=new Date(record.finalizedAt).getTime();
     f.engine.observeOpportunity(op,{key:'late-reset',type:'CONFIRMATION_RESET',at:new Date(terminal+1000).toISOString()});
     f.engine.observeOpportunity(op,{key:'earlier-evidence',type:'CONFIRMATION_CONFIRMED',at:new Date(terminal-1).toISOString()});
     await Promise.all([...f.engine.observationJobs]);
     assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('late-reset')),false);
     assert.equal(record.decisionHistory.lifecycle.some(e=>e.key.endsWith('earlier-evidence')),true);
     assert.equal(record.status,'EXECUTED');assert.equal(record.positionId,42);
    });

  },
});
