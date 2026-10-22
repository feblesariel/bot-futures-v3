const db = require('../models');
const { Op } = require('sequelize');
const { isExternal, externalPositionExposure, externalExposure } = require('./external-exposure');

const n = value => Number(value || 0);

function correlationDetails(a, b, minimumSample = 20) {
  // Hourly log returns are keyed by the candle opening timestamp, never by index.
  const left = new Map((a || []).filter(x => x && x.time != null && x.value != null && Number.isFinite(Number(x.time)) && Number.isFinite(Number(x.value))).map(x => [Number(x.time), Number(x.value)]));
  const right = new Map((b || []).filter(x => x && x.time != null && x.value != null && Number.isFinite(Number(x.time)) && Number.isFinite(Number(x.value))).map(x => [Number(x.time), Number(x.value)]));
  const pairs = [...right].filter(([time]) => left.has(time)).map(([time, y]) => ({ time, x: left.get(time), y })).sort((a,b) => a.time-b.time).slice(-60);
  const count = pairs.length;
  if (count < minimumSample) return { value: null, status: 'INSUFFICIENT_DATA', sample: count, minimumSample };
  const mx = pairs.reduce((s,p) => s+p.x,0)/count, my = pairs.reduce((s,p) => s+p.y,0)/count;
  let xy=0,xx=0,yy=0;
  for (const p of pairs) { xy+=(p.x-mx)*(p.y-my); xx+=(p.x-mx)**2; yy+=(p.y-my)**2; }
  if (!xx || !yy) return { value: null, status: 'INSUFFICIENT_VARIANCE', sample: count, minimumSample };
  return { value: Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy))), status: 'OK', sample: count, minimumSample, from: pairs[0].time, to: pairs.at(-1).time };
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

function exchangeQuantity(value, rawStep) {
  const step = Number(rawStep);
  const decimals = (String(rawStep).split('.')[1] || '').replace(/0+$/, '').length;
  return Number((Math.floor(value / step + 1e-9) * step).toFixed(decimals));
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
    const peak = financial ? n(financial.safetyPeakBotEquity ?? financial.peakBotEquity) : Math.max(n(record.peakEquity), botEquity);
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
    this.lastObservation={mode,settlementAsset:policy.settlementAsset||'USDT',state:status,riskLockReason,reason,at:new Date().toISOString()};
    return {
      ...financial,
      mode,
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
      pairs.push({ positionId: position.id ?? null, symbol: position.symbol, external, correlation: value === null ? null : Number(value.toFixed(4)), status: metric.status, sample: metric.sample, from: metric.from ?? null, to: metric.to ?? null, conservativeAssumption: value === null && sameDirection, sameDirection, includedInCorrelatedRisk: sameDirection && (value === null || value >= n(policy.correlationThreshold ?? 0.7)), riskUsd: risk });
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
    if((exchange.mode??portfolio.mode)==='PAPER'){
      const entry=require('./paper-costs').projectedPaperFill(opportunity,policy).entry;
      const stop=n(opportunity.stopPrice||opportunity.invalidationPrice),target=n(opportunity.referenceTarget??opportunity.targetCandidates?.[0]);
      const rr=(target-entry)*(opportunity.direction==='LONG'?1:-1)/Math.abs(entry-stop);
      opportunity={...opportunity,entryReference:entry,invalidationPrice:stop,expectedRR:rr,scoreExpectedRR:rr};
    }
    const reject = (reason, detail, extra = {}) => ({ accepted: false, reason, detail, ...extra });
    if (positions.some(p => p.symbol === opportunity.symbol && isExternal(p))) return reject('REJECTED_EXTERNAL_POSITION_CONFLICT', 'Existe una posición externa en este contrato. V3 no combinará su entrada con ella.', { riskLockReason: 'EXTERNAL_POSITION_CONFLICT' });
    if (portfolio.state === 'RISK_LOCKED') return reject('RISK_LOCKED', portfolio.reason, { riskLockReason: portfolio.riskLockReason });
    if (positions.filter(p => !isExternal(p)).length >= n(policy.maxOpenPositions)) return reject('REJECTED_MAX_POSITIONS', 'Límite de posiciones propias abiertas.', { riskLockReason: 'MAX_POSITIONS' });
    if (positions.some(position => position.symbol === opportunity.symbol)) return reject('REJECTED_SYMBOL_CONCENTRATION', 'Ya existe una posición en este contrato.');
    if (!Number.isFinite(Number(opportunity.validUntil)) || opportunity.validUntil <= now) return reject('EXPIRED', 'La oportunidad venció o no tiene vencimiento válido.');
    if (opportunity.spreadPct > n(policy.maxSpreadPct)) return reject('REJECTED_SPREAD', 'Spread superior al permitido.');
    if (Math.abs(opportunity.funding) > n(policy.maxFundingAbs ?? 0.002)) return reject('REJECTED_FUNDING', 'Funding extremo.');
    const economicRule=require('./live-fees').criterion(policy,opportunity.strategy);
    // Risk sizes the already evaluated plan; it does not introduce another
    // geometric quality floor. Full cost admission is checked on the final size.
    if(!['NET_GAIN_LOSS','WEIGHTED_EXIT_PLAN_POSITIVE_NET'].includes(economicRule.kind)&&(opportunity.scoreExpectedRR??opportunity.expectedRR) < (policy.minRiskReward??require('./policy').defaults.minRiskReward)) return reject('REJECTED_LOW_RR', 'Relación beneficio/riesgo insuficiente.');
    const stopPct = Math.abs(opportunity.entryReference - opportunity.invalidationPrice) / opportunity.entryReference;
    if (![opportunity.entryReference, opportunity.invalidationPrice, portfolio.riskBasis, policy.maxLeverage].every(v => Number.isFinite(Number(v)) && Number(v) > 0) || !Number.isInteger(Number(policy.maxLeverage)) || !Number.isFinite(Number(opportunity.expectedRR))) return reject('REJECTED_RISK', 'Entradas de sizing inválidas.');
    if (![portfolio.freeCapital, portfolio.capital].every(v => v != null && Number.isFinite(Number(v)) && Number(v) >= 0)) return reject('REJECTED_RISK', 'Capital de sizing ausente o inválido.');
    if (opportunity.direction === 'LONG' ? opportunity.invalidationPrice >= opportunity.entryReference : opportunity.direction !== 'SHORT' || opportunity.invalidationPrice <= opportunity.entryReference) return reject('REJECTED_RISK', 'El Stop Loss no está del lado de invalidación.');
    if (stopPct < 0.001 || stopPct > 0.15) return reject('REJECTED_RISK', 'Distancia al Stop Loss fuera de rango seguro.');
    const exposure = this.exposure(opportunity, policy, portfolio, positions, featureMap);
    const directionCap = portfolio.riskBasis * n(policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const strategyCap = portfolio.riskBasis * n(policy.maxStrategyRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const correlatedCap = portfolio.riskBasis * n(policy.maxCorrelatedRiskPct ?? policy.maxDirectionalRiskPct ?? policy.maxTotalOpenRiskPct) / 100;
    const symbolCap = portfolio.riskBasis * n(policy.maxSymbolRiskPct ?? policy.maxRiskPerTradePct) / 100;
    const external = portfolio.externalExposure;
    const accountDirectionRemaining = external?.count ? external.limits.directionalRisk - exposure.directionRisk - exposure.externalDirectionRisk : Infinity;
    const accountCorrelationRemaining = external?.count ? external.limits.correlatedRisk - exposure.correlatedRisk - exposure.externalCorrelatedRisk : Infinity;
    const scalp=require('./scalping'),minimumScore=require('./policy').strategyMinScore(policy,opportunity.strategy);
    if(n(opportunity.score)<minimumScore)return reject('REJECTED_LOW_SCORE','Calidad inferior al mínimo estratégico.');
    const qualityMultiplier = scalp.qualityMultiplier(n(opportunity.score),minimumScore);
    const volatilityMultiplier = opportunity.volatility > 2 ? 0.7 : opportunity.volatility < 0.05 ? 0.75 : 1;
    const correlationMultiplier = exposure.maxCorrelation >= n(policy.correlationThreshold ?? 0.7) ? 0.65 : 1;
    const historicalMultiplier = Math.max(0.8, Math.min(1.1, n(opportunity.historicalMultiplier) || 1));
    const liquidityMultiplier = opportunity.spreadPct > n(policy.maxSpreadPct) * 0.65 ? 0.8 : 1;
    const requestedPct = n(policy.maxRiskPerTradePct) * qualityMultiplier * volatilityMultiplier * correlationMultiplier * portfolio.multiplier * historicalMultiplier * liquidityMultiplier;
    const requestedRiskUsd = portfolio.riskBasis * requestedPct / 100;
    const budgets = {
      MAX_RISK_PER_TRADE: portfolio.riskBasis * n(policy.maxRiskPerTradePct) / 100,
      MAX_TOTAL_OPEN_RISK: Math.max(0, portfolio.availableRisk),
      MAX_DIRECTIONAL_RISK: Math.max(0, directionCap - exposure.directionRisk),
      MAX_STRATEGY_RISK: Math.max(0, strategyCap - exposure.strategyRisk),
      MAX_SYMBOL_RISK: symbolCap,
      MAX_CORRELATED_RISK: Math.max(0, correlatedCap - exposure.correlatedRisk),
      ...(external?.count ? { EXTERNAL_EXPOSURE: external.availableAccountRisk, DIRECTIONAL_EXPOSURE: accountDirectionRemaining, CORRELATED_EXTERNAL_EXPOSURE: accountCorrelationRemaining } : {}),
    };
    const sizing = {
      version: '3.5', riskBasis: portfolio.riskBasis, maxRiskPerTradePct: n(policy.maxRiskPerTradePct),
      riskBeforeMultipliersUsd: portfolio.riskBasis * n(policy.maxRiskPerTradePct) / 100,
      requestedRiskUsd, requestedRiskPct: requestedPct, stopFraction: stopPct,
      requestedNotional: requestedRiskUsd / stopPct,
      multipliers: { quality: qualityMultiplier, volatility: volatilityMultiplier, correlation: correlationMultiplier, drawdown: portfolio.multiplier, historical: historicalMultiplier, liquidity: liquidityMultiplier },
      budgets, freeCapital: portfolio.freeCapital, authorizedRiskUsd: 0, effectiveRiskPct: 0,
      effectiveRiskFraction: 0, minimumEffectiveRiskFraction: n(policy.minimumEffectiveRiskFraction ?? 0.5),
      bindingConstraint: 'REQUESTED_RISK', bindingConstraints: [],
    };
    const capped = Math.min(requestedRiskUsd, ...Object.values(budgets));
    if (!Number.isFinite(capped) || !(requestedRiskUsd > 0) || Object.values(budgets).some(v => !Number.isFinite(v))) return reject('REJECTED_RISK', 'Presupuestos de sizing inválidos.', { exposure, sizing });
    const riskUsd = Math.max(0, capped);
    sizing.portfolioAuthorizedRiskUsd = riskUsd;
    sizing.bindingConstraints = Object.keys(budgets).filter(key => budgets[key] <= requestedRiskUsd && Math.abs(budgets[key] - riskUsd) < 1e-8);
    sizing.bindingConstraint = sizing.bindingConstraints[0] || 'REQUESTED_RISK';
    const residual = () => {
      if(sizing.depthSizing)sizing.depthSizing.finalReason='REJECTED_INSUFFICIENT_MEANINGFUL_RISK';
      return reject('REJECTED_INSUFFICIENT_MEANINGFUL_RISK', `El portfolio concede ${(sizing.effectiveRiskFraction * 100).toFixed(2)}% del riesgo solicitado; mínimo ${(sizing.minimumEffectiveRiskFraction * 100).toFixed(0)}%. Limitante: ${sizing.bindingConstraint}.`, { riskLockReason: 'INSUFFICIENT_MEANINGFUL_RISK', exposure, sizing });
    };
    sizing.authorizedRiskUsd = riskUsd;
    sizing.effectiveRiskPct = riskUsd / portfolio.riskBasis * 100;
    sizing.effectiveRiskFraction = riskUsd / requestedRiskUsd;
    if (riskUsd <= 0) return reject(sizing.bindingConstraint === 'MAX_DIRECTIONAL_RISK' ? 'REJECTED_DIRECTIONAL_RISK' : sizing.bindingConstraint === 'MAX_STRATEGY_RISK' ? 'REJECTED_STRATEGY_RISK' : sizing.bindingConstraint === 'MAX_CORRELATED_RISK' ? 'REJECTED_CORRELATION' : 'REJECTED_RISK_BUDGET', 'Presupuesto de riesgo agotado.', { exposure, sizing, riskLockReason: sizing.bindingConstraint });
    if (sizing.effectiveRiskFraction + 1e-10 < sizing.minimumEffectiveRiskFraction) return residual();
    let notional = riskUsd / stopPct;
    const depth=opportunity.executionLiquidity;
    if(depth?.sizingModel==='PUBLIC_DEPTH_CAPPED_QUANTITY_V1'){
      const {staleMs}=require('../config');
      if(!depth.accepted||depth.direction!==opportunity.direction||![depth.at,depth.quantity,depth.maximumExecutableQuantity].every(Number.isFinite)||
        now-depth.at>staleMs||depth.at>now+1000||!(depth.quantity>0)||depth.quantity>depth.maximumExecutableQuantity)
        return reject('REJECTED_EXECUTION_LIQUIDITY','La autorización de profundidad no es vigente o coherente.',{exposure,sizing});
      const requestedQuantity=notional/opportunity.entryReference;
      notional=Math.min(notional,depth.quantity*opportunity.entryReference);
      sizing.depthSizing={observedAt:depth.at,visibleDepthNotional:depth.visibleDepthNotional,visibleQuantity:depth.visibleQuantity,
        requestedQuantity:depth.requestedQuantity,riskRequestedQuantity:requestedQuantity,maximumExecutableQuantity:depth.maximumExecutableQuantity,
        authorizedDepthQuantity:depth.quantity,maxParticipation:depth.maxParticipation,maxSlippagePct:depth.maxSlippagePct};
      if(notional<riskUsd/stopPct){sizing.bindingConstraint='EXECUTABLE_DEPTH';sizing.bindingConstraints.push('EXECUTABLE_DEPTH');}
    }
    const allocation=scalp.marginAllocation(policy,portfolio,positions.filter(p=>!isExternal(p)).length);
    sizing.marginAllocation=allocation;
    const free = allocation.budget;
    let leverage = 1;
    while (notional / leverage > free && leverage < n(policy.maxLeverage)) leverage += 1;
    if (notional / leverage > free) {
      notional = free * n(policy.maxLeverage);
      leverage = n(policy.maxLeverage);
      sizing.bindingConstraint = 'AVAILABLE_CAPITAL';
      sizing.bindingConstraints.push('AVAILABLE_CAPITAL');
    }
    let limits = exchangeLimits(exchange, notional);
    if (exchange.brackets?.length && !limits.bracket) return reject('REJECTED_RISK', 'Nocional fuera de los brackets confirmados.', { exposure, sizing });
    if (limits.bracket && leverage > n(limits.bracket.initialLeverage)) {
      leverage = n(limits.bracket.initialLeverage);
      if (notional / leverage > free) {
        notional = free * leverage;
        sizing.bindingConstraint = 'LEVERAGE_BRACKET';
        sizing.bindingConstraints.push('LEVERAGE_BRACKET');
        limits = exchangeLimits(exchange, notional);
      }
    }
    sizing.budgets.AVAILABLE_CAPITAL = free * leverage * stopPct;
    Object.assign(sizing, { authorizedRiskUsd: notional * stopPct, effectiveRiskPct: notional * stopPct / portfolio.riskBasis * 100, effectiveRiskFraction: notional * stopPct / requestedRiskUsd, authorizedNotional: notional, leverage, margin: notional / leverage });
    if (notional / leverage > free || leverage > n(policy.maxLeverage) || notional <= 0) return reject('REJECTED_INSUFFICIENT_CAPITAL', 'Capital o leverage disponible insuficiente.', { exposure, sizing });
    const maintenance = n(limits.bracket?.maintMarginRatio || limits.bracket?.maintMarginRate || 0.005);
    const step = n(limits.lot?.stepSize || 0.001);
    const minQty = n(limits.lot?.minQty);
    const maxQty = n(limits.lot?.maxQty || Number.MAX_VALUE);
    let quantity = exchangeQuantity(notional / opportunity.entryReference, limits.lot?.stepSize || '0.001');
    // Decimal-step tolerance must never round above a public quantity proof.
    if(sizing.depthSizing&&quantity>depth.quantity)quantity=exchangeQuantity(Math.max(0,quantity-step),limits.lot?.stepSize||'0.001');
    const actualNotional = quantity * opportunity.entryReference;
    const actualRisk = actualNotional * stopPct;
    // Quantization can make a lower leverage sufficient. Never keep a larger
    // integer merely because the unrounded proposal required it.
    leverage = Math.max(1, Math.ceil(actualNotional / Math.max(free, 1e-12) - 1e-10));
    const margin = actualNotional / leverage;
    Object.assign(sizing, { authorizedRiskUsd: actualRisk, effectiveRiskPct: actualRisk / portfolio.riskBasis * 100, effectiveRiskFraction: actualRisk / requestedRiskUsd, authorizedNotional: actualNotional, quantity, leverage, margin, quantizationRiskReductionUsd: notional * stopPct - actualRisk });
    if(sizing.depthSizing)Object.assign(sizing.depthSizing,{finalQuantity:quantity,reductionQuantity:Math.max(0,sizing.depthSizing.requestedQuantity-quantity),
      reduced:quantity<sizing.depthSizing.requestedQuantity,finalReason:'RISK_SIZING_APPROVED'});
    if (sizing.bindingConstraint === 'REQUESTED_RISK' && sizing.quantizationRiskReductionUsd > 1e-8) sizing.bindingConstraint = 'EXCHANGE_STEP_SIZE';
    if (sizing.effectiveRiskFraction + 1e-10 < sizing.minimumEffectiveRiskFraction) return residual();
    if (stopPct * n(policy.liquidationSafetyMultiple ?? 1.5) >= Math.max(0, 1 / leverage - maintenance)) return reject('REJECTED_LIQUIDATION_SAFETY', 'El Stop Loss no conserva distancia segura respecto de liquidación aproximada.', { exposure, sizing });
    if (quantity < minQty || quantity > maxQty || actualNotional < limits.minNotional) return reject('REJECTED_EXCHANGE_FILTER', 'Cantidad fuera de mínimos/máximos de Binance.', { exposure, sizing });
    if (actualRisk > riskUsd + 1e-8 || actualNotional > portfolio.capital * n(policy.maxLeverage) || margin > free + 1e-8) return reject('REJECTED_RISK', 'La cantidad cuantizada excedería límites duros.', { exposure, sizing });
    return { accepted: true, quantity, notional: actualNotional, margin, leverage, riskUsd: actualRisk, riskPct: actualRisk / portfolio.riskBasis * 100, stopDistancePct: stopPct * 100, qualityMultiplier, volatilityMultiplier, correlationMultiplier, drawdownMultiplier: portfolio.multiplier, historicalMultiplier, liquidityMultiplier, exposure, sizing, reason: `Riesgo solicitado ${requestedRiskUsd.toFixed(4)}, autorizado ${actualRisk.toFixed(4)} (${sizing.bindingConstraint}); leverage mínimo ${leverage}x.` };
  }

  prepareAdmissionPlan(op, plan, policy, portfolio, positions, featureMap, exchange = {}) {
    if (!plan.accepted) return plan;
    const mode=exchange.mode??portfolio.mode??'LIVE';
    const economic = require('./live-fees').economicViability(op, policy, {mode,quantity:plan.quantity,liquidity:op.executionLiquidity,feeEstimate:exchange.accountCapabilities?.feeEstimate,exchange});
    if(!economic.accepted)return {...plan,accepted:false,reason:economic.reason,economicViability:economic.evidence};
    const cost = {price:economic.evidence.expectedEntryPrice,model:'CANONICAL_ADMISSION',feeRatePct:economic.evidence.feeRatePct};
    const fill = cost.price, stop = n(op.stopPrice || op.invalidationPrice), unit = Math.abs(fill - stop);
    const debitPerQty = fill * cost.feeRatePct / 100 + Math.max(0, (fill - op.entryReference) * (op.direction === 'LONG' ? 1 : -1));
    const exposure = this.exposure(op, policy, portfolio, positions, featureMap);
    const budgetBase = Math.min(n(portfolio.riskBasis), n(portfolio.capital), n(portfolio.botEquity ?? portfolio.capital), n(portfolio.accountEquity ?? portfolio.capital));
    const caps = [
      ['MAX_RISK_PER_TRADE', n(policy.maxRiskPerTradePct), 0],
      ['MAX_TOTAL_OPEN_RISK', n(policy.maxTotalOpenRiskPct), n(portfolio.openRisk)],
      ['MAX_DIRECTIONAL_RISK', n(policy.maxDirectionalRiskPct), exposure.directionRisk],
      ['MAX_STRATEGY_RISK', n(policy.maxStrategyRiskPct), exposure.strategyRisk],
      ['MAX_SYMBOL_RISK', n(policy.maxSymbolRiskPct), 0],
      ['MAX_CORRELATED_RISK', n(policy.maxCorrelatedRiskPct), exposure.correlatedRisk],
    ];
    // q*stopUnit <= (basis - q*knownDebit)*cap - existingRisk.
    // Solving for q reserves entry commission + adverse mark without relaxing
    // the cap. Both adapters reserve the same public VWAP and conservative admission fee.
    const bounds = caps.map(([key,pct,used]) => [key, Math.max(0,budgetBase*pct/100-used)/(unit+debitPerQty*pct/100)]);
    if(mode==='PAPER')bounds.push(['AUTHORIZED_RISK',plan.riskUsd/unit]);
    const limits = exchangeLimits(exchange, plan.notional);
    const step = n(limits.lot?.stepSize || 0.001);
    let qty = plan.quantity, constraint = plan.sizing.bindingConstraint;
    for (const [key,maximum] of bounds) if(maximum<qty){qty=maximum;constraint=key;}
    const capitalQty = Math.max(0,Math.min(n(portfolio.freeCapital),n(portfolio.capital)-n(portfolio.usedMargin))) / (fill/plan.leverage+debitPerQty);
    if(capitalQty<qty){qty=capitalQty;constraint='AVAILABLE_CAPITAL';}
    {
      const allocation=require('./scalping').marginAllocation(policy,portfolio,positions.filter(p=>!isExternal(p)).length);
      const reserve=allocation.reserveFraction,target=allocation.targetFraction;
      const prudent=Math.min(Math.max(0,n(portfolio.freeCapital)-budgetBase*reserve)/(fill/plan.leverage+debitPerQty*(1-reserve)),budgetBase*target/(fill/plan.leverage+debitPerQty*target));
      if(prudent<qty){qty=prudent;constraint='PRUDENT_MARGIN_RESERVE';}
    }
    qty = exchangeQuantity(qty,limits.lot?.stepSize||exchange.step);
    const authorizedRiskUsd = (mode==='PAPER'?unit:Math.abs(op.entryReference-stop))*qty;
    const sizing = {...plan.sizing,bindingConstraint:constraint,authorizedRiskUsd,effectiveRiskPct:authorizedRiskUsd/portfolio.riskBasis*100,effectiveRiskFraction:authorizedRiskUsd/plan.sizing.requestedRiskUsd,
      quantity:qty,authorizedNotional:qty*(mode==='PAPER'?fill:op.entryReference),estimatedEntryCost:cost,estimatedPostFillRiskUsd:qty*unit,estimatedEquityDebit:qty*debitPerQty,estimatedPostFillBudgetByConstraint:Object.fromEntries(bounds.map(([key,value])=>[key,value*unit])),
      executionCostRiskReductionUsd:plan.riskUsd-authorizedRiskUsd};
    sizing.bindingConstraints = [...new Set([...sizing.bindingConstraints,constraint])];
    if(sizing.depthSizing)sizing.depthSizing={...sizing.depthSizing,finalQuantity:qty,
      reductionQuantity:Math.max(0,sizing.depthSizing.requestedQuantity-qty),
      finalReason:sizing.effectiveRiskFraction+1e-10<sizing.minimumEffectiveRiskFraction?'REJECTED_INSUFFICIENT_MEANINGFUL_RISK':'COST_RESERVED_SIZING_APPROVED'};
    if(sizing.effectiveRiskFraction+1e-10<sizing.minimumEffectiveRiskFraction) return {accepted:false,reason:'REJECTED_INSUFFICIENT_MEANINGFUL_RISK',riskLockReason:'INSUFFICIENT_MEANINGFUL_RISK',detail:'El riesgo restante después de reservar costos de admisión no conserva la fracción mínima solicitada.',exposure,sizing};
    const leverage=plan.leverage;
    const sizingPrice=mode==='PAPER'?fill:op.entryReference;
    Object.assign(sizing,{leverage,margin:qty*sizingPrice/leverage});
    const result={...plan,quantity:qty,notional:qty*sizingPrice,margin:sizing.margin,leverage,riskUsd:authorizedRiskUsd,riskPct:sizing.effectiveRiskPct,sizing};
    const checked=this.validatePostFill({op:{...op,referenceTarget:economic.evidence.targetPrice,targetCandidates:[economic.evidence.targetPrice]},plan:result,fillPrice:fill,quantity:qty,leverage,entryCommission:fill*qty*cost.feeRatePct/100,policy,portfolio,positions,featureMap,exchange});
    if(!checked.accepted)return {...result,accepted:false,reason:checked.reason,detail:`Admisión estimada insegura: ${checked.violations.join(', ')}.`,estimatedPostFill:checked};
    return {...result,estimatedPostFill:checked,reason:`Riesgo solicitado ${sizing.requestedRiskUsd.toFixed(4)}, autorizado ${authorizedRiskUsd.toFixed(4)} (${constraint}); costos de admisión reservados; leverage mínimo ${leverage}x.`};
  }

  validatePostFill({ opportunity, op, fillPrice, quantity, leverage, policy, portfolio, positions, featureMap, exchange = {}, entryCommission = 0, plan = null }) {
    const candidate = opportunity || op;
    const actualNotional = n(fillPrice) * n(quantity);
    const actualRisk = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) * n(quantity);
    const actualStopPct = Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice)) / n(fillPrice);
    const margin = actualNotional / n(leverage);
    const target = n(candidate.referenceTarget??candidate.targetCandidates?.[0]);
    const actualRR = Math.abs(target - n(fillPrice)) / Math.abs(n(fillPrice) - n(candidate.stopPrice || candidate.invalidationPrice));
    // Commission and an adverse fill-to-reference mark consume equity at once.
    // Recheck the existing limits against the net budget; never expand them.
    const markLoss = Math.max(0, (n(fillPrice) - n(candidate.entryReference)) * (candidate.direction === 'LONG' ? 1 : -1) * n(quantity));
    const equityDebit = Math.max(0, n(entryCommission)) + markLoss;
    const capitalAfterFill = Math.max(0, Math.min(n(portfolio.capital), n(portfolio.botEquity ?? portfolio.capital) - equityDebit, n(portfolio.accountEquity ?? portfolio.capital) - equityDebit));
    const riskBasisAfterFill = Math.min(n(portfolio.riskBasis), capitalAfterFill);
    const freeAfterFill = Math.max(0, Math.min(n(portfolio.freeCapital) - equityDebit, capitalAfterFill - n(portfolio.usedMargin)));
    const exposure = this.exposure(candidate, policy, portfolio, positions, featureMap);
    const violations = [];
    const economicRule=require('./live-fees').criterion(policy,candidate.strategy);
    // The common pre-POST authority admits W/L on the final projected size.
    // Once filled, W/L deterioration is diagnostic, not an automatic financial
    // liquidation. Stop side, target side and all monetary caps remain hard.
    const economicValid=['NET_GAIN_LOSS','WEIGHTED_EXIT_PLAN_POSITIVE_NET'].includes(economicRule.kind)
      ? actualRR>0
      : actualRR >= (policy.minRiskReward??require('./policy').defaults.minRiskReward);
    if (!(target > 0) || (candidate.direction === 'LONG' ? target <= n(fillPrice) : target >= n(fillPrice)) || !Number.isFinite(actualRR) || !economicValid) violations.push('INVALID_TARGET_OR_RR');
    if (actualStopPct < 0.001 || actualStopPct > 0.15) violations.push('INVALID_STOP_DISTANCE');
    if (portfolio.state === 'RISK_LOCKED') violations.push('RISK_LOCKED');
    const requestedRiskUsd = plan?.sizing?.requestedRiskUsd;
    if (requestedRiskUsd > 0 && actualRisk / requestedRiskUsd + 1e-10 < n(policy.minimumEffectiveRiskFraction ?? 0.5)) violations.push('INSUFFICIENT_MEANINGFUL_RISK');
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
    if (actualRisk > perTrade + 1e-8) violations.push('MAX_RISK_PER_TRADE');
    if (actualRisk > symbolCap + 1e-8) violations.push('MAX_SYMBOL_RISK');
    if (portfolio.openRisk + actualRisk > total + 1e-8) violations.push('MAX_TOTAL_OPEN_RISK');
    if (exposure.directionRisk + actualRisk > directionCap + 1e-8) violations.push('MAX_DIRECTIONAL_RISK');
    if (exposure.strategyRisk + actualRisk > strategyCap + 1e-8) violations.push('MAX_STRATEGY_RISK');
    if (exposure.correlatedRisk + actualRisk > correlatedCap + 1e-8) violations.push('MAX_CORRELATED_RISK');
    if (margin > freeAfterFill + 1e-8 || margin > capitalAfterFill + 1e-8 || actualNotional > capitalAfterFill * n(policy.maxLeverage) + 1e-8) violations.push('OPERATING_CAPITAL');
    if(require('./historical-policy').hasPrudentMargin(policy)&&margin>require('./scalping').marginBudget(policy,{...portfolio,capital:capitalAfterFill,freeCapital:freeAfterFill},positions.filter(p=>!isExternal(p)).length)+1e-8)violations.push('PRUDENT_MARGIN_RESERVE');
    if (n(leverage) > n(policy.maxLeverage) || limits.bracket && n(leverage) > n(limits.bracket.initialLeverage)) violations.push('MAX_LEVERAGE');
    if (limits.bracket && actualNotional >= n(limits.bracket.notionalCap)) violations.push('LEVERAGE_BRACKET_NOTIONAL');
    if (exchange.brackets?.length && !limits.bracket) violations.push('LEVERAGE_BRACKET_NOTIONAL');
    if (n(quantity) < minQty || n(quantity) > maxQty || actualNotional < limits.minNotional) violations.push('EXCHANGE_FILTER');
    if (actualStopPct * n(policy.liquidationSafetyMultiple ?? 1.5) >= liquidationDistance) violations.push('LIQUIDATION_SAFETY');
    return { accepted: violations.length === 0, reason: violations.length ? 'REJECTED_POST_FILL_RISK' : 'POST_FILL_RISK_OK', violations, requestedRiskUsd: requestedRiskUsd ?? null, effectiveRiskFraction: requestedRiskUsd > 0 ? actualRisk / requestedRiskUsd : null, actualEntry: fillPrice, actualNotional, actualRisk, actualRiskPct: riskBasisAfterFill ? actualRisk / riskBasisAfterFill * 100 : 0, actualStopDistancePct: actualStopPct * 100, margin, leverage, exposure, equityDebit, capitalAfterFill, riskBasisAfterFill, liquidationDistancePct: liquidationDistance * 100 };
  }
}

module.exports = { PortfolioRiskEngine, correlation, correlationDetails, positionRisk, exchangeQuantity };
