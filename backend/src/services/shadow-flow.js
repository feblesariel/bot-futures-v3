const axios=require('axios');
const stream=require('./candle-stream');
const WINDOWS=[10000,30000,60000],MAX_EVENTS=10000,MIN_P99_SAMPLE=1000;
const sum=(rows,key)=>rows.reduce((n,r)=>n+(r[key]||0),0);
function shadowUrl(symbol, channel) {
  const name=stream.streamSymbol(symbol);
  return channel==='depth'?`wss://fstream.binance.com/public/stream?streams=${name}@depth20@500ms`:
    `wss://fstream.binance.com/market/stream?streams=${name}@aggTrade/${name}@forceOrder`;
}
class ShadowFlow {
  constructor({enabled=true,read,connect,connectDepth,now=Date.now}={}){
    Object.assign(this,{enabled,now});this.symbols=new Map();this.sockets=new Map();this.depthSockets=new Map();this.nextRequestAt=0;this.cooldownUntil=0;this.busy=false;this.requests=0;
    this.read=read|| (async path=>(await axios.get('https://fapi.binance.com'+path,{timeout:4000})).data);
    this.connect=connect||((symbol,callback,onError,onOpen)=>stream(symbol,null,callback,onError,{onOpen,url:shadowUrl(symbol,'market'),parseMessage:m=>m.data}));
    // Injecting the market transport alone remains fully offline in unit tests.
    this.connectDepth=connectDepth||(connect?null:(symbol,callback,onError,onOpen)=>stream(symbol,null,callback,onError,{onOpen,url:shadowUrl(symbol,'depth'),parseMessage:m=>m.data}));
  }
  continuity(state,reason,connected=state.connected){state.continuityEpoch=(state.continuityEpoch||0)+1;state.coverageStart=this.now();state.coverageLostAt=this.now();state.connected=Boolean(connected);state.continuityReason=reason;if(state.book&&!this.connectDepth){state.book.persistenceMs=0;state.book.sideSince=this.now();}}
  closeSocket(symbol){const state=this.symbols.get(symbol);if(state)state.subscription=null;try{this.sockets.get(symbol)?.();}catch{this.failures=(this.failures||0)+1;}finally{this.sockets.delete(symbol);}}
  depthContinuity(state,reason,connected=false){state.depthEpoch=(state.depthEpoch||0)+1;state.depthConnected=connected;state.depthContinuityReason=reason;state.depthCoverageStart=this.now();delete state.book;}
  closeDepth(symbol){const state=this.symbols.get(symbol);if(state)state.depthSubscription=null;try{this.depthSockets.get(symbol)?.();}catch{this.failures=(this.failures||0)+1;}finally{this.depthSockets.delete(symbol);}}
  watch(symbols){if(!this.enabled)return;const wanted=new Set(symbols);
    for(const symbol of this.symbols.keys())if(!wanted.has(symbol)){this.closeSocket(symbol);this.closeDepth(symbol);this.symbols.delete(symbol);}
    for(const symbol of wanted){let state=this.symbols.get(symbol);if(!state){state={trades:[],liquidations:[],startedAt:this.now(),retryAt:0};this.symbols.set(symbol,state);}
      if(!this.sockets.has(symbol)&&this.now()>=state.retryAt){this.continuity(state,'CONNECTING',false);const token={};state.subscription=token;try{this.sockets.set(symbol,this.connect(symbol,m=>{if(state.subscription!==token)return;try{this.accept(symbol,m);}catch{state.error='SHADOW_PAYLOAD_INVALID';this.continuity(state,state.error);}},error=>{if(state.subscription!==token)return;this.closeSocket(symbol);state.retryAt=this.now()+30000;state.error=error?.code||error?.message||'SHADOW_TRANSPORT_ERROR';this.continuity(state,'SOCKET_GAP',false);},()=>{if(state.subscription!==token)return;this.continuity(state,'SOCKET_OPEN',true);state.error=null;delete state.lastTradeId;}));}catch(error){state.subscription=null;state.retryAt=this.now()+30000;state.error=error.message;this.continuity(state,'CONNECT_FAILED',false);}}
      if(this.connectDepth&&!this.depthSockets.has(symbol)&&this.now()>=(state.depthRetryAt||0)){
        this.depthContinuity(state,'CONNECTING');const token={};state.depthSubscription=token;
        try{this.depthSockets.set(symbol,this.connectDepth(symbol,m=>{if(state.depthSubscription!==token||m?.e!=='depthUpdate')return;try{this.accept(symbol,m);}catch{this.depthContinuity(state,'DEPTH_PAYLOAD_INVALID',state.depthConnected);}},error=>{
          if(state.depthSubscription!==token)return;this.closeDepth(symbol);state.depthRetryAt=this.now()+30000;state.depthError=error?.code||error?.message||'DEPTH_TRANSPORT_ERROR';this.depthContinuity(state,'SOCKET_GAP');
        },()=>{if(state.depthSubscription!==token)return;this.depthContinuity(state,'SOCKET_OPEN',true);state.depthError=null;}));}
        catch(error){state.depthSubscription=null;state.depthRetryAt=this.now()+30000;state.depthError=error.message;this.depthContinuity(state,'CONNECT_FAILED');}
      }
    }
    if(!this.timer)this.timer=setInterval(()=>{void this.poll().catch(()=>{});},2000);
    this.timer.unref?.();
  }
  accept(symbol,m){const state=this.symbols.get(symbol),now=this.now(),at=Number(m?.T??m?.E),eventAt=Number(m?.E??at);if(!state)return false;if(!Number.isFinite(at)||!Number.isFinite(eventAt)||at>now||eventAt>now||now-at>60000){if(m?.e==='depthUpdate'&&this.connectDepth)this.depthContinuity(state,'INVALID_OR_STALE_EVENT',state.depthConnected);else this.continuity(state,'INVALID_OR_STALE_EVENT');return false;}
    if(!state.connected&&!(m.e==='depthUpdate'&&this.connectDepth))this.continuity(state,'FIRST_OBSERVED_STREAM_EVENT',true);
    if(m.e==='aggTrade'){
      if(!Number.isFinite(Number(m.a))||Number(m.a)<=Number(state.lastTradeId??-1)||typeof m.m!=='boolean')return false;
      if(state.lastTradeId!=null&&Number(m.a)!==state.lastTradeId+1)this.continuity(state,'AGGTRADE_SEQUENCE_GAP');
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
      if(!continuous){if(this.connectDepth)this.depthContinuity(state,'DEPTH_SEQUENCE_GAP',state.depthConnected);else this.continuity(state,'DEPTH_SEQUENCE_GAP');}
      const sameSide=continuous&&Math.sign(imbalance)===Math.sign(state.book?.imbalance);
      state.book={bidNotional,askNotional,imbalance,topN:20,lastUpdateId:Number(m.u),sequenceStatus:continuous?'CONTINUOUS_PARTIAL_SNAPSHOT':'GAP_PARTIAL_SNAPSHOT',persistenceMs:sameSide?now-state.book.sideSince:0,sideSince:sameSide?state.book.sideSince:now,exchangeEventTime:at,receivedAt:now};
    }else return false;
    // Drop a chunk on saturation, avoiding a 10k-element shift on every tick.
    for(const key of ['trades','liquidations']){if(now-(state.lastPrunedAt||0)>=1000)state[key]=state[key].filter(r=>r.at>=now-300000);if(state[key].length>MAX_EVENTS){state[key].splice(0,state[key].length-MAX_EVENTS+1000);this.continuity(state,'BUFFER_SATURATION');}}
    if(now-(state.lastPrunedAt||0)>=1000)state.lastPrunedAt=now;
    state.lastEventAt=eventAt;state.receivedAt=now;return true;
  }
  async poll(){if(this.enabled&&this.symbols.size)this.watch([...this.symbols.keys()]);const now=this.now();for(const close of [...this.sockets.values(),...this.depthSockets.values()])close.probe?.(now,60000);if(!this.enabled||this.busy||now<this.nextRequestAt||now<this.cooldownUntil)return;
    // Position-ratio requires an API key. No private credentials or automatic
    // polling are used for this optional observer; OI remains anonymous.
    const pair=[...this.symbols].find(([,s])=>now-(s.oiAttemptAt??-Infinity)>=120000);if(!pair)return;
    const [symbol,state]=pair;
    state.oiAttemptAt=now;this.nextRequestAt=now+2000;this.busy=true;this.requests++;
    try{const raw=await this.read(`/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`),receivedAt=this.now();
      const value=Number(raw.openInterest),at=Number(raw.time);
      if(!Number.isFinite(value)||value<0||!Number.isFinite(at)||at>receivedAt)throw Error('INVALID_SHADOW_REST_DATA');
      const prior=state.oi,price=state.priceAt<=receivedAt&&receivedAt-state.priceAt<=3000?state.price:null;state.oi={value,previous:prior?.value??null,previousExchangeEventTime:prior?.exchangeEventTime??null,delta:prior?value-prior.value:null,deltaPct:prior?.value>0?(value-prior.value)/prior.value*100:null,price,priceExchangeEventTime:price==null?null:state.priceAt,priceDelta:prior?.price&&price?price-prior.price:null,exchangeEventTime:at,receivedAt,source:'PUBLIC_OPEN_INTEREST'};const d=state.oi;d.relationship=d.delta&&d.priceDelta?`PRICE_${d.priceDelta>0?'UP':'DOWN'}_OI_${d.delta>0?'UP':'DOWN'}`:null;
    }catch(error){state.oiError=error.code||error.message;if([418,429].includes(error.response?.status))this.cooldownUntil=this.now()+300000;}
    finally{this.busy=false;}
  }
  snapshot(symbol,now=this.now()){
    const s=this.symbols.get(symbol);if(!this.enabled||!s)return {coverage:'UNAVAILABLE',missingFields:['aggressiveFlow','openInterest','book','liquidations','topTrader'],dataQuality:'SHADOW_UNAVAILABLE'};
    const sample=s.trades.filter(r=>r.at<=now&&r.receivedAt<=now&&r.at>=now-300000),sorted=sample.map(r=>r.notional).sort((a,b)=>a-b),threshold=sample.length>=MIN_P99_SAMPLE?sorted[Math.ceil(sorted.length*.99)-1]:null;
    const windows=Object.fromEntries(WINDOWS.map(ms=>{const rows=sample.filter(r=>r.at>=now-ms),buy=rows.filter(r=>r.buy),sell=rows.filter(r=>!r.buy),bn=sum(buy,'notional'),sn=sum(sell,'notional'),liq=s.liquidations.filter(r=>r.at<=now&&r.receivedAt<=now&&r.at>=now-ms);
      const windowCoverageMs=s.connected?Math.min(ms,Math.max(0,now-s.coverageStart)):0,coverage=s.connected?(windowCoverageMs===ms?'OBSERVED_STREAM':'PARTIAL'):'UNAVAILABLE';
      return [ms/1000,{coverageStart:s.coverageStart,windowCoverageMs,continuityEpoch:s.continuityEpoch,continuityReason:s.continuityReason,componentCoverage:{aggressiveFlow:coverage,largeTrades:threshold==null?'UNAVAILABLE_INSUFFICIENT_SAMPLE':coverage,liquidations:coverage},buyNotional:bn,sellNotional:sn,netAggressiveNotional:bn-sn,buySellRatio:sn?bn/sn:null,tradeCount:rows.length,largestAggressiveBuy:buy.length?Math.max(...buy.map(r=>r.notional)):null,largestAggressiveSell:sell.length?Math.max(...sell.map(r=>r.notional)):null,thresholdMethod:'P99_RECENT_5M_AGGREGATE_NOTIONAL_MIN_1000',thresholdValue:threshold,sampleSize:sample.length,largeBuyCount:threshold==null?null:buy.filter(r=>r.notional>=threshold).length,largeSellCount:threshold==null?null:sell.filter(r=>r.notional>=threshold).length,largeBuyNotional:threshold==null?null:sum(buy.filter(r=>r.notional>=threshold),'notional'),largeSellNotional:threshold==null?null:sum(sell.filter(r=>r.notional>=threshold),'notional'),longLiquidationNotional:sum(liq.filter(r=>r.long),'notional'),shortLiquidationNotional:sum(liq.filter(r=>!r.long),'notional'),liquidationCount:liq.length,largestLiquidation:liq.length?Math.max(...liq.map(r=>r.notional)):null,coverage}];}));
    const fresh=(data,ms)=>data&&data.exchangeEventTime<=now&&data.receivedAt<=now&&now-data.exchangeEventTime<=ms&&now-data.receivedAt<=ms?{...data,freshnessMs:now-data.exchangeEventTime}:null;
    const openInterest=fresh(s.oi,180000),book=(this.connectDepth?s.depthConnected:s.connected)?fresh(s.book,3000):null,topTrader=null,missingFields=[...(!openInterest?['openInterest']:[]),...(!book?['book']:[]),'topTrader',...(!Object.values(windows).every(w=>w.coverage==='OBSERVED_STREAM')?['aggressiveFlowCoverage','liquidationCoverage']:[]),...(threshold==null?['largeTrades']:[])];
    return {windows,openInterest,book,topTrader,componentCoverage:{openInterest:openInterest?'OBSERVED':'UNAVAILABLE',book:book?'OBSERVED':'UNAVAILABLE',topTrader:'UNAVAILABLE_REQUIRES_API_KEY'},exchangeEventTime:s.lastEventAt<=now?s.lastEventAt:null,receivedAt:s.receivedAt<=now?s.receivedAt:null,freshnessMs:s.receivedAt==null||s.receivedAt>now?null:now-s.receivedAt,coverage:'PUBLIC_SAMPLED_STREAMS',missingFields,missingReasons:{openInterest:openInterest?null:s.oiError||'UNAVAILABLE_OR_STALE',book:book?null:'UNAVAILABLE_OR_STALE',topTrader:'UNAVAILABLE_REQUIRES_API_KEY',stream:s.error??null},dataQuality:missingFields.length?'PARTIAL':'AVAILABLE',limitations:['AGGREGATED_TRADES_NOT_INDIVIDUAL_TRADERS','LIQUIDATIONS_LATEST_SNAPSHOT_PER_1000MS','PARTIAL_BOOK_NOT_FULL_BOOK','NO_STRATEGY_DEPENDENCY']};
  }
  stop(){clearInterval(this.timer);this.timer=null;for(const symbol of this.sockets.keys())this.closeSocket(symbol);for(const symbol of this.depthSockets.keys())this.closeDepth(symbol);this.symbols.clear();}
}
module.exports={ShadowFlow,MAX_EVENTS,MIN_P99_SAMPLE,shadowUrl};
