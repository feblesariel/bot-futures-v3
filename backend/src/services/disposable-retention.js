const {Op,QueryTypes}=require('sequelize');
// Only disposable observations. Financial entities and first-minutes trade audit
// are never deleted here. Runs in small keyset batches, outside financial transactions.
class DisposableRetention {
  constructor({intervalMs=30000,batchSize=200,maxBatches=2,now=Date.now}={}){Object.assign(this,{intervalMs,batchSize,maxBatches,now});this.last=new Map();this.cursors=new Map();this.stats={runs:0,examined:0,deleted:0,protected:0,failures:0};}
  async run(db,{mode,cycleId},now=this.now()){
    if(this.busy||now-(this.last.get(mode)||0)<this.intervalMs)return;
    this.busy=true;this.last.set(mode,now);this.stats.runs++;
    try{
      for(const table of ['MarketSnapshots','TelemetrySnapshots'])for(let batch=0;batch<this.maxBatches;batch++){
        const key=mode+':'+table,cursor=this.cursors.get(key)||0,cutoff=new Date(now-(table==='MarketSnapshots'?14:30)*86400000);
        const columns=table==='MarketSnapshots'?'id,createdAt,cycleId':'id,createdAt,kind,status,positionId,opportunityId';
        const rows=await db.sequelize.query(`SELECT /*+ MAX_EXECUTION_TIME(100) */ ${columns} FROM ${table} WHERE id > $cursor ORDER BY id LIMIT ${this.batchSize}`,{bind:{cursor},type:QueryTypes.SELECT});
        this.stats.examined+=rows.length;if(!rows.length){this.cursors.set(key,0);break;}
        this.cursors.set(key,Number(rows.at(-1).id));
        // Insertion IDs delimit the batch; date checks never require scanning a JSON column.
        let candidates=rows.filter(r=>new Date(r.createdAt)<cutoff);
        if(table==='MarketSnapshots'){
          candidates=candidates.filter(r=>r.cycleId!==cycleId);
          const cycles=[...new Set(candidates.map(r=>r.cycleId).filter(Boolean))];
          if(cycles.length){
            // If the bounded audit-reference check cannot finish, retain the batch.
            const refs=await db.sequelize.query('SELECT /*+ MAX_EXECUTION_TIME(100) */ DISTINCT cycleId FROM Decisions WHERE mode=$mode AND cycleId IN ('+cycles.map((_,i)=>'$c'+i).join(',')+') AND (positionId IS NOT NULL OR status=\'EXECUTED\') LIMIT 201',{bind:{mode,...Object.fromEntries(cycles.map((v,i)=>['c'+i,v]))},type:QueryTypes.SELECT});
            const kept=new Set(refs.map(r=>r.cycleId));candidates=candidates.filter(r=>!kept.has(r.cycleId));
          }
        }else{
          candidates=candidates.filter(r=>r.kind==='SHADOW_FLOW'&&r.status!=='PENDING'&&r.positionId==null);
          const ids=[...new Set(candidates.map(r=>r.opportunityId).filter(Boolean))];
          if(ids.length){const references=await db.Opportunity.findAll({attributes:['id','status','positionId'],where:{id:ids},raw:true});
            const protectedIds=new Set(references.filter(r=>r.positionId!=null||require('./opportunity-lifecycle').isActiveOpportunity(r)||r.status==='EXECUTED').map(r=>r.id));
            candidates=candidates.filter(r=>!protectedIds.has(r.opportunityId));}
        }
        const ids=candidates.map(r=>r.id);this.stats.protected+=rows.filter(r=>new Date(r.createdAt)<cutoff).length-ids.length;
        if(ids.length){const model=table==='MarketSnapshots'?db.MarketSnapshot:db.TelemetrySnapshot;this.stats.deleted+=await model.destroy({where:{id:{[Op.in]:ids},mode},limit:this.batchSize});}
        // Fresh tail: revisit from the oldest IDs on the next periodic pass.
        if(rows.length<this.batchSize||rows.every(r=>new Date(r.createdAt)>=cutoff)){this.cursors.set(key,0);break;}
      }
    }catch(error){this.stats.failures++;this.stats.lastError=error.original?.code||error.code||'RETENTION_FAILED';}
    finally{this.busy=false;}
  }
  snapshot(){return {...this.stats,busy:Boolean(this.busy),batchSize:this.batchSize,maxBatches:this.maxBatches,intervalMs:this.intervalMs,marketDays:14,shadowDays:30};}
}
module.exports=DisposableRetention;
