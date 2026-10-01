const {performance}=require('node:perf_hooks');
const Universe=require('./universe');
const Market=require('./market');
const {StrategyEngine}=require('./strategies');
const {mergePolicy}=require('./policy');
const {classify}=require('./regime');
const {scannerRecall,configurationFingerprint}=require('./research-analysis');

// Explicit Research captures only: independent lifecycle, no subscriptions,
// trading, execution, account reads or change to the operating Top N.
class ScannerRecallCollector {
 constructor(binance,{universe=new Universe(binance),market=new Market(binance),clock=Date.now}={}){
  Object.assign(this,{universe,market,clock});this.busy=false;
 }
 async observe(rawPolicy){
  if(this.busy)throw Object.assign(Error('Captura de recall en curso.'),{code:'RESEARCH_BUSY'});
  const scope=configurationFingerprint(rawPolicy);
  if(scope!==this.scope){this.scope=scope;this.engines={'3':new StrategyEngine(),'3.1':new StrategyEngine()};this.panels={'3':{observations:[]},'3.1':{observations:[]}};this.episodes={'3':new Map(),'3.1':new Map()};this.last=0;this.result=null;}
  if(this.result&&this.clock()-this.last<30000)return this.result;
  this.busy=true;
  try {
   const startedAt=this.clock(),top=await this.universe.refresh({...mergePolicy(rawPolicy),topN:50}),policies=Object.fromEntries(['3','3.1'].map(version=>[version,mergePolicy({...rawPolicy,strategyEngineVersion:version})]));
   if(this.last&&startedAt-this.last>300000)for(const engine of Object.values(this.engines))engine.reset();
   const rows={'3':[],'3.1':[]},errors=[];let index=0;
   await Promise.all(Array.from({length:Math.min(4,top.length)},async()=>{
    while(index<top.length){const item=top[index++],before=performance.now();
     try {
      await this.market.hydrate(item.symbol);const f=this.market.features(item.symbol),at=this.clock();
      if(!f)throw Error('Features incompletas o stale.');
      for(const version of ['3','3.1']){
       const engine=this.engines[version],policy=policies[version],regime=classify(f,policy),signals=engine.detect(item.symbol,regime,f,item,policy,at).filter(op=>engine.revalidateOpportunity(op,regime,f,policy,at).valid);
       const prior=this.episodes[version].get(item.symbol)||new Set(),keys=new Set(signals.map(op=>`${op.strategy}:${op.direction}`));
       const relevantSetups=[...keys].filter(key=>!prior.has(key)).length;this.episodes[version].set(item.symbol,keys);
       rows[version].push({symbol:item.symbol,quoteVolume:item.quoteVolume,analysisMs:performance.now()-before,relevantSetups,observedAt:at});
      }
     }catch(error){errors.push({symbol:item.symbol,code:error.code||'PUBLIC_DATA_UNAVAILABLE'});}
    }
   }));
   const timestamp=this.clock(),eligibleCount=this.universe.rows.filter(item=>item.eligible).length;
   for(const version of ['3','3.1']){
    this.panels[version].observations.push({timestamp,startedAt,complete:!errors.length,eligibleCount,rows:rows[version].sort((a,b)=>a.symbol.localeCompare(b.symbol))});
    this.panels[version].observations=this.panels[version].observations.slice(-48);
   }
   this.last=timestamp;
   this.result={method:'SAMPLED_INDEPENDENT_LIFECYCLE_TOP50',startedAt,timestamp,errors,operatingTopN:rawPolicy.topN,versions:Object.fromEntries(['3','3.1'].map(version=>[version,scannerRecall(this.panels[version])])),panels:this.panels,caveats:['Capturas públicas explícitas: no cambia Top N ni crea streams u órdenes.','Recall relativo a Top50 y episodios de señal observados; no equivale a recall intratick o del universo completo.','Los mercados se leen dentro de una ventana de captura, no simultáneamente.','Gaps superiores a 5 minutos reinician lifecycle; adquirir suficientes capturas antes de interpretar ausencia de señales.']};
   return this.result;
  }finally{this.busy=false;}
 }
}
module.exports=ScannerRecallCollector;
