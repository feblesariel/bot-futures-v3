// Necessary price feasibility, never an order authorization. Pure and bounded:
// no IO, quantity search, stop adjustment or target search.
const fees = require('./live-fees');
const costs = require('./paper-costs');
const VERSION = 'STRUCTURAL_NET_OUTCOME_WINDOW_V3';

function boundary(op, state = op.microEntry || {}) {
  const milestone = op.strategy === 'TREND_PULLBACK' ? (op.setupTrace?.correctionObservedAt??op.setupTrace?.recoveryEventAt) :
    op.strategy === 'MEAN_REVERSION' ? op.meanReversionEvidence?.at :
      Number.isFinite(op.breakoutEvidence?.rangeKnownAt)&&op.breakoutEvidence.rangeKnownAt<=op.timestamp?op.breakoutEvidence.rangeKnownAt:op.timestamp;
  return { after: Math.max(Number(milestone || 0), state.startedAt || 0, state.retestAt || 0, state.rearmAt || 0),
    closeAfter: true, openAfter: state.rearmAt || 0,
    structureClosedAt: op.strategy === 'TREND_PULLBACK' ? Number(op.localSetup?.structureClosedAt || 0) : 0,
    expiresAt: op.validUntil };
}

function solve(op, features, policy, now, options = {}) {
  const rules = policy.strategyPolicies?.[op.strategy], sign = op.direction === 'LONG' ? 1 : op.direction === 'SHORT' ? -1 : 0;
  const frame = features?.['5m'], atr = Number(frame?.atr), stop = Number(op.stopPrice), target = Number(op.referenceTarget ?? op.targetCandidates?.[0]);
  const reference = Number(options.referencePrice ?? frame?.close ?? op.entryReference);
  const rule=fees.criterion(policy,op.strategy), outcomeCriterion=rule.kind==='NET_GAIN_LOSS';
  const minimum = Number(policy.minRiskReward), netMinimum = options.analysisNetMinimum ?? rule.minimum;
  const invalid = reason => ({ version: VERSION, at: now, status: 'INCOMPLETE', reason, nonempty: false, current: false, admission: false });
  if (!sign || !rules || ![atr, stop, target, reference, netMinimum].every(v => Number.isFinite(v) && v > 0) || (!outcomeCriterion&&(!Number.isFinite(minimum)||minimum<1.5)))
    return invalid('ENTRY_WINDOW_INPUT_INVALID');
  const context = options.analysisCostFloor ? { ...op, spreadPct: 0, quoteVolume: 5e7, volatility: 0 } :
    { ...op, volatility: Number(frame?.atrPct ?? op.volatility) };
  if (![context.spreadPct, context.quoteVolume ?? context.liquidity, context.volatility].every(v => v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0))
    return invalid('ENTRY_WINDOW_COST_CONTEXT_MISSING');
  const fee = fees.liveFeeEstimate(null, policy.liveFeeEstimatePct, now);
  const rate = Math.max(fee.ratePct, Number(options.feeEstimate?.ratePct || 0)) / 100;
  const reserve = costs.exitSlippageReserve({ ...context, referenceTarget: target }, policy, 1, now);
  const exitRate = reserve.ratePct / 100;
  const coefficients = fees.exitPlanCoefficients(rules, sign, stop, target, rate, exitRate);
  if (!coefficients.valid) return invalid('ECONOMIC_EXIT_PLAN_INVALID');
  let lower = 0, upper = Infinity;
  const constraints = [];
  // All conditions use a*x+b >= 0. A strict positive risk/trigger is separately
  // verified; numerical tolerances never lower the financial minimum.
  const constrain = (code, a, b) => {
    if (a > 0) lower = Math.max(lower, -b / a);
    else if (a < 0) upper = Math.min(upper, -b / a);
    else if (b < 0) { lower = Infinity; upper = -Infinity; }
    constraints.push({ code, a, b });
  };
  const minAtr = Number(rules.minLocalStopAtr), maxAtr = Number(rules.maxLocalStopAtr), maxTarget = Number(rules.maxTargetAtr5m);
  if (![minAtr, maxAtr, maxTarget].every(v => Number.isFinite(v) && v > 0)) return invalid('ENTRY_WINDOW_INPUT_INVALID');
  constrain('SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON', sign, -sign * stop - minAtr * atr);
  constrain('SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON', -sign, sign * stop + maxAtr * atr);
  // Existing financial distance limits, unchanged (0.1% through 15%).
  constrain('SCALP_STOP_BELOW_FINANCIAL_MINIMUM', sign - .001, -sign * stop);
  constrain('ENTRY_WINDOW_FINANCIAL_STOP_MAXIMUM', .15 - sign, sign * stop);
  constrain('SCALP_TARGET_TOO_DISTANT', sign, maxTarget * atr - sign * target);
  const loss=fees.outcomeCoefficients(sign,stop,rate,exitRate);
  if(outcomeCriterion){
    constrain('ENTRY_WINDOW_NET_INSUFFICIENT',coefficients.netA-netMinimum*loss.lossA,coefficients.netB-netMinimum*loss.lossB);
  }else{
    constrain('SCALP_GEOMETRY_INVALID', coefficients.grossA - minimum * sign, coefficients.grossB + minimum * sign * stop);
    constrain('ENTRY_WINDOW_NET_INSUFFICIENT', coefficients.netA - netMinimum * sign, coefficients.netB + netMinimum * sign * stop);
  }
  const recovery=require('./structural-references').recoveryBoundary(op);
  if(recovery)constrain('PULLBACK_ENTRY_OUTSIDE_RECOVERY',sign,-sign*recovery.price);
  if (coefficients.fraction > 0)
    constrain('ECONOMIC_EXIT_PLAN_INVALID', -sign * (1 + coefficients.partialR), sign * (target + coefficients.partialR * stop));
  if (op.strategy === 'BREAKOUT') {
    const level = Number(op.breakoutEvidence?.level);
    if (!Number.isFinite(level)) return invalid('ENTRY_WINDOW_INPUT_INVALID');
    constrain('SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID', sign, -sign * level - rules.minExtensionAtr * atr);
    constrain('SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID', -sign, sign * level + rules.maxExtensionAtr * atr);
  } else if (op.strategy === 'MEAN_REVERSION') {
    const setup = op.localSetup || op.featuresSnapshot?.localSetup;
    const low = Number(setup?.rangeLow), high = Number(setup?.rangeHigh), span = high - low;
    if (!(span > 0)) return invalid('ENTRY_WINDOW_INPUT_INVALID');
    constrain('SCALP_RANGE_EXTREME_LOST', 1, -low);
    constrain('SCALP_RANGE_EXTREME_LOST', -1, high);
    if (sign > 0) constrain('SCALP_RANGE_EXTREME_LOST', -1, low + span * rules.maxRangePositionLong);
    else constrain('SCALP_RANGE_EXTREME_LOST', 1, -low - span * rules.minRangePositionShort);
  }
  const projected = costs.projectedPaperFill({ ...context, entryReference: reference }, policy);
  const price = options.fillPrice ?? (options.analysisCostFloor ? reference : projected.entry);
  const risk = (price - stop) * sign;
  const grossR = (coefficients.grossA * price + coefficients.grossB) / risk;
  const netR = (coefficients.netA * price + coefficients.netB) / risk;
  const netLoss=loss.lossA*price+loss.lossB,netGain=coefficients.netA*price+coefficients.netB;
  const netGainLossRatio=netGain/netLoss;
  const violations = [...new Set(constraints.filter(c => c.a * price + c.b < 0).map(c => c.code))];
  if(Number.isFinite(op.timestamp)&&op.timestamp>now)violations.push('ENTRY_WINDOW_FUTURE_EPISODE');
  if(Number.isFinite(op.validUntil)&&now>=op.validUntil)violations.push('ENTRY_WINDOW_EPISODE_EXPIRED');
  if (risk <= 0) violations.unshift('SCALP_STOP_INVALIDATED');
  if(recovery&&(price-recovery.price)*sign<=0)violations.push('PULLBACK_ENTRY_OUTSIDE_RECOVERY');
  if ((target - price) * sign <= 0) violations.unshift('ENTRY_WINDOW_TARGET_PRICE_INVALID');
  if (!(reference > 0 && price > 0 && risk > 0) || ![grossR, netR].every(Number.isFinite)) violations.push('ENTRY_WINDOW_INPUT_INVALID');
  if (!outcomeCriterion&&grossR < minimum && !violations.includes('SCALP_GEOMETRY_INVALID')) violations.push('SCALP_GEOMETRY_INVALID');
  if ((outcomeCriterion?!(netGain>0&&netLoss>0&&netGainLossRatio>=netMinimum):netR<netMinimum) && !violations.includes('ENTRY_WINDOW_NET_INSUFFICIENT')) violations.push('ENTRY_WINDOW_NET_INSUFFICIENT');
  if(coefficients.fraction>0&&(target-((1+coefficients.partialR)*price-coefficients.partialR*stop))*sign<=0)violations.push('ECONOMIC_EXIT_PLAN_INVALID');
  const factor = costs.paperExecutionPrice(1, op.direction, policy, context).price;
  const nonempty = Number.isFinite(lower) && Number.isFinite(upper) && lower > 0 && lower <= upper;
  const current = nonempty && price >= lower && price <= upper && violations.length === 0;
  return { version: VERSION, at: now, status: !nonempty ? 'NO_FEASIBLE_ENTRY' : current ? 'PRICE_FEASIBLE' : 'WAITING_PRICE',
    nonempty, current, admission: false, lower, upper, referenceLower: lower / factor, referenceUpper: upper / factor,
    reference, projectedEntry: price, grossR, netR,netGainLossRatio,estimatedNetGainPerUnit:netGain,estimatedNetLossPerUnit:netLoss,admissionCriterion:rule,
    minimumGrossR:outcomeCriterion?null:minimum,minimumNetR:outcomeCriterion?null:netMinimum,minimumNetGainLossRatio:outcomeCriterion?netMinimum:null,
    entrySlippagePct: projected.slippagePct, feeRatePct: rate * 100, exitReservePct: reserve.ratePct,
    violations, temporal: boundary(op), omissions: 'DEPTH_QUANTITY_RISK_FUNDING_AND_NATIVE_PROTECTION_NOT_AUTHORIZED' };
}

function evaluate(op, features, policy, now = Date.now(), options = {}) {
  // Explicit allowlist: no research option can reach a production decision.
  return solve(op, features, policy, now, {fillPrice:options.fillPrice,feeEstimate:options.feeEstimate,referencePrice:options.referencePrice});
}
function triggerPrice(candle,direction,basis='CLOSED_ACCEPTANCE_PRICE') {
  return basis==='CLOSED_ACCEPTANCE_PRICE'?candle.close:direction==='LONG'?candle.high:candle.low;
}
function triggerFits(candle, direction, window, basis) {
  const price=triggerPrice(candle,direction,basis);
  return window.nonempty && (direction === 'LONG' ? price < window.referenceUpper : price > window.referenceLower);
}
function sensitivity(op, features, policy, now, thresholds = [1.5, 1.35, 1.25], {partialEvidence=false}={}) {
  return thresholds.map(minimum => ({ ...solve(op, features, policy, now, { analysisNetMinimum: minimum,analysisPartial:partialEvidence,analysisCostFloor:partialEvidence }),
    analysisOnly: true, admission: false,...(partialEvidence?{assumptions:'OPTIMISTIC_COST_LOWER_BOUND_NO_ENTRY_SLIPPAGE_NO_5M_EMA_OR_CERTIFICATE_NOT_ADMISSION'}:{}) }));
}
module.exports = { VERSION, evaluate, triggerFits, triggerPrice, boundary, sensitivity };
