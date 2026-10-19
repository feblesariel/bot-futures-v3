// Closed exchange evidence in fixtures, never a synthetic confirmation flag.
function micro(f,after,now,direction='LONG',trigger){
  const sign=direction==='LONG'?1:-1,price=trigger??Number(f['5m'].close)-sign*.01,openTime=Math.ceil(after/60000)*60000;
  const unit=Number(f['5m'].atr||1)*.15,close=price-sign*unit*.1,open=close-sign*unit;
  f['5m'].lastUpdated=now;f['5m'].observedAt=now;if(f['15m'])f['15m'].lastUpdated=now;
  if(f['5mClosed']){f['5mClosed'].averageVolume=5;if(f['5mClosed'].local)f['5mClosed'].local.lastCloseAt=Math.floor(now/300000)*300000;}
  f.microCandles=[{openTime:openTime-60000,closeTime:openTime,eventTime:openTime,receivedAt:openTime,closed:true,open:open-sign*.05,close:open-sign*.02,high:Math.max(open,open-sign*.05),low:Math.min(open,open-sign*.05),volume:20},{openTime,closeTime:openTime+60000,eventTime:openTime+60000,receivedAt:now,closed:true,open,close,high:sign>0?price:open+.001,low:sign<0?price:open-.001,volume:20}];
  return f;
}
module.exports={micro};
