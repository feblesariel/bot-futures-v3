// Actual domain services; only persistence, market observations and Telegram
// transport are simulated. Importing helpers forbids the productive DB/config.
const {service,currentPolicy,resetModels,row,noNetwork}=require('../test/helpers');
const assert=require('node:assert/strict'),{Op}=require('sequelize');
function matches(value,where){
  if(where?.attribute?.path)return matches(where.attribute.path.split('.').reduce((v,k)=>v?.[k],value),where.logic);
  if(Array.isArray(where))return where.includes(value);
  if(where==null||typeof where!=='object')return value===where;
  if(where instanceof Date)return new Date(value).getTime()===where.getTime();
  return Reflect.ownKeys(where).every(k=>k===Op.and?(Array.isArray(where[k])?where[k]:[where[k]]).every(w=>matches(value,w)):
    k===Op.or?where[k].some(w=>matches(value,w)):k===Op.in?where[k].includes(value):k===Op.ne?value!==where[k]:
    k===Op.gt?value>where[k]:k===Op.gte?value>=where[k]:k===Op.lte?value<=where[k]:matches(value?.[k],where[k]));
}
async function runPaperFlow({strategy='TREND_PULLBACK',side='LONG',datetimeRoundTrip=false,decisionFlow=false,localRecovery=false,earlyLocal=false,continuation=false,timedExit=false}={}){
  if(earlyLocal)localRecovery=true;
  if(localRecovery)assert.equal(strategy,'TREND_PULLBACK');
  if(continuation)assert.equal(strategy,'TREND_PULLBACK');
  let now=Date.now();
  // Give the isolated intrabar scenario distinct source timestamps even when
  // the test happens to start in the first milliseconds of a new 5m candle.
  if(localRecovery&&now%300000<4){await new Promise(resolve=>setTimeout(resolve,4));now=Date.now();}
  const policy=service('policy').factoryPolicy('PAPER'),symbol='TESTUSDT',base=now-150000,localStart=Math.max(base,Math.floor(now/300000)*300000);
  const positions=[],orders=[],fills=[],records=[],sent=[],decisions=[],opportunities=require('./datetime-opportunities').datetimeOpportunities();
  const bot=require('../test/helpers').currentConfiguration({mode:'PAPER',state:'RUNNING',revision:1,settlementAsset:'USDT',paperGeneration:1,paperAccountStartedAt:new Date(base),paperInitialEquity:10000,paperBalance:10000,policy});
  const select=(list,{where,order,limit}={})=>list.filter(r=>!where||matches(r,where)).sort((a,b)=>(a.id-b.id)*(order?.[0]?.[1]==='DESC'?-1:1)).slice(0,limit??list.length);
  const table=list=>({findOne:async q=>select(list,q)[0]||null,findAll:async q=>select(list,q),findByPk:async id=>list.find(r=>r.id===Number(id)),
    findOrCreate:async q=>{const old=select(list,q)[0];return old?[old,false]:[await table(list).create({...q.defaults,...q.where}),true];},
    count:async q=>select(list,q).length,max:async(_k,q)=>Math.max(0,...select(list,q).map(r=>r.id))||null,
    create:async values=>{const r=row({id:list.length+1,createdAt:new Date(),updatedAt:new Date(),...values});list.push(r);return r;},
    update:async(values,q)=>{for(const r of select(list,q))await r.update(values);}});
  resetModels({sequelize:{transaction:async(options,work)=>(work||options)({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
    Position:{...table(positions),create:async values=>table(positions).create({managedByBot:true,partialTaken:false,grossPnl:0,...values})},Order:table(orders),Fill:table(fills),Event:table(records),FinancialAccount:{findOne:async()=>row({id:1})},
    TelegramConfiguration:{findOne:async()=>({enabled:true,notificationPreferences:{}})},
    ...(datetimeRoundTrip?{Opportunity:opportunities.model,Decision:table(decisions)}:{})});
  const events=new(service('events'))(),telegram={send:async text=>{sent.push(text);return {ok:true,httpStatus:200,messageId:sent.length};}};
  const strategies=new(service('strategies').StrategyEngine)(),fixture=require('./causal-fixture'),f=continuation?require('./continuation-fixture').frames(side,now):fixture.frames(side,base);
  const marketRow={symbol,mode:'PAPER',eligible:true,settlementAsset:'USDT',quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0};
  const scanner=new(service('scanner'))(),chosen=service('scanner-scope').select([{...marketRow,watchPriorityScore:90}],scanner,new Map(),{...policy,activeScope:'TOP_N',watchN:100},now);
  assert.equal(chosen[0].symbol,symbol);
  let op;
  if(strategy==='MEAN_REVERSION'){
    for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
    for(const x of Object.values(f))x.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:base-60000,compression:.5};
  }
  if(earlyLocal){f['5m'].ema20=side==='LONG'?104:96;f['5m'].ema50=100;}
  const observations=earlyLocal?[[108,0,60,1],[102.4,30000,40,-1],[103.6,60000,45,-.6],[103,90000,43,-.8],[103.65,150000,46,-.4]]:localRecovery?[[108,0,60,-.1],[102.4,30000,45,-2],[103.55,60000,49,-.8],[continuation?102.5:102.95,90000,47,-1.1],[continuation?104.8:103.57,150000,49,-.7]]:strategy==='TREND_PULLBACK'?[[108,0],[102.4,30000],[102.6,60000],[continuation?104.8:103.6,150000]]:
    strategy==='MEAN_REVERSION'?[[97,0,35],[97,30000,24],[97,60000,20],[97,150000,30]]:[[104.5,150000]];
  for(const [index,[rawPrice,ms,rsi,roc]]of observations.entries()){
    const observedAt=localRecovery?localStart+Math.floor((now-localStart)*index/(observations.length-1)):base+ms;
    if(localRecovery)f['5m'].openTime=Math.floor(now/300000)*300000;
    f['5m'].close=side==='LONG'?rawPrice:200-rawPrice;f['5m'].elapsedFraction=.5;
    if(rsi!=null)f['5m'].rsi=side==='LONG'?rsi:100-rsi;
    if(roc!=null)f['5m'].roc5=side==='LONG'?roc:-roc;
    for(const tf of ['5m','15m','1h','4h','5mClosed']){f[tf].lastUpdated=observedAt;f[tf].observedAt=observedAt;}
    op=strategies.detect(symbol,service('regime').classify(f,policy),f,marketRow,policy,observedAt).find(o=>o.strategy===strategy)||op;
  }
  assert.ok(op,'real detector must confirm the observed pullback');
  if(continuation)assert.equal(op.targetSelection.basis,service('pullback-objective').CONTINUATION);
  if(localRecovery){assert.equal(op.setupEvidence.confirmationPath,'LOCAL_RETEST_RECLAIM');assert.ok((side==='LONG'?1:-1)*f['5m'].roc5<0);}
  if(earlyLocal){const sign=side==='LONG'?1:-1;assert.ok(sign*(f['5m'].close-f['5m'].ema20)<0);assert.ok(sign*(f['5m'].rsi-50)<0);}
  const exchange={mode:'PAPER',tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'}],brackets:[{notionalFloor:0,notionalCap:1e7,initialLeverage:5,maintMarginRatio:.005}]};
  op=service('scoring').score(op,{policy,mode:'PAPER',economicContext:{quantity:10,exchange,now}});assert.ok(op.score>=70);
  const financial={mode:'PAPER',state:'NORMAL',capital:10000,botEquity:10000,accountEquity:10000,riskBasis:10000,freeCapital:10000,availableRisk:150,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},usedMargin:0,multiplier:1};
  const portfolio=new(service('portfolio').PortfolioRiskEngine)();portfolio.state=async()=>financial;
  const plan=portfolio.plan(op,policy,financial,[],new Map([[symbol,f]]),exchange);assert.equal(plan.accepted,true,plan.reason);
  op.executionLiquidity={accepted:true,at:Date.now(),expectedPrice:op.entryReference,worstPrice:op.entryReference,maxSlippagePct:1,quantity:plan.quantity,source:'ISOLATED_DEPTH'};
  const execution=new(service('execution'))(noNetwork,events,telegram,portfolio),engine=Object.create(service('engine').prototype);
  Object.assign(engine,{events,execution,portfolio,strategies,binance:{filters:new Map()},features:new Map([[symbol,f]]),universe:new Map([[symbol,marketRow]]),config:async()=>bot,financial:async()=>financial,
    market:{books:new Map(),symbolRevision:new Map(),fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>f,snapshot:()=>({globalFresh:true,watched:[symbol]})},
    learning:new(service('learning'))(),cachedLearning:{stats:[]},liveAccount:{},lastReconciliation:new Date(),liveRecoveryBlocker:()=>null,entryAdmissionEpoch:0,stateEpoch:0,
    opportunityHandoffs:new Set(decisionFlow?[]:[op.id]),entryAdmissions:new Map(),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})})});
  if(datetimeRoundTrip){
    delete engine.persistenceHealth;
    const at=op.timestamp,until=op.validUntil;
    await engine.persistOpportunity(op,'WATCHING',bot);
    assert.equal(op.timestamp,at);assert.equal(op.confirmation.conditionValidSince,at);assert.ok(op.validUntil<=until);
    assert.equal(opportunities.rows[0].detectedAt.getMilliseconds(),0);
    await engine.persistOpportunity(op,'WATCHING',bot);assert.equal(opportunities.rows.length,1);
  }
  let preflights=0;
  if(decisionFlow){
    assert.ok(datetimeRoundTrip);engine.learningStatistics=async()=>[];engine.opportunities=new Map([[op.id,op]]);
    engine.binance.exchange=async()=>exchange;
    engine.binance.executionLiquidity=async(_symbol,direction,quantity,p,referencePrice)=>{
      preflights++;const book={T:Date.now(),bids:[[referencePrice*(1-.00001),100000]],asks:[[referencePrice*(1+.00001),100000]]};
      return service('binance').assessDepth(book,{direction,quantity,referencePrice,maxSpreadPct:p.maxSpreadPct,staleMs:60000,allowResize:true});
    };
  }
  engine.entryAdmissions.set(op.id,{op,policy,exchange,plan,riskContext:{},epoch:0,stateEpoch:0,revision:1,symbolRevision:0});
  execution.entryAdmission=engine.prepareEntryAdmission.bind(engine);
  const validation=engine.validateOpportunity(op,policy,'PAPER');assert.equal(validation.valid,true,JSON.stringify(validation));
  const validate=engine.validateOpportunity.bind(engine);engine.validateOpportunity=(...args)=>{const result=validate(...args);assert.equal(result.valid,true,JSON.stringify(result));return result;};
  const notices=new(service('operational-notifications'))(engine,telegram);notices.start();await notices.queue;
  const exits=new(service('exit'))(execution,events);engine.exits=exits;
  const settle=async()=>{if(events.pending?.size)await Promise.all([...events.pending]);await notices.queue;};
  try{
    let p;
    if(decisionFlow){
      await engine.decide();if(engine.observationJobs?.size)await Promise.all([...engine.observationJobs]);
      p=positions[0];assert.ok(p,JSON.stringify(opportunities.rows.map(o=>({status:o.status,terminal:o.decisionHistory?.terminal,last:o.decisionHistory?.lastEvaluation,events:o.decisionHistory?.lifecycle?.map(e=>({type:e.type,code:e.code,reason:e.reason}))}))));
      assert.equal(preflights,1);assert.equal(opportunities.rows[0].status,'EXECUTED',JSON.stringify({terminal:opportunities.rows[0].decisionHistory?.terminal,admission:p.thesis?.finalAdmission}));
      const reached=new Set(service('opportunity-time').lifecycleEvents(opportunities.rows[0],opportunities.rows[0].decisionHistory.lifecycle).map(e=>e.type));
      for(const milestone of ['CONFIRMATION_CONFIRMED','SCORE_APPROVED','RISK_APPROVED','EXECUTION_APPROVED','ECONOMICS_APPROVED','OPPORTUNITY_EXECUTED'])assert.ok(reached.has(milestone),milestone);
    }else p=await execution.open(op,plan,policy,'PAPER',exchange);
    await settle();
    assert.equal(p.status,'OPEN_PROTECTED');assert.equal(orders.filter(o=>o.status==='ACTIVE').length,2);
    const open=JSON.parse(JSON.stringify(service('position-history').projectPositionHistory({...p,currentPrice:Number(p.entryPrice)},orders,fills)));
    const openPosition=JSON.parse(JSON.stringify(p)),risk=Math.abs(Number(p.entryPrice)-Number(p.stopPrice));
    const sign=side==='LONG'?1:-1,partialPrice=Number(p.entryPrice)+sign*(risk*policy.strategyPolicies[strategy].partialAtR+.0001);
    exits.marks.set(symbol,{price:partialPrice,eventTime:Date.now(),receivedAt:Date.now()});
    await exits.onPrice(symbol,partialPrice,Date.now());
    if(exits.breakEvenJobs?.size)await Promise.all([...exits.breakEvenJobs]);await settle();
    assert.equal(p.partialTaken,true);assert.ok(sign*(Number(p.currentStop)-Number(p.entryPrice))>0);
    assert.equal(orders.filter(o=>o.kind==='SL'&&o.status==='ACTIVE').length,1);
    if(timedExit){
      // Isolated persisted-age fixture: a position reaching the same immutable
      // deadline while its independently selected target remains unfilled.
      p.thesis={...p.thesis,entryFilledAt:new Date(Date.now()-policy.strategyPolicies[strategy].maxHoldingMinutes*60000-1).toISOString()};
    }
    const targetPrice=timedExit?Number(p.entryPrice)+sign*risk:Number(p.targetPrice)+sign*.0001;
    exits.contractPrice=()=>targetPrice;
    await exits.onPrice(symbol,targetPrice,Date.now());
    await exits.onMarkPrice(symbol,{price:targetPrice,eventTime:Date.now(),receivedAt:Date.now()});await settle();
    assert.equal(p.status,'CLOSED');assert.equal(Number(p.remainingQuantity),0);assert.equal(p.closeReason,timedExit?'TIME_STOP':'TAKE_PROFIT');
    const final=service('position-history').projectPositionHistory(p,orders,fills);
    assert.equal(final.realizedResult.accountingComplete,true);assert.ok(Math.abs(bot.paperBalance-10000-Number(p.netPnl))<1e-7);
    assert.deepEqual(records.filter(e=>e.type==='TELEGRAM_DELIVERY').map(e=>e.metadata.category),['ENTRY','PARTIAL','BREAK_EVEN','CLOSE']);
    assert.equal(sent.length,4);assert.ok(records.filter(e=>e.type==='TELEGRAM_DELIVERY').every(e=>e.metadata.status==='SENT'));
    return {policy,score:op.score,openPosition,open,closedPosition:JSON.parse(JSON.stringify(p)),final,orders:JSON.parse(JSON.stringify(orders)),fills:JSON.parse(JSON.stringify(fills)),balance:bot.paperBalance,sent};
  }finally{notices.stop();await exits.shutdown?.();}
}
module.exports={runPaperFlow};
