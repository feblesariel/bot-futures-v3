import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

let server, components, helpers, ActiveWatch;
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  components = await server.ssrLoadModule('/src/components/decisions.jsx');
  helpers = await server.ssrLoadModule('/src/decision-help.js');
  ActiveWatch = (await server.ssrLoadModule('/src/components/active-watch.jsx')).default;
});
after(async () => { await server?.close(); });
const row = { id: 1, symbol: 'LINKUSDT', strategy: 'MEAN_REVERSION', strategyName: 'Reversión a la media', direction: 'LONG', status: 'DETECTED', stage: 'CONFIRMANDO', active: true, detectedAt: '2026-10-01T07:30:49Z', score: null, humanReason: 'En evaluación' };
const dashboard = { activeDecisions: { rows: [row], total: 1 }, opportunityCounts: { activeTheses: 1 } };
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
test('Decisiones defaults to active dataset and never requests or mixes historical records', () => {
  assert.equal(helpers.historyRequest('active', 1), null);
  assert.deepEqual(helpers.decisionsDataset(dashboard, 'active', { rows: [{ ...row, id: 2, status: 'EXPIRED' }], total: 1 }).rows, [row]);
  const html = render(components.default, { dashboard, viewPosition() {} });
  assert.match(html, /Seguimiento de oportunidades actualmente evaluadas/);
  assert.match(html, /aria-selected="true"[^>]*>En evaluación/); assert.match(html, /LINKUSDT/);
  assert.doesNotMatch(html, /Oportunidad vencida/);
});
test('zero active opportunities shows a clean empty state', () => {
  const html = render(components.default, { dashboard: { activeDecisions: { rows: [], total: 0 } } });
  assert.match(html, /No hay oportunidades en evaluación\./); assert.doesNotMatch(html, /decision-row|decision-timeline|Score calculado/);
});
test('tabs request only the selected historical filter with backend pagination', () => {
  for (const [filter] of helpers.decisionTabs.filter(([name]) => name !== 'active')) assert.deepEqual(helpers.historyRequest(filter, 2), { url: '/decision-opportunities', params: { status: filter, page: 2, pageSize: 20 } });
  const history = { rows: [{ ...row, status: 'EXPIRED' }], total: 41, pages: 3, page: 2 };
  assert.equal(helpers.decisionsDataset(dashboard, 'expired', history), history);
  assert.equal(helpers.decisionPageAfterRefresh('expired', 2, 1), 2); // Loading must not send page 2 back to page 1.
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
  assert.match(html, /LINKUSDT/); assert.match(html, /CONFIRMANDO/); assert.match(html, /decision-symbol/); assert.match(html, /decision-score/);
  assert.doesNotMatch(html, /policyValues|breakdown|candidateId/);
});
test('detail renders real timeline, checklist, score, threshold and glossary without giant JSON', () => {
  const item = { ...row, score: 61.59, scoreMin: 73, conclusion: 'No se abrió posición: confirmación perdida.', timeline: [{ key: 'start', type: 'CONFIRMATION_STARTED', title: 'Confirmación iniciada', at: row.detectedAt, evidence: { requiredMs: 15000 } }, { key: 'reset', title: 'Confirmación perdida', at: row.detectedAt, reason: 'Recovery RSI perdió su trail', evidence: { failures: [{ code: 'RSI_RECOVERY_LOST', reason: 'Recovery RSI perdió su trail', previousValue: 31.82, currentValue: 28.9, requiredValue: 29.46 }] } }], checklist: [{ key: 'confirmation', label: 'Confirmación temporal', state: 'FAIL', reason: 'Recovery RSI perdió su trail' }, { key: 'risk', label: 'Riesgo autorizado', state: 'NOT_EVALUATED' }], scoreBreakdown: { setup: 7.038 }, policyValues: { minScore: 73, opportunityTtlMinutes: 7, strategy: { confirmationSeconds: 19, confirmationMode: 'PERSISTENCE', oversold: 23 } }, technical: { code: 'REJECTED_SETUP_NO_LONGER_VALID', decisionIds: [55] }, missingEvidence: [] };
  const html = render(components.DecisionDetail, { item, close() {}, viewPosition() {} });
  assert.match(html, /Confirmación perdida/); assert.match(html, /RSI_RECOVERY_LOST/); assert.match(html, /29,46/);
  assert.match(html, /No evaluado \/ sin evidencia persistida/); assert.match(html, /61,59/); assert.match(html, /73 \/ 100/); assert.match(html, /<dd>19<\/dd>/); assert.match(html, /<dd>23<\/dd>/);
  assert.match(html, /role="tooltip"/); assert.match(html, /No es probabilidad de ganar/); assert.match(html, /<summary>Ver desglose del score/);
  assert.match(html, /7,04/); assert.match(html, /REJECTED_SETUP_NO_LONGER_VALID/);
});
test('old details display No disponible and never fill thresholds from current configuration', () => {
  const html = render(components.DecisionDetail, { item: { ...row, score: 61.59, scoreMin: null, conclusion: 'La oportunidad expiró.', timeline: [], checklist: [], scoreBreakdown: {}, policyValues: null, technical: { code: 'EXPIRED', decisionIds: [] }, missingEvidence: ['No disponible la evidencia que no se persistió.'] }, close() {} });
  assert.match(html, /Mínimo de la evaluación: No disponible/); assert.doesNotMatch(html, /70 \/ 100/);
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
  assert.match(css, /@media \(max-width: 1000px\) \{\s*\.decision-columns \{ display: none/);
  assert.match(css, /\.decision-row \{ grid-template-columns: minmax\(0, 1fr\) auto/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.decision-timeline > li \{ grid-template-columns: minmax\(0, 1fr\)/);
});
