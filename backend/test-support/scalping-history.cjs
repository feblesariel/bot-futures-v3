// Causal OHLC screening only. No historical depth, observed WS certificates,
// fills or order-path evidence => no executions, PnL, win rate or backtest claim.
const durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
function candle(row){return {openTime:Number(row[0]),open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[5])};}
function causalFrames(data,at){
 const {calculate}=require('../src/services/features'),f={};
 const minutes=data['1m'].filter(c=>c.openTime+60000<=at);
 for(const [tf,duration]of Object.entries(durations)){
  const closed=data[tf].filter(c=>c.openTime+duration<=at).slice(-100),openTime=Math.floor(at/duration)*duration;
  const known=minutes.filter(c=>c.openTime>=openTime),last=known.at(-1);
  const current=last?{openTime,open:known[0].open,high:Math.max(...known.map(c=>c.high)),low:Math.min(...known.map(c=>c.low)),close:last.close,volume:known.reduce((s,c)=>s+c.volume,0)}:null;
  f[tf]={...calculate([...closed,...(current?[current]:[])],{now:at,durationMs:duration}),lastUpdated:at};
  if(tf==='5m')f['5mClosed']={...calculate(closed,{now:at,durationMs:duration}),lastUpdated:at};
 }
 // REST OHLC cannot reconstruct exchange event/receive times. Leave absent.
 f.microCandles=[];f.microQuality={fresh:false,reason:'NO_HISTORICAL_WS_CERTIFICATE'};
 return f;
}
function screen(data,{start,end,stepMs=300000}){
 if(!(end>start)||end-start>86400000||stepMs<60000||data['1m'].length>1500)throw Error('Bounded screening requires <=1 day and <=1500 minute candles.');
 const {mergePolicy}=require('../src/services/policy'),scalp=require('../src/services/scalping'),{classify}=require('../src/services/regime'),Selector=require('../src/services/selector');
 const b=require('../src/services/policy').factoryPolicy(),a=structuredClone(b),c=structuredClone(b);
 // Offline shape comparison only; no executable legacy strategy authority.
 for(const rules of Object.values(a.strategyPolicies)){rules.microMinBodyRatio=0;rules.microMinVolumeRatio=0;}
 for(const rules of Object.values(c.strategyPolicies)){rules.microMinBodyRatio=.4;rules.microMinVolumeRatio=.65;}
 const selector=new Selector(),out=Object.fromEntries(['A_DIRECTION_ONLY_SHAPE','B_LOCAL','C_STRICT_MICRO'].map(k=>[k,{snapshots:0,regimes:{},eligible:{},microShapePass:{}}]));
 for(let at=start+stepMs;at<=end;at+=stepMs){
  const f=causalFrames(data,at),last=data['1m'].filter(r=>r.openTime+60000<=at).at(-1);
  for(const [key,p]of [['A_DIRECTION_ONLY_SHAPE',a],['B_LOCAL',b],['C_STRICT_MICRO',c]]){
   const r=classify(f,p),v=out[key];v.snapshots++;v.regimes[r.name]=(v.regimes[r.name]||0)+1;
   for(const s of selector.select({regime:r,features:f,policy:p}).filter(s=>s.eligible)){
    v.eligible[s.strategy]=(v.eligible[s.strategy]||0)+1;
    if(s.strategy==='BREAKOUT'){
     v.breakoutParticipationWindows??={'.08':0,'.30':0,'.40':0,'.50':0};
     for(const level of Object.keys(v.breakoutParticipationWindows))if(f['5m'].volumePaceNormalized>=Number(level))v.breakoutParticipationWindows[level]++;
    }
    const directions=s.direction?[s.direction]:['LONG','SHORT'];
    // This is a candle-shape screen, NOT a CLOSED certificate or a trigger.
    if(last&&directions.some(d=>(last.close-last.open)*(d==='LONG'?1:-1)>0&&(key==='A_DIRECTION_ONLY_SHAPE'||scalp.microQuality(last,f,p.strategyPolicies[s.strategy],s.strategy).valid)))v.microShapePass[s.strategy]=(v.microShapePass[s.strategy]||0)+1;
   }
  }
 }
 return {kind:'CAUSAL_OHLC_SCREEN_NOT_BACKTEST',start:new Date(start).toISOString(),end:new Date(end).toISOString(),stepMs,variants:out,
  executions:null,pnl:null,limitations:['ELIGIBLE_WINDOWS_ARE_NOT_SETUPS_OR_TRADES','NO_HISTORICAL_DEPTH_OR_SPREAD','NO_EXCHANGE_CLOSED_RECEIVE_TIMES','NO_INTRABAR_SL_TP_SEQUENCE','NO_FILLS_OR_LATENCY_REPLAY','SURVIVORSHIP_NOT_CORRECTED','TWO_DAYS_CANNOT_ESTIMATE_EXPECTANCY']};
}
async function publicKlines(symbol,interval,start,end){
 const https=require('node:https'),url=new URL('https://fapi.binance.com/fapi/v1/klines');
 if(!['BTCUSDT','ETHUSDT','BCHUSDT','SOLUSDT'].includes(symbol)||!['1m',...Object.keys(durations)].includes(interval))throw Error('Bounded public research universe only.');
 for(const [key,value]of Object.entries({symbol,interval,startTime:start,endTime:end-1,limit:1500}))url.searchParams.set(key,String(value));
 return new Promise((resolve,reject)=>{const req=https.get(url,res=>{let body='';res.on('data',chunk=>{body+=chunk;if(body.length>2000000)req.destroy(Error('Response bound exceeded'));});res.on('end',()=>{if(res.statusCode!==200)return reject(Error('PUBLIC_KLINES_HTTP_'+res.statusCode));try{const rows=JSON.parse(body);if(!Array.isArray(rows)||rows.length>1500)throw Error('Invalid public candles');resolve(rows.map(candle));}catch(e){reject(e);}});});req.setTimeout(12000,()=>req.destroy(Error('PUBLIC_KLINES_TIMEOUT')));req.on('error',reject);});
}
async function research(){
 const output=[];
 for(const symbol of ['BTCUSDT','ETHUSDT'])for(const [day,role]of [['2026-10-15','REFERENCE_NO_CALIBRATION'],['2026-10-16','SEPARATE_DAY_NO_OPTIMIZATION']]){
  const start=Date.parse(day+'T00:00:00Z'),end=start+86400000,data={};
  for(const interval of ['1m',...Object.keys(durations)]){data[interval]=await publicKlines(symbol,interval,interval==='1m'?start:start-durations[interval]*120,end);await new Promise(r=>setTimeout(r,250));}
  const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex');
  output.push({symbol,role,inputSha256:hash,...screen(data,{start,end})});
 }
 return output;
}
module.exports={candle,causalFrames,screen,research,publicKlines};
if(require.main===module){require('../test/helpers');research().then(rows=>console.log(JSON.stringify(rows,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});}
