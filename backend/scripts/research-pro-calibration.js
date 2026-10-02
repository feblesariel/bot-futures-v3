// Offline Research only. Public GET requests and writes to the explicitly
// supplied temporary directory; no model writes, engine actions or orders.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto'),{inflateRawSync}=require('node:zlib');
if(require.main===module)require('../src/services/research-policy-cache').enable();
const calibration=require('../src/services/research-pro-calibration');
const {configurationFingerprint}=require('../src/services/research-analysis');
const {metrics}=require('../src/services/research');
const {DAY}=calibration;
const SYMBOLS=['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','AAVEUSDT','ZECUSDT'];
const FROM=Date.UTC(2025,8,1),TO=Date.UTC(2026,8,1),WARM_FROM=FROM-10*DAY;
async function get(url,binary=false){for(let attempt=0;attempt<3;attempt++){const response=await fetch(url,{signal:AbortSignal.timeout(60000)});if(response.ok)return binary?Buffer.from(await response.arrayBuffer()):response.text();if(response.status===404)throw Error(`Archive unavailable: ${url}`);}throw Error(`Public GET failed: ${url}`);}
function csvFromZip(zip){
  let end=zip.length-22;while(end>=Math.max(0,zip.length-65557)&&zip.readUInt32LE(end)!==0x06054b50)end--;
  if(end<0)throw Error('Invalid ZIP');let cursor=zip.readUInt32LE(end+16),count=zip.readUInt16LE(end+10);
  for(let i=0;i<count;i++){if(zip.readUInt32LE(cursor)!==0x02014b50)throw Error('Invalid ZIP directory');const method=zip.readUInt16LE(cursor+10),size=zip.readUInt32LE(cursor+20),nameSize=zip.readUInt16LE(cursor+28),extra=zip.readUInt16LE(cursor+30),comment=zip.readUInt16LE(cursor+32),offset=zip.readUInt32LE(cursor+42),name=zip.subarray(cursor+46,cursor+46+nameSize).toString();if(name.endsWith('.csv')){const start=offset+30+zip.readUInt16LE(offset+26)+zip.readUInt16LE(offset+28),compressed=zip.subarray(start,start+size);return (method===8?inflateRawSync(compressed):method===0?compressed:(()=>{throw Error('Unsupported ZIP compression');})()).toString('utf8');}cursor+=46+nameSize+extra+comment;}
  throw Error('CSV absent from archive');
}
function archiveMonths(){const months=[];for(let cursor=new Date(WARM_FROM);cursor.getTime()<TO;cursor=new Date(Date.UTC(cursor.getUTCFullYear(),cursor.getUTCMonth()+1,1)))months.push(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth()+1).padStart(2,'0')}`);return months;}
async function prepare(directory){
  const info=JSON.parse(await get('https://fapi.binance.com/fapi/v1/exchangeInfo')),manifest=path.join(directory,'archives.json'),archives=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest)):[];
  for(const symbol of SYMBOLS){
    const target=path.join(directory,`${symbol}.bin`),contextFile=path.join(directory,`${symbol}-context.json`);
    if(fs.existsSync(target)&&fs.existsSync(contextFile)){const context=JSON.parse(fs.readFileSync(contextFile));if(createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==context.sha256)throw Error('Cached dataset checksum mismatch');continue;}
    const all=[];
    for(const month of archiveMonths()){
      const name=`${symbol}-1m-${month}.zip`,url=`https://data.binance.vision/data/futures/um/monthly/klines/${symbol}/1m/${name}`;
      const [zip,checksum]=await Promise.all([get(url,true),get(url+'.CHECKSUM')]),hash=createHash('sha256').update(zip).digest('hex');if(hash!==checksum.trim().split(/\s+/)[0])throw Error('Archive checksum mismatch');
      const old=archives.findIndex(x=>x.symbol===symbol&&x.month===month);if(old>=0)archives.splice(old,1);archives.push({symbol,month,sha256:hash,bytes:zip.length});
      for(const line of csvFromZip(zip).split('\n')){const v=line.split(',');let time=Number(v[0]);if(time>1e14)time/=1000;if(time>=WARM_FROM&&time<TO){const values=[time,...v.slice(1,6).map(Number)];if(!values.every(Number.isFinite)||time%60000!==0||values[4]<=0||values[2]<values[3]||values[5]<0)throw Error('Invalid historical bar');all.push(values);}}
    }
    all.sort((a,b)=>a[0]-b[0]);const gaps=[];for(let i=1;i<all.length;i++)if(all[i][0]-all[i-1][0]!==60000)gaps.push({at:all[i][0],difference:all[i][0]-all[i-1][0]});
    if(all[0]?.[0]!==WARM_FROM||all.at(-1)?.[0]!==TO-60000||gaps.length)throw Error(`Incomplete 1m history for ${symbol}: ${gaps.length} gaps`);
    const buffer=Buffer.allocUnsafe(all.length*48);all.forEach((values,i)=>values.forEach((value,k)=>buffer.writeDoubleLE(value,i*48+k*8)));fs.writeFileSync(target,buffer);
    const funding=[];let cursor=WARM_FROM;while(cursor<TO){const batch=JSON.parse(await get(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symbol}&startTime=${cursor}&endTime=${TO-1}&limit=1000`));if(!Array.isArray(batch))throw Error('Invalid funding response');if(!batch.length)break;funding.push(...batch.map(x=>({fundingTime:Number(x.fundingTime),fundingRate:Number(x.fundingRate)})));const next=Math.max(...batch.map(x=>Number(x.fundingTime)))+1;if(next<=cursor)throw Error('Funding pagination failed');cursor=next;}
    const filters=info.symbols.find(x=>x.symbol===symbol)?.filters;if(!filters)throw Error('Exchange filters absent');
    fs.writeFileSync(path.join(directory,`${symbol}-context.json`),JSON.stringify({funding,market:{settlementAsset:'USDT',quoteVolume:1e9,topBookNotional:1e5,trades:1e5,liquidityProxy:1e9,spreadPct:.02,funding:0,filters},rows:all.length,sha256:createHash('sha256').update(buffer).digest('hex'),gaps}));
    console.log(JSON.stringify({event:'DATASET_READY',symbol,bars:all.length,funding:funding.length}));
  }
  fs.writeFileSync(path.join(directory,'archives.json'),JSON.stringify(archives));
}
function load(directory,from,to){return SYMBOLS.map(symbol=>{
  const buffer=fs.readFileSync(path.join(directory,`${symbol}.bin`)),rows=[],context=JSON.parse(fs.readFileSync(path.join(directory,`${symbol}-context.json`)));
  if(buffer.length!==context.rows*48||createHash('sha256').update(buffer).digest('hex')!==context.sha256)throw Error('Dataset hash changed');
  for(let i=0;i<buffer.length;i+=48){const openTime=buffer.readDoubleLE(i);if(openTime<from||openTime>=to)continue;rows.push({openTime,open:buffer.readDoubleLE(i+8),high:buffer.readDoubleLE(i+16),low:buffer.readDoubleLE(i+24),close:buffer.readDoubleLE(i+32),volume:buffer.readDoubleLE(i+40)});}
  return {symbol,rows,funding:context.funding,market:context.market};
});}
async function main(){
  const directory=path.resolve(process.argv[2]||''),command=process.argv[3]||'prepare';
  if(!directory.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(directory).startsWith('v3-pro-calibration-'))throw Error('Use a dedicated v3-pro-calibration-* temporary directory');
  fs.mkdirSync(directory,{recursive:true});
  if(command==='prepare')return prepare(directory);
  const baseline=JSON.parse(fs.readFileSync(path.join(directory,'baseline.json'))),plan=calibration.windows(FROM,TO),fingerprint=configurationFingerprint(baseline);
  if(command==='benchmark'){
    const data=load(directory,FROM-10*DAY,FROM+DAY),started=Date.now(),result=calibration.runBatch(data,baseline,[{name:'BASELINE'}],FROM);console.log(JSON.stringify({event:'BENCHMARK',elapsedMs:Date.now()-started,result}));return;
  }
  if(command==='window'){
    const index=Number(process.argv[4]),window=plan.windows[index];if(!window)throw Error('Unknown window');
    console.log(JSON.stringify({event:'TRAIN_START',index,fingerprint,window}));
    const savedTrain=path.join(directory,`train-${index}.json`);
    const train=fs.existsSync(savedTrain)?JSON.parse(fs.readFileSync(savedTrain)):calibration.runBatch(load(directory,window.trainFrom-10*DAY,window.trainTo),baseline,[{name:'BASELINE'}],window.trainFrom,x=>console.log(JSON.stringify({event:'TRAIN_PROGRESS',index,...x})))[0];
    if(train.configurationFingerprint!==fingerprint)throw Error('Saved training configuration does not match baseline');
    const trainingQualities=train.regimeQuality; // exact samples collected below by a train-only score observer
    // Quantiles already summarize all first scored train signals, without OOS.
    const mapping=trainingQualities.count>=50&&trainingQualities.p90>trainingQualities.p25?{method:'TRAIN_QUANTILE_LINEAR',points:[[0,0],[trainingQualities.p25,50],[trainingQualities.median,65],[trainingQualities.p75,80],[trainingQualities.p90,90],[100,100]],sample:trainingQualities.count}:null;
    fs.writeFileSync(path.join(directory,`train-${index}.json`),JSON.stringify(train));
    const result=calibration.runBatch(load(directory,window.testFrom-10*DAY,window.testTo),baseline,calibration.variants(mapping),window.testFrom,x=>console.log(JSON.stringify({event:'OOS_PROGRESS',index,...x})));
    fs.writeFileSync(path.join(directory,`oos-${index}.json`),JSON.stringify({fingerprint,window,mapping,result}));console.log(JSON.stringify({event:'OOS_COMPLETE',index,rows:result.map(x=>({name:x.name,...x.metrics,signals:x.signals}))}));return;
  }
  if(command==='summary'){
    const runs=plan.windows.map((_,i)=>JSON.parse(fs.readFileSync(path.join(directory,`oos-${i}.json`)))),names=[...new Set(runs.flatMap(x=>x.result.map(r=>r.name)))];
    const aggregate=names.map(name=>{const rows=runs.map(x=>x.result.find(r=>r.name===name)).filter(Boolean),trades=rows.flatMap(r=>r.trades),m=metrics(trades,baseline.allocatedCapital);return {name,...m,windowMetrics:rows.map(r=>r.metrics),scores:rows.map(r=>r.firstScore),signals:rows.reduce((s,r)=>s+r.signals,0),confirmed:rows.reduce((s,r)=>s+r.confirmed,0),losses:rows.reduce((s,r)=>s+r.losses,0),warnings:[...new Set(rows.flatMap(r=>r.warnings))]};});
    fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify({fingerprint,plan,aggregate}));console.log(JSON.stringify({fingerprint,plan,aggregate}));return;
  }
  if(command==='final'){
    const names=JSON.parse(process.argv[4]||'[]'),multiplier=Number(process.argv[5]||1),holdout=process.argv[6]==='holdout';
    const rows=[];for(let i=0;i<(holdout?1:plan.windows.length);i++){
      const source=JSON.parse(fs.readFileSync(path.join(directory,`oos-${holdout?2:i}.json`))),candidates=source.result.filter(r=>names.includes(r.name)).map(r=>r.parameters),window=holdout?{testFrom:plan.holdout.from,testTo:plan.holdout.to}:source.window;
      const result=calibration.runBatch(load(directory,window.testFrom-10*DAY,window.testTo),{...baseline,paperFeePct:baseline.paperFeePct*multiplier,researchCostMultiplier:multiplier},candidates,window.testFrom,x=>console.log(JSON.stringify({event:'FINAL_PROGRESS',multiplier,holdout,index:i,...x})));
      rows.push({window,result});
    }fs.writeFileSync(path.join(directory,`final-${holdout?'holdout':'oos'}-${multiplier}.json`),JSON.stringify(rows));console.log(JSON.stringify({event:'FINAL_COMPLETE',multiplier,holdout,rows:rows.map(x=>x.result.map(r=>({name:r.name,...r.metrics})))}));return;
  }
  if(command==='stress'){
    const names=JSON.parse(process.argv[4]||'[]'),holdout=process.argv[5]==='holdout',rows=[];
    for(let i=0;i<(holdout?1:plan.windows.length);i++){
      const source=JSON.parse(fs.readFileSync(path.join(directory,`oos-${holdout?2:i}.json`))),window=holdout?{testFrom:plan.holdout.from,testTo:plan.holdout.to}:source.window;
      const candidates=source.result.filter(r=>names.includes(r.name)).flatMap(r=>[1,1.5,2].map(costMultiplier=>({...r.parameters,name:`${r.name}@${costMultiplier}`,variantName:r.name,costMultiplier})));
      if(!candidates.length)throw Error('No selected diagnostic candidates');
      const result=calibration.runBatch(load(directory,window.testFrom-10*DAY,window.testTo),baseline,candidates,window.testFrom,x=>console.log(JSON.stringify({event:'STRESS_PROGRESS',holdout,index:i,...x})));
      rows.push({window,result});
      fs.writeFileSync(path.join(directory,`stress-${holdout?'holdout':'oos'}.json`),JSON.stringify(rows));
      console.log(JSON.stringify({event:'STRESS_WINDOW_COMPLETE',holdout,index:i,rows:result.map(r=>({name:r.name,...r.metrics}))}));
    }
    return;
  }
  throw Error('Unknown command');
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={csvFromZip,archiveMonths,load,FROM,TO,SYMBOLS};
