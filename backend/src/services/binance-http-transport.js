// The installed SDK discards HTTP status/Retry-After for JSON errors. Preserve
// that evidence at the HTTP boundary. No retries, credential logging or mode
// decisions here; ownership/admission remain in BinanceService.
const axios=require('axios'),crypto=require('node:crypto'),json=require('json-bigint')({storeAsString:true});
const reads={futuresAccountInfo:'/fapi/v2/account',futuresPositionRisk:'/fapi/v2/positionRisk',
 futuresPositionMode:'/fapi/v1/positionSide/dual',futuresUserTrades:'/fapi/v1/userTrades',futuresIncome:'/fapi/v1/income',
 futuresOpenOrders:'/fapi/v1/openOrders',futuresGetOpenAlgoOrders:'/fapi/v1/openAlgoOrders',futuresGetAlgoOrder:'/fapi/v1/algoOrder',
 futuresGetOrder:'/fapi/v1/order',futuresAllOrders:'/fapi/v1/allOrders',futuresLeverageBracket:'/fapi/v1/leverageBracket',futuresCommissionRate:'/fapi/v1/commissionRate'};
const writes={futuresLeverage:'/fapi/v1/leverage',futuresMarginType:'/fapi/v1/marginType'};
const publicPaths={futuresTime:'/fapi/v1/time',futuresCandles:'/fapi/v1/klines',futuresMarkPrice:'/fapi/v1/premiumIndex',futuresExchangeInfo:'/fapi/v1/exchangeInfo'};
const candleFields=['openTime','open','high','low','close','volume','closeTime','quoteVolume','trades','baseAssetVolume','quoteAssetVolume'];
async function request(service,path,payload,method,keys,timeout=12000){
 const query=new URLSearchParams(Object.entries(payload).filter(([,value])=>value!=null).map(([key,value])=>[key,String(value)]));
 if(keys){query.set('recvWindow',String(payload.recvWindow??5000));query.set('timestamp',String(await service.signedTime()));
  query.set('signature',crypto.createHmac('sha256',keys.apiSecret).update(query.toString()).digest('hex'));
  if(method!=='GET')await service.assertWriteLease();
 }
 // Recheck after clock/lease awaits; a concurrent response may have imposed a ban.
 const purpose=method==='GET'?'READ':method==='DELETE'?'CANCEL_PROTECTION':payload.closePosition?(String(payload.type).startsWith('STOP')?'SL':'TP'):payload.reduceOnly?'CLOSE':'ENTRY';
 require('./binance-safety-rate').check(service,purpose,purpose!=='ENTRY');
 let response;
 try{response=await (service.httpRequest||axios.request)({url:'https://fapi.binance.com'+path+(query.size?'?'+query:''),method,
   headers:keys?{'X-MBX-APIKEY':keys.apiKey}:{},timeout,proxy:false,maxRedirects:0,responseType:'text',transformResponse:[value=>value],validateStatus:()=>true});}
 catch(error){
  // Do not expose Axios config/headers/signed URL in persisted exceptions.
  if(error.response)response={status:error.response.status,headers:error.response.headers,data:error.response.data};
  else throw Object.assign(Error('Transporte Binance sin respuesta confirmada.'),{code:error.code||'BINANCE_HTTP_UNKNOWN'});
 }
 let data;try{data=typeof response.data==='string'?json.parse(response.data):response.data;}catch{
  data=null;
 }
 if(!(response.status>=200&&response.status<300)||data===null||data===undefined){
  throw Object.assign(Error(data?.msg||'Respuesta HTTP Binance no confirmada.'),{code:data?.code??'BINANCE_HTTP_'+response.status,
   response:{status:response.status,headers:response.headers}});
 }
 return data;
}
function guarded(service,work){return Promise.resolve().then(work).catch(error=>{service.responseFailure(error);throw error;});}
function attachPrivate(service,client,keys){
 for(const [name,path]of Object.entries(reads))client[name]=(payload={},options={})=>guarded(service,()=>request(service,
  payload.conditional||payload.clientAlgoId||payload.algoId?(name==='futuresGetOrder'?'/fapi/v1/algoOrder':name==='futuresOpenOrders'?'/fapi/v1/openAlgoOrders':name==='futuresAllOrders'?'/fapi/v1/allAlgoOrders':path):path,
  Object.fromEntries(Object.entries(payload).filter(([key])=>key!=='conditional')),'GET',keys,options.timeout));
 for(const [name,path]of Object.entries(writes))client[name]=(payload={})=>guarded(service,()=>request(service,path,payload,'POST',keys));
 client.futuresOrder=(payload={},options={})=>guarded(service,()=>{
  const conditional=['STOP','STOP_MARKET','TAKE_PROFIT','TAKE_PROFIT_MARKET','TRAILING_STOP_MARKET'].includes(payload.type),args={...payload};
  if(conditional){args.clientAlgoId=args.clientAlgoId||args.newClientOrderId;if(!args.clientAlgoId)throw Object.assign(Error('Falta identidad durable.'),{code:'CLIENT_ID_REQUIRED',postNotSent:true});
   delete args.newClientOrderId;args.algoType='CONDITIONAL';if(args.stopPrice!=null){args.triggerPrice=args.triggerPrice??args.stopPrice;delete args.stopPrice;}}
  else if(!args.newClientOrderId)throw Object.assign(Error('Falta identidad durable.'),{code:'CLIENT_ID_REQUIRED',postNotSent:true});
  return request(service,conditional?'/fapi/v1/algoOrder':'/fapi/v1/order',args,'POST',keys,options.timeout);
 });
 client.futuresCancelOrder=(payload={},options={})=>guarded(service,()=>request(service,
  payload.conditional||payload.clientAlgoId||payload.algoId?'/fapi/v1/algoOrder':'/fapi/v1/order',
  Object.fromEntries(Object.entries(payload).filter(([key])=>key!=='conditional')),'DELETE',keys,options.timeout));
 return client;
}
function attachPublic(service,client){
 for(const [name,path]of Object.entries(publicPaths))client[name]=(payload={})=>guarded(service,async()=>{
  const result=await request(service,path,name==='futuresCandles'?{interval:'5m',...payload}:payload,'GET');
  return name==='futuresTime'?result.serverTime:name==='futuresCandles'?result.map(row=>Object.fromEntries(candleFields.map((key,index)=>[key,row[index]]))):result;
 });
 return client;
}
module.exports={attachPrivate,attachPublic};
