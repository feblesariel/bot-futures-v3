// Enable only in a dedicated offline Research process, before importing its
// simulator. Production/server never imports this module. Fixed policies are
// immutable; all variants get separate objects, and numerical defaults match
// the canonical mergePolicy exactly.
function enable() {
  const policy = require('./policy'), original = policy.mergePolicy, cache = new WeakMap();
  policy.mergePolicy = (input = {}) => {
    if (cache.has(input)) return cache.get(input);
    const result = original(input);
    for (const strategy of Object.values(result.strategyPolicies)) Object.freeze(strategy);
    Object.freeze(result.strategyPolicies); Object.freeze(result);
    cache.set(input, result); cache.set(result, result);
    return result;
  };
  return () => { policy.mergePolicy = original; };
}
module.exports = { enable };
