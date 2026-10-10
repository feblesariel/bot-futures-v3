// Explicit development/QA check over an already frozen PAPER cut. Never writes
// or repairs records and is not run on the production tick/polling path.
const n = value => Number(value || 0);
const sum = (rows, key) => rows.reduce((total, row) => total + n(row[key]), 0);
function reconcilePaperAccounting({ bot, positions, orders, fills, financial = null, views = [] }) {
  if (bot.mode !== 'PAPER') throw Error('This invariant checker requires a PAPER cut; LIVE native fees require valuation evidence.');
  const own = positions.filter(p => p.mode === 'PAPER' && n(p.paperGeneration) === n(bot.paperGeneration) && [true,1].includes(p.managedByBot) && p.strategy !== 'IMPORTED');
  const kinds = new Map(orders.map(o => [String(o.id), o]));
  const marks = new Map(views.map(p => [String(p.id), p]));
  const checks = [], rows = [], seen = new Set();
  const moneyTolerance = Math.max(1e-6, (fills.length + own.reduce((s,p)=>s+(p.fundingState?.events?.length||0),0)) * 5e-9);
  const check = (metric, actual, expected, positionId = null, tolerance = moneyTolerance) => {
    const delta = n(actual) - n(expected);
    checks.push({ metric, positionId, actual: n(actual), expected: n(expected), delta, tolerance, ok: Number.isFinite(delta) && Math.abs(delta) <= tolerance });
  };
  for (const p of own) {
    const owned = fills.filter(f => String(f.positionId) === String(p.id));
    for (const f of owned) {
      if (seen.has(String(f.id))) checks.push({ metric:'duplicate fill id', positionId:p.id, fillId:f.id, ok:false });
      seen.add(String(f.id));
      const order = kinds.get(String(f.orderId));
      if (!order || String(order.positionId) !== String(p.id) || f.commissionAsset !== p.settlementAsset)
        checks.push({ metric:'fill ownership/commission asset', positionId:p.id, fillId:f.id, ok:false });
      if (order?.kind !== 'ENTRY') check('fill gross from price/quantity', f.realizedPnl, (n(f.price)-n(p.entryPrice))*n(f.quantity)*(p.side==='LONG'?1:-1), p.id, moneyTolerance + n(f.quantity)*1e-12);
      else check('entry gross is zero', f.realizedPnl, 0, p.id);
    }
    const entry = owned.filter(f => kinds.get(String(f.orderId))?.kind === 'ENTRY');
    const partial = owned.filter(f => kinds.get(String(f.orderId))?.kind === 'PARTIAL');
    const exit = owned.filter(f => !['ENTRY','PARTIAL'].includes(kinds.get(String(f.orderId))?.kind));
    const gross = sum(owned,'realizedPnl'), fees = sum(owned,'commission'), funding = n(p.funding), net = gross-fees+funding;
    check('Position.grossPnl = fills gross',p.grossPnl,gross,p.id);
    check('Position.fees = fills commissions',p.fees,fees,p.id);
    check('Position.netPnl = gross - fees + funding',p.netPnl,net,p.id);
    if (p.status === 'CLOSED' && n(p.initialRiskUsd) > 0)
      check('realized R = position net / initial risk',p.realizedR,net/n(p.initialRiskUsd),p.id,1e-8);
    const fundingEvents = [...new Map((p.fundingState?.events || []).map(e=>[e.id,e])).values()];
    if (fundingEvents.length !== (p.fundingState?.events || []).length) checks.push({metric:'duplicate funding id',positionId:p.id,ok:false});
    check('funding = durable payments',funding,sum(fundingEvents,'amount'),p.id);
    if (['OPEN_PROTECTED','CLOSED'].includes(p.status)) {
      check('initial quantity = entry fills',p.quantity,sum(entry,'quantity'),p.id,1e-8);
      check('remaining = entry - partial - exit quantity',p.remainingQuantity,sum(entry,'quantity')-sum(partial,'quantity')-sum(exit,'quantity'),p.id,1e-8);
    }
    const active = p.status !== 'CLOSED' && n(p.remainingQuantity) > 0;
    const stopRisk = active ? Math.max(0,(n(p.entryPrice)-n(p.currentStop || p.stopPrice))*(p.side==='LONG'?1:-1))*n(p.remainingQuantity) : 0;
    check('plannedRiskUsd = current stop risk',p.plannedRiskUsd,stopRisk,p.id,moneyTolerance+n(p.remainingQuantity)*1e-12);
    const reserved = active ? n(p.entryPrice)*n(p.remainingQuantity)/Math.max(1,n(p.leverage)) : 0;
    check('margin = remaining entry notional / leverage',p.margin,reserved,p.id,moneyTolerance+n(p.remainingQuantity)*1e-12);
    const view = marks.get(String(p.id)), floating = active ? view?.unrealizedPnl ?? null : 0;
    if (active && floating !== null) check('unrealized remaining',floating,(n(view.currentPrice)-n(p.entryPrice))*n(p.remainingQuantity)*(p.side==='LONG'?1:-1),p.id);
    if (active && floating !== null && n(p.initialRiskUsd) > 0 && view?.currentR != null)
      check('current economic R = net plus floating / initial risk',view.currentR,(net+n(floating))/n(p.initialRiskUsd),p.id,1e-8);
    rows.push({ id:p.id,symbol:p.symbol,status:p.status,entryFillIds:entry.map(f=>f.id),partialFillIds:partial.map(f=>f.id),exitFillIds:exit.map(f=>f.id),gross,entryFees:sum(entry,'commission'),partialFees:sum(partial,'commission'),exitFees:sum(exit,'commission'),fees,funding,net,storedNet:n(p.netPnl),unrealized:floating,balanceImpact:net,equityImpact:floating===null?null:net+floating,margin:n(p.margin),reservedMargin:reserved,risk:n(p.plannedRiskUsd),stopRisk });
  }
  const selected = rows.filter(p => own.find(o=>o.id===p.id)?.settlementAsset === bot.settlementAsset);
  const totals = { gross:sum(selected,'gross'),fees:sum(selected,'fees'),funding:sum(selected,'funding'),net:sum(selected,'net'),margin:sum(selected,'margin'),reservedMargin:sum(selected,'reservedMargin'),risk:sum(selected,'risk'),stopRisk:sum(selected,'stopRisk'),unrealized:selected.every(p=>p.unrealized!==null)?sum(selected,'unrealized'):null };
  check('paperBalance = initial wallet + all generation net',bot.paperBalance,n(bot.paperInitialEquity)+sum(rows,'net'));
  if (financial) {
    check('realized bot equity',financial.realizedBotEquity,n(financial.initialEquity)+totals.net);
    check('reserved margin aggregate',financial.reservedMargin,totals.reservedMargin);
    check('open risk aggregate',financial.openRisk,totals.risk);
    if (financial.longRisk != null) check('LONG risk aggregate',financial.longRisk,sum(selected.filter(p=>own.find(o=>o.id===p.id)?.side==='LONG'),'risk'));
    if (financial.shortRisk != null) check('SHORT risk aggregate',financial.shortRisk,sum(selected.filter(p=>own.find(o=>o.id===p.id)?.side==='SHORT'),'risk'));
    for (const [strategy,risk] of Object.entries(financial.strategyRisk || {}))
      check('strategy risk aggregate '+strategy,risk,sum(selected.filter(p=>own.find(o=>o.id===p.id)?.strategy===strategy),'risk'));
    check('cash available = realized capital - reserves',financial.cashFreeCapital,Math.max(0,n(financial.realizedCapital)-totals.reservedMargin));
    check('realized capital is bounded by authorization/wallet',financial.realizedCapital,Math.max(0,Math.min(n(financial.authorizedCapital),n(financial.initialEquity)+totals.net,n(bot.paperBalance))));
    check('available margin applies cash/equity/account constraints',financial.availableCapital,Math.max(0,Math.min(n(financial.cashFreeCapital),n(financial.capital)-totals.margin,n(financial.accountAvailable))));
    if (totals.unrealized !== null) {
      check('individual unrealized = aggregate',financial.unrealizedPnl,totals.unrealized);
      check('bot equity = initial + net + floating',financial.botEquity,n(financial.initialEquity)+totals.net+totals.unrealized);
      check('accumulated PnL = net + floating',financial.accumulatedPnl,totals.net+totals.unrealized);
      check('daily patrimonial PnL',financial.dailyPnl,n(financial.botEquity)-n(financial.dailyStartBotEquity));
      check('weekly patrimonial PnL',financial.weeklyPnl,n(financial.botEquity)-n(financial.weeklyStartBotEquity));
      check('daily loss percent',financial.dailyLossPct,n(financial.dailyStartBotEquity)>0?Math.max(0,-n(financial.dailyPnl))/n(financial.dailyStartBotEquity)*100:0);
      check('weekly loss percent',financial.weeklyLossPct,n(financial.weeklyStartBotEquity)>0?Math.max(0,-n(financial.weeklyPnl))/n(financial.weeklyStartBotEquity)*100:0);
      check('drawdown from observed peak',financial.drawdownPct,n(financial.peakBotEquity)>0?Math.max(0,n(financial.peakBotEquity)-n(financial.botEquity))/n(financial.peakBotEquity)*100:0);
      if (financial.currentDrawdownUsd != null) {
        check('signed measurement drawdown',financial.currentDrawdownUsd,n(financial.botEquity)-n(financial.peakBotEquity));
        check('measurement drawdown percent uses peak',financial.currentDrawdownPct,n(financial.currentDrawdownUsd)/n(financial.peakBotEquity)*100);
      }
    }
  }
  return { generation:n(bot.paperGeneration), rows, totals, checks, failures:checks.filter(c=>!c.ok), moneyTolerance };
}
function assertAccountingInvariants(cut) {
  const result = reconcilePaperAccounting(cut);
  if (result.failures.length) throw Object.assign(Error('Accounting invariants failed: '+JSON.stringify(result.failures)),{code:'ACCOUNTING_INVARIANT_FAILED',failures:result.failures});
  return result;
}
module.exports = { reconcilePaperAccounting, assertAccountingInvariants };
