const NAME='016-fx-spot-ledger';
async function migrate(db,{dryRun=false}={}) {
  const qi=db.sequelize.getQueryInterface(),existing=new Set((await qi.showAllTables()).map(t=>String(t).toLowerCase()));
  const models=Object.entries(db).filter(([name])=>name.startsWith('Fx')).map(([,m])=>m),plan=[];
  for(const model of models){const table=model.getTableName();if(!existing.has(table.toLowerCase()))plan.push({action:'CREATE_TABLE',table});else{
    const columns=await qi.describeTable(table);for(const key of Object.keys(model.getAttributes()))if(!columns[key])throw Error(`FX schema conflict: ${table}.${key}; manual additive migration required.`);
  }}
  if(dryRun)return {name:NAME,destructive:false,plan};
  for(const model of models){const table=model.getTableName();if(!existing.has(table.toLowerCase()))await qi.createTable(table,model.getAttributes());
    const indexes=await qi.showIndex(table);for(const index of model.options.indexes)if(!indexes.some(i=>i.name===index.name))await qi.addIndex(table,index.fields,{...index});
  }
  const {defaults}=require('./policy');
  for(const mode of ['PAPER','LIVE']){await db.FxConfiguration.findOrCreate({where:{mode},defaults:{policy:defaults}});await db.FxEngineState.findOrCreate({where:{mode},defaults:{selected:mode==='PAPER'}});}
  await db.SchemaMigration.findOrCreate({where:{name:NAME}});return {name:NAME,destructive:false,plan};
}
module.exports={NAME,migrate};
