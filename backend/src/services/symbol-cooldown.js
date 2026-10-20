const { protectedCloseCooldownMinutes } = require('./algorithm-contract');
const protectedReasons = new Set(['TAKE_PROFIT', 'TRAILING_STOP', 'PROTECTED_STOP', 'BREAK_EVEN', 'BREAK_EVEN_CLOSE']);
// A single rule for admission, RSI state and restart. A legacy RSI cooldown is
// a fallback, never an additional wait after the symbol cooldown.
function cooldownMinutes(position, policy = position?.policySnapshot || {}) {
  const base = Number(policy.symbolCooldownMinutes ?? policy.strategyPolicies?.MEAN_REVERSION?.cooldownMinutes ?? 20);
  if([require('./live-fees').REVISION,'SEPTEMBER_RULES_C54C5D7'].includes(policy.strategyRevision))return base;
  if (protectedReasons.has(position?.closeReason)) return Math.min(base, protectedCloseCooldownMinutes);
  return base;
}
function cooldownUntil(position, policy) {
  return new Date(position.closedAt).getTime() + cooldownMinutes(position, policy) * 60000;
}
module.exports = { cooldownMinutes, cooldownUntil };
