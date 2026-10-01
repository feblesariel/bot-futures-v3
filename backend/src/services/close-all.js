const db=require('../models');
const cfg=require('../config');
const {Op}=require('sequelize');
const active=['PENDING_ENTRY','OPEN_UNPROTECTED','OPEN_PROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED'];
const fail=(message,code)=>Object.assign(Error(message),{code,status:409});
const own=(p,bot)=>p && p.managedByBot===true && !p.external && !p.imported && p.strategy!=='IMPORTED' && p.mode===bot.mode && p.settlementAsset===bot.settlementAsset;

class CloseAllService {
  constructor(engine){this.engine=engine;this.busy=false;}
  async find(requestId,bot){
    return db.Event.findOne({where:{type:'POSITIONS_CLOSE_ALL',mode:bot.mode,[Op.and]:[
      db.sequelize.where(db.sequelize.json('metadata.requestId'),requestId),
      db.sequelize.where(db.sequelize.json('metadata.settlementAsset'),bot.settlementAsset),
    ]},order:[['id','DESC']]});
  }
  async view(job){
    const data=job.metadata,results=[];
    for(const item of data.results||[]){
      const p=await db.Position.findByPk(item.positionId);
      results.push(p?.status==='CLOSED'&&own(p,data)?{...item,status:'CLOSED',message:'Cerrada'}:item);
    }
    let state=data.state;
    if(state==='RUNNING'&&this.requestId!==data.requestId)state='AWAITING_RECONCILIATION';
    if(state!=='RUNNING'&&results.length&&results.every(item=>item.status==='CLOSED'))state='COMPLETED';
    return {...data,results,entriesPaused:true,state};
  }
  async get(requestId){
    const bot=await this.engine.config(),job=await this.find(requestId,bot);
    if(!job)throw fail('Operación no encontrada en este contexto.','CLOSE_ALL_NOT_FOUND');
    return {...await this.view(job),entriesPaused:bot.state!=='RUNNING'};
  }
  run(request){
    if(!/^[a-zA-Z0-9-]{16,64}$/.test(request.requestId||''))throw fail('Falta un identificador de operación válido.','INVALID_CLOSE_ALL_REQUEST');
    if(this.busy){if(this.requestId===request.requestId)return this.pending;throw fail('Ya hay un cierre conjunto en curso.','CLOSE_ALL_BUSY');}
    const e=this.engine;
    if(e.contextBusy||e.stopping||e.starting)throw fail('Espere a que termine la operación del motor.','CONTEXT_BUSY');
    if(e.databaseBlocked||cfg.databaseLeaseReady!==true)throw fail('Ownership de DB no confirmado.','DATABASE_LEASE_LOST');
    this.busy=true;this.requestId=request.requestId;
    e.execution.entriesPausedByCloseAll=true;e.manualPositionActions++;
    this.pending=this.perform(request).finally(()=>{
      e.execution.entriesPausedByCloseAll=false;e.manualPositionActions--;this.busy=false;this.requestId=null;this.pending=null;
    });
    return this.pending;
  }
  async perform(request){
    const e=this.engine,bot=await e.config();
    if(request.mode!==bot.mode||request.settlementAsset!==bot.settlementAsset)throw fail('El contexto cambió; revise las posiciones antes de confirmar.','CONTEXT_CHANGED');
    if(bot.mode==='LIVE'&&request.confirmLive!==true)throw fail('Confirme el cierre LIVE.','LIVE_CONFIRMATION_REQUIRED');
    const previous=await this.find(request.requestId,bot);
    if(previous)return {...await this.view(previous),entriesPaused:bot.state!=='RUNNING'}; // No continuation or new MARKET after retry/restart.
    await e.setState('PAUSED','Cerrar todas: entradas pausadas; no se reanudan automáticamente.',{reason:'MANUAL_CLOSE_ALL'});
    const job=await db.Event.create({type:'POSITIONS_CLOSE_ALL',mode:bot.mode,level:'INFO',message:'Cierre conjunto solicitado.',metadata:{requestId:request.requestId,mode:bot.mode,settlementAsset:bot.settlementAsset,state:'RUNNING',results:[]}});
    // Keep progress arrays separate from Sequelize's previous JSON value so
    // its change detection persists every step before an order can be sent.
    const save=async values=>job.update({metadata:structuredClone({...job.metadata,...values})});
    try{
      // Drain orders already in flight before freezing the owned-position snapshot.
      const deadline=Date.now()+30000;
      while(e.decisionBusy||e.execution.lock||e.execution.closing.size||e.tickBusy.size||e.manualPositionActions>1){
        if(Date.now()>deadline)throw fail('Una ejecución previa sigue en curso. Entradas pausadas; no se enviaron cierres.','EXECUTION_BUSY');
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      const positions=(await db.Position.findAll({where:{mode:bot.mode,settlementAsset:bot.settlementAsset,managedByBot:true,strategy:{[Op.ne]:'IMPORTED'},status:active},order:[['id','ASC']]})).filter(p=>own(p,bot));
      const results=positions.map(p=>({positionId:p.id,symbol:p.symbol,status:'PENDING',message:'Pendiente'}));
      await save({results});
      for(let index=0;index<positions.length;index++){
        let p=await db.Position.findByPk(positions[index].id);
        const result={...results[index]};
        try{
          if(!own(p,bot))throw fail('No se pudo demostrar ownership en este contexto.','POSITION_OWNERSHIP');
          if(p.status==='CLOSED'){Object.assign(result,{status:'CLOSED',message:'Ya cerrada'});}
          else if(!['OPEN_PROTECTED','OPEN_UNPROTECTED'].includes(p.status)||['ATTEMPTING','RECONCILING'].includes(p.thesis?.closeAllAttempt?.state)){
            Object.assign(result,{status:'RECONCILING',message:'Reconciliación pendiente; no se reenviará MARKET.'});
          }else{
            const priorClose=bot.mode==='LIVE'&&await db.Order.findOne({where:{positionId:p.id,mode:'LIVE',kind:'CLOSE',status:{[Op.notIn]:['REJECTED','CANCELED','EXPIRED']}}});
            if(priorClose)Object.assign(result,{status:'RECONCILING',message:'Cierre previo por confirmar; no se reenviará MARKET.'});
            else{
              let price;
              if(bot.mode==='PAPER'){
                price=e.market.books.get(p.symbol)?.['5m']?.at(-1)?.close;
                if(!e.market.fresh(p.symbol)||!price)throw fail('No hay precio PAPER reciente para cerrar.','MARKET_STALE');
              }
              // Durable claim survives a crash between MARKET and its response.
              Object.assign(result,{status:'RECONCILING',message:'Confirmación de cierre pendiente.'});results[index]=result;await save({results});
              await p.update({thesis:{...p.thesis,closeAllAttempt:{requestId:request.requestId,state:'ATTEMPTING'}}});
              if(bot.mode==='LIVE')await e.execution.closeLive(p,'MANUAL',request.requestId);
              else{await e.exits.flush(p);await e.execution.closePaper(p,price,'MANUAL');await e.positionClosed(p,new Date());}
              p=await db.Position.findByPk(p.id);
              if(p.status==='CLOSED')Object.assign(result,{status:'CLOSED',message:'Cerrada'});
            }
          }
        }catch(error){
          const notSent=['MARKET_STALE','POSITION_OWNERSHIP','EXECUTION_LOCKED','LIVE_TRADING_GUARD','DATABASE_LEASE_LOST','LIVE_OWNERSHIP_CONFLICT'].includes(error.code);
          Object.assign(result,{status:notSent?'ERROR':'RECONCILING',code:error.code||'CLOSE_CONFIRMATION_UNKNOWN',message:notSent?error.message:'No se pudo confirmar el cierre; requiere reconciliación.'});
          if(own(p,bot)&&p.status!=='CLOSED'&&p.thesis?.closeAllAttempt?.requestId===request.requestId)
            await p.update({...(notSent?{}:{status:'RECONCILING'}),thesis:{...p.thesis,closeAllAttempt:{requestId:request.requestId,state:notSent?'ERROR':'RECONCILING'}}});
        }
        results[index]=result;await save({results});
      }
      if(bot.mode==='LIVE'){
        try{await e.reconcileLive();}catch(error){await save({reconciliationCode:error.code||'RECONCILIATION_FAILED'});}
      }
      const reconciled=(await this.view(job)).results;
      await save({results:reconciled,state:reconciled.every(r=>r.status==='CLOSED')?'COMPLETED':'PARTIAL'});
      return this.view(job);
    }catch(error){await save({state:'PARTIAL',errorCode:error.code||'CLOSE_ALL_FAILED'});throw error;}
    finally{await e.setState('PAUSED','Cierre conjunto finalizado; entradas pausadas hasta decisión del usuario.',{reason:'MANUAL_CLOSE_ALL'});}
  }
}
module.exports=CloseAllService;
