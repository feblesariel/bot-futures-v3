const db=require('../models');
class EventService{
  async add(type,message='',level='INFO',metadata={}){try{const event=await db.Event.create({type,message,level,metadata,mode:metadata.mode || (await db.Configuration.findOne({attributes:['mode']}))?.mode || 'SYSTEM'});if(this.onOperationalEvent)void Promise.resolve().then(()=>this.onOperationalEvent(event)).catch(()=>{});return event;}catch(error){console.error(JSON.stringify({type:'EVENT_DB_ERROR',message:error.message}));return null;}}
}
module.exports=EventService;
