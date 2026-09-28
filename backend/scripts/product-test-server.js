const db=require('../src/models');
const {mergePolicy}=require('../src/services/policy');
const {initializePaper}=require('../src/services/accounting');
const bcrypt=require('bcryptjs');
const names=['SOLUSDC','ETHUSDC','BTCUSDC','BNBUSDC','SUIUSDC','SOLUSDT','ETHUSDT','BTCUSDT'];
const filters=[{filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'MARKET_LOT_SIZE',stepSize:'.01',minQty:'.01',maxQty:'1000000'},{filterType:'MIN_NOTIONAL',notional:'5'}];
const meta=s=>({symbol:s,status:'TRADING',contractType:'PERPETUAL',quoteAsset:s.endsWith('USDC')?'USDC':'USDT',marginAsset:s.endsWith('USDC')?'USDC':'USDT',filters,tick:'.01',step:'.01',baseAsset:s.slice(0,-4)});
const fake={filters:new Map(names.map(s=>[s,meta(s)])),exchangeInfo:async()=>({symbols:names.map(meta)}),exchange:async s=>meta(s),exchangeWithBrackets:async s=>({...meta(s),brackets:[{notionalFloor:0,notionalCap:1e6,initialLeverage:10,maintMarginRatio:.005}]}),tickerBulk:async()=>names.map(symbol=>({symbol,lastPrice:100,quoteVolume:1e9,count:100000})),bookBulk:async()=>names.map(symbol=>({symbol,bidPrice:99.99,askPrice:100.01,bidQty:100,askQty:100})),fundingBulk:async()=>names.map(symbol=>({symbol,lastFundingRate:.0001,nextFundingTime:Date.now()+3600000})),candles:async({interval,limit=120})=>{const period={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}[interval]||60000,now=Math.floor(Date.now()/period)*period;return Array.from({length:limit},(_,i)=>({openTime:now-(limit-1-i)*period,open:100,high:101,low:99,close:100+Math.sin(i)*.1,volume:1000}));},candlesWs:(symbol,interval,callback)=>{const send=()=>callback({startTime:Math.floor(Date.now()/300000)*300000,open:100,high:100.1,low:99.9,close:100,volume:1000});const timer=setInterval(send,500);setTimeout(send,50);return()=>clearInterval(timer);},account:async()=>({canTrade:true,assets:[{asset:'USDC',walletBalance:1250,marginBalance:1250,availableBalance:1250,unrealizedProfit:0},{asset:'USDT',walletBalance:1000,marginBalance:1000,availableBalance:1000}],positions:[]}),positions:async()=>[{symbol:'ETHUSDC',positionSide:'BOTH',positionAmt:'1',entryPrice:'100',markPrice:'102',unRealizedProfit:'2',notional:'102',leverage:'2',marginType:'isolated',isolatedWallet:'50',liquidationPrice:'51'}],openOrders:async()=>[],trades:async()=>[],income:async()=>[],positionMode:async()=>({dualSidePosition:false}),privateDiagnostic:async()=>({readOnly:true,checks:[],assets:[{asset:'USDC',availableBalance:1250,accountEquity:1250}],positionMode:'ONE_WAY',accountMode:'SINGLE_ASSET',canTrade:true}),writes:0};
for(const name of ['place','cancel','order','setLeverage','setMarginMode','close','replaceStop'])fake[name]=()=>{fake.writes++;throw Error('Financial mutation forbidden in product QA');};
// Exercise the real read-only diagnostic mapper, not a hand-written success stub.
fake.privateDiagnostic = asset => require('../src/services/binance').prototype.privateDiagnostic.call(fake, asset);
for (const name of ['submit', 'configure', 'assertTrading']) fake[name] = () => { fake.writes++; throw Error('Financial mutation forbidden in product QA'); };
if (process.env.SMOKE_EXTERNAL_CASE === 'observed') {
  fake.account = async () => ({ canTrade: true, multiAssetsMargin: false, assets: [{ asset: 'USDC', walletBalance: 1248.74, marginBalance: 1198.79, availableBalance: 7.22, unrealizedProfit: -49.95 }], positions: [{ symbol: 'SOLUSDC', positionSide: 'BOTH', positionInitialMargin: 999 }] });
  fake.positions = async () => [{ symbol: 'SOLUSDC', positionSide: 'BOTH', positionAmt: '19.98', entryPrice: '102.50', markPrice: '100', unRealizedProfit: '-49.95', notional: '1998', leverage: '2', marginType: 'isolated', isolatedWallet: '999', liquidationPrice: '50' }];
}
(async()=>{
  if(process.env.ISOLATED_SMOKE!=='1'||!db.sequelize.config.database.startsWith('v3_finance_smoke_'))throw Error('Disposable database required');
  const bot=await db.Configuration.findOne({where:{singletonKey:1}});
  if(process.env.SMOKE_UI_FIRST_RUN==='1') {
    await bot.update({mode:'PAPER',state:'STOPPED',settlementAsset:'USDC',onboardingCompleted:false,paperBalance:0,paperInitialEquity:null});
    await require('../src/server')({binanceAdapter:fake});return;
  }
  if(process.env.SMOKE_UI_FIRST_RUN!=='1' && !(await db.SchemaMigration.findByPk('013-v3-paper-capital-budget')))throw Error('QA requires current migrations.');
  await bot.update({mode:'PAPER',state:'STOPPED',settlementAsset:'USDC',onboardingCompleted:true,policy:mergePolicy({allocatedCapital:1000})});
  await db.sequelize.transaction(t=>initializePaper(bot,1000,t,true));
  await db.User.findOrCreate({where:{email:process.env.SMOKE_ADMIN_EMAIL},defaults:{passwordHash:await bcrypt.hash(process.env.SMOKE_ADMIN_PASSWORD,10)}});
  await db.ExchangeCredential.create({status:'TEST_FIXTURE_ONLY',apiKeyMasked:'fixture'});
  if (process.env.SMOKE_EXTERNAL_CASE === 'observed') {
    await bot.update({ mode: 'LIVE', policy: mergePolicy({ allocatedCapital: 7 }) });
    await require('../src/server')({ binanceAdapter: fake }); return;
  }
  const position={mode:'PAPER',paperGeneration:Number(bot.paperGeneration),settlementAsset:'USDC',symbol:'SOLUSDC',side:'LONG',strategy:'TREND_PULLBACK',status:'OPEN_PROTECTED',managedByBot:true,entryPrice:100,quantity:1,remainingQuantity:1,stopPrice:95,currentStop:95,targetPrice:110,plannedRiskUsd:5,initialRiskUsd:5,margin:50,notional:100,leverage:2,netPnl:0,fees:0,funding:0,openedAt:new Date(),exchangeSnapshot:{tick:'.01',step:'.01'}};
  await db.Position.create(position);await db.Position.create({...position,status:'CLOSED',closedAt:new Date(),exitPrice:105,netPnl:4.9,realizedR:.98,closeReason:'TRAILING_STOP'});
  const op=await db.Opportunity.create({mode:'PAPER',settlementAsset:'USDC',opportunityKey:'qa-op',symbol:'SOLUSDC',strategy:'TREND_PULLBACK',direction:'LONG',regime:'TREND_UP',regimeConfidence:80,score:82,status:'EXECUTED',entryReference:100,stopPrice:95,expectedRR:2,detectedAt:new Date(),reasons:{items:['Fixture visual; no es una señal de mercado.']}});
  await db.Decision.bulkCreate(Array.from({length:225},(_,i)=>({mode:'PAPER',opportunityId:op.id,settlementAsset:'USDC',symbol:'SOLUSDC',strategy:'TREND_PULLBACK',direction:'LONG',regime:'TREND_UP',score:82,status:i%2?'NO_SETUP':'EXECUTED',reasons:{items:['Fixture visual; no órdenes reales.']}})));
  const zero={trades:0,netPnl:0,expectancyR:0};
  await db.BacktestRun.create({mode:'PAPER',settlementAsset:'USDC',symbol:'SOLUSDC',strategy:'TREND_PULLBACK',status:'COMPLETED',parameters:{fixture:'VISUAL_ONLY'},metrics:{...zero,maxDrawdownPct:0,rejectedByPortfolio:0,sharedWalkForward:{windows:[{trainStart:Date.now(),inSample:zero,outOfSample:zero}],aggregateOos:zero,warnings:['Fixture visual sin evidencia financiera.']},sensitivity:{rows:[{name:'BASELINE',inSample:zero,outOfSample:zero,confidence:'INSUFFICIENT_DATA'}]}}});
  await require('../src/server')({binanceAdapter:fake});
})().catch(e=>{console.error(e.message);process.exitCode=1;});
