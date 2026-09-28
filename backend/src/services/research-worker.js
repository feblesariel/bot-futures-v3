const {parentPort,workerData,isMainThread}=require('node:worker_threads');
if(isMainThread)throw Error('Research computation must run in its worker.');
const {simulatePortfolio,walkForwardPortfolio,walkForward,localSensitivity}=require('./research');
try {
  const {datasets,policy,strategy,from,to,options}=workerData;
  const portfolio=simulatePortfolio(datasets,policy,strategy,from);
  const metrics={...portfolio.metrics,symbols:datasets.length,engine:portfolio.engine,rejectedByPortfolio:portfolio.decisions.filter(d=>d.status!=='EXECUTED').length,finalPortfolio:portfolio.portfolio,
    sensitivity:options.sensitivity?localSensitivity(datasets,policy,strategy,from,to):null,
    sharedWalkForward:options.walkForward?walkForwardPortfolio(datasets,policy,strategy,options):null,
    walkForward:options.walkForward?datasets.map(data=>({symbol:data.symbol,walkForward:walkForward(data.symbol,data.rows,policy,strategy,options,data.funding)})):[]};
  parentPort.postMessage({metrics,trades:portfolio.trades});
} catch(error){parentPort.postMessage({error:{message:error.message,stack:error.stack}});}
