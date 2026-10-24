const assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('../test/helpers');
const Engine = service('engine'), executionLedger = service('live-execution-state'), cfg = require('../src/config');

function fixture() {
  cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
  const bot=row.configuration({policy:require('../test/helpers').currentPolicy(), mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', policy:{...require('../test/helpers').currentPolicy(),allocatedCapital: 98 } });
  const p = row({ id: 15, mode: 'LIVE', managedByBot: true, symbol: 'FILUSDT', side: 'LONG', settlementAsset: 'USDT',
    status: 'OPEN_PROTECTED', quantity: 12.5, remainingQuantity: 8.4, entryPrice: 1.0856, leverage: 1,
    openedAt: new Date(Date.now() - 600000), thesis: { executionState: { orderStatus: 'FILLED', fillConfirmed: true,
      exposure: 'PROTECTED', protectionsConfirmed: true, entryOrderId: '39377094287', clientOrderId: 'BOTV3_15_ENTRY_31aa51f74f3a7ba22bd64' },
      commissionAccounting: { status: 'VALUED', commissions: [] },
      stopReplacement: { version: 2, state: 'NEW_STOP_CONFIRMED', clientOrderId: 'BOTV3_15_SL_REPLACE_cd687acead3ab3cd' } },
    exchangeSnapshot: { positionSide: 'BOTH' } });
  const orders = [row({ id: 58, positionId: 15, kind: 'ENTRY', status: 'FILLED', clientOrderId: p.thesis.executionState.clientOrderId,
    exchangeOrderId: '39377094287', filledQuantity: 12.5 }),
    row({ id: 61, positionId: 15, kind: 'PARTIAL', status: 'FILLED', clientOrderId: 'BOTV3_15_PARTIAL_456cae7ff65f50a0488', exchangeOrderId: '39377598586', filledQuantity: 4.1 }),
    row({ id: 62, positionId: 15, kind: 'SL_REPLACE', status: 'NEW', clientOrderId: p.thesis.stopReplacement.clientOrderId, exchangeOrderId: '2000001490416017' }),
    row({ id: 60, positionId: 15, kind: 'TP', status: 'NEW', clientOrderId: 'BOTV3_15_TP_31aa51f74f3a7ba22bd64584', exchangeOrderId: '2000001490348057' })];
  orders.forEach(o => Object.assign(o, { mode: 'LIVE', symbol: 'FILUSDT' }));
  const remotes = new Map(orders.map(o => [o.clientOrderId, { orderId: o.exchangeOrderId, clientOrderId: o.clientOrderId,
    symbol: p.symbol, status: o.status, executedQty: o.filledQuantity || 0, avgPrice: 1.0856 }]));
  const protective = [
    { ...remotes.get(orders[2].clientOrderId), type: 'STOP_MARKET', stopPrice: '1.0871', side: 'SELL', closePosition: true, workingType: 'MARK_PRICE' },
    { ...remotes.get(orders[3].clientOrderId), type: 'TAKE_PROFIT_MARKET', stopPrice: '1.1151', side: 'SELL', closePosition: true, workingType: 'MARK_PRICE' }];
  const trades = [
    { id: 1023140789, orderId: 39377094287, side: 'BUY', qty: '12.5', price: '1.0856', commission: '0.006785', commissionAsset: 'USDT', realizedPnl: 0, time: Date.now() - 590000 },
    { id: 1023161718, orderId: 39377598586, side: 'SELL', qty: '4.1', price: '1.1067', commission: '0.00226873', commissionAsset: 'USDT', realizedPnl: '.08651', time: Date.now() - 500000 }];
  const events = [], fills = [];
  resetModels({ sequelize: { authenticate: async () => {} },
    Position: { findAll: async ({ where }) => !where.status || (Array.isArray(where.status) ? where.status.includes(p.status) : where.status === p.status) ? [p] : [],
      count: async ({ where }) => Array.isArray(where.status) ? Number(where.status.includes(p.status)) : Number(where.status === p.status) },
    Order: { findAll: async ({ where }) => where.positionId ? orders : orders.filter(o => !executionLedger.terminal.includes(o.status)), update: async () => {} },
    Fill: { findOrCreate: async ({ where, defaults }) => {
      let f = fills.find(f => f.exchangeTradeId === where.exchangeTradeId);
      if (!f) { f = row({ ...where, ...defaults }); fills.push(f); } return [f];
    } }, Event: {max:async()=>null,findByPk:async()=>null,findOne:async()=>null}, ExchangeCredential: { count: async () => 1 },
  });
  const e = Object.create(Engine.prototype);
  Object.assign(e, { config: async () => bot, stateEpoch: 0, execution: { revision: 0, closing: new Set(), trading: noNetwork },
    events: { add: async (...args) => events.push(args) }, opportunities: new Map(), watchRows: [], reconcileTimer: true,
    binance: { account: async () => ({ assets: [] }), positions: async () => [{ symbol: p.symbol, positionAmt: '8.4',
      entryPrice: '1.0856', markPrice: '1.113', leverage: '1', positionSide: 'BOTH' }],
      openOrders: async () => protective, exchange: async () => ({ marginAsset: 'USDT', step: '.1', tick: '.0001' }),
      exchangeWithBrackets: async () => ({}), trades: async () => trades, income: async () => [],
      orderByClientId: async (_, id) => remotes.get(id) || null, allOrders: async () => [...remotes.values()], trading: noNetwork },
    market: { active: true, connected: true, snapshot: () => ({ state: 'CONNECTED', watched: ['FILUSDT'] }),
      fresh: () => true, features: () => ({}), timeframeFresh: () => false, watch: async () => {}, stop: () => assert.fail('protected stream must stay active') },
    scan: async () => { e.watchRows = [{ symbol: p.symbol }]; e.lastScan = new Date(); },
    strategies: { setCooldown() {} }, exits: { restorePaper() {}, onPrice: async () => {} },
    pendingTicks: new Map(), tickBusy: new Set(), universe: { get: () => null },
    liveReadiness: async () => { await e.reconcileLive(); return { checks: [{ code: 'ACCOUNT_TRADING', ok: true }, { code: 'RISK_UNLOCKED', ok: true }] }; },
    snapshot: async () => ({ ...e.recoveryStatus(bot), state: bot.state }),
  });
  return { e, p, bot, orders, remotes, protective, trades, events,
    cleanup: () => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); },
    pending: () => {
      const order = row({ id: 63, mode: 'LIVE', positionId: 15, symbol: p.symbol, kind: 'CLOSE', status: 'SUBMITTING',
        clientOrderId: 'BOTV3_15_CLOSE_deadbeef1234567890', exchangeOrderId: null, createdAt: new Date() }); orders.push(order); return order;
    } };
}

module.exports = { fixture };
