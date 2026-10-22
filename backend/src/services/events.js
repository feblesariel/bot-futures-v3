const db=require('../models');
class EventService{
  add(...args){
    if(this.closed)return Promise.resolve(null);
    this.pending ||= new Set();
    const task=this.persist(...args).finally(()=>this.pending.delete(task));
    this.pending.add(task);return task;
  }
  async persist(type,message='',level='INFO',metadata={}){try{const event=await db.Event.create({type,message,level,metadata,mode:metadata.mode || (await db.Configuration.findOne({attributes:['mode']}))?.mode || 'SYSTEM'});try{this.onConsoleEvent?.(event);}catch{}if(this.onOperationalEvent)void Promise.resolve().then(()=>this.onOperationalEvent?.(event)).catch(()=>{});return event;}catch(error){const now=Date.now();if(!this.lastConsoleFailureAt||now-this.lastConsoleFailureAt>=60000){this.lastConsoleFailureAt=now;console.error('[CRITICAL] No se pudo persistir la auditoría de eventos ('+(error.original?.code||error.code||'EVENT_DB_ERROR')+').');}return null;}}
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
