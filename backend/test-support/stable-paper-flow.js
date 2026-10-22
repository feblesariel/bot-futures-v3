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
async function runPaperFlow(){
  const policy=currentPolicy(),symbol='TESTUSDT',now=Date.now(),base=now-150000;
  const positions=[],orders=[],fills=[],records=[],sent=[];
  const bot=row({mode:'PAPER',state:'RUNNING',revision:1,settlementAsset:'USDT',paperGeneration:1,paperAccountStartedAt:new Date(base),paperInitialEquity:10000,paperBalance:10000,policy});
  const select=(list,{where,order,limit}={})=>list.filter(r=>!where||matches(r,where)).sort((a,b)=>(a.id-b.id)*(order?.[0]?.[1]==='DESC'?-1:1)).slice(0,limit??list.length);
  const table=list=>({findOne:async q=>select(list,q)[0]||null,findAll:async q=>select(list,q),findByPk:async id=>list.find(r=>r.id===Number(id)),
    findOrCreate:async q=>{const old=select(list,q)[0];return old?[old,false]:[await table(list).create({...q.defaults,...q.where}),true];},
    count:async q=>select(list,q).length,max:async(_k,q)=>Math.max(0,...select(list,q).map(r=>r.id))||null,
    create:async values=>{const r=row({id:list.length+1,createdAt:new Date(),updatedAt:new Date(),...values});list.push(r);return r;},
    update:async(values,q)=>{for(const r of select(list,q))await r.update(values);}});
  resetModels({sequelize:{transaction:async(options,work)=>(work||options)({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},
    Position:{...table(positions),create:async values=>table(positions).create({managedByBot:true,partialTaken:false,grossPnl:0,...values})},Order:table(orders),Fill:table(fills),Event:table(records),FinancialAccount:{findOne:async()=>row({id:1})},
    TelegramConfiguration:{findOne:async()=>({enabled:true,notificationPreferences:{}})}});
  const events=new(service('events'))(),telegram={send:async text=>{sent.push(text);return {ok:true,httpStatus:200,messageId:sent.length};}};
  const strategies=new(service('strategies').StrategyEngine)(),fixture=require('./scalping-fixture'),f=fixture.frames('TREND_PULLBACK','LONG',base);
  const marketRow={symbol,eligible:true,settlementAsset:'USDT',quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0};
  const scanner=new(service('scanner'))(),chosen=service('scanner-scope').select([{...marketRow,watchPriorityScore:90}],scanner,new Map(),{...policy,activeScope:'TOP_N',watchN:100},now);
  assert.equal(chosen[0].symbol,symbol);
  let op;
  for(const [price,ms]of [[101,0],[99.8,30000],[99.9,60000],[100.2,150000]]){
    f['5m'].close=price;for(const tf of ['5m','15m','1h','4h','5mClosed']){f[tf].lastUpdated=base+ms;f[tf].observedAt=base+ms;}
    op=strategies.detect(symbol,service('regime').classify(f,policy),f,marketRow,policy,base+ms)[0]||op;
  }
  assert.ok(op,'real detector must confirm the observed pullback');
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
    opportunityHandoffs:new Set([op.id]),entryAdmissions:new Map(),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})})});
  engine.entryAdmissions.set(op.id,{op,policy,exchange,plan,riskContext:{},epoch:0,stateEpoch:0,revision:1,symbolRevision:0});
  execution.entryAdmission=engine.prepareEntryAdmission.bind(engine);
  const validation=engine.validateOpportunity(op,policy,'PAPER');assert.equal(validation.valid,true,JSON.stringify(validation));
  const validate=engine.validateOpportunity.bind(engine);engine.validateOpportunity=(...args)=>{const result=validate(...args);assert.equal(result.valid,true,JSON.stringify(result));return result;};
  const notices=new(service('operational-notifications'))(engine,telegram);notices.start();await notices.queue;
  const exits=new(service('exit'))(execution,events);engine.exits=exits;
  const settle=async()=>{if(events.pending?.size)await Promise.all([...events.pending]);await notices.queue;};
  try{
    const p=await execution.open(op,plan,policy,'PAPER',exchange);await settle();
    assert.equal(p.status,'OPEN_PROTECTED');assert.equal(orders.filter(o=>o.status==='ACTIVE').length,2);
    const open=JSON.parse(JSON.stringify(service('position-history').projectPositionHistory({...p,currentPrice:Number(p.entryPrice)},orders,fills)));
    const openPosition=JSON.parse(JSON.stringify(p)),risk=Math.abs(Number(p.entryPrice)-Number(p.stopPrice));
    const partialPrice=Number(p.entryPrice)+risk*policy.strategyPolicies.TREND_PULLBACK.partialAtR+.0001;
    exits.marks.set(symbol,{price:partialPrice,eventTime:Date.now(),receivedAt:Date.now()});
    await exits.onPrice(symbol,partialPrice,Date.now());
    if(exits.breakEvenJobs?.size)await Promise.all([...exits.breakEvenJobs]);await settle();
    assert.equal(p.partialTaken,true);assert.ok(Number(p.currentStop)>Number(p.entryPrice));
    assert.equal(orders.filter(o=>o.kind==='SL'&&o.status==='ACTIVE').length,1);
    const targetPrice=Number(p.targetPrice)+.0001;
    exits.contractPrice=()=>targetPrice;
    await exits.onPrice(symbol,targetPrice,Date.now());
    await exits.onMarkPrice(symbol,{price:targetPrice,eventTime:Date.now(),receivedAt:Date.now()});await settle();
    assert.equal(p.status,'CLOSED');assert.equal(Number(p.remainingQuantity),0);
    const final=service('position-history').projectPositionHistory(p,orders,fills);
    assert.equal(final.realizedResult.accountingComplete,true);assert.ok(Math.abs(bot.paperBalance-10000-Number(p.netPnl))<1e-7);
    assert.deepEqual(records.filter(e=>e.type==='TELEGRAM_DELIVERY').map(e=>e.metadata.category),['ENTRY','PARTIAL','BREAK_EVEN','CLOSE']);
    assert.equal(sent.length,4);assert.ok(records.filter(e=>e.type==='TELEGRAM_DELIVERY').every(e=>e.metadata.status==='SENT'));
    return {policy,score:op.score,openPosition,open,closedPosition:JSON.parse(JSON.stringify(p)),final,orders:JSON.parse(JSON.stringify(orders)),fills:JSON.parse(JSON.stringify(fills)),balance:bot.paperBalance,sent};
  }finally{notices.stop();await exits.shutdown?.();}
}
module.exports={runPaperFlow};
