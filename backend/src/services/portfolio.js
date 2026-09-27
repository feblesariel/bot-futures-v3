const db = require('../models');
const { Op } = require('sequelize');

const n = value => Number(value || 0);

function correlation(a, b) {
  const count = Math.min(a?.length || 0, b?.length || 0, 60);
  if (count < 20) return 0;
  const x = a.slice(-count);
  const y = b.slice(-count);
  const mx = x.reduce((sum, value) => sum + value, 0) / count;
  const my = y.reduce((sum, value) => sum + value, 0) / count;
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let index = 0; index < count; index += 1) {
    xy += (x[index] - mx) * (y[index] - my);
    xx += (x[index] - mx) ** 2;
    yy += (y[index] - my) ** 2;
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : 0;
}

const positionRisk = position => n(position.plannedRiskUsd) || Math.abs(n(position.notional)) * 0.05;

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
    const capital = Math.min(n(policy.allocatedCapital), n(equity));
    const [record] = await db.RiskState.findOrCreate({
      where: { mode },
      defaults: { baseEquity: capital, peakEquity: capital, state: 'NORMAL' }
    });
    if (!n(record.baseEquity)) await record.update({ baseEquity: capital });
    const riskBasis = policy.autoCompound ? capital : Math.min(capital, n(record.baseEquity));
    const peak = Math.max(n(record.peakEquity), capital);
    const drawdown = peak > 0 ? (peak - capital) / peak * 100 : 0;
    const day = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    const week = new Date(day);
    week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
    const closed = await db.Position.findAll({ where: { mode, status: 'CLOSED', closedAt: { [Op.gte]: week } } });
    const dayNet = closed.filter(position => new Date(position.closedAt) >= day).reduce((sum, position) => sum + n(position.netPnl), 0);
    const weekNet = closed.reduce((sum, position) => sum + n(position.netPnl), 0);
    let status = 'NORMAL';
    let reason = '';
    if (drawdown >= n(policy.maxDrawdownPct) || -dayNet >= n(policy.allocatedCapital) * n(policy.maxDailyLossPct) / 100 || -weekNet >= n(policy.allocatedCapital) * n(policy.maxWeeklyLossPct) / 100) {
      status = 'RISK_LOCKED';
      reason = 'Límite de drawdown, pérdida diaria o pérdida semanal alcanzado.';
    } else if (drawdown >= n(policy.maxDrawdownPct) * 0.75) {
      status = 'CAPITAL_PRESERVATION';
      reason = 'Drawdown profundo: riesgo reducido al 50%.';
    } else if (drawdown >= n(policy.maxDrawdownPct) * 0.4) {
      status = 'REDUCED_RISK';
      reason = 'Drawdown moderado: riesgo reducido al 75%.';
    }
    if (n(record.peakEquity) !== peak || record.state !== status || record.reason !== reason) await record.update({ peakEquity: peak, state: status, reason });
    const openRisk = positions.reduce((sum, position) => sum + positionRisk(position), 0);
    const usedMargin = positions.reduce((sum, position) => sum + n(position.margin), 0);
    const longRisk = positions.filter(position => position.side === 'LONG').reduce((sum, position) => sum + positionRisk(position), 0);
    const shortRisk = positions.filter(position => position.side === 'SHORT').reduce((sum, position) => sum + positionRisk(position), 0);
    const strategyRisk = {};
    for (const position of positions) {
      const key = position.strategy || 'IMPORTED';
      strategyRisk[key] = (strategyRisk[key] || 0) + positionRisk(position);
    }
    return {
      capital,
      riskBasis,
      equity: n(equity),
      openRisk,
      usedMargin,
      freeCapital: Math.max(0, capital - usedMargin),
      availableRisk: Math.max(0, riskBasis * n(policy.maxTotalOpenRiskPct) / 100 - openRisk),
      longRisk,
      shortRisk,
      netDirectionalRisk: longRisk - shortRisk,
      strategyRisk,
      totalNotional: positions.reduce((sum, position) => sum + Math.abs(n(position.notional)), 0),
      state: status,
      reason,
      drawdown,
      dayNet,
      weekNet,
      multiplier: status === 'NORMAL' ? 1 : status === 'REDUCED_RISK' ? 0.75 : status === 'CAPITAL_PRESERVATION' ? 0.5 : 0
    };
  }

  exposure(opportunity, policy, portfolio, positions, featureMap) {
    let correlatedRisk = 0;
    let maxCorrelation = 0;
    const pairs = [];
    for (const position of positions) {
      const value = correlation(featureMap.get(opportunity.symbol)?.['1h']?.returns, featureMap.get(position.symbol)?.['1h']?.returns);
      const sameDirection = position.side === opportunity.direction;
      pairs.push({ symbol: position.symbol, correlation: Number(value.toFixed(4)), sameDirection, riskUsd: positionRisk(position) });
      if (sameDirection && value >= n(policy.correlationThreshold ?? 0.7)) {
        correlatedRisk += positionRisk(position);
        maxCorrelation = Math.max(maxCorrelation, value);
      }
    }
    return {
      correlatedRisk,
      maxCorrelation,
      directionRisk: n(opportunity.direction === 'LONG' ? portfolio.longRisk : portfolio.shortRisk),
      strategyRisk: n(portfolio.strategyRisk?.[opportunity.strategy]),
      pairs
    };
  }

  plan(opportunity, policy, portfolio, positions, featureMap, exchange = {}) {
    const reject = (reason, detail, extra = {}) => ({ accepted: false, reason, detail, ...extra });
    if (portfolio.state === 'RISK_LOCKED') return reject('RISK_LOCKED', portfolio.reason);
    if (positions.length >= n(policy.maxOpenPositions)) return reject('REJECTED_EXPOSURE', 'Límite de posiciones abiertas.');
    if (positions.some(position => position.symbol === opportunity.symbol)) return reject('REJECTED_EXPOSURE', 'Ya existe una posición en este contrato.');
    if (opportunity.validUntil < Date.now()) return reject('EXPIRED', 'La oportunidad venció.');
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
    if (exposure.directionRisk >= directionCap) return reject('REJECTED_EXPOSURE', 'Presupuesto direccional agotado.', { exposure });
    if (exposure.strategyRisk >= strategyCap) return reject('REJECTED_EXPOSURE', 'Concentración máxima de estrategia alcanzada.', { exposure });
    if (exposure.correlatedRisk >= correlatedCap) return reject('REJECTED_CORRELATION', 'Presupuesto de riesgo correlacionado agotado.', { exposure });
    const qualityMultiplier = Math.max(0.35, Math.min(1, (n(opportunity.score) - 55) / 35));
    const volatilityMultiplier = opportunity.volatility > 2 ? 0.7 : opportunity.volatility < 0.05 ? 0.75 : 1;
    const correlationMultiplier = exposure.maxCorrelation >= n(policy.correlationThreshold ?? 0.7) ? 0.65 : 1;
    const historicalMultiplier = Math.max(0.8, Math.min(1.1, n(opportunity.historicalMultiplier) || 1));
    const liquidityMultiplier = opportunity.spreadPct > n(policy.maxSpreadPct) * 0.65 ? 0.8 : 1;
    const requestedPct = n(policy.maxRiskPerTradePct) * qualityMultiplier * volatilityMultiplier * correlationMultiplier * portfolio.multiplier * historicalMultiplier * liquidityMultiplier;
    const riskUsd = Math.min(portfolio.riskBasis * requestedPct / 100, portfolio.availableRisk, Math.max(0, directionCap - exposure.directionRisk), Math.max(0, strategyCap - exposure.strategyRisk), Math.max(0, correlatedCap - exposure.correlatedRisk), symbolCap);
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

  validatePostFill({ opportunity, op, fillPrice, quantity, leverage, policy, portfolio, positions, featureMap, exchange = {} }) {
    const candidate = opportunity || op;
    const actualNotional = n(fillPrice) * n(quantity);
    const actualRisk = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) * n(quantity);
    const actualStopPct = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) / n(fillPrice);
    const margin = actualNotional / n(leverage);
    const exposure = this.exposure(candidate, policy, portfolio, positions, featureMap);
    const violations = [];
    const perTrade = portfolio.riskBasis * n(policy.maxRiskPerTradePct) / 100;
    const total = portfolio.riskBasis * n(policy.maxTotalOpenRiskPct) / 100;
    const directionCap = portfolio.riskBasis * n(policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const strategyCap = portfolio.riskBasis * n(policy.maxStrategyRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const correlatedCap = portfolio.riskBasis * n(policy.maxCorrelatedRiskPct ?? policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const symbolCap = portfolio.riskBasis * n(policy.maxSymbolRiskPct ?? policy.maxRiskPerTradePct) / 100;
    const limits = exchangeLimits(exchange, actualNotional);
    const minQty = n(limits.lot?.minQty);
    const maxQty = n(limits.lot?.maxQty || Number.MAX_VALUE);
    const maintenance = n(limits.bracket?.maintMarginRatio || limits.bracket?.maintMarginRate || 0.005);
    const liquidationDistance = Math.max(0, 1 / n(leverage) - maintenance);
    if (positions.length + 1 > n(policy.maxOpenPositions)) violations.push('MAX_POSITIONS');
    if (positions.some(position => position.symbol === candidate.symbol)) violations.push('SYMBOL_CONCENTRATION');
    if (actualRisk > perTrade + 1e-8 || actualRisk > symbolCap + 1e-8) violations.push('MAX_RISK_PER_TRADE');
    if (portfolio.openRisk + actualRisk > total + 1e-8) violations.push('MAX_TOTAL_OPEN_RISK');
    if (exposure.directionRisk + actualRisk > directionCap + 1e-8) violations.push('MAX_DIRECTIONAL_RISK');
    if (exposure.strategyRisk + actualRisk > strategyCap + 1e-8) violations.push('MAX_STRATEGY_RISK');
    if (exposure.correlatedRisk + actualRisk > correlatedCap + 1e-8) violations.push('MAX_CORRELATED_RISK');
    if (margin > portfolio.freeCapital + 1e-8 || margin > portfolio.capital + 1e-8 || actualNotional > portfolio.capital * n(policy.maxLeverage) + 1e-8) violations.push('ALLOCATED_CAPITAL');
    if (n(leverage) > n(policy.maxLeverage) || limits.bracket && n(leverage) > n(limits.bracket.initialLeverage)) violations.push('MAX_LEVERAGE');
    if (limits.bracket && actualNotional >= n(limits.bracket.notionalCap)) violations.push('LEVERAGE_BRACKET_NOTIONAL');
    if (n(quantity) < minQty || n(quantity) > maxQty || actualNotional < limits.minNotional) violations.push('EXCHANGE_FILTER');
    if (actualStopPct * n(policy.liquidationSafetyMultiple ?? 1.5) >= liquidationDistance) violations.push('LIQUIDATION_SAFETY');
    return { accepted: violations.length === 0, reason: violations.length ? 'REJECTED_POST_FILL_RISK' : 'POST_FILL_RISK_OK', violations, actualEntry: fillPrice, actualNotional, actualRisk, actualRiskPct: portfolio.riskBasis ? actualRisk / portfolio.riskBasis * 100 : 0, actualStopDistancePct: actualStopPct * 100, margin, leverage, exposure, liquidationDistancePct: liquidationDistance * 100 };
  }
}

module.exports = { PortfolioRiskEngine, correlation, positionRisk };
