// REST content validation. Receipt time alone is never evidence of a recent bar.
const durations=Object.freeze({'5m':300000,'15m':900000,'1h':3600000,'4h':14400000});
const closedOnly=interval=>interval==='1h'||interval==='4h';
const invalid=()=>Object.assign(Error('Contexto REST incompleto o temporalmente invalido.'),{code:'MARKET_CONTEXT_INVALID'});
function validate(rows,interval,now,minimum){
 const duration=durations[interval];
 if(!duration||!Number.isFinite(now)||!Array.isArray(rows)||rows.length<minimum)throw invalid();
 // Do not sort, deduplicate or filter away malformed exchange data.
 const checked=rows.map((row,index)=>{
  if(!row||typeof row!=='object'||row.volume==null)throw invalid();
  const openTime=Number(row.openTime),closeTime=Number(row.closeTime);
  const candle={openTime,open:Number(row.open),high:Number(row.high),low:Number(row.low),close:Number(row.close),volume:Number(row.volume)};
  if(!Object.values(candle).every(Number.isFinite)||!Number.isFinite(closeTime)||openTime<=0||openTime>now||openTime%duration!==0||
    closeTime!==openTime+duration-1||candle.low<=0||candle.high<candle.low||candle.open<candle.low||candle.open>candle.high||
    candle.close<candle.low||candle.close>candle.high||candle.volume<0||index&&openTime-Number(rows[index-1].openTime)!==duration)throw invalid();
  return candle;
 });
 const current=Math.floor(now/duration)*duration;
 const usable=closedOnly(interval)?checked.filter(c=>c.openTime+duration<=now):checked;
 if(!usable.length||usable.at(-1).openTime!==(closedOnly(interval)?current-duration:current))throw invalid();
 return usable;
}
function merge(previous,incoming,interval,capacity=120){
 if(previous?.length&&incoming.at(-1).openTime<previous.at(-1).openTime)throw invalid();
 const overlap=previous?.some(c=>incoming.some(r=>r.openTime===c.openTime));
 const rows=incoming.length>=60||!overlap?incoming:[...new Map([...previous,...incoming].map(c=>[c.openTime,c])).values()].sort((a,b)=>a.openTime-b.openTime).slice(-capacity);
 if(rows.length<60||rows.some((c,i)=>i&&c.openTime-rows[i-1].openTime!==durations[interval]))throw invalid();
 return rows;
}
function contentFresh(rows,interval,now,maximumAge){
 const last=rows?.at(-1),duration=durations[interval];
 if(!duration||!Array.isArray(rows)||rows.length<60||!Number.isFinite(last?.openTime)||last.openTime>now||last.openTime%duration!==0)return false;
 const end=last.openTime+duration;
 if(closedOnly(interval)&&end>now)return false;
 return now-Math.min(now,end)<=maximumAge;
}
module.exports={durations,validate,merge,contentFresh};
