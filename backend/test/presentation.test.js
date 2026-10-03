const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const { marketCounters } = require('../src/services/market-counters');
const { summary, detail } = require('../src/services/decision-view');
test('market counters count full universe separately from analyzed and watched contracts', () => {
  const engine={universe:{total:600,rows:Array.from({length:600},(_,i)=>({eligible:i<142}))},lastAnalyzedCount:50,watchRows:Array(10).fill({}),lastScan:new Date(),cycleId:'scan'};
  assert.deepEqual(marketCounters(engine,3),{universe:600,eligible:142,analyzed:50,activeWatch:10,opportunitiesInEvaluation:3,lastScan:engine.lastScan,cycleId:'scan'});
  engine.market={streams:new Map()};
  assert.equal(marketCounters(engine).activeWatch,0);
  engine.watchRows=[{symbol:'BTCUSDT'},{symbol:'ETHUSDT'}];
  engine.market.streams.set('BTCUSDT',{});
  assert.equal(marketCounters(engine).activeWatch,1);
});
test('opportunity presentation translates historical reasons and uses a canonical state label', () => {
  const op={id:1,status:'REJECTED_SETUP_NO_LONGER_VALID',strategy:'TREND_PULLBACK',decisionHistory:{terminal:{reason:'Volume pace insuficiente o todavía no fiable.'}}};
  assert.equal(summary(op).statusLabel,'Confirmación perdida');
  const view=detail(op);
  assert.equal(view.conclusion,'No se abrió una posición porque la señal dejó de cumplir sus condiciones de confirmación.');
  assert.equal(view.reasonDetail,'El ritmo de volumen fue insuficiente o todavía no era fiable.');
  assert.equal(summary({...op,status:'EXPIRED'}).statusLabel,'Expirada');
  assert.equal(summary({...op,status:'EXECUTED'}).statusLabel,'Ejecutada');
  for (const state of ['REJECTED_ENGINE_VERSION', 'REJECTED_ENTRY_GUARD', 'REJECTED_ENTRY_NO_FILL', 'REJECTED_PRE_ORDER_RISK', 'REJECTED_EXPOSURE'])
    assert.notEqual(summary({...op,status:state}).statusLabel,'Descartada');
  const timeline=detail({...op,decisionHistory:{...op.decisionHistory,lifecycle:[{type:'MOMENTUM_RECOVERED',at:new Date()}]}}).timeline;
  assert.equal(timeline[0].title,'Recuperación de impulso');
});
test('reason mapper separates and deduplicates confirmation failures for every contract', () => {
  const {reasonItems}=require('../src/services/decision-view');
  assert.deepEqual(reasonItems('Confirmación perdida: Recuperación de impulso no vigente; El ritmo de volumen era insuficiente o todavía no fiable; Recuperación de impulso no vigente.'),
    ['La recuperación del impulso dejó de ser válida.','El ritmo de volumen fue insuficiente o todavía no era fiable.']);
});
test('scanner projects persisted score/confidence, sorts nulls last and preserves actual Active Watch', () => {
  const {projectRows}=require('../src/services/scanner-view');
  const rows=projectRows({rows:['NULL','BBB','AAA','CCC'].map(symbol=>({symbol})),watchlist:[{symbol:'BBB'}]},
    [{symbol:'BBB',watchPriorityScore:65.5,confidence:45.6539281},{symbol:'AAA',watchPriorityScore:65.5,confidence:50},{symbol:'CCC',watchPriorityScore:70,confidence:20}]);
  assert.deepEqual(rows.map(r=>r.symbol),['CCC','AAA','BBB','NULL']);
  assert.equal(rows[2].confidence,45.6539281);assert.equal(rows[2].activeWatch,true);
  assert.equal(rows[3].score,null);assert.equal(rows[3].activeWatch,false);
});

test('opportunity detail exposes stored exchange tick and participation without changing levels',()=>{const op={id:99,status:'DETECTED',symbol:'ZECUSDT',strategy:'TREND_PULLBACK',direction:'LONG',entryReference:1307.94,stopPrice:1290,targetPrice:1340,features:{exchangeFilters:[{filterType:'PRICE_FILTER',tickSize:'0.01'}],'5m':{volumePaceNormalized:.83}}};const result=detail(op);assert.equal(result.tickSize,'0.01');assert.equal(result.participation,.83);assert.equal(result.tradePlan.entry,1307.94);});
