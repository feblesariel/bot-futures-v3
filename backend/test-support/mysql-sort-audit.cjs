const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const repo=path.resolve(__dirname,'../..'),root=path.resolve(process.argv[2]||''),port=Number(process.argv[3]);
assert.ok(root.startsWith(path.resolve(require('node:os').tmpdir())+path.sep)&&fs.existsSync(path.join(root,'owned-process-id.txt')),'explicit owned TEMP instance required');
assert.ok(port>1024&&port!==3306,'dedicated test port required');
const mysql=require(path.join(repo,'backend/node_modules/mysql2/promise'));
(async()=>{
 const connection=await mysql.createConnection({host:'127.0.0.1',port,user:'root',connectTimeout:2000});
 const [[server]]=await connection.query('SELECT @@datadir AS datadir, @@version AS version, @@sort_buffer_size AS sortBuffer');
 assert.equal(path.resolve(server.datadir),path.resolve(root,'data'),'verify isolated datadir before any write');
 const database='audit_v3_'+require('node:crypto').randomBytes(8).toString('hex');await connection.query('CREATE DATABASE '+database);await connection.end();
 const cfg=path.join(repo,'backend/src/config/index.js');require.cache[cfg]={id:cfg,filename:cfg,loaded:true,exports:{db:{host:'127.0.0.1',port,database,username:'root',password:''}}};
 const db=require(path.join(repo,'backend/src/models'));
 try{
  const initialized=await require(path.join(repo,'backend/src/services/schema')).initialize(db);await require(path.join(repo,'backend/src/services/schema')).verify(db);
  const {Op}=require(path.join(repo,'backend/node_modules/sequelize'));
  const scope=require(path.join(repo,'backend/src/services/measurement')).measurementWhere({mode:'PAPER',settlementAsset:'USDT',accountingPeriod:{generation:2}},'Opportunity');
  Object.assign(scope,{symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG'});
  const large={accountingPeriod:{generation:2},lifecycle:[{type:'SCORE_RECALCULATED',evidence:{large:'x'.repeat(300*1024)}}]};
  await db.Opportunity.bulkCreate(Array.from({length:80},(_,i)=>({mode:'PAPER',settlementAsset:'USDT',symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',status:i%2?'WATCHING':'EXPIRED',decisionHistory:large,opportunityKey:'large-'+i})));
  await db.Opportunity.create({mode:'LIVE',symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',status:'WATCHING',decisionHistory:large});
  await db.Opportunity.create({mode:'PAPER',settlementAsset:'USDT',symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',status:'WATCHING',decisionHistory:{accountingPeriod:{generation:3}}});
  await db.Opportunity.create({mode:'PAPER',settlementAsset:'USDT',symbol:'TESTUSDT',strategy:'BREAKOUT',direction:'LONG',status:'EXPIRED',decisionHistory:large});
  const active={...scope,status:['DETECTED','WATCHING','READY']},queries={};
  const capture=name=>sql=>{queries[name]=sql.replace(/^Executing \([^)]+\): /,'').replace(/;$/,'');};
  await db.Opportunity.max('id',{where:active,logging:capture('activeMax')});
  await db.Opportunity.max('id',{where:scope,logging:capture('lastMax')});
  await db.Opportunity.findOne({attributes:['id'],where:active,order:[['id','DESC']],logging:capture('oldId')});
  await db.Opportunity.findOne({where:active,order:[['id','DESC']],logging:capture('oldFull')});
  const index='idx_opportunities_mode_status_validUntil';
  const plans={},runs={};
  for(const [name,sql]of Object.entries(queries)){
   const [[plan]]=await db.sequelize.query('EXPLAIN FORMAT=JSON '+sql,{raw:true});plans[name]=JSON.parse(plan.EXPLAIN);
   const forced=sql.replace('AS `Opportunity`','AS `Opportunity` FORCE INDEX (`'+index+'`)');
   const [[fplan]]=await db.sequelize.query('EXPLAIN FORMAT=JSON '+forced,{raw:true});plans[name+'Forced']=JSON.parse(fplan.EXPLAIN);
   try{const [rows]=await db.sequelize.query(forced,{raw:true});runs[name+'Forced']={ok:true,result:rows.map(r=>r.max??r.id)};}catch(e){runs[name+'Forced']={ok:false,code:e.original?.code||e.code};}
  }
  assert.deepEqual(runs.activeMaxForced,{ok:true,result:[80]});assert.deepEqual(runs.lastMaxForced,{ok:true,result:[83]});
  for(const key of ['activeMax','activeMaxForced','lastMax','lastMaxForced'])assert.equal(JSON.stringify(plans[key]).includes('using_filesort'),false,key);
  assert.equal(runs.oldIdForced.code,'ER_OUT_OF_SORTMEMORY');assert.equal(runs.oldFullForced.code,'ER_OUT_OF_SORTMEMORY');
  const [[size]]=await db.sequelize.query('SELECT JSON_STORAGE_SIZE(decisionHistory) AS jsonBytes FROM Opportunities WHERE id=1');
  const result={server,initialized,indexes:(await db.sequelize.getQueryInterface().showIndex('Opportunities')).map(i=>({name:i.name,fields:i.fields.map(f=>f.attribute)})),size,queries,plans,runs};
  fs.writeFileSync(path.join(root,'mysql-evidence.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify({server,tables:initialized.tables,size,runs,filesorts:Object.fromEntries(Object.entries(plans).map(([k,v])=>[k,JSON.stringify(v).includes('"using_filesort":true')]))},null,2));
 }finally{await db.sequelize.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
