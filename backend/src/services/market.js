const {calculate,normalize}=require('./features');
const cfg=require('../config');
const {taskBoundary}=require('./runtime-safety');
const {performance}=require('node:perf_hooks');
const fatalTask=error=>{setImmediate(()=>{throw error;});};
const intervals=['5m','15m','1h','4h'];
const limits=()=>({'5m':cfg.staleMs,'15m':35*60000,'1h':130*60000,'4h':9*3600000});
class MarketService {
  constructor(binance,onTick,onStatus) {
    Object.assign(this,{binance,onTick,onStatus});
    this.shadow=new (require('./shadow-flow').ShadowFlow)({enabled:binance.shadowPublicStreams===true});
    this.micro=new (require('./micro-market'))(binance,(state,symbol,details)=>this.onStatus?.(state,symbol,null,details));
    for(const name of ['books','frameUpdated','streams','subscriptions','last','accepted','eventTimes','started','transportErrors','dataErrors','incidents','lastIncidents','symbolRevision','retries','jobs','hydrations','featureErrors'])this[name]=new Map();
    this.recoverySymbols=new Set();this.desiredSymbols=new Set();
    this.reconnects=0;this.selectiveReconnects=0;this.globalReconnects=0;this.contextRefreshes=0;
    this.watchdog=null;this.recycle=null;this.generation=0;this.stopToken=0;
    this.active=false;this.initialized=false;this.lock=false;this.connected=false;
    this.nextRetryAt=0;this.failureCount=0;this.lastReconnectReason=null;
    this.globalIncident=false;this.clockHealthy=true;
  }
  async hydrate(symbol,requested=intervals) {
    const generation=this.generation,stopToken=this.stopToken;
    const tokens=requested.map(interval=>{const key=symbol+':'+interval,token={};this.hydrations.set(key,token);return token;});
    const groups=await Promise.all(requested.map(interval=>this.binance.candles({symbol,interval,limit:120})));
    if(generation!==this.generation||stopToken!==this.stopToken||!requested.some((f,i)=>this.hydrations.get(symbol+':'+f)===tokens[i]))return null;
    const now=Date.now(),validated=groups.map((rows,index)=>closedContextCandles(normalize(rows),requested[index],now));
    if(validated.some(rows=>rows.length<60))throw Object.assign(Error('Contexto REST incompleto.'),{code:'MARKET_CONTEXT_INVALID'});
    const frames={...(this.books.get(symbol)||{})},meta={...(this.frameUpdated.get(symbol)||{})};
    requested.forEach((interval,index)=>{
      if(this.hydrations.get(symbol+':'+interval)!==tokens[index])return;
      if(interval==='5m'&&this.fresh(symbol)&&frames['5m']?.length>=60){
        // A delayed scanner REST response cannot overwrite accepted WS data
        // or renew its timestamp. Healthy streaming data stays authoritative.
        this.hydrations.delete(symbol+':'+interval);return;
      }
      frames[interval]=validated[index];meta[interval]=now;
      this.hydrations.delete(symbol+':'+interval);
    });
    this.books.set(symbol,frames);this.frameUpdated.set(symbol,meta);return frames;
  }
  expiredFrames(symbol,now=Date.now()) {
    const meta=this.frameUpdated.get(symbol)||{},thresholds=limits();
    return intervals.filter(interval=>!Number.isFinite(meta[interval])||now-meta[interval]<0||now-meta[interval]>thresholds[interval]);
  }
  timeframeFresh(symbol){return this.frameUpdated.has(symbol)&&!this.expiredFrames(symbol).length;}
  features(symbol){const frames=this.books.get(symbol);if(!frames||!this.timeframeFresh(symbol)){this.featureErrors.set(symbol,{code:'MARKET_CONTEXT_UNAVAILABLE_OR_STALE',message:'Context unavailable or stale'});return null;}try{this.featureErrors.delete(symbol);const meta=this.frameUpdated.get(symbol)||{},now=Date.now(),durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};const result=Object.fromEntries(intervals.map(interval=>[interval,{...calculate(closedContextCandles(frames[interval],interval,now),{now,durationMs:durations[interval]}),lastUpdated:meta[interval]}]));const closed=frames['5m'].filter(c=>c.openTime+300000<=now);if(closed.length>=60)result['5mClosed']=calculate(closed,{now,durationMs:300000});return {...result,...this.micro.snapshot(symbol,now)};}catch(error){this.featureErrors.set(symbol,{code:error.code||'FEATURE_CALCULATION_ERROR',message:error.message});return null;}}
  transport(symbol) {
    return this.streams.get(symbol)?.diagnostics?.()||{state:this.streams.has(symbol)?'OPEN':'MISSING',lastMessageAt:null,lastHeartbeatAt:null};
  }
  fresh(symbol){const last=this.last.get(symbol),event=this.eventTimes.get(symbol),now=Date.now();return Boolean(last&&now-last>=0&&now-last<cfg.staleMs&&(event==null||now-event<cfg.staleMs&&event<=now+1000)&&!this.transportErrors.has(symbol)&&!this.dataErrors.has(symbol)&&!['CLOSED','ERROR','MISSING'].includes(this.transport(symbol).state));}
  diagnose(symbol,now=Date.now()) {
    const transport=this.transport(symbol),last=this.last.get(symbol)||null,reference=last||this.started.get(symbol)||now;
    const expired=this.expiredFrames(symbol,now),age=last==null?null:now-last;
    const broken=this.transportErrors.has(symbol)||['CLOSED','ERROR','MISSING'].includes(transport.state);
    const cause=broken?'TRANSPORT':this.dataErrors.get(symbol)||(!this.fresh(symbol)?'MARKET_INACTIVITY':expired.length?'CONTEXT_EXPIRED':null);
    const pending=this.jobs.has(symbol)||this.recoverySymbols.has(symbol);
    return {symbol,cause:pending&&!cause?'RECOVERY':cause,dataType:cause==='CONTEXT_EXPIRED'?'REST_CONTEXT':'WS_KLINE',timeframes:cause==='CONTEXT_EXPIRED'?expired:['5m'],
      fresh:!cause&&!pending,transport,lastMessageAt:transport.lastMessageAt||null,lastValidDataAt:this.accepted.get(symbol)||last,
      lastMarketEventAt:this.eventTimes.get(symbol)||null,ageMs:age,eventAgeMs:this.eventTimes.has(symbol)?now-this.eventTimes.get(symbol):null,
      timeframeAges:Object.fromEntries(intervals.map(f=>[f,{lastUpdated:this.frameUpdated.get(symbol)?.[f]||null,ageMs:this.frameUpdated.get(symbol)?.[f]?now-this.frameUpdated.get(symbol)[f]:null,thresholdMs:limits()[f]}])),
      reportable:broken||this.dataErrors.has(symbol)||now-reference>=cfg.staleMs||cause==='CONTEXT_EXPIRED'};
  }
  symbols(){return [...new Set([...this.desiredSymbols,...this.streams.keys(),...this.recoverySymbols])];}
  aggregate(now=Date.now()) {
    const rows=this.symbols().map(s=>this.diagnose(s,now)),stale=rows.filter(r=>!r.fresh),freshCount=rows.length-stale.length;
    // A strict healthy majority is minimum independent evidence for continuing.
    // A tie fails closed. This is a quorum, not a tuned percentage.
    const globalFresh=this.active&&!this.lock&&this.clockHealthy&&freshCount>stale.length;
    const health=!this.clockHealthy||rows.length&&stale.length===rows.length?'GLOBAL_MARKET_STALE':stale.length>1?'PARTIAL_MARKET_STALE':stale.length?'SYMBOL_STALE':'HEALTHY';
    return {rows,stale,freshCount,globalFresh,health,globalBlocked:!globalFresh};
  }
  observe() {
    if(!this.active)return;
    const now=Date.now(),a=this.aggregate(now);
    for(const row of a.rows) {
      const previous=this.incidents.get(row.symbol);
      if(!row.fresh&&row.reportable) {
        const signature=row.cause+':'+row.timeframes.join(',');
        if(!previous||previous.signature!==signature) {
          const incident={...row,signature,startedAt:previous?.startedAt||new Date(now).toISOString(),scope:'SYMBOL'};
          this.incidents.set(row.symbol,incident);this.bump(row.symbol);
          this.onStatus?.('SYMBOL_STALE',row.symbol,null,incident);
        }
      } else if(row.fresh&&previous) {
        const recovered={...previous,recoveredAt:new Date(now).toISOString(),durationMs:now-Date.parse(previous.startedAt)};
        this.incidents.delete(row.symbol);this.lastIncidents.set(row.symbol,recovered);this.retries.delete(row.symbol);this.bump(row.symbol);
        this.onStatus?.('SYMBOL_RECOVERED',row.symbol,null,recovered);
      }
    }
    if(a.globalBlocked&&(a.rows.some(r=>!r.fresh&&r.reportable)||!this.clockHealthy)&&!this.lock&&!this.globalIncident) {
      this.globalIncident=true;this.globalIncidentAt=now;this.connected=false;
      this.onStatus?.('GLOBAL_MARKET_STALE',a.health,null,{classification:a.health,scope:'GLOBAL',startedAt:new Date(now).toISOString(),freshCount:a.freshCount,total:a.rows.length,symbols:a.stale.map(r=>r.symbol),cause:this.clockHealthy?'HEALTHY_QUORUM_LOST':'CLOCK_UNCERTAIN'});
    } else if(a.globalFresh&&(!this.connected||this.globalIncident)) {
      this.connected=true;this.globalIncident=false;this.failureCount=0;this.nextRetryAt=0;
      this.onStatus?.('CONNECTED','Fuente con mayoria de simbolos integros.',null,{classification:a.health,scope:'GLOBAL',freshCount:a.freshCount,total:a.rows.length,
        ...(this.globalIncidentAt?{startedAt:new Date(this.globalIncidentAt).toISOString(),recoveredAt:new Date(now).toISOString(),durationMs:now-this.globalIncidentAt}:{})});
      this.globalIncidentAt=null;
    }
  }
  bump(symbol){this.symbolRevision.set(symbol,(this.symbolRevision.get(symbol)||0)+1);}
  forget(symbol) {
    this.micro.forget(symbol);
    this.subscriptions.delete(symbol);this.streams.get(symbol)?.();this.streams.delete(symbol);
    for(const name of ['last','accepted','started','books','frameUpdated','eventTimes','transportErrors','dataErrors','incidents','lastIncidents','retries','featureErrors'])this[name].delete(symbol);
    for(const f of intervals)this.hydrations.delete(symbol+':'+f);
    this.recoverySymbols.delete(symbol);this.bump(symbol);
  }
  async watch(symbols) {
    if(this.shuttingDown)return;
    this.initialized=true;const stopToken=this.stopToken;
    while(this.lock)await new Promise(resolve=>setTimeout(resolve,25));
    if(stopToken!==this.stopToken)return;
    const previous=this.symbols();
    this.lock=true;this.active=true;this.desiredSymbols=new Set(symbols);
    try {
      if(!this.watchdog)this.watchdog=setInterval(taskBoundary(()=>this.check(),error=>this.onStatus?.('ERROR',error.message,error),fatalTask),1000);
      if(!this.recycle&&cfg.recycleMs>0)this.recycle=setInterval(taskBoundary(()=>this.reconnect('SCHEDULED'),error=>this.onStatus?.('ERROR',error.message,error),fatalTask),Math.max(60000,cfg.recycleMs));
      for(const symbol of previous)if(!this.desiredSymbols.has(symbol))this.forget(symbol);
      for(const symbol of this.desiredSymbols)if(!this.streams.has(symbol)) {
        this.recoverySymbols.add(symbol);
        if(this.jobs.has(symbol))continue; // Recovery already owns this symbol.
        if(!this.books.has(symbol)||!this.timeframeFresh(symbol))await this.hydrate(symbol);
        if(stopToken!==this.stopToken||!this.active)return;
        if(!this.desiredSymbols.has(symbol))continue;
        this.streams.set(symbol,this.subscribe(symbol,this.generation));this.started.set(symbol,Date.now());this.recoverySymbols.delete(symbol);
      }
      for(const symbol of this.desiredSymbols)this.micro.watch(symbol);
      try{this.shadow.watch([...this.desiredSymbols]);}catch{this.shadow.failures=(this.shadow.failures||0)+1;}
    }finally{this.lock=false;this.observe();}
  }
  subscribe(symbol,generation) {
    const token={};this.subscriptions.set(symbol,token);this.bump(symbol);
    return this.binance.candlesWs(symbol,'5m',candle=>{
      if(!this.active||this.generation!==generation||this.subscriptions.get(symbol)!==token)return;
      this.update(symbol,candle);
    },error=>{
      if(!this.active||this.generation!==generation||this.subscriptions.get(symbol)!==token)return;
      if(error.code==='WS_INVALID_PAYLOAD')this.dataErrors.set(symbol,'INVALID_DATA');
      else this.transportErrors.set(symbol,error.code||'WS_ERROR');
      this.observe();
    });
  }
  update(symbol,candle) {
    const frames=this.books.get(symbol);if(!frames)return;
    const now=Date.now(),row={openTime:Number(candle.startTime??candle.openTime),open:Number(candle.open),high:Number(candle.high),low:Number(candle.low),close:Number(candle.close),volume:Number(candle.volume)};
    if(!Object.values(row).every(Number.isFinite)||!row.openTime||row.close<=0)return;
    const eventTime=Number(candle.eventTime);
    if(candle.eventTime!=null&&(!Number.isFinite(eventTime)||eventTime>now+1000||now-eventTime>cfg.staleMs)) {this.dataErrors.set(symbol,'INVALID_EVENT_TIME');this.onStatus?.('DATA_INVALID_EVENT_TIME',symbol,null,{eventTime,receivedAt:now});this.observe();return;}
    if(candle.eventTime!=null&&eventTime<=Number(this.eventTimes.get(symbol)||0)){this.onStatus?.('DATA_OUT_OF_ORDER_DISCARD',symbol,null,{eventTime,lastAcceptedEventTime:this.eventTimes.get(symbol)});return;}
    const rows=frames['5m'],last=rows.at(-1);
    if(last?.openTime===row.openTime)rows[rows.length-1]=row;else if(!last||row.openTime>last.openTime)rows.push(row);else return;
    if(candle.eventTime!=null)this.eventTimes.set(symbol,eventTime);
    if(rows.length>200)rows.shift();
    this.last.set(symbol,now);this.accepted.set(symbol,now);this.frameUpdated.set(symbol,{...(this.frameUpdated.get(symbol)||{}),'5m':now});this.dataErrors.delete(symbol);
    this.observe();
    void Promise.resolve().then(()=>this.onTick?.(symbol,{...row,eventTime:eventTime||now,observedAt:now})).catch(error=>this.onStatus?.('TICK_ERROR',error.message,error));
  }
  async check() {
    if(!this.active||this.lock)return;
    for(const symbol of this.desiredSymbols)this.micro.watch(symbol);
    const wall=Date.now(),mono=performance.now();
    this.micro.check(wall);
    if(this.checkedWall!=null&&Math.abs((wall-this.checkedWall)-(mono-this.checkedMono))>1000) {this.clockHealthy=false;this.last.clear();}
    this.checkedWall=wall;this.checkedMono=mono;
    // Clock uncertainty clears only with new accepted events for EVERY stream.
    if(!this.clockHealthy&&this.symbols().length&&this.symbols().every(s=>this.fresh(s)&&this.timeframeFresh(s)))this.clockHealthy=true;
    for(const close of this.streams.values())close.probe?.(wall,cfg.staleMs);
    this.observe();
    await Promise.all(this.symbols().map(async symbol=>{
      const row=this.diagnose(symbol),retry=this.retries.get(symbol);
      if(this.jobs.has(symbol)||Date.now()<(retry?.nextAt||0))return;
      if(row.cause==='TRANSPORT'||this.recoverySymbols.has(symbol))await this.recoverSymbol(symbol,'TRANSPORT');
      else {const frames=this.expiredFrames(symbol).filter(f=>f!=='5m');if(frames.length)await this.recoverSymbol(symbol,'CONTEXT_EXPIRED',frames);}
      // Inactivity is NOT transport failure. Wait for genuine WS market data.
    }));
    this.observe();
  }
  recoverSymbol(symbol,cause,frames=intervals) {
    if(this.jobs.has(symbol))return this.jobs.get(symbol);
    const stopToken=this.stopToken,generation=this.generation;
    const job=Promise.resolve().then(async()=>{
      if(!this.active||stopToken!==this.stopToken||generation!==this.generation||!this.desiredSymbols.has(symbol)&&!this.streams.has(symbol))return;
      const socket=cause==='TRANSPORT';
      this.onStatus?.(socket?'SYMBOL_RECONNECTING':'CONTEXT_REFRESHING',symbol,null,{symbol,cause,timeframes:socket?intervals:frames,scope:'SYMBOL',startedAt:new Date().toISOString()});
      if(socket){this.subscriptions.delete(symbol);this.streams.get(symbol)?.();this.streams.delete(symbol);this.last.delete(symbol);this.eventTimes.delete(symbol);this.bump(symbol);this.observe();}
      try {
        this.onStatus?.('DATA_REST_FALLBACK',symbol,null,{cause,timeframes:frames});
        const hydrated=await this.hydrate(symbol,frames);
        if(hydrated===null)return;
        if(!this.active||stopToken!==this.stopToken||generation!==this.generation||!this.desiredSymbols.has(symbol))return;
        if(socket){this.transportErrors.delete(symbol);this.dataErrors.delete(symbol);this.streams.set(symbol,this.subscribe(symbol,generation));this.started.set(symbol,Date.now());this.recoverySymbols.delete(symbol);this.reconnects++;this.selectiveReconnects++;this.lastReconnectReason='TRANSPORT:'+symbol;}
        else this.contextRefreshes++;
        const failures=(this.retries.get(symbol)?.failures||0)+1;this.retries.set(symbol,{failures,nextAt:Date.now()+Math.min(300000,15000*2**Math.min(failures-1,5))});
      } catch(error) {
        if(!this.active||stopToken!==this.stopToken||generation!==this.generation||!this.desiredSymbols.has(symbol))return;
        const failures=(this.retries.get(symbol)?.failures||0)+1;this.retries.set(symbol,{failures,nextAt:Date.now()+Math.min(300000,15000*2**Math.min(failures-1,5))});
        if(socket)this.recoverySymbols.add(symbol);
        this.onStatus?.('SYMBOL_RECOVERY_FAILED',symbol,error,{symbol,cause,timeframes:frames,scope:'SYMBOL'});
      }
    }).finally(()=>{if(this.jobs.get(symbol)===job)this.jobs.delete(symbol);this.observe();});
    this.jobs.set(symbol,job);return job;
  }
  async reconnect(reason) {
    if(this.lock||!this.active||Date.now()<this.nextRetryAt)return;
    if(reason!=='SCHEDULED')return this.check(); // Faults never close healthy sockets.
    // Preserve the existing recycle interval, rotating one socket at a time.
    // A global outage also recovers each failed socket without discarding peers.
    const stopToken=this.stopToken;
    for(const symbol of this.symbols()) {
      if(!this.active||stopToken!==this.stopToken)return;
      if(Date.now()<(this.retries.get(symbol)?.nextAt||0))continue;
      await this.recoverSymbol(symbol,'TRANSPORT');
    }
  }
  stop() {
    this.micro.stop();try{this.shadow.stop();}catch{this.shadow.failures=(this.shadow.failures||0)+1;}
    this.active=false;this.connected=false;this.generation++;this.stopToken++;this.subscriptions.clear();
    for(const close of this.streams.values())close();
    for(const name of ['streams','last','accepted','started','books','frameUpdated','eventTimes','transportErrors','dataErrors','incidents','lastIncidents','retries','hydrations','featureErrors'])this[name].clear();
    this.recoverySymbols.clear();this.desiredSymbols.clear();this.jobs.clear();this.checkedWall=null;this.clockHealthy=true;
    clearInterval(this.watchdog);clearInterval(this.recycle);this.watchdog=null;this.recycle=null;this.nextRetryAt=0;this.failureCount=0;this.globalIncident=false;this.globalIncidentAt=null;this.onStatus?.('DISCONNECTED');
  }
  snapshot() {
    const a=this.aggregate(),retryAt=Math.min(...[...this.retries.values()].map(r=>r.nextAt),this.nextRetryAt||Infinity);
    return {state:!this.active?this.initialized?'DISCONNECTED':'NOT_INITIALIZED':this.lock?'RECONNECTING':a.globalFresh?a.stale.length?'PARTIAL':'CONNECTED':this.globalIncident?'STALE':'CONNECTING',
      health:a.health,globalFresh:a.globalFresh,globalBlocked:a.globalBlocked,allSymbolsFresh:!a.stale.length&&a.rows.length>0,
      quorum:{criterion:'STRICT_HEALTHY_MAJORITY',fresh:a.freshCount,total:a.rows.length},watched:this.symbols(),socketCount:this.streams.size,subscriptionCount:this.subscriptions.size,
      symbols:Object.fromEntries(a.rows.map(r=>[r.symbol,{...r,incident:this.incidents.get(r.symbol)||null,lastIncident:this.lastIncidents.get(r.symbol)||null,retryAt:this.retries.get(r.symbol)?.nextAt||null}])),
      staleSymbols:a.stale.map(r=>r.symbol),recoveringSymbols:[...this.jobs.keys()],recoveryPending:a.globalBlocked&&this.active,
      retryAfterMs:Number.isFinite(retryAt)?Math.max(0,retryAt-Date.now()):0,lastUpdates:Object.fromEntries(this.last),
      timeframes:Object.fromEntries([...this.frameUpdated].filter(([s])=>this.streams.has(s))),reconnects:this.reconnects,
      selectiveReconnects:this.selectiveReconnects,globalReconnects:this.globalReconnects,contextRefreshes:this.contextRefreshes,lastReconnectReason:this.lastReconnectReason};
  }
}
function closedContextCandles(rows,interval,now=Date.now()){const duration={'1h':3600000,'4h':14400000}[interval];return duration?rows.filter(row=>Number(row.openTime)+duration<=now):rows;}
module.exports=MarketService;
module.exports.closedContextCandles=closedContextCandles;
