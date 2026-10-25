const conditions=require('./strategy-conditions');
const MODEL='CONFIRMED_RETEST_PIVOT_V1';
// Canonical storage authority, not a tolerance band around a structural level.
// Tick quantization remains an explicit second permitted representation.
const canonical=value=>require('./binance').quantize(value,'1e-12','round');
// A stored JSON operand and its recomputed product can differ by one ULP.
// This bound applies ONLY to the derived minimum buffer, never to stop/pivot
// identity. It scales with the operands, without an absolute price tolerance.
const meetsComputedMinimum=(value,minimum)=>value>=minimum||minimum-value<=2*Number.EPSILON*Math.max(Math.abs(value),Math.abs(minimum));
// A real, reclaimed HL/LH may invalidate the corrective continuation earlier
// than the original extreme. Keep the ATR buffer and current noise clearance;
// never solve a stop backwards from a desired R or financial acceptance.
function choose(e,f,market,c,now){
 const q=e.direction==='LONG'?1:-1,m=f['5m'],tick=conditions.tickOf(market),spread=m.close*(Number(market.spreadPct)||0)/100;
 const original=e.extreme-q*Math.max(c.stopAtrBuffer*e.atr5m,2*tick);
 const fallback={stop:original,reference:{basis:'CORRECTION_EXTREME',anchor:e.extreme,anchorAt:e.extremeAt,knownAt:now}};
 if(e.confirmationPath!=='LOCAL_RETEST_RECLAIM')return fallback;
 const noise=Math.max(2*tick,spread),proof=e.recoveryProof;
 if(!require('./pullback-recovery').check(e,m,now,noise).valid)return fallback;
 const buffer=Math.max(c.stopAtrBuffer*m.atr,2*tick,spread),anchor=proof.retest.price,stop=anchor-q*buffer;
 const clearance=Math.max(conditions.constants.recoveryAtr5*m.atr,3*tick,spread);
 if(!(q*(anchor-e.extreme)>noise&&q*(m.close-stop)>=buffer+clearance&&q*(stop-original)>0))return fallback;
 return {stop:Number(canonical(stop)),reference:{model:MODEL,basis:'CONFIRMED_RETEST',anchor,anchorAt:proof.retest.at,knownAt:now,
  rawStop:stop,storagePrice:canonical(stop),storageModel:'DECIMAL_30_12_V1',
  originalStop:original,buffer,atr:m.atr,spread,tick,minimumDistance:buffer+clearance}};
}
function valid(op,c){
 const e=op.setupEvidence||op.featuresSnapshot?.setupEvidence,r=e?.stopReference;
 if(r?.basis!=='CONFIRMED_RETEST')return true;
 const proof=e.recoveryProof,q=e.direction==='LONG'?1:-1;
 if(r.model!==MODEL||!proof?.retest||!['LONG','SHORT'].includes(e.direction)||![r.anchor,r.anchorAt,r.knownAt,r.buffer,r.atr,r.spread,r.tick].every(Number.isFinite)||
  !(r.atr>0&&r.spread>=0&&r.tick>=0&&r.anchor===proof.retest.price&&r.anchorAt===proof.retest.at&&proof.reclaimedAt<=r.knownAt&&r.knownAt<=e.knownAt&&
  meetsComputedMinimum(r.buffer,Math.max(c.stopAtrBuffer*r.atr,2*r.tick,r.spread))&&q*(r.anchor-e.extreme)>0))return false;
 const raw=r.anchor-q*r.buffer,tick=conditions.tickOf({filters:op.featuresSnapshot?.exchangeFilters})||r.tick;
 try{
  const rounded=tick>0?Number(require('./binance').quantize(raw,String(tick),'round')):raw;
  if(r.storageModel&&r.storageModel!=='DECIMAL_30_12_V1'||r.storagePrice&&r.storagePrice!==canonical(raw)||r.rawStop!=null&&r.rawStop!==raw)return false;
  return [raw,rounded].some(price=>canonical(op.stopPrice)===canonical(price));
 }catch{return false;}
}
module.exports={MODEL,choose,valid,canonical};
