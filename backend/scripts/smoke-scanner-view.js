const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scannerView } = require('../src/services/scanner-view');
const { fixture } = require('./fixtures/scanner-view');
const MarketScanner = require('../src/services/scanner');

(async () => {
  const frontend = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/scanner-view.js'), 'utf8');
  const { scannerRows } = await import(`data:text/javascript;base64,${Buffer.from(frontend).toString('base64')}`);
  const { engine, bot, analyzed } = fixture();
  const original = JSON.stringify({ rows: engine.universe.rows, watch: engine.watchRows, analyzed });
  const selected = engine.watchRows.map(row => row.symbol);
  let reads = 0;
  const snapshots = { findAll: async options => {
    reads++;
    assert.deepEqual(options.where, { mode: 'PAPER', settlementAsset: 'USDT', cycleId: engine.cycleId });
    assert.equal(options.raw, true);
    assert.ok(!options.attributes.includes('features'), 'Do not load large feature blobs');
    return analyzed.map(row => ({ ...row, watchPriorityScore: row.watchPriorityScore.toFixed(3) }));
  } };
  const view = await scannerView(engine, bot, snapshots);
  assert.equal(view.analyzed.length, 30);
  await scannerView(engine, bot, snapshots);
  assert.equal(reads, 1, 'Reuse completed-cycle read projection');
  const rows = scannerRows(view);
  assert.equal(rows.filter(row => row.watchStatus === 'ACTIVE_WATCH').length, 8);
  assert.equal(rows.filter(row => row.watchStatus === 'ANALYZED').length, 22);
  assert.equal(rows.filter(row => row.watchStatus === 'ELIGIBLE').length, 10);
  assert.equal(rows.filter(row => row.watchScore !== null).length, 30);
  assert.ok(rows.slice(30).every(row => row.watchScore === null));
  for (const item of analyzed) assert.equal(rows.find(row => row.symbol === item.symbol).watchScore, item.watchPriorityScore);
  assert.equal(rows[7].watchStatus, 'ANALYZED', 'Higher #8 remains outside Active Watch');
  assert.equal(rows[8].watchStatus, 'ACTIVE_WATCH', 'Lower #9 stays by real residence rule');
  for (const order of ['score-desc', 'score-asc']) {
    const sorted = scannerRows(view, order);
    assert.ok(sorted.slice(-10).every(row => row.watchScore === null));
    assert.equal(sorted[0].watchScore, order === 'score-desc' ? 80 : 65.5);
  }
  assert.deepEqual(view.watchlist.map(row => row.symbol), selected);
  assert.equal(JSON.stringify({ rows: engine.universe.rows, watch: engine.watchRows, analyzed }), original);
  assert.deepEqual(new MarketScanner().choose(analyzed, new Map([[engine.universe.rows[8].symbol, 1700000000000]]), 8, 60000, 1700000000000).map(row => row.symbol), selected);

  engine.scanPromise = Promise.resolve();
  const partial = await scannerView(engine, bot, { findAll: async () => analyzed.slice(0, 3) });
  assert.equal(partial.inProgress, true);
  assert.equal(partial.analyzed.length, 3);
  engine.scanPromise = null;
  engine.cycleId = 'fixture-next-cycle';
  const next = await scannerView(engine, bot, { findAll: async () => [
    ...analyzed, // Defensive: old-cycle rows must never leak into presentation.
    { ...analyzed[1], cycleId: engine.cycleId, watchPriorityScore: 0 },
  ] });
  const nextRows = scannerRows(next);
  assert.equal(nextRows[0].watchScore, null, 'Contract leaving analyzed set loses old score');
  assert.equal(nextRows[1].watchScore, 0, 'Zero is a valid score, not missing');
  assert.equal(nextRows.filter(row => row.watchScore !== null).length, 1);
  assert.equal(scannerRows({ ...next, analyzed })[0].watchScore, null, 'UI rejects stale-cycle scores too');
  engine.cycleId = 'fixture-race-cycle';
  const raced = await scannerView(engine, bot, { findAll: async () => {
    engine.cycleId = 'fixture-newer-cycle';
    return [{ ...analyzed[0], cycleId: 'fixture-race-cycle' }];
  } });
  assert.equal(raced.cycleId, 'fixture-newer-cycle');
  assert.deepEqual(raced.analyzed, []);
  engine.cycleId = null;
  assert.deepEqual((await scannerView(engine, bot, { findAll: () => { throw Error('No query without current cycle'); } })).analyzed, []);
  const legacy = scannerRows({ rows: engine.universe.rows, watchlist: view.watchlist });
  assert.equal(legacy.filter(row => row.watchScore !== null).length, 8, 'Compatible with backend before manual restart');
  const live = fixture(); live.bot.mode = 'LIVE'; live.bot.settlementAsset = 'USDC';
  await scannerView(live.engine, live.bot, { findAll: async options => {
    assert.equal(options.where.mode, 'LIVE'); assert.equal(options.where.settlementAsset, 'USDC'); return [];
  } });
  assert.match(fs.readFileSync(path.resolve(__dirname, '../src/server.js'), 'utf8'), /await scannerView\(engine, await engine\.config\(\), db\.MarketSnapshot\)/, 'Production endpoint uses tested projection');
  console.log('PASS scanner observability: 30 scores / 8 ACTIVE WATCH / 22 ANALIZADO / 10 ELEGIBLE; unchanged selection; cycle isolation, partial scan, cache, sorting, zero score, restart compatibility; no DB/Binance access.');
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
