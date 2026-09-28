// Standalone in-memory HTTP fixture. Never imports server.js, models or config.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const express = require('express');
const { scannerView } = require('../src/services/scanner-view');
const { fixture } = require('./fixtures/scanner-view');
const { loadBrowserTooling, browserLaunchOptions } = require('../../scripts/qa-helpers');

(async () => {
  const { chromium } = loadBrowserTooling();
  const { engine, bot, analyzed } = fixture();
  let view = await scannerView(engine, bot, { findAll: async () => analyzed });
  const root = path.resolve(__dirname, '../..'), dist = path.join(root, 'frontend/dist');
  assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'Run npm run build first');
  const dir = path.join(root, 'reports/visual', `scanner-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const policy = { allocatedCapital: 1000, maxOpenPositions: 3, maxTotalOpenRiskPct: 1.5 };
  const configuration = { ...bot, state: 'RUNNING', onboardingCompleted: true, policy, revision: 1 };
  const dashboard = {
    ...configuration, systemHealth: 'HEALTHY', market: { state: 'CONNECTED' },
    capital: { accountEquity: 1000, freeCapital: 1000, openRisk: 0, netPnl: 0, unrealizedPnl: 0, state: 'NORMAL' },
    portfolio: {}, scan: { total: 40, eligible: 40, watchlist: view.watchlist },
    positions: [], opportunities: [], performance: {}, recentEvents: [], connections: {},
  };
  const app = express();
  let forbidden = 0;
  app.post('/api/login', (_req, res) => res.json({ token: 'fixture-only-not-a-real-session' }));
  app.get('/api/config', (_req, res) => res.json(configuration));
  app.get('/api/dashboard', (_req, res) => res.json(dashboard));
  app.get('/api/scanner', (_req, res) => res.json(view));
  app.use('/api', (_req, res) => { forbidden++; res.status(405).json({ message: 'Only fixture reads allowed' }); });
  app.use(express.static(dist));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch(browserLaunchOptions());
    const page = await browser.newPage(), errors = [], checks = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.getByLabel('Usuario o email').fill('qa@example.invalid');
    await page.getByLabel('Contraseña', { exact: true }).fill('fixture-only');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await page.getByRole('heading', { name: 'Centro de mando', level: 1, exact: true }).waitFor();
    const markets = () => page.locator('.sidebar nav').getByRole('button', { name: 'Mercados', exact: true });
    await markets().click();
    await page.getByText('30 con Watch Score · 8 en Active Watch').waitFor();
    const cells = symbol => page.locator('tbody tr').filter({ has: page.locator('b', { hasText: new RegExp(`^${symbol}$`) }) }).locator('td');
    const checkRows = async (expected, counts) => {
      for (const row of await page.locator('tbody tr').all()) {
        const rowCells = row.locator('td'), symbol = await rowCells.nth(0).innerText();
        const item = expected.find(candidate => candidate.symbol === symbol.trim());
        assert.ok(item, 'No unexpected contract');
        const watched = view.watchlist.some(candidate => candidate.symbol === item.symbol);
        const score = view.analyzed.find(candidate => candidate.symbol === item.symbol)?.watchPriorityScore;
        const label = (await rowCells.nth(8).textContent()).trim();
        assert.equal(label, watched ? 'Active Watch' : score != null ? 'Analizado' : 'Elegible');
        assert.equal(await rowCells.nth(7).innerText(), score == null ? '—' : new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(Number(score)));
        counts[label]++;
      }
    };
    const totals = { 'Active Watch': 0, Analizado: 0, Elegible: 0 };
    await checkRows(engine.universe.rows, totals);
    await page.getByRole('button', { name: 'Siguiente', exact: true }).click();
    await checkRows(engine.universe.rows, totals);
    assert.deepEqual(totals, { 'Active Watch': 8, Analizado: 22, Elegible: 10 });
    await page.getByRole('button', { name: 'Anterior', exact: true }).click();
    assert.equal((await cells(engine.universe.rows[7].symbol).nth(8).textContent()).trim(), 'Analizado');
    assert.equal((await cells(engine.universe.rows[8].symbol).nth(8).textContent()).trim(), 'Active Watch');
    await page.getByLabel('Orden de la tabla').selectOption('score-asc');
    assert.match(await page.locator('tbody tr').first().innerText(), /CONTRACT30USDT/);
    await page.getByLabel('Orden de la tabla').selectOption('score-desc');
    assert.match(await page.locator('tbody tr').first().innerText(), /CONTRACT01USDT/);
    for (const [width, height] of [[1920,1080], [1440,900], [900,1200], [390,844]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      const dimensions = await page.evaluate(() => ({
        viewport: innerWidth, pageWidth: document.documentElement.scrollWidth,
        tableOverflow: [...document.querySelectorAll('.table-wrap')].filter(item => item.scrollWidth > item.clientWidth + 1).length,
        badgeMaxHeight: Math.max(...[...document.querySelectorAll('tbody .badge')].map(item => item.getBoundingClientRect().height)),
        clippedScores: [...document.querySelectorAll('tbody tr')].some(row => { const cell = row.children[7]; return cell.scrollWidth > cell.clientWidth + 1; }),
      }));
      assert.ok(dimensions.pageWidth <= width + 1, `No page overflow at ${width}`);
      assert.equal(dimensions.tableOverflow, 0, `No table overflow at ${width}`);
      assert.equal(dimensions.clippedScores, false, `Scores not clipped at ${width}`);
      assert.ok(dimensions.badgeMaxHeight <= 24, 'Compact badges');
      await page.screenshot({ path: path.join(dir, `${width}x${height}.png`) });
      await page.evaluate(() => window.scrollTo(0, document.querySelector('.table-wrap').getBoundingClientRect().top + window.scrollY - 16));
      await page.screenshot({ path: path.join(dir, `${width}x${height}-table.png`) });
      checks.push({ width, height, ...dimensions });
    }
    // Refresh the read-only fixture with a different current analysis set.
    // Real membership remains unchanged; old scores must disappear in the UI.
    view = { ...view, cycleId: 'fixture-new-cycle', analyzed: [{ ...view.analyzed[1], cycleId: 'fixture-new-cycle' }] };
    await page.getByRole('button', { name: 'Centro de mando', exact: true }).click();
    await markets().click();
    await page.getByText('1 con Watch Score · 8 en Active Watch').waitFor();
    assert.equal(await cells(engine.universe.rows[0].symbol).nth(7).innerText(), '—');
    assert.equal((await cells(engine.universe.rows[0].symbol).nth(8).textContent()).trim(), 'Active Watch');
    assert.deepEqual(errors, []);
    assert.equal(forbidden, 0, 'No engine/config/trading actions invoked');
    console.log(JSON.stringify({ result: 'PASS', source: 'ISOLATED_HTTP_FIXTURE_NO_DATABASE_OR_BINANCE', totals, checks, realBackendRequests: 0, financialActions: 0, renderErrors: errors, screenshots: path.relative(root, dir) }, null, 2));
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
