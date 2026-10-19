// Research only: public GETs and public WS subscriptions. Never loads .env,
// models, credentials, a trading server, or a private Binance transport.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const WS=require('ws');
const FRAMES=['5m','15m','1h','4h'];
async function publicGet(endpoint,params={}){
  if(!['time','exchangeInfo','ticker/24hr','ticker/bookTicker','premiumIndex','klines','depth','markPriceKlines'].includes(endpoint))throw Error('PUBLIC_PATH_NOT_ALLOWED');
  const response=await fetch('https://fapi.binance.com/fapi/v1/'+endpoint+'?'+new URLSearchParams(params),{signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('PUBLIC_HTTP_'+response.status);
  const text=await response.text();if(text.length>8e6)throw Error('PUBLIC_RESPONSE_BOUND');return JSON.parse(text);
}
const candle=r=>({openTime:Number(r[0]),open:Number(r[1]),high:Number(r[2]),low:Number(r[3]),close:Number(r[4]),volume:Number(r[5])});
async function capture({symbols,minutes=25,outputDir}){
  if(!Array.isArray(symbols)||symbols.length<1||symbols.length>25||minutes<5||minutes>60)throw Error('CAPTURE_BOUND');
  const dir=outputDir||fs.mkdtempSync(path.join(os.tmpdir(),'v3-public-capture-'));
  if(!path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('CAPTURE_REQUIRES_OWN_EXTERNAL_TEMP');
  fs.mkdirSync(dir,{recursive:true});const target=path.join(dir,'observations.jsonl');
  const out=fs.createWriteStream(target,{flags:'wx'}),stats={requests:0,messages:0,points:0,closed:0,dropped:0,bytes:0,disconnects:0};
  const write=row=>{const line=JSON.stringify(row)+'\n';if(stats.bytes+Buffer.byteLength(line)>64*1024*1024)throw Error('CAPTURE_SIZE_BOUND');
    if(out.writableLength>2*1024*1024){stats.dropped++;return;}stats.bytes+=Buffer.byteLength(line);out.write(line);};
  const get=async(endpoint,params)=>{if(++stats.requests>650)throw Error('CAPTURE_REQUEST_BOUND');return publicGet(endpoint,params);};
  const official=await get('exchangeInfo'),tickers=await get('ticker/24hr'),books=await get('ticker/bookTicker'),funding=await get('premiumIndex');
  const ticker=new Map(tickers.map(r=>[r.symbol,r])),book=new Map(books.map(r=>[r.symbol,{bid:Number(r.bidPrice),ask:Number(r.askPrice),at:Date.now()}]));
  const metadata={};for(const symbol of symbols){const m=official.symbols.find(r=>r.symbol===symbol),t=ticker.get(symbol),b=book.get(symbol);
    if(!m||m.status!=='TRADING'||m.contractType!=='PERPETUAL'||m.marginAsset!=='USDT'||!(Number(t?.quoteVolume)>=5e6)||!b)throw Error('INELIGIBLE_PUBLIC_CONTRACT_'+symbol);
    metadata[symbol]={symbol,filters:m.filters,quoteVolume:Number(t.quoteVolume),funding:Number(funding.find(r=>r.symbol===symbol)?.lastFundingRate||0),settlementAsset:'USDT'};
  }
  const initial={};for(const symbol of symbols){initial[symbol]={};for(const interval of FRAMES){initial[symbol][interval]=(await get('klines',{symbol,interval,limit:120})).map(candle);}}
  write({kind:'header',at:Date.now(),symbols,metadata,frames:initial,scope:'PUBLIC_OBSERVED_DATA_NO_PRIVATE_ACCOUNT',sampleMs:1000});
  console.log(JSON.stringify({captureDir:dir,symbols,minutes,startedAt:new Date().toISOString()}));
  const points=new Map(),marks=new Map(),lastSaved=new Map(),sockets=new Set();let stopping=false,refreshing=false,refreshTimer,tickTimer,endTimer;
  const closed=new Set();let socket;
  const connect=()=>{
    if(stopping)return;socket=new WS('wss://fstream.binance.com/market/ws');sockets.add(socket);
    socket.on('open',()=>socket.send(JSON.stringify({method:'SUBSCRIBE',params:symbols.flatMap(s=>[s.toLowerCase()+'@kline_1m',s.toLowerCase()+'@kline_5m',s.toLowerCase()+'@markPrice@1s']),id:1})));
    socket.on('message',buffer=>{stats.messages++;let msg;try{msg=JSON.parse(buffer);}catch{return;}if(msg.error){write({kind:'streamError',at:Date.now(),code:msg.error.code});return;}
      const at=Date.now(),symbol=msg.s;if(!metadata[symbol])return;
      if(msg.e==='bookTicker')book.set(symbol,{bid:Number(msg.b),ask:Number(msg.a),at,eventTime:msg.E});
      if(msg.e==='markPriceUpdate')marks.set(symbol,{price:Number(msg.p),eventTime:msg.E,receivedAt:at});
      if(msg.e==='kline'){
        const k=msg.k,bar={openTime:Number(k.t),open:Number(k.o),high:Number(k.h),low:Number(k.l),close:Number(k.c),volume:Number(k.v)};
        if(k.i==='5m')points.set(symbol,{bar,eventTime:msg.E,at});
        if(k.i==='1m'&&k.x===true){const key=symbol+':'+k.t;if(closed.has(key))return;closed.add(key);if(closed.size>20000)closed.delete(closed.values().next().value);
          write({kind:'closed1m',symbol,at,candle:{...bar,closeTime:Number(k.t)+60000,eventTime:msg.E,receivedAt:at,closed:true,source:'OBSERVED_PUBLIC_WS'}});stats.closed++;}
      }
    });
    socket.on('error',()=>{});socket.on('close',()=>{sockets.delete(socket);if(!stopping){stats.disconnects++;write({kind:'gap',at:Date.now()});setTimeout(connect,2000).unref();}});
  };
  const connectBooks=()=>{if(stopping)return;const quotes=new WS('wss://fstream.binance.com/public/ws');sockets.add(quotes);
    quotes.on('open',()=>quotes.send(JSON.stringify({method:'SUBSCRIBE',params:symbols.map(s=>s.toLowerCase()+'@bookTicker'),id:2})));
    quotes.on('message',buffer=>{let m;try{m=JSON.parse(buffer);}catch{return;}if(metadata[m.s]&&m.e==='bookTicker')book.set(m.s,{bid:Number(m.b),ask:Number(m.a),at:Date.now(),eventTime:m.E});});
    quotes.on('error',()=>{});quotes.on('close',()=>{sockets.delete(quotes);if(!stopping)setTimeout(connectBooks,2000).unref();});};
  let resolveDone;const done=new Promise(resolve=>resolveDone=resolve);
  const finish=async reason=>{if(stopping)return;stopping=true;clearInterval(tickTimer);clearInterval(refreshTimer);clearTimeout(endTimer);
    for(const s of sockets)s.close();write({kind:'end',at:Date.now(),reason,stats});out.end();await new Promise(resolve=>out.once('finish',resolve));
    console.log(JSON.stringify({finishedAt:new Date().toISOString(),reason,stats,captureDir:dir}));resolveDone({dir,stats});};
  connect();connectBooks();
  tickTimer=setInterval(()=>{try{for(const symbol of symbols){const point=points.get(symbol);if(!point||point.at<=(lastSaved.get(symbol)||0))continue;lastSaved.set(symbol,point.at);
      write({kind:'price',symbol,at:point.at,sampledAt:Date.now(),eventTime:point.eventTime,bar:point.bar,book:book.get(symbol),mark:marks.get(symbol)});stats.points++;}}catch(e){void finish(e.message);}},1000);
  refreshTimer=setInterval(async()=>{if(refreshing||stopping)return;refreshing=true;try{for(const symbol of symbols)for(const interval of FRAMES){const rows=(await get('klines',{symbol,interval,limit:120})).map(candle);if(!stopping)write({kind:'context',symbol,interval,at:Date.now(),rows});}}catch(e){if(!stopping)write({kind:'contextError',at:Date.now(),reason:e.message});}finally{refreshing=false;}},180000);
  endTimer=setTimeout(()=>void finish('DURATION_REACHED'),minutes*60000);process.once('SIGINT',()=>void finish('INTERRUPTED'));
  return done;
}
module.exports={publicGet,candle,capture,FRAMES};
if(require.main===module)capture({symbols:(process.argv[2]||'BTCUSDT,ETHUSDT,BCHUSDT,SOLUSDT,TRXUSDT,HBARUSDT,AXLUSDT,DUSKUSDT,ZECUSDT,KAVAUSDT,LDOUSDT,XPLUSDT').split(','),minutes:Number(process.argv[3]||25)}).catch(e=>{console.error(e.message);process.exitCode=1;});
