const db=require('../models');
const {randomUUID}=require('node:crypto');
const {orderClientId,protectiveOrders}=require('./live-orders');
const {quantize}=require('./binance');
const {improvedStop,breakEvenApplied}=require('./stop-improvement');
const terminal=new Set(['NEW_STOP_CONFIRMED','OLD_STOP_RESTORED','REPLACE_REJECTED','EMERGENCY_CLOSE_CONFIRMED','EXCHANGE_FLAT_ACCOUNTING_PENDING','NOT_SENT','CONFIRMED']);
const active=intent=>Boolean(intent?.version===2&&!terminal.has(intent.state));
const failure=(p,code='SAFETY_CLOSE_FAILED')=>Object.assign(Error('La protección o el cierre de seguridad requieren verificación con Binance.'),{code,positionIds:[p.id],operation:'SL_REPLACE'});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Called only under ExecutionService.exclusive or the reconciliation gate.
// Every network mutation has a durable phase and identity BEFORE its POST.
class StopReplacement {
  constructor(execution){this.execution=execution;this.binance=execution.binance;this.events=execution.events;}
  async emit(...args){try{await this.events?.add(...args);}catch{/* Audit failure cannot interrupt safety handling or cause another POST. */}}
  async phase(p,state,extra={},values={}){
    const previous=p.thesis.stopReplacement.state;
    const intent={...p.thesis.stopReplacement,...extra,state,
      safetyRestrictions:(this.binance?.safetyRestrictions||p.thesis.stopReplacement.safetyRestrictions||[]).filter(r=>r.until>Date.now())};
    const thesis={...p.thesis,stopReplacement:intent};
    if(['OPEN_UNPROTECTED','RECONCILING','MANUAL_REVIEW_REQUIRED'].includes(values.status))thesis.executionState={...thesis.executionState,
      exposure:values.remainingQuantity===0?'NONE':values.status==='OPEN_UNPROTECTED'?'UNPROTECTED':'UNKNOWN',protectionsConfirmed:false,reconciliationPending:true};
    await p.update({...values,thesis});
    if(previous===state)return intent;
    await this.emit('SL_REPLACE_STATE',`${p.symbol}: ${state}.`,state==='MANUAL_REVIEW_REQUIRED'?'ERROR':'INFO',{
      positionId:p.id,symbol:p.symbol,operation:'SL_REPLACE',clientOrderId:intent.clientOrderId,
      oldClientOrderId:intent.oldClientOrderId,closeClientOrderId:intent.closeClientOrderId,
      state,reason:intent.reason,uncertaintyReason:intent.errorCode||null,reconciliationAttempts:intent.attempts||0,
      localStatus:state,binanceStatus:intent.binanceStatus||'UNKNOWN',oldStopPrice:intent.oldStopPrice,newStop:intent.newStop,remainingQuantity:intent.remainingQuantity,
      durationMs:Date.now()-new Date(intent.at).getTime(),protectionGapMs:intent.protectionGapMs??null,
      protectionKnowledge:intent.protectionKnowledge||'UNKNOWN',retryAt:intent.safetyRestrictions.at(-1)?.until||null,
    });return intent;
  }
  async reserve(p,kind,id,params){
    return (await db.Order.findOrCreate({where:{clientOrderId:id},defaults:{mode:'LIVE',positionId:p.id,symbol:p.symbol,kind,
      status:'PREPARED',side:params.side,quantity:params.quantity||p.remainingQuantity,stopPrice:params.stopPrice,workingType:params.workingType}}))[0];
  }
  async send(p,local,params,purpose){
    // Existing SUBMITTING intents are lookup-only, including after restart.
    if(!['PREPARED','NOT_SENT'].includes(local.status))throw failure(p,'ORDER_UNCERTAIN');
    await local.update({status:'SUBMITTING'});
    try{const remote=await this.binance.safetyWrite({...params,symbol:p.symbol,newClientOrderId:local.clientOrderId},p,purpose);
      await local.update({status:remote.status,exchangeOrderId:remote.orderId,filledQuantity:remote.executedQty,averagePrice:remote.avgPrice});return remote;
    }catch(error){if(error.code==='BINANCE_ORDER_REJECTED')await local.update({status:'REJECTED',filledQuantity:0});
      else if(error.postNotSent)await local.update({status:'NOT_SENT',filledQuantity:0});throw error;}
  }
  async resolve(p,id,algo,accept){
    const end=Date.now()+3000;let attempts=0,last=null;
    // A negative lookup is never proof that the original POST did not execute.
    // One 3s total budget, including HTTP time, with the existing backoff cadence.
    while(Date.now()<end&&attempts<3){
      attempts++;
      try{last=await this.binance.safetyLookup(p.symbol,id,algo,Math.max(1,end-Date.now()));if(last&&accept(last))return {remote:last,attempts};}
      catch(error){if(error.code==='BINANCE_ORDER_IDENTITY_MISMATCH')throw error;
        if(error.code==='BINANCE_RATE_LIMIT'||error.remoteRestriction){
          // Do not hammer a banned endpoint or wait out a minute in the exit loop.
          // A short explicit Retry-After may fit the remaining resolution budget.
          const until=error.retryAt||error.remoteRestriction?.until;
          if(until>Date.now()&&until<end){await (this.wait||wait)(until-Date.now()+1);continue;}
          return {remote:last,attempts,error};
        }}
      const delay=Math.min(500*attempts,end-Date.now());if(delay>0)await (this.wait||wait)(delay);
    }return {remote:last,attempts};
  }
  async exposure(p,allowReduction=false){
    const rows=(await this.binance.safetyRead('futuresPositionRisk')).filter(r=>r.symbol===p.symbol&&Number(r.positionAmt)!==0);
    if(!rows.length)return null;
    const r=rows[0];
    const amount=Math.abs(Number(r.positionAmt)),expected=Number(p.remainingQuantity);
    if(rows.length!==1||!Number.isFinite(amount)||(r.positionSide||'BOTH')!=='BOTH'||(Number(r.positionAmt)>0)!==(p.side==='LONG')||
      (allowReduction?amount>expected+1e-8:Math.abs(amount-expected)>1e-8))throw failure(p,'LIVE_OWNERSHIP_CONFLICT');
    if(allowReduction&&Math.abs(amount-expected)>1e-8){
      const id=p.thesis.stopReplacement.closeClientOrderId,local=await db.Order.findOne({where:{mode:'LIVE',positionId:p.id,kind:'CLOSE',clientOrderId:id}});
      if(!local||!['SUBMITTING','PARTIALLY_FILLED','FILLED'].includes(local.status))throw failure(p,'LIVE_OWNERSHIP_CONFLICT');
      const close=await this.binance.safetyLookup(p.symbol,id,false),trades=require('./live-trades').uniqueTrades(await this.binance.safetyRead('futuresUserTrades',{symbol:p.symbol,startTime:new Date(p.thesis.stopReplacement.at).getTime(),limit:1000}));
      const filled=close&&trades.filter(t=>String(t.orderId)===String(close.orderId)&&t.side===(p.side==='LONG'?'SELL':'BUY')).reduce((total,t)=>total+Number(t.qty),0);
      if(!close||Math.abs(expected-amount-filled)>1e-8)throw failure(p,'LIVE_OWNERSHIP_CONFLICT');
    }
    return r;
  }
  async prepare(p,value,reason){
    await this.binance.assertTrading(p,'SL');await this.binance.assertPositionExposure(p,'SL');
    const row=(await this.binance.positions()).find(r=>r.symbol===p.symbol&&Number(r.positionAmt)!==0);
    const orders=await this.binance.openOrders(p.symbol),old=protectiveOrders(row||{},orders,p).stop;
    if(!old||!await db.Order.findOne({where:{mode:'LIVE',positionId:p.id,clientOrderId:old.clientOrderId}}))throw failure(p,'PROTECTION_FAILED');
    const filters=await this.binance.exchange(p.symbol),price=await this.binance.qPrice(p.symbol,value),tick=Number(filters.tick);
    const mark=Number((await (this.binance.defensiveMarkPrice||this.binance.markPrice).call(this.binance,p.symbol)).markPrice),next=Number(price),long=p.side==='LONG';
    const validation=require('./stop-improvement').validateStopImprovement(p,price,{markPrice:mark,tick:filters.tick,filters:filters.filters,oldStop:old.stopPrice});
    if(!validation.accepted)throw Object.assign(failure(p,'INVALID_STOP_IMPROVEMENT'),{
      retryableBreakEven:validation.retryable&&reason==='BREAK_EVEN',retryableStopImprovement:validation.retryable});
    // Warm the authenticated client and clock while the old hard STOP is live.
    await this.binance.get();await this.binance.signedTime();
    const revision=randomUUID(),intent={version:2,revision,state:'PREPARED',newStop:price,reason,at:new Date().toISOString(),
      oldClientOrderId:old.clientOrderId,oldOrderId:old.orderId,oldAlgo:old.algo,oldStopPrice:old.stopPrice,
      clientOrderId:orderClientId(p,'SL_REPLACE',revision),closeClientOrderId:orderClientId(p,'CLOSE',`${revision}:safety`),remainingQuantity:Number(p.remainingQuantity),
      symbol:p.symbol,side:p.side,positionId:p.id,protectionKnowledge:'OLD_CONFIRMED'};
    await p.update({thesis:{...p.thesis,stopReplacement:intent}});
    await this.reserve(p,'SL_REPLACE',intent.clientOrderId,this.stopParams(p));
    await this.emit('SL_REPLACE_PREPARED',`${p.symbol}: reemplazo de STOP preparado.`, 'INFO',{positionId:p.id,symbol:p.symbol,operation:'SL_REPLACE',clientOrderId:intent.clientOrderId,oldClientOrderId:intent.oldClientOrderId,oldStopPrice:intent.oldStopPrice,newStop:intent.newStop,remainingQuantity:intent.remainingQuantity,localStatus:'PREPARED',binanceStatus:old.status,reason});
    return old;
  }
  stopParams(p){return {type:'STOP_MARKET',side:p.side==='LONG'?'SELL':'BUY',positionSide:'BOTH',closePosition:true,stopPrice:p.thesis.stopReplacement.newStop,workingType:'MARK_PRICE'};}
  async replace(p,value,reason){
    try{return await this.replaceOnce(p,value,reason);}catch(error){
      if(p.mode==='LIVE'&&p.thesis?.stopReplacement&&['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(p.thesis.stopReplacement.state))return this.manual(p,error);
      throw error;
    }
  }
  async replaceOnce(p,value,reason){
    if(p.mode==='PAPER')return require('./paper-stop-replacement').replace(this.execution,p,value,reason,this.execution.paperStopMark?.(p.symbol));
    if(reason==='BREAK_EVEN'&&p.partialTaken!==true)return false;
    const rules=p.policySnapshot?.strategyPolicies?.[p.strategy];
    if(reason==='BREAK_EVEN'&&rules&&Object.hasOwn(rules,'breakEvenEnabled')&&
      !require('./stop-improvement').breakEvenEligible(p,-Infinity,rules))return false;
    if(active(p.thesis?.stopReplacement))return false;
    if(p.thesis?.stopReplacement?.state==='REPLACE_REJECTED'&&p.thesis.stopReplacement.errorCode!=='RESTART_BEFORE_CANCEL')return false;
    if(reason==='BREAK_EVEN'&&breakEvenApplied(p))return false;
    if(improvedStop(p,value,(await this.binance.exchange(p.symbol)).tick)===null)return false;
    const old=await this.prepare(p,value,reason);
    // Recheck exposure immediately before cancel; no calculation after cancel.
    await this.binance.assertPositionExposure(p,'CANCEL_PROTECTION');
    await this.phase(p,'OLD_STOP_CANCEL_PENDING',{cancelStartedAt:Date.now()});
    let cancelError;
    try{await this.binance.safetyCancel(old,p);}catch(error){cancelError=error;}
    const resolved=await this.resolve(p,old.clientOrderId,old.algo,o=>['CANCELED','CANCELLED','EXPIRED','FINISHED'].includes(o.status));
    if(!resolved.remote||!['CANCELED','CANCELLED','EXPIRED'].includes(resolved.remote.status)){
      // A triggered STOP can have FINISHED status. Prove flat before doing more.
      if(resolved.remote?.status==='FINISHED'&&!await this.exposure(p))return this.flat(p,'BINANCE_CONFIRMED_CLOSE');
      const rejected=cancelError&&[-2011,-2013].includes(Number(cancelError.code));
      await this.phase(p,rejected&&['NEW','WORKING'].includes(resolved.remote?.status)?'REPLACE_REJECTED':'OLD_STOP_CANCEL_PENDING',{errorCode:cancelError?.code||'CANCEL_UNCONFIRMED',attempts:resolved.attempts});
      if(rejected&&['NEW','WORKING'].includes(resolved.remote?.status)){await this.retirePrepared(p);return false;}
      throw failure(p,'ORDER_UNCERTAIN');
    }
    await db.Order.update({status:resolved.remote.status},{where:{clientOrderId:old.clientOrderId,positionId:p.id}});
    const cancelConfirmedAt=Date.now();
    await this.phase(p,'OLD_STOP_CANCELLED',{cancelConfirmedAt,unprotectedSince:cancelConfirmedAt,protectionKnowledge:'KNOWN_ABSENT',binanceStatus:resolved.remote.status},this.unprotected(p));
    const local=await db.Order.findOne({where:{clientOrderId:p.thesis.stopReplacement.clientOrderId}});
    await this.phase(p,'NEW_STOP_SUBMITTING',{protectionKnowledge:'UNKNOWN'});
    try{await this.send(p,local,this.stopParams(p),'SL');}
    catch(error){
      await this.phase(p,'NEW_STOP_SUBMITTING',{errorCode:error.code,protectionKnowledge:error.code==='BINANCE_ORDER_REJECTED'?'KNOWN_ABSENT':'UNKNOWN'});
      if(error.code==='BINANCE_ORDER_REJECTED')return this.reprotect(p,error.binanceCode||error.code);
    }
    const found=await this.resolve(p,p.thesis.stopReplacement.clientOrderId,true,o=>this.validStop(p,o));
    if(found.remote&&this.validStop(p,found.remote))return this.confirmStop(p,found.remote,found.attempts);
    return this.emergency(p,'NEW_STOP_UNCONFIRMED');
  }
  unprotected(p){return {status:'OPEN_UNPROTECTED',currentStop:null,exchangeSnapshot:{...p.exchangeSnapshot,slOrderId:null}};}
  async reprotect(p,cause){
    // Only a definitive rejection allows another POST with a new durable ID.
    // An uncertain POST remains lookup-only and uses the existing safety close.
    const requested=p.thesis.stopReplacement.newStop,reason=p.thesis.stopReplacement.reason;
    for(const [index,target] of [requested,p.thesis.stopReplacement.oldStopPrice].entries()){
      if(!await this.exposure(p))return this.flat(p,'BINANCE_CONFIRMED_CLOSE');
      const mark=Number((await (this.binance.defensiveMarkPrice||this.binance.markPrice).call(this.binance,p.symbol)).markPrice);
      if(!(p.side==='LONG'?Number(target)<mark:Number(target)>mark))continue;
      const id=orderClientId(p,'SL_REPLACE','R'+index+'_'+p.thesis.stopReplacement.revision);
      await this.phase(p,'NEW_STOP_SUBMITTING',{clientOrderId:id,newStop:target,requestedStop:requested,
        reason:index?'RESTORE_PREVIOUS_STOP':reason,originalReason:reason,errorCode:String(cause),repairAttempt:index+1});
      const local=await this.reserve(p,'SL_REPLACE',id,this.stopParams(p));
      try{await this.send(p,local,this.stopParams(p),'SL');}
      catch(error){if(error.code==='BINANCE_ORDER_REJECTED')continue;}
      const found=await this.resolve(p,id,true,o=>this.validStop(p,o));
      if(found.remote&&this.validStop(p,found.remote)){
        const result=await this.confirmStop(p,found.remote,found.attempts);
        if(index)await this.emit('SL_PREVIOUS_RESTORED',`${p.symbol}: protección anterior restaurada.`,'WARN',{positionId:p.id,cause});
        return result;
      }
      return this.emergency(p,'REPAIR_STOP_UNCONFIRMED');
    }
    return this.emergency(p,'REPAIR_STOP_REJECTED');
  }
  validStop(p,o){return Boolean(o&&o.clientOrderId===p.thesis.stopReplacement.clientOrderId&&o.symbol===p.symbol&&
    o.workingType==='MARK_PRICE'&&Number(o.stopPrice)===Number(p.thesis.stopReplacement.newStop)&&
    protectiveOrders({symbol:p.symbol,positionAmt:(p.side==='LONG'?1:-1)*Number(p.remainingQuantity),positionSide:'BOTH'},[o],p).stop);}
  async confirmStop(p,o,attempts){
    const row=await this.exposure(p);if(!row)return this.flat(p,'BINANCE_CONFIRMED_CLOSE');
    await db.Order.update({status:o.status,exchangeOrderId:o.orderId},{where:{clientOrderId:o.clientOrderId,positionId:p.id}});
    const intent=p.thesis.stopReplacement,gap=Date.now()-intent.unprotectedSince;
    // Accounting and both protections are verified by reconciliation before
    // OPEN_PROTECTED. A STOP acknowledgement alone cannot assert full health.
    await this.phase(p,'NEW_STOP_CONFIRMED',{attempts,binanceStatus:o.status,protectionKnowledge:'NEW_CONFIRMED',protectionGapMs:Number.isFinite(gap)?gap:null,resolvedAt:new Date().toISOString()},{
      status:'RECONCILING',currentStop:intent.newStop,plannedRiskUsd:Math.max(0,(Number(p.entryPrice)-Number(intent.newStop))*(p.side==='LONG'?1:-1))*Number(p.remainingQuantity),
      exchangeSnapshot:{...p.exchangeSnapshot,slOrderId:o.orderId},exitState:{...p.exitState,stopUpdates:[...(p.exitState?.stopUpdates||[]),{price:intent.newStop,reason:intent.reason,at:new Date().toISOString()}]}});
    await this.emit('STOP_UPDATED',`${p.symbol}: Stop Loss actualizado.`, 'INFO',{positionId:p.id,symbol:p.symbol,reason:intent.reason,price:intent.newStop,protectionGapMs:gap});return true;
  }
  async retirePrepared(p){await db.Order.update({status:'NOT_SENT',filledQuantity:0},{where:{clientOrderId:p.thesis.stopReplacement.clientOrderId,status:'PREPARED'}});}
  async flat(p,reason,fillConfirmed=false){
    const intent=p.thesis.stopReplacement;
    await this.retirePrepared(p);
    await this.phase(p,fillConfirmed?'EMERGENCY_CLOSE_CONFIRMED':'EXCHANGE_FLAT_ACCOUNTING_PENDING',{resolvedAt:new Date().toISOString(),exchangeFlatConfirmed:true,closeFillConfirmed:fillConfirmed},{status:'RECONCILING',closeReason:reason,remainingQuantity:0,currentStop:null});
    const regular=await this.binance.safetyRead('futuresOpenOrders',{symbol:p.symbol});
    const algos=await this.binance.safetyRead('futuresGetOpenAlgoOrders',{symbol:p.symbol});
    const {normalizeOrder}=require('./binance');
    for(const order of [...regular.map(o=>normalizeOrder(o)),...(Array.isArray(algos)?algos:algos.orders||[]).map(o=>normalizeOrder(o,true))]){
      if(order.clientOrderId?.startsWith(`BOTV3_${p.id}_`)&&await db.Order.findOne({where:{positionId:p.id,clientOrderId:order.clientOrderId}}))await this.binance.safetyCancel(order,p);
    }
    if(reason==='SAFETY_CLOSE_STOP_REPLACE'&&fillConfirmed)await this.emit('SAFETY_POSITION_CLOSED',`${p.symbol}: posición cerrada por seguridad.`, 'WARN',{positionId:p.id,symbol:p.symbol,clientOrderId:intent.closeClientOrderId,reason});
    return false; // No successful STOP update: ExitManager must not apply BE/trailing.
  }
  async manual(p,error){
    const alert=!(Date.now()-Date.parse(p.thesis.stopReplacement.lastManualAlertAt)<60000);
    await this.phase(p,'MANUAL_REVIEW_REQUIRED',{errorCode:error.code||'SAFETY_CLOSE_FAILED',remoteRestriction:error.remoteRestriction||null,
      ...(alert?{lastManualAlertAt:new Date().toISOString()}:{})},{status:'MANUAL_REVIEW_REQUIRED'});
    if(alert)await this.emit('UNPROTECTED_CLOSE_FAILED',`${p.symbol}: no pudo confirmarse el cierre de seguridad. Nuevas entradas bloqueadas.`, 'ERROR',{positionId:p.id,symbol:p.symbol,reason:'SAFETY_CLOSE_FAILED'});
    throw failure(p,error.code==='LIVE_OWNERSHIP_CONFLICT'?error.code:'SAFETY_CLOSE_FAILED');
  }
  async emergency(p,reason,restart=false){
    try{
      if(!['EMERGENCY_CLOSE_REQUIRED','EMERGENCY_CLOSE_SUBMITTING','MANUAL_REVIEW_REQUIRED'].includes(p.thesis.stopReplacement.state)){
        await this.phase(p,'EMERGENCY_CLOSE_REQUIRED',{errorCode:String(reason)},{...this.unprotected(p),closeReason:'SAFETY_CLOSE_STOP_REPLACE'});
        await this.emit('UNPROTECTED_AUTO_CLOSE',`${p.symbol}: fallo al actualizar protección; cierre de emergencia iniciado.`, 'ERROR',{positionId:p.id,symbol:p.symbol,reason:'STOP_REPLACE_FAILED'});
      }
      const row=await this.exposure(p,true);if(!row)return this.flat(p,p.closeReason||'SAFETY_CLOSE_STOP_REPLACE');
      const intent=p.thesis.stopReplacement,params={type:'MARKET',side:p.side==='LONG'?'SELL':'BUY',positionSide:'BOTH',reduceOnly:true,quantity:String(Math.abs(Number(row.positionAmt)))};
      const local=await this.reserve(p,'CLOSE',intent.closeClientOrderId,params);
      // An earlier close of any origin must be resolved rather than competed with.
      const closes=await db.Order.findAll({where:{mode:'LIVE',positionId:p.id,kind:'CLOSE'}});
      if(closes.some(o=>o.clientOrderId!==intent.closeClientOrderId&&!['CANCELED','CANCELLED','REJECTED','EXPIRED','NOT_SENT'].includes(o.status)))throw failure(p);
      if(['PREPARED','NOT_SENT'].includes(local.status)){
        await this.phase(p,'EMERGENCY_CLOSE_SUBMITTING');
        try{await this.send(p,local,params,'CLOSE');}catch(error){if(error.code==='BINANCE_ORDER_REJECTED')throw error;}
      }
      const found=await this.resolve(p,intent.closeClientOrderId,false,o=>o.status==='FILLED');
      let order=found.remote;
      if(!order||order.status!=='FILLED'){
        const history=await this.binance.safetyRead('futuresAllOrders',{symbol:p.symbol,startTime:new Date(intent.at).getTime(),limit:1000});
        order=history?.find(o=>o.clientOrderId===intent.closeClientOrderId&&o.symbol===p.symbol&&o.status==='FILLED');
      }
      const trades=require('./live-trades').uniqueTrades(await this.binance.safetyRead('futuresUserTrades',{symbol:p.symbol,startTime:new Date(intent.at).getTime(),limit:1000}));
      const filled=order&&trades.filter(t=>String(t.orderId)===String(order.orderId)&&t.side===params.side).reduce((sum,t)=>sum+Number(t.qty),0);
      if(!order||order.status!=='FILLED'||filled<Number(params.quantity)-1e-8||await this.exposure(p,true)){
        await this.phase(p,'EMERGENCY_CLOSE_SUBMITTING',{closeOrderStatus:found.remote?.status||'UNKNOWN',closeExecutedQuantity:Number(found.remote?.executedQty||0),
          remoteRemainingQuantity:Math.abs(Number((await this.exposure(p,true))?.positionAmt||0))},{status:'RECONCILING'});
        throw failure(p);
      }
      await local.update({status:'FILLED',exchangeOrderId:String(order.orderId),filledQuantity:filled,averagePrice:order.avgPrice});
      return this.flat(p,'SAFETY_CLOSE_STOP_REPLACE',true);
    }catch(error){return this.manual(p,error);}
  }
  async recover(p){
    if(p.mode==='PAPER')return require('./paper-stop-replacement').recover(this.execution,p);
    const intent=p.thesis?.stopReplacement;if(!active(intent))return;
    for(const restriction of intent.safetyRestrictions||[])require('./binance-safety-rate').remember(this.binance,restriction);
    try{return await this.recoverOnce(p);}catch(error){
      if(error.code==='ORDER_UNCERTAIN'&&p.thesis.stopReplacement.state==='OLD_STOP_CANCEL_PENDING'){
        await this.phase(p,'OLD_STOP_CANCEL_PENDING',{protectionKnowledge:'UNKNOWN'},{status:'RECONCILING'});throw error;
      }
      return this.manual(p,error);
    }
  }
  async recoverOnce(p){
    const intent=p.thesis.stopReplacement;
    // Recovery never dispatches a previously SUBMITTING intent again.
    const row=await this.exposure(p,true);
    if(!row)return this.flat(p,p.closeReason||'BINANCE_CONFIRMED_CLOSE');
    const replacement=await this.resolve(p,intent.clientOrderId,true,o=>this.validStop(p,o));
    if(replacement.remote&&this.validStop(p,replacement.remote))return this.confirmStop(p,replacement.remote,replacement.attempts);
    // Manual review may have originated from an UNKNOWN cancellation. Never
    // reinterpret that as absence of the old stop on the next recovery pass.
    if(intent.state==='MANUAL_REVIEW_REQUIRED'&&!intent.cancelConfirmedAt&&!intent.unprotectedSince){
      const old=await this.binance.safetyLookup(p.symbol,intent.oldClientOrderId,intent.oldAlgo);
      if(old&&protectiveOrders(row,[old],p).stop)throw failure(p,'ORDER_UNCERTAIN');
      if(!old||!['CANCELED','CANCELLED','EXPIRED','FINISHED'].includes(old.status))throw failure(p,'ORDER_UNCERTAIN');
    }
    if(['EMERGENCY_CLOSE_REQUIRED','EMERGENCY_CLOSE_SUBMITTING','MANUAL_REVIEW_REQUIRED'].includes(intent.state))return this.emergency(p,intent.errorCode||'RESTART',true);
    if(['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(intent.state))return this.emergency(p,'RESTART_WITHOUT_CONFIRMED_HARD_STOP');
    const old=await this.binance.safetyLookup(p.symbol,intent.oldClientOrderId,intent.oldAlgo);
    if(old&&protectiveOrders(row,[old],p).stop){
      if(intent.state==='PREPARED'){await this.retirePrepared(p);await this.phase(p,'REPLACE_REJECTED',{errorCode:'RESTART_BEFORE_CANCEL'});return;}
      // Cancellation remains uncertain: keep the same intent and old protection.
      throw failure(p,'ORDER_UNCERTAIN');
    }
    if(old&&['CANCELED','CANCELLED','EXPIRED','FINISHED'].includes(old.status)){
      // Crash with no active hard STOP: prioritize close, never invent/replay SL.
      return this.emergency(p,'RESTART_WITHOUT_HARD_STOP');
    }
    // Complete open-order evidence can demonstrate lack of a hard STOP even
    // when the old point lookup is unavailable. A failed read is manual review.
    const raw=await this.binance.safetyRead('futuresGetOpenAlgoOrders',{symbol:p.symbol});
    const {normalizeOrder}=require('./binance');
    const orders=(Array.isArray(raw)?raw:raw.orders||[]).map(o=>normalizeOrder(o,true));
    if(!protectiveOrders(row,orders,p).stop)return this.emergency(p,'RESTART_WITHOUT_HARD_STOP');
    throw failure(p,'ORDER_UNCERTAIN');
  }
}
module.exports={StopReplacement,active,terminal};
