const rawStream=require('./candle-stream');
// One physical market socket per symbol, using the recovered raw transport.
// 1m and 5m belong to the current engine; optional shadow listeners use the
// same contract socket. No cross-contract grouping or subscription control.
class ContractStreams {
  constructor({shadow=false,connect=rawStream,random=Math.random,retryMs=15000,staleMs=60000}={}){Object.assign(this,{shadow,connect,random,retryMs,staleMs});this.contracts=new Map();this.reconnects=0;this.errors=0;}
  subscribe(symbol,name,callback,onError,onOpen){
    let entry=this.contracts.get(symbol);
    if(!entry){entry={symbol,listeners:new Set(),failures:0};this.contracts.set(symbol,entry);}
    const listener={name,callback,onError,onOpen};entry.listeners.add(listener);
    if(!entry.close&&!entry.retry)this.open(entry);
    else if(entry.close?.diagnostics?.().state==='OPEN')queueMicrotask(()=>{if(entry.listeners.has(listener))onOpen?.();});
    let closed=false;
    const close=()=>{if(closed)return;closed=true;entry.listeners.delete(listener);if(!entry.listeners.size){if(entry.retry)clearTimeout(entry.retry);entry.token=null;entry.close?.();this.contracts.delete(symbol);}};
    close.probe=(...args)=>entry.close?.probe?.(...args);
    close.diagnostics=()=>({...entry.close?.diagnostics?.(),state:closed?'CLOSED':entry.close?.diagnostics?.().state||'CONNECTING',
      subscribed:!closed&&entry.close?.diagnostics?.().subscribed===true,managed:true,shared:false,symbol,retryAt:entry.retryAt||null,lastFailure:entry.lastFailure||null});
    return close;
  }
  open(entry){
    if(this.contracts.get(entry.symbol)!==entry||!entry.listeners.size)return;
    const symbol=entry.symbol,names=['kline_5m','kline_1m',...(this.shadow?['aggTrade','forceOrder']:[])];
    const url='wss://fstream.binance.com/market/stream?streams='+names.map(n=>rawStream.streamSymbol(symbol)+'@'+n).join('/');
    const token={};entry.token=token;entry.retryAt=null;
    try{entry.close=this.connect(symbol,null,envelope=>{
      if(entry.token!==token)return;
      const data=envelope?.data,name=envelope?.stream?.split('@').slice(1).join('@');
      if(!data||!names.includes(name)||envelope.stream!==symbol.replace(/[A-Z]/g,c=>c.toLowerCase())+'@'+name)return;
      const eventAt=Number(data.E),now=Date.now();
      if(!Number.isFinite(eventAt)||eventAt>now+1000||now-eventAt>this.staleMs){this.errors++;return;}
      entry.failures=0;
      for(const listener of [...entry.listeners])if(listener.name===name){
        let value=data;
        try{if(name.startsWith('kline_'))value=rawStream.parseKline(symbol,name.slice(6),data);}
        catch(error){listener.onError?.(error);continue;}
        listener.callback(value);
      }
    },error=>{
      if(entry.token!==token)return;
      this.errors++;entry.lastFailure={code:error.code||'WS_ERROR',closeCode:error.closeCode||null,at:Date.now()};if(error.code==='WS_INVALID_PAYLOAD')return;
      entry.token=null;entry.close?.();entry.close=null;
      for(const listener of [...entry.listeners])listener.onError?.(error);
      if(this.contracts.get(symbol)!==entry||!entry.listeners.size)return;
      const delay=Math.min(300000,this.retryMs*2**Math.min(entry.failures++,9)*(1+this.random()*.2));
      entry.retryAt=Date.now()+delay;
      entry.retry=setTimeout(()=>{entry.retry=null;this.reconnects++;this.open(entry);},delay);entry.retry.unref?.();
    },{url,kind:'strategic',parseMessage:m=>m,onOpen:()=>{if(entry.token===token)for(const listener of entry.listeners)listener.onOpen?.();}});}
    catch(error){entry.close=null;entry.token=null;
      // Constructor failures follow the same bounded local retry path.
      const delay=Math.min(300000,this.retryMs*2**Math.min(entry.failures++,9));this.errors++;
      entry.lastFailure={code:error.code||'WS_ERROR',at:Date.now()};
      entry.retryAt=Date.now()+delay;entry.retry=setTimeout(()=>{entry.retry=null;this.reconnects++;this.open(entry);},delay);entry.retry.unref?.();
      queueMicrotask(()=>{for(const listener of [...entry.listeners])listener.onError?.(error);});
    }
  }
  recycle(symbol){const entry=this.contracts.get(symbol);if(!entry||entry.retry)return;entry.token=null;entry.close?.();entry.close=null;this.open(entry);}
  snapshot(){return {...rawStream.snapshot(),reconnects:this.reconnects,errors:this.errors};}
  stop(){for(const entry of this.contracts.values()){entry.token=null;if(entry.retry)clearTimeout(entry.retry);entry.close?.();entry.listeners.clear();}this.contracts.clear();}
}
module.exports=ContractStreams;
