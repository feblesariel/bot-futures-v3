const {calculate,normalize}=require('./features');
const cfg=require('../config');
const {taskBoundary}=require('./runtime-safety');
const fatalTask=error=>{setImmediate(()=>{throw error;});};
const intervals=['5m','15m','1h','4h'];
class MarketService{
  constructor(binance,onTick,onStatus){Object.assign(this,{binance,onTick,onStatus});this.books=new Map();this.frameUpdated=new Map();this.streams=new Map();this.subscriptions=new Map();this.recoverySymbols=new Set();this.last=new Map();this.eventTimes=new Map();this.started=new Map();this.reconnects=0;this.watchdog=null;this.recycle=null;this.generation=0;this.stopToken=0;this.active=false;this.initialized=false;this.lock=false;this.connected=false;this.nextRetryAt=0;this.failureCount=0;this.lastReconnectReason=null;}
  async hydrate(symbol){const groups=await Promise.all(intervals.map(interval=>this.binance.candles({symbol,interval,limit:120}))),now=Date.now();const frames=Object.fromEntries(intervals.map((interval,index)=>[interval,closedContextCandles(normalize(groups[index]),interval,now)]));this.books.set(symbol,frames);this.frameUpdated.set(symbol,Object.fromEntries(intervals.map(interval=>[interval,now])));return frames;}
  timeframeFresh(symbol){const meta=this.frameUpdated.get(symbol);if(!meta)return false;const now=Date.now(),limits={'5m':cfg.staleMs,'15m':35*60000,'1h':130*60000,'4h':9*3600000};return intervals.every(interval=>now-Number(meta[interval]||0)>=0&&now-Number(meta[interval]||0)<=limits[interval]);}
  features(symbol){const frames=this.books.get(symbol);if(!frames||!this.timeframeFresh(symbol))return null;try{const meta=this.frameUpdated.get(symbol)||{},now=Date.now(),durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};const result=Object.fromEntries(intervals.map(interval=>[interval,{...calculate(closedContextCandles(frames[interval],interval,now),{now,durationMs:durations[interval]}),lastUpdated:meta[interval]}]));const closed=frames['5m'].filter(c=>c.openTime+300000<=now);if(closed.length>=60)result['5mClosed']=calculate(closed,{now,durationMs:300000});return result;}catch{return null;}}
  async watch(symbols){
    this.initialized=true;
    const stopToken=this.stopToken;
    while(this.lock)await new Promise(resolve=>setTimeout(resolve,25));
    if(stopToken!==this.stopToken)return;
    this.lock=true;
    try{
      const target=new Set(symbols);
      this.recoverySymbols=new Set(target);
      if(target.size!==this.streams.size||[...target].some(symbol=>!this.streams.has(symbol)))this.connected=false;
      this.active=true;
      const generation=this.generation;
      // Keep recovery active even when initial hydration fails. The lock keeps
      // watchdog callbacks from racing subscription changes.
      if(!this.watchdog)this.watchdog=setInterval(taskBoundary(()=>this.check(),error=>this.onStatus?.('ERROR',error.message,error),fatalTask),1000);
      if(!this.recycle&&cfg.recycleMs>0)this.recycle=setInterval(taskBoundary(()=>this.reconnect('SCHEDULED'),error=>this.onStatus?.('ERROR',error.message,error),fatalTask),Math.max(60000,cfg.recycleMs));
      for(const [symbol,close] of this.streams)if(!target.has(symbol)){this.subscriptions.delete(symbol);close();this.streams.delete(symbol);this.last.delete(symbol);this.started.delete(symbol);this.books.delete(symbol);this.frameUpdated.delete(symbol);this.eventTimes.delete(symbol);}
      for(const symbol of target)if(!this.streams.has(symbol)){
        if(!this.books.has(symbol)||!this.timeframeFresh(symbol))await this.hydrate(symbol);
        if(!this.active||generation!==this.generation)return;
        const close=this.subscribe(symbol,generation);
        this.streams.set(symbol,close);this.started.set(symbol,Date.now());
      }
      this.recoverySymbols.clear();
    }finally{this.lock=false;}
  }
  subscribe(symbol,generation){
    const token={};this.subscriptions.set(symbol,token);
    return this.binance.candlesWs(symbol,'5m',candle=>{
      if(!this.active||this.generation!==generation||this.subscriptions.get(symbol)!==token)return;
      this.update(symbol,candle);
    },error=>{
      if(!this.active||this.generation!==generation||this.subscriptions.get(symbol)!==token)return;
      this.connected=false;this.last.delete(symbol);
      this.onStatus?.('ERROR',`${symbol}: ${error.message}`,error);
    });
  }
  update(symbol,candle){const frames=this.books.get(symbol);if(!frames)return;const row={openTime:Number(candle.startTime??candle.openTime),open:Number(candle.open),high:Number(candle.high),low:Number(candle.low),close:Number(candle.close),volume:Number(candle.volume)};if(!Object.values(row).every(Number.isFinite)||!row.openTime||row.close<=0||(candle.eventTime&&Date.now()-Number(candle.eventTime)>cfg.staleMs))return;const eventTime=Number(candle.eventTime);if(candle.eventTime!=null&&(!Number.isFinite(eventTime)||eventTime>Date.now()+1000||eventTime<=Number(this.eventTimes.get(symbol)||0)))return;if(candle.eventTime!=null)this.eventTimes.set(symbol,eventTime);const rows=frames['5m'],last=rows.at(-1);if(last?.openTime===row.openTime)rows[rows.length-1]=row;else if(!last||row.openTime>last.openTime)rows.push(row);else return;if(rows.length>200)rows.shift();const now=Date.now();this.last.set(symbol,now);this.frameUpdated.set(symbol,{...(this.frameUpdated.get(symbol)||{}),'5m':now});if(!this.connected&&!this.lock&&!this.recoverySymbols.size&&this.streams.size>0&&[...this.streams.keys()].every(s=>this.fresh(s))){this.connected=true;this.failureCount=0;this.nextRetryAt=0;this.onStatus?.('CONNECTED','Datos actuales recibidos por todos los streams.');}void Promise.resolve().then(()=>this.onTick?.(symbol,row)).catch(error=>this.onStatus?.('TICK_ERROR',error.message,error));}
  fresh(symbol){const last=this.last.get(symbol);return Boolean(last&&Date.now()-last>=0&&Date.now()-last<cfg.staleMs);}
  async check(){if(!this.active||this.lock||Date.now()<this.nextRetryAt)return;if(this.recoverySymbols.size){await this.reconnect('RECOVERY');return;}for(const symbol of this.streams.keys()){const reference=this.last.get(symbol)||this.started.get(symbol)||Date.now();if(Date.now()-reference>cfg.staleMs||!this.timeframeFresh(symbol)){this.connected=false;this.onStatus?.('STALE',symbol);await this.reconnect('STALE');return;}}}
  async reconnect(reason){
    if(this.lock||!this.active||Date.now()<this.nextRetryAt)return;
    const symbols=this.recoverySymbols.size?[...this.recoverySymbols]:[...this.streams.keys()];
    if(!symbols.length)return;
    this.recoverySymbols=new Set(symbols);
    this.lock=true;this.connected=false;this.lastReconnectReason=reason;this.onStatus?.('RECONNECTING',reason);
    try{
      this.generation++;this.subscriptions.clear();for(const close of this.streams.values())close();this.streams.clear();this.last.clear();this.started.clear();this.eventTimes.clear();
      for(const symbol of symbols){await this.hydrate(symbol);if(!this.active)return;const generation=this.generation;const close=this.subscribe(symbol,generation);this.streams.set(symbol,close);this.started.set(symbol,Date.now());}
      this.recoverySymbols.clear();this.reconnects++;this.failureCount++;this.nextRetryAt=Date.now()+Math.min(300000,15000*2**Math.min(this.failureCount-1,5));
    }catch(error){
      if(this.active){this.failureCount++;this.nextRetryAt=Date.now()+Math.min(300000,15000*2**Math.min(this.failureCount-1,5));}
      throw error;
    }finally{this.lock=false;}
  }
  stop(){this.active=false;this.connected=false;this.generation++;this.stopToken++;this.subscriptions.clear();for(const close of this.streams.values())close();this.streams.clear();this.recoverySymbols.clear();clearInterval(this.watchdog);clearInterval(this.recycle);this.watchdog=null;this.recycle=null;this.last.clear();this.started.clear();this.nextRetryAt=0;this.failureCount=0;this.books.clear();this.frameUpdated.clear();this.eventTimes.clear();this.onStatus?.('DISCONNECTED');}
  snapshot(){return {state:this.active?(this.lock?'RECONNECTING':this.recoverySymbols.size?'STALE':this.streams.size>0&&[...this.streams.keys()].every(s=>this.fresh(s)&&this.timeframeFresh(s))?'CONNECTED':this.reconnects?'STALE':'CONNECTING'):this.initialized?'DISCONNECTED':'NOT_INITIALIZED',watched:[...this.streams.keys()],recoveryPending:this.recoverySymbols.size>0,retryAfterMs:Math.max(0,this.nextRetryAt-Date.now()),lastUpdates:Object.fromEntries(this.last),timeframes:Object.fromEntries([...this.frameUpdated].filter(([symbol])=>this.streams.has(symbol))),reconnects:this.reconnects,lastReconnectReason:this.lastReconnectReason};}
}
function closedContextCandles(rows, interval, now = Date.now()) {
  const duration = {'1h':3600000,'4h':14400000}[interval];
  return duration ? rows.filter(row => Number(row.openTime) + duration <= now) : rows;
}
module.exports=MarketService;
module.exports.closedContextCandles=closedContextCandles;
