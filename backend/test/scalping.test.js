const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const x=require('../test-support/scalping-fixture'),scalp=service('scalping'),micro=service('micro-entry'),alpha=service('alpha'),{mergePolicy,factoryPolicy}=service('policy');
const {PortfolioRiskEngine}=service('portfolio'),Exit=service('exit'),economic=service('live-fees').economicViability;
test('factory adopts one scalping model; saved intraday policies and risk presets remain unchanged',()=>{
 const old=mergePolicy({});assert.equal(old.strategyModel,undefined);assert.equal(service('strategy-policy-update').readiness(old).ready,false);
 const p=factoryPolicy();assert.equal(p.strategyModel,scalp.MODEL);assert.equal(p.strategyPolicies.TREND_PULLBACK.maxHoldingMinutes,120);
 assert.deepEqual(service('policy-validation').policyIssues(p),[]);
 for(const k of service('risk-profiles').controlledFields)assert.equal(p[k],service('risk-profiles').presets.BALANCED[k]);
 assert.notEqual(p.policyFingerprint,old.policyFingerprint);
});
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT'])test(`${name} ${side}: valid local setup, closed certificate and subsequent real trigger`,()=>{
 const {op,f,p,regime}=x.opportunity(name,side);
 const state=micro.advance(op,f,p,x.now);assert.equal(state.ready,true,JSON.stringify(state));op.microEntry=state;
 op.confirmation={confirmationAt:x.now-1000};op.signalStage='CONFIRMED';
 const r=alpha.revalidate(op,regime,f,p,x.now);assert.equal(r.valid,true,r.reason);assert.equal(r.opportunity.featuresSnapshot.localSetup.model,scalp.MODEL);
 f['5m'].close=state.triggerLevel;assert.equal(micro.validate(op,f,p,x.now).valid,false);
});
test('macro favorable but local lateralization cannot masquerade as a Pullback',()=>{
 const {op,f,p}=x.opportunity();Object.assign(f['5mClosed'].local,{efficiency:.18,higherLow:false});f['5mClosed'].emaSeparationAtr=.08;
 assert.equal(service('regime').directionalContext(f,p,'LONG').valid,false);
 assert.equal(alpha.revalidate(op,scalp.classify(f,p),f,p,x.now).valid,false);
});
test('neutral macro can admit a genuine local trend; strong opposite macro/4h remain hard vetoes',()=>{
 const {f,p}=x.opportunity();f['1h'].ema20Slope=0;f['1h'].directionalEfficiency=.1;assert.equal(service('regime').classify(f,p).name,'TREND_UP');
 Object.assign(f['4h'],{ema20:98,ema50:101,ema20Slope:-.4,directionalEfficiency:.6,emaSeparationAtr:1});assert.equal(scalp.context(f,p,'LONG').valid,false);
});
test('TRUTH-like old permissive combination fails independent local and micro gates, without symbol exception',()=>{
 const {op,f,p}=x.opportunity();Object.assign(op.setupTrace,{pullbackDurationMs:43784,maxPullbackDepth:.000057});Object.assign(f['5mClosed'].local,{efficiency:.1846,higherLow:false});
 const candle=f.microCandles.at(-1);Object.assign(candle,{open:100,close:100.01,high:100.12,low:100,volume:30});
 assert.equal(scalp.microQuality(candle,f,p.strategyPolicies.TREND_PULLBACK,'TREND_PULLBACK').valid,false);
 assert.equal(alpha.revalidate(op,service('regime').classify(f,p),f,p,x.now).valid,false);
});
test('observed correction needs a later recovery but no artificial 90-second wait',()=>{
 const e=new (service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames(),r=service('regime').classify(f,p),selected={strategy:'TREND_PULLBACK',direction:'LONG'};
 f['5m'].close=101;scalp.createSignal(e,'TESTUSDT',selected,r,f,x.market,p,x.now);
 f['5m'].close=99.8;assert.equal(scalp.createSignal(e,'TESTUSDT',selected,r,f,x.market,p,x.now+30000).opportunity,undefined);
 f['5m'].close=99.9;assert.equal(scalp.createSignal(e,'TESTUSDT',selected,r,f,x.market,p,x.now+60000).reason,'PULLBACK_WAITING_CLOSED_RECOVERY');
 f['5m'].close=100.2;
 x.certificate(f,x.now+180000);
 const mature=scalp.createSignal(e,'TESTUSDT',selected,r,f,x.market,p,x.now+150000);assert.ok(mature.opportunity,mature.reason);assert.equal(mature.setupTrace.pullbackDurationMs,30000);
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
test('overexpanded breakout still requires retest; fresh local volume is a hard gate',()=>{
 const {op,f,p,regime}=x.opportunity('BREAKOUT');f['5m'].high=104;f['5m'].low=100;
 assert.equal(micro.advance(op,f,p,x.now).retestRequired,true);
 f['5m'].volumeRatioRaw=.01;f['5m'].volumeRatio=.01;
 assert.equal(scalp.checks(op,regime,f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.BREAKOUT,x.now)).valid,false);
});
test('far structural targets and stale context are rejected rather than pulling stops or targets toward economics',()=>{
 const {op,f,p,regime}=x.opportunity();op.referenceTarget=110;assert.ok(scalp.checks(op,regime,f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,x.now)).reasons.includes('SCALP_TARGET_TOO_DISTANT'));
 f['15m'].lastUpdated=x.now-300001;assert.ok(scalp.checks(op,regime,f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,x.now)).reasons.includes('SCALP_CONTEXT_STALE'));
});
test('complete exit plan: full 2R can pass while early partials fail the complete net outcome criterion',()=>{
 const p=x.policy(),op={strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:99,targetCandidates:[101.9],spreadPct:0,quoteVolume:1e9,volatility:0};
 const full=economic(op,p,{quantity:3});assert.equal(full.accepted,true);assert.equal(full.evidence.exitPlan.partialFraction,0);
 for(const fraction of [.33,.5]){const v=structuredClone(p);Object.assign(v.strategyPolicies.TREND_PULLBACK,{partialAtR:.8,partialFraction:fraction});const r=economic(op,v,{quantity:3});assert.equal(r.accepted,false);assert.ok(r.evidence.expectedNetTargetR<1.5);}
});
test('tiny nominal targets fail costs; PAPER/LIVE both evaluate the complete exit plan',()=>{
 const p=x.policy(),op={strategy:'BREAKOUT',direction:'LONG',entryReference:100,stopPrice:99.9,targetCandidates:[100.2],spreadPct:.02,quoteVolume:1e8,volatility:1};
 for(const mode of ['PAPER','LIVE'])assert.equal(economic(op,p,{mode,quantity:10}).accepted,false);
});
test('legacy BCH notional uses 3x unchanged; a new 60-score MR requests its own risk at 5x',()=>{
 const p=x.policy(),portfolio=x.portfolio(),risk=new PortfolioRiskEngine(),op={symbol:'AUSDT',strategy:'MEAN_REVERSION',direction:'SHORT',entryReference:276.33,invalidationPrice:277.49,stopPrice:277.49,expectedRR:2,scoreExpectedRR:2,score:60,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=risk.plan(op,p,portfolio,[],new Map(),x.exchange,x.now);assert.equal(r.accepted,true,r.reason);assert.equal(r.leverage,5);assert.ok(r.margin<=90);assert.ok(r.riskUsd<=3);
 const desired=253.11828,lev=Math.ceil(desired/scalp.marginBudget(p,portfolio));assert.equal(lev,3);assert.equal(desired/lev,84.37276);
});
for(const score of [60,62,75,85,95])test(`quality score ${score}: bounded risk and no artificially required margin`,()=>{
 const p=x.policy(),portfolio=x.portfolio(),op={symbol:'AUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:99,invalidationPrice:99,expectedRR:2,score,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=new PortfolioRiskEngine().plan(op,p,portfolio,[],new Map(),x.exchange,x.now);
 if(score<p.strategyPolicies.TREND_PULLBACK.minScore)assert.equal(r.accepted,false);else{assert.equal(r.accepted,true,r.reason);assert.ok(r.riskUsd<=3);assert.ok(r.margin<=90);assert.ok(r.leverage<=5);}
});
for(const count of [1,2,3,4])test(`portfolio ${count} prior positions preserves position, direction and correlation budgets`,()=>{
 const p=x.policy(),port=x.portfolio(),positions=Array.from({length:count},(_,i)=>({id:i,symbol:'P'+i,managedByBot:true,strategy:'BREAKOUT',side:i%2?'SHORT':'LONG',entryPrice:100,stopPrice:99,remainingQuantity:.5,initialRiskUsd:.5}));
 Object.assign(port,{usedMargin:count*40,freeCapital:300-count*40,openRisk:count*.5,longRisk:Math.ceil(count/2)*.5,shortRisk:Math.floor(count/2)*.5,strategyRisk:{BREAKOUT:count*.5}});
 const op={symbol:'AUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,invalidationPrice:99,stopPrice:99,expectedRR:2,score:75,spreadPct:.01,funding:0,volatility:.5,validUntil:x.now+60000};
 const r=new PortfolioRiskEngine().plan(op,p,port,positions,new Map(),x.exchange,x.now);
 if(count===4)assert.equal(r.reason,'REJECTED_MAX_POSITIONS');else if(r.accepted){assert.ok(r.margin<=scalp.marginBudget(p,port));assert.ok(r.riskUsd+port.openRisk<=9);}
});
test('minute exits use entry snapshot and confirmed fill clock; old policies keep hour semantics',()=>{
 const exit=new Exit({},{}),p={openedAt:new Date(x.now),thesis:{entryFilledAt:new Date(x.now+5000).toISOString()}},rules=x.policy().strategyPolicies.TREND_PULLBACK;
 assert.equal(exit.timeStopDue(p,rules,.1,x.now+(rules.timeStopMinutes+1)*60000),true);assert.equal(exit.timeStopDue(p,rules,1,x.now+21*60000),false);
 assert.equal(exit.timeStopDue(p,rules,1,x.now+(rules.maxHoldingMinutes+1)*60000),true);assert.equal(exit.timeStopDue(p,{timeStopHours:3,maxHoldingHours:8},.1,x.now+46*60000),false);
});
test('early invalidation needs two new closed candles; stale/absent data leaves native protection intact',()=>{
 const exit=new Exit({},{}),p={side:'LONG',openedAt:new Date(x.now-600000),thesis:{entryFilledAt:new Date(x.now-600000).toISOString(),opportunity:{localSetup:{invalidationLevel:100}}}},f=x.frames();
 Object.assign(f['5m'],{close:99,ema20:100,roc5:-.2});f.microCandles=[1,2].map(i=>({openTime:x.now-(3-i)*60000,closeTime:x.now-(2-i)*60000,eventTime:x.now-(2-i)*60000,receivedAt:x.now-(2-i)*60000,closed:true,close:99}));
 const rules=x.policy().strategyPolicies.TREND_PULLBACK;
 assert.equal(exit.localExitReason(p,rules,-.1,{maxMfeR:.1},f,x.now),'THESIS_INVALIDATED');
 f['5m'].lastUpdated=x.now-60001;assert.equal(exit.localExitReason(p,rules,-.1,{maxMfeR:.1},f,x.now),null);
});
test('minute parameters validate units, coherent ranges and all guarded controls',()=>{
 for(const edit of [p=>p.marginReservePct=0,p=>p.strategyPolicies.BREAKOUT.timeStopMinutes=99,p=>p.strategyPolicies.TREND_PULLBACK.microMaxAgeSeconds=1000,p=>p.strategyPolicies.BREAKOUT.maxCompression=NaN,p=>p.strategyPolicies.BREAKOUT.maxExtensionAtr=Infinity,p=>p.strategyPolicies.MEAN_REVERSION.extremeValidityMinutes='8']){
  const p=x.policy();edit(p);assert.ok(service('policy-validation').policyIssues(p).length>0);
 }
});
test('local volatility honors the percentile source and retains the absolute expansion safety classification',()=>{
 const {f,p}=x.opportunity();Object.assign(f['1h'],{relativeAtrPercentile:50,atrPercentile:95});f['5m'].atrPercentile=50;
 assert.equal(scalp.classify(f,p).volatility,'NORMAL');p.useRelativeAtr=false;assert.equal(scalp.classify(f,p).volatility,'HIGH_VOLATILITY');
 f['1h'].atrPercentile=50;f['5m'].atrPct=5;assert.equal(scalp.classify(f,p).volatility,'HIGH_VOLATILITY');
});
test('latency projection never fabricates POST, missing phases or negative durations',()=>{
 const l=service('entry-latency'),r=l.timeline({id:1,thesis:{entryFilledAt:new Date(x.now).toISOString(),opportunity:{timestamp:x.now-1000}}},{});
 assert.equal(r.stages.post,null);assert.equal(r.durations.restAck,null);assert.equal(l.summarize([r]).restAck.n,0);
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
test('a future 1m structure cannot substitute for a missing local 5m structure',()=>{
 const f=x.frames();f['5mClosed'].local.higherLow=false;f.microCandles=Array.from({length:6},(_,i)=>({closed:true,openTime:x.now+i*60000,closeTime:x.now+(i+1)*60000,eventTime:x.now+(i+1)*60000,receivedAt:x.now+(i+1)*60000,high:100+i,low:99+i}));
 assert.equal(scalp.structure(f,'LONG',x.now,x.now),null);
});
test('restart retains compact local thesis, discards micro trigger and preserves original TTL',()=>{
 const {op,f,p,regime}=x.opportunity();op.microEntry=micro.advance(op,f,p,x.now);
 const record={id:4,symbol:op.symbol,strategy:op.strategy,direction:op.direction,regime:op.regime,features:{...op.featuresSnapshot,setupTrace:op.setupTrace,microEntry:op.microEntry},decisionHistory:{activeInstance:op.id},detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),entryReference:op.entryReference,stopPrice:op.stopPrice,targetPrice:op.referenceTarget,invalidationPrice:op.invalidationPrice};
 const restored=micro.restore(record,x.now);assert.deepEqual(restored.localSetup,op.localSetup);assert.equal(restored.validUntil,op.validUntil);assert.equal(micro.advance(restored,f,p,x.now).ready,false);assert.equal(alpha.revalidate(restored,regime,f,p,x.now).valid,false);
});
test('local RANGE refuses strong 4h expansion; no reclassification to fill Watch coverage',()=>{
 const f=x.frames('MEAN_REVERSION'),p=x.policy();Object.assign(f['4h'],{ema20Slope:.5,emaSeparationAtr:1,directionalEfficiency:.7});assert.equal(scalp.classify(f,p).name,'UNCERTAIN');
});
test('MR arming keeps its real RSI transition and frozen local range, even before any certificate',()=>{
 const e=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames('MEAN_REVERSION'),r=scalp.classify(f,p),selection={strategy:'MEAN_REVERSION',direction:null};
 f['5m'].rsi=50;scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now);f['5m'].rsi=28;
 const armed=scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now+1000);assert.equal(armed.armed.rangeSource,'PRIOR_12_CLOSED_5M');assert.equal(armed.transition.reason,'ZONE_ENTRY');
 f['5mClosed'].local.rangeHigh+=1;const kept=scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now+2000);assert.equal(kept.opportunity.meanReversionEvidence.rangeHigh,armed.armed.rangeHigh);f['5m'].close=armed.armed.rangeLow-.01;assert.equal(scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now+3000).reason,'MR_RANGE_CHANGED');assert.equal(e.context('TESTUSDT').candidate,null);
});
test('Watch promotes at most two exceptional candidates while retaining capacity and residence for remaining symbols',()=>{
 const scanner=new(service('scanner'))(),residents=Array.from({length:25},(_,i)=>({symbol:'R'+i,eligible:true,watchPriorityScore:90})),events=Array.from({length:3},(_,i)=>({symbol:'E'+i,eligible:true,eventPromotion:true,watchPriorityScore:100+i}));
 const selected=scanner.choose([...residents,...events],new Map(residents.map(r=>[r.symbol,x.now-10000])),25,600000,x.now);
 assert.equal(selected.length,25);assert.equal(new Set(selected.map(r=>r.symbol)).size,25);assert.equal(selected.filter(r=>r.eventPromotion).length,2);assert.equal(selected.filter(r=>r.symbol.startsWith('R')).length,23);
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
for(const mode of ['PAPER','LIVE'])for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${mode} ${name}: minute cap and no-continuation use existing confirmed exit path`,async t=>{
 const rules=x.policy().strategyPolicies[name],f=exits(mode,rules),at=x.now+(rules.continuationReviewMinutes+1)*60000;t.mock.method(Date,'now',()=>at);
 for(let time=x.now+60000;time<=at;time+=60000)await f.tick(99.9,time);assert.equal(f.closes[0]?.reason,'NO_CONTINUATION');assert.equal(f.closes[0]?.fraction,1);
 const g=exits(mode,rules),cap=x.now+(rules.maxHoldingMinutes+1)*60000;t.mock.method(Date,'now',()=>cap);await g.tick(101.1,cap);assert.equal(g.closes[0]?.reason,'TIME_STOP');
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: full-exit default skips partial, protects at 1R and never worsens its 5m trailing`,async t=>{
 let at=x.now+10000;t.mock.method(Date,'now',()=>at);const f=exits(mode,x.policy().strategyPolicies.TREND_PULLBACK);
 await f.tick(100.8,at);assert.equal(f.closes.length,0);assert.equal(f.p.currentStop,99);
 at+=1000;await f.tick(101.1,at);assert.ok(f.p.currentStop>=100);const be=f.p.currentStop;
 at+=1000;await f.tick(101.5,at);assert.ok(f.p.currentStop>=be);const tr=f.p.currentStop;
 at+=1000;await f.tick(101.4,at);assert.ok(f.p.currentStop>=tr);assert.equal(f.p.partialTaken,undefined);assert.equal(f.closes.length,0);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: explicitly adopted small partial still requires confirmed reduction before BE`,async t=>{
 const rules={...x.policy().strategyPolicies.TREND_PULLBACK,partialAtR:.8,partialFraction:.1,breakEvenAtR:.8,breakEvenAfterPartial:true};
 const f=exits(mode,rules);let at=x.now+10000;t.mock.method(Date,'now',()=>at);const original=mode==='PAPER'?f.execution.closePaper:f.execution.closeLiveFraction;
 if(mode==='PAPER')f.execution.closePaper=async()=>false;else f.execution.closeLiveFraction=async()=>false;
 await f.tick(100.9,at);assert.equal(f.p.currentStop,99);assert.equal(f.p.partialTaken,undefined);
 if(mode==='PAPER')f.execution.closePaper=original;else f.execution.closeLiveFraction=original;
 at+=1000;await f.tick(100.9,at);assert.equal(f.p.partialTaken,true);assert.ok(f.p.currentStop>=100);assert.equal(f.closes.length,1);
});
test('reproducible 300 USDT matrix admits four small mixed trades but rejects a fifth and concentrated high risk',()=>{
 assert.equal(service('risk-profiles').profileName(x.policy()),'AGGRESSIVE');
 const r=require('../test-support/scalping-scenarios.cjs').run(),mixed=r.scenarios.filter(x=>x.case==='four_mixed'),correlated=r.scenarios.filter(x=>x.case==='high_quality_correlated');
 assert.deepEqual(mixed.map(x=>x.accepted),[true,true,true,true,false]);assert.equal(mixed.at(-1).reason,'REJECTED_MAX_POSITIONS');
 assert.deepEqual(correlated.map(x=>x.accepted),[true,true,false,false]);
 for(const row of r.scenarios.filter(x=>x.accepted)){assert.ok(row.risk<=row.maxRisk+1e-8);assert.ok(row.leverage>=1&&row.leverage<=5);assert.ok(row.availableAfter>=59);assert.ok(row.netGainLossRatio>=service('live-fees').netMinimums[row.strategy]);}
 const marginal=r.examples.find(x=>x.strategy==='TREND_PULLBACK');assert.equal(marginal.accepted,false);assert.equal(marginal.economicsAccepted,false);assert.equal(marginal.reason,'NET_RISK_REWARD_INSUFFICIENT');
 assert.equal(r.scenarios.find(x=>x.case==='unsafe_liquidation').reason,'REJECTED_LIQUIDATION_SAFETY');
 assert.ok(r.scenarios.some(x=>x.reason==='NET_RISK_REWARD_INSUFFICIENT'));
});
test('historical screening excludes unfinished higher-timeframe OHLC and all future minutes; never invents fills',()=>{
 const harness=require('../test-support/scalping-history.cjs'),start=x.now,data={};
 for(const [tf,duration]of Object.entries({'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}))data[tf]=Array.from({length:110},(_,i)=>({openTime:start+(i-100)*duration,open:100,close:100+(i%7)*.01,high:101,low:99,volume:100}));
 const at=start+120000,a=harness.causalFrames(data,at),b=structuredClone(data);
 for(const [tf,duration]of Object.entries({'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}))for(const candle of b[tf])if(candle.openTime+duration>at)Object.assign(candle,{high:1e9,close:1e8});
 assert.deepEqual(harness.causalFrames(b,at),a);assert.equal(a.microCandles.length,0);assert.equal(a.microQuality.fresh,false);
 const r=harness.screen(data,{start,end:start+600000});assert.equal(r.pnl,null);assert.equal(r.executions,null);assert.equal(r.variants.B_LOCAL.snapshots,2);
 for(const v of Object.values(r.variants)){const b=v.breakoutParticipationWindows;if(b)assert.ok(b['.08']>=b['.30']&&b['.30']>=b['.40']&&b['.40']>=b['.50']);}
});
test('local breakout lifecycle compares its 5m range, without invalidating against unrelated 15m bounds',()=>{
 const {op,f}=x.opportunity('BREAKOUT'),life=service('opportunity-lifecycle'),e=new(service('strategies').StrategyEngine)();
 const record={...op,features:{...op.featuresSnapshot,breakoutEvidence:op.breakoutEvidence},decisionHistory:{episode:{structure:life.episodeStructure(op)}}};
 assert.equal(life.episodeResetReason(record,e,{outcomes:[]},f,x.now),null);
 f['5mClosed'].local.rangeHigh+=.1;assert.equal(life.episodeResetReason(record,e,{outcomes:[]},f,x.now),'BREAKOUT_LEVEL_CHANGED');
});
test('expired local recovery discards trace and cannot rearm without a new observed correction',()=>{
 const e=new(service('strategies').StrategyEngine)(),p=x.policy(),f=x.frames(),r=scalp.classify(f,p),selection={strategy:'TREND_PULLBACK',direction:'LONG'};
 e.pullbackTrace.states.set('TESTUSDT',{alphaRecoveryEvent:{at:x.now-721000},direction:'LONG',pullbackStartedAt:x.now-600000});
 assert.equal(scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now).reason,'SCALP_RECOVERY_EXPIRED');assert.equal(e.pullbackTrace.states.has('TESTUSDT'),false);
 assert.equal(scalp.createSignal(e,'TESTUSDT',selection,r,f,x.market,p,x.now+1000).opportunity,undefined);
});
test('restart preserves the RSI original arming clock, not the deeper-extreme clock',async t=>{
 t.mock.method(Date,'now',()=>x.now);const {op}=x.opportunity('MEAN_REVERSION'),armed=x.now-300000,updated=x.now-180000;
 const evidence={at:updated,enteredAt:armed,extremeUpdatedAt:updated,extremeRsi:20,candidateId:'same',rangeLow:98,rangeHigh:102,rangeMid:100};
 const record={...op,features:{...op.featuresSnapshot,meanReversionEvidence:evidence,microEntry:{version:1,startedAt:updated}},detectedAt:new Date(op.timestamp),validUntil:new Date(op.validUntil),decisionHistory:{activeInstance:op.id}};
 resetModels({Opportunity:{findAll:async()=>[record]}});const e=Object.create(service('engine').prototype);e.strategies=new(service('strategies').StrategyEngine)();e.measurementContext=async b=>b;
 await e.restoreStrategyEpisodes(op.symbol,{mode:'LIVE',settlementAsset:'USDT',paperGeneration:0,accountingPeriod:{generation:1}});
 assert.equal(e.strategies.context(op.symbol).candidate.enteredAt,armed);assert.equal(e.strategies.context(op.symbol).candidate.extremeUpdatedAt,updated);
});
test('a recovered position cannot be called no-continuation from unobserved downtime MFE',()=>{
 const f=exits('LIVE',x.policy().strategyPolicies.TREND_PULLBACK),at=x.now+13*60000,features=x.frames('TREND_PULLBACK','LONG',at);
 f.e.observedPositions.clear();f.e.trackPosition(f.p,at);
 assert.equal(f.e.localExitReason(f.p,x.policy().strategyPolicies.TREND_PULLBACK,-.1,{maxMfeR:0},features,at),null);
 assert.equal(f.e.timeStopDue(f.p,x.policy().strategyPolicies.TREND_PULLBACK,-.1,x.now+61*60000),true);
});
test('a market observation gap disables MFE-based early exit without removing native protection',async t=>{
 let at=x.now+10000;t.mock.method(Date,'now',()=>at);const f=exits('LIVE',x.policy().strategyPolicies.TREND_PULLBACK);await f.tick(99.9,at);
 at=x.now+13*60000;await f.tick(99.9,at);assert.equal(f.closes.length,0);assert.equal(f.p.currentStop,99);assert.equal(f.p.status,'OPEN_PROTECTED');
 assert.equal(f.e.observedPositions.get(f.p.id).continuationCoverageLost,true);
});
test('a deeper MR extreme cannot leave the frozen local stop inside its intended buffer',()=>{
 for(const side of ['LONG','SHORT']){const {op,f,p,regime}=x.opportunity('MEAN_REVERSION',side),sign=side==='LONG'?1:-1;
  op.meanReversionEvidence.extremePrice=op.localSetup.invalidationLevel-sign*.1;
  const result=scalp.checks(op,regime,f,p,x.now,alpha.triggerVolume(f,p.strategyPolicies.MEAN_REVERSION,x.now));
  assert.ok(result.reasons.includes('MR_EXTREME_BREACHED_LOCAL_ANCHOR'));assert.equal(result.valid,false);
 }
});
test('local 5m window and alternative 1m structure require consecutive observed bars',()=>{
 const bars=Array.from({length:12},(_,i)=>({openTime:x.now-(12-i)*300000,open:100,close:100+i*.1,high:101+i*.1,low:99+i*.1}));
 assert.ok(scalp.localFeatures(bars,1,x.now,300000));bars[2].openTime-=300000;assert.equal(scalp.localFeatures(bars,1,x.now,300000),null);
 const f=x.frames();f['5mClosed'].local.higherLow=false;
 const micro=step=>Array.from({length:6},(_,i)=>({closed:true,openTime:x.now-(6-i)*step,closeTime:x.now-(6-i)*step+60000,eventTime:x.now-(6-i)*step+60000,receivedAt:x.now-(6-i)*step+60000,high:101+i*.1,low:99+i*.1}));
 f.microCandles=micro(60000);assert.equal(scalp.structure(f,'LONG'), 'CLOSED_1M_SWINGS');
 f.microCandles=micro(120000);assert.equal(scalp.structure(f,'LONG'),null);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: local trailing bounds replacement attempts, persists confirmed cadence and ignores noise`,async t=>{
 let at=x.now+10000;t.mock.method(Date,'now',()=>at);const f=exits(mode,x.policy().strategyPolicies.TREND_PULLBACK);
 await f.tick(101.1,at);const be=f.p.currentStop;assert.ok(be>=100);
 at+=16000;await f.tick(101.5,at);const first=f.p.currentStop;assert.ok(first>be,'a real trailing improvement must be confirmed');
 at+=1000;await f.tick(101.6,at);assert.equal(f.p.currentStop,first,'no second replacement inside15s');
 at+=15000;await f.tick(101.7,at);assert.ok(f.p.currentStop>first);
 const confirmed=f.p.currentStop;at+=16000;await f.tick(101.71,at);assert.equal(f.p.currentStop,confirmed,'less than0.1 ATR improvement is ignored');
 f.p.exitState.stopUpdates.push({reason:'ATR_TRAILING',price:confirmed,at:new Date(at).toISOString()});
 const recovered=new Exit({},{});recovered.trackPosition(f.p,at);const features=x.frames('TREND_PULLBACK','LONG',at+1000);features['5m'].atr=.4;features['5m'].close=101.9;
 assert.equal(recovered.trailingPrice(f.p,x.policy().strategyPolicies.TREND_PULLBACK,101.9,100,1.9,features,at+1000),confirmed,'restart retains the confirmed update cadence');
});
test('a failed local trailing attempt cannot repeat every tick and retains its confirmed stop',async t=>{
 let at=x.now+10000;t.mock.method(Date,'now',()=>at);const f=exits('LIVE',x.policy().strategyPolicies.TREND_PULLBACK);await f.tick(101.1,at);const confirmed=f.p.currentStop;
 let attempts=0;f.execution.replaceLiveStop=async()=>{attempts++;return false;};
 at+=16000;await f.tick(101.5,at);assert.equal(attempts,1);assert.equal(f.p.currentStop,confirmed);
 at+=1000;await f.tick(101.6,at);assert.equal(attempts,1);assert.equal(f.p.currentStop,confirmed);
 at+=15000;await f.tick(101.7,at);assert.equal(attempts,2);assert.equal(f.p.currentStop,confirmed);
});
for(const side of ['LONG','SHORT'])test(`local ${side} RR failure freezes rejection inputs through terminal persistence and presentation`,async()=>{
 const {op,f,p,regime}=x.opportunity('BREAKOUT',side),events=service('decision-observability'),sign=side==='LONG'?1:-1;
 const detection=structuredClone(op.featuresSnapshot),entry=op.entryReference;
 f['5m'].close=(op.referenceTarget+1.2*op.stopPrice)/2.2;
 const result=scalp.checks(op,regime,f,p,x.now+1,alpha.triggerVolume(f,p.strategyPolicies.BREAKOUT,x.now+1));
 assert.equal(result.valid,false);assert.ok(result.reasons.includes('ENTRY_WINDOW_NET_INSUFFICIENT'));
 assert.ok(Math.abs(result.rr-1.2)<1e-10);
 const evidence=result.viabilityEvidence.rejectionEvidence;
 assert.equal(evidence.stage,'DETECTION_REVALIDATION');assert.equal(evidence.projectedFillAtRejection,result.viabilityEvidence.entryWindow.projectedEntry);
 assert.equal(evidence.entryReferenceAtRejection,f['5m'].close);assert.equal(evidence.initialRiskPerUnit,(f['5m'].close-op.stopPrice)*sign);
 const before={pending:new Map([['TESTUSDT:BREAKOUT',op]])},strategy={alphaPending:new Map()};
 const changes=events.confirmationChanges(before,strategy,{outcomes:[{strategy:'BREAKOUT',status:'NO_SETUP',reason:result.reasons.join('; '),viabilityEvidence:result.viabilityEvidence}]},'TESTUSDT',f,p,x.now+1);
 assert.equal(changes[0].event.evidence.failures[0].code,'ENTRY_WINDOW_NET_INSUFFICIENT');assert.deepEqual(changes[0].event.evidence.rejectionEvidence,evidence);
 assert.equal(service('opportunity-lifecycle').transientReset(changes[0].event),false,'audit changes do not relax episode admission');
 const record=row({id:93,mode:'LIVE',symbol:'TESTUSDT',strategy:'BREAKOUT',direction:side,status:'DETECTED',features:detection,decisionHistory:{activeInstance:op.id,lifecycle:[]}});
 resetModels({Opportunity:{findByPk:async()=>record}});const runtime=Object.create(service('engine').prototype);
 await runtime.finalizeOpportunity({...op,dbId:93},'INVALIDATED',{},null,'Confirmación perdida: ENTRY_WINDOW_NET_INSUFFICIENT',{origin:'DETECTION_RESET',viabilityEvidence:result.viabilityEvidence,rejectionEvidence:evidence});
 assert.equal(record.decisionHistory.lifecycle[0].evidence.viabilityEvidence.rewardRisk.entryReference,f['5m'].close);
 assert.ok(Math.abs(record.decisionHistory.terminal.rejectionEvidence.grossRRAtRejection-1.2)<1e-10);
 assert.equal(record.decisionHistory.terminal.rejectionEvidence.opportunityId,93);
 assert.deepEqual(record.features,detection);assert.equal(op.entryReference,entry);
 const detail=service('decision-view').detail(record);
 assert.equal(detail.technical.viabilityEvidence.rewardRisk.entryReference,f['5m'].close);
 assert.equal(detail.technical.viabilityEvidenceSource,'REJECTION_OBSERVATION');assert.deepEqual(detail.missingEvidence,[]);
 assert.ok(detail.humanReason);
 const saved=structuredClone(record.decisionHistory);await runtime.finalizeOpportunity({...op,dbId:93},'INVALIDATED',{},null,'later');assert.deepEqual(record.decisionHistory,saved);
});
test('local stop reset records thresholds and final validation uses its real stage without weakening gates',()=>{
 const {op,f,p,regime}=x.opportunity('TREND_PULLBACK','LONG');f['5m'].close=op.stopPrice+.30*f['5m'].atr;
 const checked=alpha.revalidate(op,regime,f,p,x.now+1);assert.equal(checked.valid,false);assert.match(checked.reason,/SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON/);
 const failure=service('decision-observability').failureEvidence('SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON',op,f,p,x.now+1,checked.viabilityEvidence);
 assert.ok(Math.abs(failure.currentValue-.30)<1e-10);assert.deepEqual(failure.requiredValue,{minimum:.35,maximum:2.5});assert.equal(failure.unit,'ATR5m');
 f['5m'].close=(op.referenceTarget+1.2*op.stopPrice)/2.2;
 const failed=alpha.revalidate(op,regime,f,p,x.now+1);assert.equal(failed.viabilityEvidence.rejectionEvidence.stage,'FINAL_REVALIDATION');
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
