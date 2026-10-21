// Match existing DECIMAL storage precisely. This transforms only the telemetry
// record, never the market inputs used by selector, score, risk or execution.
const scales = { quoteVolume: 4, spreadPct: 6, funding: 8, watchPriorityScore: 3 };
function fixed(value, scale) {
  const match = String(value).match(/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if (!match) throw Error('Invalid numeric MarketSnapshot value');
  const exponent = Number(match[4] || 0), fraction = match[3] || '';
  if (Math.abs(exponent) > 100) throw Error('MarketSnapshot exponent out of range');
  let units = BigInt(match[2] + fraction), shift = scale + exponent - fraction.length;
  if (shift >= 0) units *= 10n ** BigInt(shift);
  else { const divisor = 10n ** BigInt(-shift); units = units / divisor + (units % divisor * 2n >= divisor ? 1n : 0n); }
  const digits = units.toString().padStart(scale + 1, '0');
  return (match[1] && units !== 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}
function record(input) {
  const result = { ...input }, original = {};
  for (const [field, scale] of Object.entries(scales)) {
    if (input[field] == null) continue;
    const rounded = fixed(input[field], scale);
    result[field] = rounded;
    if (String(rounded) !== String(input[field])) original[field] = input[field];
  }
  if (Object.keys(original).length) result.outcome = { ...input.outcome,
    storagePrecision: { ...input.outcome?.storagePrecision, original } };
  return result;
}
module.exports = { record, fixed };
