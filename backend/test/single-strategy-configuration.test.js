const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row,noNetwork}=require('./helpers');
const policy=service('policy'),update=service('strategy-policy-update'),x=require('../test-support/scalping-fixture');
function fixture(mode='LIVE'){
  const previous={...x.policy(),strategyModel:undefined,allocatedCapital:300,strategyPolicies:{TREND_PULLBACK:{enabled:true,minScore:54,timeStopHours:3,maxHoldingHours:8}}};
  const bot=row({mode,state:'STOPPED',revision:7,policy:previous,environmentPolicies:{PAPER:{policy:{retained:true}}}}),events=[],queries=[];
  const position=row({id:4,status:'OPEN_PROTECTED',managedByBot:true,policySnapshot:{strategyPolicies:{TREND_PULLBACK:{partialAtR:.8,partialFraction:.33,timeStopHours:3,maxHoldingHours:8,trailingMode:'SWING'}}},stopPrice:99,targetPrice:102});
  let pending=[],transitions=0,blocked=false;
  resetModels({Configuration:{findOne:async options=>{queries.push(options);assert.equal(options.lock,'UPDATE');return bot;}},
    Order:{findAll:async options=>{queries.push(options);return pending;}},Position:{count:async()=>transitions},
    Event:{create:async values=>events.push(values)},sequelize:{transaction:async work=>{if(blocked)throw Error('DB_UNAVAILABLE');return work({LOCK:{UPDATE:'UPDATE'}});}}});
  const context={cooldownUntil:Date.now()+600000,setCooldown(until){this.cooldownUntil=until;}},engine={execution:{},strategies:{contexts:new Map([['TESTUSDT',context]]),invalidate(){context.cooldownUntil=0;}},opportunities:new Map([['old',{}]]),entryAdmissionEpoch:3};
  const request={mode,revision:7,confirmation:'UPDATE STRATEGIES',policy:update.configuration(previous)};
  return {engine,bot,events,queries,position,context,request,setPending:v=>pending=v,setTransitions:v=>transitions=v,setDbBlocked:v=>blocked=v};
}
test('new installations have exactly three current strategies; marker is internal and read-only',()=>{
  const p=policy.factoryPolicy();assert.deepEqual(service('policy-validation').policyIssues(p),[]);assert.equal(update.readiness(p).ready,true);
  assert.deepEqual(Object.keys(p.strategyPolicies).sort(),['BREAKOUT','MEAN_REVERSION','TREND_PULLBACK']);
  for(const c of Object.values(p.strategyPolicies)){assert.equal(c.maxHoldingHours,undefined);assert.ok(c.maxHoldingMinutes<=180);assert.ok(c.timeStopHours>0);}
  assert.equal(service('policy-context').fields.strategyModel.editable,false);
  assert.throws(()=>service('policy-context').validatePolicyPayload({policy:{strategyModel:p.strategyModel}},p,'LIVE'),{code:'POLICY_FIELD_READ_ONLY'});
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: obsolete policy blocks detection, start and open before persistence/POST`,async()=>{
  const f=fixture(mode),e=Object.create(service('engine').prototype);e.config=async()=>f.bot;
  const p=policy.mergePolicy(f.bot.policy),s=new(service('strategies').StrategyEngine)();
  assert.equal(p.strategyModel,undefined);assert.equal(update.readiness(p).ready,false);
  assert.deepEqual(s.detectDetailed('TESTUSDT',service('regime').classify(x.frames(),p),x.frames(),x.market,p,x.now).opportunities,[]);
  await assert.rejects(e.performStart(),{code:'STRATEGY_POLICY_UPDATE_REQUIRED'});
  const execution=new(service('execution'))(noNetwork,noNetwork,noNetwork);
  await assert.rejects(execution.open(x.opportunity().op,{},p,mode,{}),{code:'STRATEGY_POLICY_UPDATE_REQUIRED'});
  assert.equal(f.events.length,0);assert.equal(f.bot.revision,7);
});
for(const mode of ['PAPER','LIVE'])test(`${mode}: explicit stopped update preserves capital, Risk, snapshots and accounting`,async()=>{
  const f=fixture(mode),before=structuredClone(f.bot.policy),snapshot=JSON.stringify(f.position),other=JSON.stringify(f.bot.environmentPolicies),cooldown=f.context.cooldownUntil;
  f.setPending([{kind:'SL',status:mode==='PAPER'?'ACTIVE':'NEW'},{kind:'TP',status:mode==='PAPER'?'ACTIVE':'WORKING'}]);
  const result=await update.updateStrategies(f.engine,f.request);assert.equal(result.success,true);assert.equal(f.bot.revision,8);assert.equal(update.readiness(f.bot.policy).ready,true);
  for(const key of service('risk-profiles').controlledFields)assert.equal(f.bot.policy[key],before[key],key);
  for(const key of ['allocatedCapital','liveFeeEstimatePct','paperFeePct','maxDailyLossPct','maxWeeklyLossPct','maxDrawdownPct','minRiskReward'])assert.equal(f.bot.policy[key],before[key],key);
  assert.equal(JSON.stringify(f.position),snapshot);assert.deepEqual(f.bot.environmentPolicies[mode].policy,f.bot.policy);for(const [key,value]of Object.entries(JSON.parse(other)))if(key!==mode)assert.deepEqual(f.bot.environmentPolicies[key],value);assert.equal(f.context.cooldownUntil,cooldown);
  assert.equal(f.engine.opportunities.size,0);assert.equal(f.engine.entryAdmissionEpoch,4);assert.equal(f.engine.contextBusy,false);
  assert.equal(f.events[0].metadata.financialReset,false);assert.notEqual(f.events[0].metadata.previousFingerprint,f.events[0].metadata.policyFingerprint);
  assert.equal(f.bot.policy.strategyPolicies.TREND_PULLBACK.targetR,2.5);assert.equal(f.bot.policy.strategyPolicies.BREAKOUT.targetR,3);
  assert.deepEqual(policy.mergePolicy(f.bot.policy),f.bot.policy,'restart does not convert or replace current parameters');
});
for(const state of ['RUNNING','STARTING','STOPPING','PAUSED','DEGRADED'])test(`update refuses ${state} without writes`,async()=>{
  const f=fixture();f.bot.state=state;await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'ENGINE_MUST_STOP'});assert.equal(f.bot.revision,7);assert.equal(f.events.length,0);assert.equal(f.engine.contextBusy,false);
});
for(const flag of ['contextBusy','starting','startPromise','stopping','decisionBusy','scanPromise','decidePromise','maintenancePromise','databaseBlocked'])test(`update refuses concurrent ${flag}`,async()=>{
  const f=fixture();f.engine[flag]=true;await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'CONTEXT_BUSY'});assert.equal(f.bot.revision,7);
});
test('confirmation, revision, mode, pending intents and transitions fail closed',async()=>{
  for(const change of [r=>delete r.confirmation,r=>delete r.revision,r=>r.revision=6,r=>r.mode='PAPER']){
    const f=fixture();change(f.request);await assert.rejects(update.updateStrategies(f.engine,f.request));assert.equal(f.bot.revision,7);assert.equal(f.events.length,0);
  }
  const f=fixture();f.setPending([{kind:'ENTRY',status:'SUBMITTING'}]);await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'UNRESOLVED_ORDERS'});
  f.setPending([]);f.setTransitions(1);await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'POSITION_TRANSITION_PENDING'});assert.equal(f.bot.revision,7);
});
test('update rejects financial edits and obsolete or invalid strategy fields',async()=>{
  for(const patch of [{allocatedCapital:999},{maxLeverage:20},{strategyModel:'OLD'},{strategyPolicies:{TREND_PULLBACK:{minLocalPullbackAtr:8}}},{strategyPolicies:{FOURTH:{enabled:true}}}]){
    const f=fixture();f.request.policy=patch;await assert.rejects(update.updateStrategies(f.engine,f.request));assert.equal(f.bot.revision,7);
  }
  const f=fixture();f.request.policy.strategyPolicies.TREND_PULLBACK.timeStopMinutes=199;await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'INVALID_STRATEGY_FIELDS'});assert.equal(f.bot.revision,7);
});
test('two concurrent saves cannot both acquire the update guard; stale repeat preserves revision',async()=>{
  const f=fixture(),first=update.updateStrategies(f.engine,f.request);
  await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'CONTEXT_BUSY'});await first;
  await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'CONFIG_CONTEXT_CHANGED'});assert.equal(f.bot.revision,8);assert.equal(f.events.length,1);
});
test('DB failure releases the local guard without converting the policy',async()=>{
  const f=fixture();f.setDbBlocked(true);await assert.rejects(update.updateStrategies(f.engine,f.request),/DB_UNAVAILABLE/);assert.equal(f.engine.contextBusy,false);assert.equal(f.bot.revision,7);
});
test('all entry authorities share local rules regardless of context marker',()=>{
  const f=x.frames();f['5mClosed'].local.efficiency=.1;f['5mClosed'].emaSeparationAtr=.01;
  const current=x.policy(),obsolete={...current,strategyModel:undefined};
  assert.deepEqual(service('regime').classify(f,current),service('regime').classify(f,obsolete));assert.equal(service('scalping').enabled,undefined);assert.equal(service('scalping').adopt,undefined);
  assert.equal(typeof service('strategies').StrategyEngine.prototype.meanReversion,'function');
});
test('an environment without saved configuration starts with the single current factory configuration',()=>{
  const p=service('policy-context').contextPolicy({mode:'PAPER',policy:x.policy(),paperBalance:0},'LIVE');
  assert.equal(update.readiness(p).ready,true);assert.equal(p.allocatedCapital,0);
});
test('a current audit marker cannot hide missing required configuration behind merged defaults',()=>{
  const p=x.policy();delete p.strategyPolicies.TREND_PULLBACK.setupTimeframe;
  const f=x.frames(),s=new(service('strategies').StrategyEngine)(),regime=service('regime').classify(f,p);
  assert.equal(update.readiness(p).ready,false);
  assert.deepEqual(s.detectDetailed('TESTUSDT',regime,f,x.market,p,x.now).opportunities,[]);
  assert.equal(s.revalidateOpportunity(x.opportunity().op,regime,f,p,x.now).valid,false);
});
test('RSI ordering is validated by the same authority on update and ordinary policy saves',()=>{
  const f=fixture(),values=update.configuration(f.bot.policy);values.strategyPolicies.MEAN_REVERSION.longMediumThreshold=42;
  assert.throws(()=>update.updatedPolicy(f.bot.policy,values),{code:'INVALID_POLICY'});
});
test('a management operation starting during the read phase prevents the configuration write',async()=>{
  const f=fixture(),db=require('../src/models');db.Order.findAll=async()=>{f.engine.execution.lock=true;return[];};
  await assert.rejects(update.updateStrategies(f.engine,f.request),{code:'CONTEXT_BUSY'});assert.equal(f.bot.revision,7);assert.equal(f.events.length,0);
});
test('current Learning cohort excludes older contracts without filtering financial history',async()=>{
  const contract=service('algorithm-contract').operatingStrategyContract,current={id:2,strategy:'BREAKOUT',strategyModel:service('scalping').MODEL,strategyContract:contract,closedAt:new Date(),netPnl:1,realizedR:1,thesis:{}},old={...current,id:1,strategyContract:undefined};
  const queries=[];resetModels({Position:{max:async()=>2,findAll:async q=>{queries.push(q);return[old,current];}}});
  const learning=new(service('learning'))(),p={...x.policy(),mode:'LIVE'};
  assert.deepEqual((await learning.closedTrades(p,{strategyCohort:true})).map(p=>p.id),[2]);
  assert.equal(queries[0].order,undefined);assert.ok(queries[0].attributes.some(a=>Array.isArray(a)&&a[1]==='strategyContract'));
  assert.equal((await learning.closedTrades(p)).length,2,'financial history retains both contracts');
});
