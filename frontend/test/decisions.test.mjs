import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

let server, components, helpers, ActiveWatch, presentation, format;
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  components = await server.ssrLoadModule('/src/components/decisions.jsx');
  helpers = await server.ssrLoadModule('/src/decision-help.js');
  presentation = await server.ssrLoadModule('/src/decision-presentation.js');
  format = await server.ssrLoadModule('/src/format.js');
  ActiveWatch = (await server.ssrLoadModule('/src/components/active-watch.jsx')).default;
});
after(async () => { await server?.close(); });
const row = { id: 1, symbol: 'LINKUSDT', strategy: 'MEAN_REVERSION', strategyName: 'Reversión a la media', direction: 'LONG', status: 'DETECTED', stage: 'CONFIRMANDO', active: true, detectedAt: '2026-10-01T07:30:49Z', score: null, humanReason: 'En evaluación' };
const dashboard = { activeDecisions: { rows: [row], total: 1 }, opportunityCounts: { activeTheses: 1 } };
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
test('Oportunidades defaults to active dataset and never requests or mixes historical records', () => {
  assert.equal(helpers.historyRequest('active', 1), null);
  assert.deepEqual(helpers.decisionsDataset(dashboard, 'active', { rows: [{ ...row, id: 2, status: 'EXPIRED' }], total: 1 }).rows, [row]);
  const html = render(components.default, { dashboard, viewPosition() {} });
  assert.match(html, /Seguimiento de oportunidades detectadas y evaluadas por el motor/);
  assert.match(html, /aria-selected="true"[^>]*>En evaluación/); assert.match(html, /LINKUSDT/);
  assert.doesNotMatch(html, /Oportunidad vencida/);
});
test('only three product tabs exist and historical counts never replace the dashboard active count', () => {
  assert.deepEqual(helpers.decisionTabs, [['active', 'En evaluación'], ['executed', 'Ejecutadas'], ['notExecuted', 'No ejecutadas']]);
  const html = render(components.default, { dashboard });
  assert.equal((html.match(/role="tab"/g) || []).length, 3);
  assert.doesNotMatch(html, />Descartadas|>Expiradas|>Todas|>Decisiones/);
  assert.match(html, />Oportunidades</);
  assert.deepEqual(helpers.decisionTabCounts({ activeDecisions: { total: 0 } }, { active: 99, executed: 7, notExecuted: 23 }), { active: 0, executed: 7, notExecuted: 23 });
  assert.deepEqual(helpers.decisionTabCounts(dashboard, null), { active: 1, executed: null, notExecuted: null });
});
test('canonical opportunity route and legacy redirect preserve bookmark query and hash', async () => {
  const { pages, isOpportunityPath, syncOpportunityRoute } = await server.ssrLoadModule('/src/navigation.js');
  assert.equal(pages.find(([key]) => key === 'decisions')[1], 'Oportunidades');
  for (const pathname of ['/opportunities', '/opportunities/', '/decisions', '/decisions/']) {
    assert.equal(isOpportunityPath(pathname), true);
    const redirects = [], location = { pathname, search: '?symbol=STXUSDT', hash: '#evidence' };
    syncOpportunityRoute('decisions', location, { replaceState: (...args) => redirects.push(args[2]) });
    assert.deepEqual(redirects, pathname === '/opportunities' ? [] : ['/opportunities?symbol=STXUSDT#evidence']);
  }
  assert.equal(isOpportunityPath('/decisions-extra'), false);
});
test('zero active opportunities shows a clean empty state', () => {
  const html = render(components.default, { dashboard: { activeDecisions: { rows: [], total: 0 } } });
  assert.match(html, /No hay oportunidades en evaluación\./); assert.doesNotMatch(html, /decision-row|decision-timeline|Score calculado/);
});
test('tabs request only the selected historical filter with backend pagination', () => {
  for (const [filter] of helpers.decisionTabs.filter(([name]) => name !== 'active')) assert.deepEqual(helpers.historyRequest(filter, 2), { url: '/decision-opportunities', params: { status: filter, page: 2, pageSize: 20 } });
  const history = { rows: [{ ...row, status: 'EXPIRED' }], total: 41, pages: 3, page: 2 };
  assert.equal(helpers.decisionsDataset(dashboard, 'notExecuted', history), history);
  assert.equal(helpers.decisionPageAfterRefresh('notExecuted', 2, 1), 2); // Loading must not send page 2 back to page 1.
  assert.equal(helpers.decisionPageAfterRefresh('active', 2, 1), 1);
});
test('dashboard metric and active tab use the exact same dataset total, including zero', () => {
  for (const total of [0, 1, 3, 30]) {
    const d = { activeDecisions: { rows: Array.from({ length: total }, (_, index) => ({ ...row, id: index })), total } };
    const metric = render(components.EvaluationMetric, { dashboard: d, open() {} });
    assert.match(metric, new RegExp(`<strong>${total}</strong>`)); assert.equal(helpers.decisionsDataset(d).total, total);
  }
});
test('rows present compact facts and preserve full contract identity', () => {
  const html = render(components.DecisionsList, { dataset: dashboard.activeDecisions, open() {} });
  assert.match(html, /LINKUSDT/); assert.match(html, /Confirmando/); assert.match(html, /decision-symbol/); assert.match(html, /decision-score/);
  assert.doesNotMatch(html, /policyValues|breakdown|candidateId/);
});
const terminalDetail = {
  ...row, strategy: 'TREND_PULLBACK', strategyName: 'Pullback de tendencia', strategyEngineVersion: '3.1', direction: 'SHORT', status: 'REJECTED_LOW_SCORE', stage: 'DESCARTADA', active: false,
  detectedAt: '2026-10-01T07:25:44Z', finalizedAt: '2026-10-01T07:34:11Z', score: 57.331928, scoreMin: 70,
  conclusion: 'No se abrió posición: Score menor al mínimo.', regime: {name:'TREND_DOWN', confidence:38.034},
  checklist: ['regime','setup','structure','momentum','volume'].map(key=>({key,state:'PASS',label:key})).concat([{key:'risk',state:'NOT_EVALUATED',label:'Riesgo autorizado'}]),
  timeline: [
    {key:'create',type:'OPPORTUNITY_CREATED',title:'Oportunidad creada',at:'2026-10-01T07:25:44Z'},
    {key:'start',type:'CONFIRMATION_STARTED',title:'Confirmación iniciada',at:'2026-10-01T07:25:44Z',evidence:{mode:'PERSISTENCE',requiredMs:507155,conditionValidSince:1790839544000}},
    {key:'confirm',type:'CONFIRMATION_CONFIRMED',title:'Confirmación conseguida',at:'2026-10-01T07:26:00Z'},
    {key:'score',type:'SCORE_CALCULATED',title:'Score calculado',at:'2026-10-01T07:34:09Z',evidence:{score:57.331928}},
    {key:'revalidation',type:'REVALIDATION_APPROVED',title:'Revalidación aprobada',at:'2026-10-01T07:34:10Z'},
    {key:'terminal',type:'OPPORTUNITY_REJECTED',code:'REJECTED_LOW_SCORE',title:'Descartada por score',reason:'Score menor al mínimo.',at:'2026-10-01T07:34:11Z'},
    {key:'auxiliary',type:'OPPORTUNITY_REJECTED',code:'REJECTED_STALE',title:'Descarte auxiliar por datos stale',reason:'Datos de mercado desactualizados.',at:'2026-10-01T07:34:13Z'}
  ],scoreBreakdown:{setup:7.038},policyValues:{minScore:70,strategy:{confirmationMode:'PERSISTENCE',confirmationSeconds:19}},technical:{code:'REJECTED_LOW_SCORE',reasons:'Score menor al mínimo.',decisionIds:[55]},missingEvidence:[]
};

test('intermediate low score remains active and exact score snapshots are accessible in collapsed technical evidence',()=>{
 const item={...terminalDetail,status:'WATCHING',active:true,stage:'OBSERVANDO',humanReason:'Score insuficiente · continúa en evaluación',conclusion:'El score actual no alcanza el mínimo. La oportunidad sigue en evaluación.',regime:{...terminalDetail.regime,heuristic:true},technical:{code:'WATCHING'},timeline:[{type:'SCORE_RECALCULATED',at:'2026-10-01T07:34:09Z',evidence:{score:57.33,snapshotId:'snapshot-b',snapshot:{id:'snapshot-b',input:{regimeConfidence:38.034123},options:{weights:{regime:14}}}}}]};
 const html=render(components.DecisionDetail,{item,close(){},viewPosition(){}});
 assert.match(html,/sigue en evaluación/);assert.doesNotMatch(html,/score final|Por qué terminó/);assert.match(html,/Calidad: 38,0/);
 assert.match(html,/Snapshot de score: snapshot-b/);assert.match(html,/Inputs y pesos exactos del score/);assert.match(html,/38.034123/);
 assert.doesNotMatch(html,/<details[^>]*open/);
 assert.equal(presentation.decisionMilestones(item)[0].title,'Score recalculado · 57,33');
});

test('table uses canonical date and exact date/contract/side/strategy/stage/score/result order',()=>{
 const html=render(components.DecisionsList,{dataset:dashboard.activeDecisions,open(){}});
 assert.ok(html.includes(format.date(row.detectedAt)));
 const headers=['Fecha / hora','Contrato','Dirección','Estrategia','Estado / etapa','Score','Resultado'];let last=-1;
 for(const header of headers){const index=html.indexOf('<span>'+header+'</span>');assert.ok(index>last,header);last=index;}
 last=-1;for(const name of ['time','symbol','side','strategy','stage','score','result']){const index=html.indexOf('class="decision-'+name+'"');assert.ok(index>last,name);last=index;}
 for(const [value,expected] of [[57.331928,'57,33'],[70,'70,00'],[57.3,'57,30']]){
  const scored=render(components.DecisionsList,{dataset:{rows:[{...row,score:value}]},open(){}});
  assert.ok(scored.includes('<span class="decision-score">'+expected+'<small'));
 }
});

test('human summary leads the detail with real terminal score and normalized precision',()=>{
 const html=render(components.DecisionDetail,{item:terminalDetail,close(){}}),main=html.split('<details class="decision-technical">')[0];
 assert.match(main,/No se abrió una posición porque el score final fue 57,33, inferior al mínimo requerido de 70/);
 assert.match(main,/SHORT/);assert.match(main,/V3 Pro/);assert.match(main,/Tendencia bajista/);assert.match(main,/57,33 \/ 100/);assert.match(main,/Mínimo requerido: 70,00/);assert.match(main,/38,0 \/ 100/);assert.match(main,/8 min 27 s/);
 assert.match(main,/Por qué terminó[\s\S]*57,33 \/ 70,00 requerido/);assert.match(main,/Tendencia bajista compatible/);assert.match(main,/Estructura válida/);
 assert.match(main,/<span[^>]*>Duración<\/span>/);assert.doesNotMatch(main,/Duración de evaluación|Fecha \/ hora:/);
 assert.ok(main.includes('<p class="decision-date"><time dateTime="'+terminalDetail.detectedAt+'">'+format.date(terminalDetail.detectedAt)));
 assert.match(main,/Score calculado · 57,33/);
 assert.doesNotMatch(main.replace(/<[^>]+>/g,''),/PERSISTENCE|507[.,]155|38[.,]034|57[.,]331928|Riesgo autorizado|NOT_EVALUATED/);
 assert.match(html,/<details class="decision-score-composition"><summary>Ver composición del score/);assert.match(html,/<details class="decision-technical"><summary>Información técnica/);assert.doesNotMatch(html,/<details[^>]*open/);
 assert.match(html,/7,04/);assert.match(html,/role="tooltip"/);
});

test('timeline shows milestones and one authoritative terminal while all raw evidence remains accessible',()=>{
 const before=structuredClone(terminalDetail);const milestones=presentation.decisionMilestones(terminalDetail);
 assert.deepEqual(milestones.map(e=>e.key),['create','confirm','score','revalidation','terminal']);
 const html=render(components.DecisionDetail,{item:terminalDetail,close(){}}),main=html.split('<details class="decision-technical">')[0];
 assert.doesNotMatch(main,/Descarte auxiliar por datos stale|Datos de mercado desactualizados|Confirmación iniciada/);
 assert.match(html,/Descarte auxiliar por datos stale/);assert.match(html,/REJECTED_STALE/);assert.match(html,/Persistencia requerida \(ms\)/);assert.match(html,/PERSISTENCE/);assert.match(html,/Condición válida desde \(ms\)/);assert.match(html,/Confianza exacta[\s\S]*38\.034/);
 assert.deepEqual(terminalDetail,before);
});

test('milestones coalesce repeated approvals but retain confirmation resets and later recovery',()=>{
 const item={...terminalDetail,timeline:[
  {key:'reset1',type:'CONFIRMATION_RESET',at:'2026-10-01T07:25:50Z'},
  {key:'reset2',type:'CONFIRMATION_RESET',at:'2026-10-01T07:25:51Z'},
  {key:'confirmed',type:'CONFIRMATION_CONFIRMED',at:'2026-10-01T07:26:00Z'},
  {key:'revalidation1',type:'REVALIDATION_APPROVED',at:'2026-10-01T07:26:01Z'},
  {key:'revalidation2',type:'REVALIDATION_APPROVED',at:'2026-10-01T07:34:10Z'},terminalDetail.timeline[5]
 ]};
 assert.deepEqual(presentation.decisionMilestones(item).map(e=>e.key),['reset2','confirmed','revalidation2','terminal']);
 assert.equal(item.timeline.length,6);
});

test('unknown auxiliary rejection cannot replace the result published by the API',()=>{
 const item={...terminalDetail,timeline:[terminalDetail.timeline.at(-1)]};
 assert.equal(presentation.primaryTerminal(item).key,'published-result');assert.equal(presentation.decisionMilestones(item).at(-1).code,'REJECTED_LOW_SCORE');
 assert.equal(presentation.decisionCause(item),'Score insuficiente');
});

test('a repeated result after finalizedAt remains auxiliary even when its code matches',()=>{
 const primary=terminalDetail.timeline[5],later={...primary,key:'late-copy',at:'2026-10-01T07:34:15Z'};
 const item={...terminalDetail,timeline:[...terminalDetail.timeline,later]};
 assert.equal(presentation.primaryTerminal(item).key,'terminal');
 assert.equal(presentation.decisionMilestones(item).at(-1).key,'terminal');
 assert.equal(item.timeline.at(-1).key,'late-copy');
});

for(const [strategy,checks,expected] of [
 ['TREND_PULLBACK',['setup','structure','momentum','volume'],['Precio en zona válida de pullback','Estructura válida','Momentum de recuperación','Volumen compatible']],
 ['MEAN_REVERSION',['regime','recovery'],['Mercado lateral','Recuperación RSI confirmada']],
 ['BREAKOUT',['setup','recovery','volume'],['Rango / compresión válidos','Ruptura vigente','Volumen compatible']]
])test(strategy+' evaluation reasons only translate persisted PASS checks',()=>{
 const item={...terminalDetail,strategy,regime:{name:'RANGE'},timeline:[],checklist:checks.map(key=>({key,state:'PASS'}))};
 assert.deepEqual(presentation.evaluationReasons(item).map(r=>r.label),expected);
 assert.deepEqual(presentation.evaluationReasons({...item,checklist:[],score:99}),[]);
});

test('pending score and absent checks have no fabricated indicators or breakdown',()=>{
 const html=render(components.DecisionDetail,{item:{...row,timeline:[],checklist:[],policyValues:null,technical:{},score:null},close(){}});
 assert.match(html,/En evaluación/);assert.doesNotMatch(html,/progress|Ver composición del score|Por qué se evaluó|Por qué terminó/);
});

test('execution uncertainty preserves the reported conclusion without asserting that no position opened',()=>{
 const item={...terminalDetail,status:'REJECTED_EXECUTION',technical:{code:'ORDER_UNCERTAIN'},conclusion:'El motor registró una incidencia de ejecución. Resultado de la orden pendiente.'};
 assert.equal(presentation.decisionConclusion(item),item.conclusion);assert.doesNotMatch(presentation.decisionConclusion(item),/No se abrió/);
});

test('old details display No disponible and never fill thresholds from current configuration', () => {
  const html = render(components.DecisionDetail, { item: { ...row, score: 61.59, scoreMin: null, conclusion: 'La oportunidad expiró.', timeline: [], checklist: [], scoreBreakdown: {}, policyValues: null, technical: { code: 'EXPIRED', decisionIds: [] }, missingEvidence: ['No disponible la evidencia que no se persistió.'] }, close() {} });
  assert.match(html, /Ver composición del score/); assert.doesNotMatch(html, /Mínimo requerido:|70 \/ 100/); assert.match(html,/No disponible la evidencia que no se persistió/);
});
test('parameter help covers all requested decision concepts accessibly', () => {
  for (const name of ['score', 'regime', 'confidence', 'setup', 'momentum', 'volume', 'liquidity', 'volatility', 'rewardRisk', 'spread', 'funding', 'correlation', 'historicalAdjustment', 'risk', 'capital', 'cooldown', 'confirmation', 'revalidation']) {
    const html = render(components.ParameterHelp, { name }); assert.match(html, /tabindex="0"/); assert.match(html, /aria-label=/); assert.match(html, /role="tooltip"/);
  }
});
test('one shared Active Watch renders ten compact chips in original order', async () => {
  const items = ['BTC', 'ETH', 'SOL', 'XRP', 'LINK', 'PAXG', 'AAVE', 'BNB', 'HYPE', 'MON'].map((base, index) => ({ symbol: base + 'USDT', watchPriorityScore: 58 + index / 10 }));
  const html = render(ActiveWatch, { items, settlementAsset: 'USDT' });
  assert.equal((html.match(/class="active-watch-chip"/g) || []).length, 10); assert.match(html, /<span>BTC<\/span>/); assert.match(html, /BTCUSDT · Watch Score/);
  let position = -1; for (const item of items) { const next = html.indexOf(`<span>${item.symbol.slice(0, -4)}</span>`); assert.ok(next > position); position = next; }
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.equal((app.match(/<ActiveWatch /g) || []).length, 1);
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.active-watch \{[^}]*flex-wrap: nowrap/); assert.match(css, /\.active-watch-chip \{[^}]*white-space: nowrap/);
});
test('mobile layout uses readable cards and a single-column timeline', async () => {
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 1200px\) \{\s*\.decision-columns \{ display: none/);
  assert.match(css, /\.decision-row \{ grid-template-columns: minmax\(0, 1fr\) auto/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.decision-timeline > li \{ grid-template-columns: minmax\(0, 1fr\)/);
});
