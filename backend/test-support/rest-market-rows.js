// Exchange-shaped causal REST data: exact boundaries, closeTime and closed HTFs.
module.exports=function rows(interval,count=120,now=Date.now()){
 const duration=require('../src/services/rest-candles').durations[interval];
 const end=Math.floor(now/duration)*duration-(['1h','4h'].includes(interval)?duration:0);
 return Array.from({length:count},(_,i)=>{const openTime=end-(count-1-i)*duration;return {openTime,closeTime:openTime+duration-1,open:1,high:2,low:1,close:2,volume:10};});
};
