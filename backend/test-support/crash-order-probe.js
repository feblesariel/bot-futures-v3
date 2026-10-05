// A real abruptly-exiting Node process with a durable fake exchange/ledger.
const fs=require('node:fs');
const {executionFixture}=require('./execution-fixture'),{row}=require('../test/helpers');
const filename=process.argv[2],phase=process.argv[3],purpose=process.argv[4]||'ENTRY',f=executionFixture();
if(fs.existsSync(filename)){
  const state=JSON.parse(fs.readFileSync(filename,'utf8'));
  f.orders.push(...state.orders.map(row));f.venue.orders=new Map(state.exchange);Object.assign(f.venue,{quantity:state.quantity,posts:state.posts,nextId:state.nextId,fills:state.fills});
}else if(purpose!=='ENTRY')f.venue.quantity=100;
const persist=()=>fs.writeFileSync(filename,JSON.stringify({orders:f.orders.map(o=>o.toJSON()),exchange:[...f.venue.orders],quantity:f.venue.quantity,posts:f.venue.posts,nextId:f.venue.nextId,fills:f.venue.fills}));
const decorate=o=>{if(o.decorated)return;o.decorated=true;const update=o.update;o.update=async values=>{
  const result=await update.call(o,values);persist();if(phase==='AFTER_ACK'&&values.exchangeOrderId)process.exit(41);return result;
};};
f.orders.forEach(decorate);
const model=require('../src/models').Order,create=model.findOrCreate;
model.findOrCreate=async options=>{const result=await create(options);decorate(result[0]);persist();if(phase==='BEFORE_POST')process.exit(41);return result;};
const post=f.venue.post.bind(f.venue);f.venue.post=async params=>{const result=await post(params);persist();if(phase==='AFTER_ACCEPT')process.exit(41);return result;};
const protective=purpose.startsWith('SL')||purpose==='TP';
const params=protective?{type:purpose==='TP'?'TAKE_PROFIT_MARKET':'STOP_MARKET',side:'SELL',closePosition:true,stopPrice:90,workingType:'MARK_PRICE',positionSide:'BOTH'}:
  {type:'MARKET',side:purpose==='ENTRY'?'BUY':'SELL',quantity:purpose==='PARTIAL'?'37':'100',...(purpose==='ENTRY'?{}:{reduceOnly:true})};
void f.e.order(f.p,purpose,params).then(result=>{persist();console.log(JSON.stringify({state:result.local.status,posts:f.venue.posts,orders:f.orders.length}));},error=>{
  persist();console.log(JSON.stringify({code:error.code,posts:f.venue.posts,orders:f.orders.length}));if(error.code!=='ORDER_UNCERTAIN')process.exitCode=1;
});
