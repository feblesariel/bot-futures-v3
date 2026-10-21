// Conservative shared weight budget for public REST, independent of financial policy.
class PublicReadBudget {
  constructor({concurrency=4,weightPerMinute=1000,now=Date.now}={}){Object.assign(this,{concurrency,weightPerMinute,now});this.pending=[];this.active=0;this.history=[];this.maxActive=0;this.totalWeight=0;}
  run(weight,work,{priority=0}={}){return new Promise((resolve,reject)=>{if(this.pending.length>=8192){reject(Object.assign(Error('Public read queue full'),{code:'PUBLIC_READ_CAPACITY'}));return;}this.pending.push({weight,work,resolve,reject,priority,at:this.now()});this.drain();});}
  drain(){clearTimeout(this.timer);this.timer=null;const now=this.now();this.history=this.history.filter(r=>now-r.at<60000);let used=this.history.reduce((n,r)=>n+r.weight,0);
    while(this.active<this.concurrency&&this.pending.length){let index=0;for(let i=1;i<this.pending.length;i++)if(this.pending[i].priority>this.pending[index].priority)index=i;const next=this.pending[index];if(used+next.weight>this.weightPerMinute){this.timer=setTimeout(()=>this.drain(),Math.max(1,60001-(now-this.history[0].at)));return;}
      this.pending.splice(index,1);this.history.push({at:now,weight:next.weight});used+=next.weight;this.totalWeight+=next.weight;this.active++;this.maxActive=Math.max(this.maxActive,this.active);
      Promise.resolve().then(next.work).then(next.resolve,next.reject).finally(()=>{this.active--;this.drain();});
    }
  }
  snapshot(){const now=this.now();return {active:this.active,pending:this.pending.length,oldestMs:this.pending.length?now-this.pending[0].at:0,weightLastMinute:this.history.filter(r=>now-r.at<60000).reduce((n,r)=>n+r.weight,0),weightPerMinute:this.weightPerMinute,totalWeight:this.totalWeight,maxActive:this.maxActive};}
}
module.exports=PublicReadBudget;
