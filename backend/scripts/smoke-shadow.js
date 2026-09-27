const assert=require('node:assert/strict');
const db=require('../src/models');
const cfg=require('../src/config');
const Events=require('../src/services/events');
const Secrets=require('../src/services/secrets');
const Binance=require('../src/services/binance');
const Universe=require('../src/services/universe');
const Market=require('../src/services/market');
const {PortfolioRiskEngine}=require('../src/services/portfolio');
const Shadow=require('../src/services/shadow');

async function main(){
  if(process.env.SMOKE_ALLOW_PAPER_DB!=='1'||cfg.liveEnabled)throw Error('Run only against isolated PAPER DB with LIVE disabled.');
  await db.sequelize.authenticate();
  const bot=await db.Configuration.findOne({where:{singletonKey:1}});assert.equal(bot.mode,'PAPER');
  if(process.argv.includes('reset')){await bot.update({policy:{...bot.policy,shadowEnabled:false},challenger:{}});await db.sequelize.close();console.log('Isolated smoke shadow configuration reset.');return;}
  const originalPolicy=bot.policy,originalChallenger=bot.challenger||{},champion=JSON.stringify(bot.champion);
  const binance=new Binance(new Secrets(),new Events()),universe=new Universe(binance),market=new Market(binance),portfolioEngine=new PortfolioRiskEngine(),shadow=new Shadow(portfolioEngine);
  try{
    await bot.update({policy:{...originalPolicy,shadowEnabled:true},challenger:{version:'smoke-challenger',minScore:70}});
    await universe.refresh(bot.policy);
    const recent=await db.Decision.findAll({where:{status:'SHADOW_CLOSED'},attributes:['symbol','createdAt']});
    const used=new Set(recent.filter(row=>Date.now()-new Date(row.createdAt).getTime()<30*60000).map(row=>row.symbol));
    const symbol=process.env.SMOKE_SHADOW_SYMBOL||universe.rows.find(row=>row.eligible&&!used.has(row.symbol))?.symbol;
    assert.ok(symbol,'No unused eligible symbol for shadow smoke');
    await market.hydrate(symbol);
    const marketInfo=universe.get(symbol),features=market.features(symbol),entry=features['5m'].close;
    Object.assign(features['1h'],{ema20:entry*1.01,ema50:entry*.99,ema20Slope:.35,ema50Slope:.15});
    Object.assign(features['4h'],{ema20:entry*1.02,ema50:entry*.97,ema20Slope:.3,ema50Slope:.12});
    Object.assign(features['15m'],{close:entry*.998,ema20:entry*.997,ema50:entry*.99,recentLow:entry*.98,recentHigh:entry*1.01,higherLow:true,atr:entry*.008});
    Object.assign(features['5m'],{close:entry,ema20:entry*.999,roc5:.5,rsi:58,volumeRatio:1.8,atrPct:.7});
    const ordersBefore=await db.Order.count(),positionsBefore=await db.Position.count();
    const portfolio=await portfolioEngine.state('PAPER',bot.policy,Number(bot.paperBalance),[]);
    await shadow.considerMarket({symbol,regime:{name:'TREND_UP',confidence:85,volatility:'NORMAL'},features,market:marketInfo,bot,portfolio,positions:[],featureMap:new Map([[symbol,features]])});
    const open=shadow.open.get(symbol);assert.ok(open);assert.equal(open.status,'SHADOW_OPEN');
    await shadow.onPrice(symbol,Number(open.proposal.target)*1.01);
    await open.reload();assert.equal(open.status,'SHADOW_CLOSED');assert.equal(open.portfolio.closeReason,'TAKE_PROFIT');
    assert.equal(await db.Order.count(),ordersBefore);assert.equal(await db.Position.count(),positionsBefore);
    assert.equal(JSON.stringify((await db.Configuration.findByPk(bot.id)).champion),champion);
    console.log(JSON.stringify({shadow:open.status,netPnl:open.portfolio.netPnl,ordersCreated:0,positionsCreated:0,championUnchanged:true}));
  }finally{await bot.update({policy:originalPolicy,challenger:originalChallenger});market.stop();await db.sequelize.close();}
}
main().catch(error=>{console.error('Shadow smoke failed:',error.message);process.exitCode=1;});
