const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/models');
const { stopCloseReason } = require('../src/services/exit');
const { metrics } = require('../src/services/research');
const { Op } = require('sequelize');
const n = v => Number(v || 0);
(async () => {
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, attributes: ['mode', 'state', 'settlementAsset', 'policy', 'paperBalance', 'paperInitialEquity'] });
  const rows = await db.Position.findAll({ where: { mode: 'PAPER' }, order: [['openedAt', 'ASC']] });
  const dataset = rows.map(p => {
    const op = p.thesis?.opportunity || {}, f = op.featuresSnapshot || op.features || {}, plan = p.thesis?.allocation || {};
    return { id: p.id, symbol: p.symbol, settlementAsset: p.settlementAsset, strategy: p.strategy, direction: p.side, status: p.status, regime: op.regime, regimeConfidence: op.regimeConfidence, score: op.score, scoreBreakdown: op.scoreBreakdown, entry: n(p.entryPrice), stop: n(p.stopPrice), currentStop: n(p.currentStop), target: n(p.targetPrice), risk: n(p.initialRiskUsd), leverage: p.leverage, openedAt: p.openedAt, closedAt: p.closedAt, durationSeconds: p.closedAt ? (new Date(p.closedAt) - new Date(p.openedAt)) / 1000 : null, mfe: n(p.mfe), mae: n(p.mae), mfeR: n(p.initialRiskUsd) ? n(p.mfe) / n(p.initialRiskUsd) : null, maeR: n(p.initialRiskUsd) ? n(p.mae) / n(p.initialRiskUsd) : null, recordedCloseReason: p.closeReason, effectiveCloseReason: p.closeReason === 'STOP_LOSS' ? stopCloseReason(p) : p.closeReason, grossPnl: n(p.grossPnl), fees: n(p.fees), funding: n(p.funding), netPnl: n(p.netPnl), r: n(p.realizedR), reasons: op.reasons, allocation: plan, features: { '5m': { rsi: f['5m']?.rsi, roc5: f['5m']?.roc5, close: f['5m']?.close, ema20: f['5m']?.ema20, atr: f['5m']?.atr, atrPct: f['5m']?.atrPct, volumeRatio: f['5m']?.volumeRatio }, '15m': { rsi: f['15m']?.rsi, close: f['15m']?.close, ema20: f['15m']?.ema20, ema50: f['15m']?.ema50, atr: f['15m']?.atr, distanceEmaAtr: n(f['15m']?.atr) ? Math.abs(n(f['15m']?.close) - n(f['15m']?.ema20)) / n(f['15m']?.atr) : null, higherLow: f['15m']?.higherLow, lowerHigh: f['15m']?.lowerHigh }, '1h': f['1h'] ? { ema20Slope: f['1h'].ema20Slope, ema20: f['1h'].ema20, ema50: f['1h'].ema50 } : {}, '4h': f['4h'] ? { ema20Slope: f['4h'].ema20Slope, ema20: f['4h'].ema20, ema50: f['4h'].ema50 } : {} }, strategyPolicy: p.policySnapshot?.strategyPolicies?.[p.strategy], exitState: p.exitState };
  });
  const closed = dataset.filter(p => p.status === 'CLOSED');
  const groups = {};
  for (const field of ['strategy', 'direction', 'regime', 'symbol']) {
    groups[field] = [...new Set(closed.map(p => p[field] || 'UNKNOWN'))].map(key => ({ key, ...metrics(closed.filter(p => (p[field] || 'UNKNOWN') === key).map(p => ({ ...p, side: p.direction, exitAt: new Date(p.closedAt).getTime() })), Number(bot.paperInitialEquity || 0)) }));
  }
  const traces = [];
  for (const status of ['EXECUTED', 'REJECTED_LOW_SCORE', 'REJECTED_CORRELATION', 'REJECTED_EXPOSURE', 'NO_SETUP']) {
    const row = await db.Decision.findOne({ where: { status }, order: [['createdAt', 'DESC']] });
    if (!row) { traces.push({ status, available: false, reason: 'No existe un ejemplo guardado de este outcome.' }); continue; }
    const market = row.cycleId ? await db.MarketSnapshot.findOne({ where: { cycleId: row.cycleId, symbol: row.symbol } }) : null;
    traces.push({ id: row.id, status, symbol: row.symbol, strategy: row.strategy, direction: row.direction, regime: row.regime, score: row.score, reasons: row.reasons, scoreBreakdown: row.scoreBreakdown, portfolio: row.portfolio, proposal: row.proposal, positionId: row.positionId, opportunityId: row.opportunityId, createdAt: row.createdAt, watchPriority: market?.watchPriorityScore, watchBreakdown: market?.watchPriorityBreakdown, selector: market?.selector });
  }
  const [totals] = await db.sequelize.query('SELECT status, COUNT(*) AS count FROM Decisions GROUP BY status');
  const result = { generatedAt: new Date().toISOString(), database: db.sequelize.config.database, mode: bot.mode, settlementAsset: bot.settlementAsset, currentPolicy: bot.policy, accountBalance: n(bot.paperBalance), initialEquity: n(bot.paperInitialEquity), dataset, groups, traces, decisionCounts: totals, evidence: closed.length < 30 ? 'INSUFFICIENT DATA' : closed.length < 100 ? 'WEAK' : 'MODERATE', notes: ['MFE/MAE se conservan según las muestras de precio observadas por el motor.', 'No se modificó configuración productiva ni se enviaron órdenes.', 'Los motivos efectivos se derivan del historial de actualizaciones del stop; el motivo original se conserva.'] };
  const dir = path.resolve(__dirname, '../../reports'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'current-paper-analysis.json'), JSON.stringify(result, null, 2));
  const cols = ['id', 'symbol', 'strategy', 'direction', 'regime', 'regimeConfidence', 'score', 'entry', 'stop', 'target', 'risk', 'leverage', 'durationSeconds', 'mfe', 'mae', 'effectiveCloseReason', 'grossPnl', 'fees', 'funding', 'netPnl', 'r'];
  fs.writeFileSync(path.join(dir, 'current-paper-trades.csv'), [cols.join(','), ...dataset.map(p => cols.map(k => JSON.stringify(p[k] ?? '')).join(','))].join('\n'));
  console.log(JSON.stringify({ trades: dataset.length, closed: closed.length, groups, recent: dataset.map(p => ({ id: p.id, symbol: p.symbol, strategy: p.strategy, direction: p.direction, net: p.netPnl, mfeR: p.mfeR, reason: p.effectiveCloseReason })), traces: traces.map(t => ({ status: t.status, available: t.available !== false, symbol: t.symbol, decisionId: t.id })), evidence: result.evidence, report: 'reports/current-paper-analysis.json' }, null, 2));
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => db.sequelize.close());
