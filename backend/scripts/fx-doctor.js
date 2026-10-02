// Read-only operational QA. No initialize(), PLAY, funding, orders, migrations or Telegram.
const db=require('../src/models'),cfg=require('../src/config');
const FxEngine=require('../src/services/fx/engine'),Secrets=require('../src/services/secrets');
async function main(){
 const fx=new FxEngine(db,new Secrets(),{liveEnabled:cfg.fxLiveEnabled,leaseReady:()=>false});fx.closed=true;
 let server;const result={at:new Date().toISOString(),readOnly:true,financialStarts:0,orderPosts:0};
 try {
  fx.p=(await fx.config()).policy;await fx.market.start(fx.p);
  await new Promise(r=>setTimeout(r,15000));
  const books=fx.market.views();result.market=fx.market.snapshot(fx.p);result.symbols=[...fx.market.graph.symbols.values()].map(s=>({symbol:s.symbol,base:s.baseAsset,quote:s.quoteAsset,status:s.status,permissionSets:s.permissionSets,filters:s.filters.filter(f=>['PRICE_FILTER','LOT_SIZE','MARKET_LOT_SIZE','NOTIONAL','MIN_NOTIONAL','PERCENT_PRICE','PERCENT_PRICE_BY_SIDE'].includes(f.filterType))}));result.routes=fx.market.graph.routes.map(r=>r.assets);result.books=[...books].map(([symbol,b])=>({symbol,ready:b.ready,id:b.lastUpdateId,receivedAt:b.at,exchangeAt:b.eventAt,bid:b.bids[0],ask:b.asks[0]}));
  if(process.argv.includes('--private'))try{await fx.refreshPrivate(fx.p,{force:true});result.private={state:'READ_ONLY_OK',spotPermission:true,capital100Available:Number(fx.balances.USDT?.free||0)>=100,commissionRates:fx.executor.feeCache};}catch(e){result.private={state:'BLOCKED',code:e.code,message:e.message};}
  const express=require('express'),app=express();app.use((req,res,next)=>req.method==='GET'?next():res.sendStatus(405));app.use('/api/fx',require('../src/services/fx/routes')(fx));app.use((e,req,res,next)=>res.status(e.status||500).json({code:e.code,message:e.message}));server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
  result.api={};for(const path of ['/api/fx/status','/api/fx/config','/api/fx/preview','/api/fx/cycles']){const r=await fetch(origin+path);const body=await r.json();result.api[path]={http:r.status,mode:body.mode,state:body.state,ready:body.ready,total:body.total,...(path.endsWith('/preview')?{target:body.target,markets:body.markets,checks:body.checks}:{})};if(r.status!==200)process.exitCode=1;}
  result.contexts=(await db.FxEngineState.findAll({attributes:['mode','state','bootstrapState','authorizedCapital']})).map(r=>r.toJSON());
  const health=await (await fetch('http://127.0.0.1:'+cfg.port+'/health')).json();result.runningBackend={futures:typeof health.engine==='string'?health.engine:health.engine?.state||health.state,fxCodeLoaded:!!health.fx};
  console.log(JSON.stringify(result,null,2));
 }finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await fx.shutdown();await db.sequelize.close();}
}
main().catch(e=>{console.error(JSON.stringify({code:e.code||'FX_DOCTOR_ERROR',message:e.message}));process.exitCode=1;});
