const {parentPort,workerData,isMainThread}=require('node:worker_threads');
if(isMainThread)throw Error('Research computation must run in its worker.');
const {simulatePortfolio,walkForwardPortfolio,walkForward,researchSensitivity,compareVersions}=require('./research');
const {outcomeAnalysis,scannerRecall}=require('./research-analysis');
try {
  const {datasets,policy,strategy,from,to,options}=workerData;
  const portfolio=simulatePortfolio(datasets,policy,strategy,from);
  const metrics={strategyEngineVersion:policy.strategyEngineVersion,versionComparison:options.compareVersions?compareVersions(datasets,policy,strategy,from,to,options):null,...portfolio.metrics,symbols:datasets.length,engine:portfolio.engine,rejectedByPortfolio:portfolio.decisions.filter(d=>d.status!=='EXECUTED').length,finalPortfolio:portfolio.portfolio,
    sensitivity:options.sensitivity?researchSensitivity(datasets,policy,strategy,from,to,options.researchFamilies || ['TREND_PULLBACK']):null,
    outcomeAnalysis:outcomeAnalysis(portfolio.trades,policy.allocatedCapital),openAtEnd:portfolio.openAtEnd,caveats:portfolio.caveats,
    scannerRecall:options.scannerPanel?scannerRecall(options.scannerPanel):{status:'NOT_EVALUATED',reason:'No se aportó un panel ampliado contemporáneo Top50.'},
    sharedWalkForward:options.walkForward?walkForwardPortfolio(datasets,policy,strategy,options):null,
    walkForward:options.walkForward?datasets.map(data=>({symbol:data.symbol,walkForward:walkForward(data.symbol,data.rows,policy,strategy,options,data.funding)})):[]};
  parentPort.postMessage({metrics,trades:portfolio.trades});
} catch(error){parentPort.postMessage({error:{message:error.message,stack:error.stack}});}
