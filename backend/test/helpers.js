const path = require('node:path');
const modelPath = require.resolve('../src/models');
const configPath = require.resolve('../src/config');
const models = {};
// Unit tests cannot load the real Sequelize models, .env, DB or account.
// An unexpected persistence call fails immediately. Each file runs isolated.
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
