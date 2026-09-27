const assert=require('node:assert/strict');
const db=require('../src/models');
const {PortfolioRiskEngine}=require('../src/services/portfolio');

async function main(){
  if(process.env.SMOKE_ALLOW_PAPER_DB!=='1')throw Error('Run only against an isolated PAPER test database.');
  await db.sequelize.authenticate();
  const bot=await db.Configuration.findOne({where:{singletonKey:1}});assert.equal(bot.mode,'PAPER');
  const risk=new PortfolioRiskEngine();let created;
  try{
    const normal=await risk.state('PAPER',bot.policy,5000,[]);assert.equal(normal.state,'NORMAL');
    const noCompound=await risk.state('PAPER',{...bot.policy,autoCompound:false},6000,[]);assert.ok(noCompound.riskBasis<=5000);
    created=await db.Position.create({mode:'PAPER',symbol:'SMOKEUSDT',side:'LONG',status:'CLOSED',closedAt:new Date(),netPnl:-200,managedByBot:true});
    const locked=await risk.state('PAPER',bot.policy,5000,[]);assert.equal(locked.state,'RISK_LOCKED');assert.ok(locked.availableRisk>=0);
    console.log(JSON.stringify({normal:normal.state,noCompoundBasis:noCompound.riskBasis,dailyLossState:locked.state,dayNet:locked.dayNet}));
  }finally{if(created)await db.Position.destroy({where:{id:created.id,symbol:'SMOKEUSDT',mode:'PAPER'}});await risk.state('PAPER',bot.policy,5000,[]).catch(()=>{});await db.sequelize.close();}
}
main().catch(error=>{console.error('Risk smoke failed:',error.message);process.exitCode=1;});
