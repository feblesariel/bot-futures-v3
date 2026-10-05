const {test}=require('node:test'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const probe=path.resolve(__dirname,'../test-support/crash-order-probe.js');
for(const purpose of ['ENTRY','SL','TP','PARTIAL','CLOSE','SL_REPLACE'])for(const phase of ['BEFORE_POST','AFTER_ACCEPT','AFTER_ACK'])
test(`abrupt Node exit ${phase}/${purpose}: durable identity prevents repeated POST on restart`,()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'trading-v3-crash-ledger-')),filename=path.join(directory,'state.json');
  const run=phase=>spawnSync(process.execPath,[probe,filename,phase,purpose],{encoding:'utf8',timeout:5000,windowsHide:true});
  const crash=run(phase);assert.equal(crash.status,41,crash.stderr);
  const restart=run('RECOVER');assert.equal(restart.status,0,restart.stderr);
  const result=JSON.parse(restart.stdout.trim());assert.equal(result.posts,phase==='BEFORE_POST'?0:1);assert.equal(result.orders,1);
  if(phase==='BEFORE_POST')assert.equal(result.code,'ORDER_UNCERTAIN');else assert.equal(result.state,['SL','TP','SL_REPLACE'].includes(purpose)?'NEW':'FILLED');
});
