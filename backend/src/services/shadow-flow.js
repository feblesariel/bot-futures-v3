const axios=require('axios');
const stream=require('./candle-stream');
const WINDOWS=[10000,30000,60000],MAX_EVENTS=10000,MIN_P99_SAMPLE=1000;
const sum=(rows,key)=>rows.reduce((n,r)=>n+(r[key]||0),0);
class ShadowFlow {
  constructor({enabled=true,read,connect,now=Date.now}={}){
    Object.assign(this,{enabled,now});this.symbols=new Map();this.sockets=new Map();this.nextRequestAt=0;this.cooldownUntil=0;this.busy=false;this.requests=0;
    this.read=read|| (async path=>(await axios.get('https://fapi.binance.com'+path,{timeout:4000})).data);
    this.connect=connect||((symbol,callback,onError)=>stream(symbol,null,callback,onError,{url:`wss://fstream.binance.com/market/stream?streams=${stream.streamSymbol(symbol)}@aggTrade/${stream.streamSymbol(symbol)}@depth20@500ms/${stream.streamSymbol(symbol)}@forceOrder`,parseMessage:m=>m.data}));
  }
  watch(symbols){if(!this.enabled)return;const wanted=new Set(symbols);
    for(const symbol of this.symbols.keys())if(!wanted.has(symbol)){this.sockets.get(symbol)?.();this.sockets.delete(symbol);this.symbols.delete(symbol);}
    for(const symbol of wanted){let state=this.symbols.get(symbol);if(!state){state={trades:[],liquidations:[],startedAt:this.now(),retryAt:0};this.symbols.set(symbol,state);}
      if(!this.sockets.has(symbol)&&this.now()>=state.retryAt){try{this.sockets.set(symbol,this.connect(symbol,m=>{try{this.accept(symbol,m);}catch{state.error="SHADOW_PAYLOAD_INVALID";}},error=>{this.sockets.get(symbol)?.();this.sockets.delete(symbol);state.retryAt=this.now()+30000;state.error=error.code||error.message;state.coverageLostAt=this.now();}));}catch(error){state.retryAt=this.now()+30000;state.error=error.message;}}
    }
    if(!this.timer)this.timer=setInterval(()=>{void this.poll().catch(()=>{});},2000);
    this.timer.unref?.();
  }
  accept(symbol,m){const state=this.symbols.get(symbol),now=this.now(),at=Number(m?.T??m?.E),eventAt=Number(m?.E??at);if(!state||!Number.isFinite(at)||!Number.isFinite(eventAt)||at>now||eventAt>now||now-at>60000)return false;
    if(m.e==='aggTrade'){
      if(!Number.isFinite(Number(m.a))||Number(m.a)<=Number(state.lastTradeId??-1)||typeof m.m!=='boolean')return false;
      if(state.lastTradeId!=null&&Number(m.a)!==state.lastTradeId+1)state.coverageLostAt=now;
      const notional=Number(m.p)*Number(m.q);if(!Number.isFinite(notional)||!(notional>0))return false;
      state.lastTradeId=Number(m.a);state.trades.push({at,eventTime:eventAt,receivedAt:now,notional,buy:!m.m});state.price=Number(m.p);state.priceAt=at;
    }else if(m.e==='forceOrder'){
      const o=m.o,notional=Number(o?.ap)*Number(o?.z);if(!Number.isFinite(notional)||!(notional>0)||!Number.isFinite(Number(o?.T))||Number(o.T)>now||now-Number(o.T)>60000||!['SELL','BUY'].includes(o?.S))return false;
      const key=[o.T,o.S,o.ap,o.z].join(':');if(state.lastLiquidationKey===key)return false;state.lastLiquidationKey=key;
      state.liquidations.push({at:Number(o.T),receivedAt:now,notional,long:o.S==='SELL'});
    }else if(m.e==='depthUpdate'){
      if(!Number.isFinite(Number(m.u))||Number(m.u)<=Number(state.book?.lastUpdateId??-1))return false;
      const bids=m.b,asks=m.a;
      if(![bids,asks].every(rows=>Array.isArray(rows)&&rows.length&&rows.length<=20&&rows.every(r=>Number.isFinite(Number(r[0])*Number(r[1]))&&Number(r[0])>0&&Number(r[1])>=0)))return false;
      const bidNotional=bids.reduce((v,r)=>v+Number(r[0])*Number(r[1]),0),askNotional=asks.reduce((v,r)=>v+Number(r[0])*Number(r[1]),0),imbalance=(bidNotional-askNotional)/(bidNotional+askNotional);
      if(!Number.isFinite(imbalance))return false;
      const continuous=!state.book||Number(m.pu)===state.book.lastUpdateId;
      const sameSide=continuous&&Math.sign(imbalance)===Math.sign(state.book?.imbalance);
      state.book={bidNotional,askNotional,imbalance,topN:20,lastUpdateId:Number(m.u),sequenceStatus:continuous?'CONTINUOUS_PARTIAL_SNAPSHOT':'GAP_PARTIAL_SNAPSHOT',persistenceMs:sameSide?now-state.book.sideSince:0,sideSince:sameSide?state.book.sideSince:now,exchangeEventTime:at,receivedAt:now};
    }else return false;
    // Drop a chunk on saturation, avoiding a 10k-element shift on every tick.
    for(const key of ['trades','liquidations']){if(now-(state.lastPrunedAt||0)>=1000)state[key]=state[key].filter(r=>r.at>=now-300000);if(state[key].length>MAX_EVENTS){state[key].splice(0,state[key].length-MAX_EVENTS+1000);state.coverageLostAt=now;}}
    if(now-(state.lastPrunedAt||0)>=1000)state.lastPrunedAt=now;
    state.lastEventAt=eventAt;state.receivedAt=now;return true;
  }
  async poll(){if(this.enabled&&this.symbols.size)this.watch([...this.symbols.keys()]);const now=this.now();for(const close of this.sockets.values())close.probe?.(now,60000);if(!this.enabled||this.busy||now<this.nextRequestAt||now<this.cooldownUntil)return;
    const pair=[...this.symbols].find(([,s])=>now-(s.oiAttemptAt??-Infinity)>=120000)||[...this.symbols].find(([,s])=>now-(s.topAttemptAt??-Infinity)>=300000);if(!pair)return;
    const [symbol,state]=pair,oi=now-(state.oiAttemptAt??-Infinity)>=120000;
    state[oi?'oiAttemptAt':'topAttemptAt']=now;this.nextRequestAt=now+2000;this.busy=true;this.requests++;
    try{const raw=await this.read(oi?`/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`:`/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(symbol)}&period=5m&limit=1`),receivedAt=this.now();
      const value=oi?Number(raw.openInterest):Number(raw?.[0]?.longShortRatio),at=Number(oi?raw.time:raw?.[0]?.timestamp);
      if(!Number.isFinite(value)||value<0||!Number.isFinite(at)||at>receivedAt)throw Error('INVALID_SHADOW_REST_DATA');
      if(oi){const prior=state.oi,price=state.priceAt<=receivedAt&&receivedAt-state.priceAt<=3000?state.price:null;state.oi={value,previous:prior?.value??null,previousExchangeEventTime:prior?.exchangeEventTime??null,delta:prior?value-prior.value:null,deltaPct:prior?.value>0?(value-prior.value)/prior.value*100:null,price,priceExchangeEventTime:price==null?null:state.priceAt,priceDelta:prior?.price&&price?price-prior.price:null,exchangeEventTime:at,receivedAt,source:'PUBLIC_OPEN_INTEREST'};const d=state.oi;d.relationship=d.delta&&d.priceDelta?`PRICE_${d.priceDelta>0?'UP':'DOWN'}_OI_${d.delta>0?'UP':'DOWN'}`:null;}
      else state.top={value,exchangeEventTime:at,receivedAt,source:'PUBLIC_TOP_TRADER_POSITION_RATIO_5M'};
    }catch(error){state[oi?'oiError':'topError']=error.code||error.message;if([418,429].includes(error.response?.status))this.cooldownUntil=this.now()+300000;}
    finally{this.busy=false;}
  }
  snapshot(symbol,now=this.now()){
    const s=this.symbols.get(symbol);if(!this.enabled||!s)return {coverage:'UNAVAILABLE',missingFields:['aggressiveFlow','openInterest','book','liquidations','topTrader'],dataQuality:'SHADOW_UNAVAILABLE'};
    const sample=s.trades.filter(r=>r.at<=now&&r.receivedAt<=now&&r.at>=now-300000),sorted=sample.map(r=>r.notional).sort((a,b)=>a-b),threshold=sample.length>=MIN_P99_SAMPLE?sorted[Math.ceil(sorted.length*.99)-1]:null;
    const windows=Object.fromEntries(WINDOWS.map(ms=>{const rows=sample.filter(r=>r.at>=now-ms),buy=rows.filter(r=>r.buy),sell=rows.filter(r=>!r.buy),bn=sum(buy,'notional'),sn=sum(sell,'notional'),liq=s.liquidations.filter(r=>r.at<=now&&r.receivedAt<=now&&r.at>=now-ms);return [ms/1000,{buyNotional:bn,sellNotional:sn,netAggressiveNotional:bn-sn,buySellRatio:sn?bn/sn:null,tradeCount:rows.length,largestAggressiveBuy:buy.length?Math.max(...buy.map(r=>r.notional)):null,largestAggressiveSell:sell.length?Math.max(...sell.map(r=>r.notional)):null,thresholdMethod:'P99_RECENT_5M_AGGREGATE_NOTIONAL_MIN_1000',thresholdValue:threshold,sampleSize:sample.length,largeBuyCount:threshold==null?null:buy.filter(r=>r.notional>=threshold).length,largeSellCount:threshold==null?null:sell.filter(r=>r.notional>=threshold).length,largeBuyNotional:threshold==null?null:sum(buy.filter(r=>r.notional>=threshold),'notional'),largeSellNotional:threshold==null?null:sum(sell.filter(r=>r.notional>=threshold),'notional'),longLiquidationNotional:sum(liq.filter(r=>r.long),'notional'),shortLiquidationNotional:sum(liq.filter(r=>!r.long),'notional'),liquidationCount:liq.length,largestLiquidation:liq.length?Math.max(...liq.map(r=>r.notional)):null,coverage:now-s.startedAt>=ms&&(!s.coverageLostAt||now-s.coverageLostAt>=ms)?'OBSERVED_STREAM':'PARTIAL'}];}));
    const fresh=(data,ms)=>data&&data.exchangeEventTime<=now&&data.receivedAt<=now&&now-data.exchangeEventTime<=ms&&now-data.receivedAt<=ms?{...data,freshnessMs:now-data.exchangeEventTime}:null;
    const openInterest=fresh(s.oi,180000),book=fresh(s.book,3000),topTrader=fresh(s.top,600000),missingFields=[...(!openInterest?['openInterest']:[]),...(!book?['book']:[]),...(!topTrader?['topTrader']:[])];
    return {windows,openInterest,book,topTrader,exchangeEventTime:s.lastEventAt<=now?s.lastEventAt:null,receivedAt:s.receivedAt<=now?s.receivedAt:null,freshnessMs:s.receivedAt==null||s.receivedAt>now?null:now-s.receivedAt,coverage:'PUBLIC_SAMPLED_STREAMS',missingFields,missingReasons:{openInterest:openInterest?null:s.oiError||'UNAVAILABLE_OR_STALE',book:book?null:'UNAVAILABLE_OR_STALE',topTrader:topTrader?null:s.topError||'UNAVAILABLE_OR_STALE',stream:s.error??null},dataQuality:missingFields.length?'PARTIAL':'AVAILABLE',limitations:['AGGREGATED_TRADES_NOT_INDIVIDUAL_TRADERS','LIQUIDATIONS_LATEST_SNAPSHOT_PER_1000MS','PARTIAL_BOOK_NOT_FULL_BOOK','NO_STRATEGY_DEPENDENCY']};
  }
  stop(){clearInterval(this.timer);this.timer=null;for(const close of this.sockets.values())close();this.sockets.clear();this.symbols.clear();}
}
module.exports={ShadowFlow,MAX_EVENTS,MIN_P99_SAMPLE};
