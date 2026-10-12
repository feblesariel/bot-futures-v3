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
function projectedPaperFill(op,policy){
  const cost=paperExecutionPrice(op.entryReference,op.direction,policy,op,'ENTRY'),sign=op.direction==='LONG'?1:-1;
  const vwap=Number(op.executionLiquidity?.expectedPrice);
  if(vwap>0&&(vwap-cost.price)*sign>0){cost.price=vwap;cost.slippagePct=(vwap/op.entryReference-1)*sign*100;cost.referenceSource='PUBLIC_DEPTH_VWAP';}
  return {entry:cost.price,slippagePct:cost.slippagePct,cost};
}
// Reserve the current adverse proxy at the target; this is a conservative
// allowance, NOT a prediction of the future target order book.
function exitSlippageReserve(op,policy,quantity,now){
  const target=Number(op.referenceTarget??op.targetCandidates?.[0]);
  const cost=paperExecutionPrice(target,op.direction,policy,op,'EXIT');
  const inputObservedAt={spreadObservedAt:op.spreadObservedAt??null,liquidityObservedAt:op.liquidityObservedAt??null,volatilityObservedAt:op.volatilityObservedAt??op.featuresSnapshot?.['5m']?.observedAt??null,depthObservedAt:op.executionLiquidity?.at??null};
  const inputFreshnessMs=Object.fromEntries(Object.entries(inputObservedAt).map(([key,at])=>[key,Number.isFinite(at)&&at<=now?now-at:null]));
  return {method:require('./algorithm-contract').economicsReserveModel,value:Math.abs(target-cost.price)*quantity,
    ratePct:cost.slippagePct,inputs:{spreadPct:cost.spreadPct,quoteVolume:cost.quoteVolume,volatility:cost.volatility,basePct:cost.basePct,adaptivePct:cost.adaptivePct,costMultiplier:cost.costMultiplier},
    observedAt:now,...inputObservedAt,inputFreshnessMs,freshnessMs:null,reason:'FUTURE_EXIT_BOOK_UNKNOWN_RESERVE_FROM_CURRENT_PROXY'};
}
module.exports = { paperExecutionPrice,projectedPaperFill,exitSlippageReserve };
