const path = require('node:path');
const modelPath = require.resolve('../src/models');
const configPath = require.resolve('../src/config');
const models = {};
// Integration fixtures that instantiate Binance must never open real shadow
// sockets. Shadow domain tests enable the service with injected fake transports.
process.env.TRADING_V3_SHADOW_FLOW='0';
// Unit tests cannot load the real Sequelize models, .env, DB or account.
// An unexpected persistence call fails immediately. Each case group runs isolated.
const db = new Proxy(models, { get(target, key) {
  if (key in target) return target[key];
  throw Error(`Unexpected database access in unit test: ${String(key)}`);
}});
require.cache[modelPath] = { id:modelPath,filename:modelPath,loaded:true,exports:db };
require.cache[configPath] = { id:configPath,filename:configPath,loaded:true,exports:{databaseLeaseReady:true,liveEnabled:false,staleMs:60000,recycleMs:0,reconcileMs:10000} };
function resetModels(values={}) { for(const key of Object.keys(models))delete models[key];Object.assign(models,values); }
function service(name) { return require(path.join(__dirname,'../src/services',name)); }
function row(values) { return {...values,async update(next){Object.assign(this,next);return this;},set(next){Object.assign(this,next);},toJSON(){const copy={...this};delete copy.update;delete copy.set;delete copy.toJSON;return copy;}}; }
const noNetwork = new Proxy({}, {get(target,key){throw Error(`Network/account access forbidden in unit test: ${String(key)}`);}});
module.exports={service,resetModels,row,noNetwork};
// Fixtures for NEW entries must explicitly use today's complete configuration.
// Historical positions use their own immutable snapshot data instead.
function currentPolicy(patch={}) {
  const {factoryPolicy,mergePolicy}=require('../src/services/policy'),base=factoryPolicy();
  const strategyPolicies=Object.fromEntries(Object.entries(base.strategyPolicies).map(([name,rules])=>[name,{...rules,...patch.strategyPolicies?.[name]}]));
  return mergePolicy({...base,...patch,strategyPolicies});
}
module.exports.currentPolicy=currentPolicy;
function currentConfiguration(values={}){
 const policy=values.policy||currentPolicy();
 return row({...values,policy,environmentPolicies:values.environmentPolicies||require('../src/services/shared-strategy-policy').initial(policy,values.settlementAsset||'USDT')});
}
module.exports.currentConfiguration=currentConfiguration;
row.configuration=currentConfiguration;

// Use the same domain file in the child, selecting one case group before registration.
// Keep individual assertions in their domain; no generated tests or result files.
function runIsolatedSuites(suites) {
  const assert = require('node:assert/strict');
  const selected = process.env.TRADING_V3_TEST_CASE;
  if (selected) {
    if (!Object.hasOwn(suites, selected)) throw Error('Unknown domain case: ' + selected);
    suites[selected]();
    return;
  }
  const { test } = require('node:test');
  const { spawn } = require('node:child_process');
  const filename = module.parent.filename;
  for (const name of Object.keys(suites)) test(name, { timeout: 180000 }, async context => {
    const env = { ...process.env, TRADING_V3_TEST_CASE: name };
    // The parent runner's V8 reporting channel belongs to its own child only.
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', filename], {
      env, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Abort must reap the nested node:test process tree on Windows as well.
    // A hung mock cannot hold the full validation runner open indefinitely.
    const abort=()=>{
      if(process.platform==='win32')require('node:child_process').spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      else child.kill();
    };
    context.signal.addEventListener('abort',abort,{once:true});
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    context.signal.removeEventListener('abort',abort);
    const count = output.match(/# tests (\d+)/)?.[1];
    assert.equal(code, 0, output);
    assert.ok(Number(count) > 0, 'The isolated case group must execute assertions');
    console.log(name + ': ' + count + ' tests passed');
  });
}
module.exports.runIsolatedSuites = runIsolatedSuites;
