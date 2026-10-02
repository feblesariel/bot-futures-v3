// Experimental maintenance bands. Only Research constructs this callback;
// production StrategyEngine has no callback and retains its exact checks.
function maintenance(result, op, regime, f, policy, now, parameters = {}, previous = null) {
  const existing = op.confirmation?.conditionValidSince != null || previous?.confirmation?.conditionValidSince != null && previous.direction === op.direction && previous.validUntil > now;
  if (!existing || op.strategy !== 'TREND_PULLBACK') return result;
  const c = policy.strategyPolicies.TREND_PULLBACK, m = f['5m'], sign = op.direction === 'LONG' ? 1 : -1;
  const reasons = result.reasons.filter(reason => {
    if (reason === 'Volume pace insuficiente o todavía no fiable' && parameters.volumeReleaseFraction != null)
      return !result.volume.reliable || result.volume.pace < c.minVolumeRatio * (1 - parameters.volumeReleaseFraction);
    if (reason === 'Recovery de momentum no vigente' && (parameters.emaAtrBand != null || parameters.rocAtrBand != null)) {
      const emaValid = (m.close - m.ema20) * sign > -(parameters.emaAtrBand || 0) * m.atr;
      const rocValid = m.roc5 * sign > -(parameters.rocAtrBand || 0) * m.atrPct;
      const rsiValid = sign === 1 ? m.rsi >= c.recoveryRsiLong : m.rsi <= c.recoveryRsiShort;
      return !(emaValid && rocValid && rsiValid);
    }
    return true;
  });
  return { ...result, reasons, valid: !reasons.length };
}
module.exports = { maintenance };
