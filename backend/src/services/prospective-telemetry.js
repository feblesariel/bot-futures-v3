// Fixed-size asynchronous queue. It never lends evidence to admission/risk.
class ProspectiveTelemetry {
  constructor(db,flow,{limit=256}={}){Object.assign(this,{db,flow,limit});this.queue=[];this.dropped=0;this.failures=0;this.seen=new Map();}
  milestone(op,stage,{position,at=Date.now(),evidence={}}={}){
    const id=position?`POSITION:${position.id}`:`OPPORTUNITY:${op.id}`,key=`SHADOW:${id}:${stage}`;
    if(this.seen.has(key))return;if(this.queue.length>=this.limit){this.dropped++;return;}
    let snapshot;try{snapshot=this.flow.snapshot(op.symbol,at);}catch{this.failures++;return;}
    this.seen.set(key,at);if(this.seen.size>4096)this.seen.delete(this.seen.keys().next().value);
    this.queue.push({snapshotKey:key,kind:'SHADOW_FLOW',stage,status:'RECORDED',mode:position?.mode||op.mode||'PAPER',settlementAsset:position?.settlementAsset||op.settlementAsset,paperGeneration:position?.paperGeneration??op.paperGeneration??null,measurementStartedAt:position?.thesis?.accountingPeriod?.startedAt??op.measurementStartedAt??null,symbol:op.symbol,strategy:op.strategy,direction:op.direction,opportunityId:op.dbId??null,positionId:position?.id??null,observedAt:new Date(at),evidence:{...snapshot,...evidence}});
    if(!this.flushing)this.flushing=Promise.resolve().then(()=>this.flush()).finally(()=>{this.flushing=null;});
  }
  async flush(){while(this.queue.length){const batch=this.queue.splice(0,32);try{await this.db.TelemetrySnapshot.bulkCreate(batch,{ignoreDuplicates:true});}catch{this.failures+=batch.length;}}}
}
module.exports=ProspectiveTelemetry;
