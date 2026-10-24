const {test}=require('node:test'),assert=require('node:assert/strict');
const {aggregate,projection,cause}=require('../src/services/opportunity-funnel');
const {cooldownMinutes,cooldownUntil}=require('../src/services/symbol-cooldown');
const {mergePolicy}=require('../src/services/policy');
const {service,resetModels,row}=require('./helpers');
test('funnel counts each episode once despite repeated score, resets and admission events',()=>{
  const event=type=>({type,at:'2026-10-14T12:00:00Z'});
  const history={lifecycle:[...Array(20).fill(event('CONFIRMATION_CONFIRMED')),...Array(10).fill(event('SCORE_APPROVED')),
    {type:'CONFIRMATION_RESET',evidence:{failures:[{code:'MOMENTUM_LOST'},{code:'MOMENTUM_LOST'}]}}]};
  const f=aggregate([{id:1,status:'EXPIRED',decisionHistory:history},{id:2,status:'EXECUTED'},
    {id:3,status:'WATCHING',decisionHistory:{lastEvaluation:{code:'SCORE_BELOW_THRESHOLD'}}}]);
  assert.equal(f.stages.detected,3);assert.equal(f.stages.confirmed,2);assert.equal(f.stages.scorePass,2);
  assert.equal(f.stages.executed,1);assert.deepEqual(f.terminalCauses,{ttl:1});assert.equal(f.active,1);
  assert.equal(f.affectedByCause.momentum,1);assert.equal(f.activeBlockers.score,1);
  assert.equal(f.terminal+f.active+f.stages.executed,3);
});
test('funnel excludes post-terminal and non-authoritative evidence, and never invents historical passes',()=>{
  const f=aggregate([{id:1,status:'NET_RISK_REWARD_INSUFFICIENT',finalizedAt:'2026-10-14T12:00:00Z',decisionHistory:{lifecycle:[
    {type:'RISK_APPROVED',at:'2026-10-14T12:01:00Z'},
    {type:'SCORE_APPROVED',at:'2026-10-14T11:59:00Z',evidence:{authoritative:false}}]}}]);
  assert.equal(f.stages.scorePass,0);assert.equal(f.stages.riskPass,0);assert.equal(f.stages.economicsPass,0);
  assert.deepEqual(f.terminalCauses,{economics:1});
});
test('SQL scalar projections match lifecycle aggregation without loading feature snapshots',()=>{
  const rows=[{id:1,status:'REJECTED_EXECUTION_LIQUIDITY',milestoneTypes:'["CONFIRMATION_STARTED","CONFIRMATION_CONFIRMED","RISK_APPROVED","RISK_APPROVED"]',
    terminalEvidence:'{"reason":"depth"}',resetCodes:'["MOMENTUM_LOST","MOMENTUM_LOST"]'}];
  const f=aggregate(rows);assert.equal(f.stages.watching,1);assert.equal(f.stages.confirmed,1);assert.equal(f.stages.riskPass,1);
  assert.deepEqual(f.terminalCauses,{executionLiquidity:1});assert.equal(f.affectedByCause.momentum,1);
  assert.ok(projection(s=>s).every(value=>typeof value==='string'||!value[0].includes('features')));
  for(const [code,expected]of Object.entries({HTF_STRONGLY_OPPOSED:'regime',PULLBACK_STRUCTURE_CONTRARY:'structure',REWARD_RISK_LOST:'rewardRisk',REJECTED_STALE:'freshness',REJECTED_RISK_BUDGET:'risk'}))assert.equal(cause(code),expected);
});
test('a later episode reset never replaces the actual terminal RR rejection',()=>{
  const f=aggregate([
    {status:'INVALIDATED',decisionHistory:{terminal:{code:'INVALIDATED',reason:'Confirmación perdida: RR actual insuficiente'},episode:{resetCode:'PULLBACK_RECOVERY_EXPIRED'}}},
    {status:'INVALIDATED',decisionHistory:{terminal:{code:'INVALIDATED',reason:'La estructura del episodio dejó de estar vigente.'},episode:{resetCode:'PULLBACK_RECOVERY_EXPIRED'}}},
  ]);
  assert.deepEqual(f.terminalCauses,{rewardRisk:1,recovery:1});
});
test('compact SQL metadata preserves authority and excludes resets after the terminal outcome',()=>{
  const f=aggregate([{id:1,status:'EXPIRED',finalizedAt:'2026-10-14T12:00:00Z',compactLifecycle:JSON.stringify([
    {type:'CONFIRMATION_STARTED',at:'2026-10-14T11:59:00Z',authoritative:null},
    {type:'SCORE_APPROVED',at:'2026-10-14T11:59:00Z',authoritative:0},
    {type:'CONFIRMATION_RESET',at:'2026-10-14T11:59:30Z',failureCodes:['MOMENTUM_LOST','MOMENTUM_LOST']},
    {type:'CONFIRMATION_RESET',at:'2026-10-14T12:01:00Z',failureCodes:['STRUCTURE_LOST']},
  ])}]);
  assert.equal(f.stages.watching,1);assert.equal(f.stages.scorePass,0);
  assert.deepEqual(f.affectedByCause,{ttl:1,momentum:1});
});
for(const reason of ['TAKE_PROFIT','TRAILING_STOP','PROTECTED_STOP','BREAK_EVEN','BREAK_EVEN_CLOSE','STOP_LOSS'])test('cooldown '+reason+' uses the same rule for runtime and restart, retaining snapshots',()=>{
  const p=require('../test-support/historical-position-snapshot.cjs')(),saved=structuredClone(p),at=Date.UTC(2026,9,14),position={closeReason:reason,closedAt:new Date(at),policySnapshot:p};
  const expected=reason==='STOP_LOSS'?p.symbolCooldownMinutes:10;
  assert.equal(cooldownMinutes(position),expected);assert.equal(cooldownUntil(position,p),at+expected*60000);
  assert.deepEqual(p,saved);
  // An old 20-minute RSI setting cannot impose a second cooldown after TP.
  assert.equal(p.strategyPolicies.MEAN_REVERSION.cooldownMinutes,20);
});
test('legacy policies remain readable and explicit score/TTL/risk settings are preserved',()=>{
  const old={minScore:71,opportunityTtlMinutes:5,maxRiskPerTradePct:.25,strategyPolicies:{TREND_PULLBACK:{minScore:67,requireUnambiguousStructure:true}}};
  const saved=structuredClone(old),p=mergePolicy(old);
  assert.equal(p.minScore,71);assert.equal(p.opportunityTtlMinutes,5);assert.equal(p.strategyPolicies.TREND_PULLBACK.minScore,67);assert.equal(p.maxRiskPerTradePct,.25);
  assert.deepEqual(old,saved);assert.equal(cooldownMinutes({closeReason:'STOP_LOSS'},p),30);
});
for(const reason of ['TAKE_PROFIT','TRAILING_STOP','PROTECTED_STOP','BREAK_EVEN','STOP_LOSS'])test('engine close callback and restart restore the same '+reason+' cooldown',async t=>{
  const at=Date.UTC(2026,9,14),p=mergePolicy(),saved=structuredClone(p);t.mock.method(Date,'now',()=>at);
  const position=row({id:1,symbol:'TESTUSDT',closeReason:reason,closedAt:new Date(at),policySnapshot:p});
  resetModels({Position:{findAll:async()=>[position]}});
  const e=Object.create(service('engine').prototype),Strategy=service('strategies').StrategyEngine;
  Object.assign(e,{strategies:new Strategy(),exits:{checkpoints:new Map()},events:{add:async()=>{}},config:async()=>({mode:'PAPER',settlementAsset:'USDT',policy:p})});
  await e.positionClosed(position,position.closedAt);
  const expected=at+(reason==='STOP_LOSS'?p.symbolCooldownMinutes:10)*60000;
  assert.equal(e.strategies.context(position.symbol).cooldownUntil,expected);
  e.strategies=new Strategy();await e.restoreCooldowns();
  assert.equal(e.strategies.context(position.symbol).cooldownUntil,expected);assert.deepEqual(p,saved);
});
