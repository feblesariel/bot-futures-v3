const assert=require('node:assert/strict');
const db=require('../src/models');
const cfg=require('../src/config');
const Events=require('../src/services/events');
const Secrets=require('../src/services/secrets');
const Binance=require('../src/services/binance');
const Telegram=require('../src/services/telegram');
const Engine=require('../src/services/engine');

async function main(){
  if(process.env.SMOKE_ALLOW_PAPER_DB!=='1')throw Error('This script writes PAPER history. Set SMOKE_ALLOW_PAPER_DB=1 only for an isolated test database.');
  if(cfg.liveEnabled)throw Error('Disable LIVE_AUTONOMOUS_ENABLED before PAPER smoke.');
  await db.sequelize.authenticate();
  const bot=await db.Configuration.findOne({where:{singletonKey:1}});
  assert.equal(bot.mode,'PAPER');
  const originalState=bot.state;
  const events=new Events(),binance=new Binance(new Secrets(),events),engine=new Engine(binance,events,new Telegram(events));
  for(const method of ['submit','configure','cancel'])binance[method]=()=>{throw Error(`PAPER attempted private Binance ${method}`);};
  const result=[];
  try{
    await bot.update({state:'RUNNING'});
    await engine.universe.refresh(bot.policy);
    engine.marketState='CONNECTED';
    for(const [symbol,direction] of [['BTCUSDT','LONG'],['ETHUSDT','SHORT']]){
      assert.ok(engine.universe.get(symbol)?.eligible,`${symbol} eligible`);
      await engine.market.hydrate(symbol);
      engine.market.last.set(symbol,Date.now());
      const features=engine.market.features(symbol),market=engine.universe.get(symbol),entry=features['5m'].close;
      const stop=direction==='LONG'?entry*.985:entry*1.015,target=direction==='LONG'?entry*1.03:entry*.97;
      engine.features.set(symbol,features);
      engine.regimes.set(symbol,{name:'TEST',confidence:80});
      const op={symbol,strategy:'PAPER_TEST',direction,regime:'TEST',regimeConfidence:80,entryReference:entry,invalidationPrice:stop,stopPrice:stop,stopDistancePct:1.5,targetCandidates:[target],expectedRR:2,volatility:features['5m'].atrPct,volatilitySuitability:85,liquidity:market.quoteVolume,funding:market.funding,spreadPct:market.spreadPct,reasons:['Smoke test PAPER con precio REST público actual.'],risks:['Prueba PAPER.'],warnings:[],features,featuresSnapshot:features,setupQuality:90,structureQuality:90,momentumQuality:90,score:85,scoreBreakdown:{test:85},timestamp:Date.now(),validUntil:Date.now()+300000};
      await engine.decide(op);
      const position=await db.Position.findOne({where:{mode:'PAPER',symbol,status:'OPEN_PROTECTED'},order:[['id','DESC']]});
      assert.ok(position,`${symbol} opened`);
      for(const field of ['entryPrice','quantity','notional','margin','stopPrice','targetPrice','plannedRiskUsd'])assert.ok(Number(position[field])>0,`${symbol}.${field}`);
      assert.equal(await db.Order.count({where:{positionId:position.id,mode:'PAPER'}}),3);
      result.push({symbol,direction,positionId:position.id,entry:Number(position.entryPrice),quantity:Number(position.quantity),riskUsd:Number(position.plannedRiskUsd),status:position.status});
    }
    assert.equal(await db.Position.count({where:{mode:'PAPER',status:'OPEN_PROTECTED'}}),2);
    const btc=await db.Position.findByPk(result[0].positionId),eth=await db.Position.findByPk(result[1].positionId);
    await engine.exits.onPrice('BTCUSDT',Number(btc.targetPrice)*1.001);
    await engine.exits.onPrice('ETHUSDT',Number(eth.stopPrice)*1.001);
    await btc.reload();await eth.reload();
    assert.equal(btc.status,'CLOSED');assert.equal(btc.closeReason,'TAKE_PROFIT');
    assert.equal(eth.status,'CLOSED');assert.equal(eth.closeReason,'STOP_LOSS');
    assert.ok(Number(btc.fees)>0&&Number(eth.fees)>0);
    assert.ok(Number(btc.netPnl)<Number(btc.grossPnl));
    assert.ok(Number(eth.netPnl)<Number(eth.grossPnl));
    const history=await db.Position.count({where:{mode:'PAPER',status:'CLOSED'}});
    console.log(JSON.stringify({source:'public Binance REST candles; WS not injected',opened:result,closed:[{symbol:'BTCUSDT',reason:btc.closeReason,netPnl:Number(btc.netPnl),fees:Number(btc.fees)},{symbol:'ETHUSDT',reason:eth.closeReason,netPnl:Number(eth.netPnl),fees:Number(eth.fees)}],history},null,2));
  }finally{await bot.update({state:originalState});engine.market.stop();await db.sequelize.close();}
}
main().catch(error=>{console.error('PAPER smoke failed:',error.message);process.exitCode=1;});
