const {EventEmitter}=require('node:events');
class FakeSocket extends EventEmitter {
  constructor(url){super();this.url=url;this.readyState=0;this.streams=new Set();setImmediate(()=>{if(this.readyState===0){this.readyState=1;this.emit('open');}});}
  send(text,done){const req=JSON.parse(text);for(const name of req.params)req.method==='SUBSCRIBE'?this.streams.add(name):this.streams.delete(name);setImmediate(()=>this.emit('message',Buffer.from(JSON.stringify({id:req.id,result:null}))));done?.();}
  terminate(){this.readyState=3;this.emit('close');}
  ping(){this.emit('pong');}
  event(stream,data){this.emit('message',Buffer.from(JSON.stringify({stream,data})));}
}
module.exports={FakeSocket};
