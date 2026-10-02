const { createHash } = require('node:crypto');
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const copy = value => JSON.parse(JSON.stringify(value));
const fingerprint = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function capture(op, options, score, breakdown) {
  const keys = ['strategyEngineVersion', 'strategy', 'direction', 'regimeConfidence', 'setupQuality', 'structureQuality', 'momentumQuality', 'volumeQuality', 'liquidityQuality', 'liquidity', 'quoteVolume', 'volatilitySuitability', 'scoreExpectedRR', 'expectedRR', 'spreadPct', 'funding', 'holdingHorizonHours', 'fundingIntervalHours', 'fundingIntervalSource'];
  const input = copy({ ...Object.fromEntries(keys.filter(key => op[key] !== undefined).map(key => [key, op[key]])), featuresSnapshot: op.featuresSnapshot || op.features || {} });
  const scoringOptions = copy({ historicalAdjustment: options.historicalAdjustment ?? 0, correlation: options.correlation ?? 0, weights: options.weights || {} });
  const identity = { schemaVersion: 1, input, options: scoringOptions };
  return { ...identity, id: fingerprint(identity), featureSnapshotId: fingerprint(input.featuresSnapshot), score, breakdown: copy(breakdown) };
}
function event(op, at, type = 'SCORE_RECALCULATED') {
  const snapshot = op.scoreSnapshot;
  return { key: snapshot ? `score:${snapshot.id}` : `score:legacy:${op.score}`, type, at, evidence: { score: op.score, breakdown: op.scoreBreakdown, ...(snapshot ? { snapshotId: snapshot.id, snapshot } : {}) } };
}
module.exports = { capture, event, fingerprint, canonical };
