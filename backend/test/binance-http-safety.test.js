const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto'),axios=require('axios');
const {service}=require('./helpers'),Binance=service('binance'),keys={apiKey:'OFFLINE_ONLY_KEY',apiSecret:'OFFLINE_ONLY_SECRET'};
async function server(handler,work){
 const s=http.createServer(async(req,res)=>{try{await handler(req,res);}catch(e){res.statusCode=500;res.end(JSON.stringify({msg:e.message}));}});
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 try{return await work('http://127.0.0.1:'+s.address().port);}finally{await new Promise(resolve=>s.close(resolve));}
}
const reply=(res,status,data,retry)=>{res.writeHead(status,{'content-type':'application/json',...(retry!=null?{'retry-after':String(retry)}:{})});res.end(typeof data==='string'?data:JSON.stringify(data));};
function connect(b,origin){
 b.secrets={binance:async()=>keys};delete b.get;b.client=null;b.writeClient=null;b.signedTime=async()=>1792830000000;
 b.httpRequest=options=>{const u=new URL(options.url);assert.equal(u.origin,'https://fapi.binance.com');return axios.request({...options,url:origin+u.pathname+u.search,proxy:false});};
 return b;
}
const make=origin=>connect(new Binance({binance:async()=>keys},{add:async()=>{}}),origin);
test('Axios HTTP timeout is retried as a bounded public GET and retains safe failure evidence',async()=>{
 let calls=0;
 await server((_req,res)=>{calls++;if(calls===3)reply(res,200,{symbols:[]});},async origin=>{
  const b=make(origin);b.readWait=async()=>{};
  const send=b.httpRequest;b.httpRequest=options=>send({...options,timeout:30});
  assert.deepEqual((await b.read('futuresExchangeInfo',{},true)).symbols,[]);
  assert.equal(calls,3);
 });
 const b=make('http://127.0.0.1:1');let attempts=0;b.readWait=async()=>{};
 b.httpRequest=async()=>{attempts++;throw Object.assign(Error('timeout; secret request config'),{code:'ECONNABORTED',config:keys});};
 await assert.rejects(b.read('futuresExchangeInfo',{},true),error=>{
  assert.equal(error.code,'ECONNABORTED');assert.equal(attempts,3);
  assert.doesNotMatch(error.message,/credenciales|permisos/);
  const safe=service('runtime-safety').safeException(error);
  assert.match(safe.cause.message,/futuresExchangeInfo/);
  assert.match(safe.cause.message,/ECONNABORTED/);
  assert.doesNotMatch(JSON.stringify(safe),/OFFLINE_ONLY|secret request config/);
  return true;
 });
});
test('publicRest retries ECONNABORTED at most three times, while bans and private permission errors stay distinct',async t=>{
 const original=axios.get;t.after(()=>{axios.get=original;});
 const b=make('http://127.0.0.1:1');b.readWait=async()=>{};let calls=0;
 axios.get=async()=>{calls++;if(calls<3)throw Object.assign(Error('timeout'),{code:'ECONNABORTED'});return {data:[]};};
 assert.deepEqual(await b.publicRest('/fapi/v1/ticker/24hr'),[]);assert.equal(calls,3);
 calls=0;axios.get=async()=>{calls++;throw Object.assign(Error('timeout'),{code:'ECONNABORTED'});};
 await assert.rejects(b.publicRest('/fapi/v1/ticker/24hr'),{code:'BINANCE_PUBLIC_ERROR'});assert.equal(calls,3);
 for(const status of [429,418]){
  const limited=make('http://127.0.0.1:1');let requests=0;
  axios.get=async()=>{requests++;throw {response:{status,headers:{'retry-after':'120'}}};};
  await assert.rejects(limited.publicRest('/fapi/v1/ticker/24hr'),{code:'BINANCE_RATE_LIMIT'});assert.equal(requests,1);
 }
 b.httpRequest=async()=>({status:401,headers:{},data:'{"code":-2015,"msg":"denied"}'});
 await assert.rejects(b.account(),e=>e.code==='-2015'&&/credenciales o permisos/.test(e.message));
});
for(const status of [429,418])test('actual JSON HTTP '+status+' retains Retry-After and blocks remote actions, unlike the SDK error surface',async()=>{
 let calls=0;await server((_req,res)=>{calls++;reply(res,status,{code:-1003,msg:'Too many requests'},120);},async origin=>{
  const sdk=require('binance-api-node').default({...keys,httpFutures:origin,getTime:()=>1792830000000});
  await assert.rejects(sdk.futuresPositionRisk(),e=>e.code===-1003&&e.response===undefined);
  const b=make(origin);await assert.rejects(b.safetyRead('futuresPositionRisk'),e=>e.code===-1003&&e.response.status===status&&e.response.headers['retry-after']==='120');
  const limit=b.safetyRestrictions.find(r=>r.status===status);assert.ok(limit.until-Date.now()>119000);assert.equal(limit.scope,'ALL');
  const before=calls;await assert.rejects(b.safetyRead('futuresPositionRisk'),{code:'BINANCE_RATE_LIMIT'});assert.equal(calls,before);
 });
});
test('HTTP wire: signed algo cancel/query/order preserve durable IDs, trigger and large exchange IDs',async()=>{
 const seen=[];await server((req,res)=>{
  const u=new URL(req.url,'http://local'),signature=u.searchParams.get('signature');u.searchParams.delete('signature');
  assert.equal(req.headers['x-mbx-apikey'],keys.apiKey);assert.equal(signature,crypto.createHmac('sha256',keys.apiSecret).update(u.searchParams.toString()).digest('hex'));
  seen.push({method:req.method,path:u.pathname,args:Object.fromEntries(u.searchParams)});
  reply(res,200,'{"algoId":900719925474099312345,"clientAlgoId":"BOTV3_7_SL_NEW","algoStatus":"NEW"}');
 },async origin=>{
  const b=make(origin),c=await b.get(true);
  const order=await c.futuresOrder({symbol:'TESTUSDT',type:'STOP_MARKET',side:'SELL',closePosition:true,positionSide:'BOTH',workingType:'MARK_PRICE',newClientOrderId:'BOTV3_7_SL_NEW',stopPrice:'101.0'});
  assert.equal(order.algoId,'900719925474099312345');assert.equal(seen[0].path,'/fapi/v1/algoOrder');assert.equal(seen[0].args.algoType,'CONDITIONAL');
  assert.equal(seen[0].args.clientAlgoId,'BOTV3_7_SL_NEW');assert.equal(seen[0].args.triggerPrice,'101.0');assert.equal(seen[0].args.stopPrice,undefined);assert.equal(seen[0].args.newClientOrderId,undefined);
  await c.futuresCancelOrder({clientAlgoId:'BOTV3_7_SL_NEW'});await c.futuresGetAlgoOrder({clientAlgoId:'BOTV3_7_SL_NEW'});
  assert.deepEqual(seen.map(x=>[x.method,x.path]),[['POST','/fapi/v1/algoOrder'],['DELETE','/fapi/v1/algoOrder'],['GET','/fapi/v1/algoOrder']]);
 });
});
test('public clock and candle adapter preserve SDK data shapes without authentication; JSON bans remain visible',async()=>{
 await server((req,res)=>{
  assert.equal(req.headers['x-mbx-apikey'],undefined);const path=new URL(req.url,'http://local').pathname;
  if(path.endsWith('/time'))return reply(res,200,{serverTime:1792830000000});
  if(path.endsWith('/klines'))return reply(res,200,[[1000,'1','2','.5','1.5','50',299999,'75',10,'20','30','0']]);
  reply(res,418,{code:-1003,msg:'banned'},90);
 },async origin=>{
  const b=make(origin);assert.equal(await b.publicClient.futuresTime(),1792830000000);
  const [c]=await b.publicClient.futuresCandles({symbol:'TESTUSDT'});assert.deepEqual([c.openTime,c.closeTime,c.close,c.quoteVolume,c.trades],[1000,299999,'1.5','75',10]);
  await assert.rejects(b.publicClient.futuresExchangeInfo(),e=>e.response.status===418);assert.ok(b.safetyRestrictions.some(r=>r.status===418));
 });
});
test('socket errors never expose request config, credentials or signed URLs and never retry POST',async()=>{
 const b=make('http://127.0.0.1:1');let calls=0;
 b.httpRequest=async()=>{calls++;throw Object.assign(Error('private request config'),{code:'ECONNRESET',config:{headers:{'X-MBX-APIKEY':keys.apiKey},secret:keys.apiSecret}});};
 const c=await b.get(true);await assert.rejects(c.futuresOrder({symbol:'TESTUSDT',type:'MARKET',reduceOnly:true,quantity:'1',side:'SELL',newClientOrderId:'BOTV3_7_CLOSE_TEST'}),e=>{
  assert.equal(e.code,'ECONNRESET');assert.equal(JSON.stringify(e).includes(keys.apiKey),false);assert.equal(JSON.stringify(e).includes(keys.apiSecret),false);return true;
 });assert.equal(calls,1);
});
test('HTTP errors thrown by an adapter/proxy preserve the ban but strip request credentials',async()=>{
 const b=make('http://127.0.0.1:1');b.httpRequest=async()=>{throw {config:{headers:keys},response:{status:418,headers:{'retry-after':'180'},data:'{"code":-1003,"msg":"banned"}'}};};
 await assert.rejects(b.safetyRead('futuresPositionRisk'),error=>{assert.equal(error.response.status,418);assert.equal(error.code,-1003);assert.equal(error.config,undefined);return true;});
 assert.ok(b.safetyRestrictions.some(r=>r.until-Date.now()>179000));
});
for(const limited of [false,true])test('full replacement over simulated HTTP: '+(limited?'JSON 429, durable critical state, then one close after expiry':'cancel, confirm, create, confirm correct protection'),async t=>{
 const f=require('../test-support/safety-transport-fixture').fixture(),trace=[];const start=performance.now();
 await server(async(req,res)=>{
  const u=new URL(req.url,'http://local'),p=Object.fromEntries(u.searchParams);trace.push(req.method+' '+u.pathname);
  if(req.method==='POST'&&u.pathname.endsWith('/algoOrder')){
   assert.equal(f.remote.get(f.old.clientOrderId).status,'CANCELED');
   if(limited)return reply(res,429,{code:-1003,msg:'request weight exceeded'},120);
   return reply(res,200,await f.client.futuresOrder({...p,newClientOrderId:p.clientAlgoId,stopPrice:p.triggerPrice,closePosition:p.closePosition==='true'}));
  }
  let value;
  if(req.method==='DELETE')value=await f.client.futuresCancelOrder(p);
  else if(req.method==='POST')value=await f.client.futuresOrder({...p,reduceOnly:p.reduceOnly==='true'});
  else if(u.pathname.endsWith('/positionRisk'))value=await f.client.futuresPositionRisk(p);
  else if(u.pathname.endsWith('/openOrders'))value=await f.client.futuresOpenOrders(p);
  else if(u.pathname.endsWith('/openAlgoOrders'))value=await f.client.futuresGetOpenAlgoOrders(p);
  else if(u.pathname.endsWith('/algoOrder'))value=await f.client.futuresGetAlgoOrder(p);
  else if(u.pathname.endsWith('/allOrders'))value=await f.client.futuresAllOrders(p);
  else if(u.pathname.endsWith('/userTrades'))value=await f.client.futuresUserTrades(p);
  else value=await f.client.futuresGetOrder(p);
  reply(res,200,value);
 },async origin=>{
  connect(f.b,origin);
  if(!limited){
   await f.replace();assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');assert.equal(f.p.thesis.stopReplacement.protectionKnowledge,'NEW_CONFIRMED');
   assert.equal(f.p.status,'RECONCILING');assert.equal(f.amount(),1);assert.equal(trace.filter(x=>x==='POST /fapi/v1/order').length,0);
   t.diagnostic(JSON.stringify({elapsedMs:performance.now()-start,gapMs:f.p.thesis.stopReplacement.protectionGapMs,transport:'loopback HTTP; not WAN'}));return;
  }
  await assert.rejects(f.replace());assert.equal(f.p.thesis.stopReplacement.state,'MANUAL_REVIEW_REQUIRED');
  assert.ok(f.p.thesis.stopReplacement.safetyRestrictions.some(r=>r.status===429&&r.until-Date.now()>119000));
  assert.equal(trace.filter(x=>x==='POST /fapi/v1/order').length,0);f.releaseRate();await f.recover();
  assert.equal(f.amount(),0);assert.equal(trace.filter(x=>x==='POST /fapi/v1/order').length,1);assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');
  t.diagnostic(JSON.stringify({elapsedMs:performance.now()-start,transport:'loopback HTTP; exchange restriction expiry accelerated',requests:trace.length}));
 });
});
