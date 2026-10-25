// Explicit critical selection. Does NOT replace the complete backend suite.
// All tests use model/config mocks and offline exchange transports.
const {spawn}=require('node:child_process'),path=require('node:path'),os=require('node:os');
const groups={
 'startup':['startup'],
 'execution':['final-entry-dispatch-gate','execution','live-order-resolution','live-reconciliation-health','live-start-order-safety','live-start-reconciliation','manual-binance-intervention','partial-break-even','stop-idempotency','stop-replacement'],
 'accounting-learning-history':['accounting-invariants','capital-continuity','live-commissions'],
 'alpha-engine':['risk','risk-profile-transition','exits'],
 'engine-recovery':['market-selective-recovery','engine-recovery','decision-persistence-incident','live-operational-recovery','process-crash','resilience-chaos','resilience-crash'],
};
const files=['market-restart','market-rest-freshness','binance-http-safety','live-safety-matrix','pullback-price-persistence','shared-policy-persistence','entry-consistency','watch-admission','pullback-recovery','unified-admission','stable-paper-flow','depth-sizing','automatic-margin','quantization',
 'entry-window','parity','stage2-regressions','intraday-management','intraday-net-outcome','structural-objectives','pullback-eligibility'];
const env={...process.env,DOTENV_CONFIG_PATH:path.join(__dirname,'NO_ACTIVE_ENV'),DB_HOST:'127.0.0.1',DB_PORT:'1',DB_NAME:'ISOLATED_ONLY',DB_USER:'offline',DB_PASSWORD:'offline',
 APP_MASTER_KEY:'0'.repeat(64),SESSION_SECRET:'offline-only',LIVE_AUTONOMOUS_ENABLED:'false',TRADING_V3_SHADOW_FLOW:'0'};
async function run(args,selected){
 return new Promise((resolve,reject)=>{
  const childEnv={...env};delete childEnv.TRADING_V3_TEST_CASE;delete childEnv.NODE_TEST_CONTEXT;if(selected)childEnv.TRADING_V3_TEST_CASE=selected;
  const child=spawn(process.execPath,['--test','--test-concurrency=1',...args],{cwd:path.resolve(__dirname,'..'),env:childEnv,windowsHide:true,stdio:'inherit'});
  try{os.setPriority(child.pid,os.constants.priority.PRIORITY_LOW);}catch{}
  child.once('error',reject);child.once('close',resolve);
 });
}
(async()=>{
 let failures=0;
 if(await run(files.map(file=>'test/'+file+'.test.js')))failures++;
 for(const [file,names]of Object.entries(groups))for(const name of names){
  process.stdout.write('\nCRITICAL GROUP '+name+'\n');if(await run(['test/'+file+'.test.js'],name))failures++;
 }
 process.stdout.write('\nCRITICAL_SELECTION_FAILED_GROUPS='+failures+'\n');process.exitCode=failures?1:0;
})().catch(error=>{process.stderr.write(String(error.stack)+'\n');process.exitCode=1;});
