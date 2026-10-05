const WebSocket = require('ws');

// MarketService owns reconnect/backoff. Keep the raw socket's error listener
// attached through close/terminate, including failed or timed-out handshakes.
function candleStream(symbol, interval, onCandle, onError, { WebSocketClass = WebSocket, url } = {}) {
  const socket = new WebSocketClass(url || `wss://fstream.binance.com/market/ws/${symbol.toLowerCase()}@kline_${interval}`, { handshakeTimeout: 4000 });
  let closed = false;
  const report = error => {
    if (!closed) onError(error);
  };
  socket.on('error', report);
  socket.on('message', buffer => {
    if (closed) return;
    let candle;
    try {
      const message = JSON.parse(buffer.toString()), k = message.k;
      if (message.e !== 'kline' || message.s !== symbol || k?.i !== interval ||
          !['t', 'o', 'h', 'l', 'c', 'v'].every(key => Number.isFinite(Number(k[key]))) ||
          Number(k.c) <= 0 || Number(k.t) <= 0) throw Object.assign(Error('Invalid kline payload'), { code: 'WS_INVALID_PAYLOAD' });
      candle = { startTime: k.t, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v, eventTime: message.E };
    } catch (error) { report(error); return; }
    // Unexpected application exceptions remain fatal; malformed transport data
    // and socket failures are handled locally before invoking application code.
    Promise.resolve().then(() => onCandle(candle)).catch(error => { setImmediate(() => { throw error; }); });
  });
  const close = () => { closed = true; socket.close(); };
  close.diagnostics = () => ({ readyState: socket.readyState,
    listeners: Object.fromEntries(socket.eventNames().filter(name=>typeof name==='string').map(name=>[name,socket.listenerCount(name)])) });
  return close;
}
module.exports = candleStream;
