const n = value => Number(value);
function liveFeeEstimate(rate, floorPct=0.06, at=Date.now()) {
  const floor=n(floorPct), taker=n(rate?.takerCommissionRate);
  if (!(Number.isFinite(floor) && floor > 0)) throw Object.assign(Error('Estimación de comisión LIVE inválida.'),{code:'LIVE_FEE_ESTIMATE_INVALID'});
  const valid=Number.isFinite(taker) && taker > 0 && taker < 0.01;
  return {ratePct:valid?Math.max(floor,taker*100):floor,binanceTakerRatePct:valid?taker*100:null,safetyFloorPct:floor,source:valid?'BINANCE_COMMISSION_RATE_WITH_V3_FLOOR':'V3_CONSERVATIVE_FALLBACK',at:new Date(at).toISOString(),estimated:true};
}
function breakEvenBuffer(position) {
  const entry=n(position.entryPrice),quantity=n(position.remainingQuantity ?? position.quantity);
  if (!(entry>0&&quantity>0)) return null;
  const estimated=n(position.thesis?.liveFeeEstimate?.ratePct ?? 0.06);
  if (!(estimated>0)) return null;
  const knownEntry=n(position.entryFee);
  return position.entryFee != null && Number.isFinite(knownEntry) && knownEntry >= 0
    ? knownEntry/quantity + entry*estimated/100
    : entry*estimated/100*2;
}
module.exports={liveFeeEstimate,breakEvenBuffer};
