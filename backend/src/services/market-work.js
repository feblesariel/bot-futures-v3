const { performance } = require('node:perf_hooks');
const { Distribution } = require('./technical-metrics');
// Round-robin symbols, one worker per symbol, management before discovery.
// Accepted observations, including closes and RSI crossings, retain per-symbol order.
class MarketWork {
  constructor(work,{concurrency=4,limit=2048,priority=()=>false,onOverload=()=>{}}={}) {
    Object.assign(this,{work,concurrency,limit,priority,onOverload});this.pending=new Map();this.running=new Set();this.wait=new Distribution();this.duration=new Distribution();this.counts={received:0,processed:0,coalesced:0,overload:0,errors:0};
  }
  enqueue(symbol,candle){
    this.counts.received++;let item=this.pending.get(symbol);
    if(!item){if(this.pending.size>=this.limit){this.counts.overload++;this.onOverload(symbol,'SYMBOL_QUEUE_CAPACITY');return Promise.resolve(false);}item={at:performance.now(),closes:[]};this.pending.set(symbol,item);}
    if(item.closes.length>=32){this.counts.overload++;this.onOverload(symbol,'CANDLE_QUEUE_CAPACITY');return Promise.resolve(false);}
    // Preserve RSI crossings, extrema, volume changes and closes in arrival order.
    // Duplicate exchange events have already been coalesced by the stream owner.
    item.closes.push({candle,at:performance.now()});
    // One shared acknowledgement per queued symbol, never one retained resolver per tick.
    if(!item.promise)item.promise=new Promise(resolve=>{item.resolve=resolve;});
    this.schedule();return item.promise;
  }
  schedule(){if(this.scheduled)return;this.scheduled=setImmediate(()=>{this.scheduled=null;this.drain();});}
  drain(){while(this.running.size<this.concurrency){
    const available=[...this.pending].filter(([symbol])=>!this.running.has(symbol));if(!available.length)return;
    const managed=available.find(([s])=>this.priority(s)),discovery=available.find(([s])=>!this.priority(s));
    const [symbol,item]=managed&&(!discovery||(this.priorityBurst||0)<8)?managed:discovery||available[0];
    this.priorityBurst=this.priority(symbol)?(this.priorityBurst||0)+1:0;this.pending.delete(symbol);this.running.add(symbol);
    const observation=item.closes.shift(),candle=observation.candle;
    if(item.closes.length){item.at=item.closes[0].at;this.pending.set(symbol,item);}
    this.wait.observe(performance.now()-observation.at);const start=performance.now();
    Promise.resolve().then(()=>this.work(symbol,candle)).then(()=>{this.counts.processed++;},error=>{this.counts.errors++;this.onOverload(symbol,'SYMBOL_PROCESSING_ERROR',error);})
      .finally(()=>{this.duration.observe(performance.now()-start);this.running.delete(symbol);item.resolve(true);this.schedule();});
  }}
  snapshot(){return {...this.counts,pendingSymbols:this.pending.size,runningSymbols:this.running.size,oldestMs:this.pending.size?Math.max(...[...this.pending.values()].map(i=>performance.now()-i.at)):0,waitMs:this.wait.snapshot(),processingMs:this.duration.snapshot(),overloaded:this.counts.overload>0};}
  async idle(){while(this.pending.size||this.running.size)await new Promise(resolve=>setTimeout(resolve,5));}
}
module.exports={MarketWork};
