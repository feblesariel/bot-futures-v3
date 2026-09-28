const assert = require('node:assert/strict');
const db = require('../src/models');
const Execution = require('../src/services/execution');
const Engine = require('../src/services/engine');
const { PortfolioRiskEngine } = require('../src/services/portfolio');
const { mergePolicy } = require('../src/services/policy');
const { quantize } = require('../src/services/binance');

(async () => {
  if (!String(db.sequelize.config.database).startsWith('v3_finance_smoke_')) throw Error('Disposable database required.');
  // No BinanceService instance: ALL exchange operations below are memory-only.
  let amount = 0, nextId = 1;
  const remoteOrders = new Map(), calls = [], fills = [];
  const exchange = { marginAsset: 'USDC', tick: '.01', step: '.01', filters: [{ filterType: 'PRICE_FILTER', tickSize: '.01' }, { filterType: 'MARKET_LOT_SIZE', stepSize: '.01', minQty: '.01', maxQty: '10000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] };
  const fake = {
    assertTrading: async () => {}, configure: async () => calls.push('MOCK_CONFIGURE'), validate: async () => {},
    account: async () => ({ assets: [{ asset: 'USDC', walletBalance: 10000, availableBalance: 8700, marginBalance: 10000 }] }),
    positions: async () => amount ? [{ symbol: 'FIXTUREUSDC', positionAmt: amount, entryPrice: 100.1, markPrice: 102, unRealizedProfit: (102 - 100.1) * amount, positionSide: 'BOTH', leverage: 1, marginType: 'isolated', notional: amount * 102, positionInitialMargin: amount * 100.1 }] : [],
    positionMode: async () => ({ dualSidePosition: false }), exchange: async () => exchange,
    qPrice: async (_, p) => quantize(p, '.01', 'round'), qQty: async (_, q) => quantize(q, '.01', 'floor'),
    orderByClientId: async (_, id) => remoteOrders.get(id) || null,
    poll: async (_, orderId, id) => remoteOrders.get(id),
    openOrders: async () => [...remoteOrders.values()].filter(o => o.status === 'NEW'),
    trades: async () => fills, income: async () => [],
    cancel: async o => { calls.push(`CANCEL:${o.clientOrderId}`); remoteOrders.get(o.clientOrderId).status = 'CANCELED'; },
    submit: async (p, context, purpose) => {
      calls.push(`SUBMIT:${purpose}`);
      const conditional = p.type !== 'MARKET';
      const row = { ...p, clientOrderId: p.newClientOrderId, orderId: String(nextId++), status: conditional ? 'NEW' : 'FILLED', executedQty: conditional ? 0 : Number(p.quantity), avgPrice: conditional ? 0 : purpose === 'ENTRY' ? 100.1 : 102, type: p.type, origQty: p.quantity || 0 };
      remoteOrders.set(row.clientOrderId, row);
      if (!conditional) {
        amount += Number(p.quantity) * (p.side === 'BUY' ? 1 : -1);
        fills.push({ id: fills.length + 1, orderId: row.orderId, side: p.side, qty: row.executedQty, price: row.avgPrice, commission: row.executedQty * row.avgPrice * .0004, commissionAsset: 'USDC', realizedPnl: purpose === 'ENTRY' ? 0 : (102 - 100.1) * row.executedQty, time: Date.now() });
      }
      return row;
    }
  };
  const events = { add: async () => {} }, telegram = { send: async () => ({ disabled: true }) }, risk = new PortfolioRiskEngine(), execution = new Execution(fake, events, telegram, risk);
  const policy = { ...mergePolicy({ allocatedCapital: 2000, maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3, maxDirectionalRiskPct: 3, maxStrategyRiskPct: 3, maxCorrelatedRiskPct: 3, maxSymbolRiskPct: 1 }), settlementAsset: 'USDC' };
  const portfolio = { capital: 2000, riskBasis: 2000, freeCapital: 2000, availableRisk: 60, openRisk: 0, longRisk: 0, shortRisk: 0, strategyRisk: {}, state: 'NORMAL', multiplier: 1 };
  const op = { symbol: 'FIXTUREUSDC', settlementAsset: 'USDC', strategy: 'TREND_PULLBACK', direction: 'LONG', entryReference: 100, invalidationPrice: 98, stopPrice: 98, targetCandidates: [104.4], expectedRR: 2.2, score: 90, validUntil: Date.now() + 60000, featuresSnapshot: {} };
  const context = { portfolio, positions: [], featureMap: new Map(), policy, exchange };
  const p = await execution.open(op, { quantity: 9, notional: 900, margin: 900, leverage: 1, riskUsd: 18 }, policy, 'LIVE', exchange, context);
  await p.reload(); assert.equal(p.status, 'OPEN_PROTECTED'); assert.ok(calls.indexOf('SUBMIT:SL') < calls.indexOf('SUBMIT:TP')); assert.equal(Number(p.initialRiskUsd), 18.9);
  await execution.replaceLiveStop(p, 100.18, 'BREAK_EVEN');
  const lastSubmit = calls.lastIndexOf('SUBMIT:SL'), firstCancel = calls.findIndex(x => x.startsWith('CANCEL:')); assert.ok(lastSubmit < firstCancel);
  await execution.closeLiveFraction(p, .33, 'PARTIAL_TAKE_PROFIT'); await p.reload(); assert.equal(p.partialTaken, true); assert.equal(Number(p.remainingQuantity), 6.03); assert.equal(await execution.closeLiveFraction(p, .33), false);
  const engine = new Engine(fake, events, telegram); await engine.reconcileLive(); await p.reload(); assert.equal(p.status, 'OPEN_PROTECTED'); assert.ok(Number(p.fees) > 0); assert.ok(Number(p.netPnl) > 0);
  const originalStop = Number(p.stopPrice); assert.equal(originalStop, 98);
  amount += 1; const callsBefore = calls.length; await assert.rejects(execution.closeLive(p), e => e.code === 'LIVE_OWNERSHIP_CONFLICT'); assert.equal(calls.length, callsBefore); amount -= 1;
  await execution.closeLive(p, 'TIME_STOP'); await engine.reconcileLive(); await p.reload(); assert.equal(p.status, 'CLOSED'); assert.equal(p.closeReason, 'TIME_STOP'); assert.equal(amount, 0);
  const imported = await db.Position.create({ mode: 'LIVE', settlementAsset: 'USDC', symbol: 'EXTERNALUSDC', side: 'LONG', managedByBot: false, status: 'OPEN_PROTECTED' }); await assert.rejects(execution.closeLive(imported), /sólo lectura/);
  console.log(JSON.stringify({ status: 'PASS', exchange: 'IN_MEMORY_MOCK_ONLY', realOrders: 0, stopBeforeTarget: true, replacementBeforeCancellation: true, partial: 'confirmed once', reconciliation: 'fills + fees + remaining quantity', ownershipConflict: 'blocked before mutation', imported: 'read-only', timeStop: p.status, initialRisk: Number(p.initialRiskUsd), fees: Number(p.fees), netPnl: Number(p.netPnl), r: Number(p.realizedR), calls }, null, 2));
})().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(() => db.sequelize.close());
