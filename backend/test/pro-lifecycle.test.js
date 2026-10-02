const test = require('node:test');
const assert = require('node:assert/strict');
const { resetModels, row, noNetwork } = require('./helpers');
const Engine = require('../src/services/engine');
const scoring = require('../src/services/scoring');
const lifecycle = require('../src/services/opportunity-lifecycle');
const view = require('../src/services/decision-view');
const { mergePolicy } = require('../src/services/policy');
const clone = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const records = [], decisions = [], bot = { mode: 'PAPER', settlementAsset: 'USDT', policy: mergePolicy({ strategyEngineVersion: '3.1', minScore: 70 }) };
  resetModels({ Opportunity: {
    findOne: async query => query.where.opportunityKey ? records.find(item => item.opportunityKey === query.where.opportunityKey) : records.find(item => item.mode === query.where.mode && item.settlementAsset === query.where.settlementAsset && item.symbol === query.where.symbol && item.decisionHistory.activeInstance === query.where[require('sequelize').Op.or][1].logic),
    findOrCreate: async ({ where, defaults }) => { const old = records.find(item => item.opportunityKey === where.opportunityKey); if (old) return [old, false]; const item = row({ ...clone(defaults), id: records.length + 1 }); records.push(item); return [item, true]; },
    findByPk: async id => records.find(item => item.id === id),
  }, Decision: { findOne: async ({ where }) => decisions.filter(item => item.opportunityId === where.opportunityId && (!where.status || item.status === where.status)).at(-1), create: async values => { const item = clone(values); decisions.push(item); return item; } } });
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, { config: async () => bot, policy: () => bot.policy, cycleId: 'cycle-1', strategies: { alphaPending: new Map() }, opportunities: new Map(), universe: new Map(), journalSlots: new Map(), telegram: noNetwork, execution: noNetwork });
  return { engine, records, decisions, bot };
}
function signal(id = 'uuid-stx-3') {
  return scoring.score({ id, symbol: 'STXUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', settlementAsset: 'USDT', strategyEngineVersion: '3.1', timestamp: Date.now(), validUntil: Date.now() + 300000, regime: 'TREND_UP', regimeConfidence: 37.681234, setupQuality: 70, structureQuality: 55, momentumQuality: 50, volumeQuality: 30, volatilitySuitability: 60, expectedRR: 2.2, liquidityQuality: 100, funding: 0, spreadPct: .02, featuresSnapshot: { '5m': { close: 1.6, roc5: .1, volumeRatio: .35 }, '15m': { atr: .02 } }, reasons: ['Setup válido'] });
}
async function flush(engine) { while (engine.observationJobs?.size) await Promise.all([...engine.observationJobs]); }
test('same Pro UUID survives scanner cycles and restart; independent UUID creates a new thesis', async () => {
  const x = fixture(), op = signal(), first = await x.engine.persistOpportunity(op, 'WATCHING');
  const detectedAt = new Date(first.detectedAt).getTime(); op.timestamp += 60000;
  x.engine.cycleId = 'cycle-2'; assert.equal((await x.engine.persistOpportunity(op, 'WATCHING')).id, first.id);
  assert.equal(new Date(first.detectedAt).getTime(), detectedAt);
  first.opportunityKey='pre-upgrade-cycle-key';
  const restarted = Object.assign(Object.create(Engine.prototype), x.engine, { cycleId: 'cycle-3', opportunityWrites: new Map() });
  assert.equal((await restarted.persistOpportunity(signal(), 'WATCHING')).id, first.id);
  assert.notEqual((await restarted.persistOpportunity(signal('new-real-thesis'), 'DETECTED')).id, first.id);
  assert.equal(x.records.length, 2);
  assert.equal(first.opportunityKey,'pre-upgrade-cycle-key');
  assert.match(x.records[1].opportunityKey,/signal:new-real-thesis$/);
});
test('canonical identity and restart dedup never mix PAPER/LIVE or USDT/USDC',async()=>{
 const x=fixture();await x.engine.persistOpportunity(signal(),'WATCHING');
 x.bot.settlementAsset='USDC';const usdc=signal();delete usdc.settlementAsset;await x.engine.persistOpportunity(usdc,'WATCHING');
 x.bot.mode='LIVE';await x.engine.persistOpportunity({...usdc,dbId:undefined},'WATCHING');
 assert.equal(x.records.length,3);assert.deepEqual(x.records.map(r=>[r.mode,r.settlementAsset]),[['PAPER','USDT'],['PAPER','USDC'],['LIVE','USDC']]);
 assert.equal(lifecycle.identity({mode:'PAPER',settlementAsset:'USDC'},{...usdc,strategyEngineVersion:'3'},'old'),'PAPER:USDC:STXUSDT:TREND_PULLBACK:LONG:V3.1:signal:uuid-stx-3');
});
for (const status of ['REJECTED', 'INVALIDATED', 'EXPIRED', 'EXECUTED']) test(`Pro ${status} is immutable, with later evidence retained separately`, async () => {
  const x = fixture(), op = signal(); await x.engine.persistOpportunity(op, 'WATCHING');
  await x.engine.finalizeOpportunity(op, status, {}, status === 'EXECUTED' ? 7 : null, 'Primer motivo');
  const before = clone(x.records[0]);
  await x.engine.persistOpportunity(op, 'DETECTED');
  await x.engine.finalizeOpportunity(op, 'REJECTED_STALE', {}, null, 'Datos stale posteriores'); await flush(x.engine);
  assert.equal(x.records[0].status, status); assert.deepEqual(x.records[0].decisionHistory.terminal, before.decisionHistory.terminal);
  assert.equal(x.records[0].positionId, before.positionId);
  assert.equal(x.records[0].decisionHistory.lifecycle.filter(e => /^OPPORTUNITY_(EXECUTED|REJECTED|INVALIDATED|EXPIRED)$/.test(e.type)).length, 1);
  assert.ok(x.records[0].decisionHistory.lifecycle.some(e => e.type === 'POST_TERMINAL_EVIDENCE' && e.evidence.authoritative === false));
});
test('STX regression: three UUIDs, third below 70 remains active; new cycle cannot create 52/53', async () => {
  const x = fixture();
  for (const id of ['stx-1', 'stx-2']) { const op = signal(id); await x.engine.persistOpportunity(op, 'DETECTED'); await x.engine.finalizeOpportunity(op, 'INVALIDATED', {}, null, 'Confirmación perdida: EMA'); }
  const third = signal(); await x.engine.persistOpportunity(third, 'WATCHING');
  x.engine.strategies.alphaPending.set('STXUSDT:TREND_PULLBACK', { raw: third });
  await x.engine.rejectOpportunity(third, 'REJECTED_LOW_SCORE', 'Score menor que 70.');
  x.engine.cycleId = 'later-cycle'; await x.engine.persistOpportunity(third, 'WATCHING');
  assert.equal(x.records.length, 3); assert.equal(x.records[2].status, 'WATCHING'); assert.equal(x.records[2].decisionHistory.terminal, null);
  const projected = view.detail(x.records[2]); assert.equal(projected.active, true); assert.match(projected.conclusion, /sigue en evaluación/);
  assert.equal(projected.regime.confidence, 37.681234); assert.equal(projected.checklist.find(c => c.key === 'score').state, 'FAIL');
  await x.engine.finalizeOpportunity(third, 'INVALIDATED', {}, null, 'Confirmación perdida: régimen');
  await x.engine.rejectOpportunity(third, 'REJECTED_STALE', 'Stale después del terminal'); await flush(x.engine);
  assert.match(view.detail(x.records[2]).conclusion, /régimen/); assert.equal(x.records[2].status, 'INVALIDATED');
});
test('concurrent terminals preserve the first cause and retain the losing observation as auxiliary evidence',async()=>{
 const x=fixture(),op=signal();await x.engine.persistOpportunity(op,'WATCHING');
 await Promise.all([x.engine.finalizeOpportunity(op,'INVALIDATED',{},null,'Primera causa'),x.engine.finalizeOpportunity(op,'REJECTED_STALE',{},null,'Stale posterior')]);await flush(x.engine);
 assert.equal(x.records[0].status,'INVALIDATED');assert.equal(x.records[0].decisionHistory.terminal.reason,'Primera causa');
 assert.equal(x.records[0].decisionHistory.lifecycle.filter(e=>e.type==='OPPORTUNITY_INVALIDATED').length,1);
 assert.ok(x.records[0].decisionHistory.lifecycle.some(e=>e.type==='POST_TERMINAL_EVIDENCE'&&e.reason==='Stale posterior'));
});
test('a detector reset during execution handoff preserves evidence and waits for the real pipeline result',async()=>{
 const x=fixture(),op=signal();await x.engine.persistOpportunity(op,'READY');x.engine.opportunityHandoffs=new Set([op.id]);
 await x.engine.finalizeOpportunity(op,'INVALIDATED',{},null,'Condición perdida durante apertura',{origin:'DETECTION_RESET'});
 assert.equal(x.records[0].status,'READY');assert.equal(op.lifecycleTerminal,false);assert.ok(x.records[0].decisionHistory.lifecycle.some(e=>e.type==='EXECUTION_HANDOFF_OBSERVATION'));
 require('../src/models').Opportunity.findAll=async()=>x.records;x.records[0].validUntil=new Date(0);
 await x.engine.expireOpportunities(x.bot,Date.now());await x.engine.invalidateOpportunities({mode:'PAPER'},'CONTEXT_CHANGED','Contexto cambió');assert.equal(x.records[0].status,'READY');
 await x.engine.finalizeOpportunity(op,'EXECUTED',{},7,'Apertura confirmada');assert.equal(x.records[0].status,'EXECUTED');assert.equal(x.records[0].positionId,7);
});
test('each immutable score snapshot reproduces its own inputs after revalidation mutates features', () => {
  const a = signal(), frozen = clone(a.scoreSnapshot);
  assert.equal(frozen.options.weights.regime,14);assert.equal(frozen.input.holdingHorizonHours,8);
  a.featuresSnapshot['5m'].close = 1.7; a.momentumQuality = 56; a.regimeConfidence = 38.12;
  const b = scoring.score(a);
  assert.deepEqual(a.scoreSnapshot, frozen); assert.notEqual(b.scoreSnapshot.id, frozen.id);
  for (const snapshot of [frozen, b.scoreSnapshot]) {
    const replay = scoring.score(snapshot.input, { ...snapshot.options, captureSnapshot: false });
    assert.equal(replay.score, snapshot.score); assert.deepEqual(replay.scoreBreakdown, snapshot.breakdown);
  }
});

test('final Pro revalidation scores the new evidence with identical PAPER/LIVE pre-execution logic', () => {
  const x = fixture(), events = [];
  x.engine.observeOpportunity = (op, event) => events.push(clone(event));
  x.engine.learning = { adjustment: () => ({ points: 0, multiplier: 1 }) };
  x.engine.portfolio = { exposure: () => ({ maxCorrelation: 0 }) };
  const original = signal(), earlier = clone(original.scoreSnapshot);
  const updated = { ...original, momentumQuality: 67, featuresSnapshot: { ...original.featuresSnapshot, '5m': { ...original.featuresSnapshot['5m'], close: 1.7 } } };
  const paper = x.engine.rescoreProOpportunity(clone(updated), { ...x.bot, mode: 'PAPER' }, {}, [], 'FINAL_REVALIDATION');
  const live = x.engine.rescoreProOpportunity(clone(updated), { ...x.bot, mode: 'LIVE' }, {}, [], 'FINAL_REVALIDATION');
  assert.deepEqual(paper.scoreSnapshot, live.scoreSnapshot);
  assert.notEqual(paper.scoreSnapshot.id, earlier.id);
  assert.deepEqual(original.scoreSnapshot, earlier);
  assert.equal(events[0].evidence.featureSnapshotId, paper.scoreSnapshot.featureSnapshotId);
  assert.equal(events[1].type, 'SCORE_RECALCULATED');
  assert.equal(events[1].evidence.snapshot.score, paper.score);
  assert.equal(scoring.score(paper.scoreSnapshot.input, { ...paper.scoreSnapshot.options, captureSnapshot: false }).score, paper.score);
});
test('equivalent Pro decisions deduplicate concurrent polling and restart, changed score is retained', async () => {
  const x = fixture(), op = signal(); await x.engine.persistOpportunity(op, 'WATCHING');
  await Promise.all(Array.from({ length: 20 }, () => x.engine.journal(op.symbol, op, 'WATCHING', ['Igual'])));
  assert.equal(x.decisions.length, 1);
  await x.engine.journal(op.symbol, op, 'SCORE_BELOW_THRESHOLD', ['Bajo mínimo']);
  await x.engine.journal(op.symbol, op, 'WATCHING', ['Igual']);
  await x.engine.journal(op.symbol, op, 'SCORE_BELOW_THRESHOLD', ['Bajo mínimo']);
  assert.equal(x.decisions.length, 2);
  x.engine.proDecisionSignatures = new Map(); await x.engine.journal(op.symbol, op, 'WATCHING', ['Igual']); assert.equal(x.decisions.length, 2);
  const b = scoring.score({ ...op, momentumQuality: 65 }); await x.engine.journal(b.symbol, b, 'WATCHING', ['Igual']); assert.equal(x.decisions.length, 3);
});

test('persisted and downstream score observations share one exact snapshot event, changed inputs remain auditable', async () => {
  const x = fixture(), op = signal(); await x.engine.persistOpportunity(op, 'WATCHING');
  x.engine.observeOpportunity(op, require('../src/services/score-snapshot').event(op, new Date().toISOString())); await flush(x.engine);
  await x.engine.persistOpportunity(op, 'WATCHING');
  assert.equal(x.records[0].decisionHistory.lifecycle.filter(e => e.evidence?.snapshotId === op.scoreSnapshot.id).length, 1);
  const updated = scoring.score({ ...op, momentumQuality: 63 });
  x.engine.observeOpportunity(updated, require('../src/services/score-snapshot').event(updated, new Date().toISOString())); await flush(x.engine);
  assert.equal(x.records[0].decisionHistory.lifecycle.filter(e => ['SCORE_CALCULATED', 'SCORE_RECALCULATED'].includes(e.type)).length, 2);
});
test('new score snapshots exclude repeated return arrays; material score history and Decisions stay bounded',async()=>{
 const x=fixture(),raw=signal();raw.featuresSnapshot['5m'].returns=Array.from({length:2000},(_,i)=>({time:i,value:.01}));
 const op=scoring.score(raw);assert.equal(op.score,raw.score);assert.equal(op.scoreSnapshot.input.featuresSnapshot['5m'].returns,undefined);assert.ok(Buffer.byteLength(JSON.stringify(op.scoreSnapshot))<4000);
 await x.engine.persistOpportunity(op,'WATCHING');for(let i=0;i<200;i++)await x.engine.journal(op.symbol,{...op,score:50+i/10},'WATCHING',['Tick']);assert.equal(x.decisions.length,12);
 let history={};for(let i=0;i<200;i++)history=lifecycle.appendLifecycle(history,[{key:'score:'+i,instance:'bounded',type:'SCORE_RECALCULATED',at:new Date(i*30001).toISOString(),evidence:{score:i,snapshot:op.scoreSnapshot}}]);assert.equal(history.lifecycle.length,12);assert.ok(Buffer.byteLength(JSON.stringify(history))<50000);
 history=lifecycle.appendLifecycle(history,[{key:'final',instance:'bounded',type:'SCORE_RECALCULATED',at:new Date().toISOString(),evidence:{score:80,phase:'FINAL_REVALIDATION'}}]);assert.equal(history.lifecycle.length,13);
});
