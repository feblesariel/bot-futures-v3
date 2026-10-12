// No REST hydration: a structural close must have been observed, not recovered
// from a completed historical candle whose intrabar path was unavailable.
class MicroMarket {
  constructor(binance,report=()=>{}){Object.assign(this,{binance,report});this.rows=new Map();this.current=new Map();this.sockets=new Map();this.retry=new Map();this.tokens=new Map();this.started=new Map();this.stale=new Set();}
  watch(symbol){if(this.sockets.has(symbol)||Date.now()<(this.retry.get(symbol)||0))return;
    const token={};this.tokens.set(symbol,token);
    try{const close=this.binance.candlesWs(symbol,'1m',c=>{if(this.tokens.get(symbol)===token)this.accept(symbol,c);},error=>{
      if(this.tokens.get(symbol)!==token)return;this.sockets.get(symbol)?.();this.sockets.delete(symbol);this.retry.set(symbol,Date.now()+15000);this.report('MICRO_WS_RECONNECT',symbol,{reason:error.code||error.message});
    });this.sockets.set(symbol,close);this.started.set(symbol,Date.now());}catch(error){this.retry.set(symbol,Date.now()+15000);this.report('MICRO_WS_UNAVAILABLE',symbol,{reason:error.code||error.message});}
  }
  accept(symbol,c,now=Date.now()){
    const row={openTime:Number(c.startTime??c.openTime),closeTime:Number(c.closeTime),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume),eventTime:Number(c.eventTime),receivedAt:now,closed:c.closed===true};
    if(![row.openTime,row.closeTime,row.eventTime,row.open,row.high,row.low,row.close].every(Number.isFinite)||row.eventTime>now||now-row.eventTime>60000||row.openTime>row.eventTime||row.closeTime!==row.openTime+60000||![row.open,row.high,row.low,row.close].every(v=>v>0)||row.high<Math.max(row.open,row.close)||row.low>Math.min(row.open,row.close)){this.report('MICRO_INVALID_EVENT_TIME',symbol,{eventTime:row.eventTime});return false;}
    if(row.eventTime<=(this.current.get(symbol)?.eventTime||0)){this.report('MICRO_OUT_OF_ORDER_DISCARD',symbol,{eventTime:row.eventTime});return false;}
    if(row.closed&&row.closeTime>row.eventTime)return false;
    this.current.set(symbol,row);
    if(this.stale.delete(symbol))this.report('MICRO_STALE_RECOVERY',symbol,{eventTime:row.eventTime,receivedAt:now});
    if(row.closed){const rows=this.rows.get(symbol)||[];if(rows.at(-1)?.openTime!==row.openTime)rows.push(row);this.rows.set(symbol,rows.slice(-10));}
    return true;
  }
  snapshot(symbol,now=Date.now()){const current=this.current.get(symbol);return {microCurrent:current&&now-current.receivedAt<=60000?{...current}:null,microCandles:(this.rows.get(symbol)||[]).map(c=>({...c})),microQuality:{fresh:Boolean(current&&now-current.receivedAt<=60000),receivedAt:current?.receivedAt??null}};}
  check(now=Date.now()){for(const [symbol,close] of this.sockets){close.probe?.(now,60000);if(now-(this.current.get(symbol)?.receivedAt||this.started.get(symbol)||now)>120000){this.stale.add(symbol);this.tokens.delete(symbol);close();this.sockets.delete(symbol);this.retry.set(symbol,now+15000);this.report('MICRO_STALE_START',symbol,{reason:'NO_FRESH_1M_DATA'});}}}
  forget(symbol){this.tokens.delete(symbol);this.stale.delete(symbol);this.sockets.get(symbol)?.();for(const m of [this.sockets,this.rows,this.current,this.retry,this.started])m.delete(symbol);}
  stop(){for(const symbol of new Set([...this.tokens.keys(),...this.rows.keys(),...this.sockets.keys()]))this.forget(symbol);}
}
module.exports=MicroMarket;
