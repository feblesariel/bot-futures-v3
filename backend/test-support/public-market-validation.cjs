// Isolated research harness. Production signal, Risk, final admission, PAPER
// fill/accounting and ExitManager; models live only in memory. Public GET only.
const fs=require('node:fs'),path=require('node:path');
const {publicGet,FRAMES}=require('./public-market-capture.cjs');
function baseline(root){
  if(!root)return;
  const Module=require('node:module'),original=Module._extensions['.js'],services=path.resolve(__dirname,'../src/services');
  Module._extensions['.js']=(m,file)=>{
    const archived=path.join(root,path.basename(file));
    if(path.dirname(file)===services&&fs.existsSync(archived))m._compile(fs.readFileSync(archived,'utf8'),file);else original(m,file);
  };
}
const durations={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
function sampledPoint(r){
  // New captures explicitly record when the combined observation was known.
  // Old files cannot infer that clock; retain their conservative rejection.
  if(!Number.isFinite(r.sampledAt)||r.sampledAt<r.at||r.sampledAt<r.book?.at||r.sampledAt<r.mark?.receivedAt)return r;
  return {...r,priceObservedAt:r.at,at:r.sampledAt};
}
function matches(row,where={}){
  const Op=require('sequelize').Op;
  return Reflect.ownKeys(where).every(key=>{
    const expected=where[key];if(key===Op.or)return expected.some(x=>matches(row,x));if(key===Op.and)return expected.every(x=>matches(row,x));
    const value=row[key];if(Array.isArray(expected))return expected.includes(value);
    if(expected&&typeof expected==='object'&&!(expected instanceof Date))return Reflect.ownKeys(expected).every(k=>
      k===Op.ne?value!==expected[k]:k===Op.in?expected[k].includes(value):k===Op.notIn?!expected[k].includes(value):k===Op.gte?value>=expected[k]:k===Op.lte?value<=expected[k]:k===Op.eq?value===expected[k]:false);
    return value===expected;
  });
}
class Session{
  constructor({execute=false,from=0,metadata={},getDepth=publicGet,onAdmissionCandidate,onDetectedCandidate,capital=300,depthResize=true,continuationStudy=null}={}){
    if(![300,10000].includes(capital))throw Error('RESEARCH_CAPITAL_BOUND');
    this.initialCapital=capital;this.depthResize=depthResize;this.continuationStudy=continuationStudy;this.depthAttempts=new Map();this.depthRequests=0;
    this.onAdmissionCandidate=onAdmissionCandidate;
    this.onDetectedCandidate=onDetectedCandidate;
    const {service,resetModels,row,noNetwork}=require('../test/helpers');
    this.service=service;this.row=row;this.metadata=metadata;this.getDepth=getDepth;this.execute=execute;this.from=from;this.positions=[];this.orders=[];this.fills=[];this.events=[];this.opps=new Map();this.features=new Map();this.frames=new Map();this.meta=new Map();this.micro=new Map();this.now=0;this.last=new Map();this.used=new Set();this.cooldown=new Map();this.peak=300;
    const base=service('policy').factoryPolicy();this.policy=service('policy').mergePolicy({...base,...service('risk-profiles').presets.AGGRESSIVE,riskProfile:'AGGRESSIVE',allocatedCapital:300});
    this.policy=service('policy').mergePolicy({...this.policy,allocatedCapital:capital});this.peak=capital;this.maxDrawdownPct=0;
    this.bot=row({mode:'PAPER',state:'RUNNING',policy:this.policy,revision:1,settlementAsset:'USDT',paperBalance:capital,paperGeneration:1});
    const model=(list,defaults={})=>({findAll:async({where}={})=>list.filter(r=>matches(r,where)),findOne:async({where}={})=>list.find(r=>matches(r,where))||null,
      findByPk:async id=>list.find(r=>r.id===id)||null,count:async({where}={})=>list.filter(r=>matches(r,where)).length,
      create:async values=>{const r=row({id:list.length+1,createdAt:new Date(),...defaults,...values});list.push(r);return r;},
      findOrCreate:async({where,defaults})=>{const found=list.find(r=>matches(r,where));if(found)return[found,false];const r=row({id:list.length+1,...defaults,...where});list.push(r);return[r,true];},
      update:async(values,{where}={})=>{for(const r of list.filter(r=>matches(r,where)))await r.update(values);}});
    const riskRows=[];resetModels({sequelize:{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>this.bot},Position:model(this.positions,{managedByBot:true,partialTaken:false}),Order:model(this.orders),Fill:model(this.fills),Event:model(this.events),RiskState:model(riskRows),Opportunity:{findByPk:async()=>null}});
    this.strategies=new(service('strategies').StrategyEngine)();this.portfolio=new(service('portfolio').PortfolioRiskEngine)();
    const events={add:async(type,message,level,metadata)=>{if(this.events.length<5000)this.events.push({type,message,level,metadata,at:Date.now()});}};
    this.execution=new(service('execution'))(noNetwork,events,{send:async()=>{}},this.portfolio);
    this.exits=new(service('exit'))(this.execution,events,p=>{this.cooldown.set(p.symbol,service('symbol-cooldown').cooldownUntil(p,this.policy));this.strategies.invalidate(p.symbol);},{contractPrice:s=>this.last.get(s)});
    if(continuationStudy){const original=this.exits.localExitReason.bind(this.exits);
      this.exits.localExitReason=(...args)=>original(...args)||continuationStudy(...args)?.reason||null;}
    this.execution.onEntryFilled=p=>this.exits.trackPosition(p,Date.now());
    const market={features:s=>this.features.get(s),fresh:s=>Boolean(this.features.has(s)&&Date.now()-this.features.get(s)['5m'].lastUpdated<60000),timeframeFresh:s=>Boolean(this.features.has(s)&&Date.now()-this.features.get(s)['15m'].lastUpdated<300000),diagnose:s=>({fresh:market.fresh(s)&&market.timeframeFresh(s)}),snapshot:()=>({globalFresh:true}),symbolRevision:new Map(),lock:false};
    this.engine=Object.create(service('engine').prototype);Object.assign(this.engine,{market,features:this.features,universe:new Map(),strategies:this.strategies,execution:this.execution,portfolio:this.portfolio,
      config:async()=>this.bot,financial:async()=>this.financial(),learning:new(service('learning'))(),cachedLearning:{stats:[]},entryAdmissionEpoch:0,stateEpoch:0,entryAdmissions:new Map(),opportunityHandoffs:new Set(),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})})});
    this.execution.entryAdmission=(...args)=>this.engine.prepareEntryAdmission(...args);
    this.counts={points:0,closedObservations:0,errors:[],rejections:{},qualityObservations:{},witnesses:[],strategies:{}};
    for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])this.counts.strategies[strategy]=Object.fromEntries(['setups','detected','certificate','trigger','confirmed','score','economics','risk','depth','entry','closed'].map(k=>[k,new Set()]));
  }
  financial(){
    const initial=this.initialCapital,balance=Number(this.bot.paperBalance),open=this.positions.filter(p=>p.status==='OPEN_PROTECTED'),margin=open.reduce((s,p)=>s+Number(p.margin),0);
    const floating=open.reduce((sum,p)=>sum+(Number(this.last.get(p.symbol)??p.entryPrice)-Number(p.entryPrice))*(p.side==='LONG'?1:-1)*Number(p.remainingQuantity),0),equity=balance+floating;
    this.peak=Math.max(this.peak,equity);const drawdownPct=(this.peak-equity)/this.peak*100;this.maxDrawdownPct=Math.max(this.maxDrawdownPct,drawdownPct);
    return {settlementAsset:'USDT',initialEquity:initial,unrealizedProfit:floating,capital:Math.min(initial,equity),botEquity:equity,accountEquity:equity,accountAvailable:Math.max(0,balance-margin),availableCapital:Math.max(0,Math.min(initial,balance)-margin),cashFreeCapital:Math.max(0,balance-margin),safetyPeakBotEquity:this.peak,drawdownPct,dailyStartBotEquity:initial,weeklyStartBotEquity:initial,dailyPnl:balance-initial,weeklyPnl:balance-initial,dailyLossPct:Math.max(0,initial-balance)/initial*100,weeklyLossPct:Math.max(0,initial-balance)/initial*100};
  }
  add(stage,op){this.counts.strategies[op.strategy][stage].add(op.id);}
  reject(code,op){const key=op?.strategy||'DATA';(this.counts.rejections[key]||={})[code]=(this.counts.rejections[key][code]||0)+1;}
  depthWitness(op,requested,proof,plan){
    const list=this.counts.depthSizingWitnesses ||= [],reason=proof.accepted?(plan?.accepted?'APPROVED':plan?.reason):proof.reason;
    if(list.length>=128||list.some(w=>w.id===op.id&&w.finalReason===reason))return;
    list.push({id:op.id,symbol:op.symbol,strategy:op.strategy,at:proof.at,requestedQuantity:requested.quantity,
      maximumExecutableQuantity:proof.maximumExecutableQuantity??null,visibleDepthNotional:proof.visibleDepthNotional??null,
      depthQuantity:proof.quantity??null,finalQuantity:plan?.accepted?plan.quantity:0,finalReason:reason,
      requestedRiskUsd:requested.sizing?.requestedRiskUsd,effectiveRiskFraction:plan?.sizing?.effectiveRiskFraction??null,
      minimumEffectiveRiskFraction:requested.sizing?.minimumEffectiveRiskFraction});
  }
  initialize(header){this.metadata=header.metadata;for(const symbol of header.symbols){this.frames.set(symbol,structuredClone(header.frames[symbol]));this.meta.set(symbol,Object.fromEntries(FRAMES.map(tf=>[tf,header.at])));this.micro.set(symbol,[]);}}
  context(r){const frames=this.frames.get(r.symbol),times=this.meta.get(r.symbol);if(!frames)return;frames[r.interval]=r.rows;times[r.interval]=r.at;}
  closed(r){const list=this.micro.get(r.symbol)||[];list.push(r.candle);this.micro.set(r.symbol,list.slice(-30));this.counts.closedObservations++;}
  build(r){
    const frames=this.frames.get(r.symbol),meta=this.meta.get(r.symbol),calculate=this.service('features').calculate;
    if(!frames)return null;
    // A REST response may arrive between the price event and its batched file
    // write. Wait for a newer observed price, never attach later context to it.
    if(FRAMES.some(tf=>tf!=='5m'&&meta[tf]>r.at)){this.reject('CONTEXT_RECEIVED_AFTER_PRICE');return null;}
    const bars=frames['5m'].filter(c=>c.openTime!==r.bar.openTime);bars.push(r.bar);bars.sort((a,b)=>a.openTime-b.openTime);frames['5m']=bars.slice(-122);meta['5m']=r.at;
    const f={};for(const tf of FRAMES){const duration=durations[tf],rows=frames[tf].filter(c=>c.openTime<=r.at&&(!['1h','4h'].includes(tf)||c.openTime+duration<=meta[tf]));f[tf]={...calculate(rows,{now:r.at,durationMs:duration}),lastUpdated:tf==='5m'?(r.priceObservedAt??r.at):meta[tf]};}
    f['5mClosed']=calculate(frames['5m'].filter(c=>c.openTime+300000<=r.at),{now:r.at,durationMs:300000});f.microCandles=(this.micro.get(r.symbol)||[]).filter(c=>c.receivedAt<=r.at);f.microQuality={fresh:f.microCandles.length>0&&r.at-f.microCandles.at(-1).receivedAt<=90000};return f;
  }
  async point(r,f=this.build(r)){
    if(!f)return;this.now=r.at;this.counts.points++;this.features.set(r.symbol,f);this.last.set(r.symbol,f['5m'].close);this.financial();
    const metadata=this.metadata[r.symbol]||{},bid=r.book?.bid,ask=r.book?.ask;
    if(!(ask>=bid&&bid>0))return this.reject('PUBLIC_BOOK_UNAVAILABLE');
    // Sampling may write a newer book beside an older kline event. That book
    // was not available at the price's timestamp: do not use it retrospectively.
    if(!Number.isFinite(r.book.at)||r.book.at>r.at||r.at-r.book.at>60000)return this.reject('PUBLIC_BOOK_NOT_CAUSAL_OR_STALE');
    const market={...metadata,eligible:true,settlementAsset:'USDT',spreadPct:(ask-bid)/((ask+bid)/2)*100,observedAt:r.book.at,liquidityProxy:metadata.quoteVolume};this.engine.universe.set(r.symbol,market);
    if(r.at<this.from)return;
    if(this.execute){if(r.mark&&r.mark.receivedAt<=r.at)await this.exits.onMarkPrice(r.symbol,r.mark);await this.exits.onPrice(r.symbol,f['5m'].close,r.at,f,{...market,volatility:f['5m'].atrPct},null);}
    if(this.positions.some(p=>p.symbol===r.symbol&&p.status==='OPEN_PROTECTED')||(this.cooldown.get(r.symbol)||0)>r.at)return;
    const regime=this.service('regime').classify(f,this.policy);
    this.counts.regimeObservations ||= {};const regimeKey=regime.name+':'+regime.volatility;
    this.counts.regimeObservations[regimeKey]=(this.counts.regimeObservations[regimeKey]||0)+1;
    if(regime.relativeRangeException?.eligible)this.counts.relativeRangeExceptionObservations=(this.counts.relativeRangeExceptionObservations||0)+1;
    const result=this.strategies.detectDetailed(r.symbol,regime,f,market,this.policy,r.at);
    for(const o of result.outcomes){
      if(o.status==='DISABLED'){const key=o.strategy+':'+o.reason;this.counts.selectorObservations ||= {};this.counts.selectorObservations[key]=(this.counts.selectorObservations[key]||0)+1;}
      const key=o.strategyState?.candidateId??o.setupTrace?.pullbackStartedAt??(o.entryWindow?f['5mClosed']?.local?.lastCloseAt:null);
      if(key!=null&&this.counts.strategies[o.strategy]?.setups.size<5000)this.counts.strategies[o.strategy].setups.add(r.symbol+':'+key);
    }
    for(const o of result.outcomes){if(o.status==='NO_SETUP'||o.status==='WATCHING'){
      const key=o.strategy+':'+o.reason;(this.counts.qualityObservations[key]||=0);this.counts.qualityObservations[key]++;
      if(this.counts.witnesses.length<128&&!this.counts.witnesses.some(w=>w.symbol===r.symbol&&w.strategy===o.strategy&&w.reason===o.reason)){
        const w=o.entryWindow||o.viabilityEvidence?.entryWindow,candidate=o.strategyState;
        this.counts.witnesses.push({at:r.at,symbol:r.symbol,strategy:o.strategy,reason:o.reason,regime:regime.name,price:f['5m'].close,atr5m:f['5m'].atr,rsi:f['5m'].rsi,
          ...(w?{window:{status:w.status,nonempty:w.nonempty,grossR:w.grossR,netR:w.netR,netGainLossRatio:w.netGainLossRatio,minimumNetGainLossRatio:w.minimumNetGainLossRatio,estimatedNetGainPerUnit:w.estimatedNetGainPerUnit,estimatedNetLossPerUnit:w.estimatedNetLossPerUnit,violations:w.violations,lower:w.lower,upper:w.upper}}:{}),
          ...(candidate?{candidate:{status:candidate.status,rangePosition:candidate.rangePosition,enteredAt:candidate.enteredAt,expiresAt:candidate.expiresAt}}:{})});
      }
    }}
    for(const op of [...result.detected,...result.opportunities]){
      const setupKey=op.meanReversionEvidence?.candidateId??op.setupTrace?.pullbackStartedAt??op.breakoutEvidence?.rangeKnownAt??op.timestamp;
      this.counts.strategies[op.strategy].setups.add(op.symbol+':'+setupKey);
      this.add('detected',op);if(op.microEntry?.candle)this.add('certificate',op);if(op.microEntry?.triggerCrossAt)this.add('trigger',op);
      if(!this.opps.has(op.id)&&this.opps.size<5000){
        this.opps.set(op.id,{id:op.id,symbol:op.symbol,strategy:op.strategy,side:op.direction,detectedAt:op.timestamp,entry:op.entryReference,stop:op.stopPrice,target:op.referenceTarget});
        if(this.onDetectedCandidate)this.onDetectedCandidate({at:r.at,op:structuredClone(op)});
      }
    }
    for(const raw of result.opportunities){
      // Match Engine.decide's proposal copy: final admission must not mutate
      // alphaPending.raw into EXECUTABLE and erase its CONFIRMED ownership.
      if(this.used.has(raw.id))continue;this.add('confirmed',raw);const proposal=structuredClone(raw),validation=this.engine.validateOpportunity(proposal,this.policy,'PAPER');
      if(!validation.valid){this.reject(validation.reason,raw);continue;}
      const op=validation.opportunity||proposal;Object.assign(op,this.service('scoring').score(op));const fact=this.opps.get(raw.id);if(fact)Object.assign(fact,{score:op.score,certificateAt:op.microEntry.candle.closeTime,triggerAt:op.microEntry.triggerCrossAt});
      if(op.score<this.policy.strategyPolicies[op.strategy].minScore){this.reject('SCORE',op);continue;}this.add('score',op);
      const exchange={filters:metadata.filters||[],tick:(metadata.filters||[]).find(x=>x.filterType==='PRICE_FILTER')?.tickSize,step:(metadata.filters||[]).find(x=>x.filterType==='LOT_SIZE')?.stepSize,mode:'PAPER'};
      const protection=this.service('live-orders').entryProtection(op,exchange);Object.assign(op,{stopPrice:protection.stopPrice,referenceTarget:protection.targetPrice,targetCandidates:[protection.targetPrice]});
      const economics=this.service('live-fees').economicViability(op,this.policy,{mode:'PAPER',now:r.at});if(fact)Object.assign(fact,{netR:economics.evidence.expectedNetTargetR,netGainLossRatio:economics.evidence.netOutcomes?.netGainLossRatio,stopNetR:economics.evidence.exitPlan?.stopScenarioNetR});
      if(!economics.accepted){this.reject(economics.reason,op);continue;}this.add('economics',op);
      const positions=this.positions.filter(p=>p.status==='OPEN_PROTECTED'),financial=await this.portfolio.state('PAPER',this.policy,this.financial(),positions);
      let plan=this.portfolio.plan(op,this.policy,financial,positions,this.features,exchange,r.at);if(plan.accepted)plan=this.portfolio.prepareAdmissionPlan(op,plan,this.policy,financial,positions,this.features,exchange);
      if(!plan.accepted){this.reject(plan.reason,op);continue;}this.add('risk',op);
      // Optional offline observer. No order, database write or admission bypass.
      if(this.onAdmissionCandidate)this.onAdmissionCandidate({at:r.at,op:structuredClone(op),plan:structuredClone(plan),economics:structuredClone(economics.evidence)});
      if(!this.execute){this.reject('HISTORICAL_DEPTH_AND_TRANSPORT_UNKNOWN',op);continue;}
      if((this.depthAttempts.get(op.id)||0)>r.at)continue;
      if(this.depthRequests>=128){this.reject('RESEARCH_DEPTH_REQUEST_BOUND',op);continue;}
      if(this.depthAttempts.size>=5000)throw Error('RESEARCH_ATTEMPT_BOUND');
      this.depthAttempts.set(op.id,r.at+3000);this.depthRequests++;
      const book=await this.getDepth('depth',{symbol:op.symbol,limit:'20'});op.executionLiquidity=this.service('binance').assessDepth(book,{direction:op.direction,quantity:plan.quantity,referencePrice:op.entryReference,maxSpreadPct:this.policy.maxSpreadPct,staleMs:60000,now:Date.now(),allowResize:this.depthResize});
      if(!op.executionLiquidity.accepted){this.depthWitness(op,plan,op.executionLiquidity);this.reject(op.executionLiquidity.reason,op);continue;}this.add('depth',op);
      const beforeDepth=plan;
      plan=this.portfolio.plan(op,this.policy,financial,positions,this.features,exchange,r.at);
      if(plan.accepted)plan=this.portfolio.prepareAdmissionPlan(op,plan,this.policy,financial,positions,this.features,exchange);
      this.depthWitness(op,beforeDepth,op.executionLiquidity,plan);
      if(!plan.accepted){this.reject(plan.reason,op);continue;}
      this.engine.opportunityHandoffs.add(op.id);this.engine.entryAdmissions.set(op.id,{op,policy:this.policy,exchange,plan,riskContext:{portfolio:financial,positions,featureMap:this.features},epoch:0,stateEpoch:0,revision:1,symbolRevision:0});
      try{const position=await this.execution.open(op,plan,this.policy,'PAPER',exchange,{portfolio:financial,positions,featureMap:this.features,exchange});this.used.add(raw.id);this.add('entry',op);if(fact)Object.assign(fact,{entryAt:Date.parse(position.thesis.entryFilledAt),fill:position.entryPrice,quantity:position.quantity,margin:position.margin,leverage:position.leverage,initialRisk:position.initialRiskUsd});console.log(JSON.stringify({event:'ISOLATED_PAPER_ENTRY',symbol:op.symbol,strategy:op.strategy,side:op.direction,at:position.thesis.entryFilledAt,netR:position.thesis.economicViability.expectedNetTargetR}));}
      catch(e){if(e.postNotSent||e.code?.startsWith('REJECTED'))this.reject(e.admissionReason||e.code,op);else throw e;}
      finally{this.engine.opportunityHandoffs.delete(op.id);this.engine.entryAdmissions.delete(op.id);}
    }
  }
  summary(){for(const p of this.positions.filter(p=>p.status==='CLOSED')){const op=p.thesis.opportunity;this.add('closed',op);const f=this.opps.get(op.id);if(f)Object.assign(f,{closedAt:p.closedAt,netPnl:p.netPnl,fees:p.fees,funding:p.funding,reason:p.closeReason,mfeR:p.exitState?.excursion?.maxMfeR,maeR:p.exitState?.excursion?.maxMaeR});}
    const financial=this.financial(),closed=this.positions.filter(p=>p.status==='CLOSED');
    return {...this.counts,strategies:Object.fromEntries(Object.entries(this.counts.strategies).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,ids])=>[s,ids.size]))])),trades:[...this.opps.values()].filter(f=>f.entryAt),positionsOpen:this.positions.filter(p=>p.status==='OPEN_PROTECTED').length,capital:this.bot.paperBalance,initialCapital:this.initialCapital,depthRequests:this.depthRequests,maxDrawdownPct:this.maxDrawdownPct,closedNetPnl:closed.reduce((s,p)=>s+Number(p.netPnl),0),floatingGrossPnl:financial.unrealizedProfit,commissions:this.positions.reduce((s,p)=>s+Number(p.fees||0),0),funding:this.positions.reduce((s,p)=>s+Number(p.funding||0),0),accountingDelta:Number(this.bot.paperBalance)-this.initialCapital-this.positions.reduce((s,p)=>s+Number(p.netPnl||0),0),contract:this.policy.algorithmContract.operatingStrategyContract,mode:'ISOLATED_MEMORY_PAPER',financialDB:'NONE',binanceOrders:0};}
}
async function follow(file,{baselineRoot,output,from=Date.now(),session:existingSession,...options}={}){
  baseline(baselineRoot);const session=existingSession||new Session({execute:true,from,...options});let offset=0,buffer='',ended=false,lastReport=Date.now();console.log(JSON.stringify({event:'PROSPECTIVE_STARTED',from:new Date(from).toISOString(),contract:session.policy.algorithmContract.operatingStrategyContract,file}));
  while(!ended){const stat=fs.statSync(file);if(stat.size>offset){const fd=fs.openSync(file,'r'),bytes=Buffer.alloc(stat.size-offset);fs.readSync(fd,bytes,0,bytes.length,offset);fs.closeSync(fd);offset=stat.size;buffer+=bytes.toString();const lines=buffer.split('\n');buffer=lines.pop();for(const line of lines){const r=JSON.parse(line);if(r.kind==='header')session.initialize(r);if(r.kind==='context')session.context(r);if(r.kind==='closed1m')session.closed(r);if(r.kind==='gap')session.strategies.suspend(null,r.at);if(r.kind==='price'&&r.at>=from)await session.point(sampledPoint(r));if(r.kind==='end'){ended=true;break;}}}
    if(Date.now()-lastReport>60000){const s=session.summary();console.log(JSON.stringify({event:'PROSPECTIVE_PROGRESS',at:new Date().toISOString(),points:s.points,stages:s.strategies}));lastReport=Date.now();if(output)fs.writeFileSync(output,JSON.stringify({from,through:Date.now(),...s}));}if(!ended)await new Promise(resolve=>setTimeout(resolve,250));}
  const result={from,through:Date.now(),durationSeconds:(Date.now()-from)/1000,...session.summary()};if(output)fs.writeFileSync(output,JSON.stringify(result));return result;
}
async function replay(file,{onAdmissionCandidate,...options}={}){
  const source=JSON.parse(fs.readFileSync(file)),RealDate=Date;let at=source.start;
  global.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[at]));}static now(){return at;}};
  try{const session=new Session({onAdmissionCandidate,...options}),{calculate}=session.service('features');session.metadata[source.symbol]={quoteVolume:5e7,filters:[{filterType:'PRICE_FILTER',tickSize:'0.00000001'},{filterType:'LOT_SIZE',stepSize:'0.000001',minQty:'0.000001',maxQty:'100000000'},{filterType:'MIN_NOTIONAL',notional:'5'}]};
    const minutes=[];for(const bar of source.data['1m']){at=bar.openTime+61000;minutes.push(bar);const f={};for(const [tf,duration]of Object.entries(durations)){const closed=source.data[tf].filter(c=>c.openTime+duration<=at).slice(-120),start=Math.floor(at/duration)*duration,partial=minutes.filter(c=>c.openTime>=start),last=partial.at(-1);const current=last&&!['1h','4h'].includes(tf)?{openTime:start,open:partial[0].open,high:Math.max(...partial.map(c=>c.high)),low:Math.min(...partial.map(c=>c.low)),close:last.close,volume:partial.reduce((s,c)=>s+c.volume,0)}:null;f[tf]={...calculate([...closed,...(current?[current]:[])],{now:at,durationMs:duration}),lastUpdated:at};if(tf==='5m')f['5mClosed']=calculate(closed,{now:at,durationMs:duration});}
      const candles=minutes.slice(-10).map(c=>({...c,closeTime:c.openTime+60000,eventTime:c.openTime+61000,receivedAt:c.openTime+61000,closed:true,source:'MODELED_OHLC_AVAILABILITY_NOT_WS_CERTIFICATE'}));f.microCandles=candles;f.microQuality={fresh:true};const close=bar.close;
      await session.point({symbol:source.symbol,at,bar,book:{bid:close*.9999,ask:close*1.0001,at}},f);
    }
    return {kind:'CAUSAL_BAR_MODEL_NOT_EXECUTION_BACKTEST',symbol:source.symbol,day:source.day,...session.summary(),executions:null,pnl:null,assumptions:['MODELED_1S_CLOSE_AVAILABILITY_NOT_WS','ONLY_SUBSEQUENT_MINUTE_PRICE_CAN_CROSS','SPREAD_0.02_PERCENT_AND_VOLUME_50M_SCENARIO_NOT_OBSERVED','NO_HISTORICAL_DEPTH_FILTERS_OR_FILLS','MACRO_CLOSED_ONLY','NO_INTRABAR_SEQUENCE_OR_RETURN_ESTIMATE']};
  }finally{global.Date=RealDate;}
}
module.exports={Session,baseline,matches,follow,replay,sampledPoint};
if(require.main===module){const [mode,input,output,baselineRoot,fromArg,capitalArg]=process.argv.slice(2);baseline(baselineRoot==='current'?null:baselineRoot);
  const options={capital:capitalArg?Number(capitalArg):300};
  const job=mode==='follow'?follow(input,{output,...options,...(fromArg?{from:Date.parse(fromArg)}:{})}):mode==='replay'?replay(input,options):Promise.reject(Error('Use follow or replay'));
  job.then(result=>{if(mode==='replay'&&output)fs.writeFileSync(output,JSON.stringify(result));console.log(JSON.stringify(result));}).catch(e=>{console.error(e.stack);process.exitCode=1;});}
