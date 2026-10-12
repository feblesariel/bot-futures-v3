// Closed exchange evidence in fixtures, never a synthetic confirmation flag.
function micro(f,after,now,direction='LONG',trigger){
  const sign=direction==='LONG'?1:-1,price=trigger??Number(f['5m'].close)-sign*.01,openTime=Math.ceil(after/60000)*60000;
  const close=price-sign*.001,open=close-sign*.01;
  f.microCandles=[{openTime,closeTime:openTime+60000,eventTime:openTime+60000,receivedAt:now,closed:true,open,close,high:sign>0?price:open+.001,low:sign<0?price:open-.001,volume:1}];
  return f;
}
module.exports={micro};
