const db=require('../models');
const {randomUUID}=require('node:crypto');
const {orderClientId}=require('./live-orders');
const {validateStopImprovement,stopTick}=require('./stop-improvement');
const terminal=new Set(['NEW_STOP_CONFIRMED','OLD_STOP_RESTORED','REPLACE_REJECTED']);
const active=p=>p.thesis?.stopReplacement?.version===2&&!terminal.has(p.thesis.stopReplacement.state);
async function phase(execution,p,state,extra={},values={}){
 const started=performance.now();
 await execution.paperTransaction(async transaction=>{
  const current=await db.Position.findByPk(p.id,{transaction,lock:transaction.LOCK.UPDATE});
  const intent={...current.thesis.stopReplacement,...extra,state};
  const changes={...values,thesis:{...current.thesis,stopReplacement:intent}};
  await current.update(changes,{transaction});Object.assign(p,changes);
 });
 require('./technical-metrics').metrics.observe('paperStopPhase.'+state,performance.now()-started);
 try{await execution.events?.add('SL_REPLACE_STATE',p.symbol+': '+state,state==='MANUAL_REVIEW_REQUIRED'?'ERROR':'INFO',{positionId:p.id,mode:'PAPER',state});}
 catch{execution.paperStopAuditFailures=(execution.paperStopAuditFailures||0)+1;}
}
function fresh(mark){const age=Date.now()-Number(mark?.receivedAt??mark?.at??mark?.observedAt);return Number(mark?.price)>0&&age>=0&&age<=require('../config').staleMs;}
async function recover(execution,p,mark=execution.paperStopMark?.(p.symbol)){
 if(!active(p))return false;
 execution.paperStopRecovery ||= new Map();
 execution.paperStopRecovery.set(p.id,p.symbol);
 if(!fresh(mark)){execution.paperStopRecovery.set(p.id,p.symbol);return false;}
 const intent=p.thesis.stopReplacement;
 if(Number(intent.retryAt)>Date.now())return false;
 const old=await db.Order.findOne({where:{mode:'PAPER',positionId:p.id,clientOrderId:intent.oldClientOrderId}});
 if(!old)throw Object.assign(Error('Original paper stop missing'),{code:'PROTECTION_FAILED'});
 if(['PREPARED','OLD_STOP_CANCEL_PENDING'].includes(intent.state)){
  await phase(execution,p,'OLD_STOP_CANCEL_PENDING');
  const cancelStarted=performance.now();
  await execution.paperTransaction(async transaction=>{await old.update({status:'CANCELED'},{transaction});});
  const confirmed=await db.Order.findOne({where:{mode:'PAPER',positionId:p.id,clientOrderId:old.clientOrderId}});
  if(confirmed?.status!=='CANCELED')throw Object.assign(Error('Paper cancellation unconfirmed'),{code:'ORDER_UNCERTAIN'});
  require('./technical-metrics').metrics.observe('paperStopCancellationConfirmed',performance.now()-cancelStarted);
  await phase(execution,p,'OLD_STOP_CANCELLED',{unprotectedSince:Date.now()},{status:'OPEN_UNPROTECTED',currentStop:null});
 }
 // A committed ACTIVE row proves a prior simulated submit, including restart.
 const existing=p.thesis.stopReplacement.clientOrderId?await db.Order.findOne({where:{mode:'PAPER',positionId:p.id,clientOrderId:p.thesis.stopReplacement.clientOrderId}}):null;
 if(existing?.status==='ACTIVE')return finish(execution,p,existing,p.thesis.stopReplacement.restoring===true);
 let last;
 for(let attempt=0;attempt<3;attempt++){
  const restoring=attempt===2,target=Number(restoring?intent.oldStopPrice:intent.newStop);
  if(!(target>0&&(p.side==='LONG'?target<mark.price:target>mark.price)))continue;
  const id=orderClientId(p,'SL_REPLACE','P'+attempt+'_'+intent.revision);
  await phase(execution,p,'NEW_STOP_SUBMITTING',{clientOrderId:id,attempt:attempt+1,restoring});
  try{
   const order=await execution.paperTransaction(async transaction=>{
    const [local]=await db.Order.findOrCreate({where:{clientOrderId:id},defaults:{mode:'PAPER',positionId:p.id,symbol:p.symbol,kind:'SL',status:'PREPARED',side:p.side==='LONG'?'SELL':'BUY',quantity:p.remainingQuantity,filledQuantity:0,stopPrice:target,workingType:'MARK_PRICE' },transaction});
    if(!['PREPARED','ACTIVE'].includes(local.status))throw Error('Invalid paper stop intent');
    await local.update({status:'ACTIVE'},{transaction});return local;
   });
   return finish(execution,p,order,restoring);
  }catch(error){last=error;}
 }
 await phase(execution,p,'MANUAL_REVIEW_REQUIRED',{errorCode:last?.code||'PAPER_PROTECTION_FAILED',retryAt:Date.now()+3000},{status:'OPEN_UNPROTECTED',currentStop:null});
 execution.paperStopRecovery.set(p.id,p.symbol);
 throw Object.assign(Error('Paper stop replacement failed'),{code:'PROTECTION_FAILED'});
}
async function finish(execution,p,order,restoring){
 const confirmed=await db.Order.findOne({where:{mode:'PAPER',positionId:p.id,clientOrderId:order.clientOrderId}});
 if(confirmed?.status!=='ACTIVE')throw Object.assign(Error('Paper protection unconfirmed'),{code:'PROTECTION_FAILED'});
 const price=Number(confirmed.stopPrice),intent=p.thesis.stopReplacement,at=new Date().toISOString();
 await phase(execution,p,restoring?'OLD_STOP_RESTORED':'NEW_STOP_CONFIRMED',{resolvedAt:at,confirmedStop:price},{
  status:'OPEN_PROTECTED',currentStop:price,
  plannedRiskUsd:Math.max(0,(Number(p.entryPrice)-price)*(p.side==='LONG'?1:-1))*Number(p.remainingQuantity),
  exitState:{...p.exitState,...(!restoring&&intent.reason==='BREAK_EVEN'?{breakEven:{...p.exitState?.breakEven,applied:true,stopPrice:price,at}}:{}),stopUpdates:[...(p.exitState?.stopUpdates||[]),{price,reason:restoring?'RESTORE_PREVIOUS_STOP':intent.reason,at}]}
 });
 execution.paperStopRecovery?.delete(p.id);
 if(!restoring&&intent.reason==='BREAK_EVEN'){
  const partialAt=Date.parse(p.exitState?.breakEven?.eligibleAt);
  if(Number.isFinite(partialAt))require('./technical-metrics').metrics.observe('partialToBeProtectionConfirmed',Math.max(0,Date.now()-partialAt));
 }
 return true;
}
async function replace(execution,position,next,reason,mark){
 if(execution.closing.has(position.id))return false;
 execution.closing.add(position.id);
 try{
  const p=await db.Position.findByPk(position.id);
  if(p?.mode!=='PAPER'||!p.managedByBot||p.status!=='OPEN_PROTECTED'||active(p)||!fresh(mark))return false;
  if(reason==='BREAK_EVEN'&&p.partialTaken!==true)return false;
  const rules=p.policySnapshot?.strategyPolicies?.[p.strategy];
  if(reason==='BREAK_EVEN'&&rules&&Object.hasOwn(rules,'breakEvenEnabled')&&
    !require('./stop-improvement').breakEvenEligible(p,-Infinity,rules))return false;
  const validation=validateStopImprovement(p,next,{markPrice:mark.price,tick:stopTick(p),filters:p.exchangeSnapshot?.filters||[]});
  if(!validation.accepted)return false;
  const old=await db.Order.findOne({where:{mode:'PAPER',positionId:p.id,kind:'SL',status:'ACTIVE'}});
  if(!old?.clientOrderId)throw Object.assign(Error('No identified active paper stop'),{code:'PROTECTION_FAILED'});
  const revision=randomUUID();
  const reserved=await execution.paperTransaction(async transaction=>{
   const current=await db.Position.findByPk(p.id,{transaction,lock:transaction.LOCK.UPDATE});
   if(current?.status!=='OPEN_PROTECTED'||active(current)||!validateStopImprovement(current,next,{markPrice:mark.price,tick:stopTick(current),filters:current.exchangeSnapshot?.filters||[]}).accepted)return false;
   await current.update({thesis:{...current.thesis,stopReplacement:{version:2,revision,state:'PREPARED',at:new Date().toISOString(),clientOrderId:orderClientId(current,'SL_REPLACE','P0_'+revision),oldClientOrderId:old.clientOrderId,oldStopPrice:old.stopPrice,newStop:validation.next,reason}}},{transaction});
   Object.assign(p,current.toJSON?.()||current);return true;
  });
  if(!reserved)return false;
  const result=await recover(execution,p,mark);position.set?.(p.toJSON?.()||p);return result;
 }finally{execution.closing.delete(position.id);}
}
module.exports={replace,recover};
