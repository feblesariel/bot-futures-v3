// Shared adverse PAPER entry/exit model. Inputs are observable proxies, not
// historical depth or a guarantee of the price achievable on Binance.
const n = x => Number(x ?? 0);
function paperExecutionPrice(reference, direction, policy, context = {}, kind = 'ENTRY') {
  const spread = Math.max(0, n(context.spreadPct)) / 100;
  const liquidity = Math.max(0, n(context.quoteVolume ?? context.liquidity));
  const volatility = Math.max(0, n(context.volatility));
  const adaptive = Math.min(Math.max(0, n(policy.paperAdaptiveSlippageMaxPct ?? 0.12)) / 100,
    spread * 0.35 + (liquidity < 5e7 ? 0.0003 : 0) + Math.min(0.0005, volatility / 10000));
  const costMultiplier = Number(context.costMultiplier ?? 1);
  if (!Number.isFinite(costMultiplier) || costMultiplier < 1) throw Error('El stress de costos PAPER debe ser finito y >=1.');
  const slip = (Math.max(0, n(policy.paperSlippagePct)) / 100 + adaptive) * costMultiplier;
  const adverseSign = (direction === 'LONG' ? 1 : -1) * (kind === 'ENTRY' ? 1 : -1);
  return { price: n(reference) * (1 + adverseSign * slip), slippagePct: slip * 100,
    model: 'ADVERSE_PROXY_V1', kind, reference: n(reference), basePct: n(policy.paperSlippagePct),
    adaptivePct: adaptive * 100, costMultiplier, spreadPct: spread * 100, quoteVolume: liquidity, volatility,
    source: context.source || 'OPPORTUNITY_SNAPSHOT' };
}
module.exports = { paperExecutionPrice };
