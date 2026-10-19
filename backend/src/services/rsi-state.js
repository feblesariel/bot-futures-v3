const {randomUUID}=require('node:crypto');

// Candidate state is runtime-only by design. A restart requires a fresh zone exit/entry.
class StrategyService{
  constructor(){this.reset();}
  reset(){this.status='WAITING_RESET';this.candidate=null;this.pendingZone=null;this.waitingSide=null;this.lastRsi=null;this.cooldownUntil=0;this.lastTransition=null;}
  invalidate(reason='MARKET_RECONNECT'){this.pendingZone=null;const from=this.status;this.candidate=null;this.status='WAITING_RESET';this.waitingSide=null;this.lastRsi=null;this.lastTransition={from,to:'WAITING_RESET',reason};return this.lastTransition;}
  setCooldown(until,now=Date.now()){this.pendingZone=null;const time=until?new Date(until).getTime():0;if(time>now){if(this.status!=='COOLDOWN')this.lastTransition={from:this.status,to:'COOLDOWN',reason:'POSITION_CLOSED'};this.status='COOLDOWN';this.candidate=null;this.lastRsi=null;this.cooldownUntil=time;return this.lastTransition;}return null;}
  holdPosition(){this.pendingZone=null;if(this.status!=='POSITION_OPEN')this.lastTransition={from:this.status,to:'POSITION_OPEN',reason:'POSITION_OPENED'};this.status='POSITION_OPEN';this.candidate=null;this.lastRsi=null;this.cooldownUntil=0;return this.lastTransition;}
  releasePosition(){if(this.status==='POSITION_OPEN'){this.status='WAITING_RESET';this.candidate=null;this.lastRsi=null;this.waitingSide=null;this.lastTransition={from:'POSITION_OPEN',to:'WAITING_RESET',reason:'POSITION_CLOSED'};return this.lastTransition;}return null;}
  trail(extreme,side,c){
    if(!c.dynamicEnabled)return Number(c.fixedTrail);
    if(side==='SHORT')return extreme>=Number(c.shortExtremeThreshold)?Number(c.trailMax):extreme>=Number(c.shortMediumThreshold)?Number(c.trailMed):Number(c.trailMin);
    return extreme<=Number(c.longExtremeThreshold)?Number(c.trailMax):extreme<=Number(c.longMediumThreshold)?Number(c.trailMed):Number(c.trailMin);
  }
  dynamicLevel(extreme,side,c){
    if(!c.dynamicEnabled)return 'FIXED';
    if(side==='SHORT')return extreme>=Number(c.shortExtremeThreshold)?'EXTREME':extreme>=Number(c.shortMediumThreshold)?'MEDIUM':'NORMAL';
    return extreme<=Number(c.longExtremeThreshold)?'EXTREME':extreme<=Number(c.longMediumThreshold)?'MEDIUM':'NORMAL';
  }
  snapshot(currentRsi,config,now=Date.now()){
    const c=this.candidate,trail=c?this.trail(c.extremeValue,c.direction,config):null;
    return {status:this.status,candidateId:c?.candidateId||null,direction:c?.direction||null,currentRsi:currentRsi??null,enteredAt:c?.enteredAt||null,extremeValue:c?.extremeValue??null,extremeUpdatedAt:c?.extremeUpdatedAt||null,currentDynamicLevel:c?.currentDynamicLevel||null,requiredTrail:trail,progress:c?Math.max(0,c.direction==='SHORT'?c.extremeValue-Number(currentRsi):Number(currentRsi)-c.extremeValue):null,expiresAt:c?new Date(c.enteredAt+Number(config.maxExtremeTimeMs)).toISOString():null,cooldownUntil:this.cooldownUntil||null,waitingSide:this.waitingSide};
  }
  evaluate(m,c,now=Date.now()){
    const r=Number(m.rsi);if(m.rsi==null||!Number.isFinite(r))return {action:'NONE',reason:'INVALID_RSI'};
    const none=(transition,extra={})=>({action:'NONE',reason:this.status,transition,...extra});
    if(this.status==='POSITION_OPEN')return none();
    if(this.status==='COOLDOWN'){
      if(now<this.cooldownUntil)return none();
      this.status='WAITING_RESET';this.cooldownUntil=0;this.candidate=null;this.lastRsi=null;
      const result=this.evaluate(m,c,now);
      result.transition={from:'COOLDOWN',to:result.transition?.to||'WAITING_RESET',reason:'COOLDOWN_FINISHED'};
      return result;
    }
    const inShort=r>=Number(c.overbought),inLong=r<=Number(c.oversold);
    // New range strategy arms on an observed zone at a corroborated edge. The
    // later closed price rejection is its confirmation, not an RSI recross.
    // Expired/consumed candidates still require a reset; never renew their TTL.
    if(c.requireFreshCrossing===false&&this.status==='WAITING_RESET'&&!this.waitingSide&&!this.lastTransition){this.status='IDLE';}
    if(this.status==='WAITING_RESET'||this.status==='EXTREME_EXPIRED_WAITING_RESET'){
      if((this.waitingSide==='SHORT'&&!inShort)||(this.waitingSide==='LONG'&&!inLong)||(!this.waitingSide&&!inShort&&!inLong)){
        const transition={from:this.status,to:'IDLE',reason:'ZONE_EXIT'};this.status='IDLE';this.waitingSide=null;this.lastRsi=r;return none(transition);
      }
      return none();
    }
    if(this.status==='SIGNAL_TRIGGERED'){
      const direction=this.waitingSide;
      this.status='WAITING_RESET';this.candidate=null;this.lastRsi=null;
      if(direction==='SHORT'&&!inShort||direction==='LONG'&&!inLong){this.status='IDLE';this.waitingSide=null;this.lastRsi=r;}
      return none({from:'SIGNAL_TRIGGERED',to:this.status,reason:'SIGNAL_CONSUMED'});
    }
    if(this.status==='EXTREME_ARMED'){
      const candidate=this.candidate,short=candidate.direction==='SHORT',inside=short?inShort:inLong;
      if(now-candidate.enteredAt>=Number(c.maxExtremeTimeMs)){
        const expired={...candidate,expiredAt:now};this.candidate=null;this.status='EXTREME_EXPIRED_WAITING_RESET';this.waitingSide=candidate.direction;this.lastRsi=r;
        return none({from:'EXTREME_ARMED',to:this.status,reason:'EXTREME_EXPIRED',candidateId:expired.candidateId}, {expired});
      }
      if(inside&&((short&&r>candidate.extremeValue)||(!short&&r<candidate.extremeValue))){candidate.extremeValue=r;candidate.extremeUpdatedAt=now;}
      candidate.currentRequiredTrail=this.trail(candidate.extremeValue,candidate.direction,c);
      candidate.currentDynamicLevel=this.dynamicLevel(candidate.extremeValue,candidate.direction,c);
      const progress=short?candidate.extremeValue-r:r-candidate.extremeValue;
      if(progress>=candidate.currentRequiredTrail&&m.triggerAllowed!==false){
        const metadata={candidateId:candidate.candidateId,direction:candidate.direction,enteredAt:candidate.enteredAt,extremeRsi:candidate.extremeValue,currentRsi:r,requiredTrail:candidate.currentRequiredTrail,actualPullback:progress,signalAt:now};
        this.status='SIGNAL_TRIGGERED';this.waitingSide=candidate.direction;this.candidate=null;this.lastRsi=r;
        return {action:metadata.direction,symbol:m.symbol,reason:c.dynamicEnabled?'RSI_DYNAMIC_TRAIL':'RSI_FIXED_TRAIL',metadata,transition:{from:'EXTREME_ARMED',to:'SIGNAL_TRIGGERED',reason:'TRAIL_MET',candidateId:metadata.candidateId}};
      }
      this.lastRsi=r;return none();
    }
    // Observe a new crossing independently of price location. It may reach the
    // verified range edge later in the same zone, without inventing a crossing
    // or extending its original lifetime. Restart still requires zone reset.
    if(!inShort&&!inLong)this.pendingZone=null;
    const crossed=inShort&&this.lastRsi<Number(c.overbought)?'SHORT':inLong&&this.lastRsi>Number(c.oversold)?'LONG':null;
    if(crossed)this.pendingZone={direction:crossed,at:now};
    if(c.requireFreshCrossing===false&&!this.pendingZone&&this.status==='IDLE'&&(inShort||inLong))this.pendingZone={direction:inShort?'SHORT':'LONG',at:now};
    if(this.pendingZone&&now-this.pendingZone.at>=Number(c.maxExtremeTimeMs))this.pendingZone=null;
    const zone=this.pendingZone;
    const direction=zone&&(zone.direction==='SHORT'?inShort&&c.allowShort:inLong&&c.allowLong)?zone.direction:null;
    this.lastRsi=r;
    if(!direction)return none();
    const candidateId=randomUUID();this.candidate={candidateId,direction,enteredAt:zone.at,rsiCrossedAt:zone.at,rangeArmedAt:now,extremeValue:r,extremeUpdatedAt:now,currentDynamicLevel:this.dynamicLevel(r,direction,c),currentRequiredTrail:this.trail(r,direction,c),notificationFlags:{armed:false,expired:false}};this.pendingZone=null;
    this.status='EXTREME_ARMED';this.waitingSide=direction;
    return none({from:'IDLE',to:'EXTREME_ARMED',reason:'ZONE_ENTRY',candidateId},{armed:{...this.candidate}});
  }
}
module.exports=StrategyService;
