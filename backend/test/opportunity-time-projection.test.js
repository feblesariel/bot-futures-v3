const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const {aggregate,projection}=service('opportunity-funnel'),view=service('decision-view'),{lifecycleEvents}=service('opportunity-time');
const second='2026-10-23T10:14:38',stamp=ms=>second+'.'+String(ms).padStart(3,'0')+'Z';
function episode(){return {id:263,status:'ECONOMIC_EXIT_PLAN_INVALID',finalizedAt:stamp(0),decisionHistory:{activeInstance:'pha',terminal:{at:stamp(565),code:'ECONOMIC_EXIT_PLAN_INVALID'},lifecycle:[
 {instance:'pha',key:'created',type:'OPPORTUNITY_CREATED',at:stamp(100)},
 {instance:'pha',key:'confirmed',type:'CONFIRMATION_CONFIRMED',at:stamp(400),checks:['confirmation']},
 {instance:'pha',key:'terminal',type:'OPPORTUNITY_REJECTED',code:'ECONOMIC_EXIT_PLAN_INVALID',at:stamp(565)},
 {instance:'pha',key:'after',type:'RISK_APPROVED',at:stamp(600),checks:['risk']},
 ]}};}
function compact(r){return {id:r.id,status:r.status,finalizedAt:r.finalizedAt,activeInstance:r.decisionHistory.activeInstance,terminalEvidence:JSON.stringify(r.decisionHistory.terminal),
 compactLifecycle:JSON.stringify(r.decisionHistory.lifecycle.map((e,i)=>({type:e.type,at:e.at,code:e.code,key:e.key,instance:e.instance,ordinal:i+1,authoritative:e.evidence?.authoritative??null})).reverse())};}
test('fractional confirmation and close in the same DATETIME(0) second are counted; later evidence is excluded',()=>{
 const r=episode(),before=structuredClone(r),f=aggregate([r]);assert.equal(f.stages.confirmed,1);assert.equal(f.stages.riskPass,0);
 const checklist=view.detail(r).checklist;assert.equal(checklist.find(x=>x.key==='confirmation').state,'PASS');assert.equal(checklist.find(x=>x.key==='risk').state,'NOT_EVALUATED');
 assert.deepEqual(r,before,'historical reads never rewrite evidence');assert.deepEqual(aggregate([compact(r)]),f);
});
test('terminal event supplies an exact boundary when legacy terminal metadata is absent',()=>{
 const r=episode();delete r.decisionHistory.terminal;
 assert.equal(aggregate([r]).stages.confirmed,1);assert.equal(aggregate([r]).stages.riskPass,0);
});
test('no exact terminal evidence: conservative legacy bound never admits the rest of the same second',()=>{
 const r=episode();delete r.decisionHistory.terminal;r.decisionHistory.lifecycle=r.decisionHistory.lifecycle.filter(e=>e.type!=='OPPORTUNITY_REJECTED');
 assert.equal(aggregate([r]).stages.confirmed,0);assert.equal(aggregate([r]).stages.riskPass,0);
});
test('seconds-only timestamps and exact terminal ordering retain prior evidence but exclude later ties',()=>{
 const r=episode();r.decisionHistory.terminal.at=stamp(0);
 r.decisionHistory.lifecycle.forEach(e=>e.at=stamp(0));
 assert.equal(aggregate([r]).stages.confirmed,1);assert.equal(aggregate([r]).stages.riskPass,0);
 assert.deepEqual(aggregate([compact(r)]),aggregate([r]),'SQL aggregation order cannot change the real lifecycle order');
});
test('another episode in the same second, duplicates, non-authoritative evidence and resets after close cannot pollute the funnel',()=>{
 const r=episode();r.decisionHistory.lifecycle.splice(2,0,
  {...r.decisionHistory.lifecycle[1]},
  {instance:'other',type:'SCORE_APPROVED',at:stamp(500),checks:['score']},
  {instance:'pha',type:'EXECUTION_APPROVED',at:stamp(500),evidence:{authoritative:false}},
  {instance:'pha',type:'POST_TERMINAL_EVIDENCE',at:stamp(500)},
 );r.decisionHistory.lifecycle.push({instance:'pha',type:'CONFIRMATION_RESET',at:stamp(700),evidence:{failures:[{code:'MOMENTUM_LOST'}]}});
 const f=aggregate([r]);assert.equal(f.stages.confirmed,1);assert.equal(f.stages.scorePass,0);assert.equal(f.stages.executionPass,0);assert.equal(f.affectedByCause.momentum,undefined);
 assert.equal(lifecycleEvents(r,r.decisionHistory.lifecycle).filter(e=>e.type==='CONFIRMATION_CONFIRMED').length,1);
 assert.equal(view.detail(r).checklist.find(x=>x.key==='confirmation').state,'PASS');
});
test('two independent opportunities inside the same SQL second each contribute exactly once',()=>{
 const a=episode(),b=structuredClone(a);b.id=299;b.decisionHistory.activeInstance='dos';b.decisionHistory.lifecycle.forEach(e=>e.instance='dos');
 const f=aggregate([a,b]);assert.equal(f.stages.detected,2);assert.equal(f.stages.confirmed,2);assert.equal(f.terminal,2);
});
test('events at the exact closing millisecond use original lifecycle order, including compact SQL rows returned unordered',()=>{
 const r=episode();r.decisionHistory.lifecycle.splice(2,0,{instance:'pha',key:'score',type:'SCORE_APPROVED',at:stamp(565)});
 r.decisionHistory.lifecycle.push({instance:'pha',key:'late-tie',type:'EXECUTION_APPROVED',at:stamp(565)});
 const f=aggregate([r]);assert.equal(f.stages.scorePass,1);assert.equal(f.stages.executionPass,0);assert.deepEqual(aggregate([compact(r)]),f);
});
test('539 existing confirmations, including 248 after a truncated scalar close, remain 539 without fabricated milestones',()=>{
 const rows=Array.from({length:539},(_,i)=>{const r=episode();r.id=i+1;if(i>=248)r.finalizedAt=stamp(900);return r;});
 assert.equal(rows.filter(r=>new Date(r.decisionHistory.lifecycle[1].at)<=new Date(r.finalizedAt)).length,291);
 const f=aggregate(rows);assert.equal(f.stages.confirmed,539);assert.equal(f.stages.riskPass,0);
 assert.deepEqual(aggregate(rows.map(compact)),f);
});
test('compact SQL carries instance, ordinal and terminal timestamp, without feature snapshots',()=>{
 const sql=projection(x=>x);assert.ok(sql.some(x=>Array.isArray(x)&&x[1]==='activeInstance'));
 const events=sql.find(x=>Array.isArray(x)&&x[1]==='compactLifecycle')[0];assert.match(events,/eventInstance/);assert.match(events,/'ordinal'/);
 assert.ok(sql.every(x=>typeof x==='string'||!x[0].includes('features')));
});
test('delayed observer persists a pre-close milestone and discards genuinely post-close evidence in the same second',async()=>{
 const record=row(episode()),engine=Object.create(service('engine').prototype);let updates=0;
 resetModels({Opportunity:{findByPk:async()=>record}});
 engine.updateOpportunityRecord=async(_r,transform)=>{const patch=transform(record);if(patch){updates++;Object.assign(record,patch);}return record;};
 const op={id:'pha',dbId:263,strategy:'BREAKOUT'};
 engine.observeOpportunity(op,{key:'delayed',type:'SCORE_APPROVED',at:stamp(550),checks:['score']});
 await Promise.all([...engine.observationJobs]);assert.equal(updates,1);assert.equal(aggregate([record]).stages.scorePass,1);
 engine.observeOpportunity(op,{key:'really-after',type:'RISK_APPROVED',at:stamp(700),checks:['risk']});
 await Promise.all([...engine.observationJobs]);assert.equal(updates,1);
 engine.observeOpportunity(op,{key:'second-valid',type:'SCORE_APPROVED',at:stamp(500)});
 await Promise.all([...engine.observationJobs]);assert.equal(updates,2,'same owner, distinct valid event remains eligible');
 engine.observeOpportunity({...op,id:'another'},{key:'foreign',type:'RISK_APPROVED',at:stamp(500)});
 await Promise.all([...engine.observationJobs]);assert.equal(updates,2);assert.equal(aggregate([record]).stages.riskPass,0);
 engine.observeOpportunity(op,{key:'diagnostic',type:'EXECUTION_APPROVED',at:stamp(550),evidence:{authoritative:false}});
 await Promise.all([...engine.observationJobs]);assert.equal(updates,3,'diagnostic audit remains stored without proving an admission milestone');
 assert.equal(aggregate([record]).stages.executionPass,0);
});
