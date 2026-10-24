const VERSION=require('./shared-strategy-parameters').version;
const fields=Object.freeze(['strategyPolicies','minRiskReward','minScore','opportunityTtlMinutes','symbolCooldownMinutes',
 'minimumEffectiveRiskFraction','strategyModel','strategyRevision','algorithmContract']);
const pick=policy=>Object.fromEntries(fields.map(key=>[key,structuredClone(policy[key])]));
const installed=bot=>bot.environmentPolicies?.sharedStrategies?.version===VERSION;
function project(base,values){return require('./policy').mergePolicy({...base,...structuredClone(values)});}
function environments(bot,policy,mode=bot.mode,asset=bot.settlementAsset){
 const saved={...structuredClone(bot.environmentPolicies||{}),[bot.mode]:{policy:structuredClone(bot.policy),settlementAsset:bot.settlementAsset},
  [mode]:{policy:structuredClone(policy),settlementAsset:asset}};
 if(!installed(bot))return saved;
 const values=pick(policy);saved.sharedStrategies={version:VERSION,values};
 for(const key of ['PAPER','LIVE'])if(saved[key])saved[key].policy=project(saved[key].policy,values);
 return saved;
}
// Pure preview, never a read-time upgrade of a saved LIVE policy.
function preview(bot){
 const paper=bot.mode==='PAPER'?bot.policy:bot.environmentPolicies?.PAPER?.policy;
 if(!paper?.strategyPolicies)throw Object.assign(Error('Falta la configuración PAPER de referencia.'),{code:'PAPER_POLICY_REQUIRED',status:409});
 const {mergePolicy,factoryPolicy,policyFingerprint}=require('./policy'),defaults=factoryPolicy();
 const strategies=Object.fromEntries(Object.entries(defaults.strategyPolicies).map(([name,rules])=>[name,{...rules,...paper.strategyPolicies[name],
  ...require('./strategy-profit-plan').plans[name],minScore:require('./shared-strategy-parameters').minScores[name]}]));
 const source=mergePolicy({...paper,strategyPolicies:strategies,strategyModel:defaults.strategyModel,strategyRevision:defaults.strategyRevision,
  minRiskReward:defaults.minRiskReward,minimumEffectiveRiskFraction:defaults.minimumEffectiveRiskFraction});
 const values=pick(source),next=structuredClone(bot.environmentPolicies||{}),changes={};
 for(const mode of ['PAPER','LIVE']){
  const previous=mode===bot.mode?bot.policy:next[mode]?.policy||{...factoryPolicy(),allocatedCapital:0};
  const policy=project(previous,values);require('./policy-validation').validateRiskPolicy(policy,{allowUnallocatedCapital:true,mode});
  next[mode]={...next[mode],policy,settlementAsset:mode===bot.mode?bot.settlementAsset:next[mode]?.settlementAsset||bot.settlementAsset};
  changes[mode]=Object.fromEntries(fields.filter(key=>JSON.stringify(previous[key])!==JSON.stringify(policy[key])).map(key=>[key,{before:previous[key]??null,after:policy[key]}]));
 }
 next.sharedStrategies={version:VERSION,values};
 return {sourceMode:'PAPER',sourceFingerprint:policyFingerprint(paper),revision:Number(bot.revision),mode:bot.mode,changes,
  policy:next[bot.mode].policy,environmentPolicies:next,financialReset:false};
}
async function synchronize(engine,request={}){
 const fault=(text,code)=>Object.assign(Error(text),{status:409,code,postNotSent:true});
 if(request.confirmation!=='SYNC SHARED STRATEGIES')throw fault('Confirme la sincronización estratégica revisada.','CONFIRMATION_REQUIRED');
 const busy=()=>engine.starting||engine.startPromise||engine.stopping||engine.closeAll?.busy||engine.execution?.lock||engine.execution?.closing?.size||
  engine.manualPositionActions||engine.decisionBusy||engine.scanPromise||engine.decidePromise||engine.maintenancePromise||engine.databaseBlocked;
 const db=require('../models'),cfg=require('../config');
 if(engine.contextBusy||busy()||cfg.databaseLeaseReady!==true)throw fault('El contexto no está disponible para mantenimiento.','CONTEXT_BUSY');
 engine.contextBusy=true;
 try{
  const result=await db.sequelize.transaction(async transaction=>{
   const bot=await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
   if(bot.state!=='STOPPED')throw fault('La sincronización requiere STOPPED.','ENGINE_MUST_STOP');
   if(request.mode!==bot.mode||Number(request.revision)!==Number(bot.revision))throw fault('La configuración cambió.','CONFIG_CONTEXT_CHANGED');
   if(await db.Position.count({where:{managedByBot:true,status:['PENDING_ENTRY','OPEN_UNPROTECTED','OPEN_PROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED']},transaction}))
    throw fault('Espere a resolver las posiciones propias de ambos modos.','MANAGED_POSITION_OPEN');
   const live=require('./live-execution-state'),orders=await db.Order.findAll({where:{...live.pendingWhere,mode:['PAPER','LIVE']},transaction});
   if(orders.some(order=>live.unresolved(order)||order.status==='ACTIVE'))throw fault('Hay órdenes propias sin resolver.','UNRESOLVED_ORDERS');
   const candidate=preview(bot);
   if(request.sourceFingerprint!==candidate.sourceFingerprint)throw fault('La referencia PAPER cambió; revise nuevamente el preview.','CONFIG_CONTEXT_CHANGED');
   if(busy()||cfg.databaseLeaseReady!==true)throw fault('El estado operativo cambió.','CONTEXT_BUSY');
   const revision=Number(bot.revision)+1;
   await bot.update({policy:candidate.policy,environmentPolicies:candidate.environmentPolicies,revision},{transaction});
   await db.Event.create({mode:bot.mode,type:'SHARED_STRATEGIES_SYNCHRONIZED',level:'INFO',message:'Reglas estratégicas comunes adoptadas explícitamente; capital, perfiles y snapshots conservados.',
    metadata:{version:VERSION,sourceMode:'PAPER',sourceFingerprint:candidate.sourceFingerprint,revision,changedFields:fields,financialReset:false}},{transaction});
   if(busy()||cfg.databaseLeaseReady!==true)throw fault('El estado operativo cambió.','CONTEXT_BUSY');
   return {success:true,mode:bot.mode,state:bot.state,revision,financialReset:false};
  });
  const contexts=[...(engine.strategies?.contexts?.values()||[])].map(c=>[c,c.cooldownUntil]);engine.strategies?.invalidate();
  for(const [c,until]of contexts)if(until>Date.now())c.setCooldown(until);
  engine.opportunities?.clear();engine.policyCache=null;engine.cachedLearning=null;engine.entryAdmissionEpoch=(engine.entryAdmissionEpoch||0)+1;
  return result;
 }finally{engine.contextBusy=false;}
}
module.exports={VERSION,fields,pick,installed,project,environments,preview,synchronize};
