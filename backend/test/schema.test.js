const {test}=require('node:test');
const assert=require('node:assert/strict');
const {initialize,verify}=require('../src/services/schema');

test('canonical initialization creates an empty schema once, seeds stopped PAPER, and refuses incompatible columns',async()=>{
  const tables=new Map(),indexes=new Map(),configurations=[];
  const qi={
    showAllTables:async()=>[...tables.keys()],
    createTable:async(name,attributes)=>{assert.equal(tables.has(name),false);tables.set(name,{...attributes});indexes.set(name,[]);},
    describeTable:async name=>tables.get(name),
    showIndex:async name=>indexes.get(name),
    addIndex:async(name,fields,options)=>indexes.get(name).push({...options,fields}),
  };
  const model=(name,attributes)=>({getTableName:()=>name,getAttributes:()=>attributes,options:{indexes:[]}});
  const db={sequelize:{getQueryInterface:()=>qi},Configuration:{...model('Configurations',{id:{},policy:{}}),findOrCreate:async({where,defaults})=>{
    if(!configurations.length)configurations.push({...where,...defaults});return [configurations[0],configurations.length===1];
  }},Position:model('Positions',{id:{},mode:{},status:{},symbol:{},closedAt:{}})};
  await initialize(db);await initialize(db);await verify(db);
  assert.equal(tables.size,2);assert.equal(configurations.length,1);
  assert.equal(configurations[0].mode,'PAPER');assert.equal(configurations[0].state,'STOPPED');
  assert.equal(configurations[0].paperBalance,0);assert.equal(configurations[0].policy.riskProfile,'BALANCED');
  assert.equal(indexes.get('Positions').length,2);
  delete tables.get('Configurations').policy;
  await assert.rejects(initialize(db),/incompatible/);await assert.rejects(verify(db),/incompatible/);
  assert.equal(tables.get('Configurations').policy,undefined,'no destructive implicit schema repair');
});
