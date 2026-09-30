const db = require('../models');
const { Op } = require('sequelize');
const { isExternal, externalPositionExposure, externalExposure } = require('./external-exposure');

const n = value => Number(value || 0);

function correlationDetails(a, b, minimumSample = 20) {
  // Hourly log returns are keyed by the candle opening timestamp, never by index.
  const left = new Map((a || []).filter(x => x && Number.isFinite(Number(x.time)) && Number.isFinite(Number(x.value))).map(x => [Number(x.time), Number(x.value)]));
  const pairs = (b || []).filter(x => x && left.has(Number(x.time)) && Number.isFinite(Number(x.value))).map(x => ({ time: Number(x.time), x: left.get(Number(x.time)), y: Number(x.value) })).sort((a,b) => a.time-b.time).slice(-60);
  const count = pairs.length;
  if (count < minimumSample) return { value: null, status: 'INSUFFICIENT_DATA', sample: count, minimumSample };
  const mx = pairs.reduce((s,p) => s+p.x,0)/count, my = pairs.reduce((s,p) => s+p.y,0)/count;
  let xy=0,xx=0,yy=0;
  for (const p of pairs) { xy+=(p.x-mx)*(p.y-my); xx+=(p.x-mx)**2; yy+=(p.y-my)**2; }
  if (!xx || !yy) return { value: null, status: 'INSUFFICIENT_VARIANCE', sample: count, minimumSample };
  return { value: Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy))), status: 'OK', sample: count, minimumSample };
}
function correlation(a,b) { return correlationDetails(a,b).value; }

const positionRisk = position => position.plannedRiskUsd != null && Number.isFinite(Number(position.plannedRiskUsd)) && Number(position.plannedRiskUsd) >= 0 ? Number(position.plannedRiskUsd) : Math.abs(n(position.notional)) * 0.05;

function exchangeLimits(exchange, notional) {
  const filters = exchange?.filters || [];
  const lot = filters.find(item => item.filterType === 'MARKET_LOT_SIZE' && n(item.stepSize) > 0)
    || filters.find(item => item.filterType === 'LOT_SIZE');
  const bracket = (exchange?.brackets || []).find(item =>
    notional >= n(item.notionalFloor) && notional < n(item.notionalCap)
  );
  return {
    lot,
    bracket,
    minNotional: n(
      filters.find(item => item.filterType === 'MIN_NOTIONAL')?.notional
      || filters.find(item => item.filterType === 'NOTIONAL')?.minNotional
      || 5
    )
  };
}

class PortfolioRiskEngine {
  async state(mode, policy, equity, positions) {
    const financial = typeof equity === 'object' && equity !== null ? equity : null;
    if (financial?.settlementAsset) positions = positions.filter(p => (p.settlementAsset || 'USDT') === financial.settlementAsset);
    const accountEquity = financial ? n(financial.accountEquity) : n(equity);
    const botEquity = financial ? n(financial.botEquity) : accountEquity;
    const capital = financial ? n(financial.capital) : Math.min(n(policy.allocatedCapital), botEquity);
    const [record] = await db.RiskState.findOrCreate({
      where: { mode },
      defaults: { baseEquity: botEquity, peakEquity: botEquity, state: 'NORMAL' }
    });
    if (!n(record.baseEquity)) await record.update({ baseEquity: botEquity });
    const riskBasis = require('./reinvestment').reinvestmentMode(policy) !== 'OFF' ? capital : Math.min(capital, financial ? n(financial.initialEquity) : n(record.baseEquity));
    const peak = financial ? n(financial.peakBotEquity) : Math.max(n(record.peakEquity), botEquity);
    const drawdown = financial ? n(financial.drawdownPct) : peak > 0 ? Math.max(0, peak - botEquity) / peak * 100 : 0;
    const day = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    const week = new Date(day);
    week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
    const closed = financial ? [] : await db.Position.findAll({ where: { mode, managedByBot: true, status: 'CLOSED', closedAt: { [Op.gte]: week } } });
    const dayNet = financial ? n(financial.dailyPnl) : closed.filter(position => new Date(position.closedAt) >= day).reduce((sum, position) => sum + n(position.netPnl), 0);
    const weekNet = financial ? n(financial.weeklyPnl) : closed.reduce((sum, position) => sum + n(position.netPnl), 0);
    const dailyBase = financial ? n(financial.dailyStartBotEquity) : n(record.baseEquity);
    const weeklyBase = financial ? n(financial.weeklyStartBotEquity) : n(record.baseEquity);
    const dailyLossPct = financial ? n(financial.dailyLossPct) : dailyBase > 0 ? Math.max(0, -dayNet) / dailyBase * 100 : 0;
    const weeklyLossPct = financial ? n(financial.weeklyLossPct) : weeklyBase > 0 ? Math.max(0, -weekNet) / weeklyBase * 100 : 0;
    let status = 'NORMAL';
    let reason = '';
    let riskLockReason = null;
    if (financial?.dailyLocked || dailyLossPct >= n(policy.maxDailyLossPct)) riskLockReason = 'DAILY_LOSS';
    else if (financial?.weeklyLocked || weeklyLossPct >= n(policy.maxWeeklyLossPct)) riskLockReason = 'WEEKLY_LOSS';
    else if (drawdown >= n(policy.maxDrawdownPct)) riskLockReason = 'MAX_DRAWDOWN';
    if (riskLockReason) {
      status = 'RISK_LOCKED';
      reason = { DAILY_LOSS: 'Entradas bloqueadas: límite de pérdida diaria alcanzado.', WEEKLY_LOSS: 'Entradas bloqueadas: límite de pérdida semanal alcanzado.', MAX_DRAWDOWN: 'Entradas bloqueadas: drawdown máximo alcanzado.' }[riskLockReason];
    } else if (drawdown >= n(policy.maxDrawdownPct) * 0.75) {
      status = 'REDUCED_RISK';
      reason = 'Drawdown profundo: riesgo reducido al 50%.';
    } else if (drawdown >= n(policy.maxDrawdownPct) * 0.4) {
      status = 'REDUCED_RISK';
      reason = 'Drawdown moderado: riesgo reducido al 75%.';
    }
    if (n(record.peakEquity) !== peak || record.state !== status || record.reason !== reason) await record.update({ peakEquity: peak, state: status, reason });
    const own = positions.filter(p => !isExternal(p));
    const openRisk = own.reduce((sum, position) => sum + positionRisk(position), 0);
    const usedMargin = own.reduce((sum, position) => sum + n(position.margin), 0);
    const external = externalExposure(mode === 'LIVE' ? positions : [], policy, accountEquity, openRisk);
    const externalMargin = external.margin;
    if (!riskLockReason && mode === 'LIVE' && financial && n(financial.cashFreeCapital ?? capital - usedMargin) > 0 && n(financial.accountAvailable) <= 0) {
      status = 'RISK_LOCKED'; riskLockReason = 'INSUFFICIENT_BINANCE_AVAILABLE'; reason = 'Entradas bloqueadas: Binance no informa margen disponible para una nueva operación.';
    }
    if (!riskLockReason && external.count && !external.compatible) {
      status = 'RISK_LOCKED'; riskLockReason = 'EXTERNAL_EXPOSURE'; reason = 'Entradas bloqueadas por exposición externa. ' + external.reasons.join(' ');
    }
    if (!riskLockReason && openRisk > 0 && openRisk >= riskBasis * n(policy.maxTotalOpenRiskPct) / 100) {
      status = 'RISK_LOCKED'; riskLockReason = 'MAX_V3_OPEN_RISK'; reason = 'Entradas bloqueadas: presupuesto de riesgo abierto propio V3 agotado.';
    }
    if (!riskLockReason && financial && n(financial.initialEquity) > 0 && capital <= 0) { status = 'RISK_LOCKED'; riskLockReason = 'INSUFFICIENT_CAPITAL'; reason = 'Entradas bloqueadas: capital disponible insuficiente.'; }
    if (record.state !== status || record.reason !== reason) await record.update({ state: status, reason });
    const longRisk = own.filter(position => position.side === 'LONG').reduce((sum, position) => sum + positionRisk(position), 0);
    const shortRisk = own.filter(position => position.side === 'SHORT').reduce((sum, position) => sum + positionRisk(position), 0);
    const strategyRisk = {};
    for (const position of own) {
      const key = position.strategy || 'IMPORTED';
      strategyRisk[key] = (strategyRisk[key] || 0) + positionRisk(position);
    }
    return {
      ...financial,
      capital,
      riskBasis,
      equity: accountEquity,
      accountEquity,
      botEquity,
      allocatedCapital: n(policy.allocatedCapital),
      openRisk,
      v3OpenRisk: openRisk,
      ownPositionCount: own.length,
      externalExposure: external,
      usedMargin,
      externalMargin,
      freeCapital: financial ? Math.max(0, Math.min(n(financial.availableCapital ?? financial.freeCapital ?? capital - usedMargin), n(financial.accountAvailable), capital - usedMargin)) : Math.max(0, capital - usedMargin),
      availableRisk: Math.max(0, riskBasis * n(policy.maxTotalOpenRiskPct) / 100 - openRisk),
      longRisk,
      shortRisk,
      netDirectionalRisk: longRisk - shortRisk,
      strategyRisk,
      totalNotional: own.reduce((sum, position) => sum + Math.abs(n(position.notional)), 0),
      state: status,
      riskState: status,
      riskLockReason,
      reason,
      drawdown,
      drawdownPct: drawdown,
      riskMetrics: { dailyPnl: dayNet, weeklyPnl: weekNet, dailyLossPct, weeklyLossPct, drawdownPct: drawdown, dailyStartBotEquity: dailyBase, weeklyStartBotEquity: weeklyBase, dailyLossLimit: dailyBase * n(policy.maxDailyLossPct) / 100, weeklyLossLimit: weeklyBase * n(policy.maxWeeklyLossPct) / 100, limits: { dailyLossPct: n(policy.maxDailyLossPct), weeklyLossPct: n(policy.maxWeeklyLossPct), drawdownPct: n(policy.maxDrawdownPct), maxOpenRisk: riskBasis * n(policy.maxTotalOpenRiskPct) / 100 } },
      dayNet,
      weekNet,
      multiplier: status === 'NORMAL' ? 1 : status === 'REDUCED_RISK' ? (drawdown >= n(policy.maxDrawdownPct) * .75 ? .5 : .75) : 0
    };
  }

  exposure(opportunity, policy, portfolio, positions, featureMap) {
    let correlatedRisk = 0;
    let externalCorrelatedRisk = 0;
    let maxCorrelation = 0;
    const pairs = [];
    for (const position of positions) {
      const metric = correlationDetails(featureMap.get(opportunity.symbol)?.['1h']?.returns, featureMap.get(position.symbol)?.['1h']?.returns);
      const value = metric.value;
      const sameDirection = position.side === opportunity.direction;
      const external = isExternal(position);
      const risk = external ? externalPositionExposure(position, policy).estimatedRisk : positionRisk(position);
      pairs.push({ symbol: position.symbol, external, correlation: value === null ? null : Number(value.toFixed(4)), status: metric.status, sample: metric.sample, conservativeAssumption: value === null && sameDirection, sameDirection, riskUsd: risk });
      if (sameDirection && (value === null || value >= n(policy.correlationThreshold ?? 0.7))) {
        if (external) externalCorrelatedRisk += risk;
        else correlatedRisk += risk;
        maxCorrelation = Math.max(maxCorrelation, value === null ? 1 : value);
      }
    }
    return {
      correlatedRisk,
      externalCorrelatedRisk,
      externalDirectionRisk: n(opportunity.direction === 'LONG' ? portfolio.externalExposure?.longRisk : portfolio.externalExposure?.shortRisk),
      maxCorrelation,
      directionRisk: n(opportunity.direction === 'LONG' ? portfolio.longRisk : portfolio.shortRisk),
      strategyRisk: n(portfolio.strategyRisk?.[opportunity.strategy]),
      pairs
    };
  }

  plan(opportunity, policy, portfolio, positions, featureMap, exchange = {}, now = Date.now()) {
    const reject = (reason, detail, extra = {}) => ({ accepted: false, reason, detail, ...extra });
    if (positions.some(p => p.symbol === opportunity.symbol && isExternal(p))) return reject('REJECTED_EXTERNAL_POSITION_CONFLICT', 'Existe una posición externa en este contrato. V3 no combinará su entrada con ella.', { riskLockReason: 'EXTERNAL_POSITION_CONFLICT' });
    if (portfolio.state === 'RISK_LOCKED') return reject('RISK_LOCKED', portfolio.reason, { riskLockReason: portfolio.riskLockReason });
    if (positions.filter(p => !isExternal(p)).length >= n(policy.maxOpenPositions)) return reject('REJECTED_EXPOSURE', 'Límite de posiciones propias abiertas.');
    if (positions.some(position => position.symbol === opportunity.symbol)) return reject('REJECTED_EXPOSURE', 'Ya existe una posición en este contrato.');
    if (opportunity.validUntil < now) return reject('EXPIRED', 'La oportunidad venció.');
    if (opportunity.spreadPct > n(policy.maxSpreadPct)) return reject('REJECTED_SPREAD', 'Spread superior al permitido.');
    if (Math.abs(opportunity.funding) > n(policy.maxFundingAbs ?? 0.002)) return reject('REJECTED_FUNDING', 'Funding extremo.');
    if (opportunity.expectedRR < 1.5) return reject('REJECTED_LOW_RR', 'Relación beneficio/riesgo insuficiente.');
    const stopPct = Math.abs(opportunity.entryReference - opportunity.invalidationPrice) / opportunity.entryReference;
    if (stopPct < 0.001 || stopPct > 0.15) return reject('REJECTED_RISK', 'Distancia al Stop Loss fuera de rango seguro.');
    const exposure = this.exposure(opportunity, policy, portfolio, positions, featureMap);
    const directionCap = portfolio.riskBasis * n(policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const strategyCap = portfolio.riskBasis * n(policy.maxStrategyRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const correlatedCap = portfolio.riskBasis * n(policy.maxCorrelatedRiskPct ?? policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const symbolCap = portfolio.riskBasis * n(policy.maxSymbolRiskPct ?? policy.maxRiskPerTradePct) / 100;
    if (exposure.directionRisk >= directionCap) return reject('REJECTED_EXPOSURE', 'Presupuesto direccional V3 agotado.', { exposure, riskLockReason: 'DIRECTIONAL_EXPOSURE' });
    if (exposure.strategyRisk >= strategyCap) return reject('REJECTED_EXPOSURE', 'Concentración máxima de estrategia alcanzada.', { exposure });
    if (exposure.correlatedRisk >= correlatedCap) return reject('REJECTED_CORRELATION', 'Presupuesto de riesgo correlacionado agotado.', { exposure });
    const external = portfolio.externalExposure;
    const accountDirectionRemaining = external?.count ? external.limits.directionalRisk - exposure.directionRisk - exposure.externalDirectionRisk : Infinity;
    const accountCorrelationRemaining = external?.count ? external.limits.correlatedRisk - exposure.correlatedRisk - exposure.externalCorrelatedRisk : Infinity;
    if (accountDirectionRemaining <= 0) return reject('REJECTED_EXPOSURE', 'La exposición direccional externa agota el límite de seguridad de la cuenta.', { exposure, riskLockReason: 'DIRECTIONAL_EXPOSURE' });
    if (accountCorrelationRemaining <= 0) return reject('REJECTED_CORRELATION', 'La exposición externa correlacionada agota el límite de seguridad de la cuenta.', { exposure, riskLockReason: 'CORRELATED_EXTERNAL_EXPOSURE' });
    const qualityMultiplier = Math.max(0.35, Math.min(1, (n(opportunity.score) - 55) / 35));
    const volatilityMultiplier = opportunity.volatility > 2 ? 0.7 : opportunity.volatility < 0.05 ? 0.75 : 1;
    const correlationMultiplier = exposure.maxCorrelation >= n(policy.correlationThreshold ?? 0.7) ? 0.65 : 1;
    const historicalMultiplier = Math.max(0.8, Math.min(1.1, n(opportunity.historicalMultiplier) || 1));
    const liquidityMultiplier = opportunity.spreadPct > n(policy.maxSpreadPct) * 0.65 ? 0.8 : 1;
    const requestedPct = n(policy.maxRiskPerTradePct) * qualityMultiplier * volatilityMultiplier * correlationMultiplier * portfolio.multiplier * historicalMultiplier * liquidityMultiplier;
    const riskUsd = Math.min(portfolio.riskBasis * requestedPct / 100, portfolio.availableRisk, Math.max(0, directionCap - exposure.directionRisk), Math.max(0, strategyCap - exposure.strategyRisk), Math.max(0, correlatedCap - exposure.correlatedRisk), symbolCap, external?.count ? external.availableAccountRisk : Infinity, accountDirectionRemaining, accountCorrelationRemaining);
    if (riskUsd <= 0) return reject('REJECTED_RISK', 'Presupuesto de riesgo agotado.', { exposure });
    let notional = riskUsd / stopPct;
    const free = Math.max(0, portfolio.freeCapital);
    let leverage = 1;
    while (notional / leverage > free && leverage < n(policy.maxLeverage)) leverage += 1;
    if (notional / leverage > free) {
      notional = free * n(policy.maxLeverage);
      leverage = n(policy.maxLeverage);
    }
    const limits = exchangeLimits(exchange, notional);
    if (limits.bracket && leverage > n(limits.bracket.initialLeverage)) leverage = n(limits.bracket.initialLeverage);
    if (notional / leverage > free || leverage > n(policy.maxLeverage) || notional <= 0) return reject('REJECTED_RISK', 'Capital o leverage disponible insuficiente.', { exposure });
    const maintenance = n(limits.bracket?.maintMarginRatio || limits.bracket?.maintMarginRate || 0.005);
    const liquidationDistance = Math.max(0, 1 / leverage - maintenance);
    if (stopPct * n(policy.liquidationSafetyMultiple ?? 1.5) >= liquidationDistance) return reject('REJECTED_RISK', 'El Stop Loss no conserva distancia segura respecto de liquidación aproximada.', { exposure });
    const step = n(limits.lot?.stepSize || 0.001);
    const minQty = n(limits.lot?.minQty);
    const maxQty = n(limits.lot?.maxQty || Number.MAX_VALUE);
    const quantity = Math.floor((notional / opportunity.entryReference) / step + 1e-9) * step;
    const actualNotional = quantity * opportunity.entryReference;
    const actualRisk = actualNotional * stopPct;
    const margin = actualNotional / leverage;
    if (quantity < minQty || quantity > maxQty || actualNotional < limits.minNotional) return reject('REJECTED_EXCHANGE_FILTER', 'Cantidad fuera de mínimos/máximos de Binance.', { exposure });
    if (actualRisk > riskUsd + 1e-8 || actualNotional > portfolio.capital * n(policy.maxLeverage) || margin > free + 1e-8) return reject('REJECTED_RISK', 'La cantidad cuantizada excedería límites duros.', { exposure });
    return { accepted: true, quantity, notional: actualNotional, margin, leverage, riskUsd: actualRisk, riskPct: actualRisk / portfolio.riskBasis * 100, stopDistancePct: stopPct * 100, qualityMultiplier, volatilityMultiplier, correlationMultiplier, drawdownMultiplier: portfolio.multiplier, historicalMultiplier, liquidityMultiplier, exposure, reason: `Riesgo ${requestedPct.toFixed(3)}%; leverage mínimo ${leverage}x.` };
  }

  validatePostFill({ opportunity, op, fillPrice, quantity, leverage, policy, portfolio, positions, featureMap, exchange = {}, entryCommission = 0 }) {
    const candidate = opportunity || op;
    const actualNotional = n(fillPrice) * n(quantity);
    const actualRisk = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) * n(quantity);
    const actualStopPct = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) / n(fillPrice);
    const margin = actualNotional / n(leverage);
    // Commission and an adverse fill-to-reference mark consume equity at once.
    // Recheck the existing limits against the net budget; never expand them.
    const markLoss = Math.max(0, (n(fillPrice) - n(candidate.entryReference)) * (candidate.direction === 'LONG' ? 1 : -1) * n(quantity));
    const equityDebit = Math.max(0, n(entryCommission)) + markLoss;
    const capitalAfterFill = Math.max(0, Math.min(n(portfolio.capital), n(portfolio.botEquity ?? portfolio.capital) - equityDebit, n(portfolio.accountEquity ?? portfolio.capital) - equityDebit));
    const riskBasisAfterFill = Math.min(n(portfolio.riskBasis), capitalAfterFill);
    const freeAfterFill = Math.max(0, Math.min(n(portfolio.freeCapital) - equityDebit, capitalAfterFill - n(portfolio.usedMargin)));
    const exposure = this.exposure(candidate, policy, portfolio, positions, featureMap);
    const violations = [];
    if (![fillPrice, quantity, leverage, candidate.stopPrice || candidate.invalidationPrice].every(v => Number.isFinite(Number(v)) && Number(v) > 0) || !Number.isInteger(Number(leverage))) violations.push('INVALID_FILL_VALUES');
    if (candidate.direction === 'LONG' ? n(fillPrice) <= n(candidate.stopPrice || candidate.invalidationPrice) : n(fillPrice) >= n(candidate.stopPrice || candidate.invalidationPrice)) violations.push('INVALID_STOP_SIDE');
    const perTrade = riskBasisAfterFill * n(policy.maxRiskPerTradePct) / 100;
    const total = riskBasisAfterFill * n(policy.maxTotalOpenRiskPct) / 100;
    const directionCap = riskBasisAfterFill * n(policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const strategyCap = riskBasisAfterFill * n(policy.maxStrategyRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const correlatedCap = riskBasisAfterFill * n(policy.maxCorrelatedRiskPct ?? policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const symbolCap = riskBasisAfterFill * n(policy.maxSymbolRiskPct ?? policy.maxRiskPerTradePct) / 100;
    const limits = exchangeLimits(exchange, actualNotional);
    const minQty = n(limits.lot?.minQty);
    const maxQty = n(limits.lot?.maxQty || Number.MAX_VALUE);
    const maintenance = n(limits.bracket?.maintMarginRatio || limits.bracket?.maintMarginRate || 0.005);
    const liquidationDistance = Math.max(0, 1 / n(leverage) - maintenance);
    if (positions.filter(p => !isExternal(p)).length + 1 > n(policy.maxOpenPositions)) violations.push('MAX_POSITIONS');
    if (positions.some(position => position.symbol === candidate.symbol)) violations.push(positions.some(p => p.symbol === candidate.symbol && isExternal(p)) ? 'EXTERNAL_POSITION_CONFLICT' : 'SYMBOL_CONCENTRATION');
    if (portfolio.externalExposure?.count) {
      const external = portfolio.externalExposure;
      if (!external.compatible || external.accountRisk + actualRisk > external.limits.totalRisk + 1e-8) violations.push('EXTERNAL_EXPOSURE');
      if (exposure.directionRisk + exposure.externalDirectionRisk + actualRisk > external.limits.directionalRisk + 1e-8) violations.push('DIRECTIONAL_EXPOSURE');
      if (exposure.correlatedRisk + exposure.externalCorrelatedRisk + actualRisk > external.limits.correlatedRisk + 1e-8) violations.push('CORRELATED_EXTERNAL_EXPOSURE');
    }
    if (actualRisk > perTrade + 1e-8 || actualRisk > symbolCap + 1e-8) violations.push('MAX_RISK_PER_TRADE');
    if (portfolio.openRisk + actualRisk > total + 1e-8) violations.push('MAX_TOTAL_OPEN_RISK');
    if (exposure.directionRisk + actualRisk > directionCap + 1e-8) violations.push('MAX_DIRECTIONAL_RISK');
    if (exposure.strategyRisk + actualRisk > strategyCap + 1e-8) violations.push('MAX_STRATEGY_RISK');
    if (exposure.correlatedRisk + actualRisk > correlatedCap + 1e-8) violations.push('MAX_CORRELATED_RISK');
    if (margin > freeAfterFill + 1e-8 || margin > capitalAfterFill + 1e-8 || actualNotional > capitalAfterFill * n(policy.maxLeverage) + 1e-8) violations.push('ALLOCATED_CAPITAL');
    if (n(leverage) > n(policy.maxLeverage) || limits.bracket && n(leverage) > n(limits.bracket.initialLeverage)) violations.push('MAX_LEVERAGE');
    if (limits.bracket && actualNotional >= n(limits.bracket.notionalCap)) violations.push('LEVERAGE_BRACKET_NOTIONAL');
    if (n(quantity) < minQty || n(quantity) > maxQty || actualNotional < limits.minNotional) violations.push('EXCHANGE_FILTER');
    if (actualStopPct * n(policy.liquidationSafetyMultiple ?? 1.5) >= liquidationDistance) violations.push('LIQUIDATION_SAFETY');
    return { accepted: violations.length === 0, reason: violations.length ? 'REJECTED_POST_FILL_RISK' : 'POST_FILL_RISK_OK', violations, actualEntry: fillPrice, actualNotional, actualRisk, actualRiskPct: riskBasisAfterFill ? actualRisk / riskBasisAfterFill * 100 : 0, actualStopDistancePct: actualStopPct * 100, margin, leverage, exposure, equityDebit, capitalAfterFill, riskBasisAfterFill, liquidationDistancePct: liquidationDistance * 100 };
  }
}

module.exports = { PortfolioRiskEngine, correlation, correlationDetails, positionRisk };
