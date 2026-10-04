const { test } = require('node:test'), assert = require('node:assert/strict');
const { service, resetModels, row, noNetwork } = require('./helpers');
const { AccountingService, positionMetrics, periodKeys } = service('accounting');
const { assertAccountingInvariants } = service('accounting-invariants');
const { PortfolioRiskEngine } = service('portfolio');
const { mergePolicy } = service('policy');
const Execution = service('execution'), ExitManager = service('exit'), Engine = service('engine');
const events = { async add() {} };
const near = (actual, expected) => assert.ok(Math.abs(Number(actual)-expected)<1e-7,`${actual} vs ${expected}`);

function fixture() {
  const policy = mergePolicy({ allocatedCapital:1000,paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0 });
  const bot = row({ mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,paperInitialEquity:1000,paperBalance:1000,policy });
  const ledger = row({ initialEquity:1000,peakEquity:1000,lastEquity:1000,dailyStartEquity:1000,weeklyStartEquity:1000,...periodKeys() });
  ledger.reload = async () => ledger;
  const positions = [], orders = [], fills = [], accounting = new AccountingService(), risk = new PortfolioRiskEngine();
  resetModels({
    sequelize:{ transaction:async (options, work) => (work || options)({ LOCK:{ UPDATE:'UPDATE' } }) },
    Configuration:{ findOne:async () => bot },
    Position:{ count:async ({where}) => positions.filter(p=>p.status!=='CLOSED'&&(!where.symbol||p.symbol===where.symbol)).length, create:async value => {const p=row({id:positions.length+1,managedByBot:true,grossPnl:0,funding:0,...structuredClone(value)});positions.push(p);return p;},findByPk:async id=>positions.find(p=>p.id===id),findAll:async ({where})=>positions.filter(p=>!where.symbol||p.symbol===where.symbol) },
    Order:{ create:async value=>{const o=row({id:orders.length+1,...value});orders.push(o);return o;},update:async()=>{} },
    Fill:{create:async value=>{const f=row({id:fills.length+1,...value,realizedPnl:value.realizedPnl||0});fills.push(f);return f;}},
    FinancialAccount:{findOne:async()=>({id:1}),findOrCreate:async()=>[ledger]},
    RiskState:{findOrCreate:async()=>[row({baseEquity:1000,peakEquity:1000,state:'NORMAL'})]},
  });
  const execution = new Execution(noNetwork,events,{async send() {}}), exits = new ExitManager(execution,events);
  const open = async (symbol='TESTUSDT', side='LONG') => execution.open({symbol,strategy:'TREND_PULLBACK',settlementAsset:'USDT',direction:side,entryReference:100,stopPrice:side==='LONG'?98:102,targetCandidates:[side==='LONG'?110:90],funding:0}, { quantity:2,notional:200,margin:100,leverage:2,riskUsd:4 }, policy,'PAPER',{});
  const snapshot = async (price=100, now=new Date()) => {
    const active=positions.filter(p=>p.status==='OPEN_PROTECTED'), views=active.map(p=>positionMetrics(p,price,true));
    const floating=views.reduce((s,p)=>s+p.unrealizedPnl,0),margin=active.reduce((s,p)=>s+Number(p.margin),0);
    const financial=await accounting.snapshot(bot,{walletBalance:bot.paperBalance,accountEquity:bot.paperBalance+floating,accountAvailable:bot.paperBalance+floating-margin},views,now);
    const capital=await risk.state('PAPER',policy,financial,active);
    const cut={bot,positions,orders,fills,financial:capital,views};
    const invariants=assertAccountingInvariants(cut);return {capital,cut,invariants};
  };
  return {bot,policy,ledger,positions,orders,fills,accounting,execution,exits,open,snapshot};
}

test('no trades, entry fee and remaining floating reconcile to initial equity without charging notional',async()=>{
  const f=fixture();near((await f.snapshot()).capital.botEquity,1000);
  const p=await f.open();near(f.bot.paperBalance,999.92);near(p.netPnl,-.08);
  const {capital}=await f.snapshot(101);near(capital.netPnl,-.08);near(capital.botEquity,1001.92);
  near(capital.realizedBotEquity,999.92);near(capital.reservedMargin,100);near(capital.cashFreeCapital,899.92);
  near(capital.unrealizedPnl,2);near(capital.feesAccumulated,.08);
});

test('actual partial and full close reconcile every fill, net history result, remaining margin and risk',async()=>{
  const f=fixture(),p=await f.open();await f.execution.closePaper(p,102,'PARTIAL_TAKE_PROFIT',.5);
  near(p.remainingQuantity,1);near(p.margin,50);near(p.plannedRiskUsd,2);near(p.netPnl,1.8792);
  const partial=await f.snapshot(103);near(partial.capital.unrealizedPnl,3);near(partial.capital.botEquity,1004.8792);
  await f.execution.closePaper(p,104,'TAKE_PROFIT');
  const final=await f.snapshot();near(p.grossPnl,6);near(p.fees,.1624);near(p.netPnl,5.8376);near(f.bot.paperBalance,1005.8376);
  near(final.capital.netPnl,5.8376);near(p.realizedR,5.8376/4);assert.equal(f.fills.length,3);
  const history=service('position-history').projectPositionHistory(p,f.orders,f.fills,[]);
  near(history.realizedResult.netPnl,5.8376);
  assert.equal(await f.execution.closePaper(p,104,'TAKE_PROFIT'),false);assert.equal(f.fills.length,3);
  await f.snapshot();
});

test('multiple LONG/SHORT positions, funding once and BE/trailing risk changes do not double-book PnL',async()=>{
  const f=fixture(),long=await f.open(),short=await f.open('OTHERUSDT','SHORT');
  const first=await f.snapshot(101);near(first.capital.unrealizedPnl,0);near(first.capital.netPnl,-.16);near(first.capital.openRisk,8);
  long.fundingState={nextFundingTime:1,rate:.001,intervalHours:8};
  await f.exits.applyFunding(long,100,2);await f.exits.applyFunding(long,100,2);
  near(long.funding,-.2);near(f.bot.paperBalance,999.64);
  const netBefore=long.netPnl;await f.exits.updatePaperStop(long,100.08,'BREAK_EVEN');
  near(long.plannedRiskUsd,0);near(long.netPnl,netBefore);
  await f.exits.updatePaperStop(short,99,'ATR_TRAILING');near(short.plannedRiskUsd,0);
  const final=await f.snapshot(101);near(final.capital.openRisk,0);near(final.capital.fundingAccumulated,-.2);
  near(final.capital.netPnl,-.36);near(final.capital.feesAccumulated,.16);
});

test('today UTC fills include entry/partial/exit commissions once and exclude other days/funding',async()=>{
  const f=fixture(),p=await f.open();await f.execution.closePaper(p,102,'PARTIAL_TAKE_PROFIT',.5);
  const now=new Date(),{day}=periodKeys(now);f.fills[0].executedAt=new Date(day.getTime()-1);
  const current=f.fills.filter(fill=>new Date(fill.executedAt)>=day).map(fill=>({...fill.toJSON(),Position:p}));
  const presentation=await f.accounting.presentation(f.bot,{},[{asset:'USDT'}],now,{fills:current,orders:f.orders});
  near(presentation.selected.realizedPnlToday,1.9592);near(presentation.selected.feesToday,.0408);
  assert.equal(presentation.selected.realizedMovementsToday.length,1);assert.equal(presentation.timezone,'UTC');
});

test('UTC daily/weekly rollover uses last observed equity, maintains peak and correct patrimonial losses',async()=>{
  const f=fixture();Object.assign(f.ledger,{dailyKey:'2026-10-04',weeklyKey:'2026-09-28',lastEquity:990,peakEquity:1010,dailyLocked:true,weeklyLocked:true});
  const monday=new Date('2026-10-05T00:00:00Z'), snapshot=await f.snapshot(100,monday);
  near(snapshot.capital.dailyStartBotEquity,990);near(snapshot.capital.weeklyStartBotEquity,990);near(snapshot.capital.dailyPnl,10);
  near(snapshot.capital.drawdownPct,10/1010*100);assert.equal(snapshot.capital.dailyLocked,false);assert.equal(snapshot.capital.weeklyLocked,false);
});

test('checker identifies double fee, duplicate fill and cash drift with position-specific evidence',async()=>{
  const f=fixture(),p=await f.open();let {cut}=await f.snapshot();
  p.netPnl-=.08;assert.throws(()=>assertAccountingInvariants(cut),error=>error.failures.some(x=>x.positionId===p.id&&x.metric.includes('netPnl')));
  p.netPnl+=.08;f.fills.push(f.fills[0]);assert.throws(()=>assertAccountingInvariants(cut),/duplicate fill/);
  f.fills.pop();f.bot.paperBalance-=1;assert.throws(()=>assertAccountingInvariants(cut),/paperBalance/);
});

test('one overview valuation survives WS updates during await and shares accounting/cost/history asOf',async()=>{
  const f=fixture(),p=await f.open(), engine=Object.create(Engine.prototype),books=new Map([[p.symbol,{'5m':[{close:101}]}]]),now=new Date();
  // Persistence and marks change after the frozen read. Neither change belongs
  // in the returned cut. Use independent model instances as MySQL reads do.
  const frozen={bot:row(structuredClone(f.bot.toJSON())),positions:[row(structuredClone(p.toJSON()))],history:[row(structuredClone(p.toJSON()))],fills:f.fills.map(fill=>({...fill.toJSON(),Position:p})),orders:f.orders,now};
  f.accounting.presentationInput=async()=>frozen;
  const originalSnapshot=f.accounting.snapshot.bind(f.accounting);
  f.accounting.snapshot=async(...args)=>{books.set(p.symbol,{'5m':[{close:105}]});p.netPnl=999;return originalSnapshot(...args);};
  Object.assign(engine,{accounting:f.accounting,portfolio:new PortfolioRiskEngine(),market:{books,last:new Map(),fresh:()=>true,features:()=>({}),snapshot:()=>({state:'CONNECTED',watched:[p.symbol]})},universe:{get:()=>null,rows:[],total:0},binance:{filters:new Map()},exits:{checkpoints:new Map()},features:new Map(),opportunities:new Map(),watchRows:[],learning:{report:async()=>({}),status:()=>({})},learningStatistics:async()=>({stats:[],at:now}),execution:{},stateEpoch:0});
  const db=require('../src/models');db.Event={findAll:async()=>[]};db.ExchangeCredential={count:async()=>0};db.Opportunity={findAll:async()=>[],count:async()=>0};
  const result=await engine.snapshot();near(result.positions[0].unrealizedPnl,2);near(result.capital.unrealizedPnl,2);near(result.capital.netPnl,-.08);
  assert.equal(result.asOf,result.capital.asOf);assert.equal(result.asOf,result.costs.asOf);assert.equal(result.asOf,result.finances.asOf);assert.equal(result.asOf,result.history.asOf);
  near(result.costs.fees,.08);near(result.capital.accumulatedPnl,1.92);
});
