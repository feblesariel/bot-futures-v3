const contract = require('./algorithm-contract');
const quality = f => Math.max(0, Math.min(100, f.emaSeparationAtr / (1 + f.emaSeparationAtr) * 50 + f.directionalEfficiency * 50));
function complete(f) {
  return !!f && ['ema20', 'ema50', 'ema20Slope', 'emaSeparationAtr', 'directionalEfficiency'].every(key => Number.isFinite(f[key])) &&
    f.emaSeparationAtr >= 0 && f.directionalEfficiency >= 0 && f.directionalEfficiency <= 1;
}
// Shared authority for detection and final admission, including supplied regimes.
function directionalContext(features, policy = {}, direction) {
  if(require('./scalping').enabled(policy))return require('./scalping').context(features,policy,direction);
  const h = features?.['1h'], four = features?.['4h'];
  if (!complete(h) || !complete(four)) return { valid: false, code: 'CONTEXT_FEATURES_INCOMPLETE' };
  const sign = direction === 'LONG' ? 1 : direction === 'SHORT' ? -1 : 0;
  const primaryValid = sign !== 0 && (h.ema20 - h.ema50) * sign > 0 && h.ema20Slope * sign > 0 &&
    h.emaSeparationAtr >= (policy.regimeMinSeparationAtr ?? .2) &&
    h.directionalEfficiency >= Math.max(policy.regimeMinEfficiency ?? .2, policy.regimeMinTimeframeEfficiency ?? .1);
  const stronglyOpposed = sign !== 0 && (four.ema20 - four.ema50) * sign < 0 &&
    four.ema20Slope * sign <= -contract.htfOppositionMinSlopePct &&
    four.emaSeparationAtr >= contract.htfOppositionMinSeparationAtr &&
    four.directionalEfficiency >= contract.htfOppositionMinEfficiency && quality(four) >= contract.htfOppositionMinQuality;
  const aligned4h = (four.ema20 - four.ema50) * sign > 0 && four.ema20Slope * sign > 0;
  return { valid: primaryValid && !stronglyOpposed, primaryValid, stronglyOpposed, aligned4h,
    quality1h: quality(h), quality4h: quality(four), efficiency1h: h.directionalEfficiency, efficiency4h: four.directionalEfficiency,
    code: !primaryValid ? 'PRIMARY_DIRECTION_INVALID' : stronglyOpposed ? 'HTF_STRONGLY_OPPOSED' : 'PASS' };
}
function classify(f, policy = {}) {
  if(require('./scalping').enabled(policy))return require('./scalping').classify(f,policy);
  const h = f?.['1h'], four = f?.['4h'];
  if (!complete(h) || !complete(four) || !Number.isFinite(h.relativeAtrPercentile) || !Number.isFinite(h.atrPct))
    return { name: 'UNCERTAIN', confidence: 0, regimeQuality: 0, evidence: ['Features incompletas.'] };
  const percentile = policy.useRelativeAtr === false ? h.atrPercentile : h.relativeAtrPercentile;
  const volatility = percentile >= 85 || h.atrPct >= 5 ? 'HIGH_VOLATILITY' : percentile <= 20 ? 'LOW_VOLATILITY' : 'NORMAL';
  const direction = h.ema20 > h.ema50 ? 'LONG' : 'SHORT', context = directionalContext(f, policy, direction);
  let name = 'UNCERTAIN';
  if (context.valid) name = direction === 'LONG' ? 'TREND_UP' : 'TREND_DOWN';
  else if (!context.stronglyOpposed && Math.abs(h.ema20Slope) < .25 && Math.abs(four.ema20Slope) < .5 && percentile < 85) name = 'RANGE';
  const regimeQuality = name.startsWith('TREND') ? Math.max(0, context.quality1h * .8 + (context.aligned4h ? context.quality4h : 25) * .2) :
    (quality(h) + quality(four)) / 2;
  return { name, confidence: name === 'UNCERTAIN' ? Math.min(40, regimeQuality) : regimeQuality, regimeQuality, volatility,
    emaSeparationAtr: h.emaSeparationAtr, directionalEfficiency: h.directionalEfficiency, directionalContext: context,
    evidence: [name.startsWith('TREND') ? 'Direccion principal 1h '+direction+'; 4h como contexto/veto.' : 'Contexto '+name+': '+context.code+'.',
      'Separacion 1h '+h.emaSeparationAtr.toFixed(2)+' ATR; eficiencia '+h.directionalEfficiency.toFixed(2)+'.',
      ...(volatility === 'HIGH_VOLATILITY' ? ['Volatilidad alta; TP/BO mantienen evaluacion estrategica.'] : [])] };
}
module.exports = { classify, directionalContext };
