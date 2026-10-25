const Binance=require('binance-api-node').default;
const axios=require('axios');
const db=require('../models');
const {observe}=require('./connection-diagnostics');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deadline=async (promise,ms=12000)=>{let timer;try{return await Promise.race([promise,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Binance request timeout'),{code:'ETIMEDOUT'})),ms);})]);}finally{clearTimeout(timer);}};
const fail=(message,code,status=409)=>Object.assign(Error(message),{code,status});
const truth=value=>value===true||value==='true';
// Syntax is only a transport safeguard. Official ExchangeInfo membership is
// the authority; do not normalize/transliterate the exchange's identifier.
const symbolIdentifier=value=>typeof value==='string'&&value.length>0&&!/[\p{C}\p{Z}\s/\\?#&=%]/u.test(value);

function normalizeOrder(order,algo=false){
  return {...order,algo,orderId:String(order.algoId??order.orderId),clientOrderId:order.clientAlgoId||order.clientOrderId,
    type:order.orderType||order.type,status:order.algoStatus||order.status,stopPrice:order.triggerPrice??order.stopPrice,
    origQty:order.quantity??order.origQty,executedQty:order.executedQty||'0',avgPrice:order.actualPrice||order.avgPrice||'0',
    closePosition:truth(order.closePosition),reduceOnly:truth(order.reduceOnly),positionSide:order.positionSide||'BOTH'};
}

class BinanceService{
  constructor(secrets,events){this.secrets=secrets;this.events=events;this.client=null;this.publicClient=require('./binance-http-transport').attachPublic(this,Binance({wsFuturesMarket:'wss://fstream.binance.com/market/ws'}));this.timeOffset=0;this.timeSyncedAt=0;this.timeSyncPromise=null;this.filters=new Map();this.cooldownUntil=0;this.publicRequestCount=0;this.publicBudget=new (require('./public-read-budget'))();this.shadowPublicStreams=process.env.TRADING_V3_SHADOW_FLOW!=='0';this.contractStreams=new (require('./contract-streams'))({shadow:this.shadowPublicStreams,staleMs:require('../config').staleMs});}
  async auditWrite(operation,details){try{await this.events?.add('BINANCE_REQUEST_AUDIT',`${operation} ${details.symbol || ''} ${details.status}`,['ERROR','REJECTED'].includes(details.status)?'ERROR':'INFO',{operation,endpoint:details.endpoint,symbol:details.symbol,clientOrderId:details.clientOrderId,orderId:details.orderId||null,quantity:details.quantity||null,responseStatus:details.status,elapsedMs:details.elapsedMs||0,retryCount:details.retryCount||0,errorCode:details.errorCode||null,...(details.timing?{timing:details.timing}:{})});}catch{ /* Logging must never cause a second order or hide exchange evidence. */ }}
  async syncTime(){
    if(this.timeSyncPromise)return this.timeSyncPromise;
    this.timeSyncPromise=(async()=>{const start=Date.now();const server=Number(await observe('binance-rest','futuresTime','fapi.binance.com',()=>deadline(this.publicClient.futuresTime())));if(!Number.isFinite(server))throw fail('Hora Binance no disponible.','BINANCE_TIME',503);this.timeOffset=server-(start+Date.now())/2;this.timeSyncedAt=Date.now();})().finally(()=>{this.timeSyncPromise=null;});return this.timeSyncPromise;
  }
  async signedTime(){const wall=Date.now(),monotonic=require('node:perf_hooks').performance.now();if(Math.abs(wall-this.timeSyncedAt)>60000||this.lastSignedWall!=null&&Math.abs((wall-this.lastSignedWall)-(monotonic-this.lastSignedMono))>1000)await this.syncTime();this.lastSignedWall=Date.now();this.lastSignedMono=require('node:perf_hooks').performance.now();return Math.floor(Date.now()+this.timeOffset-250);}
  async get(write=false){const key=write?'writeClient':'client';if(!this[key]){const keys=await this.secrets.binance();if(write)this.writeKeys=keys;this[key]=require('./binance-http-transport').attachPrivate(this,Binance({...keys,getTime:async()=>{const stamp=await this.signedTime();if(write)await this.assertWriteLease();return stamp;},httpFutures:'https://fapi.binance.com'}),keys);}return this[key];}
  async read(method,args={},publicOnly=false,{defensive=false}={}){
    this.publicBudget ||= new (require('./public-read-budget'))();
    if(!['futuresTime','futuresCandles','futuresMarkPrice','futuresAccountInfo','futuresPositionRisk','futuresPositionMode','futuresUserTrades','futuresIncome','futuresOpenOrders','futuresGetOpenAlgoOrders','futuresGetAlgoOrder','futuresGetOrder','futuresExchangeInfo','futuresLeverageBracket','futuresCommissionRate','futuresAllOrders'].includes(method))throw fail('Este endpoint no está permitido como lectura.','READ_ONLY_GUARD');
    if(publicOnly&&Object.hasOwn(args,'symbol'))await this.exchange(args.symbol,{requireTrading:false});
    for(let attempt=0;attempt<3;attempt++){
      require('./binance-safety-rate').check(this,'READ',!publicOnly||defensive&&method==='futuresMarkPrice');
      try{if(publicOnly)this.publicRequestCount=(this.publicRequestCount||0)+1;const result=await observe('binance-rest',method,'fapi.binance.com',async()=>publicOnly?this.publicBudget.run(method==='futuresCandles'?2:1,()=>deadline(this.publicClient[method](args)),{priority:method==='futuresMarkPrice'?2:0}):deadline((await this.get())[method](args)),attempt);if(publicOnly)this.publicReadHealth={ok:true,at:new Date().toISOString()};return result;}
      catch(error){
        this.responseFailure(error);
        if(publicOnly)this.publicReadHealth={ok:false,at:new Date().toISOString()};
        const status=error.response?.status||error.status,code=Number(error.code);
        if(code===-1021&&attempt<2){await this.syncTime();continue;}
        if(status===429||status===418||code===-1003)throw fail('Binance limitó temporalmente las consultas.','BINANCE_RATE_LIMIT',503);
        if(attempt<2&&(status>=500||[-1000,-1001,-1007,-1008].includes(code)||['ETIMEDOUT','ECONNABORTED','ECONNRESET','EAI_AGAIN','ECONNREFUSED','ENOTFOUND','ENETUNREACH'].includes(error.code))){await (this.readWait||wait)(400*2**attempt);continue;}
        if(code===-2013||code===-2011)throw fail('Orden no encontrada en Binance.',String(code),404);
        const failure=fail(publicOnly?'No se pudieron obtener datos públicos de Binance.':code===-2015||code===-2014?'Binance rechazó las credenciales o permisos Futures.':'No se pudo consultar Binance. Revise conexión, credenciales y permisos.',String(error.code||'BINANCE_READ_ERROR'),503);
        // Preserve bounded read provenance without the Axios config, signed URL,
        // response body or credentials. safeException persists this cause.
        const safeCode=/^[A-Za-z0-9_-]{1,64}$/.test(String(error.code))?String(error.code):'UNKNOWN';
        failure.cause=Error(`Lectura ${publicOnly?'pública':'privada'} ${method}; intento ${attempt+1}/3; transporte ${safeCode}; HTTP ${Number(status)||'sin respuesta confirmada'}; límite 12000 ms.`);
        throw failure;
      }
    }
  }
  candles(args){return this.read('futuresCandles',args,true);}
  async markCandles(args){await this.exchange(args.symbol,{requireTrading:false});const rows=await this.publicRest(`/fapi/v1/markPriceKlines?${new URLSearchParams(args)}`);
    return rows.map(row=>({openTime:Number(row[0]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),closeTime:Number(row[6])}));}
  // One contract socket carries the current engine's 5m/1m observations.
  candlesWs(symbol,interval,callback,onError){this.assertKnownSymbol(symbol);return this.contractStreams.subscribe(symbol,'kline_'+interval,callback,onError);}
  // Financial marks keep a dedicated priority path, independent of Watch limits.
  markPriceWs(symbol,callback,onError){this.assertKnownSymbol(symbol);return observe('binance-ws','markPrice','fstream.binance.com',()=>require('./candle-stream').markStream(symbol,callback,onError));}
  shadowWs(symbol,callback,onError,onOpen){return this.contractStreams.subscribe(symbol,'aggTrade',callback,onError,onOpen);}
  shadowLiquidationsWs(symbol,callback,onError){return this.contractStreams.subscribe(symbol,'forceOrder',callback,onError);}
  shadowDepthWs(symbol,callback,onError,onOpen){return require('./candle-stream')(symbol,null,callback,onError,{onOpen,url:require('./shadow-flow').shadowUrl(symbol,'depth'),parseMessage:m=>m.data});}
  async publicRest(path){this.publicBudget ||= new (require('./public-read-budget'))();for(let attempt=0;attempt<3;attempt++){if(this.cooldownUntil>Date.now())throw fail('Binance limitó temporalmente las consultas públicas.','BINANCE_RATE_LIMIT',503);try{this.publicRequestCount=(this.publicRequestCount||0)+1;const result=await observe('binance-rest','publicRest','fapi.binance.com',async()=>this.publicBudget.run(path.startsWith('/fapi/v1/ticker/24hr')?40:path.startsWith('/fapi/v1/ticker/bookTicker')?5:path.startsWith('/fapi/v1/premiumIndex')?10:path.startsWith('/fapi/v1/depth')?2:1,async()=>(await axios.get(`https://fapi.binance.com${path}`,{timeout:12000})).data,{priority:path.startsWith('/fapi/v1/markPriceKlines')?2:path.startsWith('/fapi/v1/depth')?1:0}),attempt);this.publicReadHealth={ok:true,at:new Date().toISOString()};return result;}catch(error){this.responseFailure(error);this.publicReadHealth={ok:false,at:new Date().toISOString()};const status=error.response?.status;if(status===429||status===418){throw fail('Binance limitó temporalmente las consultas públicas.','BINANCE_RATE_LIMIT',503);}if(attempt===2||!(status>=500||['ETIMEDOUT','ECONNABORTED','ECONNRESET','EAI_AGAIN','ENOTFOUND','ENETUNREACH'].includes(error.code)))throw fail('No se pudieron obtener datos públicos de Binance.','BINANCE_PUBLIC_ERROR',503);await (this.readWait||wait)(400*2**attempt);}}}
  async exchangeInfo(){
    // Scanner refresh and contract filters share this single official cache.
    // Coalesce cold-start hydration instead of fetching metadata per symbol.
    if(this.exchangeInfoPromise)return this.exchangeInfoPromise;
    this.exchangeInfoPromise=this.read('futuresExchangeInfo',{},true).then(info=>{
      const filters=new Map();
      for(const s of info.symbols){if(!symbolIdentifier(s.symbol))continue;const f=Object.fromEntries((s.filters||[]).map(x=>[x.filterType,x]));const lot=Number(f.MARKET_LOT_SIZE?.stepSize)>0?f.MARKET_LOT_SIZE:f.LOT_SIZE;if(!lot||!f.PRICE_FILTER)continue;filters.set(s.symbol,{symbol:s.symbol,status:s.status,contractType:s.contractType,quoteAsset:s.quoteAsset,marginAsset:s.marginAsset,pricePrecision:s.pricePrecision,quantityPrecision:s.quantityPrecision,filters:s.filters,tick:f.PRICE_FILTER.tickSize,step:lot.stepSize,minQty:Number(lot.minQty),maxQty:Number(lot.maxQty),minNotional:Number(f.MIN_NOTIONAL?.notional||f.NOTIONAL?.minNotional||0)});}
      this.filters=filters;this.filtersUpdatedAt=Date.now();return info;
    }).finally(()=>{this.exchangeInfoPromise=null;});
    return this.exchangeInfoPromise;
  }
  assertKnownSymbol(symbol){
    if(!symbolIdentifier(symbol))throw fail('Contrato no presente en el metadata oficial de Binance Futures.','INVALID_SYMBOL',400);
    if(!this.filtersUpdatedAt)throw fail('El metadata oficial de Binance Futures todavía no está disponible.','EXCHANGE_METADATA_NOT_READY',503);
    if(!this.filters?.has(symbol))throw fail('Contrato no presente en el metadata oficial de Binance Futures.','INVALID_SYMBOL',400);
    return this.filters.get(symbol);
  }
  async ensureExchangeInfo(){
    if(!this.filtersUpdatedAt||Date.now()-this.filtersUpdatedAt>=300000){
      try{await this.exchangeInfo();}
      catch(cause){throw Object.assign(fail('No se pudo cargar el metadata oficial de Binance Futures.','EXCHANGE_METADATA_NOT_READY',503),{cause,expectedGuard:true});}
    }
    return this.filters;
  }
  tickerBulk(){return this.publicRest('/fapi/v1/ticker/24hr');}
  bookBulk(){return this.publicRest('/fapi/v1/ticker/bookTicker');}
  async executionLiquidity(symbol,direction,quantity,policy,referencePrice,{allowResize=false}={}){
    try{await this.exchange(symbol);}catch(error){if(error.code==='INVALID_SYMBOL')throw fail('Contrato inválido según metadata oficial de Binance Futures.','REJECTED_EXECUTION_LIQUIDITY');throw error;}
    const book=await this.publicRest(`/fapi/v1/depth?${new URLSearchParams({symbol,limit:'20'})}`);
    return assessDepth(book,{direction,quantity,referencePrice,maxSpreadPct:Number(policy.maxSpreadPct),staleMs:require('../config').staleMs,allowResize});
  }
  async fundingInfo(){if(this.fundingMetadata&&Date.now()-this.fundingMetadata.at<3600000)return this.fundingMetadata.rows;const rows=await this.publicRest('/fapi/v1/fundingInfo');this.fundingMetadata={at:Date.now(),rows};return rows;}
  fundingBulk(){return this.publicRest('/fapi/v1/premiumIndex');}
  async fundingHistory(symbol,startTime,endTime){await this.exchange(symbol,{requireTrading:false});const query=new URLSearchParams({symbol,startTime:String(startTime),endTime:String(endTime),limit:'1000'});return this.publicRest(`/fapi/v1/fundingRate?${query}`);}
  markPrice(symbol){return this.read('futuresMarkPrice',{symbol},true);}
  defensiveMarkPrice(symbol){return this.read('futuresMarkPrice',{symbol},true,{defensive:true});}
  account(){return this.read('futuresAccountInfo');}
  positions(){return this.read('futuresPositionRisk');}
  positionMode(){return this.read('futuresPositionMode');}
  leverageBrackets(symbol){return this.read('futuresLeverageBracket',symbol?{symbol}:{});}
  commissionRate(symbol){return this.read('futuresCommissionRate',{symbol});}
  allOrders(symbol,args={}){return args.startTime==null?this.read('futuresAllOrders',{symbol,...args}):this.history('futuresAllOrders',symbol,args,'orderId');}
  trades(symbol,args={}){return args.startTime==null?this.read('futuresUserTrades',{symbol,...args}):this.history('futuresUserTrades',symbol,args,'id');}
  async history(method,symbol,args,idField) {
    const start=Number(args.startTime),end=Number(args.endTime??Date.now()),span=7*86400000-1;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start||args.fromId!=null)
      throw fail('Intervalo de evidencia Binance inválido.','LIVE_HISTORY_INVALID',503);
    const windows=[];for(let at=start;at<=end;at+=span+1)windows.push([at,Math.min(end,at+span)]);
    const found=new Map();let requests=0;
    while(windows.length){
      const [from,to]=windows.shift();
      if(++requests>100)throw fail('Historial Binance supera la ventana de recuperación acotada.','LIVE_HISTORY_INCOMPLETE',503);
      const batch=await this.read(method,{...args,symbol,startTime:from,endTime:to,limit:1000});
      if(!Array.isArray(batch))throw fail('Respuesta histórica inválida.','LIVE_HISTORY_INCOMPLETE',503);
      if(batch.length>=1000){
        if(from===to)throw fail('Demasiada evidencia en el mismo milisegundo; no se presume completa.','LIVE_HISTORY_INCOMPLETE',503);
        const middle=Math.floor((from+to)/2);windows.unshift([from,middle],[middle+1,to]);continue;
      }
      for(const item of batch){
        if(item[idField]==null||item.symbol&&item.symbol!==symbol)throw fail('Identidad histórica inválida.','LIVE_HISTORY_INCOMPLETE',503);
        const previous=found.get(String(item[idField]));
        if(idField==='id'&&previous)require('./live-trades').uniqueTrades([previous,item]);
        found.set(String(item[idField]),item);
      }
    }
    const result=[...found.values()];Object.defineProperty(result,'evidenceComplete',{value:true});return result;
  }
  async income(args={}) {
    const rows=[],seen=new Map(),endTime=Number(args.endTime??Date.now());
    for(let page=1;page<=100;page++){
      const batch=await this.read('futuresIncome',{...args,endTime,page,limit:1000});let added=0;
      for(const item of batch){
        if(item.tranId==null||!item.incomeType)throw fail('Ingreso Binance sin identidad verificable.','INCOME_INCOMPLETE',503);
        const id=`${item.incomeType}:${item.tranId}`,previous=seen.get(id);
        if(previous&&(String(previous.asset)!==String(item.asset)||Number(previous.income)!==Number(item.income)||Number(previous.time)!==Number(item.time)||String(previous.symbol)!==String(item.symbol)))throw fail('Ingresos Binance contradictorios.','LIVE_ACCOUNTING_INVALID',503);
        if(!previous){seen.set(id,item);rows.push(item);added++;}
      }
      if(batch.length<1000)return rows;
      if(!added)break;
    }
    throw fail('Historial de ingresos demasiado extenso o ambiguo para confirmar contabilidad.','INCOME_INCOMPLETE',503);
  }

  async privateDiagnostic(settlementAsset='USDT',timeoutMs=15000){
    this.privateDiagnostics ||= new Map();
    let pending=this.privateDiagnostics.get(settlementAsset);
    if(!pending){
      const status={state:'VALIDATING',settlementAsset,startedAt:new Date().toISOString(),finishedAt:null,lastError:null};
      this.privateValidation=status;
      pending=Promise.resolve().then(()=>this.performPrivateDiagnostic(settlementAsset)).then(result=>{
        Object.assign(status,{state:'CONFIRMED',finishedAt:new Date().toISOString()});return result;
      },error=>{Object.assign(status,{state:'FAILED',finishedAt:new Date().toISOString(),lastError:{code:require('./runtime-safety').safeException(error).code||'BINANCE_READ_ERROR'}});throw error;})
        .finally(()=>{if(this.privateDiagnostics.get(settlementAsset)===pending)this.privateDiagnostics.delete(settlementAsset);});
      this.privateDiagnostics.set(settlementAsset,pending);
    }
    // A timed-out caller cannot start a second validation while the first is still reading.
    return deadline(pending,timeoutMs);
  }
  async performPrivateDiagnostic(settlementAsset='USDT'){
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
    try{
      const order=normalizeOrder(await this.read(algo?'futuresGetAlgoOrder':'futuresGetOrder',algo?{clientAlgoId:clientOrderId}:{symbol,origClientOrderId:clientOrderId}),algo);
      if(order.symbol!==symbol || order.clientOrderId!==clientOrderId)throw Object.assign(fail('Binance devolvió una orden de otro contrato o identificador.','BINANCE_ORDER_IDENTITY_MISMATCH'),{requestedSymbol:symbol,responseSymbol:order.symbol,clientOrderId,exchangeOrderId:order.orderId});
      return order;
    }
    catch(error){if(['-2013','-2011'].includes(error.code))return null;throw error;}
  }
  async assertTrading(context,purpose='ENTRY'){
    if(require('../config').databaseLeaseReady === false)throw fail('No hay ownership exclusivo de la base. Mutaciones LIVE bloqueadas.','DATABASE_LEASE_LOST',503);
    const bot=await db.Configuration.findOne({where:{singletonKey:1}});
    const protective=['SL','TP','CLOSE','CANCEL_PROTECTION'].includes(purpose);if(context?.mode!=='LIVE'||bot?.mode!=='LIVE'||(!protective&&(bot.state!=='RUNNING'||!require('../config').liveEnabled)))throw fail('LIVE no está habilitado para enviar órdenes reales.','LIVE_TRADING_GUARD');
    if(context.imported||context.managedByBot===false)throw fail('Posición importada: sólo lectura. Gestione esta posición directamente en Binance.','IMPORTED_READ_ONLY');
    const owned = context.id && await db.Position.findByPk(context.id);
    if(!owned || !owned.managedByBot || owned.mode !== 'LIVE' || owned.symbol !== context.symbol || owned.strategy === 'IMPORTED'||owned.side!==context.side)throw fail('No se pudo demostrar ownership de la posición LIVE.','LIVE_OWNERSHIP_CONFLICT');
    if(protective&&!(Number(owned.remainingQuantity)>0)&&purpose!=='CANCEL_PROTECTION')throw fail('No existe exposición propia autorizada para esta acción defensiva.','LIVE_POSITION_FLAT');
    require('./binance-safety-rate').check(this,purpose,protective);
  }
  async assertWriteLease() {
    const config = require('../config');
    if (config.databaseLeaseReady !== true || (config.verifyDatabaseLease && !await config.verifyDatabaseLease()))
      throw fail('Ownership financiero no confirmado antes de Binance.','DATABASE_LEASE_LOST',503);
  }
  responseFailure(error) {
    const status = Number(error.response?.status || error.status), code = Number(error.code);
    this.lastFailure = { at: new Date().toISOString(), status: Number.isFinite(status) ? status : null,
      code: /^[A-Za-z0-9_-]{1,64}$/.test(String(error.code || '')) ? String(error.code) : 'BINANCE_REQUEST_FAILED' };
    const rate=require('./binance-safety-rate'),restriction=rate.restriction(error);rate.remember(this,restriction);
    if(restriction)error.remoteRestriction=restriction;
    if(code===-1008)this.cooldownUntil=Math.max(this.cooldownUntil||0,Date.now()+1000);
    if([-2014,-2015].includes(code)&&this.events&&(!this.lastAuthAlertAt||Date.now()-this.lastAuthAlertAt>=60000)){
      this.lastAuthAlertAt=Date.now();
      void Promise.resolve().then(()=>this.events.add('BINANCE_AUTH_FAILURE','Binance rechazó autenticación o permisos. Nuevas entradas bloqueadas.','ERROR',{reason:'BINANCE_AUTH_FAILURE',code:String(code)})).catch(()=>{});
    }
    if (restriction) {
      const header = error.response?.headers?.get?.('retry-after') || error.response?.headers?.['retry-after'];
      const delay = Number.isFinite(Number(header)) && header != null ? Number(header)*1000 : Date.parse(header)-Date.now();
      const bannedUntil=Number(String(error.message||'').match(/\bbanned until (\d{13})\b/i)?.[1]||0);
      this.cooldownUntil = Math.max(this.cooldownUntil,bannedUntil,Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : status === 418 ? 900000 : 60000));
    }
    if ([-1111,-1013,-4014,-4023].includes(code)) this.filtersUpdatedAt = 0;
  }
  snapshot() { return { cooldownUntil: this.cooldownUntil > Date.now() ? new Date(this.cooldownUntil).toISOString() : null,
    defensiveRestrictions:(this.safetyRestrictions||[]).filter(r=>r.until>Date.now()).map(r=>({...r,until:new Date(r.until).toISOString()})),
    retryAfterMs: Math.max(0,this.cooldownUntil-Date.now()), timeSyncedAt: this.timeSyncedAt || null,
    lastFailure: this.lastFailure || null, filtersUpdatedAt: this.filtersUpdatedAt || null,
    exchangeInfoReady: Boolean(this.filtersUpdatedAt) }; }
  async sendEntry(params, context, intent) {
    try {
      if (!this.entryAdmission) throw fail('Falta el verificador final de entrada.','REJECTED_ENTRY_ADMISSION');
      const check = await this.entryAdmission(context, params, intent);
      if(typeof check!=='function')throw fail('Verificador final inválido.','REJECTED_ENTRY_ADMISSION');
      const keys = this.writeKeys || await this.secrets.binance();
      const timestamp = await this.signedTime();
      const timestampAt=Date.now();
      await this.assertWriteLease();
      const sign=()=>{
        const query=new URLSearchParams({newOrderRespType:'RESULT',...params,recvWindow:5000,timestamp:timestamp+Date.now()-timestampAt});
        query.set('signature',require('node:crypto').createHmac('sha256',keys.apiSecret).update(query.toString()).digest('hex'));
        return query;
      };
      const guarded=() => {
        if (typeof check !== 'function') throw fail('Verificador final inválido.','REJECTED_ENTRY_ADMISSION');
        if (this.cooldownUntil > Date.now() || require('../config').databaseLeaseReady !== true)
          throw fail('Transporte u ownership bloqueado antes de POST.','REJECTED_ENTRY_ADMISSION');
        check();
      };
      guarded.prepare=async()=>{await check.prepare?.();return sign();};
      guarded.captureTiming=true;
      const query=await guarded.prepare();
      return this.dispatchEntry(query, keys.apiKey, guarded);
    } catch (error) {
      // All awaits above precede dispatch. Do not treat their failure as an
      // ambiguous POST. Dispatch errors use the normal resolution path below.
      throw Object.assign(error, {postNotSent:true});
    }
  }
  dispatchEntry(query, apiKey, check) {
    let timer;
    return new Promise((resolve, reject) => {
      let dispatched=false,finished=false,postSentAt=null;
      // Creating the request establishes DNS/TLS but does not send HTTP headers
      // until end(). Recheck on the ready TLS socket before releasing the POST.
      const request = require('node:https').request(`https://fapi.binance.com/fapi/v1/order?${query}`, {
        method:'POST', headers:{'X-MBX-APIKEY':apiKey},
      }, response => {
        let body='';
        response.on('data', chunk => {body+=chunk; if(body.length>1048576)request.destroy(Error('Respuesta Binance demasiado grande.'));});
        response.on('error', reject);
        response.on('end', () => {
          finished=true;
          try {
            const data=require('json-bigint')({storeAsString:true}).parse(body);
            if(response.statusCode>=200&&response.statusCode<300)resolve(check.captureTiming?{...data,_v3Timing:{postSentAt,ackAt:Date.now()}}:data);
            else reject(Object.assign(Error(data.msg || 'Binance rechazó la solicitud.'), {code:data.code,
              response:{status:response.statusCode,headers:response.headers}}));
          } catch(error) { reject(Object.assign(error,{response:{status:response.statusCode,headers:response.headers}})); }
        });
      });
      request.on('error', error => {finished=true;if(!dispatched)error.postNotSent=true;reject(error);});
      let preparing=false;
      const commit=async()=>{
        if(finished||dispatched||preparing)return;
        preparing=true;
        try{
          // TLS was acquired without flushing headers. Persist a final downsize
          // before rebuilding the signed request path; then release it atomically.
          await require('./live-orders').settleFinalAdmission(check,()=>{
            if(finished)return;
            dispatched=true;postSentAt=Date.now();request.end(); // No await after this final coherent check.
          },finalQuery=>{
            if(finished)throw Object.assign(fail('Transporte cerrado antes de autorizar.','REJECTED_ENTRY_ADMISSION'),{postNotSent:true});
            if(finalQuery){
              if(request.headersSent)throw fail('Headers de entrada enviados antes de autorización.','REJECTED_ENTRY_ADMISSION');
              request.path=`/fapi/v1/order?${finalQuery}`;
            }
          });
        }
        catch(error){finished=true;error.postNotSent=true;request.destroy(error);reject(error);return;}
      };
      request.on('socket',socket=>{
        if(socket.encrypted&&!socket.authorized)socket.once('secureConnect',commit);
        else commit();
      });
      timer=setTimeout(() => request.destroy(Object.assign(Error('Binance request timeout'),{code:'ETIMEDOUT'})),12000);
    }).finally(()=>clearTimeout(timer));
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
    let orderParams=params;
    if(params.quantity!=null){const quantity=await this.qQty(params.symbol,params.quantity,{requireTrading:purpose==='ENTRY'});if(Math.abs(Number(quantity)-Number(params.quantity))>1e-9)throw fail('Cantidad de orden distinta del escalón Binance.','EXCHANGE_FILTER',400);orderParams={...params,quantity};}
    await this.assertPositionExposure(context,purpose);
    const started=Date.now();
    await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,clientOrderId:id,quantity:orderParams.quantity,status:'SUBMITTING'});
    const writeClient = await this.get(true); await this.assertWriteLease();
    try{const response=normalizeOrder(await (purpose==='ENTRY'?this.sendEntry(orderParams,context,intent):deadline(writeClient.futuresOrder({...orderParams,...(algo?{clientAlgoId:id}:{}),recvWindow:5000}))),algo);await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,clientOrderId:id,quantity:orderParams.quantity,orderId:response.orderId,status:response.status,elapsedMs:Date.now()-started,timing:response._v3Timing});return response;}
    catch(error){
      if(error.postNotSent){await this.auditWrite(purpose,{symbol:params.symbol,clientOrderId:id,status:'NOT_SENT',errorCode:error.admissionReason||error.code});throw error;}
      this.responseFailure(error);
      // Never POST again after an ambiguous response; the persisted intent survives restart.
      const rejectionCode=require('./order-resolution').rejectionCode(error);
      if(rejectionCode!==null && ![-1111,-4130].includes(rejectionCode)){
        await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,
          clientOrderId:id,status:'REJECTED',elapsedMs:Date.now()-started,errorCode:String(rejectionCode)});
        throw Object.assign(fail('Binance rechazó el envío antes de aceptar la orden; se conserva el intent para verificar exposición y fills.',
          'BINANCE_ORDER_REJECTED',409),{binanceCode:rejectionCode,clientOrderId:id,positionIds:[context.id],operation:purpose});
      }
      if(Number(error.code)===-4130){
        await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,clientOrderId:id,quantity:orderParams.quantity,status:'REJECTED',elapsedMs:Date.now()-started,errorCode:'-4130'});
        throw Object.assign(fail('Binance rechazó otra protección close-position del mismo tipo. Se deben verificar las protecciones y la exposición propias.','BINANCE_ORDER_REJECTED',409),{binanceCode:-4130,clientOrderId:id,positionIds:[context.id],operation:purpose});
      }
      await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,clientOrderId:id,status:'UNCERTAIN',elapsedMs:Date.now()-started,errorCode:String(error.code||'BINANCE_RESPONSE_UNKNOWN')});
      for(let i=0;i<3;i++){
        await (this.lookupWait||wait)(500*(i+1));
        let found;
        try{found=await this.orderByClientId(params.symbol,id,algo);}
        catch(lookupError){
          // A failed read cannot replace the original ambiguous POST evidence.
          // Identity conflicts still require explicit intervention.
          if(lookupError.code==='BINANCE_ORDER_IDENTITY_MISMATCH')throw lookupError;
        }
        if(found){await this.auditWrite(purpose,{endpoint:algo?'GET /fapi/v1/algoOrder':'GET /fapi/v1/order',symbol:params.symbol,clientOrderId:id,orderId:found.orderId,status:found.status,elapsedMs:Date.now()-started,retryCount:i+1});return found;}
      }
      const definitelyRejected=Number(error.code)===-1111;
      await this.auditWrite(purpose,{endpoint:algo?'POST /fapi/v1/algoOrder':'POST /fapi/v1/order',symbol:params.symbol,clientOrderId:id,quantity:orderParams.quantity,status:definitelyRejected?'REJECTED':'ERROR',elapsedMs:Date.now()-started,retryCount:3,errorCode:String(error.code||'BINANCE_RESPONSE_UNKNOWN')});
      if(definitelyRejected)throw Object.assign(fail('Binance rechazó la orden por precisión de cantidad o precio; no hubo aceptación de este POST.','BINANCE_ORDER_REJECTED',409),{binanceCode:-1111,clientOrderId:id});
      throw Object.assign(fail('No se pudo confirmar la orden. Se bloquean nuevas entradas hasta reconciliar.','ORDER_UNCERTAIN',503),{binanceCode:error.code||null,clientOrderId:id,positionIds:[context.id],operation:purpose});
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
  async configure(symbol,risk,context){
    if(symbol!==context.symbol)throw fail('Contrato de configuración ajeno a esta posición.','LIVE_OWNERSHIP_CONFLICT');
    await this.assertTrading(context);
    const current=(await this.positions()).filter(p=>p.symbol===symbol);
    if(current.some(p=>Math.abs(Number(p.positionAmt))>0))throw fail('Ya existe exposición Binance en este contrato; no se modifica margen ni leverage.','EXTERNAL_POSITION_CONFLICT');
    const marginMode=String(risk.marginMode||'').toUpperCase(),leverage=Number(risk.leverage);
    if(marginMode!=='ISOLATED'||!Number.isInteger(leverage)||leverage<1)throw fail('Modo de margen o leverage inválido.','MARGIN_CONFIGURATION',409);
    const c=await this.get(true),before=current.find(p=>String(p.positionSide||'BOTH')==='BOTH');
    if(!before||String(before.marginType).toUpperCase()!==marginMode){await this.assertWriteLease();try{await c.futuresMarginType({symbol,marginType:marginMode});}catch(e){this.responseFailure(e);if(Number(e.code)!==-4046)throw fail('No se pudo configurar el margen.','MARGIN_CONFIGURATION',409);}}
    if(!before||Number(before.leverage)!==leverage){await this.assertWriteLease();await c.futuresLeverage({symbol,leverage});}
    const after=(await this.positions()).find(p=>p.symbol===symbol&&String(p.positionSide||'BOTH')==='BOTH');
    if(!after||Math.abs(Number(after.positionAmt))>0||String(after.marginType).toUpperCase()!==marginMode||Number(after.leverage)!==leverage)throw fail('Binance no confirmó margen y leverage solicitados.','MARGIN_CONFIGURATION_UNCONFIRMED',503);
  }
  async cancel(order,context){await this.assertTrading(context,'CANCEL_PROTECTION');if(order.symbol!==context.symbol||!order.clientOrderId?.startsWith(`BOTV3_${context.id}_`)||!await db.Order.findOne({where:{positionId:context.id,mode:'LIVE',symbol:context.symbol,clientOrderId:order.clientOrderId}}))throw fail('Sólo se cancelan órdenes persistidas de esta posición del bot.','ORDER_OWNERSHIP');await this.assertPositionExposure(context,'CANCEL_PROTECTION');const client=await this.get(true);await this.assertWriteLease();try{return await deadline(client.futuresCancelOrder(order.algo?{clientAlgoId:order.clientOrderId}:{symbol:order.symbol,origClientOrderId:order.clientOrderId}));}catch(error){this.responseFailure(error);throw error;}}
  // Safety mutations use a single bounded request. No transport retry and no
  // hidden read retry after removing the hard STOP. The 3s resolution budget
  // reuses the existing 500 + 1000 + 1500ms ambiguity backoff envelope.
  async safetyRead(method,args={},ms=3000){
    if(!['futuresPositionRisk','futuresGetAlgoOrder','futuresGetOrder','futuresOpenOrders','futuresGetOpenAlgoOrders','futuresAllOrders','futuresUserTrades'].includes(method))throw fail('Endpoint de seguridad no permitido.','READ_ONLY_GUARD');
    require('./binance-safety-rate').check(this,'READ',true);
    const client=await this.get();
    try{return await deadline(client[method](args,{timeout:ms}),ms);}
    catch(error){this.responseFailure(error);if([-2011,-2013].includes(Number(error.code)))return null;throw error;}
  }
  async safetyLookup(symbol,id,algo,ms=3000){
    const raw=await this.safetyRead(algo?'futuresGetAlgoOrder':'futuresGetOrder',algo?{clientAlgoId:id}:{symbol,origClientOrderId:id},ms);
    if(!raw)return null;
    const order=normalizeOrder(raw,algo);
    if(order.symbol!==symbol||order.clientOrderId!==id)throw fail('Identidad Binance incompatible.','BINANCE_ORDER_IDENTITY_MISMATCH');
    return order;
  }
  async safetyWrite(params,context,purpose){
    await this.assertTrading(context,purpose);
    const id=params.newClientOrderId,algo=['STOP_MARKET','TAKE_PROFIT_MARKET'].includes(params.type);
    if(!id?.startsWith(`BOTV3_${context.id}_`)||params.symbol!==context.symbol||!await db.Order.findOne({where:{positionId:context.id,clientOrderId:id,mode:'LIVE',status:'SUBMITTING'}}))throw fail('Intent propio no persistido.','ORDER_OWNERSHIP');
    if(algo&&(params.closePosition!==true||params.quantity!=null||params.reduceOnly!=null||params.workingType!=='MARK_PRICE'||params.positionSide!=='BOTH'))throw fail('Protección insegura.','UNSAFE_PROTECTION');
    if(!algo&&(params.type!=='MARKET'||params.reduceOnly!==true||params.positionSide!=='BOTH'||!(Number(params.quantity)>0)))throw fail('Cierre inseguro.','UNSAFE_CLOSE');
    if(params.side!==(context.side==='LONG'?'SELL':'BUY')||algo&&params.type!==(purpose==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET')||
      !algo&&(purpose!=='CLOSE'||Number(params.quantity)>Number(context.remainingQuantity)))throw fail('Acción defensiva incompatible con la exposición propia.','UNSAFE_PROTECTION');
    const started=Date.now();
    await this.auditWrite(purpose,{symbol:params.symbol,clientOrderId:id,status:'SUBMITTING'});
    const writeClient = await this.get(true); await this.assertWriteLease();
    try{
      const response=normalizeOrder(await deadline(writeClient.futuresOrder({...params,...(algo?{clientAlgoId:id}:{}),recvWindow:5000},{timeout:3000}),3000),algo);
      await this.auditWrite(purpose,{symbol:params.symbol,clientOrderId:id,orderId:response.orderId,status:response.status,elapsedMs:Date.now()-started});return response;
    }catch(error){
      this.responseFailure(error);
      const rejectionCode=require('./order-resolution').rejectionCode(error);
      const rejected=rejectionCode!==null||[-1111,-1013,-1100,-1102,-4001,-4006,-4014,-4024,-4130,-2021,-2022].includes(Number(error.code));
      await this.auditWrite(purpose,{symbol:params.symbol,clientOrderId:id,status:rejected?'REJECTED':'UNCERTAIN',errorCode:String(error.code||'UNKNOWN'),elapsedMs:Date.now()-started});
      throw Object.assign(fail('Resultado de orden de seguridad pendiente de confirmar.',rejected?'BINANCE_ORDER_REJECTED':'ORDER_UNCERTAIN',503),{binanceCode:rejectionCode??error.code,clientOrderId:id,remoteRestriction:error.remoteRestriction});
    }
  }
  async safetyCancel(order,context){
    await this.assertTrading(context,'CANCEL_PROTECTION');
    if(order.symbol!==context.symbol||!order.clientOrderId?.startsWith(`BOTV3_${context.id}_`)||!await db.Order.findOne({where:{positionId:context.id,clientOrderId:order.clientOrderId,mode:'LIVE'}}))throw fail('STOP ajeno.','ORDER_OWNERSHIP');
    const client = await this.get(true); await this.assertWriteLease();
    try { return await deadline(client.futuresCancelOrder(order.algo?{clientAlgoId:order.clientOrderId,recvWindow:5000}:{symbol:context.symbol,origClientOrderId:order.clientOrderId,recvWindow:5000},{timeout:3000}),3000); }
    catch (error) { this.responseFailure(error); throw error; }
  }
  async exchange(symbol,{requireTrading=true}={}){
    if(!symbolIdentifier(symbol))throw fail('Identificador de contrato inválido.','INVALID_SYMBOL',400);
    await this.ensureExchangeInfo();
    const result=this.assertKnownSymbol(symbol);if(requireTrading&&result.status!=='TRADING'||result.contractType!=='PERPETUAL'||result.quoteAsset!==result.marginAsset||!['USDC','USDT'].includes(result.marginAsset))throw fail('El símbolo no está disponible como contrato perpetuo USD-M de la stablecoin seleccionada.','INVALID_SYMBOL',400);return result;
  }
  async qPrice(symbol,value){return quantize(value,(await this.exchange(symbol)).tick,'round');}
  async exchangeWithBrackets(symbol){const base=await this.exchange(symbol),raw=await this.leverageBrackets(symbol),item=(Array.isArray(raw)?raw:[]).find(x=>x.symbol===symbol)||raw?.[0]||raw,brackets=(item?.brackets||[]).map(x=>({bracket:x.bracket,initialLeverage:Number(x.initialLeverage),notionalFloor:Number(x.notionalFloor),notionalCap:Number(x.notionalCap),maintMarginRatio:Number(x.maintMarginRatio),cum:Number(x.cum)}));return {...base,brackets};}
  async qQty(symbol,value,options){return quantize(value,(await this.exchange(symbol,options)).step,'floor');}
  async validate(symbol,qty,price){const f=await this.exchange(symbol),q=Number(qty),p=Number(price),step=Number(f.step);if(!Number.isFinite(q)||!Number.isFinite(p)||q<=0||p<=0||q<f.minQty||q>f.maxQty||q*p<f.minNotional||Math.abs(q/step-Math.round(q/step))>1e-7)throw fail('Tamaño fuera de los filtros Binance de cantidad o nocional.','EXCHANGE_FILTER',400);}
  async test(){const [account,mode]=await Promise.all([this.account(),this.positionMode()]);return {ok:true,positionMode:truth(mode.dualSidePosition)?'HEDGE':'ONE_WAY',assets:(account.assets||[]).filter(x=>Number(x.walletBalance)!==0)};}
}
function quantize(value,step,direction){
  const invalid=()=>fail('Precio o cantidad inválido para cuantización.','EXCHANGE_FILTER',400);
  if(!Number.isFinite(Number(value))||Number(value)<=0||!Number.isFinite(Number(step))||Number(step)<=0||!['floor','round'].includes(direction))throw invalid();
  // Binance supplies decimal strings. Keep their digits; Number inputs may
  // arrive as scientific notation. Integer lot arithmetic avoids binary
  // rounding and never rounds a floor upwards to compensate for a tolerance.
  const decimal=input=>{
    const text=String(input).trim(),match=text.match(/^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i);
    if(!match)throw invalid();
    const fraction=match[2]||match[3]||'';
    let digits=BigInt((match[1]||'0')+fraction),scale=fraction.length-Number(match[4]||0);
    if(scale<0){digits*=10n**BigInt(-scale);scale=0;}
    while(scale>0&&digits%10n===0n){digits/=10n;scale--;}
    return {digits,scale};
  };
  const price=decimal(value),lot=decimal(step),scale=Math.max(price.scale,lot.scale);
  const numerator=price.digits*10n**BigInt(scale-price.scale),denominator=lot.digits*10n**BigInt(scale-lot.scale);
  let units=numerator/denominator;
  if(direction==='round'&&2n*(numerator%denominator)>=denominator)units++;
  const digits=String(units*lot.digits).padStart(lot.scale+1,'0');
  return lot.scale?digits.slice(0,-lot.scale)+'.'+digits.slice(-lot.scale):digits;
}
function assessDepth(book,{direction,quantity,referencePrice,maxSpreadPct,staleMs,now=Date.now(),allowResize=false}){
  let capacity={requestedQuantity:Number(quantity)};
  const reject=detail=>({accepted:false,reason:'REJECTED_EXECUTION_LIQUIDITY',detail,...capacity});
  const positive=v=>Number.isFinite(Number(v))&&Number(v)>0,at=Number(book?.T??book?.E);
  if(!['LONG','SHORT'].includes(direction)||![quantity,referencePrice,maxSpreadPct,staleMs].every(positive)||!positive(at)||now-at>staleMs||at>now+1000)return reject('Order book ausente, stale o parámetros de orden inválidos.');
  const parse=(rows,sign)=>{
    if(!Array.isArray(rows)||!rows.length)return null;
    const values=rows.map(row=>Array.isArray(row)?row.map(Number):[]);
    return values.every((row,i)=>row.length===2&&row.every(positive)&&(!i||(row[0]-values[i-1][0])*sign>0))?values:null;
  };
  const bids=parse(book.bids,-1),asks=parse(book.asks,1);
  if(!bids||!asks||asks[0][0]<bids[0][0])return reject('Order book inconsistente o cruzado.');
  const mid=(bids[0][0]+asks[0][0])/2,spreadPct=(asks[0][0]-bids[0][0])/mid*100;
  if(spreadPct>maxSpreadPct)return reject('Spread actual superior al hard limit.');
  const long=direction==='LONG',side=long?asks:bids,best=side[0][0],maxSlippagePct=Math.min(.12,maxSpreadPct),maxParticipation=.10;
  // The final gate checks the worst executable price too. Capacity must use
  // that same bound, not a larger band that only passes an average-price test.
  const within=side.filter(([price])=>(price-best)*(long?1:-1)/best*100<=maxSlippagePct&&
    (price-Number(referencePrice))*(long?1:-1)/Number(referencePrice)*100<=maxSlippagePct);
  const available=within.reduce((sum,[,qty])=>sum+qty,0),maximumExecutableQuantity=available*maxParticipation;
  const executableQuantity=Math.min(Number(quantity),maximumExecutableQuantity);
  capacity={...capacity,maximumExecutableQuantity,visibleQuantity:available,visibleDepthNotional:within.reduce((sum,[price,qty])=>sum+price*qty,0),
    visibleLevels:within.length,bookLevels:{bids:bids.length,asks:asks.length},
    maxParticipation,maxSlippagePct,at,checkedAt:now,spreadPct,direction,referencePrice:Number(referencePrice),
    sizingModel:'PUBLIC_DEPTH_CAPPED_QUANTITY_V1'};
  if(!(executableQuantity>0))return reject('No hay profundidad dentro del límite de deslizamiento.');
  if(!allowResize&&Number(quantity)>maximumExecutableQuantity)return reject('La orden supera 10% de la profundidad visible dentro del límite de deslizamiento.');
  let left=executableQuantity,cost=0,worst=best;
  for(const [price,qty]of within){const take=Math.min(left,qty);cost+=take*price;left-=take;worst=price;if(left<=executableQuantity*1e-12)break;}
  if(left>executableQuantity*1e-12)return reject('Profundidad insuficiente para ejecutar toda la cantidad.');
  const expectedPrice=cost/executableQuantity,slippagePct=Math.max(0,(expectedPrice-Number(referencePrice))*(long?1:-1)/Number(referencePrice)*100);
  if(slippagePct>maxSlippagePct)return reject('Precio ejecutable se alejó de la referencia por encima del límite de deslizamiento.');
  return {...capacity,accepted:true,source:'PUBLIC_DEPTH_20',expectedPrice,slippagePct,worstPrice:worst,
    quantity:executableQuantity,resized:executableQuantity<Number(quantity),reductionQuantity:Number(quantity)-executableQuantity,
    plannedOrderNotional:executableQuantity*Number(referencePrice),depthParticipation:executableQuantity/available};
}
module.exports=BinanceService;module.exports.normalizeOrder=normalizeOrder;module.exports.quantize=quantize;
module.exports.assessDepth=assessDepth;
