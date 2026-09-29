const Binance=require('binance-api-node').default;
const axios=require('axios');
const db=require('../models');
const {observe}=require('./connection-diagnostics');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deadline=async promise=>{let timer;try{return await Promise.race([promise,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Binance request timeout'),{code:'ETIMEDOUT'})),12000);})]);}finally{clearTimeout(timer);}};
const fail=(message,code,status=409)=>Object.assign(Error(message),{code,status});
const truth=value=>value===true||value==='true';

function normalizeOrder(order,algo=false){
  return {...order,algo,orderId:String(order.algoId??order.orderId),clientOrderId:order.clientAlgoId||order.clientOrderId,
    type:order.orderType||order.type,status:order.algoStatus||order.status,stopPrice:order.triggerPrice??order.stopPrice,
    origQty:order.quantity??order.origQty,executedQty:order.executedQty||'0',avgPrice:order.actualPrice||order.avgPrice||'0',
    closePosition:truth(order.closePosition),reduceOnly:truth(order.reduceOnly),positionSide:order.positionSide||'BOTH'};
}

class BinanceService{
  constructor(secrets,events){this.secrets=secrets;this.events=events;this.client=null;this.publicClient=Binance({wsFuturesMarket:'wss://fstream.binance.com/market/ws'});this.timeOffset=0;this.timeSyncedAt=0;this.timeSyncPromise=null;this.filters=new Map();this.cooldownUntil=0;}
  async syncTime(){
    if(this.timeSyncPromise)return this.timeSyncPromise;
    this.timeSyncPromise=(async()=>{const start=Date.now();const server=Number(await observe('binance-rest','futuresTime','fapi.binance.com',()=>deadline(this.publicClient.futuresTime())));if(!Number.isFinite(server))throw fail('Hora Binance no disponible.','BINANCE_TIME',503);this.timeOffset=server-(start+Date.now())/2;this.timeSyncedAt=Date.now();})().finally(()=>{this.timeSyncPromise=null;});return this.timeSyncPromise;
  }
  async signedTime(){if(Date.now()-this.timeSyncedAt>60000)await this.syncTime();return Math.floor(Date.now()+this.timeOffset-250);}
  async get(){if(!this.client){const keys=await this.secrets.binance();this.client=Binance({...keys,getTime:()=>this.signedTime(),httpBase:'https://api.binance.com',httpFutures:'https://fapi.binance.com'});}return this.client;}
  async read(method,args={},publicOnly=false){
    if(!['futuresTime','futuresCandles','futuresMarkPrice','futuresAccountInfo','futuresPositionRisk','futuresPositionMode','futuresUserTrades','futuresIncome','futuresOpenOrders','futuresGetOpenAlgoOrders','futuresGetAlgoOrder','futuresGetOrder','futuresExchangeInfo','futuresLeverageBracket'].includes(method))throw fail('Este endpoint no está permitido como lectura.','READ_ONLY_GUARD');
    for(let attempt=0;attempt<3;attempt++){
      if(this.cooldownUntil>Date.now())throw fail('Binance limitó las consultas. Se reintentará tras la pausa del servidor.','BINANCE_RATE_LIMIT',503);
      try{return await observe('binance-rest',method,'fapi.binance.com',async()=>deadline((publicOnly?this.publicClient:await this.get())[method](args)),attempt);}
      catch(error){
        const status=error.response?.status||error.status,code=Number(error.code);
        if(code===-1021&&attempt<2){await this.syncTime();continue;}
        if(status===429||status===418||code===-1003){this.cooldownUntil=Date.now()+Math.max(60000,Number(error.response?.headers?.get?.('retry-after')||error.response?.headers?.['retry-after']||60)*1000);throw fail('Binance limitó temporalmente las consultas.','BINANCE_RATE_LIMIT',503);}
        if(attempt<2&&(status>=500||[-1000,-1001,-1007,-1008].includes(code)||['ETIMEDOUT','ECONNRESET','EAI_AGAIN','ECONNREFUSED'].includes(error.code))){await wait(400*2**attempt);continue;}
        if(code===-2013||code===-2011)throw fail('Orden no encontrada en Binance.',String(code),404);
        throw fail(code===-2015||code===-2014?'Binance rechazó las credenciales o permisos Futures.':'No se pudo consultar Binance. Revise conexión, credenciales y permisos.',String(error.code||'BINANCE_READ_ERROR'),503);
      }
    }
  }
  candles(args){return this.read('futuresCandles',args,true);}
  candlesWs(symbol,interval,callback){return observe('binance-ws','futuresCandles','fstream.binance.com',()=>this.publicClient.ws.futuresCandles(symbol,interval,callback));}
  async publicRest(path){for(let attempt=0;attempt<3;attempt++){if(this.cooldownUntil>Date.now())throw fail('Binance limitó temporalmente las consultas públicas.','BINANCE_RATE_LIMIT',503);try{return await observe('binance-rest','publicRest','fapi.binance.com',async()=>(await axios.get(`https://fapi.binance.com${path}`,{timeout:12000})).data,attempt);}catch(error){const status=error.response?.status;if(status===429||status===418){this.cooldownUntil=Date.now()+60000;throw fail('Binance limitó temporalmente las consultas públicas.','BINANCE_RATE_LIMIT',503);}if(attempt===2||!(status>=500||['ETIMEDOUT','ECONNRESET','EAI_AGAIN'].includes(error.code)))throw fail('No se pudieron obtener datos públicos de Binance.','BINANCE_PUBLIC_ERROR',503);await wait(400*2**attempt);}}}
  exchangeInfo(){return this.read('futuresExchangeInfo',{},true);}
  tickerBulk(){return this.publicRest('/fapi/v1/ticker/24hr');}
  bookBulk(){return this.publicRest('/fapi/v1/ticker/bookTicker');}
  async fundingInfo(){if(this.fundingMetadata&&Date.now()-this.fundingMetadata.at<3600000)return this.fundingMetadata.rows;const rows=await this.publicRest('/fapi/v1/fundingInfo');this.fundingMetadata={at:Date.now(),rows};return rows;}
  fundingBulk(){return this.publicRest('/fapi/v1/premiumIndex');}
  fundingHistory(symbol,startTime,endTime){const query=new URLSearchParams({symbol,startTime:String(startTime),endTime:String(endTime),limit:'1000'});return this.publicRest(`/fapi/v1/fundingRate?${query}`);}
  markPrice(symbol){return this.read('futuresMarkPrice',{symbol},true);}
  account(){return this.read('futuresAccountInfo');}
  positions(){return this.read('futuresPositionRisk');}
  positionMode(){return this.read('futuresPositionMode');}
  leverageBrackets(symbol){return this.read('futuresLeverageBracket',symbol?{symbol}:{});}
  trades(symbol,args={}){return this.read('futuresUserTrades',{symbol,...args});}
  async income(args={}){let cursor=Number(args.startTime||0),rows=[];for(let page=0;page<100;page++){const batch=await this.read('futuresIncome',{...args,startTime:cursor||undefined,limit:1000});rows.push(...batch);if(batch.length<1000)return rows;const last=Math.max(...batch.map(item=>Number(item.time)||0));if(!last||last<cursor)break;cursor=last+1;}throw fail('Historial de ingresos demasiado extenso para confirmar riesgo.','INCOME_INCOMPLETE',503);}

  async privateDiagnostic(settlementAsset='USDT'){
    const [account,mode,positions] = await Promise.all([this.account(),this.positionMode(),this.positions()]);
    const active = positions.filter(item=>Math.abs(Number(item.positionAmt))>0);
    const symbols = [...new Set(active.map(item=>item.symbol))].slice(0,10);
    const orderGroups = await Promise.all(symbols.map(async symbol=>({symbol,orders:await this.openOrders(symbol)})));
    const sampleSymbol = symbols[0] || `BTC${settlementAsset}`;
    const exchange = await this.exchangeWithBrackets(sampleSymbol);
    return {
      ok:true,
      readOnly:true,
      canTrade:account.canTrade === true,
      multiAssetsMargin:truth(account.multiAssetsMargin),
      positionMode:truth(mode.dualSidePosition)?'HEDGE':'ONE_WAY',
      activePositions:active.length,
      symbols,
      openOrders:orderGroups.reduce((sum,item)=>sum+item.orders.length,0),
      conditionalOrders:orderGroups.reduce((sum,item)=>sum+item.orders.filter(order=>order.algo).length,0),
      assets:(account.assets||[]).filter(item=>['USDC','USDT'].includes(item.asset)).map(item=>({asset:item.asset,walletBalance:item.walletBalance,availableBalance:item.availableBalance,accountEquity:item.marginBalance ?? Number(item.walletBalance)+Number(item.unrealizedProfit),unrealizedPnl:item.unrealizedProfit,usedMargin:item.positionInitialMargin})),
      positions:active.map(p=>({symbol:p.symbol,positionSide:p.positionSide,quantity:Math.abs(Number(p.positionAmt)),entryPrice:p.entryPrice,markPrice:p.markPrice,unrealizedPnl:p.unRealizedProfit,leverage:p.leverage,marginMode:p.marginType,isolatedMargin:p.isolatedMargin,liquidationPrice:p.liquidationPrice})),
      protection:active.map(p=>{const orders=orderGroups.find(g=>g.symbol===p.symbol)?.orders||[];const found=require('./live-orders').protectiveOrders(p,orders,{managedByBot:false});return {symbol:p.symbol,positionSide:p.positionSide,stopLoss:found.stop?.stopPrice||null,takeProfit:found.target?.stopPrice||null,source:'BINANCE',protected:Boolean(found.stop&&found.target)};}),
      exchangeSample:{symbol:sampleSymbol,tick:exchange.tick,step:exchange.step,minQty:exchange.minQty,maxQty:exchange.maxQty,minNotional:exchange.minNotional,brackets:exchange.brackets.length}
    };
  }
  async openOrders(symbol){const regular=await this.read('futuresOpenOrders',symbol?{symbol}:{});const algo=await this.read('futuresGetOpenAlgoOrders',symbol?{symbol}:{});return [...regular.map(x=>normalizeOrder(x)),...(Array.isArray(algo)?algo:algo.orders||[]).map(x=>normalizeOrder(x,true))];}
  async orderByClientId(symbol,clientOrderId,algo=false){
    try{return normalizeOrder(await this.read(algo?'futuresGetAlgoOrder':'futuresGetOrder',algo?{clientAlgoId:clientOrderId}:{symbol,origClientOrderId:clientOrderId}),algo);}
    catch(error){if(['-2013','-2011'].includes(error.code))return null;throw error;}
  }
  async assertTrading(context,purpose='ENTRY'){
    if(require('../config').databaseLeaseReady === false)throw fail('No hay ownership exclusivo de la base. Mutaciones LIVE bloqueadas.','DATABASE_LEASE_LOST',503);
    const bot=await db.Configuration.findOne({where:{singletonKey:1}});
    const protective=['SL','TP','CLOSE','CANCEL_PROTECTION'].includes(purpose);if(context?.mode!=='LIVE'||bot?.mode!=='LIVE'||(!protective&&bot.state!=='RUNNING')||!require('../config').liveEnabled)throw fail('LIVE no está habilitado para enviar órdenes reales.','LIVE_TRADING_GUARD');
    if(context.imported||context.managedByBot===false)throw fail('Posición importada: sólo lectura. Gestione esta posición directamente en Binance.','IMPORTED_READ_ONLY');
    const owned = context.id && await db.Position.findByPk(context.id);
    if(!owned || !owned.managedByBot || owned.mode !== 'LIVE' || owned.symbol !== context.symbol || owned.strategy === 'IMPORTED')throw fail('No se pudo demostrar ownership de la posición LIVE.','LIVE_OWNERSHIP_CONFLICT');
    if(this.cooldownUntil>Date.now())throw fail('Binance está en pausa por rate limit.','BINANCE_RATE_LIMIT',503);
  }
  async submit(params,context,purpose='ENTRY'){
    if(params.symbol !== context.symbol)throw fail('Contrato de orden y posición no coinciden.','ORDER_OWNERSHIP');
    if(!params.newClientOrderId?.startsWith(`BOTV3_${context.id}_`))throw fail('Identificador de orden ajeno a esta posición.','ORDER_OWNERSHIP');
    const intent=await db.Order.findOne({where:{positionId:context.id,mode:'LIVE',symbol:params.symbol,clientOrderId:params.newClientOrderId}});
    if(!intent)throw fail('La intención de orden debe persistirse antes de Binance.','ORDER_OWNERSHIP');
    await this.assertTrading(context,purpose);if(purpose==='CLOSE'&&(params.type!=='MARKET'||params.reduceOnly!==true))throw fail('El cierre LIVE debe ser MARKET reduce-only.','UNSAFE_CLOSE');if(['SL','TP'].includes(purpose)&&params.closePosition!==true)throw fail('SL/TP LIVE deben cerrar la posición completa.','UNSAFE_PROTECTION');
    const algo=['STOP_MARKET','TAKE_PROFIT_MARKET'].includes(params.type),id=params.newClientOrderId;
    if(!id)throw fail('Falta identificador único de orden.','CLIENT_ID_REQUIRED');
    const existing=await this.orderByClientId(params.symbol,id,algo);if(existing)return existing;
    await this.assertPositionExposure(context,purpose);
    try{return normalizeOrder(await deadline((await this.get()).futuresOrder({...params,...(algo?{clientAlgoId:id}:{}),recvWindow:5000})),algo);}
    catch(error){
      // Never POST again after an ambiguous response; the persisted intent survives restart.
      for(let i=0;i<3;i++){await wait(500*(i+1));const found=await this.orderByClientId(params.symbol,id,algo);if(found)return found;}
      throw fail('No se pudo confirmar la orden. Se bloquean nuevas entradas hasta reconciliar.','ORDER_UNCERTAIN',503);
    }
  }
  async poll(symbol,id,clientId,algo=false){for(let i=0;i<30;i++){const order=await this.orderByClientId(symbol,clientId,algo);if(order&&(algo||['FILLED','CANCELED','REJECTED','EXPIRED'].includes(order.status)))return order;await wait(require('../config').orderPoll);}throw fail('Confirmación de orden pendiente.','ORDER_UNCERTAIN',503);}
  async assertPositionExposure(context,purpose){
    const rows=(await this.positions()).filter(p=>p.symbol===context.symbol&&Math.abs(Number(p.positionAmt))>0);
    if(purpose==='ENTRY'){if(rows.length)throw fail('Existe exposición en el contrato antes de la entrada.','EXTERNAL_POSITION_CONFLICT');return;}
    if(!rows.length){if(purpose==='CANCEL_PROTECTION')return;throw fail('La posición Binance está flat; reconcilie antes de mutar.','LIVE_POSITION_FLAT');}
    const owned=await db.Position.findByPk(context.id),row=rows[0],amount=Number(row.positionAmt),expected=Number(owned?.remainingQuantity??owned?.quantity);
    if(rows.length!==1||String(row.positionSide||'BOTH')!=='BOTH'||!Number.isFinite(amount)||!Number.isFinite(expected)||expected<=0||!owned||Math.abs(Math.abs(amount)-expected)>1e-8||(amount>0)!==(owned.side==='LONG'))throw fail('La exposición Binance no corresponde inequívocamente a la posición propia.','LIVE_OWNERSHIP_CONFLICT');
  }
  async configure(symbol,risk,context){if(symbol!==context.symbol)throw fail('Contrato de configuración ajeno a esta posición.','LIVE_OWNERSHIP_CONFLICT');await this.assertTrading(context);if((await this.positions()).some(p=>p.symbol===symbol&&Math.abs(Number(p.positionAmt))>0))throw fail('Ya existe exposición Binance en este contrato; no se modifica margen ni leverage.','EXTERNAL_POSITION_CONFLICT');const c=await this.get();try{await c.futuresMarginType({symbol,marginType:risk.marginMode});}catch(e){if(Number(e.code)!==-4046)throw fail('No se pudo configurar el margen.','MARGIN_CONFIGURATION',409);}await c.futuresLeverage({symbol,leverage:Number(risk.leverage)});}
  async cancel(order,context){await this.assertTrading(context,'CANCEL_PROTECTION');if(order.symbol!==context.symbol||!order.clientOrderId?.startsWith(`BOTV3_${context.id}_`)||!await db.Order.findOne({where:{positionId:context.id,mode:'LIVE',symbol:context.symbol,clientOrderId:order.clientOrderId}}))throw fail('Sólo se cancelan órdenes persistidas de esta posición del bot.','ORDER_OWNERSHIP');await this.assertPositionExposure(context,'CANCEL_PROTECTION');return (await this.get()).futuresCancelOrder(order.algo?{clientAlgoId:order.clientOrderId}:{symbol:order.symbol,origClientOrderId:order.clientOrderId});}
  async exchange(symbol){
    if(this.filters.has(symbol))return this.filters.get(symbol);
    const info=await this.read('futuresExchangeInfo',{},true);
    for(const s of info.symbols){const f=Object.fromEntries(s.filters.map(x=>[x.filterType,x]));const lot=Number(f.MARKET_LOT_SIZE?.stepSize)>0?f.MARKET_LOT_SIZE:f.LOT_SIZE;this.filters.set(s.symbol,{symbol:s.symbol,status:s.status,quoteAsset:s.quoteAsset,marginAsset:s.marginAsset,tick:f.PRICE_FILTER.tickSize,step:lot.stepSize,minQty:Number(lot.minQty),maxQty:Number(lot.maxQty),minNotional:Number(f.MIN_NOTIONAL?.notional||f.NOTIONAL?.minNotional||0)});}
    const result=this.filters.get(symbol);if(!result||result.status!=='TRADING')throw fail('El símbolo no está disponible para trading USD-M.','INVALID_SYMBOL',400);return result;
  }
  async qPrice(symbol,value){return quantize(value,(await this.exchange(symbol)).tick,'round');}
  async exchangeWithBrackets(symbol){const base=await this.exchange(symbol),raw=await this.leverageBrackets(symbol),item=(Array.isArray(raw)?raw:[]).find(x=>x.symbol===symbol)||raw?.[0]||raw,brackets=(item?.brackets||[]).map(x=>({bracket:x.bracket,initialLeverage:Number(x.initialLeverage),notionalFloor:Number(x.notionalFloor),notionalCap:Number(x.notionalCap),maintMarginRatio:Number(x.maintMarginRatio),cum:Number(x.cum)}));return {...base,brackets};}
  async qQty(symbol,value){return quantize(value,(await this.exchange(symbol)).step,'floor');}
  async validate(symbol,qty,price){const f=await this.exchange(symbol);if(Number(qty)<f.minQty||Number(qty)>f.maxQty||Number(qty)*price<f.minNotional)throw fail('Tamaño fuera de los filtros Binance de cantidad o nocional.','EXCHANGE_FILTER',400);}
  async test(){const [account,mode]=await Promise.all([this.account(),this.positionMode()]);return {ok:true,positionMode:truth(mode.dualSidePosition)?'HEDGE':'ONE_WAY',assets:(account.assets||[]).filter(x=>Number(x.walletBalance)!==0)};}
}
function quantize(value,step,direction){const decimals=(String(step).split('.')[1]||'').replace(/0+$/,'').length;const units=Math[direction](Number(value)/Number(step)+(direction==='floor'?1e-9:0));return (units*Number(step)).toFixed(decimals);}
module.exports=BinanceService;module.exports.normalizeOrder=normalizeOrder;module.exports.quantize=quantize;
