const VERSION=require('./shared-strategy-parameters').version;
const fields=Object.freeze(['strategyPolicies','minRiskReward','minScore','opportunityTtlMinutes','symbolCooldownMinutes',
 'minimumEffectiveRiskFraction','strategyModel','strategyRevision','algorithmContract']);
const pick=policy=>Object.fromEntries(fields.map(key=>[key,structuredClone(policy[key])]));
const installed=bot=>bot.environmentPolicies?.sharedStrategies?.version===VERSION;
const fingerprint=value=>require('./score-snapshot').fingerprint(value);
const contract=policy=>({version:VERSION,values:pick(policy),fingerprint:fingerprint(pick(policy))});
const fault=(message,code)=>Object.assign(Error(message),{code,status:409,postNotSent:true});
function readiness(bot){
 if(!installed(bot))return {ready:false,code:'SHARED_STRATEGIES_ADOPTION_REQUIRED',message:'Adopte explícitamente las reglas compartidas en STOPPED antes de guardar, cambiar entorno o iniciar.'};
 const shared=bot.environmentPolicies.sharedStrategies,expected=fingerprint(shared.values),policies=[bot.policy,...['PAPER','LIVE'].map(mode=>bot.environmentPolicies[mode]?.policy).filter(Boolean)];
 const ready=(!shared.fingerprint||shared.fingerprint===expected)&&policies.every(policy=>fingerprint(pick(policy))===expected);
 return {ready,code:ready?null:'SHARED_STRATEGIES_DIVERGED',message:ready?null:'Las políticas estratégicas divergen. Revise y sincronice explícitamente en STOPPED.',fingerprint:expected};
}
function assertReady(bot){const state=readiness(bot);if(!state.ready)throw fault(state.message,state.code);return state;}
function initial(policy,asset='USDT'){
 const {factoryPolicy}=require('./policy'),shared=contract(policy);
 return {sharedStrategies:shared,PAPER:{policy:structuredClone(policy),settlementAsset:asset},LIVE:{policy:project({...factoryPolicy(),allocatedCapital:0},shared.values),settlementAsset:asset}};
}
function project(base,values){return require('./policy').mergePolicy({...base,...structuredClone(values)});}
function environments(bot,policy,mode=bot.mode,asset=bot.settlementAsset){
 assertReady(bot);
 const saved={...structuredClone(bot.environmentPolicies||{}),[bot.mode]:{policy:structuredClone(bot.policy),settlementAsset:bot.settlementAsset},
  [mode]:{policy:structuredClone(policy),settlementAsset:asset}};
 const values=pick(policy);saved.sharedStrategies=contract(policy);
 for(const key of ['PAPER','LIVE'])if(saved[key])saved[key].policy=project(saved[key].policy,values);
 return saved;
}
// Pure preview, never a read-time upgrade of a saved LIVE policy.
function preview(bot){
 const paper=bot.mode==='PAPER'?bot.policy:bot.environmentPolicies?.PAPER?.policy;
 if(!paper?.strategyPolicies)throw Object.assign(Error('Falta la configuración PAPER de referencia.'),{code:'PAPER_POLICY_REQUIRED',status:409});
 const {mergePolicy,factoryPolicy,policyFingerprint}=require('./policy');
 require('./strategy-policy-update').assertCurrent(paper);
 // Adoption shares the selected strategy verbatim. It does not reset user
 // parameters to today's defaults, authorize capital or rewrite historical data.
 const source=mergePolicy(paper);
 const values=pick(source),next=structuredClone(bot.environmentPolicies||{}),changes={};
 for(const mode of ['PAPER','LIVE']){
  const previous=mode===bot.mode?bot.policy:next[mode]?.policy||{...factoryPolicy(),allocatedCapital:0};
  const policy=project(previous,values);require('./policy-validation').validateRiskPolicy(policy,{allowUnallocatedCapital:true,mode});
  next[mode]={...next[mode],policy,settlementAsset:mode===bot.mode?bot.settlementAsset:next[mode]?.settlementAsset||bot.settlementAsset};
  changes[mode]=Object.fromEntries(fields.filter(key=>JSON.stringify(previous[key])!==JSON.stringify(policy[key])).map(key=>[key,{before:previous[key]??null,after:policy[key]}]));
 }
 next.sharedStrategies=contract(source);
 return {sourceMode:'PAPER',sourceFingerprint:policyFingerprint(paper),reviewFingerprint:fingerprint({policy:bot.policy,environments:bot.environmentPolicies||{},revision:bot.revision,mode:bot.mode}),revision:Number(bot.revision),mode:bot.mode,changes,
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
   if(request.sourceFingerprint!==candidate.sourceFingerprint||request.reviewFingerprint!==candidate.reviewFingerprint)throw fault('Alguna política cambió; revise nuevamente el preview de ambos entornos.','CONFIG_CONTEXT_CHANGED');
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
module.exports={VERSION,fields,pick,installed,project,environments,preview,synchronize,readiness,assertReady,initial};
