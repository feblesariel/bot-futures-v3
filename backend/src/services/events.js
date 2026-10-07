const db=require('../models');
class EventService{
  add(...args){
    if(this.closed)return Promise.resolve(null);
    this.pending ||= new Set();
    const task=this.persist(...args).finally(()=>this.pending.delete(task));
    this.pending.add(task);return task;
  }
  async persist(type,message='',level='INFO',metadata={}){try{const event=await db.Event.create({type,message,level,metadata,mode:metadata.mode || (await db.Configuration.findOne({attributes:['mode']}))?.mode || 'SYSTEM'});if(this.onOperationalEvent)void Promise.resolve().then(()=>this.onOperationalEvent?.(event)).catch(()=>{});return event;}catch(error){console.error(JSON.stringify({type:'EVENT_DB_ERROR',message:error.message}));return null;}}
  shutdown(){
    if(this.shutdownPromise)return this.shutdownPromise;
    // Producers stop first; retain required audit writes until their completion.
    this.shutdownPromise=(async()=>{
      while(this.pending?.size)await Promise.allSettled([...this.pending]);
      this.closed=true;
    })();
    return this.shutdownPromise;
  }
}
module.exports=EventService;
