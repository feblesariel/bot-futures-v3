const execFile=require('node:util').promisify(require('node:child_process').execFile);
const path=require('node:path');
async function metadata(policy,bot,now=Date.now()){
  const context={policyFingerprint:policy.policyFingerprint,algorithmContract:require('./algorithm-contract'),mode:bot.mode,settlementAsset:bot.settlementAsset,startedAt:new Date(now).toISOString()};
  const cwd=path.resolve(__dirname,'../../..');let gitCommit=null,gitDirty=null,gitReason=null;
  try{const [commit,status]=await Promise.all([execFile('git',['rev-parse','HEAD'],{cwd,windowsHide:true,timeout:1000,encoding:'utf8'}),execFile('git',['status','--porcelain'],{cwd,windowsHide:true,timeout:1000,encoding:'utf8'})]);gitCommit=commit.stdout.trim();gitDirty=Boolean(status.stdout.trim());}catch{gitReason='GIT_UNAVAILABLE';}
  return {packageVersion:require('../../package.json').version,runtimeBuild:process.env.TRADING_V3_BUILD||'MICRO_ENTRY_V1',gitCommit,gitDirty,gitReason,...context};
}
module.exports={metadata};
