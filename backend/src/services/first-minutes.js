const OFFSETS=[15,30,60,120,180,300];
function schedules(position){const at=Date.parse(position.thesis?.entryFilledAt);if(!Number.isFinite(at))return [];
  return OFFSETS.map(seconds=>({snapshotKey:`FIRST_MINUTES:${position.id}:${seconds}`,kind:'FIRST_MINUTES',stage:String(seconds),status:'PENDING',mode:position.mode,settlementAsset:position.settlementAsset,paperGeneration:position.paperGeneration,
    measurementStartedAt:position.thesis?.accountingPeriod?.startedAt??position.thesis?.opportunity?.measurementStartedAt??null,symbol:position.symbol,strategy:position.strategy,direction:position.side,opportunityId:position.thesis?.opportunity?.dbId??null,positionId:position.id,scheduledAt:new Date(at+seconds*1000),evidence:{offsetSeconds:seconds,entryFilledAt:position.thesis.entryFilledAt}}));
}
function observe(position,schedule,{now=Date.now(),contract,mark,restartedAt,shadowFlow}={}){
  const scheduled=Date.parse(schedule.scheduledAt),ageMs=now-scheduled;
  const valid=t=>t&&Number.isFinite(t.price)&&t.price>0&&Number.isFinite(t.eventTime)&&t.eventTime<=now&&t.receivedAt<=now&&now-t.eventTime<=3000&&now-t.receivedAt<=3000;
  const closed=position.closedAt&&Date.parse(position.closedAt)<=now;
  const missingReason=closed?'POSITION_ALREADY_CLOSED':ageMs<0?'OBSERVATION_NOT_DUE':restartedAt>scheduled?'OFFLINE_AT_SCHEDULE':ageMs>3000?'OBSERVATION_WINDOW_MISSED':!valid(contract)?'CONTRACT_TICK_MISSING_OR_STALE':null;
  const entry=Number(position.entryPrice),unit=Math.abs(entry-Number(position.stopPrice)),sign=position.side==='LONG'?1:-1;
  return {status:missingReason?'MISSING':'RECORDED',observedAt:new Date(now),evidence:{...schedule.evidence,scheduledAt:new Date(scheduled).toISOString(),observedAt:new Date(now).toISOString(),ageMs,missingReason,missingFields:!valid(mark)?["markPrice"]:[],...(shadowFlow?{shadowFlow}:{}),
    contractPrice:missingReason?null:contract.price,markPrice:missingReason||!valid(mark)?null:mark.price,grossPriceR:missingReason||!(unit>0)?null:(contract.price-entry)*sign/unit,
    contractExchangeEventTime:missingReason?null:contract.eventTime,markExchangeEventTime:missingReason||!valid(mark)?null:mark.eventTime,remainingQty:Number(position.remainingQuantity),currentSL:Number(position.currentStop),currentTP:Number(position.targetPrice),partialApplied:position.partialTaken===true,breakEvenApplied:Boolean(position.exitState?.breakEvenApplied||position.exitState?.breakEven?.appliedAt||position.exitState?.stopUpdates?.some(r=>r.reason==='BREAK_EVEN')),trailingApplied:Boolean(position.exitState?.stopUpdates?.some(r=>String(r.reason).includes('TRAILING')))}};
}
class FirstMinutes {
  constructor(db,read,{now=Date.now}={}){Object.assign(this,{db,read,now});this.restartedAt=now();this.busy=false;this.scheduled=new Set();}
  async schedule(position,transaction){const rows=schedules(position);if(rows.length){await this.db.TelemetrySnapshot.bulkCreate(rows,{ignoreDuplicates:true,transaction});this.nextProbeAt=Math.min(this.nextProbeAt??Infinity,rows[0].scheduledAt.getTime());}}
  async ensurePositions(positions){const pending=positions.filter(p=>p.thesis?.strategyEntryEvidence&&!this.scheduled.has(p.id)),rows=pending.flatMap(schedules);if(!rows.length)return;
    await this.db.TelemetrySnapshot.bulkCreate(rows,{ignoreDuplicates:true});for(const p of pending)this.scheduled.add(p.id);if(this.scheduled.size>256)this.scheduled.delete(this.scheduled.values().next().value);this.nextProbeAt=Math.min(this.nextProbeAt??Infinity,...rows.map(r=>r.scheduledAt.getTime()));}
  start(){if(!this.timer){this.timer=setInterval(()=>{if(!this.busy)this.tickJob=this.tick().catch(()=>{this.failures=(this.failures||0)+1;});},1000);this.timer.unref?.();}}
  async tick(){if(this.busy||this.now()<(this.nextProbeAt||0))return;this.busy=true;
    try{const now=this.now(),rows=await this.db.TelemetrySnapshot.findAll({where:{kind:'FIRST_MINUTES',status:'PENDING'},order:[['scheduledAt','ASC']],limit:100}),pending=rows.filter(r=>Date.parse(r.scheduledAt)<=now);
      this.nextProbeAt=rows.find(r=>Date.parse(r.scheduledAt)>now)?.scheduledAt?.getTime?.()||now+15000;
      if(!pending.length)return;const positions=await this.db.Position.findAll({where:{id:[...new Set(pending.map(r=>r.positionId))]}}),map=new Map(positions.map(p=>[p.id,p]));
      for(const row of pending){const position=map.get(row.positionId),values=position?observe(position,row,{...this.read(position,Number(row.stage)),now:this.now(),restartedAt:this.restartedAt}):{status:'MISSING',observedAt:new Date(now),evidence:{missingReason:'POSITION_UNAVAILABLE'}};
        await this.db.TelemetrySnapshot.update(values,{where:{id:row.id,status:'PENDING'}});
      }
    }finally{this.busy=false;}
  }
  stop(){clearInterval(this.timer);this.timer=null;return this.tickJob;}
}
module.exports={FirstMinutes,OFFSETS,schedules,observe};
