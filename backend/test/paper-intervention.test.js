const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels,row}=require('./helpers');
const fx=require('../test-support/causal-fixture');
const life=service('opportunity-lifecycle'),{datetimeOpportunities}=require('../test-support/datetime-opportunities');
const at=Date.UTC(2026,9,24,12,2),Strategy=service('strategies').StrategyEngine;

for(const mode of ['PAPER','LIVE'])for(const name of ['CONSERVATIVE','BALANCED','AGGRESSIVE','CUSTOM'])
test(`${mode} ${name}: complete limits round-trip without a PAPER risk ceiling`,()=>{
 const factory=service('policy').factoryPolicy(mode),profiles=service('risk-profiles');
 const policy=name==='CUSTOM'?{...factory,riskProfile:name,maxRiskPerTradePct:.7,maxSymbolRiskPct:.6}:
   profiles.applyPreset(factory,name);
 const saved=JSON.parse(JSON.stringify(policy));assert.deepEqual(service('policy-validation').policyIssues(saved,{mode}),[]);
 assert.equal(profiles.profileName(saved),name);
 const preview=service('strategy-policy-update').updatedPolicy(saved,{},mode);
 for(const key of profiles.controlledFields)assert.equal(preview[key],policy[key],key);
 assert.equal(factory.minRiskReward,1.2);
 assert.equal(factory.strategyPolicies.MEAN_REVERSION.partialFraction,.1);
});
test('mode limits and costs fail closed, independently of the preset',()=>{
 for(const mode of ['PAPER','LIVE']){
  const p=service('policy').factoryPolicy(mode);
  assert.ok(service('policy-validation').policyIssues({...p,maxSymbolRiskPct:p.maxRiskPerTradePct+.1},{mode}).length);
  assert.ok(service('policy-validation').policyIssues({...p,minRiskReward:1.19},{mode}).length);
 }
 assert.equal(service('strategy-conditions').breakoutExpansion('PAPER'),1.05);
 for(const mode of ['LIVE',undefined,'unknown'])assert.equal(service('strategy-conditions').breakoutExpansion(mode),1.05);
});
for(const mode of ['PAPER','LIVE'])for(const name of ['CONSERVATIVE','BALANCED','AGGRESSIVE','CUSTOM'])
test(`${mode} ${name}: explicit restore keeps risk authorization and synchronizes only the selected environment`,async()=>{
 const base=service('policy').factoryPolicy(mode),rp=service('risk-profiles');
 const selected=name==='CUSTOM'?{...base,riskProfile:'CUSTOM',maxRiskPerTradePct:.65,maxSymbolRiskPct:.6}:rp.applyPreset(base,name);
 const other=mode==='PAPER'?'LIVE':'PAPER',otherPolicy={policy:service('policy').factoryPolicy(other),settlementAsset:'USDC'};
 const bot=row({mode,state:'STOPPED',revision:5,settlementAsset:'USDT',policy:{...selected,allocatedCapital:10000},environmentPolicies:{[other]:otherPolicy}});
 bot.environmentPolicies={...service('shared-strategy-policy').initial(bot.policy),...bot.environmentPolicies};
 const saved=structuredClone(bot.policy),events=[];
 resetModels({Configuration:{findOne:async()=>bot},Position:{count:async()=>0},Event:{create:async v=>events.push(v)},sequelize:{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})}});
 await service('restore-defaults').restoreDefaults({strategies:{contexts:new Map(),invalidate(){}},opportunities:new Map()},{confirmation:'RESTORE DEFAULTS',mode,revision:5});
 for(const key of ['riskProfile',...rp.controlledFields,'allocatedCapital'])assert.equal(bot.policy[key],saved[key]);
 assert.deepEqual(bot.environmentPolicies[mode].policy,bot.policy);assert.deepEqual(bot.environmentPolicies[other],otherPolicy);
 assert.equal(events.length,1);assert.deepEqual(service('policy-validation').policyIssues(bot.policy,{mode}),[]);
});
test('explicit saves synchronize the selected environment and capital, preserving the other environment and history',()=>{
 const paper=service('policy').factoryPolicy('PAPER'),live=service('policy').factoryPolicy('LIVE');
 const bot={mode:'PAPER',settlementAsset:'USDT',policy:{...paper,allocatedCapital:10000},environmentPolicies:{PAPER:{policy:{...paper,allocatedCapital:0}},LIVE:{policy:live,settlementAsset:'USDC'}}};
 bot.environmentPolicies={...service('shared-strategy-policy').initial(bot.policy),...bot.environmentPolicies};
 const old=JSON.stringify(bot),next={...bot.policy,maxRiskPerTradePct:.7,maxSymbolRiskPct:.6,riskProfile:'CUSTOM'};
 const saved=service('policy-context').savedEnvironments(bot,next);
 assert.equal(saved.PAPER.policy.allocatedCapital,10000);assert.equal(saved.PAPER.policy.riskProfile,'CUSTOM');
 assert.deepEqual(saved.LIVE,bot.environmentPolicies.LIVE);assert.equal(JSON.stringify(bot),old);
 const selected=service('policy-context').contextPolicy({...bot,environmentPolicies:saved},'LIVE');assert.equal(selected.minRiskReward,1.2);
 assert.equal(service('policy-context').contextPolicy(bot,'PAPER').allocatedCapital,10000,'main policy is authoritative on reads');
});

function breakout(symbol,time,low,high,knownAt=time-60000){
 const p=currentPolicy(),q='SHORT',f=fx.frames(q,time),entry=low*.999,stop=low*1.002,target=entry*.98;
 const o=service('strategies').opportunity({symbol,strategy:'BREAKOUT',direction:q,regime:{name:'TREND_DOWN',confidence:90},features:f,market:{...fx.market,mode:'PAPER'},entry,stop,target,now:time,policy:p});
 o.setupEvidence={level:low,range:{low,high,knownAt,compression:.9},knownAt:time};o.featuresSnapshot.setupEvidence=o.setupEvidence;
 o.localSetup={model:'CAUSAL_STRATEGIES_V1',strategyRevision:p.strategyRevision,entryContract:p.algorithmContract.entryPlanConstruction};o.featuresSnapshot.localSetup=o.localSetup;
 o.referenceTarget=target;return o;
}
for(const [symbol,low,high,attempts]of [['SANDUSDT',.05116,.05262,2],['OPUSDT',.1155,.1192,3],['AVAXUSDT',9.012,9.047,5],['AEROUSDT',.7338,.76,5]])
test(`${symbol}: audited repeated anchors keep one terminal row/TTL across release, expiry, concurrency and restart`,async t=>{
 let now=at;t.mock.method(Date,'now',()=>now);const store=datetimeOpportunities(),p=currentPolicy(),bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,policy:p};
 resetModels({Opportunity:store.model});const Engine=service('engine'),engine=Object.create(Engine.prototype);
 Object.assign(engine,{strategies:new Strategy(),opportunities:new Map(),opportunityHandoffs:new Set(),observationJobs:new Set(),events:{add:async()=>{}}});
 const a=breakout(symbol,now,low,high),record=await engine.persistOpportunity(a,'WATCHING',bot),until=record.validUntil.getTime();
 await engine.finalizeOpportunity(a,symbol==='SANDUSDT'?'EXECUTED':'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',{},symbol==='SANDUSDT'?1:null,'audited outcome');
 await engine.updateOpportunityRecord(record,r=>({decisionHistory:{...r.decisionHistory,episode:{...r.decisionHistory.episode,resetComplete:true,resetCode:'SEPTEMBER_SETUP_RELEASED'}}}));
 now+=301000;engine.opportunityEpisodeRecords=new Map();engine.strategies=new Strategy();
 const before=JSON.stringify(store.rows);
 const candidates=Array.from({length:attempts},()=>breakout(symbol,now,low,high,at-60000));
 await Promise.all(candidates.map(o=>engine.persistOpportunity(o,'WATCHING',bot)));
 assert.equal(store.rows.length,1);assert.ok(candidates.every(o=>o.lifecycleTerminal));
 assert.equal(store.rows[0].validUntil.getTime(),until);assert.equal(JSON.stringify(store.rows),before);
 const rolled=breakout(symbol,now,low,high,now-1000);assert.equal(life.permitsNewEpisode(await store.model.findByPk(1),rolled),false);
 assert.equal(life.episodeKey(bot,rolled,record),life.episodeKey(bot,a));
 now+=60000;const fresh=breakout(symbol,now,low,high+.01,now-1000);
 await engine.persistOpportunity(fresh,'WATCHING',bot);assert.equal(store.rows.length,2);assert.equal(fresh.lifecycleTerminal,false);
 const stale=breakout(symbol,now,low,high,at-60000);await engine.persistOpportunity(stale,'WATCHING',bot);
 assert.equal(stale.lifecycleTerminal,true);assert.equal(store.rows.length,2);
 const relabel=breakout(symbol,now,low,high,now-100);await engine.persistOpportunity(relabel,'WATCHING',bot);
 assert.equal(relabel.lifecycleTerminal,true);assert.equal(store.rows.length,2,'legacy A -> B -> A cannot acquire a new key');
});

function local(side,mode){
 const q=side==='LONG'?1:-1,e=new Strategy(),p=service('policy').factoryPolicy(mode),f=fx.frames(side,at),market={...fx.market,mode};
 const regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 f['5m'].ema20=q>0?104:96;f['5m'].ema50=q>0?100:100;
 const points=[[108,60,1],[102.4,40,-1],[103.6,45,-.6],[103,43,-.8],[103.65,46,-.4]];let result;
 for(const [i,[price,rsi,roc]]of points.entries()){
  fx.update(f,q>0?price:200-price,at-4000+i*1000);f['5m'].rsi=q>0?rsi:100-rsi;f['5m'].roc5=q*roc;
  result=e.detectDetailed('LOCALUSDT',regime,f,market,p,at-4000+i*1000);
 }
 return {e,p,f,regime,result,op:result.opportunities.find(o=>o.strategy==='TREND_PULLBACK'),q};
}
for(const side of ['LONG','SHORT'])test(`${side}: the same observed local pattern admits before classic EMA/absolute RSI in both modes`,()=>{
 const x=local(side,'PAPER');assert.ok(x.op,JSON.stringify(x.result.outcomes));assert.equal(x.op.setupEvidence.confirmationPath,'LOCAL_RETEST_RECLAIM');
 assert.ok(x.q*(x.f['5m'].close-x.f['5m'].ema20)<0);assert.ok(x.q*(x.f['5m'].rsi-50)<0);
 assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.p,at).valid,true);
 const ec=service('live-fees').economicViability(x.op,x.p,{mode:'PAPER',now:at});assert.equal(ec.accepted,true,ec.reason);
 assert.ok(service('scoring').score(x.op,{policy:x.p,mode:'PAPER',economicResult:ec}).score>=70);
 assert.ok(local(side,'LIVE').op);assert.ok(local(side,undefined).op);
 for(const change of [m=>{m.rsi=side==='LONG'?42:58;},m=>{m.roc5=x.q*-.9;},m=>{m.close=x.op.setupEvidence.recoveryProof.retest.price;},m=>{m.volumeRatio=.001;},m=>{m.ema20Slope=-x.q;}]){
  const y=local(side,'PAPER');change(y.f['5m']);assert.equal(service('alpha').revalidate(y.op,y.regime,y.f,y.p,at).valid,false);
 }
 const old=structuredClone(x.op);old.mode='LIVE';assert.equal(service('alpha').revalidate(old,x.regime,x.f,x.p,at).valid,true);
 for(const reclaimedAt of [at+1,x.op.setupEvidence.recoveryProof.retest.at]){
  const bad=structuredClone(x.op);bad.setupEvidence.recoveryProof.reclaimedAt=reclaimedAt;
  assert.equal(service('alpha').revalidate(bad,x.regime,x.f,x.p,at).valid,false);
 }
 assert.equal(service('alpha').revalidate(x.op,x.regime,x.f,x.p,x.op.validUntil).valid,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: a PAPER local certificate cannot enter the LIVE validation boundary`,async()=>{
 const x=local(side,'PAPER'),engine=Object.create(service('engine').prototype);
 const r=engine.validateOpportunity(x.op,service('policy').factoryPolicy('LIVE'),'LIVE');
 assert.equal(r.valid,false);assert.equal(r.reason,'OPPORTUNITY_MODE_MISMATCH');
 const execution=new(service('execution'))(require('./helpers').noNetwork,{},require('./helpers').noNetwork);
 await assert.rejects(execution.open(x.op,{},service('policy').factoryPolicy('LIVE'),'LIVE',{}),{code:'OPPORTUNITY_MODE_MISMATCH',postNotSent:true});
});

for(const mode of ['PAPER','LIVE'])test(mode+': sizing preserves the selected preset budgets and dynamic multipliers',()=>{
 const profiles=service('risk-profiles'),capital=10000,portfolio={mode,state:'NORMAL',capital,botEquity:capital,accountEquity:capital,riskBasis:capital,freeCapital:capital,availableRisk:1000,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
 const exchange={mode,tick:'.0001',step:'.001',filters:[{filterType:'LOT_SIZE',stepSize:'.001',minQty:'.001',maxQty:'100000'}],brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
 const sizes=[];
 for(const name of ['CONSERVATIVE','BALANCED','AGGRESSIVE','CUSTOM']){
  const factory=service('policy').factoryPolicy(mode),p=name==='CUSTOM'?{...factory,riskProfile:name,maxRiskPerTradePct:.7,maxSymbolRiskPct:.6}:profiles.applyPreset(factory,name);
  const op={mode,symbol:'PROFILEUSDT',strategy:'BREAKOUT',direction:'LONG',score:95,entryReference:100,invalidationPrice:98,stopPrice:98,referenceTarget:106,targetCandidates:[106],expectedRR:3,volatility:1,spreadPct:.01,quoteVolume:1e9,funding:0,validUntil:at+300000};
  const r=new(service('portfolio').PortfolioRiskEngine)().plan(op,p,portfolio,[],new Map(),exchange,at);
  assert.equal(r.accepted,true,r.reason);assert.equal(r.sizing.budgets.MAX_RISK_PER_TRADE,capital*p.maxRiskPerTradePct/100);
  assert.ok(r.riskUsd<=capital*p.maxSymbolRiskPct/100+1e-8);assert.ok(r.riskUsd<=r.sizing.requestedRiskUsd+1e-8);
  assert.ok(r.leverage<=p.maxLeverage);assert.ok(r.sizing.multipliers.quality>0);sizes.push(r.riskUsd);
 }
 assert.ok(sizes[0]<sizes[1]&&sizes[1]<sizes[2]);assert.ok(sizes[2]>50,'Aggressive can use its actual budget above the removed 0.5% ceiling');
});
