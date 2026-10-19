// Diagnostic only: no production thresholds are changed by this recorder.
class PullbackTrace {
  constructor() { this.states = new Map(); }
  clear() { this.states.clear(); }
  observe(symbol, direction, features, now, near, recovery) {
    const m = features['5m'], s = features['15m'], long = direction === 'LONG';
    let state = this.states.get(symbol);
    // Trace retention is 48 candle slots (4h). An unobserved gap or expired
    // correction cannot qualify a new setup as a prior pullback.
    if (state && (now - (state.samples.at(-1)?.at ?? now) > 300000 || state.pullbackStartedAt && now - state.pullbackStartedAt >= 48 * 300000)) state = null;
    if (!state || state.direction !== direction) {
      state = { version: '2', diagnosticOnly: true, direction, trendDetectedAt: now, trendReference: m.close, localExtreme: m.close, maxPullbackDepth: 0, samples: [], stage: near ? 'NEAR_EMA' : 'TREND_OBSERVED' };
      this.states.set(symbol, state);
    }
    const previous = state.samples.at(-1), price = Number(m.close);
    if (near && !state.candidateAt) { state.candidateAt = now; state.candidateVolumeRatio = m.volumeRatio; state.candidateAverageVolume = m.averageVolume; }
    const adverse = long ? price < state.localExtreme : price > state.localExtreme;
    if (adverse && previous && !state.pullbackStartedAt) {
      state.pullbackStartedAt = now; state.localHighLowBeforePullback = state.localExtreme;
      const local=features['5mClosed']?.local;
      // A continuation reference must already exist when the correction starts.
      // Never replace it with a high/low discovered during recovery.
      state.priorImpulseTarget=long?Math.max(state.localExtreme,local?.rangeHigh??state.localExtreme):Math.min(state.localExtreme,local?.rangeLow??state.localExtreme);
      state.priorImpulseKnownAt=local?.lastCloseAt??now;
      state.priorImpulseAtr=long?local?.impulseLongAtr:local?.impulseShortAtr;
    }
    state.localExtreme = long ? Math.max(state.localExtreme, price) : Math.min(state.localExtreme, price);
    if (state.pullbackStartedAt) {
      const depth=(state.localHighLowBeforePullback-price)*(long?1:-1);
      if(depth>state.maxPullbackDepth){state.maxPullbackDepth=depth;state.correctionObservedAt=now;}
    }
    const signedDistance = (s.close - s.ema20) / Math.max(s.atr, 1e-12);
    const sample = { at: now, candleTime: m.openTime, price, distanceEma20Atr: signedDistance, rsi: m.rsi, roc5: m.roc5, volumeRatio: m.volumeRatio, averageVolume: m.averageVolume, higherLow: Boolean(s.higherLow), lowerHigh: Boolean(s.lowerHigh), nearEma: near };
    if (previous && previous.distanceEma20Atr * signedDistance <= 0) state.ema20CrossedAt = now;
    if (Math.abs(signedDistance) <= .1) state.ema20TouchedAt = now;
    if (!previous || previous.candleTime !== sample.candleTime) state.samples.push(sample); else state.samples[state.samples.length - 1] = sample;
    state.samples = state.samples.slice(-48);
    const recovering = previous && (long ? price > previous.price : price < previous.price);
    state.stage = state.pullbackStartedAt ? 'REAL_PULLBACK_OCCURRED' : near ? 'NEAR_EMA' : 'TREND_OBSERVED';
    if (state.pullbackStartedAt && recovering && recovery) { state.stage = 'RECOVERY_CONFIRMED'; state.priceRecoveryEvent = { at: now, from: previous.price, to: price }; state.confirmationTimestamp = now; }
    state.recoveryVolumeRatio = recovery ? m.volumeRatio : null;
    return JSON.parse(JSON.stringify(state));
  }
  triggered(symbol, features, now) {
    const state = this.states.get(symbol);
    if (!state) return null;
    state.triggerVolumeRatio = features['5m'].volumeRatio;
    state.triggerAverageVolume = features['5m'].averageVolume;
    state.triggerTimestamp = now;
    return JSON.parse(JSON.stringify(state));
  }
}
module.exports = PullbackTrace;
