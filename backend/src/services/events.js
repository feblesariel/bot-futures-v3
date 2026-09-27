const db=require('../models');
class EventService{
  async add(type,message='',level='INFO',metadata={}){try{return await db.Event.create({type,message,level,metadata});}catch(error){console.error(JSON.stringify({type:'EVENT_DB_ERROR',message:error.message}));return null;}}
}
module.exports=EventService;
