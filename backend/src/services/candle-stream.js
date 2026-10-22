const WebSocket = require('ws');
const sockets = new Map();
// Binance stream names lowercase the ASCII ticker suffix; keep Unicode
// identifiers intact and encode the path segment rather than interpolating it.
const streamSymbol=symbol=>encodeURIComponent(symbol.replace(/[A-Z]/g,char=>char.toLowerCase()));

// MarketService owns reconnect/backoff. Keep the raw socket's error listener
// attached through close/terminate, including failed or timed-out handshakes.
function candleStream(symbol, interval, onCandle, onError, { WebSocketClass = WebSocket, url, parseMessage, onOpen, kind:requestedKind } = {}) {
  const socket = new WebSocketClass(url || `wss://fstream.binance.com/market/ws/${streamSymbol(symbol)}@kline_${encodeURIComponent(interval)}`, { handshakeTimeout: 4000 });
  const kind = requestedKind || (interval ? 'strategic' : url?.includes('@markPrice') ? 'protection' : 'auxiliary');
  sockets.set(socket, {symbol, kind});
  let closed = false, failed = false, openedAt = null, lastMessageAt = null,
    lastHeartbeatAt = null, lastPingAt = null, lastPongAt = null, probeAt = null;
  const report = error => {
    if (!closed && !failed) { if(error.code !== 'WS_INVALID_PAYLOAD') failed = true; onError(error); }
  };
  socket.on('open', () => { openedAt = Date.now(); lastHeartbeatAt = openedAt; onOpen?.(openedAt); });
  socket.on('ping', () => { lastPingAt = Date.now(); lastHeartbeatAt = lastPingAt; probeAt = null; });
  socket.on('pong', () => { lastPongAt = Date.now(); lastHeartbeatAt = lastPongAt; probeAt = null; });
  socket.on('close', (code) => { sockets.delete(socket); report(Object.assign(Error(`WebSocket closed (${code})`), { code: 'WS_CLOSED',closeCode:code })); });
  socket.on('error', report);
  socket.on('message', buffer => {
    if (closed || failed) return;
    lastMessageAt = Date.now(); lastHeartbeatAt = lastMessageAt; probeAt = null;
    let candle;
    try {
      const message = JSON.parse(buffer.toString()), k = message.k;
      if(parseMessage){candle=parseMessage(message);}else{
      if (message.e !== 'kline' || message.s !== symbol || k?.i !== interval || !Number.isFinite(Number(message.E)) || Number(message.E)<=0 ||
          !['t', 'o', 'h', 'l', 'c', 'v'].every(key => Number.isFinite(Number(k[key]))) ||
          Number(k.c) <= 0 || Number(k.t) <= 0) throw Object.assign(Error('Invalid kline payload'), { code: 'WS_INVALID_PAYLOAD' });
      candle = { startTime: k.t, closeTime: Number(k.T)+1, closed:k.x===true, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v, eventTime: message.E, receivedAt:Date.now() };
      }
    } catch (error) { error.code='WS_INVALID_PAYLOAD'; report(error); return; }
    // Unexpected application exceptions remain fatal; malformed transport data
    // and socket failures are handled locally before invoking application code.
    Promise.resolve().then(() => onCandle(candle)).catch(error => { setImmediate(() => { throw error; }); });
  });
  const close = () => { closed = true; sockets.delete(socket); if(socket.terminate)socket.terminate();else socket.close(); };
  close.probe = (now, timeoutMs) => {
    if(closed || failed || socket.readyState !== WebSocket.OPEN)return;
    if(probeAt && now-probeAt >= timeoutMs) {
      report(Object.assign(Error('WebSocket heartbeat timeout'), {code:'WS_HEARTBEAT_TIMEOUT'}));
      socket.terminate?.();return;
    }
    if(!probeAt && now-(lastHeartbeatAt||openedAt||now)>=timeoutMs && socket.ping) {
      probeAt=now;socket.ping(undefined,undefined,error=>{if(error)report(error);});
    }
  };
  close.diagnostics = () => ({ readyState: socket.readyState, shared:false, subscribed:!closed&&!failed&&socket.readyState===WebSocket.OPEN,
    state: closed || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING ? 'CLOSED' : failed ? 'ERROR' : socket.readyState === WebSocket.CONNECTING ? 'CONNECTING' : 'OPEN',
    openedAt,lastMessageAt,lastHeartbeatAt,lastPingAt,lastPongAt,probeAt,
    listeners: Object.fromEntries(socket.eventNames().filter(name=>typeof name==='string').map(name=>[name,socket.listenerCount(name)])) });
  return close;
}
module.exports = candleStream;
module.exports.snapshot = () => {
  const counts={strategic:0,protection:0,auxiliary:0};let connecting=0;
  for(const [socket,{kind}] of sockets){if(socket.readyState===WebSocket.OPEN)counts[kind]++;else if(socket.readyState===WebSocket.CONNECTING)connecting++;}
  return {architecture:'INDIVIDUAL',connections:counts.strategic+counts.protection+counts.auxiliary,connecting,...counts};
};
module.exports.streamSymbol=streamSymbol;
module.exports.parseKline=(symbol,interval,message)=>{
  const k=message.k;
  if(message.e!=='kline'||message.s!==symbol||k?.i!==interval||!Number.isFinite(Number(message.E))||Number(message.E)<=0||
    !['t','o','h','l','c','v'].every(key=>Number.isFinite(Number(k[key])))||Number(k.c)<=0||Number(k.t)<=0)
    throw Object.assign(Error('Invalid kline payload'),{code:'WS_INVALID_PAYLOAD'});
  return {startTime:k.t,closeTime:Number(k.T)+1,closed:k.x===true,open:k.o,high:k.h,low:k.l,close:k.c,volume:k.v,eventTime:message.E,receivedAt:Date.now()};
};
module.exports.parseMark=(symbol,message)=>{
  if(message.e!=='markPriceUpdate'||message.s!==symbol||!Number.isFinite(Number(message.E))||Number(message.E)<=0||!Number.isFinite(Number(message.p))||Number(message.p)<=0)
    throw Object.assign(Error('Invalid mark payload'),{code:'WS_INVALID_PAYLOAD'});
  return {price:Number(message.p),eventTime:Number(message.E),receivedAt:Date.now(),source:'PUBLIC_MARK_PRICE_WS'};
};
module.exports.markStream=(symbol,onMark,onError,options={})=>candleStream(symbol,null,onMark,onError,{...options,
  url:options.url||`wss://fstream.binance.com/market/ws/${streamSymbol(symbol)}@markPrice@1s`,
  parseMessage:message=>{
    if(message.e!=='markPriceUpdate'||message.s!==symbol||!Number.isFinite(Number(message.E))||Number(message.E)<=0||
      !Number.isFinite(Number(message.p))||Number(message.p)<=0)throw Error('Invalid mark price payload');
    return {price:Number(message.p),eventTime:Number(message.E),receivedAt:Date.now(),source:'PUBLIC_MARK_PRICE_WS'};
  }});
