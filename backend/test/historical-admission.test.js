const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),data=require('../test-support/paper-session-fa4070a.json');
const fees=service('live-fees'),projection=service('opportunity-economics').project;
test('fa4070a: 35 detection snapshots remain economically inadmissible; no earlier recovery is invented',()=>{
 let admissions=0,localProofs=0;const reasons={};
 for(const row of data.pullbacks){
  const before=JSON.stringify(row),result=fees.economicViability(row.op,data.policy,{mode:'PAPER',now:Date.parse(row.at)});
  admissions+=Number(result.accepted);localProofs+=Number(Boolean(row.op.setupEvidence.recoveryProof));
  reasons[result.reason]=(reasons[result.reason]||0)+1;
  assert.equal(result.reason,row.expectedEconomicReason,row.symbol+' '+row.id);
  assert.equal(JSON.stringify(row),before);
 }
 assert.equal(admissions,0);assert.equal(localProofs,1);
 assert.deepEqual(reasons,{ECONOMIC_TARGET_ALREADY_REACHED:4,ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL:26,NET_RISK_REWARD_INSUFFICIENT:5});
 console.log('Historical Pullback: 0/35 admissions before and after; 1 stored local proof; earlier sequence unavailable.');
});
test('fa4070a: 42 Breakout records have 17 stable identities independent of reset flags and UUIDs',()=>{
 const life=service('opportunity-lifecycle'),keys=data.breakout.map(o=>life.episodeKey({mode:'PAPER',settlementAsset:'USDT'},o));
 assert.equal(keys.length,42);assert.equal(new Set(keys).size,17);
 for(const symbol of ['SANDUSDT','OPUSDT','AVAXUSDT','AEROUSDT']){
  const rows=data.breakout.filter(o=>o.symbol===symbol),groups=new Map();
  for(const row of rows){const key=life.episodeKey({mode:'PAPER',settlementAsset:'USDT'},row);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
  assert.ok([...groups.values()].some(g=>g.length>1),symbol);
  for(const group of groups.values())for(const next of group.slice(1))assert.equal(life.permitsNewEpisode(group[0],next),false);
 }
});
test('OP: historical API projection uses final admission 1.820912 and snapshot minimum 1.2, never censored Score or current policy',()=>{
 const p=data.trades.find(t=>t.symbol==='OPUSDT'),op={...p.opportunity,scoreBreakdown:{economics:{netGainLossRatio:0}}};
 const before=JSON.stringify(p),result=projection(op,p);
 assert.ok(Math.abs(result.ratio-1.820912398116575)<1e-12);assert.equal(result.minimum,1.2);
 assert.equal(result.state,'APPROVED');assert.equal(result.source,'POSITION_FINAL_ADMISSION');assert.equal(result.stage,'FINAL_ADMISSION');assert.ok(result.at);
 assert.ok(Math.abs((Number(p.entryPrice)-Number(p.targetPrice))/(Number(p.stopPrice)-Number(p.entryPrice))-3.259909)<.000001);
 assert.ok(Math.abs(Number(p.netPnl)/Number(p.initialRiskUsd)-2.487686)<.000001);
 assert.equal(JSON.stringify(p),before);
});
test('four audited closes retain exact net = gross - fees + funding and initial-risk R',()=>{
 let total=0;for(const p of data.trades){const net=Number(p.grossPnl)-Number(p.fees)+Number(p.funding);assert.ok(Math.abs(net-Number(p.netPnl))<1e-10);
  assert.ok(Math.abs(net/Number(p.initialRiskUsd)-Number(p.realizedR))<1e-8);total+=net;}
 assert.ok(Math.abs(total-107.632683843214)<1e-9);
});
test('historical rejection selects applicable complete economics before terminal, not evidence appended later',()=>{
 const at='2026-10-24T00:00:00Z',economic=(ratio,time)=>({at:Date.parse(time),admissionCriterion:{kind:'NET_GAIN_LOSS',minimum:1.2},netOutcomes:{netGainLossRatio:ratio,estimatedNetTargetGainUsd:ratio*10,estimatedNetStopLossUsd:10}});
 const op={status:'NET_RISK_REWARD_INSUFFICIENT',finalizedAt:at,decisionHistory:{activeInstance:'a',terminal:{at},lifecycle:[
  {instance:'a',type:'REVALIDATION_APPROVED',at:'2026-10-23T23:59:59Z',evidence:{economicViability:economic(1.1,'2026-10-23T23:59:59Z')}},
  {instance:'a',type:'POST_TERMINAL_EVIDENCE',at:'2026-10-24T00:01:00Z',evidence:{economicViability:economic(2,'2026-10-24T00:01:00Z')}}]}};
 const x=projection(op);assert.equal(x.ratio,1.1);assert.equal(x.state,'REJECTED');assert.equal(x.minimum,1.2);
 op.decisionHistory.terminal.rejectionEvidence={reason:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',stage:'ENTRY_ADMISSION',observedAt:at,economics:{at:Date.parse(at),minRiskReward:1.2,rejectionCause:'TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'}};
 op.decisionHistory.policySnapshot={strategyModel:'CAUSAL_STRATEGIES_V1',minRiskReward:1.2};
 assert.equal(projection(op).ratio,null);assert.equal(projection(op).minimum,1.2);assert.equal(projection(op).state,'NOT_CALCULABLE');
 assert.equal(projection({status:'EXECUTED',scoreBreakdown:{economics:{netGainLossRatio:0}}}).ratio,null);
 assert.equal(projection({status:'WATCHING'}).minimum,null);
});
