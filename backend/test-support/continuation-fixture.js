// Closed OHLC fixtures, not targets solved backwards from an admission ratio.
const {service}=require('../test/helpers'),base=require('./causal-fixture');
const refs=service('structural-references');
function bars(timeframe,side,now,{resistance=null,index=108}={}){
 const duration=refs.durations[timeframe],end=Math.floor(now/duration)*duration,q=side==='LONG'?1:-1;
 return Array.from({length:120},(_,i)=>{
  const close=100+i*.04,c={openTime:end-(120-i)*duration,open:close-.02,close,high:close+1,low:close-1,volume:100};
  if(resistance&&i===index)c.high=resistance;
  return q>0?c:{...c,open:200-c.open,close:200-c.close,high:200-c.low,low:200-c.high};
 });
}
function frame(timeframe,side,now,options){
 return {...service('features').calculate(bars(timeframe,side,now,options),{now,durationMs:refs.durations[timeframe]}),lastUpdated:now};
}
function frames(side,now,{target=112.4,targetTimeframe='1h'}={}){
 const f=base.frames(side,now);
 for(const tf of ['5m','15m','1h','4h'])f[tf==='5m'?'5mClosed':tf]=frame(tf,side,now,tf===targetTimeframe?{resistance:target}:{});
 return f;
}
function setup(side='LONG',{now=base.at+120000,local=false,prices,change=()=>{}}={}){
 const {currentPolicy}=require('../test/helpers'),policy=currentPolicy(),engine=new(service('strategies').StrategyEngine)();
 const f=frames(side,now),q=side==='LONG'?1:-1,regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95,volatility:'NORMAL'};
 // This continuation scenario retains ample initial-stop room even with a
 // confirmed retest pivot; the nearest independent objective remains inside cap.
 const sequence=prices|| (local?[108,102.4,103.55,102.5,104.8]:[108,102.4,104.8]);
 let result,op;
 for(const [i,price]of sequence.entries()){
  const at=now-(sequence.length-1-i)*1000;base.update(f,q>0?price:200-price,at);
  f['5m'].openTime=Math.floor(now/300000)*300000;
  if(local){f['5m'].rsi=q>0?[60,45,49,47,49][i]:100-[60,45,49,47,49][i];f['5m'].roc5=q*[-.1,-2,-.8,-1.1,-.7][i];}
  change(f,at,i);result=engine.detectDetailed('TESTUSDT',regime,f,{...base.market,mode:'PAPER'},policy,at);
  // Objective diagnostics may inspect an unaffordable CANDIDATE; it is not an
  // executable opportunity and never owns alphaPending in the product.
  op=result.opportunities.find(o=>o.strategy==='TREND_PULLBACK')||result.candidates?.find(o=>o.strategy==='TREND_PULLBACK')||op;
 }
 return {engine,f,regime,policy,op,result,now,q};
}
module.exports={bars,frame,frames,setup};
