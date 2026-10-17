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
    contractExchangeEventTime:missingReason?null:contract.eventTime,markExchangeEventTime:missingReason||!valid(mark)?null:mark.eventTime,remainingQty:Number(position.remainingQuantity),currentSL:Number(position.currentStop),currentTP:Number(position.targetPrice),partialApplied:position.partialTaken===true,breakEvenApplied:Boolean(position.exitState?.breakEvenApplied||position.exitState?.breakEven?.applied||position.exitState?.breakEven?.appliedAt||position.exitState?.stopUpdates?.some(r=>r.reason==='BREAK_EVEN')),trailingApplied:Boolean(position.exitState?.stopUpdates?.some(r=>String(r.reason).includes('TRAILING')))}};
}
class FirstMinutes {
  constructor(db,read,{now=Date.now,context}={}){Object.assign(this,{db,read,now,context});this.restartedAt=now();this.busy=false;this.scheduled=new Set();this.queue=new Map();this.failures=0;this.dropped=0;this.reconcileCursor=0;}
  // Producer does no DB/network work. Reconciliation covers a crash before
  // this notification or a full queue. Never attach a financial transaction.
  enqueue(position){try{if(this.scheduled.has(position.id)||this.queue.has(position.id))return;const rows=schedules(position);if(!rows.length)return;if(this.queue.size>=256){this.dropped++;return;}this.queue.set(position.id,rows);}catch{this.failures++;}}
  async persistSchedules(rows){const now=this.now();const recovered=rows.map(row=>now>Date.parse(row.scheduledAt)+3000?{...row,status:'MISSING',observedAt:new Date(now),evidence:{...row.evidence,missingReason:'SCHEDULE_RECOVERED_TOO_LATE',contractPrice:null,markPrice:null,grossPriceR:null}}:row);
    if(recovered.length){await this.db.TelemetrySnapshot.bulkCreate(recovered,{ignoreDuplicates:true});this.nextProbeAt=Math.min(this.nextProbeAt??Infinity,now,...recovered.filter(r=>r.status==='PENDING').map(r=>Date.parse(r.scheduledAt)));}}
  async schedule(position){await this.persistSchedules(schedules(position));}
  async ensurePositions(positions){const pending=positions.filter(p=>p.thesis?.strategyEntryEvidence&&!this.scheduled.has(p.id)),rows=pending.flatMap(schedules);if(!rows.length)return;
    await this.persistSchedules(rows);for(const p of pending)this.scheduled.add(p.id);while(this.scheduled.size>4096)this.scheduled.delete(this.scheduled.values().next().value);}
  async reconcile(){
    const now=this.now();if(now<(this.nextReconcileAt||0))return;
    const {Op}=require('sequelize');
    // One initial keyset pass; later passes inspect only rows changed since
    // the previous completed pass, including late fills of older pending IDs.
    const context=this.context?await this.context():null,scope=context?require('./measurement').measurementWhere(context,'Position'):{};
    const key=JSON.stringify([context?.mode,context?.settlementAsset,context?.paperGeneration,context?.accountingPeriod?.generation]);
    if(this.reconcileKey!==key){this.reconcileKey=key;this.reconcileCursor=0;this.reconcileSince=null;this.reconcilePassAt=null;}
    this.reconcilePassAt??=now;
    const attributes=['id','mode','settlementAsset','paperGeneration','symbol','strategy','side',[require('sequelize').literal("JSON_OBJECT('entryFilledAt', JSON_EXTRACT(`thesis`, '$.entryFilledAt'), 'strategyEntryEvidence', JSON_EXTRACT(`thesis`, '$.strategyEntryEvidence.stage'), 'accountingPeriod', JSON_OBJECT('startedAt', JSON_EXTRACT(`thesis`, '$.accountingPeriod.startedAt')), 'opportunity', JSON_OBJECT('dbId', JSON_EXTRACT(`thesis`, '$.opportunity.dbId'), 'measurementStartedAt', JSON_EXTRACT(`thesis`, '$.opportunity.measurementStartedAt')))") ,'thesis']];
    const positions=await this.db.Position.findAll({attributes,where:{...scope,managedByBot:true,id:{[Op.gt]:this.reconcileCursor},status:['OPEN_PROTECTED','OPEN_UNPROTECTED','CLOSED'],...(this.reconcileSince!=null?{updatedAt:{[Op.gte]:new Date(this.reconcileSince)}}:{})},order:[['id','ASC']],limit:100});
    await this.ensurePositions(positions);
    if(positions.length===100)this.reconcileCursor=Number(positions.at(-1).id);
    else{this.reconcileCursor=0;this.reconcileSince=this.reconcilePassAt-1000;this.reconcilePassAt=null;this.nextReconcileAt=now+30000;}
  }
  start(){if(!this.timer){this.timer=setInterval(()=>{if(!this.busy)this.tickJob=this.tick().catch(()=>{this.failures=(this.failures||0)+1;});},1000);this.timer.unref?.();}}
  async tick(){if(this.busy)return;this.busy=true;
    try{
      if(this.now()<(this.retryAt||0))return;
      for(const [id,rows] of [...this.queue].slice(0,32)){try{await this.persistSchedules(rows);this.queue.delete(id);this.scheduled.add(id);}catch{this.failures++;this.retryAt=this.now()+30000;break;}}
      while(this.scheduled.size>4096)this.scheduled.delete(this.scheduled.values().next().value);
      try{await this.reconcile();}catch{this.failures++;this.retryAt=this.now()+30000;}
      if(this.now()<(this.nextProbeAt||0))return;
      const now=this.now(),rows=await this.db.TelemetrySnapshot.findAll({where:{kind:'FIRST_MINUTES',status:'PENDING'},order:[['scheduledAt','ASC']],limit:100}),pending=rows.filter(r=>Date.parse(r.scheduledAt)<=now);
      this.nextProbeAt=rows.find(r=>Date.parse(r.scheduledAt)>now)?.scheduledAt?.getTime?.()||now+15000;
      if(!pending.length)return;const positions=await this.db.Position.findAll({attributes:['id','side','entryPrice','stopPrice','remainingQuantity','currentStop','targetPrice','partialTaken','closedAt','exitState','symbol'],where:{id:[...new Set(pending.map(r=>r.positionId))]}}),map=new Map(positions.map(p=>[p.id,p]));
      for(const row of pending){const position=map.get(row.positionId),at=this.now(),scheduled=Date.parse(row.scheduledAt),readable=position&&!(position.closedAt&&Date.parse(position.closedAt)<=at)&&at>=scheduled&&at-scheduled<=3000&&this.restartedAt<=scheduled;
        const values=position?observe(position,row,{...(readable?this.read(position,Number(row.stage)):{}),now:at,restartedAt:this.restartedAt}):{status:'MISSING',observedAt:new Date(now),evidence:{missingReason:'POSITION_UNAVAILABLE'}};
        await this.db.TelemetrySnapshot.update(values,{where:{id:row.id,status:'PENDING'}});
      }
    }catch(error){this.retryAt=this.now()+30000;throw error;}finally{this.busy=false;}
  }
  stop(){clearInterval(this.timer);this.timer=null;return this.tickJob;}
}
module.exports={FirstMinutes,OFFSETS,schedules,observe};
