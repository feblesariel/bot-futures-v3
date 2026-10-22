// Scanner settings live in the existing policy JSON. No financial defaults change.
const defaults = Object.freeze({ activeScope: 'TOP_N' });
const limits = Object.freeze({ maxContracts: 50 });
function settings(policy = {}) { return { ...defaults, ...Object.fromEntries(Object.keys(defaults).filter(k => policy[k] != null).map(k => [k, policy[k]])) }; }
function analysisRows(rows, policy) {
  const eligible = rows.filter(row => row.eligible);
  return eligible.slice(0, Math.max(1, Math.min(2000, Math.floor(Number(policy.topN)) || 250)));
}
function capacity(policy = {}) { return Math.max(1, Math.min(limits.maxContracts, Math.floor(Number(policy.watchN)) || 30)); }
function select(rows, scanner, residence, policy, now) {
  return scanner.choose(rows, residence, capacity(policy), Number(policy.watchMinResidenceMinutes) * 60000, now);
}
module.exports = { defaults, limits, settings, capacity, analysisRows, select };
