// Scanner settings live in the existing policy JSON. No financial defaults change.
const defaults = Object.freeze({ activeScope: 'ALL_ELIGIBLE', wsDistribution: 'AUTOMATIC', wsConnections: 4 });
const limits = Object.freeze({ maxContracts: 2000, minConnections: 2, maxConnections: 16, streamsPerConnection: 768 });
function settings(policy = {}) { return { ...defaults, ...Object.fromEntries(Object.keys(defaults).filter(k => policy[k] != null).map(k => [k, policy[k]])) }; }
function analysisRows(rows, policy) {
  const eligible = rows.filter(row => row.eligible);
  return settings(policy).activeScope === 'ALL_ELIGIBLE' ? eligible : eligible.slice(0, Math.max(Number(policy.topN), Number(policy.watchN)));
}
function select(rows, scanner, residence, policy, now) {
  if (settings(policy).activeScope === 'ALL_ELIGIBLE') return rows.filter(row => row.eligible !== false);
  return scanner.choose(rows, residence, Number(policy.watchN), Number(policy.watchMinResidenceMinutes) * 60000, now);
}
module.exports = { defaults, limits, settings, analysisRows, select };
