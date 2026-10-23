const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');

function resilientDestination(filename, io = fs) {
  const append=require('./log-rotation').rotatingAppend(filename,{io});
  const status = { state: 'CONFIRMED', failures: 0, lastErrorCode: null, lastFailureAt: null };
  const failed = error => Object.assign(status, { state: 'DEGRADED', failures: status.failures + 1,
    lastErrorCode: /^[A-Z0-9_]+$/.test(String(error.code)) ? error.code : 'LOG_WRITE_FAILED', lastFailureAt: new Date().toISOString() });
  const stream = new Writable({ write(chunk, _encoding, done) {
    try { io.mkdirSync(path.dirname(filename), { recursive: true }); append(chunk); status.state = 'CONFIRMED';
      if(append.rotationError){failed(append.rotationError);append.rotationError=null;} }
    catch (error) { failed(error); }
    done(); // A logging error must not become a financial callback error.
  } });
  return { stream, status, failed, rotation:append.status };
}
function resilientLogger(logger, failed) {
  return new Proxy(logger, { get(target, key) {
    const value = target[key];
    if (typeof value !== 'function') return value;
    return (...args) => { try { return value.apply(target, args); } catch (error) { failed(error); } };
  } });
}
function compactConsoleStream(output=process.stdout,{debug=Boolean(process.env.DEBUG),now=Date.now}={}) {
  const seen=new Map();
  return new Writable({write(chunk,_encoding,done){
    try {
      for(const line of chunk.toString().trim().split('\n')){
        const record=JSON.parse(line);
        if(debug){output.write(line+'\n');continue;}
        // State transitions remain in the durable log and DEBUG. Ordinary
        // progress is not an operational console alert, even when annotated.
        if(record.type==='ENGINE_STATE_CHANGED'&&record.level<40)continue;
        if(record.level<40&&!record.operational)continue;
        const key=[record.level,record.type||record.msg,record.symbol,record.code].join(':');
        if(seen.has(key)&&now()-seen.get(key)<60000)continue;
        seen.set(key,now());if(seen.size>256)seen.delete(seen.keys().next().value);
        const level=record.level>=50?'CRITICAL':record.level>=40?'WARN':record.recovered?'OK':'INFO';
        const message=String(record.msg||record.type||'Evento operativo').replace(/[\r\n]+/g,' ').slice(0,220);
        const context=[record.symbol,record.code||record.errorCode].filter(Boolean).join(' ');
        output.write(`[${level}] ${message}${context?' ('+context+')':''}\n`);
      }
    }catch{ /* The durable JSON log remains independent of console formatting. */ }
    done();
  }});
}
module.exports = { resilientDestination, resilientLogger, compactConsoleStream };
