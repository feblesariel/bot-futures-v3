const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const h=require('../../scripts/setup-helpers');
test('setup clean/repeat/manifest/lock/missing dependency: install only when needed; propagate install failures',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v3-setup-unit-')),calls=[];
  try{
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dependencies:{example:'1.0.0'}}));fs.writeFileSync(path.join(dir,'package-lock.json'),'{}');
    const dependency=path.join(dir,'node_modules','example','package.json');
    const run=(args)=>{calls.push(args[0]);if(args[0]==='ci'){fs.mkdirSync(path.dirname(dependency),{recursive:true});fs.writeFileSync(dependency,'{}');}else if(!fs.existsSync(dependency))throw Error('npm ls: missing example');};
    assert.equal(h.ensureDependencies(dir,{run}).installed,true);assert.deepEqual(calls,['ci','ls']);
    assert.equal(h.ensureDependencies(dir,{run}).installed,false);assert.deepEqual(calls,['ci','ls','ls']);
    fs.appendFileSync(path.join(dir,'package-lock.json'),'\n');assert.equal(h.ensureDependencies(dir,{run}).installed,true);
    fs.unlinkSync(dependency);assert.equal(h.ensureDependencies(dir,{run}).installed,true);
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dependencies:{example:'1.1.0'}}));assert.equal(h.ensureDependencies(dir,{run}).installed,true);
    fs.appendFileSync(path.join(dir,'package-lock.json'),'\n');assert.throws(()=>h.ensureDependencies(dir,{run:()=>{throw Error('installation failure');}}),/installation failure/);
  }finally{assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true});}
});
test('root npm install has no recursive lifecycle; setup remains the canonical install command',()=>{
  const p=require('../../package.json'),lock=require('../../package-lock.json');assert.equal(p.scripts.postinstall,undefined);assert.equal(p.scripts['install:all'],undefined);assert.equal(lock.packages[''].hasInstallScript,undefined);assert.equal(p.scripts.setup,'node scripts/setup.js');
});
test('unavailable configured MySQL fails clearly without provisioning or changing secrets',async()=>{
  const original=h.mysql;const {prepareMySql}=require('../../scripts/setup');let reads=0;
  const config={DB_HOST:'127.0.0.1',DB_PORT:'1',DB_NAME:'existing',DB_USER:'v3user',DB_PASSWORD:'fixture-secret'};
  h.mysql=()=>({createConnection:async()=>{reads++;throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});}});
  try{await assert.rejects(prepareMySql(config),/MySQL 8\+ is required/);assert.equal(reads,1);assert.equal(config.DB_PASSWORD,'fixture-secret');}finally{h.mysql=original;}
});
