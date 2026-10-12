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
  const estimated=n(position.thesis?.liveFeeEstimate?.ratePct ?? position.thesis?.economicViability?.feeRatePct ?? position.policySnapshot?.liveFeeEstimatePct ?? 0.06);
  if (!(estimated>0)) return null;
  const knownEntry=n(position.entryFee);
  return position.entryFee != null && Number.isFinite(knownEntry) && knownEntry >= 0
    ? knownEntry/quantity + entry*estimated/100
    : entry*estimated/100*2;
}
// Slippage is represented once through projected fill. Future funding is unknown.
function economicViability(op, policy, {mode='LIVE',quantity=1,liquidity,feeEstimate,fillPrice,entryCommission,now=Date.now()}={}) {
  const sign=op.direction==='LONG'?1:op.direction==='SHORT'?-1:0;
  const reference=n(op.entryReference),stop=n(op.stopPrice??op.invalidationPrice),target=n(op.referenceTarget??op.targetCandidates?.[0]),qty=n(quantity),minimum=n(policy.minRiskReward??1.5);
  let fee;try{fee=liveFeeEstimate(null,policy.liveFeeEstimatePct,now);if(feeEstimate?.ratePct>fee.ratePct)fee={...fee,...feeEstimate};}catch{return {accepted:false,reason:'ECONOMIC_COST_EVIDENCE_INVALID',evidence:{at:now,mode}};}
  const projection=mode==='PAPER'?require('./paper-costs').projectedPaperFill({...op,executionLiquidity:liquidity||op.executionLiquidity},policy):null;
  const entry=fillPrice??projection?.entry??(liquidity?.accepted&&Number.isFinite(liquidity.expectedPrice)&&liquidity.expectedPrice>0?liquidity.expectedPrice:reference);
  const reserve=require('./paper-costs').exitSlippageReserve(op,policy,qty,now);
  const initialRiskUsd=(entry-stop)*sign*qty,grossTargetProfitUsd=(target-entry)*sign*qty,grossRiskReward=grossTargetProfitUsd/initialRiskUsd;
  const expectedEntryFeeUsd=entryCommission??entry*qty*n(fee.ratePct)/100,expectedExitFeeUsd=target*qty*n(fee.ratePct)/100;
  const expectedEntrySlippageUsd=Math.max(0,(entry-reference)*sign)*qty;
  const expectedRoundTripCostsUsd=expectedEntryFeeUsd+expectedExitFeeUsd+reserve.value;
  const expectedNetTargetProfitUsd=grossTargetProfitUsd-expectedRoundTripCostsUsd,expectedNetTargetR=expectedNetTargetProfitUsd/initialRiskUsd;
  const evidence={at:now,mode,entryReference:reference,priceReference:reference,projectedFill:projection?.entry??entry,finalFill:fillPrice??null,expectedEntryPrice:entry,targetPrice:target,quantity:qty,finalQuantity:qty,minRiskReward:minimum,grossRiskReward,grossTargetProfitUsd,initialRiskUsd,expectedEntryFeeUsd,expectedExitFeeUsd,expectedEntrySlippageUsd,entrySlippageAccounting:'INCLUDED_IN_PROJECTED_FILL_NOT_DEDUCTED_TWICE',projectedPaperCost:projection?.cost??null,exitSlippageReserve:reserve,expectedExitSlippageUsd:reserve.value,expectedFundingCostUsd:null,fundingStatus:'UNKNOWN',fundingReason:'FUTURE_FUNDING_NO_RELIABLE_ESTIMATOR',expectedRoundTripCostsUsd,expectedNetTargetProfitUsd,expectedNetTargetR,feeRatePct:fee.ratePct,feeSource:fee.source,entrySlippageSource:projection?.cost.model??liquidity?.source??'REFERENCE_ONLY',exitSlippageSource:reserve.method,liquidityAt:liquidity?.at??null,omittedComponents:['FUTURE_FUNDING_NO_RELIABLE_ESTIMATOR']};
  if(!sign||![reference,entry,stop,target,qty,minimum].every(v=>Number.isFinite(v)&&v>0)||!(initialRiskUsd>0)||![expectedRoundTripCostsUsd,expectedNetTargetR,grossRiskReward].every(Number.isFinite))return {accepted:false,reason:'ECONOMIC_COST_EVIDENCE_INVALID',evidence};
  if(grossRiskReward<minimum)return {accepted:false,reason:'REJECTED_LOW_RR',evidence};
  if(!(expectedNetTargetProfitUsd>0)||expectedNetTargetR<minimum)return {accepted:false,reason:'NET_RISK_REWARD_INSUFFICIENT',evidence};
  return {accepted:true,evidence};
}
module.exports={liveFeeEstimate,breakEvenBuffer,economicViability};
