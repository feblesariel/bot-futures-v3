// Optional proof of LOCAL recovery when the unchanged 25-minute ROC still
// describes the correction. All legs are observations, never OHLC replay.
const MODEL='OBSERVED_RETEST_RECLAIM_V2';
const point=(m,at)=>({price:m.close,rsi:m.rsi,roc5:m.roc5,atr:m.atr,at});
function observe(t,m,now,noise){
 const q=t.direction==='LONG'?1:-1;
 if(![m.openTime,m.rsi,m.roc5,m.atr,noise,now,m.close].every(Number.isFinite)||!(m.atr>0&&noise>0)||m.openTime>t.extremeAt||now>=m.openTime+300000||now<t.extremeAt){t.localRecovery=null;return null;}
 let state=t.localRecovery;
 if(!state||state.openTime!==m.openTime)state=t.localRecovery={openTime:m.openTime};
 if(state.proof){
  if(q*(m.close-state.proof.retest.price)<=0){t.localRecovery={openTime:m.openTime};return null;}
  return state.proof;
 }
 if(!state.rebound){
  if(now>t.extremeAt&&q*(m.close-t.extreme)>=t.minimumRecovery)state.rebound=point(m,now);
  return null;
 }
 if(!state.retest){
  if(q*(m.close-state.rebound.price)>0)state.rebound=point(m,now);
  else if(now>state.rebound.at&&q*(state.rebound.price-m.close)>=Math.max(2*noise,.125*m.atr)&&q*(m.close-t.extreme)>noise)state.retest=point(m,now);
  return null;
 }
 if(q*(m.close-t.extreme)<=noise){t.localRecovery={openTime:m.openTime};return null;}
 if(q*(m.close-state.retest.price)<0)state.retest=point(m,now);
 if(now>state.retest.at&&q*(m.close-state.rebound.price)>=noise){
  state.proof={model:MODEL,openTime:m.openTime,extremeAt:t.extremeAt,rebound:{...state.rebound},retest:{...state.retest},reclaimedAt:now,noise,
   minimumRetest:Math.max(2*noise,.125*state.retest.atr)};
 }
 return state.proof||null;
}
function check(e,m,now,noise){
 const proof=e?.recoveryProof,q=e?.direction==='LONG'?1:-1;
 if(!proof||proof.model!==MODEL)return {valid:false,reason:'SETUP_EVIDENCE_MISSING'};
 const a=proof.rebound,b=proof.retest;
 if(!a||!b||![a.price,a.rsi,a.roc5,a.at,b.price,b.rsi,b.roc5,b.atr,b.at,proof.openTime,proof.extremeAt,proof.reclaimedAt,proof.noise,proof.minimumRetest].every(Number.isFinite)||
  !(proof.noise>0&&proof.extremeAt===e.extremeAt&&proof.openTime<=e.extremeAt&&e.extremeAt<a.at&&a.at<b.at&&b.at<proof.reclaimedAt&&proof.reclaimedAt<proof.openTime+300000&&proof.reclaimedAt<=e.knownAt&&e.knownAt<=now)||
  !(b.atr>0&&proof.minimumRetest>=Math.max(2*proof.noise,.125*b.atr)&&q*(a.price-e.extreme)>=e.minimumRecovery&&q*(a.price-b.price)>=proof.minimumRetest&&q*(b.price-e.extreme)>proof.noise))return {valid:false,reason:'SETUP_EVIDENCE_MISSING'};
 if(![m.openTime,m.close,m.rsi,m.roc5,m.ema20,m.ema50,m.ema20Slope,now,noise].every(Number.isFinite)||noise<0)
   return {valid:false,reason:'SETUP_EVIDENCE_MISSING'};
 if(q*(m.close-b.price)<=0)return {valid:false,reason:'PULLBACK_LOCAL_STRUCTURE_BREACHED'};
 if(q*(m.close-a.price)<Math.max(proof.noise,noise))return {valid:false,reason:'PULLBACK_RECOVERY_LOST'};
 // A rolling ROC anchor must not manufacture recovery. Crossing a 5m boundary
 // needs the original positive ROC rule; this certificate cannot be rebased.
 const valid=m.openTime===proof.openTime&&now<proof.openTime+300000&&[m.ema50,m.ema20Slope].every(Number.isFinite)&&q*(m.ema20-m.ema50)>0&&q*m.ema20Slope>=0&&
  q*(m.rsi-b.rsi)>0&&q*(m.roc5-b.roc5)>0;
 return {valid,reason:valid?null:'CONTINUATION_MOMENTUM_LOST'};
}
module.exports={MODEL,observe,check};
