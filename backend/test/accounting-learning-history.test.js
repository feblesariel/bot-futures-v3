// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "accounting-learning-history": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service}=require('./helpers');
    const {financialMetrics}=service('accounting');
    const {reinvestmentMetrics}=service('reinvestment');
    const Learning=service('learning');
    const {historicalSize}=service('position-history');
    function metrics(unrealizedPnl,netPnl=0,autoCompound=true){const reinvest=reinvestmentMetrics({allocatedCapital:10000,autoCompound},netPnl);return financialMetrics({initialEquity:10000,allocatedCapital:10000,authorizedCapital:reinvest.authorizedCapital,netPnl,unrealizedPnl,walletBalance:10000+netPnl,accountEquity:10000+netPnl+unrealizedPnl,accountAvailable:9000+netPnl+unrealizedPnl,usedMargin:1000,reservedMargin:1000,peakEquity:10000,dailyStartEquity:10000,weeklyStartEquity:10000});}
    test('floating profit never expands cash or risk basis; losses constrain safety',()=>{
      const flat=metrics(0),profit=metrics(2000),loss=metrics(-2000);
      assert.equal(profit.cashFreeCapital,flat.cashFreeCapital);assert.equal(profit.capital,flat.capital);
      assert.equal(loss.cashFreeCapital,flat.cashFreeCapital);assert.ok(loss.freeCapital<flat.freeCapital);assert.ok(loss.capital<flat.capital);
      assert.equal(metrics(0,100,true).realizedCapital,10100);assert.equal(metrics(0,100,false).realizedCapital,10000);
    });
    test('external wallet/availability safety cannot turn external floating PnL into authorization',()=>{
      const m=financialMetrics({initialEquity:1000,allocatedCapital:2000,authorizedCapital:2000,netPnl:0,unrealizedPnl:0,walletBalance:1000,accountEquity:3000,accountAvailable:800,usedMargin:0,peakEquity:1000,dailyStartEquity:1000,weeklyStartEquity:1000});
      assert.equal(m.realizedCapital,1000);assert.equal(m.cashFreeCapital,1000);assert.equal(m.freeCapital,800);
    });
    test('measurement drawdown uses canonical equity and its peak, with signed amounts and no initial-capital denominator',()=>{
      for(const [initialEquity,netPnl,unrealizedPnl,peakEquity,equity,peak,usd,pct] of [
        [3000,0,0,3000,3000,3000,0,0],
        [3000,-20,-10,3000,2970,3000,-30,-1],
        [2885,20,-4,2920,2901,2920,-19,-19/2920*100],
        [3000,20,10,3000,3030,3030,0,0],
      ]){
        const m=financialMetrics({initialEquity,netPnl,unrealizedPnl,peakEquity});
        assert.equal(m.botEquity,equity);assert.equal(m.peakBotEquity,peak);
        assert.equal(m.currentDrawdownUsd,usd);assert.equal(m.currentDrawdownPct,pct);
        assert.equal(Object.is(m.currentDrawdownUsd,-0),false);assert.equal(Object.is(m.currentDrawdownPct,-0),false);
        assert.equal(m.drawdownPct,Math.abs(pct),'existing positive Risk convention is unchanged');
        assert.equal(Object.hasOwn(m,'maxDrawdownPct'),false,'no historical maximum inferred from a single peak');
      }
      const empty=financialMetrics({initialEquity:0,peakEquity:0});
      assert.equal(empty.currentDrawdownUsd,null);assert.equal(empty.currentDrawdownPct,null,'zero peak cannot be a percentage denominator');
    });
    test('closed PAPER size is original, zero remaining values stay separate',()=>{
      const size=historicalSize({mode:'PAPER',managedByBot:true,side:'LONG',quantity:2,entryPrice:100,leverage:2,remainingQuantity:0,notional:0,margin:0,status:'CLOSED'});
      assert.equal(size.quantity,2);assert.equal(size.notional,200);assert.equal(size.margin,100);assert.equal(size.remainingQuantity,0);
    });
    test('old LIVE missing historical leverage/margin is not reconstructed from current leverage',()=>{
      const size=historicalSize({mode:'LIVE',quantity:0.5,entryPrice:110,leverage:5,remainingQuantity:0,status:'CLOSED'});
      assert.equal(size.quantity,null);assert.equal(size.margin,null);assert.equal(size.leverage,null);
    });
    test('owned entry fills and partials reconstruct weighted prices without inventing margin',()=>{
      const p={mode:'LIVE',side:'LONG',managedByBot:true,remainingQuantity:0};
      const size=historicalSize(p,[{id:1,kind:'ENTRY'}],[{orderId:1,side:'BUY',quantity:1,price:100},{orderId:1,side:'BUY',quantity:1,price:102},{orderId:2,side:'SELL',quantity:0.5,price:105},{orderId:3,side:'SELL',quantity:1.5,price:110}]);
      assert.equal(size.quantity,2);assert.equal(size.entryPrice,101);assert.equal(size.averageExitPrice,108.75);assert.equal(size.closedQuantity,2);assert.equal(size.margin,null);
    });
    test('Learning reports raw count, weight sum and Kish ESS separately',()=>{
      const now=Date.now(),items=[{closedAt:new Date(now),realizedR:1,netPnl:10},{closedAt:new Date(now-180*86400000),realizedR:-1,netPnl:-10}];
      const result=Learning.summarize('test',items,50,90);assert.equal(result.count,2);assert.ok(result.effectiveSampleSize<=2);assert.ok(result.effectiveSampleSize>result.weightSum);assert.equal(result.eligibleForAdjustment,false);
    });
    test('overlapping Learning groups do not triple the sample or expand hard risk',()=>{
      const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},strategy:'TREND_PULLBACK',regime:'TREND_UP',direction:'LONG'},stats=['strategy:TREND_PULLBACK','strategy_regime:TREND_PULLBACK:TREND_UP','strategy_regime_direction:TREND_PULLBACK:TREND_UP:LONG'].map(key=>({confidenceAware:false,key,count:50,eligibleForAdjustment:true,weightedExpectancyR:100}));
      const a=new Learning().adjustment(stats,op);assert.equal(a.sample,50);assert.equal(a.overlappingContextCount,3);assert.equal(a.points,5);assert.equal(a.multiplier,1.05);assert.equal(a.independentSamples,false);
    });

    test('daily opportunity count measures distinct theses, not repeated score and confirmation Decisions', async () => {
      const {resetModels}=require('./helpers'),{fn,col,Op}=require('sequelize');
      const createdAt=new Date(),decisions=[
        ...Array.from({length:2},()=>({opportunityId:1,status:'WATCHING'})),
        {opportunityId:1,status:'REJECTED_SETUP_NO_LONGER_VALID'},
        ...Array.from({length:11},()=>({opportunityId:2,status:'WATCHING'})),
        {opportunityId:2,status:'EXECUTED'},
        {opportunityId:null,status:'NO_SETUP'},
      ].map(d=>({...d,createdAt,mode:'LIVE',settlementAsset:'USDT'}));
      decisions.push({...decisions[0],opportunityId:3,mode:'PAPER'},
        {...decisions[0],opportunityId:4,settlementAsset:'USDC'},
        {...decisions[0],opportunityId:5,createdAt:new Date(0)});
      const selected=where=>decisions.filter(d=>d.mode===where.mode&&d.settlementAsset===where.settlementAsset&&d.createdAt>=where.createdAt[Op.gte]&&(!where.opportunityId||d.opportunityId!==null));
      resetModels({Configuration:{findOne:async()=>({settlementAsset:'USDT'})},sequelize:{fn,col},
        Position:{max:async()=>0,findAll:async()=>[],count:async()=>0},Decision:{
          findAll:async({where})=>{const counts=new Map();for(const d of selected(where))counts.set(d.status,(counts.get(d.status)||0)+1);return [...counts].map(([status,count])=>({status,count}));},
          count:async options=>options.distinct?new Set(selected(options.where).map(d=>d[options.col])).size:selected(options.where).length,
        }});
      const learning=new Learning(),report=await learning.report('LIVE',100);
      assert.equal(report.opportunities,2); assert.equal(report.executed,1); assert.equal(report.rejected,1);
      assert.equal(report.trades,0); assert.equal(report.netPnl,0);
      assert.equal((await learning.status({mode:'LIVE',settlementAsset:'USDT'})).sampleCount,0,'Decision rows never become Learning trade samples');
    });

  },
  "measurement-drawdown": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers'),{Op}=require('sequelize');
    const {AccountingService,initializePaper,periodKeys}=service('accounting');
    const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} vs ${expected}`);
    const now=new Date('2026-10-10T12:00:00Z');
    function fixture(){
      const bot=row.configuration({policy:require('./helpers').currentPolicy(),mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,paperInitialEquity:1000,paperBalance:990,
        policy:{...require('./helpers').currentPolicy(),allocatedCapital:1000,reinvestmentMode:'AUTOMATIC',maxDailyLossPct:100,maxWeeklyLossPct:100}});
      const ledger=(accountKey,initialEquity,peakEquity)=>{
        const result=row({accountKey,initialEquity,peakEquity,lastEquity:initialEquity,dailyStartEquity:initialEquity,
          weeklyStartEquity:initialEquity,manualReinvestedProfit:0,...periodKeys(now)});
        result.reload=async()=>result;return result;
      };
      const ledgers=new Map([
        ['PAPER:USDT',ledger('PAPER:USDT',1000,1100)],['PAPER:USDC',ledger('PAPER:USDC',2000,2200)],
        ['LIVE:USDT',ledger('LIVE:USDT',3000,3100)],['LIVE:USDT:STAGE:2',ledger('LIVE:USDT:STAGE:2',500,550)],
      ]);
      const position=(id,values)=>row({id,mode:'PAPER',settlementAsset:'USDT',paperGeneration:1,managedByBot:true,
        strategy:'TREND_PULLBACK',status:'CLOSED',openedAt:now,closedAt:now,grossPnl:0,fees:0,funding:0,thesis:{},...values});
      const history=[position(1,{netPnl:-10}),position(2,{paperGeneration:0,netPnl:999}),
        position(3,{settlementAsset:'USDC',netPnl:-20}),position(4,{mode:'LIVE',netPnl:-30}),
        position(5,{mode:'LIVE',netPnl:10,thesis:{accountingPeriod:{generation:2}}}),
        position(6,{managedByBot:false,netPnl:999}),position(7,{strategy:'IMPORTED',netPnl:999})];
      const scoped=where=>history.filter(p=>p.mode===where.mode&&p.settlementAsset===where.settlementAsset&&
        p.managedByBot===where.managedByBot&&p.strategy!==where.strategy[Op.ne]&&
        (where.paperGeneration===undefined||p.paperGeneration===where.paperGeneration));
      resetModels({sequelize:{transaction:async(options,work)=>(work||options)({LOCK:{UPDATE:'UPDATE'}})},
        Position:{findAll:async({where})=>scoped(where)},
        FinancialAccount:{findOne:async({where})=>typeof where.accountKey==='string'?ledgers.get(where.accountKey):
          [...ledgers.values()].filter(r=>r.accountKey.startsWith(where.accountKey[Op.like].slice(0,-1))).at(-1)||null,
          findOrCreate:async({where})=>[ledgers.get(where.accountKey)]},RiskState:{upsert:async()=>{}},
      });
      const snapshot=(positions=[],accounting=new AccountingService())=>accounting.snapshot(bot,
        {walletBalance:5000,accountEquity:5000,accountAvailable:5000},positions,now);
      return {bot,ledgers,history,snapshot};
    }
    test('measurement peak stays scoped to mode, settlement asset and PAPER generation; LIVE stage differs from safety',async()=>{
      const f=fixture();let c=await f.snapshot();
      near(c.botEquity,990);near(c.peakBotEquity,1100);near(c.currentDrawdownUsd,-110);near(c.currentDrawdownPct,-10);
      f.bot.settlementAsset='USDC';c=await f.snapshot();
      near(c.botEquity,1980);near(c.peakBotEquity,2200);near(c.currentDrawdownUsd,-220);
      f.bot.mode='LIVE';f.bot.settlementAsset='USDT';
      c=await f.snapshot([{mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',unrealizedPnl:20,margin:0}]);
      near(c.botEquity,530);near(c.peakBotEquity,550);near(c.currentDrawdownUsd,-20);near(c.currentDrawdownPct,-20/550*100);
      near(c.safetyBotEquity,3000);near(c.safetyPeakBotEquity,3100);near(c.drawdownPct,100/3100*100);
      near(f.ledgers.get('LIVE:USDT:STAGE:2').peakEquity,550);
      assert.equal(Object.hasOwn(c,'maxDrawdownPct'),false);
    });
    test('PAPER restart and STOP preserve persisted peak; explicit generation reset starts a fresh peak without rewriting history',async()=>{
      const f=fixture(),before=await f.snapshot(),history=JSON.stringify(f.history);
      f.bot.state='STOPPED';let c=await f.snapshot([],new AccountingService());
      near(c.peakBotEquity,before.peakBotEquity);near(c.currentDrawdownUsd,before.currentDrawdownUsd);
      await initializePaper(f.bot,750,{},true);c=await f.snapshot();
      assert.equal(f.bot.paperGeneration,2);near(c.botEquity,750);near(c.peakBotEquity,750);
      near(c.currentDrawdownUsd,0);near(c.currentDrawdownPct,0);assert.equal(JSON.stringify(f.history),history);
    });
    test('pending LIVE commission valuation does not present estimated drawdown as exact',async()=>{
      const f=fixture();f.bot.mode='LIVE';
      f.history.find(p=>p.id===5).thesis.commissionAccounting={status:'PENDING',riskConvertedTotal:.1,provisionalReserve:.1,
        commissions:[{tradeId:'5',asset:'BNB',amount:.001,assetVerified:true,status:'PENDING',provisionalAmount:.1}]};
      const c=await f.snapshot();assert.equal(c.botEquityEstimated,true);
      assert.equal(c.currentDrawdownUsd,null);assert.equal(c.currentDrawdownPct,null);
    });
  },
  "accounting-invariants": () => {
    const { test } = require('node:test'), assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const { AccountingService, positionMetrics, periodKeys } = service('accounting');
    const { assertAccountingInvariants } = service('accounting-invariants');
    const { PortfolioRiskEngine } = service('portfolio');
    const { mergePolicy } = ({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const Execution = service('execution'), ExitManager = service('exit'), Engine = service('engine');
    const events = { async add() {} };
    const near = (actual, expected) => assert.ok(Math.abs(Number(actual)-expected)<1e-7,`${actual} vs ${expected}`);

    function fixture() {
      const policy = mergePolicy({ allocatedCapital:1000,paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0 });
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,paperInitialEquity:1000,paperBalance:1000,policy });
      const ledger = row({ initialEquity:1000,peakEquity:1000,lastEquity:1000,dailyStartEquity:1000,weeklyStartEquity:1000,...periodKeys() });
      ledger.reload = async () => ledger;
      const positions = [], orders = [], fills = [], accounting = new AccountingService(), risk = new PortfolioRiskEngine();
      resetModels({
        sequelize:{ query:async()=>[],transaction:async (options, work) => (work || options)({ LOCK:{ UPDATE:'UPDATE' } }) },
        Configuration:{ findOne:async () => bot },
        Position:{ count:async ({where}) => positions.filter(p=>p.status!=='CLOSED'&&(!where.symbol||p.symbol===where.symbol)).length, create:async value => {const p=row({id:positions.length+1,managedByBot:true,grossPnl:0,funding:null,...structuredClone(value)});positions.push(p);return p;},findByPk:async id=>positions.find(p=>p.id===id),findAll:async ({where})=>positions.filter(p=>!where.symbol||p.symbol===where.symbol) },
        Order:{ create:async value=>{const o=row({id:orders.length+1,...value});orders.push(o);return o;},
          findOne:async({where})=>orders.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),
          findOrCreate:async({where,defaults})=>{let o=orders.find(o=>o.clientOrderId===where.clientOrderId);if(o)return[o,false];o=row({id:orders.length+1,...defaults,...where});orders.push(o);return[o,true];},
          update:async(values,{where})=>{for(const o of orders.filter(o=>Object.entries(where).every(([k,v])=>Array.isArray(v)?v.includes(o[k]):o[k]===v)))await o.update(values);} },
        Fill:{create:async value=>{const f=row({id:fills.length+1,...value,realizedPnl:value.realizedPnl||0});fills.push(f);return f;}},
        FinancialAccount:{findOne:async()=>({id:1}),findOrCreate:async()=>[ledger]},
        RiskState:{findOrCreate:async()=>[row({baseEquity:1000,peakEquity:1000,state:'NORMAL'})]},
      });
      const execution = new Execution(noNetwork,events,{async send() {}}), exits = new ExitManager(execution,events);
      // Accounting fixture mocks admission; parity suite exercises the real guard.
      execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});exits.marks.set('TESTUSDT',{price:105,eventTime:Date.now(),receivedAt:Date.now()});exits.marks.set('OTHERUSDT',{price:95,eventTime:Date.now(),receivedAt:Date.now()});
      const open = async (symbol='TESTUSDT', side='LONG') => {
        const target=side==='LONG'?110:90,now=Date.now();
        return execution.open({localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision,entryContract:policy.algorithmContract.entryPlanConstruction},
          symbol,strategy:'TREND_PULLBACK',settlementAsset:'USDT',direction:side,entryReference:100,stopPrice:side==='LONG'?98:102,
          targetCandidates:[target],referenceTarget:target,exitTargetConstraint:{price:target,knownAt:now-1,observedAt:now},timestamp:now,validUntil:now+300000,
          spreadPct:0,quoteVolume:1e9,volatility:0,funding:0}, { quantity:2,notional:200,margin:100,leverage:2,riskUsd:4 }, policy,'PAPER',{tick:'0.01',step:'0.001'});
      };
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
      assert.equal(p.funding,0,'confirmed PAPER fill initializes known zero instead of inheriting NULL');
      assert.equal(p.fundingState.accountingStatus,'KNOWN');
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
      near(long.plannedRiskUsd,4);assert.equal(long.exitState.breakEven?.applied===true,false,'BE remains forbidden before a confirmed partial');
      await f.exits.updatePaperStop(long,100.08,'ATR_TRAILING');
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

  },
  "capital-continuity": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const Engine = service('engine');
    const { AccountingService, periodKeys, startCapitalBase,capitalAvailability,validateCapitalAllocation,allocationMargin } = service('accounting');
    const { PortfolioRiskEngine } = service('portfolio');
    const { mergePolicy } = ({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const cfg = require('../src/config');
    const near = (actual, expected) => assert.ok(Math.abs(Number(actual) - expected) < 1e-9, `${actual} vs ${expected}`);

    // Only in-memory persistence and synthetic read responses. All trading methods
    // throw; actual accounting, risk, readiness, START, STOP and initialize run here.
    function fixture({ net = 0, reinvestmentMode = 'AUTOMATIC', wallet = 200, dailyStart = 98 + net, margin = 0 } = {}) {
      cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
      const policy = mergePolicy({ allocatedCapital: 98, reinvestmentMode });
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), singletonKey: 1, mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', policy, revision: 3, paperGeneration: 1 });
      const ledger = row({ id: 1, accountKey: 'LIVE:USDT', initialEquity: 98, lastEquity: 98 + net,
        peakEquity: Math.max(98, 98 + net), dailyStartEquity: dailyStart, weeklyStartEquity: 98,
        dailyLocked: false, weeklyLocked: false, manualReinvestedProfit: 0, ...periodKeys() });
      ledger.reload = async () => ledger;
      const riskRecord = row({ baseEquity: 98, peakEquity: ledger.peakEquity, state: 'NORMAL' });
      const history = net ? [row({ id: 1, mode: 'LIVE', settlementAsset: 'USDT', managedByBot: true, strategy: 'TREND_PULLBACK',
        symbol: 'CLOSEDUSDT', status: 'CLOSED', openedAt: new Date(0), closedAt: new Date(1),
        grossPnl: net + .15, fees: .1, funding: -.05, netPnl: net, policySnapshot: policy, thesis: {} })] : [];
      const views = margin ? [{ id: 2, mode: 'LIVE', settlementAsset: 'USDT', managedByBot: true,
        symbol: 'OPENUSDT', strategy: 'TREND_PULLBACK', side: 'LONG', status: 'OPEN_PROTECTED', entryPrice: 100,
        remainingQuantity: margin / 100, leverage: 1, margin, unrealizedPnl: 0, plannedRiskUsd: .1 }] : [];
      history.push(...views.map(p => row({ ...p, netPnl: 0, grossPnl: 0, fees: 0, funding: 0, openedAt: new Date(), thesis: {} })));
      const matches = (p, where) => !where.status || (Array.isArray(where.status) ? where.status.includes(p.status) : p.status === where.status);
      const stages=[],baseEvents=[];
      resetModels({
        sequelize: { authenticate: async () => {}, transaction: async (options, work) => (work || options)({ LOCK: { UPDATE: 'UPDATE' } }) },
        Configuration: { findOne: async () => bot },
        Position: { findAll: async ({ where }) => history.filter(p => matches(p, where)), count: async ({ where }) => history.filter(p => matches(p, where)).length },
        FinancialAccount: { findOne: async options => typeof options.where.accountKey==='object' ? stages.at(-1) || null : ({id:ledger.id}),
          findOrCreate: async () => [ledger], create:async values=>{const stage=row({...values,id:stages.length+2});stage.reload=async()=>stage;stages.push(stage);return stage;} },
        Event:{findOne:async()=>null,create:async values=>{baseEvents.push(values);return values;}},
        RiskState: { findOrCreate: async () => [riskRecord] },
        Order: { findAll: async () => [] }, ExchangeCredential: { count: async () => 1 },
      });
      const events = [], engines = [];
      function engine() {
        const e = Object.create(Engine.prototype);
        Object.assign(e, { accounting: new AccountingService(), portfolio: new PortfolioRiskEngine(),
          execution: { closing: new Set(), revision: 0 }, stateEpoch: 0, opportunities: new Map(),
          binance: { account: async () => ({ assets: [{ asset: 'USDT', walletBalance: wallet, marginBalance: wallet, availableBalance: wallet - margin }] }),
            privateDiagnostic: async () => ({ canTrade: true, positionMode: 'ONE_WAY', multiAssetsMargin: false,
              assets: [{ asset: 'USDT' }], exchangeSample: { tick: .01, step: .001, brackets: 1 } }),
            exchangeWithBrackets: async () => ({}), trading: noNetwork },
          events: { add: async (...args) => events.push(args) }, watchRows: [{ symbol: 'TESTUSDT' }], scan: async () => {},
          strategies: { setCooldown() {} }, exits: { restorePaper() {} },
          market: { active: false, connected: false, fresh: () => true, features: () => ({}),
            watch: async () => { e.market.active = true; e.market.connected = true; },
            stop: () => { e.market.active = false; e.market.connected = false; },
            snapshot: () => ({ state: e.market.connected ? 'CONNECTED' : 'DISCONNECTED', watched: ['TESTUSDT'] }) },
          reconcileLiveOnce: async () => { e.lastReconciliation = new Date(); e.liveAccount = { updatedAt: e.lastReconciliation }; return e.liveAccount; },
          snapshot: async () => {
            const financial = await e.financial(bot, views, { positionViews: views });
            return { state: bot.state, policy: bot.policy, capital: await e.portfolio.state('LIVE', e.policy(bot), financial, views) };
          },
        });
        engines.push(e); return e;
      }
      return { bot, ledger, history, views, policy, events, engine,stages,baseEvents,riskRecord,
        cleanup: () => engines.forEach(e => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); }) };
    }

    const baseAccount=(wallet=100)=>({walletBalance:wallet,accountEquity:wallet,accountAvailable:wallet,observedAt:new Date().toISOString()});
    const baseSafety=()=>({state:'CONFIRMED',reconciliationState:'CONFIRMED',accountingWarnings:[]});
    const beginBase=f=>startCapitalBase(f.bot,baseAccount(),baseSafety(),{LOCK:{UPDATE:'UPDATE'}});
    test('paused flat engine resets only reporting and preserves state, history and safety records',async()=>{
      const f=fixture({net:-3});f.bot.state='PAUSED';
      const before=JSON.stringify({history:f.history,ledger:f.ledger,risk:f.riskRecord});
      await beginBase(f);
      assert.equal(f.bot.state,'PAUSED');assert.equal(f.stages.length,1);
      assert.equal(JSON.stringify({history:f.history,ledger:f.ledger,risk:f.riskRecord}),before);
    });
    test('PAUSED never bypasses runtime, financial, ownership, pending intent or fresh balance gates',async()=>{
      for (const [change,code] of [
        [f=>f.bot.state='STARTING','CAPITAL_BASE_REQUIRES_STOPPED'],
        [f=>f.bot.state='DEGRADED','CAPITAL_BASE_REQUIRES_STOPPED'],
        [f=>f.safety.transitioning=true,'CONTEXT_BUSY'],
        [f=>f.safety.pendingOperation=true,'CONTEXT_BUSY'],
        [f=>f.safety.reconciliationState='VERIFYING','LIVE_RECONCILIATION_REQUIRED'],
        [f=>f.safety.accountingWarnings=[{}],'LIVE_ACCOUNTING_INVALID'],
        [f=>Object.assign(f.safety,{state:'BLOCKED',blocker:'OWNERSHIP_UNCERTAIN'}),'OWNERSHIP_UNCERTAIN'],
        [f=>f.safety.recoveryPending=true,'RECOVERY_PENDING'],
        [f=>f.safety.riskState='RISK_LOCKED','RISK_LOCKED'],
        [f=>f.account.observedAt=new Date(Date.now()-31000).toISOString(),'LIVE_ACCOUNT_UNAVAILABLE'],
        [f=>f.account.observedAt=new Date(Date.now()+5000).toISOString(),'LIVE_ACCOUNT_UNAVAILABLE'],
        [f=>f.history[0].status='OPEN_PROTECTED','MANAGED_POSITION_OPEN'],
        [f=>require('../src/models').Order.findAll=async()=>[{kind:'ENTRY',status:'SUBMITTING'}],'ORDER_UNCERTAIN'],
      ]) {
        const f=fixture({net:-3});f.bot.state='PAUSED';f.safety=baseSafety();f.account=baseAccount();change(f);
        await assert.rejects(startCapitalBase(f.bot,f.account,f.safety,{}),{code});
        assert.equal(f.stages.length,0,code);assert.equal(f.baseEvents.length,0,code);
      }
    });
    test('save and new base enforce a backed maximum; PLAY uses current capital without resetting measurement',async()=>{
      const {validateAllocation}=service('environment');
      for(const [wallet,expected] of [['98.13',98.13],['98.107493',98.10],['98.11792171',98.11],['0.29',.29],['1e-8',0]]) {
        const account=baseAccount(wallet),available=capitalAvailability(account);
        near(available.maxAssignableCapital,expected);assert.ok(available.maxAssignableCapital<=Number(wallet));
        if(expected>0){near(validateAllocation(expected,account).maxAssignableCapital,expected);near(validateCapitalAllocation(expected,account).maxAssignableCapital,expected);}
        assert.throws(()=>validateAllocation(expected+.01,account),{code:'LIVE_ALLOCATION_EXCEEDS_AVAILABLE'});
      }
      assert.throws(()=>capitalAvailability({...baseAccount(),walletBalance:null}),{code:'LIVE_ACCOUNT_UNAVAILABLE'});
      near(capitalAvailability({...baseAccount(98.107493),accountEquity:110}).maxAssignableCapital,98.10);
      const f=fixture({wallet:98.107493}),e=f.engine();f.bot.policy.allocatedCapital=98.10;
      try {
        await startCapitalBase(f.bot,baseAccount(98.107493),baseSafety(),{LOCK:{UPDATE:'UPDATE'}});
        near(f.stages[0].initialEquity,98.10);assert.equal((await e.start(true)).state,'RUNNING');
        await e.stop();
        e.binance.account=async()=>({assets:[{asset:'USDT',walletBalance:'98.09999999',marginBalance:'98.09999999',availableBalance:'98.09999999'}]});
        const resumed=await e.start(true);assert.equal(f.bot.state,'RUNNING');
        near(resumed.capital.capital,98.09999999);
        assert.throws(()=>validateAllocation(98.10,baseAccount(98.09999999)),{code:'LIVE_ALLOCATION_EXCEEDS_AVAILABLE'});
        near(f.stages[0].initialEquity,98.10);
      }finally{f.cleanup();}
    });
    test('protected own entry margin is credited consistently; mark margin and external positions do not grant capital',async()=>{
      const f=fixture({wallet:98.11792171,margin:41.542956}),e=f.engine();f.bot.policy.allocatedCapital=98.11;
      const position={entryPrice:.029589,remainingQuantity:1404,leverage:1,margin:41.191956};
      Object.assign(f.views[0],position);Object.assign(f.history[0],position);
      e.positionView=p=>({...p,unrealizedPnl:.35098596});
      e.binance.account=async()=>({assets:[{asset:'USDT',walletBalance:'98.11792171',marginBalance:'98.46890767',availableBalance:'56.59573719'}]});
      try {
        near(allocationMargin(f.views,'USDT'),41.542956);
        near(allocationMargin([{...f.views[0],managedByBot:false}],'USDT'),0);
        near(allocationMargin([{...f.views[0],strategy:'IMPORTED'}],'USDT'),0);
        near(allocationMargin([{...f.views[0],status:'RECONCILING'}],'USDT'),0);
        const available=await e.liveCapitalAvailability('USDT');near(available.maxAssignableCapital,98.11);
        near(service('environment').validateAllocation(98.11,available,available.ownedReservedMargin).maxAssignableCapital,98.11);
        let readiness=await e.liveReadiness(e.policy(f.bot));assert.equal(readiness.checks.find(c=>c.code==='ALLOCATED_CAPITAL').ok,true);
        f.bot.policy.allocatedCapital=98.13;readiness=await e.liveReadiness(e.policy(f.bot));
        assert.equal(readiness.checks.find(c=>c.code==='OPERATING_CAPITAL').ok,true);
        assert.throws(()=>service('environment').validateAllocation(98.13,baseAccount(98.11792171)),{code:'LIVE_ALLOCATION_EXCEEDS_AVAILABLE'});
      }finally{f.cleanup();}
    });
    test('allocation-only changes retain the original performance baseline and historical costs',async()=>{
      const f=fixture({net:-3}),e=f.engine();try{
        f.bot.policy={...f.bot.policy,allocatedCapital:97.63};
        const {capital}=await e.snapshot();near(capital.initialEquity,98);near(capital.netPnl,-3);near(capital.botEquity,95);
        near(capital.authorizedCapital,97.63);assert.equal(capital.accountingGeneration,1);assert.equal(f.stages.length,0);
      }finally{f.cleanup();}
    });
    test('profile change and STOP alone preserve the baseline, history, costs and safety locks',async()=>{
      const f=fixture({net:-3}),e=f.engine();
      try {
        const before=(await e.snapshot()).capital,history=JSON.stringify(f.history);
        f.bot.policy={...f.bot.policy,riskProfile:'CUSTOM',maxLeverage:2};await e.stop();
        const after=(await e.snapshot()).capital;
        for(const key of ['initialEquity','netPnl','accumulatedPnl','feesAccumulated','fundingAccumulated','accountingGeneration','dailyLocked','weeklyLocked','drawdownPct'])assert.equal(after[key],before[key]);
        assert.equal(JSON.stringify(f.history),history);assert.equal(f.stages.length,0);
      }finally{f.cleanup();}
    });
    test('reset rejects durable intents even on a flat CLOSED position; a definitive NOT_SENT entry does not orphan exposure',async()=>{
      const f=fixture({net:-3});
      const db=require('../src/models');db.Order.findAll=async()=>[{status:'SUBMITTING',kind:'ENTRY'}];
      await assert.rejects(beginBase(f),{code:'ORDER_UNCERTAIN'});assert.equal(f.stages.length,0);
      db.Order.findAll=async()=>[];
      f.history.push(row({id:9,status:'ENTRY_FAILED',quantity:0,remainingQuantity:0,thesis:{executionState:{orderResolutionState:'NOT_SENT'}}}));
      await beginBase(f);assert.equal(f.history.length,2);assert.equal(f.stages.length,1);
      f.history.push(row({id:10,status:'ENTRY_FAILED',quantity:0,remainingQuantity:0,closedAt:new Date(),thesis:{accountingPeriod:{generation:2},executionState:{orderResolutionState:'NOT_SENT'}}}));
      assert.equal((await f.engine().snapshot()).capital.closedPositionCount,0);
    });
    test('reset scopes strategy reporting and daily fills to the current measurement without changing learning history',async()=>{
      const {reportingStatistics}=service('accounting'),Learning=service('learning');
      const learning=new Learning(),rows=[{strategy:'TREND_PULLBACK',closedAt:new Date(),netPnl:1,realizedR:1,thesis:{}}];
      learning.closedTrades=async()=>rows;
      const snapshot={mode:'LIVE',settlementAsset:'USDT',policy:{minimumSampleSize:50},capital:{accountingGeneration:2}};
      assert.deepEqual(await reportingStatistics(learning,snapshot),[]);assert.equal(rows.length,1);
      rows.push({...rows[0],thesis:{accountingPeriod:{generation:2}}});
      assert.equal((await reportingStatistics(learning,snapshot)).find(s=>s.key==='strategy:TREND_PULLBACK').count,1);
      const accounting=new AccountingService(),now=new Date(),bot={mode:'LIVE',settlementAsset:'USDT'};
      const fill=generation=>({id:generation,positionId:generation,orderId:generation,realizedPnl:1,commission:.1,commissionAsset:'USDT',executedAt:now,Position:{settlementAsset:'USDT',thesis:{accountingPeriod:{generation}}}});
      const result=await accounting.presentation(bot,{accountingGeneration:2},[{asset:'USDT'}],now,{fills:[fill(1)],orders:[]});
      near(result.selected.realizedPnlToday,0);assert.equal(result.selected.realizedMovementsToday.length,0);
    });
    test('explicit capital stage preserves history, starts net/costs at zero and survives restart with new PnL',async()=>{
      const f=fixture({net:-3}),e=f.engine();f.bot.policy={...f.bot.policy,allocatedCapital:97.63};
      const history=JSON.stringify(f.history),safety=JSON.stringify(f.ledger);
      try{
        const result=await beginBase(f);assert.equal(result.generation,2);assert.equal(JSON.stringify(f.history),history);
        assert.equal(JSON.stringify(f.ledger),safety);assert.equal(f.baseEvents[0].metadata.safetyReset,false);
        let {capital}=await e.snapshot();near(capital.initialEquity,97.63);near(capital.netPnl,0);near(capital.botEquity,97.63);near(capital.feesAccumulated,0);
        near(capital.lifetime.netPnl,-3);near(capital.safetyBotEquity,95);
        near(capital.peakBotEquity,97.63);near(capital.currentDrawdownUsd,0);near(capital.currentDrawdownPct,0);
        f.history.push(row({id:3,mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',status:'CLOSED',
          grossPnl:.2,fees:.03,netPnl:.17,funding:0,openedAt:new Date(),closedAt:new Date(),thesis:{accountingPeriod:{generation:2}}}));
        const restarted=f.engine();({capital}=await restarted.snapshot());
        near(capital.botEquity,97.80);near(capital.netPnl,.17);near(capital.feesAccumulated,.03);near(capital.lifetime.netPnl,-2.83);
        near(capital.safetyBotEquity,95.17);assert.equal(capital.accountingGeneration,2);near(f.stages[0].peakEquity,97.80);
        near(service('position-history').projectPositionHistory(f.history[0]).accountingGeneration,1);
        near(service('position-history').projectPositionHistory(f.history[1]).accountingGeneration,2);
        f.history[1].netPnl=.10;capital=(await restarted.snapshot()).capital;
        near(capital.peakBotEquity,97.80);near(capital.currentDrawdownUsd,-.07);near(capital.currentDrawdownPct,-.07/97.8*100);
        await restarted.stop();const stopped=(await restarted.snapshot()).capital;
        near(stopped.peakBotEquity,97.8);near(stopped.currentDrawdownUsd,-.07);
        f.history[1].netPnl=.17;
        f.bot.policy.allocatedCapital=97.8;assert.equal((await beginBase(f)).generation,3);
        const next=await e.snapshot();near(next.capital.netPnl,0);near(next.capital.lifetime.netPnl,-2.83);assert.equal(f.stages.length,2);
        near(next.capital.peakBotEquity,97.8);near(next.capital.currentDrawdownUsd,0);near(next.capital.currentDrawdownPct,0);
      }finally{f.cleanup();}
    });
    test('daily performance uses current-stage closed net PnL and UTC close date, including fees and funding',async()=>{
      const f=fixture({net:.30}),now=new Date('2026-10-06T12:00:00.000Z');
      f.bot.policy.allocatedCapital=98.13;
      f.history[0].closedAt=new Date('2026-10-06T01:00:00.000Z');
      const priorHistory=JSON.stringify(f.history);
      const snapshot=()=>new AccountingService().snapshot(f.bot,baseAccount(),[],now);
      try{
        near((await snapshot()).closedNetPnlToday,.30);
        await beginBase(f);
        let capital=await snapshot();
        for(const key of ['closedNetPnlToday','netPnl','accumulatedPnl','feesAccumulated','fundingAccumulated'])near(capital[key],0);
        near(capital.initialEquity,98.13);assert.equal(capital.accountingGeneration,2);
        assert.equal(JSON.stringify(f.history),priorHistory);
        const trade=(id,values)=>row({id,mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',
          status:'CLOSED',openedAt:new Date('2026-10-05T20:00:00.000Z'),closedAt:new Date('2026-10-06T00:00:00.000Z'),
          grossPnl:.25,fees:.03,funding:-.02,netPnl:.20,thesis:{accountingPeriod:{generation:2}},...values});
        f.history.push(trade(2));capital=await snapshot();
        near(capital.closedNetPnlToday,.20);near(capital.netPnl,.20);near(capital.accumulatedPnl,.20);
        near(capital.feesAccumulated,.03);near(capital.fundingAccumulated,-.02);near(capital.lifetime.netPnl,.50);
        f.history.push(trade(3,{closedAt:new Date('2026-10-05T23:59:59.999Z'),netPnl:.07,grossPnl:.12}),
          trade(4,{status:'OPEN_PROTECTED',closedAt:null,netPnl:-.03,grossPnl:0,fees:.02,funding:-.01}));
        capital=await snapshot();near(capital.closedNetPnlToday,.20);near(capital.netPnl,.24);
        near(capital.feesAccumulated,.08);near(capital.fundingAccumulated,-.05);
        near((await new AccountingService().snapshot(f.bot,baseAccount(),[],new Date('2026-10-07T00:00:00.000Z'))).closedNetPnlToday,0);
        // A closed trade after the shared snapshot cut must not leak into today's result.
        f.history.push(trade(5,{closedAt:new Date(now.getTime()+1)}));near((await snapshot()).closedNetPnlToday,.20);
      }finally{f.cleanup();}
    });
    test('new reporting capital cannot reset daily, weekly or drawdown safety and cannot unlock PLAY',async()=>{
      const f=fixture({net:-3,dailyStart:98}),e=f.engine();f.bot.policy={...f.bot.policy,allocatedCapital:97.63};
      try{
        const before=(await e.snapshot()).capital;f.ledger.weeklyLocked=true;const safety=JSON.stringify(f.ledger),risk=JSON.stringify(f.riskRecord);
        await beginBase(f);assert.equal(JSON.stringify(f.ledger),safety);assert.equal(JSON.stringify(f.riskRecord),risk);
        const after=(await f.engine().snapshot()).capital;
        near(after.closedNetPnlToday,0);
        for(const key of ['dailyPnl','weeklyPnl','dailyLossPct','weeklyLossPct','drawdownPct'])near(after[key],before[key]);
        assert.equal(after.dailyLocked,true);assert.equal(after.weeklyLocked,true);assert.equal(after.riskState,'RISK_LOCKED');
        near(f.riskRecord.peakEquity,98);near(f.ledger.initialEquity,98);
        await assert.rejects(e.start(true),{code:'LIVE_PREFLIGHT_FAILED'});
      }finally{f.cleanup();}
    });
    test('a new stage cannot evade drawdown when daily and weekly locks are clear',async()=>{
      const f=fixture({net:-12,dailyStart:86}),e=f.engine();f.ledger.weeklyStartEquity=86;f.bot.policy.allocatedCapital=97.63;
      try{
        const before=(await e.snapshot()).capital;assert.equal(before.riskLockReason,'MAX_DRAWDOWN');
        assert.equal(f.ledger.dailyLocked,false);assert.equal(f.ledger.weeklyLocked,false);
        await beginBase(f);const after=(await f.engine().snapshot()).capital;
        near(after.netPnl,0);near(after.drawdownPct,before.drawdownPct);assert.equal(after.riskLockReason,'MAX_DRAWDOWN');
      }finally{f.cleanup();}
    });
    test('new base rejects unavailable funds, stale/private evidence, pending costs, open positions and lost ownership',async()=>{
      for(const change of [f=>f.account.walletBalance=95,f=>f.account.accountEquity=95,f=>f.account.accountAvailable=95,
        f=>f.account.walletBalance=null,f=>f.account.observedAt=new Date(0).toISOString(),f=>f.safety.state='VERIFYING',
        f=>f.safety.reconciliationState='BLOCKED',f=>f.safety.accountingWarnings=[{}],f=>f.bot.state='RUNNING',
        f=>f.history[0].thesis.commissionAccounting={status:'PENDING'},f=>f.history[0].status='RECONCILING',
        f=>f.history[0].remainingQuantity=-1,f=>f.history[0].netPnl=null,f=>f.history[0].netPnl=0]){
        const f=fixture({net:-3});f.account=baseAccount();f.safety=baseSafety();change(f);
        await assert.rejects(startCapitalBase(f.bot,f.account,f.safety,{}));assert.equal(f.stages.length,0);assert.equal(f.baseEvents.length,0);
      }
      const f=fixture({net:-3});cfg.databaseLeaseReady=false;
      try{await assert.rejects(beginBase(f),{code:'DATABASE_LEASE_LOST'});assert.equal(f.stages.length,0);}finally{cfg.databaseLeaseReady=true;}
    });

    test('98 allocated and 98 equity: real LIVE preflight and PLAY keep the financial baseline', async () => {
      const f = fixture(), e = f.engine();
      try { const result = await e.start(true); assert.equal(result.state, 'RUNNING'); near(result.capital.botEquity, 98);
        near(result.capital.authorizedCapital, 98); near(result.capital.riskBasis, 98); near(f.ledger.initialEquity, 98);
      } finally { f.cleanup(); }
    });

    test('98 to 95: STOP/PLAY preserves net loss, commissions, funding, initial equity and generation', async () => {
      const f = fixture({ net: -3 }), e = f.engine(), financialKeys = ['initialEquity', 'peakEquity', 'dailyStartEquity', 'weeklyStartEquity', 'manualReinvestedProfit'];
      const before = Object.fromEntries(financialKeys.map(k => [k, f.ledger[k]])), history = f.history.map(p => p.toJSON());
      try {
        for (let i = 0; i < 2; i++) {
          await e.start(true); const stopped = await e.stop(), resumed = await e.start(true);
          for (const cut of [stopped, resumed]) {
            near(cut.capital.botEquity, 95); near(cut.capital.realizedBotEquity, 95); near(cut.capital.capital, 95);
            near(cut.capital.authorizedCapital, 98); near(cut.capital.netPnl, -3); near(cut.capital.feesAccumulated, .1);
            near(cut.capital.fundingAccumulated, -.05); near(cut.capital.availableCapital, 95);
          }
        }
        assert.deepEqual(Object.fromEntries(financialKeys.map(k => [k, f.ledger[k]])), before);
        assert.deepEqual(f.history.map(p => p.toJSON()), history); assert.equal(f.bot.paperGeneration, 1);
      } finally { f.cleanup(); }
    });

    test('0.50% uses 95: all own risk budgets and sizing share the accounting basis, not allocation or wallet', async () => {
      const f = fixture({ net: -3 }), e = f.engine();
      try {
        const { capital } = await e.snapshot(); near(capital.riskBasis, 95);
        const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION}, symbol: 'TESTUSDT', strategy: 'TREND_PULLBACK', direction: 'LONG', score: 90,
          entryReference: 100, stopPrice: 98, invalidationPrice: 98, targetCandidates: [104.4], expectedRR: 2.2,
          volatility: 1, spreadPct: .02, funding: 0, validUntil: 2000 };
        const plan = e.portfolio.plan(op, f.policy, capital, [], new Map(), { filters: [
          { filterType: 'MARKET_LOT_SIZE', stepSize: '.001', minQty: '.001', maxQty: '100' },
          { filterType: 'MIN_NOTIONAL', notional: '5' }] }, 1000);
        assert.equal(plan.accepted, true); near(plan.sizing.riskBeforeMultipliersUsd, .475);
        for (const [key, field] of [['MAX_RISK_PER_TRADE', 'maxRiskPerTradePct'], ['MAX_TOTAL_OPEN_RISK', 'maxTotalOpenRiskPct'],
          ['MAX_DIRECTIONAL_RISK', 'maxDirectionalRiskPct'], ['MAX_STRATEGY_RISK', 'maxStrategyRiskPct'],
          ['MAX_CORRELATED_RISK', 'maxCorrelatedRiskPct'], ['MAX_SYMBOL_RISK', 'maxSymbolRiskPct']]) {
          near(plan.sizing.budgets[key], 95 * f.policy[field] / 100);
        }
        assert.ok(plan.riskUsd <= .475); near(plan.quantity, .237); near(plan.notional, 23.7); assert.equal(plan.leverage, 1);
      } finally { f.cleanup(); }
    });

    for (const [mode, expected] of [['AUTOMATIC', 105], ['OFF', 98]]) {
      test(`98 to 105 with reinvestment ${mode}: STOP/PLAY preserves equity and the existing authorization policy`, async () => {
        const f = fixture({ net: 7, reinvestmentMode: mode }), e = f.engine();
        try { await e.start(true); await e.stop(); const { capital } = await e.start(true);
          near(capital.botEquity, 105); near(capital.authorizedCapital, expected); near(capital.capital, expected);
          near(capital.riskBasis, expected); near(f.ledger.initialEquity, 98);
        } finally { f.cleanup(); }
      });
    }

    test('95 equity with 20 reserved margin yields 75 available, without lowering equity or risk basis to 75', async () => {
      const f = fixture({ net: -3, margin: 20 }), e = f.engine();
      try { const { capital } = await e.snapshot(); near(capital.botEquity, 95); near(capital.capital, 95);
        near(capital.riskBasis, 95); near(capital.reservedMargin, 20); near(capital.cashFreeCapital, 75); near(capital.availableCapital, 75);
        near(capital.availableRisk, 95 * f.policy.maxTotalOpenRiskPct / 100 - .1);
      } finally { f.cleanup(); }
    });

    test('new backend runtime initializes then PLAY recovers persisted equity, fees, funding and risk baselines', async () => {
      const f = fixture({ net: -3 }), original = f.engine();
      try { const before = await original.start(true); await original.stop(); const restarted = f.engine();
        await restarted.initialize(); assert.equal(f.bot.state, 'STOPPED'); const after = await restarted.start(true);
        for (const field of ['initialEquity', 'botEquity', 'realizedBotEquity', 'netPnl', 'feesAccumulated', 'fundingAccumulated',
          'reservedMargin', 'availableCapital', 'riskBasis', 'peakBotEquity', 'currentDrawdownUsd', 'currentDrawdownPct', 'dailyStartBotEquity', 'weeklyStartBotEquity']) {
          near(after.capital[field], before.capital[field]);
        }
        assert.equal(f.bot.paperGeneration, 1);
      } finally { f.cleanup(); }
    });

    test('restart with an existing position restores financial reserves and available margin from its remaining exposure', async () => {
      const f = fixture({ net: -3, margin: 20 }), original = f.engine();
      try {
        const before = await original.snapshot(), restarted = f.engine(); await restarted.initialize();
        const after = await restarted.snapshot();
        for (const field of ['botEquity', 'netPnl', 'feesAccumulated', 'fundingAccumulated', 'reservedMargin', 'availableCapital', 'riskBasis']) {
          near(after.capital[field], before.capital[field]);
        }
        near(after.capital.reservedMargin, 20); near(after.capital.availableCapital, 75);
        near(f.views[0].remainingQuantity, .2); near(f.ledger.initialEquity, 98);
      } finally { f.cleanup(); }
    });

    test('PLAY accepts own losses: allocation 98 and real wallet/equity 95 keep current measurement', async () => {
      const f = fixture({ net: -3, wallet: 95 }), e = f.engine();
      try { const readiness = await e.liveReadiness(e.policy(f.bot)); near(readiness.capital.capital, 95);
        const gate = readiness.checks.find(c => c.code === 'OPERATING_CAPITAL'); assert.equal(gate.ok, true);
        near(gate.details.allocatedCapital, 98); near(gate.details.operatingCapital, 95);
        await e.start(true); assert.equal(f.bot.state, 'RUNNING');
        await e.stop();await e.start(true);assert.equal(f.bot.state,'RUNNING');
        near(f.bot.policy.allocatedCapital,98);assert.equal(f.stages.length,0);
        near((await e.snapshot()).capital.botEquity, 95);
      } finally { f.cleanup(); }
    });

    for (const [label,gross,fees,funding] of [['own loss',-5,0,0],['entry fees',0,.20,0],['funding',0,0,-.20]]) {
      test(`RUNNING allocation 100 tolerates ${label}, lowers capital/risk and recovers without replenishment`,async()=>{
        const f=fixture(),e=f.engine();
        f.bot.policy={...f.bot.policy,allocatedCapital:100,maxDailyLossPct:10,maxWeeklyLossPct:10,maxDrawdownPct:20};
        Object.assign(f.ledger,{initialEquity:100,lastEquity:100,peakEquity:100,dailyStartEquity:100,weeklyStartEquity:100});
        let wallet=100;e.binance.account=async()=>({assets:[{asset:'USDT',walletBalance:wallet,marginBalance:wallet,availableBalance:wallet}]});
        try {
          await e.start(true);assert.equal(f.bot.state,'RUNNING');
          const net=gross-fees+funding;wallet+=net;
          f.history.push(row({id:5,mode:'LIVE',settlementAsset:'USDT',managedByBot:true,strategy:'TREND_PULLBACK',
            status:'CLOSED',remainingQuantity:0,grossPnl:gross,fees,funding,netPnl:net,openedAt:new Date(),closedAt:new Date(),
            thesis:{accountingPeriod:{generation:1},commissionAccounting:{status:'VALUED'}}}));
          const readiness=await e.canResumeLiveSafely(e.policy(f.bot));assert.equal(readiness.ready,true);
          assert.equal(f.bot.state,'RUNNING');near(readiness.capital.operatingCapital,wallet);near(readiness.capital.riskBasis,wallet);
          e.lastScan=new Date();e.reconcileTimer=setInterval(()=>{},60000);
          await e.setState('RECONCILING','Synthetic confirmed close',{reason:'RECONCILIATION_REQUIRED',component:'LIVE_RECONCILIATION',autoRecoverable:true});
          await e.recoverDegraded();assert.equal(f.bot.state,'RUNNING',JSON.stringify(e.degradation));assert.equal(e.reconciliationStatus().state,'CONFIRMED');
          await e.stop();const resumed=await e.start(true);assert.equal(resumed.state,'RUNNING');
          near(resumed.capital.initialEquity,100);near(resumed.capital.netPnl,net);assert.equal(resumed.capital.accountingGeneration,1);
          assert.equal(f.bot.policy.allocatedCapital,100);assert.equal(f.stages.length,0);
        }finally{f.cleanup();}
      });
    }

    test('external withdrawals clamp execution capital; deposits never fabricate own profit or increase authorization',async()=>{
      const f=fixture(),e=f.engine();let wallet=90;
      e.binance.account=async()=>({assets:[{asset:'USDT',walletBalance:wallet,marginBalance:wallet,availableBalance:wallet}]});
      try {
        let capital=(await e.snapshot()).capital;near(capital.botEquity,98);near(capital.netPnl,0);near(capital.operatingCapital,90);near(capital.riskBasis,90);
        assert.equal((await e.liveReadiness(e.policy(f.bot))).ready,true);
        wallet=150;capital=(await e.snapshot()).capital;near(capital.netPnl,0);near(capital.operatingCapital,98);near(capital.riskBasis,98);
        wallet=0;const readiness=await e.liveReadiness(e.policy(f.bot));assert.equal(readiness.ready,false);
        assert.equal(readiness.checks.find(c=>c.code==='OPERATING_CAPITAL').ok,false);
        assert.equal(readiness.capital.riskLockReason,'INSUFFICIENT_CAPITAL');
        await assert.rejects(e.start(true),{code:'LIVE_PREFLIGHT_FAILED'});
        near(f.ledger.initialEquity,98);assert.equal(f.history.length,0);
      }finally{f.cleanup();}
    });

    test('positive capital too small for Binance minNotional still rejects the entry',async()=>{
      const f=fixture({wallet:.5}),e=f.engine();
      try {
        const capital=(await e.snapshot()).capital;near(capital.operatingCapital,.5);
        const op={localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:'TESTUSDT',strategy:'TREND_PULLBACK',direction:'LONG',score:90,entryReference:100,
          stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,volatility:1,spreadPct:.02,funding:0,validUntil:2000};
        const plan=e.portfolio.plan(op,f.policy,capital,[],new Map(),{filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'.000001',minQty:'.000001',maxQty:'100'},{filterType:'MIN_NOTIONAL',notional:'5'}]},1000);
        assert.equal(plan.accepted,false);assert.equal(plan.reason,'REJECTED_EXCHANGE_FILTER');
      }finally{f.cleanup();}
    });

    test('weekly loss and drawdown remain PLAY blockers with wallet below allocation',async()=>{
      for (const [net,dailyStart,weeklyStart,reason] of [[-6,92,98,'WEEKLY_LOSS'],[-12,86,86,'MAX_DRAWDOWN']]) {
        const f=fixture({net,wallet:98+net,dailyStart}),e=f.engine();f.ledger.weeklyStartEquity=weeklyStart;
        try {
          const readiness=await e.liveReadiness(e.policy(f.bot));assert.equal(readiness.checks.find(c=>c.code==='OPERATING_CAPITAL').ok,true);
          assert.equal(readiness.capital.riskLockReason,reason);assert.equal(readiness.checks.find(c=>c.code==='RISK_UNLOCKED').ok,false);
          await assert.rejects(e.start(true),{code:'LIVE_PREFLIGHT_FAILED'});
        }finally{f.cleanup();}
      }
    });

    test('reset stamps new Opportunities/Decisions, scopes funnel and preserves prior measurements through restart',async()=>{
      const f=fixture(),e=f.engine(),db=require('../src/models'),{Op}=require('sequelize');
      const records=[],decisions=[];
      const matches=(record,where)=>Reflect.ownKeys(where).every(key=>{
        if(key===Op.and)return where[key].every(condition=>{
          const value=condition.attribute.args[0].path.split('.').reduce((v,k)=>v?.[k],record) ?? 1;
          return Number(value)===condition.logic;
        });
        return Array.isArray(where[key]) ? where[key].includes(record[key]) : record[key]===where[key];
      });
      db.Opportunity={findOne:async({where})=>[...records].reverse().find(r=>matches(r,where))||null,
        max:async(field,{where})=>{const rows=records.filter(r=>matches(r,where));return rows.length?Math.max(...rows.map(r=>r[field])):null;},
        findByPk:async id=>records.find(r=>r.id===id),
        findAll:async options=>{
          const rows=records.filter(r=>matches(r,options.where));
          return options.group ? [...new Set(rows.map(r=>r.status))].map(status=>({status,total:rows.filter(r=>r.status===status).length})) : rows;
        },count:async({where})=>records.filter(r=>matches(r,where)).length,
        findOrCreate:async({defaults})=>{const r=row({id:records.length+1,...defaults,reload:async()=>r});records.push(r);return[r,true];}};
      db.Decision={max:async()=>null,findByPk:async()=>null,findOne:async()=>null,create:async values=>{const r=row({id:decisions.length+1,...values});decisions.push(r);return r;},
        count:async({where})=>decisions.filter(r=>matches(r,where)).length,findAll:async({where})=>decisions.filter(r=>matches(r,where))};
      e.journalSlots=new Map();e.universe=new Map();
      const signal=id=>({id,symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',regime:'TREND_UP',
        timestamp:Date.now(),validUntil:Date.now()+300000,entryReference:100,stopPrice:98,targetCandidates:[104],featuresSnapshot:{},score:70});
      try {
        const before=signal('before');await e.persistOpportunity(before,'WATCHING');await e.journal(before.symbol,before,'WATCHING');
        assert.equal(records[0].decisionHistory.accountingPeriod.generation,1);assert.equal(decisions[0].proposal.accountingPeriod.generation,1);
        await beginBase(f);f.bot.revision++;
        const after=signal('after');await e.persistOpportunity(after,'WATCHING');await e.journal(after.symbol,after,'WATCHING');
        assert.equal(records.length,2);assert.equal(records[1].decisionHistory.accountingPeriod.generation,2);
        assert.equal(decisions[1].proposal.accountingPeriod.generation,2);assert.notEqual(records[0].opportunityKey,records[1].opportunityKey);
        const views=service('decision-view'),audit=service('environment');
        assert.equal((await views.opportunitiesCounts(f.bot)).active,1);
        assert.deepEqual((await views.activeDecisions(f.bot)).rows.map(r=>r.id),[2]);
        assert.equal((await views.opportunitiesPage(f.bot,{status:'all'})).total,1);
        assert.equal((await views.opportunitiesPage(f.bot,{status:'all',measurement:'all'})).total,2);
        assert.equal((await audit.decisionsPage(f.bot)).total,1);assert.equal((await audit.decisionsPage(f.bot,{measurement:'all'})).total,2);
        const restarted=f.engine();const period=await restarted.measurementContext(f.bot);assert.equal(period.accountingPeriod.generation,2);
        const history=service('history');assert.equal(history.historyWhere(period,{closeReason:'STOP_LOSS'}).filtered[Op.and].length,2);
        assert.equal(history.historyWhere(period,{measurement:'all'}).base[Op.and],undefined);
        assert.equal(records.length,2);assert.equal(decisions.length,2);assert.equal(f.stages.length,1);
      }finally{f.cleanup();}
    });

    test('same-day 98 to 95 hits the Moderate daily limit: STOP/PLAY/restart do not clear the loss or lock', async () => {
      const f = fixture({ net: -3, dailyStart: 98 }), e = f.engine();
      try {
        const { capital } = await e.snapshot(); near(capital.dailyLossPct, 3 / 98 * 100);
        near(capital.weeklyLossPct, 3 / 98 * 100); near(capital.drawdownPct, 3 / 98 * 100);
        assert.equal(capital.riskLockReason, 'DAILY_LOSS'); assert.equal(f.ledger.dailyLocked, true);
        await e.stop(); await assert.rejects(e.start(true), { code: 'LIVE_PREFLIGHT_FAILED' });
        const restarted = f.engine(); await restarted.initialize(); await assert.rejects(restarted.start(true), { code: 'LIVE_PREFLIGHT_FAILED' });
        near(f.ledger.dailyStartEquity, 98); assert.equal(f.ledger.dailyLocked, true); near(f.ledger.lastEquity, 95);
      } finally { f.cleanup(); }
    });

  },
  "live-commissions": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const Execution=service('execution'),Engine=service('engine');
    const {valueCommissions,valuedFillCommission,pendingError,pendingMessage}=service('commissions');
    const {AccountingService}=service('accounting');
    const {projectPositionHistory}=service('position-history');
    const {mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const time=Date.parse('2026-09-30T13:01:58.102Z');
    const trade=(asset='BNB',amount='0.00002087')=>({id:413590511,orderId:14264412616,symbol:'SOLUSDC',side:'SELL',price:'121.6200',qty:'0.37',realizedPnl:'0',commission:amount,commissionAsset:asset,time});
    const quote=request=>({asset:request.asset,settlementAsset:request.settlementAsset,asOf:request.at,price:900,source:'VERIFIED_FILL_TIMESTAMP_RATE',reference:'fixture-rate-evidence'});
    test('settlement-asset commission is valued without price conversion',async()=>{
      const value=await valueCommissions([trade('USDC','0.02')],'USDC',{},()=>assert.fail('price conversion not needed'));
      assert.equal(value.convertedTotal,0.02);assert.equal(value.status,'VALUED');assert.equal(value.commissions[0].asset,'USDC');
    });
    test('foreign commission uses an auditable rate at the fill timestamp',async()=>{
      const value=await valueCommissions([trade()],'USDC',{},quote);
      assert.equal(value.convertedTotal,0.00002087*900);assert.equal(value.commissions[0].amount,'0.00002087');assert.equal(value.commissions[0].conversionPrice,900);
      const replay=await valueCommissions([trade()],'USDC',value,()=>assert.fail('durable evidence must be reused'));
      assert.deepEqual(replay,value);
    });
    test('foreign commission without reliable conversion remains native and pending',async()=>{
      const value=await valueCommissions([trade()],'USDC');
      assert.equal(value.status,'PENDING');assert.equal(value.convertedTotal,null);assert.equal(value.commissions[0].convertedAmount,null);assert.equal(value.commissions[0].asset,'BNB');
    });
    test('current, wrong-pair and unattributed prices cannot pretend historical precision',async()=>{
      for(const modify of [q=>({...q,asOf:q.asOf+1}),q=>({...q,settlementAsset:'USDT'}),q=>({...q,reference:''}),q=>({...q,price:NaN})]) {
        const value=await valueCommissions([trade()],'USDC',{},r=>modify(quote(r)));assert.equal(value.status,'PENDING');
      }
    });
    test('mixed currency fees never become a summed settlement amount',async()=>{
      const value=await valueCommissions([trade(),{...trade('USDC','0.02'),id:2}],'USDC');
      assert.equal(value.convertedTotal,null);assert.equal(value.knownConvertedTotal,0.02);assert.equal(value.commissions.length,2);
    });
    test('persisted DECIMAL trailing zeros retain verified price conversion evidence',async()=>{
      const accounting=await valueCommissions([trade()],'USDC',{},quote);
      const fill={exchangeTradeId:String(trade().id),commission:'0.000020870000',commissionAsset:'BNB',executedAt:new Date(time)};
      assert.equal(valuedFillCommission(fill,{settlementAsset:'USDC',thesis:{commissionAccounting:accounting}}),0.00002087*900);
    });

    function executionFixture({asset='BNB',resolver,entryStatus='FILLED',qty='0.37',failStop=false,unconfirmedStop=false}={}) {
      let exposure=0,seq=15;
      const positions=[],intents=[],fills=[],sent=[],records=[],remotes=new Map();
      resetModels({
        Position:{count:async({where})=>positions.filter(p=>where.status.includes(p.status)&&(!where.symbol||where.symbol===p.symbol)).length,create:async values=>{const p=row({id:5,...values});positions.push(p);return p;}},
        Order:{findOne:async()=>intents.find(o=>o.kind==='CLOSE'&&!['CANCELED','CANCELLED','REJECTED','EXPIRED','NOT_SENT'].includes(o.status)),findAll:async()=>intents,findOrCreate:async({where,defaults})=>{const existing=intents.find(o=>o.clientOrderId===where.clientOrderId);if(existing)return[existing,false];const o=row({id:seq++,...defaults,clientOrderId:where.clientOrderId});intents.push(o);return[o,true];}},
        Fill:{findOrCreate:async({where,defaults})=>{const existing=fills.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(existing)return[existing,false];const f=row({...defaults});fills.push(f);return[f,true];}},
      });
      const protective=()=>[...remotes.values()].filter(o=>o.type==='STOP_MARKET'||o.type==='TAKE_PROFIT_MARKET');
      const binance={
        assertTrading:async()=>{},positions:async()=>exposure?[{symbol:'SOLUSDC',positionSide:'BOTH',positionAmt:String(exposure),markPrice:'121.62'}]:[],
        account:async()=>({assets:[{asset:'USDC',availableBalance:'1000'}]}),positionMode:async()=>({dualSidePosition:false}),configure:async()=>{},validate:async()=>{},qQty:async(_symbol,value)=>String(value),
        orderByClientId:async(symbol,id)=>unconfirmedStop && intents.find(o=>o.clientOrderId===id)?.kind==='SL'?null:remotes.get(id)||null,
        submit:async(params,position,purpose)=>{
          sent.push(purpose);
          if(purpose==='SL'&&failStop)throw Object.assign(Error('Stop rejected'),{code:'PROTECTION_REJECTED'});
          let remote={...params,orderId:String(14264412616+sent.length),clientOrderId:params.newClientOrderId,status:'NEW',executedQty:'0',avgPrice:'0'};
          if(purpose==='ENTRY'){remote={...remote,status:entryStatus,executedQty:qty,avgPrice:Number(qty)?'121.62':'0'};exposure=-Number(qty);}
          if(purpose==='CLOSE'){remote={...remote,status:'FILLED',executedQty:params.quantity,avgPrice:'121.63'};exposure=0;}
          remotes.set(params.newClientOrderId,remote);return remote;
        },
        poll:async(symbol,id,clientId)=>remotes.get(clientId),openOrders:async()=>protective().filter(o=>!unconfirmedStop || o.type!=='STOP_MARKET'),
        trades:async()=>[{...trade(asset),orderId:remotes.get(intents.find(o=>o.kind==='ENTRY').clientOrderId).orderId}],
      };
      const execution=new Execution(binance,{add:async(...args)=>records.push(args)},{send:async()=>{}},{validatePostFill:()=>({accepted:true,violations:[]})});
      execution.commissionResolver=resolver;
      execution.protectionWait=async()=>{};
      const policy=mergePolicy({settlementAsset:'USDC',maxOpenPositions:3}),op={localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision,entryContract:policy.algorithmContract.entryPlanConstruction},symbol:'SOLUSDC',settlementAsset:'USDC',direction:'SHORT',strategy:'MEAN_REVERSION',entryReference:121.59,stopPrice:122.26,targetCandidates:[120.23],referenceTarget:120.23,exitTargetConstraint:{price:120.23,knownAt:time,observedAt:time}},plan={quantity:0.37,notional:44.9883,margin:44.9883,leverage:1,riskUsd:0.2463};
      return{execution,positions,intents,fills,sent,records,remotes,open:(riskContext={})=>execution.open(op,plan,policy,'LIVE',{tick:'0.01',step:'0.01'},riskContext),params:{op,plan,policy}};
    }
    test('LIVE entry persists its accounting generation without changing financial execution or historical policy',async()=>{
      for(const generation of [1,2]){
        const f=executionFixture({asset:'USDC'}),policy=JSON.stringify(f.params.policy);
        const p=await f.open({portfolio:{accountingGeneration:generation,initialEquity:97.63,accountingStartedAt:'2026-10-06T18:30:00Z'}});
        assert.equal(p.thesis.accountingPeriod.generation,generation);assert.equal(p.thesis.accountingPeriod.initialEquity,97.63);
        assert.equal(JSON.stringify(p.policySnapshot),policy);assert.deepEqual(f.sent,['ENTRY','SL','TP']);assert.equal(p.status,'OPEN_PROTECTED');
      }
    });
    test('fill with settlement fee reaches protected state and stores actual commissions',async()=>{
      const f=executionFixture({asset:'USDC'}),p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.entryFee,0.00002087);assert.equal(f.fills.length,1);assert.deepEqual(f.sent,['ENTRY','SL','TP']);
    });
    test('fill with reliable foreign fee conversion reaches net post-fill risk check',async()=>{
      const f=executionFixture({resolver:quote}),p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.entryFee,0.00002087*900);assert.equal(p.thesis.commissionAccounting.status,'VALUED');
    });
    test('fill plus provider failure keeps confirmed SL/TP, stores native fee, and never flattens',async()=>{
      const f=executionFixture({resolver:async()=>{throw Error('historical provider unavailable');}}),p=await f.open();
      assert.equal(p.status,'OPEN_PROTECTED');assert.equal(p.netPnl,null);assert.equal(p.fees,null);assert.equal(p.thesis.commissionAccounting.status,'PENDING');assert.equal(p.thesis.executionState.protectionsConfirmed,true);assert.equal(f.fills[0].commissionAsset,'BNB');assert.deepEqual(f.sent,['ENTRY','SL','TP']);
    });
    test('order rejected before fill never sends protection or flatten',async()=>{
      const f=executionFixture({entryStatus:'REJECTED',qty:'0'});await assert.rejects(f.open(),{code:'REJECTED_ENTRY_NO_FILL'});assert.deepEqual(f.sent,['ENTRY']);assert.equal(f.positions[0].status,'RECONCILING');
    });
    test('accepted order without fill remains uncertain and never invents exposure',async()=>{
      const f=executionFixture({entryStatus:'NEW',qty:'0'});await assert.rejects(f.open(),{code:'EXECUTION_STATE_UNKNOWN'});assert.deepEqual(f.sent,['ENTRY']);assert.equal(f.positions[0].thesis.executionFailure.code,'EXECUTION_STATE_UNKNOWN');
    });
    test('confirmed fill with stop failure follows reduce-only emergency close',async()=>{
      const f=executionFixture({failStop:true});await assert.rejects(f.open(),{code:'PROTECTION_REJECTED'});assert.deepEqual(f.sent,['ENTRY','SL','CLOSE']);assert.equal(f.remotes.get(f.intents.find(o=>o.kind==='CLOSE').clientOrderId).reduceOnly,true);assert.equal(f.positions[0].status,'RECONCILING');
    });
    test('protection absent from both REST views after bounded retries preserves safety close reason',async()=>{
     const f=executionFixture({unconfirmedStop:true});await assert.rejects(f.open(),{code:'PROTECTION_UNCONFIRMED'});
     assert.deepEqual(f.sent,['ENTRY','SL','CLOSE']);assert.equal(f.positions[0].closeReason,'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED');assert.equal(f.positions[0].thesis.safetyClose.cause,'PROTECTION_UNCONFIRMED');
    });
    test('eventual active protection confirmation succeeds within bounded read retries without flatten',async()=>{
     const p={id:5,symbol:'SOLUSDC',managedByBot:true,stopPrice:122.26,thesis:{}},waits=[];let reads=0;
     const stop={symbol:p.symbol,clientOrderId:'BOTV3_5_SL',orderId:'99',type:'STOP_MARKET',side:'BUY',positionSide:'BOTH',closePosition:true,stopPrice:'122.26',status:'NEW'};
     const execution=Object.create(Execution.prototype);Object.assign(execution,{binance:{positions:async()=>[{symbol:p.symbol,positionAmt:'-0.37'}],openOrders:async()=>++reads===3?[stop]:[],orderByClientId:async()=>null},events:{add:async()=>{}},protectionWait:async ms=>waits.push(ms),flattenUnprotected:()=>assert.fail('no flatten')});
     await execution.confirmProtections(p,['SL']);assert.equal(reads,3);assert.deepEqual(waits,[250,500]);
    });
    test('partial fill is recorded before emergency close uses actual filled quantity',async()=>{
      const f=executionFixture({entryStatus:'PARTIALLY_FILLED',qty:'0.1'});await assert.rejects(f.open(),{code:'EXECUTION_STATE_UNKNOWN'});assert.equal(f.positions[0].quantity,0.1);assert.equal(f.intents.find(o=>o.kind==='CLOSE').quantity,'0.1');
    });
    test('fresh execution service after error recovers persisted entry with zero duplicate MARKET calls',async()=>{
      const f=executionFixture(),p=await f.open();
      const restarted=new Execution(f.execution.binance,f.execution.events,{send:async()=>{}});
      await restarted.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
      await f.execution.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
      assert.equal(f.sent.filter(kind=>kind==='ENTRY').length,1);assert.equal(f.intents.filter(o=>o.kind==='ENTRY').length,1);
    });

    function reconciliationFixture({trades=[trade(),{...trade(),id:413590692,orderId:14264418977,side:'BUY',realizedPnl:'-0.0037',time:time+10110}],entryStatus='FILLED',missingEntry=false,noIntent=false,remoteOpen=false,resolver,auditCode=null}={}) {
      const p=row({id:5,mode:'LIVE',symbol:'SOLUSDC',settlementAsset:'USDC',side:'SHORT',strategy:'MEAN_REVERSION',managedByBot:true,status:'RECONCILING',quantity:0.37,remainingQuantity:0.37,margin:44.9994,notional:44.9994,plannedRiskUsd:0.2368,initialRiskUsd:0.2368,entryPrice:121.62,openedAt:new Date(time-3000),thesis:{},exchangeSnapshot:{},policySnapshot:{}});
      const intents=noIntent?[]:[row({id:15,kind:'ENTRY',mode:'LIVE',positionId:5,clientOrderId:'BOTV3_5_ENTRY',exchangeOrderId:missingEntry?null:'14264412616',status:missingEntry?'SUBMITTING':'FILLED'})];
      if(trades.some(t=>t.side==='BUY'))intents.push(row({id:18,kind:'CLOSE',positionId:5,clientOrderId:'BOTV3_5_CLOSE_1790773327488',exchangeOrderId:'14264418977',status:'FILLED'}));
      const persisted=[],records=[],transitions=[];
      resetModels({Position:{findAll:async()=>p.status==='ENTRY_FAILED'?[]:[p]},Order:{findAll:async()=>intents},Event:{findAll:async()=>auditCode?[{id:18,metadata:{clientOrderId:'BOTV3_5_ENTRY',errorCode:String(auditCode)}}]:[]},Fill:{findOrCreate:async({where,defaults})=>{const found=persisted.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(found)return[found,false];const f=row({...defaults});persisted.push(f);return[f,true];}}});
      const remote={symbol:'SOLUSDC',positionSide:'BOTH',positionAmt:'-0.37',entryPrice:'121.62',markPrice:'121.62',leverage:1};
      const orders=['SL','TP'].map((kind,i)=>({symbol:'SOLUSDC',orderId:String(99+i),clientOrderId:`BOTV3_5_${kind}`,side:'BUY',positionSide:'BOTH',closePosition:true,type:i?'TAKE_PROFIT_MARKET':'STOP_MARKET',stopPrice:i?'120.23':'122.26'}));
      const bot=row.configuration({policy:require('./helpers').currentPolicy(),mode:'LIVE',state:'RUNNING'}),engine=Object.create(Engine.prototype);
      Object.assign(engine,{binance:{account:async()=>({assets:[],positions:[]}),positions:async()=>remoteOpen?[remote]:[],openOrders:async()=>remoteOpen?orders:[],allOrders:async()=>[],trades:async()=>trades,income:async()=>[],exchange:async()=>({marginAsset:'USDC',step:'0.01'}),orderByClientId:async()=>missingEntry?null:{status:entryStatus,orderId:'14264412616',executedQty:trades.length?'0.37':'0'}},events:{add:async(...args)=>records.push(args)},execution:{commissionResolver:resolver},config:async()=>bot,positionClosed:async()=>records.push(['CLOSED']),degrade:async(...args)=>{transitions.push(args);bot.state='DEGRADED';},setState:async state=>{bot.state=state;}});
      return{engine,p,intents,persisted,records,transitions,bot};
    }
    test('incident replay: balanced native BNB fills finalize flat position before accounting warning',async()=>{
      const f=reconciliationFixture();await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.quantity,0.37);assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.margin,0);assert.equal(f.p.notional,0);assert.equal(f.p.plannedRiskUsd,0);assert.equal(f.p.grossPnl,-0.0037);assert.equal(f.p.netPnl,null);assert.equal(f.persisted.length,2);assert.equal(f.engine.accountingWarnings[0].exposure,'NONE');assert.equal(f.transitions.length,0);
      await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='CLOSED').length,1);assert.equal(f.persisted.length,2);
      assert.equal(f.p.thesis.executionState.orderResolutionState,'CLOSE_CONFIRMED');assert.equal(f.p.thesis.executionState.historicalFillState,'CONFIRMED');assert.deepEqual(f.engine.executionIncidents,[]);
    });

    test('A: accepted ENTRY whose POST times out is found by the same ID and reaches SL then TP with one fill/accounting application',async()=>{
      const f=executionFixture({asset:'USDC'}),b=f.execution.binance,originalSubmit=b.submit;
      const transport=new (service('binance'))({}, {add:async()=>{}});
      transport.writeKeys={apiKey:'offline-key',apiSecret:'offline-secret'};transport.signedTime=async()=>Date.now();transport.entryAdmission=async()=>()=>{};
      transport.dispatchEntry=async(query,_,check)=>{const client=await transport.get(true);check();return client.futuresOrder(Object.fromEntries(query));};
      Object.assign(transport,{assertTrading:async()=>{},assertPositionExposure:async()=>{},qQty:b.qQty,orderByClientId:b.orderByClientId,
        get:async()=>({futuresOrder:async params=>{await originalSubmit(params,{id:5},'ENTRY');throw Object.assign(Error('response timeout after accepted POST'),{code:'ETIMEDOUT'});}})});
      require('../src/models').Order.findOne=async({where})=>f.intents.find(o=>o.clientOrderId===where.clientOrderId);
      b.submit=(params,position,purpose)=>purpose==='ENTRY'?transport.submit(params,position,purpose):originalSubmit(params,position,purpose);
      const p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');assert.equal(f.positions.length,1);assert.equal(f.fills.length,1);
      assert.deepEqual(f.sent,['ENTRY','SL','TP']);assert.equal(p.thesis.commissionAccounting.status,'VALUED');
      const restarted=new Execution(b);await restarted.order(p,'ENTRY',{type:'MARKET',side:'SELL',quantity:'0.37'});
      b.income=async()=>[];const accounting=Object.create(Engine.prototype);Object.assign(accounting,{binance:b,execution:f.execution,events:{add:async()=>{}}});
      await accounting.syncLiveAccounting(p);const fees=p.fees;await accounting.syncLiveAccounting(p);
      assert.equal(f.sent.filter(kind=>kind==='ENTRY').length,1);assert.equal(f.fills.length,1);assert.equal(p.fees,fees);
    });

    test('session -4130 replay resolves only audited protective rejections once, preserving unknown orphan intents',async()=>{
      const f=reconciliationFixture({resolver:quote});
      const rejected=row({id:20,positionId:5,symbol:'SOLUSDC',kind:'SL_REPLACE',status:'SUBMITTING',clientOrderId:'BOTV3_5_SL_REPLACE_A',createdAt:new Date(time)});
      const unknown=row({id:21,positionId:5,symbol:'SOLUSDC',kind:'SL_REPLACE',status:'SUBMITTING',clientOrderId:'BOTV3_5_SL_REPLACE_B',createdAt:new Date(time)});
      f.intents.push(rejected,unknown);
      const lookup=f.engine.binance.orderByClientId;
      f.engine.binance.orderByClientId=async(s,id,algo)=>algo?null:lookup(s,id);
      // Explicitly match Sequelize's JSON predicate without reading a real DB.
      require('../src/models').Event.findOne=async({where})=>where[require('sequelize').Op.and].logic===rejected.clientOrderId?{id:99,metadata:{errorCode:'-4130'}}:null;
      require('../src/models').Event.max=async(_field,options)=>(await require('../src/models').Event.findOne(options))?.id??null;
      require('../src/models').Event.findByPk=async()=>({id:99,metadata:{errorCode:'-4130'}});
      await f.engine.reconcileLive();assert.equal(rejected.status,'REJECTED');assert.equal(unknown.status,'SUBMITTING');assert.equal(f.p.status,'CLOSED');
      assert.equal(f.engine.unresolvedExecutionOrders.some(o=>o.id===21),true);
      await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='EXECUTION_INTENT_RESOLVED').length,1);assert.equal(f.persisted.length,2);
    });

    test('resolved execution failure pauses without START, even while BNB accounting remains pending',async()=>{
     for(const legacy of [false,true]){
     const f=reconciliationFixture();f.bot.state='DEGRADED';
     const since=new Date();
     Object.assign(f.engine,{stateEpoch:0,setState:Engine.prototype.setState,degradation:{reason:'ENGINE_FAILURE',component:'EXECUTION',errorCode:'UNKNOWN',positionIds:legacy?[]:[5],since},lastError:'Hard Stop no confirmado'});
     f.p.status='CLOSED';f.p.thesis.executionFailure={code:'UNKNOWN',at:new Date(since.getTime()-42).toISOString()};
     f.p.thesis.executionState={orderResolutionState:'AWAITING_RECONCILIATION',historicalFillState:'UNKNOWN'};
     await f.engine.reconcileLive();
     assert.equal(f.bot.state,'PAUSED');assert.equal(f.engine.degradation,null);assert.equal(f.engine.lastError,null);assert.equal(f.p.status,'CLOSED');assert.equal(f.p.netPnl,null);assert.deepEqual(f.engine.executionIncidents,[]);
     f.engine.market={snapshot:()=>({state:'CONNECTED',watched:['SOLUSDC']}),fresh:()=>true,features:()=>({})};
     const health=f.engine.recoveryStatus(f.bot);assert.equal(health.executionState,'CONFIRMED');assert.equal(health.accountingState,'PARTIALLY_VALUED');assert.equal(health.degradedReason,null);
     }
    });

    test('reconciliation does not clear unrelated engine failures or resume LIVE trading',async()=>{
     const f=reconciliationFixture();f.bot.state='DEGRADED';
     Object.assign(f.engine,{stateEpoch:0,setState:Engine.prototype.setState,degradation:{reason:'ENGINE_FAILURE',component:'EXECUTION',errorCode:'UNKNOWN',positionIds:[99],since:new Date()}});
     await f.engine.reconcileLive();assert.equal(f.bot.state,'DEGRADED');assert.ok(f.engine.degradation);
    });
    test('order absent from point lookup but present in allOrders links earlier entry and reconstructs balanced fills',async()=>{
      const f=reconciliationFixture({missingEntry:true});
      f.engine.binance.allOrders=async()=>[{clientOrderId:'BOTV3_5_ENTRY',orderId:'14264412616',status:'FILLED',executedQty:'0.37',avgPrice:'121.62'}];
      await f.engine.reconcileLive();
      assert.equal(f.intents[0].exchangeOrderId,'14264412616');assert.equal(f.p.status,'CLOSED');assert.equal(f.persisted.length,2);
      assert.equal(f.p.grossPnl,-0.0037);assert.equal(f.p.remainingQuantity,0);
    });
    test('userTrades foreign commission persists native data, and verified conversion restores net',async()=>{
      const f=reconciliationFixture({resolver:quote});await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.fees,2*0.00002087*900);assert.equal(f.persisted[0].commissionAsset,'BNB');assert.equal(f.engine.accountingWarnings.length,0);assert.equal(f.p.netPnl,-0.0037-2*0.00002087*900);
    });
    test('legacy foreign SL reference cannot block confirmed close accounting or erase the safety cause',async()=>{
     const f=reconciliationFixture({resolver:quote});f.p.status='CLOSED';f.p.closeReason='BINANCE_CONFIRMED_CLOSE';f.p.thesis.executionFailure={message:'Hard Stop no confirmado por REST; no se continúa a Take Profit.'};
     f.intents.push(row({id:20,kind:'SL',clientOrderId:'BOTV3_5_SL',exchangeOrderId:'old-algo',status:'EXPIRED'}));
     const lookup=f.engine.binance.orderByClientId;
     f.engine.binance.orderByClientId=async(symbol,id,algo)=>algo?Promise.reject(Object.assign(Error('foreign LIT order'),{code:'BINANCE_ORDER_IDENTITY_MISMATCH',responseSymbol:'LITUSDT',exchangeOrderId:'old-algo'})):lookup(symbol,id);
     require('../src/models').Event.findAll=async()=>[{type:'UNPROTECTED_AUTO_CLOSE',metadata:{positionId:5}}];
     await f.engine.reconcileLive();assert.equal(f.p.closeReason,'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED');assert.equal(f.intents.at(-1).status,'INVALID_REFERENCE');assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');
     await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='LIVE_PROTECTION_IDENTITY_MISMATCH').length,1);
    });
    test('protected live position plus unvalued native fee remains RUNNING with an accounting warning',async()=>{
      const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.remainingQuantity,0.37);assert.equal(f.engine.accountingWarnings[0].exposure,'PROTECTED');assert.equal(f.transitions.length,0);assert.equal(f.bot.state,'RUNNING');assert.ok(f.p.thesis.commissionAccounting.provisionalReserve>0);
    });
    test('later historical valuation invalidates Learning cache and keeps fills idempotent',async()=>{
      const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();
      f.engine.cachedLearning={at:Date.now(),stats:['old']};f.engine.execution.commissionResolver=quote;
      await f.engine.reconcileLive();assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');assert.equal(f.engine.cachedLearning,null);assert.equal(f.persisted.length,1);assert.equal(f.engine.accountingWarnings.length,0);assert.equal(f.records.filter(e=>e[0]==='COMMISSION_VALUED').length,1);
      await f.engine.reconcileLive();assert.equal(f.persisted.length,1);assert.equal(f.records.filter(e=>e[0]==='COMMISSION_VALUED').length,1);
    });
    test('missing previously observed userTrades preserves native commission evidence and blocks as FILL_UNKNOWN',async()=>{
      const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();const native=JSON.parse(JSON.stringify(f.p.thesis.commissionAccounting.commissions));
      f.engine.binance.trades=async()=>[];await f.engine.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.thesis.commissionAccounting.status,'FILL_UNKNOWN');assert.deepEqual(f.p.thesis.commissionAccounting.commissions,native);assert.equal(f.transitions.at(-1)[0],'BINANCE_FILL_UNKNOWN');
    });
    test('persisted native fee conflicting with Binance blocks accounting and leaves confirmed protection intact',async()=>{
      const f=reconciliationFixture({remoteOpen:true,trades:[trade()]});await f.engine.reconcileLive();f.persisted[0].commissionAsset='USDC';
      await assert.rejects(f.engine.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});assert.equal(f.p.status,'OPEN_PROTECTED');
    });
    test('confirmed entry quantity exceeding userTrades stays protected with FILL_UNKNOWN, never zero-valued',async()=>{
      const f=reconciliationFixture({remoteOpen:true,trades:[{...trade('USDC','0.01'),qty:'0.1'}]});
      await f.engine.reconcileLive();
      assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.p.thesis.commissionAccounting.status,'FILL_UNKNOWN');
      assert.equal(f.p.entryFee,null);assert.equal(f.p.fees,null);assert.equal(f.p.netPnl,null);
      assert.equal(f.transitions[0][0],'BINANCE_FILL_UNKNOWN');assert.equal(f.engine.accountingWarnings[0].exposure,'PROTECTED');
    });
    test('terminal rejected intent without fills frees provisional slot, capital, margin and risk',async()=>{
      const f=reconciliationFixture({trades:[],entryStatus:'REJECTED'});await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');for(const key of ['quantity','remainingQuantity','margin','notional','plannedRiskUsd'])assert.equal(f.p[key],0);assert.equal(f.intents[0].status,'REJECTED');assert.equal(f.p.thesis.executionState.fillConfirmed,false);assert.equal(f.bot.state,'RUNNING');
    });
    test('provisional position created before any intent finalizes as not sent',async()=>{
      const f=reconciliationFixture({trades:[],noIntent:true});await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');assert.equal(f.p.thesis.executionState.orderStatus,'NOT_SENT');
    });
    test('accepted no-fill and missing ambiguous exchange order keep the slot under manual review',async()=>{
      for(const args of [{entryStatus:'NEW'},{missingEntry:true}]) {
        const f=reconciliationFixture({trades:[],...args});await f.engine.reconcileLive();assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.p.remainingQuantity,0.37);assert.equal(f.bot.state,'RECONCILING');
      }
    });
    test('incident replay: persisted -1111 audit plus two flat Binance history reads finalizes no-fill once',async()=>{
      const f=reconciliationFixture({trades:[],missingEntry:true,auditCode:-1111});
      await f.engine.reconcileLive();assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.p.remainingQuantity,0.37);
      await f.engine.reconcileLive();assert.equal(f.p.status,'ENTRY_FAILED');assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.margin,0);assert.equal(f.p.plannedRiskUsd,0);
      assert.equal(f.p.thesis.executionState.orderResolutionState,'NO_FILL_CONFIRMED');assert.equal(f.p.thesis.executionState.rejectAuditEventId,18);
      assert.equal(f.intents[0].status,'REJECTED');assert.equal(f.records.filter(e=>e[0]==='LIVE_ENTRY_FINALIZED_NO_FILL').length,1);
      await f.engine.reconcileLive();assert.equal(f.records.filter(e=>e[0]==='LIVE_ENTRY_FINALIZED_NO_FILL').length,1);
    });
    test('pending accounting without a documented reserve still blocks financial risk',async()=>{
      resetModels({Position:{findAll:async()=>[{id:5,thesis:{commissionAccounting:{status:'PENDING'}}}]}});
      await assert.rejects(new AccountingService().snapshot({mode:'LIVE',settlementAsset:'USDC'}, {}, []),{code:'ACCOUNTING_RESERVE_UNAVAILABLE'});
    });
    test('daily reporting and position history never display BNB as USDC fees or net',async()=>{
      const position={id:5,mode:'LIVE',symbol:'SOLUSDC',settlementAsset:'USDC',side:'SHORT',managedByBot:true,quantity:0.37,entryPrice:121.62,remainingQuantity:0,thesis:{}};
      const fill={...trade(),exchangeTradeId:String(trade().id),quantity:'0.37',price:121.62,executedAt:new Date(time),positionId:5,orderId:15,Position:position};
      resetModels({Position:{},Fill:{findAll:async()=>[fill]},Order:{findAll:async()=>[{id:15,kind:'ENTRY'}]}});
      const presentation=await new AccountingService().presentation({mode:'LIVE',settlementAsset:'USDC'}, {}, [{asset:'USDC'}],new Date(time+1000));
      assert.equal(presentation.selected.feesToday,null);assert.equal(presentation.selected.realizedMovementsToday[0].commissions,null);assert.equal(presentation.selected.realizedMovementsToday[0].nativeCommissions[0].asset,'BNB');
      const history=projectPositionHistory(position,[{id:15,kind:'ENTRY'}],[fill]);assert.equal(history.realizedResult.commissions,null);assert.equal(history.realizedResult.netPnl,null);
    });
    test('health separates partial valuation from execution degradation and manual START',async()=>{
      const engine=Object.create(Engine.prototype),bot=row.configuration({mode:'LIVE',state:'RUNNING',settlementAsset:'USDC'});
      Object.assign(engine,{config:async()=>bot,stateEpoch:0,events:{add:async()=>{}},market:{snapshot:()=>({state:'CONNECTED',watched:['SOLUSDC']}),fresh:()=>true,features:()=>({})},accountingWarnings:[{positionId:5,exposure:'NONE'}]});
      await engine.fail(pendingError([5]),'EXECUTION');
      const health=engine.recoveryStatus(bot);assert.equal(health.degradedReason,null);assert.equal(health.degradedComponent,null);assert.equal(health.lastError,null);assert.equal(health.requiresManualStart,false);assert.equal(health.accountingState,'PARTIALLY_VALUED');assert.equal(health.accountingWarnings[0].exposure,'NONE');assert.equal(bot.state,'RUNNING');
    });
    test('restart initializes reconciliation without entering or duplicating MARKET',async()=>{
      const f=reconciliationFixture(),engine=f.engine;
      resetModels({Event:{findOne:async()=>null},ExchangeCredential:{count:async()=>1},Position:{findAll:async({where})=>where.status === 'OPEN_PROTECTED'?[]:[f.p]},Order:{findAll:async()=>f.intents},Fill:{findOrCreate:async({defaults})=>[row(defaults),true]}});
      engine.degrade=async()=>{}; // Production degradation requires RUNNING.
      Object.assign(engine,{restoreCooldowns:async()=>{},market:noNetwork,binance:{...engine.binance,submit:()=>assert.fail('restart must not submit')},stateEpoch:0});
      engine.exits = { restorePaper() {} };
      await engine.initialize();clearInterval(engine.reconcileTimer);
      assert.equal(f.p.status,'CLOSED');assert.equal(f.p.remainingQuantity,0);assert.equal(f.bot.state,'STOPPED');assert.equal(engine.accountingWarnings[0].exposure,'NONE');
    });
    test('START after missing fill evidence blocks before timers or a new MARKET',async()=>{
      const f=reconciliationFixture(),engine=f.engine;
      require('../src/config').liveEnabled=true;
      f.bot.state='DEGRADED';f.bot.policy=mergePolicy({allocatedCapital:100});
      Object.assign(engine,{validatePolicy:()=>{},scan:async()=>{},watchRows:[{symbol:'SOLUSDC'}],livePreflight:async()=>{await engine.reconcileLive();throw Object.assign(Error('missing fills'),{code:'BINANCE_FILL_UNKNOWN'});},market:{watch:async()=>{},snapshot:()=>({globalFresh:true}),fresh:()=>true,features:()=>({'5m':{}}),stop:()=>{}}});
      resetModels({sequelize:{authenticate:async()=>{}},Position:{findAll:async()=>[f.p],count:async()=>0},Order:{findAll:async()=>f.intents},Fill:{findOrCreate:async({defaults})=>[row(defaults),true]}});
      await assert.rejects(engine.start(true),{code:'BINANCE_FILL_UNKNOWN'});
      assert.equal(engine.scanTimer,undefined);assert.equal(f.p.status,'CLOSED');assert.equal(engine.starting,false);assert.equal(f.bot.state,'DEGRADED');
    });
    test('restart emergency close: negative point lookup falls back to allOrders, attributes owned fills once and finalizes accounting',async()=>{
      const source=[{...trade(),commissionAsset:'USDC',commission:'0.022'},{...trade(),id:413590692,orderId:14264418977,side:'BUY',realizedPnl:'-0.0037',commissionAsset:'USDC',commission:'0.022',time:time+10110}];
      const f=reconciliationFixture({trades:source}),close=f.intents.find(o=>o.kind==='CLOSE');
      await close.update({exchangeOrderId:null,status:'SUBMITTING'});
      f.p.thesis.stopReplacement={version:2,state:'EXCHANGE_FLAT_ACCOUNTING_PENDING',at:new Date(time-3000).toISOString(),clientOrderId:'BOTV3_5_SL_REPLACE',closeClientOrderId:close.clientOrderId};f.p.closeReason='SAFETY_CLOSE_STOP_REPLACE';
      f.engine.binance.orderByClientId=async(_s,id)=>id==='BOTV3_5_ENTRY'?{status:'FILLED',orderId:'14264412616',executedQty:'.37'}:null;
      f.engine.binance.allOrders=async()=>[{symbol:'SOLUSDC',clientOrderId:close.clientOrderId,orderId:'14264418977',status:'FILLED',executedQty:'.37',avgPrice:'121.62'}];
      f.engine.execution.events=f.engine.events;
      await f.engine.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.p.thesis.commissionAccounting.status,'VALUED');assert.equal(f.persisted.length,2);
      const fees=f.p.fees;await f.engine.reconcileLive();assert.equal(f.persisted.length,2);assert.equal(f.p.fees,fees);assert.equal(f.records.filter(e=>e[0]==='SAFETY_POSITION_CLOSED').length,1);
    });

  },
  "history-page": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {Op}=require('sequelize');
    const {service,resetModels,row}=require('./helpers');
    const {historyPage,historyWhere}=service('history');
    const bot={mode:'PAPER',settlementAsset:'USDT',paperGeneration:7};

    test('historical ROI is a read-only net return on confirmed initial margin, never remaining margin or notional',()=>{
      const {projectPositionHistory}=service('position-history');
      for(const mode of ['PAPER','LIVE'])for(const leverage of [1,3])for(const net of [6,-4,0]){
        const p={mode,status:'CLOSED',side:'LONG',managedByBot:true,quantity:1,entryPrice:100,leverage,
          remainingQuantity:0,notional:0,margin:0,grossPnl:net,fees:0,funding:0,netPnl:net,realizedR:net/10,
          thesis:{initialExecution:{entryPrice:100,quantity:1,notional:100,leverage,margin:100/leverage}}};
        const before=JSON.stringify(p),detail=projectPositionHistory(p);
        assert.equal(detail.realizedResult.roiPct,net/(100/leverage)*100,mode+' '+leverage+'x');
        assert.equal(JSON.stringify(p),before,'projection never changes stored accounting');
        const page={...p,thesis:undefined,initialMargin:String(100/leverage)};
        assert.equal(projectPositionHistory(page).realizedResult.roiPct,detail.realizedResult.roiPct,'bounded history evidence matches full detail');
        const presentation={market:{books:new Map(),fresh:()=>true},universe:{get:()=>null},binance:{filters:new Map()},exits:{checkpoints:new Map()}};
        assert.equal(service('engine').prototype.positionView.call(presentation,row(page)).realizedResult.roiPct,detail.realizedResult.roiPct,'actual position/history DTO exposes the same read-only field');
        assert.equal(projectPositionHistory({...p,status:'OPEN_PROTECTED'}).realizedResult.roiPct,null,'floating and final ROI stay separate');
        assert.equal(projectPositionHistory({...p,netPnl:null,grossPnl:null}).realizedResult.roiPct,null,'missing net result is not invented');
        assert.equal(projectPositionHistory({...p,netPnl:null}).realizedResult.roiPct,null,'historical ROI waits for the stored final net result');
      }
      const legacy={mode:'LIVE',status:'CLOSED',managedByBot:true,side:'LONG',quantity:1,entryPrice:100,leverage:3,
        remainingQuantity:0,margin:9,netPnl:6,grossPnl:6,fees:0,funding:0,realizedR:.6};
      assert.equal(projectPositionHistory(legacy).realizedResult.roiPct,null,'current LIVE leverage/margin cannot invent entry history');
      assert.equal(projectPositionHistory({...legacy,initialMargin:0}).realizedResult.roiPct,null);
      assert.equal(projectPositionHistory({...legacy,initialMargin:200,funding:null}).realizedResult.roiPct,null,'unknown funding cannot publish a final ROI');
      assert.equal(projectPositionHistory({...legacy,initialMargin:200,thesis:{commissionAccounting:{status:'PENDING'}}}).realizedResult.roiPct,null,'unvalued commissions cannot publish a final ROI');
    });

    test('history filters remain scoped and date ranges include the full final UTC day',()=>{
      const {base,filtered}=historyWhere(bot,{symbol:' bnb ',strategy:'TREND_PULLBACK',direction:'SHORT',closeReason:'BREAK_EVEN',period:'custom',from:'2026-10-01',to:'2026-10-04'});
      assert.deepEqual(base,{mode:'PAPER',settlementAsset:'USDT',managedByBot:true,status:'CLOSED',paperGeneration:7});
      assert.equal(filtered.symbol[Op.like],'%BNB%');assert.equal(filtered.side,'SHORT');assert.equal(filtered.strategy,'TREND_PULLBACK');
      assert.equal(filtered.closedAt[Op.gte].toISOString(),'2026-10-01T00:00:00.000Z');assert.equal(filtered.closedAt[Op.lt].toISOString(),'2026-10-05T00:00:00.000Z');
      assert.ok(filtered[Op.and][0].attribute.val.includes('TRAILING_STOP'));assert.equal(filtered[Op.and][0].logic,'BREAK_EVEN');
      assert.equal(historyWhere({...bot,mode:'LIVE'},{}).base.paperGeneration,undefined);
    });
    test('history close reason composes with the current LIVE measurement scope',()=>{
      const {base,filtered}=historyWhere({...bot,mode:'LIVE',accountingPeriod:{generation:3}},{closeReason:'STOP_LOSS'});
      assert.equal(base.mode,'LIVE');assert.equal(base.paperGeneration,undefined);
      assert.equal(filtered[Op.and].length,2);
      assert.equal(filtered[Op.and][0].logic,3);assert.equal(filtered[Op.and][1].logic,'STOP_LOSS');
    });
    test('history period presets are UTC calendar days and invalid input never reaches SQL',()=>{
      const now=Date.parse('2026-10-04T01:00:00Z');
      for(const [period,from]of [['today','2026-10-04'],['7d','2026-09-28'],['30d','2026-09-05']]){
        const {filtered}=historyWhere(bot,{period},now);assert.equal(filtered.closedAt[Op.gte].toISOString().slice(0,10),from);assert.equal(filtered.closedAt[Op.lt].toISOString().slice(0,10),'2026-10-05');
      }
      for(const query of [{from:'2026-02-30'},{from:'2026-10-05',to:'2026-10-04'},{symbol:"%' OR 1=1"},{direction:'BOTH'},{strategy:'DROP TABLE'},{closeReason:"'"},{period:'unknown'}])assert.throws(()=>historyWhere(bot,query),{code:'INVALID_HISTORY_FILTER',status:400});
    });
    test('history reads a bounded page in one snapshot and offers context scoped filter options',async()=>{
      const calls=[],transaction={readOnly:true},records=[row({id:21,symbol:'BNBUSDT'}),row({id:22,symbol:'BTCUSDT'})];
      resetModels({sequelize:{query:async()=>[],transaction:async(options,work)=>{assert.equal(options.readOnly,true);assert.equal(options.isolationLevel,'REPEATABLE READ');return work(transaction);}},Position:{
        findAll:async options=>{calls.push(options);assert.equal(options.transaction,transaction);
          if(options.attributes?.[0]?.[1]==='total'){
            assert.equal(options.where.symbol[Op.like],'%BNB%');assert.equal(options.limit,undefined);
            return[{total:'45',wins:'25',losses:'15',breakeven:'5',unclassified:'0'}];
          }
          if(options.attributes?.[0]==='id')return[{id:22},{id:21}];
          if(options.group)return options.attributes[0]==='strategy'?[{strategy:'TREND_PULLBACK'}]:[{reason:'BREAK_EVEN'}];
          return records;
        }
      }});
      const result=await historyPage(bot,{page:'2',pageSize:'20',symbol:'BNB',includeFilters:'1'});
      assert.deepEqual(result.rows.map(p=>p.id),[22,21]);assert.equal(result.total,45);assert.equal(result.pages,3);assert.equal(result.page,2);
      assert.deepEqual(result.summary,{total:45,wins:25,losses:15,breakeven:5,unclassified:0,winRate:62.5});
      assert.equal(calls[0].where,calls[1].where,'aggregate and page share the exact builder output');
      assert.equal(calls[1].limit,20);assert.equal(calls[1].offset,20);assert.deepEqual(calls[1].order,[['closedAt','DESC'],['id','DESC']]);
      assert.ok(calls[2].attributes.exclude.includes('policySnapshot'));assert.equal(calls[3].where.symbol,undefined);assert.deepEqual(result.filterOptions,{strategies:['TREND_PULLBACK'],closeReasons:['BREAK_EVEN']});assert.ok(result.asOf);
    });
    test('history handles empty results and clamps an obsolete page after closures or filters change',async()=>{
      let count=0,calls=[];
      resetModels({sequelize:{query:async()=>[],transaction:async(options,work)=>work({})},Position:{findAll:async options=>{calls.push(options);return options.attributes?.[0]?.[1]==='total'?[{total:count,wins:count,losses:null,breakeven:null,unclassified:null}]:[];}}});
      let result=await historyPage(bot,{page:'99',pageSize:'20'});assert.equal(result.total,0);assert.equal(result.page,1);assert.equal(result.pages,1);assert.deepEqual(result.rows,[]);
      assert.deepEqual(result.summary,{total:0,wins:0,losses:0,breakeven:0,unclassified:0,winRate:null});
      count=21;calls=[];result=await historyPage(bot,{page:'99',pageSize:'20'});assert.equal(result.page,2);assert.equal(calls[1].offset,20);
    });

    function summaryFixture(){
      const transaction={},calls=[];
      const trade=(id,values)=>row({id,mode:'PAPER',settlementAsset:'USDT',paperGeneration:7,managedByBot:true,status:'CLOSED',
        symbol:'BTCUSDT',strategy:'TREND_PULLBACK',side:'LONG',closeReason:'TAKE_PROFIT',closedAt:new Date('2026-10-10T12:00:00Z'),
        currentStop:90,stopPrice:90,exitState:{},thesis:{},...values});
      const records=[trade(1,{netPnl:'10.000000000000'}),
        trade(2,{strategy:'BREAKOUT',symbol:'ETHUSDT',side:'SHORT',closeReason:'BREAK_EVEN',netPnl:'-0.100000000000'}),
        trade(3,{strategy:'BREAKOUT',closeReason:'MANUAL',netPnl:'0.000000000000'}),
        trade(4,{symbol:'SOLUSDT',side:'SHORT',closeReason:'BREAK_EVEN',netPnl:'0.020000000000',closedAt:new Date('2026-10-09T23:59:59Z')}),
        trade(5,{closeReason:'STOP_LOSS',currentStop:100,exitState:{stopUpdates:[{reason:'BREAK_EVEN'}]},netPnl:'-0.000000000001'}),
        trade(6,{netPnl:'0.000000000001',closedAt:new Date('2026-10-11T00:00:00Z')}),
        trade(7,{netPnl:null}),trade(8,{mode:'LIVE',netPnl:'3',thesis:{accountingPeriod:{generation:2}}}),
        trade(9,{mode:'LIVE',netPnl:'-3',thesis:{accountingPeriod:{generation:1}}}),
        trade(10,{paperGeneration:6,netPnl:'-2'}),trade(11,{settlementAsset:'USDC',netPnl:'4'}),
        trade(12,{managedByBot:false,netPnl:'5'}),trade(13,{status:'OPEN_PROTECTED',netPnl:'6'})];
      const reason=p=>p.closeReason==='STOP_LOSS'&&p.exitState.stopUpdates?.at(-1)?.reason==='BREAK_EVEN'?'BREAK_EVEN':p.closeReason;
      const matches=(p,w)=>p.mode===w.mode&&p.settlementAsset===w.settlementAsset&&p.managedByBot===w.managedByBot&&p.status===w.status&&
        (w.paperGeneration===undefined||p.paperGeneration===w.paperGeneration)&&(!w.symbol||p.symbol.includes(w.symbol[Op.like].replaceAll('%','')))&&
        (!w.strategy||p.strategy===w.strategy)&&(!w.side||p.side===w.side)&&(!w.closedAt||
          ((!w.closedAt[Op.gte]||p.closedAt>=w.closedAt[Op.gte])&&(!w.closedAt[Op.lt]||p.closedAt<w.closedAt[Op.lt])))&&
        (!w[Op.and]||w[Op.and].every(clause=>clause.attribute.val?reason(p)===clause.logic:
          (p.thesis.accountingPeriod?.generation||1)===clause.logic))&&(!w.id||w.id.includes(p.id));
      resetModels({sequelize:{query:async()=>[],transaction:async(options,work)=>{assert.equal(options.readOnly,true);return work(transaction);}},Position:{findAll:async options=>{
        calls.push(options);assert.equal(options.transaction,transaction);
        const selected=records.filter(p=>matches(p,options.where));
        if(options.attributes?.[0]?.[1]==='total'){
          assert.equal(options.limit,undefined);assert.equal(options.offset,undefined);assert.equal(options.raw,true);
          assert.equal(options.attributes[0][0].fn,'COUNT');
          assert.deepEqual(options.attributes.slice(1).map(([value])=>value.args[0].val),[
            'CASE WHEN `netPnl` > 0 THEN 1 ELSE 0 END','CASE WHEN `netPnl` < 0 THEN 1 ELSE 0 END',
            'CASE WHEN `netPnl` = 0 THEN 1 ELSE 0 END','CASE WHEN `netPnl` IS NULL THEN 1 ELSE 0 END']);
          return[{total:selected.length,wins:selected.filter(p=>p.netPnl!=null&&Number(p.netPnl)>0).length,
            losses:selected.filter(p=>p.netPnl!=null&&Number(p.netPnl)<0).length,
            breakeven:selected.filter(p=>p.netPnl!=null&&Number(p.netPnl)===0).length,unclassified:selected.filter(p=>p.netPnl==null).length}];
        }
        if(options.attributes?.[0]==='id')return selected.sort((a,b)=>b.closedAt-a.closedAt||b.id-a.id)
          .slice(options.offset,options.offset+options.limit).map(p=>({id:p.id}));
        return selected;
      }}});
      return {records,calls};
    }
    for(const [name,query,ids,wins,losses,breakeven,unclassified] of [
      ['unfiltered',{},[1,2,3,4,5,6,7],3,2,1,1],
      ['strategy',{strategy:'BREAKOUT'},[2,3],0,1,1,0],
      ['direction',{direction:'SHORT'},[2,4],1,1,0,0],
      ['symbol',{symbol:'btc'},[1,3,5,6,7],2,1,1,1],
      ['displayed BE close reason',{closeReason:'BREAK_EVEN'},[2,4,5],1,2,0,0],
      ['UTC date boundary',{period:'custom',from:'2026-10-10',to:'2026-10-10'},[1,2,3,5,7],1,2,1,1],
      ['combined',{symbol:'ETH',strategy:'BREAKOUT',direction:'SHORT',closeReason:'BREAK_EVEN',period:'custom',from:'2026-10-10',to:'2026-10-10'},[2],0,1,0,0],
      ['economic BE despite another reason',{closeReason:'MANUAL'},[3],0,0,1,0],
      ['empty',{symbol:'ZZZ'},[],0,0,0,0],
    ])test(`history summary: ${name}`,async()=>{
      const f=summaryFixture(),result=await historyPage(bot,{pageSize:'100',...query});
      assert.deepEqual(result.rows.map(p=>p.id).sort((a,b)=>a-b),ids);
      assert.deepEqual(result.summary,{total:ids.length,wins,losses,breakeven,unclassified,winRate:wins+losses?wins/(wins+losses)*100:null});
      assert.equal(result.total,result.summary.total);assert.equal(f.calls[0].where,f.calls[1].where);
    });
    test('history summary covers every matching row across pages, including more than eighty trades',async()=>{
      const f=summaryFixture();for(let i=0;i<83;i++)f.records.push(row({...f.records[0],id:100+i}));
      const first=await historyPage(bot,{page:'1'}),second=await historyPage(bot,{page:'2'});
      assert.equal(first.rows.length,20);assert.equal(second.rows.length,20);assert.equal(first.summary.total,90);
      assert.deepEqual(second.summary,first.summary);assert.equal(first.pages,5);
      assert.equal(f.calls.length,6,'one aggregate and two bounded page reads per request; no N+1');
    });
    test('history summary isolates LIVE measurement, PAPER generation and settlement asset, including all-history selection',async()=>{
      summaryFixture();const live={...bot,mode:'LIVE',accountingPeriod:{generation:2}};
      assert.deepEqual((await historyPage(live)).summary,{total:1,wins:1,losses:0,breakeven:0,unclassified:0,winRate:100});
      assert.deepEqual((await historyPage(live,{measurement:'all'})).summary,{total:2,wins:1,losses:1,breakeven:0,unclassified:0,winRate:50});
      assert.equal((await historyPage({...bot,paperGeneration:6})).summary.losses,1);
      assert.equal((await historyPage(bot,{measurement:'all'})).summary.total,8);
      assert.equal((await historyPage({...bot,settlementAsset:'USDC'})).summary.total,1);
    });

  },
});
