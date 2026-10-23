const {constants:C,tickOf}=require('./strategy-conditions');
const snapshot=(t={})=>{const {localRecovery,...e}=t;return {...e,recoveryProof:e.recoveryProof?{...e.recoveryProof,rebound:{...e.recoveryProof.rebound},retest:{...e.recoveryProof.retest}}:null};};
// Real observations only: never replay OHLC as a tradable recovery.
class PullbackTrace {
 constructor(){this.states=new Map();}
 clear(){this.states.clear();}
 observe(symbol,direction,f,now,market={}){
  const m=f['5m'],s=f['15m'],q=direction==='LONG'?1:-1,price=m.close;
  if(![now,price,m.atr,s.atr,m.lastUpdated].every(Number.isFinite)||!(price>0&&m.atr>0&&s.atr>0)||m.lastUpdated>now||now-m.lastUpdated>60000){
   this.states.delete(symbol);return {stage:'CONTEXT_UNAVAILABLE',knownAt:now};
  }
  let t=this.states.get(symbol);
  if(!t||t.direction!==direction||now-t.lastAt>300000||now-t.peakAt>4*3600000){t={version:3,direction,peak:price,peakAt:now,extreme:price,extremeAt:now,depth:0,lastAt:now,stage:'TREND_OBSERVED'};this.states.set(symbol,t);}
  if(now<t.lastAt||m.lastUpdated<=t.lastObservationAt)return snapshot(t);
  if(q*(price-t.peak)>=0){t.peak=price;t.peakAt=now;t.extreme=price;t.extremeAt=now;t.depth=0;t.recoveryAt=null;t.localRecovery=null;t.recoveryProof=null;t.significantAt=null;t.minimumRecoveryAt=null;t.recoveryStartedAt=null;}
  else if(q*(price-t.extreme)<0){
   t.extreme=price;t.extremeAt=now;t.depth=q*(t.peak-price);t.recoveryAt=null;
   t.minimumDepth=Math.max(C.minimumCorrectionAtr5*m.atr,C.minimumCorrectionAtr15*s.atr,C.minimumCorrectionTicks*tickOf(market),2*price*(Number(market.spreadPct)||0)/100);
   t.minimumRecovery=Math.max(C.recoveryAtr5*m.atr,C.recoveryDepthFraction*t.depth,3*tickOf(market),price*(Number(market.spreadPct)||0)/100);
   t.atr5m=m.atr;
   t.localRecovery=null;t.recoveryProof=null;t.minimumRecoveryAt=null;t.recoveryStartedAt=null;
  }
  t.lastAt=now;t.lastObservationAt=m.lastUpdated;
  const significant=t.depth>=t.minimumDepth&&t.depth<=C.maximumCorrectionAtr5*t.atr5m;
  if(significant&&!t.significantAt)t.significantAt=now;
  if(significant&&now>t.extremeAt&&q*(price-t.extreme)>0&&!t.recoveryStartedAt)t.recoveryStartedAt=now;
  const noise=Math.max(2*tickOf(market),price*(Number(market.spreadPct)||0)/100);
  t.recoveryProof=significant?require('./pullback-recovery').observe(t,m,now,noise):null;
  if(significant&&now>t.extremeAt&&q*(price-t.extreme)>=t.minimumRecovery){t.minimumRecoveryAt??=now;t.recoveryAt=now;t.stage='RECOVERY_CONFIRMED';}
  else t.stage=significant?'SIGNIFICANT_CORRECTION':'TREND_OBSERVED';
  t.knownAt=now;
  return snapshot(t);
 }
 triggered(symbol){return snapshot(this.states.get(symbol));}
}
module.exports=PullbackTrace;
