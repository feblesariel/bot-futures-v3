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
// Admission uses the same conservative LIVE fee source and PAPER execution model.
// Unknown future funding/exit-book impact are explicit omissions, never estimates of zero.
function economicViability(op, policy, {mode='LIVE',quantity=1,liquidity,feeEstimate,entryCost,now=Date.now()}={}) {
  const sign=op.direction==='LONG'?1:op.direction==='SHORT'?-1:0;
  const reference=n(op.entryReference),stop=n(op.stopPrice??op.invalidationPrice),target=n(op.referenceTarget??op.targetCandidates?.[0]),qty=n(quantity),minimum=n(policy.minRiskReward??require('./policy').defaults.minRiskReward);
  let fee,entry=reference,entrySlip=null,exitSlip=null,entrySource='NOT_ESTIMATED',exitSource='NOT_ESTIMATED';
  try {fee=mode==='LIVE'?(feeEstimate||liveFeeEstimate(null,policy.liveFeeEstimatePct)): {ratePct:n(policy.paperFeePct),source:'PAPER_POLICY'};} catch {return {accepted:false,reason:'ECONOMIC_COST_EVIDENCE_INVALID',evidence:{at:now,mode,feeSource:'INVALID'}};}
  if(mode==='PAPER') {
    const model=require('./paper-costs').paperExecutionPrice;
    const cost=entryCost||model(reference,op.direction,policy,op),exit=model(target,op.direction,policy,op,'EXIT');
    entry=n(cost.entry??cost.price);entrySlip=Math.max(0,(entry-reference)*sign)*qty;exitSlip=Math.max(0,(target-exit.price)*sign)*qty;
    entrySource=cost.model||'PAPER_EXECUTION_MODEL';exitSource=exit.model;
  } else if(liquidity?.accepted&&Number.isFinite(liquidity.expectedPrice)&&liquidity.expectedPrice>0) {
    entry=liquidity.expectedPrice;entrySlip=Math.max(0,(entry-reference)*sign)*qty;entrySource=liquidity.source;
  }
  const initialRiskUsd=(entry-stop)*sign*qty,grossTargetProfitUsd=(target-reference)*sign*qty,grossRiskReward=(target-entry)*sign/((entry-stop)*sign);
  const expectedEntryFeeUsd=entry*qty*n(fee.ratePct)/100,expectedExitFeeUsd=target*qty*n(fee.ratePct)/100;
  const expectedRoundTripCostsUsd=expectedEntryFeeUsd+expectedExitFeeUsd+(entrySlip??0)+(exitSlip??0);
  const expectedNetTargetProfitUsd=grossTargetProfitUsd-expectedRoundTripCostsUsd,expectedNetTargetR=expectedNetTargetProfitUsd/initialRiskUsd;
  const evidence={at:now,mode,priceReference:reference,expectedEntryPrice:entry,targetPrice:target,quantity:qty,minRiskReward:minimum,grossRiskReward,grossTargetProfitUsd,initialRiskUsd,expectedEntryFeeUsd,expectedExitFeeUsd,expectedEntrySlippageUsd:entrySlip,expectedExitSlippageUsd:exitSlip,expectedFundingCostUsd:null,expectedRoundTripCostsUsd,expectedNetTargetProfitUsd,expectedNetTargetR,feeRatePct:fee.ratePct,feeSource:fee.source,entrySlippageSource:entrySource,exitSlippageSource:exitSource,liquidityAt:liquidity?.at??null,omittedComponents:[...(entrySlip==null?['ENTRY_SLIPPAGE_NO_CANONICAL_ESTIMATE']:[]),...(exitSlip==null?['EXIT_SLIPPAGE_NO_TARGET_BOOK_ESTIMATE']:[]),'FUTURE_FUNDING_NO_RELIABLE_ESTIMATOR']};
  if(!sign||![reference,entry,stop,target,qty,minimum].every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(fee.ratePct)||fee.ratePct<0||mode==='LIVE'&&fee.ratePct<=0||!(initialRiskUsd>0)||![expectedRoundTripCostsUsd,expectedNetTargetR,grossRiskReward].every(Number.isFinite))return {accepted:false,reason:'ECONOMIC_COST_EVIDENCE_INVALID',evidence};
  if(grossRiskReward<minimum)return {accepted:false,reason:'REJECTED_LOW_RR',evidence};
  if(!(expectedNetTargetProfitUsd>0)||expectedNetTargetR<minimum)return {accepted:false,reason:'NET_RISK_REWARD_INSUFFICIENT',evidence};
  return {accepted:true,evidence};
}
module.exports={liveFeeEstimate,breakEvenBuffer,economicViability};
