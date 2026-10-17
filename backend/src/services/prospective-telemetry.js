// Producers enqueue descriptors only. Snapshot generation and DB writes run
// outside admission/execution, with an explicit capture timestamp (no replay).
class ProspectiveTelemetry {
  constructor(db,flow,{limit=256,now=Date.now}={}){Object.assign(this,{db,flow,limit,now});this.queue=[];this.dropped=0;this.failures=0;this.persisted=0;this.seen=new Map();}
  milestone(op,stage,{position,at=Date.now(),evidence={}}={}){
    if(this.flow.enabled===false)return;
    if(this.now()<(this.retryAt||0)){this.dropped++;return;}
    const id=position?`POSITION:${position.id}`:`OPPORTUNITY:${op.id}`,key=`SHADOW:${id}:${stage}`;
    if(this.seen.has(key))return;if(this.queue.length>=this.limit){this.dropped++;return;}
    this.seen.set(key,at);if(this.seen.size>4096)this.seen.delete(this.seen.keys().next().value);
    this.queue.push({snapshotKey:key,kind:'SHADOW_FLOW',stage,status:'RECORDED',mode:position?.mode||op.mode||'PAPER',settlementAsset:position?.settlementAsset||op.settlementAsset,paperGeneration:position?.paperGeneration??op.paperGeneration??null,measurementStartedAt:position?.thesis?.accountingPeriod?.startedAt??op.measurementStartedAt??null,symbol:op.symbol,strategy:op.strategy,direction:op.direction,opportunityId:op.dbId??null,positionId:position?.id??null,milestoneAt:at,evidence});
    if(!this.flushing)this.flushing=new Promise(resolve=>setImmediate(resolve)).then(()=>this.flush()).catch(()=>{this.failures++;}).finally(()=>{this.flushing=null;});
  }
  async flush(){while(this.queue.length){if(this.now()<(this.retryAt||0)){this.dropped+=this.queue.length;this.queue=[];return;}const tasks=this.queue.splice(0,32),batch=[];
    for(const task of tasks){await new Promise(resolve=>setImmediate(resolve));try{const {milestoneAt,evidence,...row}=task,at=this.now();batch.push({...row,observedAt:new Date(at),evidence:{...this.flow.snapshot(row.symbol,at),...evidence,milestoneAt,snapshotObservedAt:at,captureLagMs:at-milestoneAt}});}catch{this.failures++;}}
    if(batch.length)try{await this.db.TelemetrySnapshot.bulkCreate(batch,{ignoreDuplicates:true});this.persisted+=batch.length;}catch{this.failures+=batch.length;this.retryAt=this.now()+30000;}
  }}
}
module.exports=ProspectiveTelemetry;
