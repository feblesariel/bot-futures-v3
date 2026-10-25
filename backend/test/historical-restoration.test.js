const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row,noNetwork}=require('./helpers');
const cp=require('node:child_process'),path=require('node:path'),Module=require('node:module');
const ref='c54c5d7b0117cb97e7cda32bd8d743147acf516b',root=path.resolve(__dirname,'../..');
function archived(file){
 const filename=path.join(root,'backend/src/services',file),m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
 const resolve=m.require.bind(m);m.require=id=>id==='./legacy-rsi'?archived('legacy-rsi.js'):resolve(id);
 m._compile(cp.execFileSync('git',['show',ref+':backend/src/services/'+file],{cwd:root,encoding:'utf8',windowsHide:true}),filename);return m.exports;
}
const Historical=archived('strategies.js').StrategyEngine,Current=service('strategies').StrategyEngine;
const histRegime=archived('regime.js'),histSelector=archived('selector.js');
const at=Date.now(),market={quoteVolume:1e8,spreadPct:.01,funding:0};
function frames(side='LONG'){
 const up=side==='LONG';return {'5m':{close:up?102:98,ema20:up?101:99,rsi:50,roc5:up?1:-1,volumeRatio:1.3,atr:1,atrPct:.5,lastUpdated:at},
 '15m':{close:100,ema20:100,ema50:up?99:101,atr:2,recentLow:97,recentHigh:103,higherLow:up,lowerHigh:!up,compression:.7,rangeHigh:105,rangeLow:95},
 '1h':{ema20:up?105:95,ema50:100,ema20Slope:up?.2:-.2,atrPercentile:50,atrPct:1},'4h':{ema20:up?105:95,ema50:100,ema20Slope:up?.1:-.1}};
}
for(const side of ['LONG','SHORT'])for(const strategy of ['TREND_PULLBACK','BREAKOUT'])test(strategy+' '+side+': detector equals historical reference, including negative gates',()=>{
 const p=currentPolicy(),method=strategy==='TREND_PULLBACK'?'trendPullback':'breakout',f=frames(side),r=histRegime.classify(f);
 if(strategy==='BREAKOUT')f['5m'].close=side==='LONG'?105.5:94.5;
 const historical=new Historical()[method]('TESTUSDT',{strategy,direction:side},r,f,market,p,at);
 assert.ok(historical.opportunity,'frozen September reference remains reproducible');
 const current=new Current()[method]('TESTUSDT',{strategy,direction:side},r,f,market,p,at);
 assert.equal(current.opportunity,undefined,'missing causal correction/closed range cannot inherit historical authorization');
 const x=require('../test-support/current-entry-fixture').signal(strategy,side);
 assert.equal(x.strategies.revalidateOpportunity(x.op,x.regime,x.f,x.policy,x.now).valid,true);
 x.op.validUntil=x.now;assert.equal(x.strategies.revalidateOpportunity(x.op,x.regime,x.f,x.policy,x.now).valid,false);
});
for(const [side,samples] of [['LONG',[50,24,19,27]],['SHORT',[50,76,81,73]],['LONG',[50,24,14,24]],['SHORT',[50,76,86,76]]])test('MR '+side+' reset/new cross/dynamic trail equals historical detector '+samples.join('/'),()=>{
 const p=currentPolicy(),a=new Historical(),b=new Current(),f=frames(side),r={name:'RANGE',confidence:65};let signaled=false;
 f['5m'].atrExpansionRatio=1.3;f['15m'].closedRange={low:side==='LONG'?95:85,high:side==='LONG'?115:105,knownAt:at-1};
 for(const [i,rsi]of samples.entries()){f['5m'].rsi=rsi;const x=a.meanReversion('TESTUSDT',{},r,f,market,p,at+i*1000),y=b.meanReversion('TESTUSDT',{},r,f,market,p,at+i*1000);assert.equal(!!y.opportunity,!!x.opportunity);if(x.opportunity){signaled=true;const q=side==='LONG'?1:-1,range=f['15m'].closedRange;assert.equal(y.opportunity.stopPrice,(q>0?range.low:range.high)-q*f['15m'].atr*p.strategyPolicies.MEAN_REVERSION.stopAtrBuffer);assert.ok(q*(y.opportunity.targetCandidates[0]-y.opportunity.entryReference)>0);}}
 assert.equal(signaled,true);
 assert.equal(b.meanReversion('TESTUSDT',{},r,f,market,p,at+5000).opportunity,undefined);
});
test('regime and selector match history except the explicitly removed HIGH entry veto',()=>{
 const p=currentPolicy();for(const side of ['LONG','SHORT'])for(const mode of ['TREND','RANGE','UNCERTAIN','HIGH']){
 const f=frames(side);if(mode==='RANGE'){f['1h'].ema20Slope=0;f['4h'].ema20Slope=0;}if(mode==='UNCERTAIN')f['4h'].ema20Slope=-f['1h'].ema20Slope*10;if(mode==='HIGH')f['1h'].atrPercentile=90;
 const r=service('regime').classify(f);assert.deepEqual(r,histRegime.classify(f));assert.deepEqual(new (service('selector'))().select({regime:r,policy:p}),new histSelector().select({regime:mode==='HIGH'?{...r,volatility:'NORMAL'}:r,policy:p}));
 }
});
test('historical 20-bar 15m range excludes the current bar',()=>{
 const bars=Array.from({length:80},(_,i)=>({openTime:at-(80-i)*900000,open:100,close:100+i*.01,high:101+i*.01,low:99-i*.01,volume:100}));bars.at(-1).high=999;
 const f=service('features').calculateStructure(bars);assert.equal(f.rangeHigh,Math.max(...bars.slice(-21,-1).map(c=>c.high)));assert.ok(f.rangeHigh<999);
});
test("current causal signal retains TTL; retired entry records cannot be silently restored",()=>{
 const x=require('../test-support/current-entry-fixture').signal();
 assert.equal(x.op.confirmation.requiredMs,0);assert.equal(x.strategies.revalidateOpportunity(x.op,x.regime,x.f,x.policy,x.now).valid,true);
 assert.equal(x.strategies.revalidateOpportunity(x.op,x.regime,x.f,x.policy,x.op.validUntil).valid,false);
 const record={status:'WATCHING',features:{localSetup:{model:'LOCAL_SCALP_V1'}},decisionHistory:{activeInstance:'old'},validUntil:new Date(x.now+60000)};
 assert.equal(service('alpha').restore(record,x.now),null,'old pending entry is not silently upgraded');
});
test('MR expires by its original cross clock and requires reset',()=>{
 const e=new Current(),p=currentPolicy(),f=frames(),r={name:'RANGE',confidence:65};f['5m'].atrExpansionRatio=1.3;f['15m'].closedRange={low:95,high:115,knownAt:at-1};for(const [i,rsi]of [50,24,14].entries()){f['5m'].rsi=rsi;e.meanReversion('X',{},r,f,market,p,at+i);}
 f['5m'].rsi=25;assert.equal(e.meanReversion('X',{},r,f,market,p,at+15*60000+2).opportunity,undefined);assert.equal(e.context('X').status,'EXTREME_EXPIRED_WAITING_RESET');
});
test('independent configurable goals, percent sum, target ordering and BE safety',()=>{
 const p=currentPolicy(),update=service('strategy-policy-update');
 for(const name of Object.keys(p.strategyPolicies)){
 const rules=p.strategyPolicies[name];assert.deepEqual([rules.partialAtR,rules.partialFraction,rules.targetR,rules.remainingFraction],{TREND_PULLBACK:[.75,.25,2.5,.75],MEAN_REVERSION:[.6,.1,2.5,.9],BREAKOUT:[1,.25,3,.75]}[name]);
 const changed=update.updatedPolicy(p,{strategyPolicies:{[name]:{targetR:2,partialFraction:.2,remainingFraction:.8,breakEvenStopR:.1}}});assert.equal(changed.strategyPolicies[name].targetR,2);for(const other of Object.keys(p.strategyPolicies).filter(x=>x!==name))assert.deepEqual(changed.strategyPolicies[other],p.strategyPolicies[other]);assert.equal(changed.maxRiskPerTradePct,p.maxRiskPerTradePct);
 for(const bad of [{remainingFraction:.99},{targetR:.5},{breakEvenAfterPartial:false},{breakEvenStopR:1},{partialAtR:0}])assert.throws(()=>update.updatedPolicy(p,{strategyPolicies:{[name]:bad}}),{code:'INVALID_POLICY'});
 }
});
test('adoption preserves explicitly saved goals even when they matched an older factory, without writes',()=>{
 const p=currentPolicy();p.strategyModel='DYNAMIC_INTRADAY_V1';p.algorithmContract.entryPlanConstruction='OLD';
 const prior={TREND_PULLBACK:[.4,1.75],MEAN_REVERSION:[.5,1.5],BREAKOUT:[.3,2]};for(const [k,[fraction,target]]of Object.entries(prior))Object.assign(p.strategyPolicies[k],{partialFraction:fraction,remainingFraction:1-fraction,targetR:target});
 const before=JSON.stringify(p),preview=service('strategy-policy-update').configuration(p);assert.equal(JSON.stringify(p),before);assert.equal(preview.strategyPolicies.BREAKOUT.targetR,2);
 Object.assign(p.strategyPolicies.BREAKOUT,{targetR:3,partialFraction:.25,remainingFraction:.75});assert.equal(service('strategy-policy-update').configuration(p).strategyPolicies.BREAKOUT.targetR,3);
});
for(const mode of ['PAPER','LIVE'])test(mode+' explicit STOPPED strategy save persists with no financial reset; old position snapshot remains unchanged',async()=>{
 const policy=currentPolicy(),snapshot=structuredClone(policy),bot=row({mode,state:'STOPPED',revision:4,policy}),engine={execution:{},strategies:{contexts:new Map(),invalidate(){}},opportunities:new Map()};
 resetModels({sequelize:{transaction:fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},Order:{findAll:async()=>[]},Position:{count:async()=>0},Event:{create:async()=>{}}});
 await service('strategy-policy-update').updateStrategies(engine,{mode,revision:4,confirmation:'UPDATE STRATEGIES',policy:{strategyPolicies:{BREAKOUT:{targetR:2}}}});
 assert.equal(bot.policy.strategyPolicies.BREAKOUT.targetR,2);assert.equal(snapshot.strategyPolicies.BREAKOUT.targetR,3);assert.equal(bot.revision,5);assert.equal(bot.policy.allocatedCapital,policy.allocatedCapital);
});
test('BE disabled and before-confirmation never eligible; enabled stop R includes current costs',()=>{
 const p=currentPolicy(),rules=p.strategyPolicies.TREND_PULLBACK,pos={strategy:'TREND_PULLBACK',side:'LONG',entryPrice:100,stopPrice:98,quantity:10,remainingQuantity:6.5,entryFee:.6,policySnapshot:p};
 const stop=service('stop-improvement');assert.equal(stop.breakEvenEligible(pos,2,rules),false);pos.partialTaken=true;assert.equal(stop.breakEvenEligible(pos,.75,rules),true);assert.equal(stop.breakEvenEligible(pos,2,{...rules,breakEvenEnabled:false}),false);
 const base=service('live-fees').breakEvenBuffer(pos);rules.breakEvenStopR=.25;assert.ok(Math.abs(service('live-fees').breakEvenBuffer(pos)-base-.5)<1e-9);
});
function paperFixture(failures=0){
 const events=[],orders=[],p=row({id:2,symbol:'TESTUSDT',strategy:'TREND_PULLBACK',mode:'PAPER',managedByBot:true,status:'OPEN_PROTECTED',side:'LONG',quantity:10,remainingQuantity:6.5,entryPrice:100,stopPrice:98,currentStop:98,partialTaken:true,policySnapshot:currentPolicy(),thesis:{orderNamespace:'paper-test'},exitState:{},exchangeSnapshot:{tick:'.01'}});
 const old=row({id:1,mode:'PAPER',positionId:2,clientOrderId:'BOTV3_2_SL_old',kind:'SL',status:'ACTIVE',stopPrice:98});orders.push(old);const oldUpdate=old.update;old.update=async function(values){events.push('old:'+values.status);return oldUpdate.call(this,values);};
 const matches=(o,w)=>Object.entries(w||{}).every(([k,v])=>o[k]===v);
 resetModels({sequelize:{transaction:fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Position:{findByPk:async()=>p},Order:{findOne:async({where})=>{assert.ok(Object.values(where).every(v=>v!==undefined),'undefined SQL identity');return orders.find(o=>matches(o,where));},findOrCreate:async({where,defaults})=>{assert.equal(old.status,'CANCELED');assert.equal(p.status,'OPEN_UNPROTECTED');events.push('create');if(failures-->0)throw Error('simulated failure');let o=orders.find(o=>matches(o,where));if(!o){o=row({...where,...defaults,id:orders.length+1});orders.push(o);}return [o,true];}}});
 const execution=new (service('execution'))(noNetwork,{add:async(type,_message,_level,meta)=>{if(type==='SL_REPLACE_STATE')events.push(meta.state);}});
 return {p,orders,old,events,execution,mark:{price:110,receivedAt:Date.now()}};
}
test('PAPER cancel-confirm-create-confirm; one active stop, partial BE applied only after confirmed protection',async()=>{
 const f=paperFixture();assert.equal(await service('paper-stop-replacement').replace(f.execution,f.p,100.2,'BREAK_EVEN',f.mark),true);
 assert.ok(f.events.indexOf('old:CANCELED')<f.events.indexOf('create'));assert.ok(f.events.indexOf('OLD_STOP_CANCELLED')<f.events.indexOf('NEW_STOP_SUBMITTING'));
 assert.equal(f.orders.filter(o=>o.status==='ACTIVE').length,1);assert.equal(f.p.exitState.breakEven.applied,true);assert.equal(f.p.status,'OPEN_PROTECTED');
});
test('PAPER retries and restores the old stop on definitive creation failures; critical failure stays exposed',async()=>{
 let f=paperFixture(2);await service('paper-stop-replacement').replace(f.execution,f.p,100.2,'BREAK_EVEN',f.mark);assert.equal(f.p.currentStop,98);assert.equal(f.p.thesis.stopReplacement.state,'OLD_STOP_RESTORED');assert.equal(f.p.exitState.breakEven?.applied,undefined);
 f=paperFixture(3);await assert.rejects(service('paper-stop-replacement').replace(f.execution,f.p,100.2,'BREAK_EVEN',f.mark),{code:'PROTECTION_FAILED'});assert.equal(f.p.status,'OPEN_UNPROTECTED');assert.equal(f.p.currentStop,null);
});
test('partial quantization, residual and configured target are shared by PAPER/LIVE and use initial R',()=>{
 const p=currentPolicy(),lot={tick:'.01',step:'0.1',filters:[{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'.1',maxQty:'1000'}]},order=service('live-orders');
 const reduction=order.strategyPartialQuantity({quantity:10,remainingQuantity:10,exchangeSnapshot:lot},.35);assert.equal(reduction.quantity,3.5);assert.equal(reduction.remainingQuantity,6.5);
 for(const direction of ['LONG','SHORT']){const target=direction==='LONG'?106:94;assert.equal(order.initialTarget(100,direction==='LONG'?98:102,direction,p,'BREAKOUT',lot,target,{price:target,knownAt:at-1,observedAt:at}),target);}
});

for(const mode of ['PAPER','LIVE'])test(mode+' opening path clones the effective policy snapshot before later configuration edits',async()=>{
 const p=currentPolicy(),e=new(service('execution'))(noNetwork,{add:async()=>{}}),exchange={tick:'0.01',step:'0.1',filters:[{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1',maxQty:'1000'}]};
 const op={id:'open-snapshot',symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[105],referenceTarget:105,exitTargetConstraint:{price:105,knownAt:at-1,observedAt:at},spreadPct:.01,quoteVolume:1e8,volatility:1,funding:0,featuresSnapshot:{exchangeFilters:exchange.filters},localSetup:{model:service('scalping').MODEL,strategyRevision:p.strategyRevision}};
 resetModels({Position:{count:async()=>0,create:async values=>row({id:7,...values})},Order:{findAll:async()=>[]},Configuration:{findOne:async()=>({paperGeneration:1})}});
 e.openPaper=async position=>position.update({status:'OPEN_PROTECTED'});e.openLive=async position=>position.update({status:'OPEN_PROTECTED'});
 const opened=await e.open(op,{quantity:10,notional:1000,margin:333,leverage:3,riskUsd:20},p,mode,exchange);
 const original=structuredClone(opened.policySnapshot);p.strategyPolicies.TREND_PULLBACK.targetR=3;p.strategyPolicies.TREND_PULLBACK.partialFraction=.2;
 assert.deepEqual(opened.policySnapshot,original);assert.equal(opened.policySnapshot.strategyPolicies.TREND_PULLBACK.partialFraction,.25);
});
test('public-data fixture yields Top100 and Watch25, with the actual four-timeframe feature pipeline and no START',async()=>{
 const now=Date.now(),p={...currentPolicy(),settlementAsset:'USDT'},filters=[{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1',maxQty:'10000'},{filterType:'MIN_NOTIONAL',notional:'5'}];
 const symbols=Array.from({length:100},(_,i)=>({symbol:'TEST'+i+'USDT',quoteAsset:'USDT',marginAsset:'USDT',contractType:'PERPETUAL',status:'TRADING',filters}));
 const tickers=symbols.map(({symbol})=>({symbol,lastPrice:100,quoteVolume:1e7,count:1000,highPrice:101,lowPrice:99,closeTime:now})),books=symbols.map(({symbol})=>({symbol,bidPrice:99.99,askPrice:100.01,bidQty:100,askQty:100,time:now})),funding=symbols.map(({symbol})=>({symbol,lastFundingRate:0,time:now}));
 const universe=new(service('universe'))({exchangeInfo:async()=>({symbols}),tickerBulk:async()=>tickers,bookBulk:async()=>books,fundingBulk:async()=>funding}),top=await universe.refresh(p,now);assert.equal(top.length,100);
 const market=new(service('market'))({shadowPublicStreams:false},()=>{},()=>{}),frames={},meta={};
 for(const tf of ['5m','15m','1h','4h']){frames[tf]=require('../test-support/rest-market-rows')(tf,120,now).map((bar,i)=>({...bar,open:100+i*.01,high:101+i*.01+.25*Math.sin(i/6),low:99+i*.01-.25*Math.sin(i/6),close:100+i*.01,volume:1000}));meta[tf]=now;}
 market.books.set('TEST0USDT',frames);market.frameUpdated.set('TEST0USDT',meta);const f=market.features('TEST0USDT');assert.ok(f,JSON.stringify(market.featureErrors.get('TEST0USDT')));
 const r=service('regime').classify(f),engine=new Current(),scanner=new(service('scanner'))(),ranked=top.map(item=>{const preview=engine.preview(item.symbol,r,f,item,p);return {...item,features:f,regime:r,selector:preview.selections,...scanner.priority(item,f,r,preview)};});
 assert.equal(scanner.choose(ranked,new Map(),25,600000,now).length,25);
});
test('PAPER cannot move BE before confirmed partial; concurrent replacement does not duplicate a stop; audit failure does not abandon protection',async()=>{
 let f=paperFixture();f.p.partialTaken=false;assert.equal(await service('paper-stop-replacement').replace(f.execution,f.p,100.2,'BREAK_EVEN',f.mark),false);assert.equal(f.old.status,'ACTIVE');
 f=paperFixture();f.execution.events.add=async()=>{throw Error('audit unavailable');};
 const result=await Promise.all([service('paper-stop-replacement').replace(f.execution,f.p,100.2,'BREAK_EVEN',f.mark),service('paper-stop-replacement').replace(f.execution,f.p,100.3,'BREAK_EVEN',f.mark)]);
 assert.equal(result.filter(Boolean).length,1);assert.equal(f.orders.filter(o=>o.status==='ACTIVE').length,1);assert.equal(f.p.status,'OPEN_PROTECTED');assert.ok(f.execution.paperStopAuditFailures>0);
});

test('PAPER recovery resumes a cancelled stop without duplicate simulated submits',async()=>{
 const f=paperFixture();f.old.status='CANCELED';f.p.status='OPEN_UNPROTECTED';f.p.currentStop=null;
 f.p.thesis.stopReplacement={version:2,state:'OLD_STOP_CANCELLED',revision:'legacy-no-namespace',reason:'BREAK_EVEN',newStop:100.2,oldStopPrice:98,oldClientOrderId:f.old.clientOrderId};delete f.p.thesis.orderNamespace;
 await service('paper-stop-replacement').recover(f.execution,f.p,f.mark);assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.orders.length,2);
 await service('paper-stop-replacement').recover(f.execution,f.p,f.mark);assert.equal(f.orders.length,2);
});

test('generic stop replacement dispatches PAPER without any Binance transport access',async()=>{
 const f=paperFixture();f.execution.paperStopMark=()=>f.mark;const controller=new(service('stop-replacement').StopReplacement)(f.execution);
 assert.equal(await controller.replace(f.p,100.2,'BREAK_EVEN'),true);assert.equal(f.p.currentStop,100.2);
});
test('economic BE scenarios include the configured protection R and disappear when BE is disabled',()=>{
 const p=currentPolicy(),o={strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:98,referenceTarget:105,targetCandidates:[105],exitTargetConstraint:{price:105,knownAt:at-1,observedAt:at},spreadPct:.01,volatility:1,quoteVolume:1e8,funding:0},exchange={tick:'0.01',step:'0.1',filters:[{filterType:'LOT_SIZE',stepSize:'0.1',minQty:'0.1',maxQty:'1000'}]};
 const evaluate=()=>service('live-fees').economicViability(o,p,{mode:'LIVE',quantity:10,fillPrice:100,exchange,now:at});
 const base=evaluate();assert.equal(base.accepted,true);p.strategyPolicies.TREND_PULLBACK.breakEvenStopR=.25;
 const protectedPlan=evaluate();assert.ok(Math.abs(protectedPlan.evidence.exitPlan.costAdjustedBreakEvenPrice-base.evidence.exitPlan.costAdjustedBreakEvenPrice-.5)<.011);
 p.strategyPolicies.TREND_PULLBACK.breakEvenEnabled=false;const off=evaluate();assert.equal(off.evidence.exitPlan.breakEvenEnabled,false);assert.equal(off.evidence.exitPlan.costAdjustedBreakEvenPrice,undefined);
});

test('restarted PAPER gap subscribes mark tracking before attempting protection recovery',async()=>{
 const f=paperFixture();f.old.status='CANCELED';f.p.status='OPEN_UNPROTECTED';f.p.currentStop=null;f.p.thesis.stopReplacement={version:2,state:'OLD_STOP_CANCELLED',revision:'restart',reason:'BREAK_EVEN',newStop:100.2,oldStopPrice:98,oldClientOrderId:f.old.clientOrderId};
 f.execution.paperStopRecovery=new Map([[f.p.id,f.p.symbol]]);const db=require('../src/models');db.Position.findAll=async()=>[];db.Configuration={findOne:async()=>({mode:'PAPER'})};
 const exit=new(service('exit'))(f.execution,{add:async()=>{}});let tracked=false;exit.trackPosition=()=>{tracked=true;};exit.markObservation=()=>tracked?f.mark:null;
 await exit.onPrice(f.p.symbol,110);assert.equal(tracked,true);assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.execution.paperStopRecovery.size,0);
});

test('scanner keeps event promotion with historical selector context, without the retired local-model metadata',()=>{
 const f=frames(),r=service('regime').classify(f),p=currentPolicy(),e=new Current();f['5m'].atrExpansionRatio=1.3;f['5m'].volumePaceNormalized=1.6;
 const preview=e.preview('TESTUSDT',r,f,market,p),rank=new(service('scanner'))().priority(market,f,r,preview);assert.equal(r.authority,undefined);assert.equal(rank.eventPromotion,true);
});

test('adoption preserves independent Score and compatible custom RSI/15m Pullback settings',()=>{
 const p=currentPolicy();p.strategyModel='DYNAMIC_INTRADAY_V1';p.algorithmContract={trendPullbackTriggerModel:'SEPTEMBER_1H_4H_15M_EMA_STRUCTURE_5M_RSI48_52_ROC'};
 Object.assign(p.strategyPolicies.TREND_PULLBACK,{minScore:85,pullbackAtr:.95,stopAtrBuffer:.5});p.strategyPolicies.MEAN_REVERSION.trailMed=9;
 const preview=service('strategy-policy-update').configuration(p);assert.equal(preview.strategyPolicies.TREND_PULLBACK.minScore,85);assert.equal(preview.strategyPolicies.TREND_PULLBACK.pullbackAtr,.95);assert.equal(preview.strategyPolicies.TREND_PULLBACK.stopAtrBuffer,.45,'retired stop construction requires current causal buffer');assert.equal(preview.strategyPolicies.MEAN_REVERSION.trailMed,9);assert.equal(preview.strategyPolicies.BREAKOUT.maxExtensionAtr,1.8);assert.equal(p.strategyPolicies.TREND_PULLBACK.stopAtrBuffer,.5,'read-only preview preserves old policy');
});
