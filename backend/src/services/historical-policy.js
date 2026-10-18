// Compatibility only for post-fill validation of already persisted exposure.
// Never used to choose rules, leverage or sizing for a new entry.
const hasPrudentMargin = snapshot => snapshot?.marginReservePct != null && snapshot?.positionMarginTargetPct != null &&
  Object.values(snapshot?.strategyPolicies || {}).some(rules => rules.maxHoldingMinutes != null);
module.exports = { hasPrudentMargin };
