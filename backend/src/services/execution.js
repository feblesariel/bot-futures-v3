const db = require("../models");
const { quantize } = require("./binance");
const { paperExecutionPrice } = require('./paper-costs');
const {valueCommissions,pendingMessage} = require('./commissions');
const {randomUUID}=require('node:crypto');
const {orderClientId,protectiveOrders}=require('./live-orders');
const liveExecutionState=require('./live-execution-state');
const active = [
  "PENDING_ENTRY",
  "OPEN_UNPROTECTED",
  "OPEN_PROTECTED",
  "CLOSING",
  "RECONCILING",
  "MANUAL_REVIEW_REQUIRED",
];
const n = (value) => Number(value || 0);
class ExecutionService {
  constructor(binance, events, telegram, portfolio = null) {
    Object.assign(this, { binance, events, telegram, portfolio });
    this.lock = false;
    this.closing = new Set();
    this.paperAccountingQueue = Promise.resolve();
    this.commissionPrices = new (require('./commission-prices'))();
    this.commissionResolver = request => this.commissionPrices.resolve(request);
  }
  paperTransaction(work, options = {}) {
    const assertLease = () => {
      if (require('../config').databaseLeaseReady === false) throw Object.assign(Error('Ownership exclusivo de la DB no confirmado.'), { code:'DATABASE_LEASE_LOST' });
    };
    const execute = () => {
      assertLease(); // Recheck when this queued task actually starts.
      db.sequelize.persistenceHealth?.assertWrite(options);
      return db.sequelize.transaction(async transaction => {
        if (options.persistenceRecovery) transaction.persistenceRecovery = true;
        assertLease(); // Acquiring a transaction can also yield to lease loss.
        return work(transaction);
      });
    };
    const turn = this.paperAccountingQueue.then(execute, execute);
    this.paperAccountingQueue = turn.catch(() => {});
    return turn;
  }
  async exclusive(fn) {
    if (this.lock || this.reconciling || this.recoveryGate)
      throw Object.assign(Error("Existe una ejecución en curso."), {
        code: "EXECUTION_LOCKED",
        status: 409,
      });
    this.lock = true;
    this.revision=(this.revision||0)+1;
    try {
      return await fn();
    } finally {
      this.lock = false;
    }
  }
  async order(position, kind, params, unique = "") {
    const started=Date.now();
    try { return await this.orderOnce(position,kind,params,unique); }
    catch(error){
      Object.assign(error,{positionIds:[position.id],clientOrderId:orderClientId(position,kind,unique),operation:kind,executionRevision:this.revision||0});
      if(['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN'].includes(error.code))await this.events?.add('EXECUTION_UNCERTAIN','Ejecución pendiente de verificación con Binance.','ERROR',{positionId:position.id,symbol:position.symbol,operation:kind,clientOrderId:error.clientOrderId,localStatus:error.localStatus||'UNKNOWN',binanceStatus:'UNKNOWN',uncertaintyReason:error.binanceCode||error.code,reconciliationAttempts:0,durationMs:Date.now()-started});
      throw error;
    }
  }
  async orderOnce(position, kind, params, unique = "") {
    const clientOrderId = orderClientId(position,kind,unique),
      algo = kind.startsWith("SL") || kind.startsWith("TP");
    let [local, created] = await db.Order.findOrCreate({
      where: { clientOrderId },
      defaults: {
        positionId: position.id,
        mode: "LIVE",
        symbol: position.symbol,
        kind,
        status: "SUBMITTING",
        side: params.side,
        quantity: params.quantity || position.quantity,
        stopPrice: params.stopPrice,
        workingType: params.workingType,
      },
    });
    let remote = await this.binance.orderByClientId(
      position.symbol,
      clientOrderId,
      algo,
    );
    if (!remote && !created)
      throw Object.assign(
        Error(
          "Orden de estado incierto. Reconciliación requerida; no se reenvía.",
        ),
        { code: "ORDER_UNCERTAIN",localStatus:local.status },
      );
    if (!remote)
      try {
        remote = await this.binance.submit(
          { ...params, symbol: position.symbol, newClientOrderId: clientOrderId },
          position,
          kind.startsWith("SL")
            ? "SL"
            : kind.startsWith("TP")
              ? "TP"
              : kind.startsWith("CLOSE") || kind.startsWith("PARTIAL")
                ? "CLOSE"
                : "ENTRY",
        );
      } catch (error) {
        if (error.code === 'BINANCE_ORDER_REJECTED') await local.update({status:'REJECTED',filledQuantity:0});
        // These guards fail before POST. Preserve the intent without claiming an
        // ambiguous network response was a rejection.
        if (error.postNotSent || ['LIVE_POSITION_FLAT','LIVE_OWNERSHIP_CONFLICT','DATABASE_LEASE_LOST','LIVE_TRADING_GUARD','EXCHANGE_FILTER','EXTERNAL_POSITION_CONFLICT'].includes(error.code))
          await local.update({status:'NOT_SENT',filledQuantity:0});
        Object.assign(error,{positionIds:[position.id],clientOrderId,operation:kind});
        error.localStatus=local.status;
        throw error;
      }
    if (algo && remote.status && !['NEW','WORKING'].includes(remote.status)) throw Object.assign(Error('La protección Binance no está activa.'),{code:'PROTECTION_FAILED',clientOrderId,exchangeOrderId:remote.orderId});
    // Admission persisted the canonical quantity through another model instance.
    // Keep this caller's intent consistent without another write or exchange read.
    if(kind==='ENTRY'&&position.thesis?.finalQuantity?.finalAuthorizedQuantity>0)
      local.set({quantity:position.thesis.finalQuantity.finalAuthorizedQuantity});
    if(remote?.orderId)await local.update({exchangeOrderId:String(remote.orderId),status:remote.status,filledQuantity:remote.executedQty,averagePrice:remote.avgPrice});
    try { remote = await this.binance.poll(
      position.symbol,
      remote.orderId,
      clientOrderId,
      algo,
    ); } catch(error){error.localStatus=local.status;throw error;}
    await local.update({
      exchangeOrderId: remote.orderId,
      status: remote.status,
      filledQuantity: remote.executedQty,
      averagePrice: remote.avgPrice,
    });
    return { remote, local };
  }
  paperFill(op, policy) {
    return require('./paper-costs').projectedPaperFill(op,policy);
  }
  async open(op, plan, policy, mode, exchange, riskContext = {}) {
    if(op.mode!=null&&op.mode!==mode)throw Object.assign(Error('El entorno de la oportunidad no coincide con el de ejecución.'),{code:'OPPORTUNITY_MODE_MISMATCH',postNotSent:true});
    require('./strategy-policy-update').assertCurrent(policy);
    if(op.localSetup?.model!==require('./scalping').MODEL||op.localSetup?.strategyRevision!==policy.strategyRevision)throw Object.assign(Error('Episodio estratégico obsoleto.'),{code:'OBSOLETE_STRATEGY_EPISODE',postNotSent:true});
    return this.exclusive(async () => {
      if(mode==='LIVE' && (await db.Order.findAll({where:liveExecutionState.pendingWhere,attributes:['kind','status']})).some(liveExecutionState.unresolved))
        throw Object.assign(Error('Hay una orden propia pendiente de reconciliación; no se envía otra entrada.'),{code:'REJECTED_ENTRY_GUARD'});
      if(mode==='LIVE'&&await db.Position.count({where:{mode:'LIVE',managedByBot:true,status:['OPEN_UNPROTECTED','RECONCILING','MANUAL_REVIEW_REQUIRED']}}))
        throw Object.assign(Error('Exposición propia sin protección confirmada; nuevas entradas bloqueadas.'),{code:'REJECTED_ENTRY_GUARD',postNotSent:true});
      if(this.entriesPausedByCloseAll)throw Object.assign(Error('Entradas pausadas por cierre conjunto.'),{code:'REJECTED_ENTRY_GUARD'});
      // Serialized with all entry paths. The engine's portfolio may have been
      // read before another caller completed an opening; enforce persisted slots.
      if (await db.Position.count({ where: { mode, settlementAsset: op.settlementAsset || policy.settlementAsset || 'USDT', managedByBot: true, status: active } }) >= n(policy.maxOpenPositions))
        throw Object.assign(Error('Límite de posiciones propias abiertas.'), { code: 'REJECTED_MAX_POSITIONS' });
      if (
        await db.Position.count({
          where: { mode, symbol: op.symbol, status: active },
        })
      )
        throw Object.assign(Error("Ya existe una posición en este símbolo."), {
          code: "REJECTED_EXPOSURE",
        });
      const protection=require('./live-orders').entryProtection(op,exchange);
      op.stopPrice=protection.stopPrice;op.targetCandidates[0]=protection.targetPrice;op.referenceTarget=protection.targetPrice;
      if(mode==='PAPER'){
        const economics=require('./live-fees').economicViability(op,policy,{mode,quantity:plan.quantity,exchange,feeEstimate:exchange.accountCapabilities?.feeEstimate,liquidity:op.executionLiquidity});
        op.featuresSnapshot={...op.featuresSnapshot,economicViability:economics.evidence};
        if(!economics.accepted)throw Object.assign(Error(economics.reason),{code:economics.reason,postNotSent:true});
      }
      const position = await db.Position.create({
        mode,
        paperGeneration: mode === 'PAPER' ? n((await db.Configuration.findOne({ where: { singletonKey: 1 } })).paperGeneration) : 0,
        symbol: op.symbol,
        settlementAsset: op.settlementAsset || policy.settlementAsset || "USDT",
        side: op.direction,
        strategy: op.strategy,
        status: "PENDING_ENTRY",
        entryPrice: op.entryReference,
        expectedEntryPrice: op.entryReference,
        quantity: plan.quantity,
        remainingQuantity: plan.quantity,
        notional: plan.notional,
        margin: plan.margin,
        leverage: plan.leverage,
        stopPrice: op.stopPrice,
        currentStop: op.stopPrice,
        targetPrice: op.targetCandidates[0],
        plannedRiskUsd: plan.riskUsd,
        initialRiskUsd: plan.riskUsd,
        openedAt: new Date(),
        thesis: { opportunity: op, allocation: plan, orderNamespace:randomUUID(), ...(mode==='LIVE'?{
          accountingPeriod:{generation:riskContext.portfolio?.accountingGeneration || 1,
            initialEquity:riskContext.portfolio?.initialEquity ?? null,startedAt:riskContext.portfolio?.accountingStartedAt ?? null}}: {}) },
        policySnapshot: structuredClone(policy),
        exitState: { partialTaken: false, stopUpdates: [], targetPolicy:op.exitPolicy||{mode:'HARD_TARGET',hardStopRequired:true,hardTargetRole:'FINAL'} },
        fundingState: {
          lastAppliedTime: null,
          nextFundingTime: op.nextFundingTime,
          rate: op.funding,
          intervalHours: op.fundingIntervalHours || 8,
          intervalSource: op.fundingIntervalSource || 'ESTIMATED_8H',
        },
        exchangeSnapshot: { filters: exchange.filters || [], tick: exchange.tick, step: exchange.step },
      });
      try {
        if (mode === "PAPER")
          await this.openPaper(position, op, plan, policy);
        else await this.openLive(position, op, plan, exchange, riskContext);
        await this.events.add(
          "POSITION_OPENED",
          `${mode} ${op.symbol} ${op.direction} · ${op.strategy}`,
          "INFO",
          { positionId: position.id },
        );
        return position;
      } catch (error) {
        if (error.postNotSent) {
          // The ENTRY intent was never dispatched. No lookup/flatten is needed;
          // preserve the intent and a terminal, zero-exposure local outcome.
          await position.update({status:'ENTRY_FAILED',remainingQuantity:0,quantity:0,notional:0,margin:0,
            plannedRiskUsd:0,initialRiskUsd:0,closedAt:new Date(),closeReason:'ENTRY_NOT_SENT',
            thesis:{...position.thesis,executionFailure:{code:error.code,reason:error.admissionReason,message:error.message,at:new Date().toISOString()},
              executionState:{orderStatus:'NOT_SENT',exposure:'NONE',fillConfirmed:false,historicalFillState:'NO_FILL',
                orderResolutionState:'NO_FILL_CONFIRMED',reconciliationPending:false}}});
          await this.events.add('ENTRY_ADMISSION_REJECTED', `${position.symbol}: ${error.admissionReason || error.code}`, 'WARN',
            {positionId:position.id,symbol:position.symbol,clientOrderId:error.clientOrderId,reason:error.admissionReason||error.code,postSent:false});
          throw error;
        }
        if (mode === "LIVE") {
          error.positionIds = [position.id];
          await position.update({thesis:{...position.thesis,executionFailure:{code:error.code || 'UNKNOWN',binanceCode:error.binanceCode||null,clientOrderId:error.clientOrderId||null,message:error.message,at:new Date().toISOString()},executionState:{...position.thesis?.executionState,orderStatus:error.code==='BINANCE_ORDER_REJECTED'?'REJECTED':position.thesis?.executionState?.orderStatus||'SUBMITTING',fillConfirmed:false,historicalFillState:'UNKNOWN',orderResolutionState:'AWAITING_RECONCILIATION'}}});
          const entry = await this.binance
            .orderByClientId(position.symbol, orderClientId(position,'ENTRY'))
            .catch(() => null);
          if (position.status === 'OPEN_UNPROTECTED' || n(entry?.executedQty) > 0)
            try {
              const remote=(await this.binance.positions()).find(row=>row.symbol===position.symbol&&Math.abs(n(row.positionAmt))>0);
              if (remote) {
                const protection=require('./live-orders').protectiveOrders(remote,await this.binance.openOrders(position.symbol),position);
                if (error.code === 'REJECTED_POST_FILL_RISK' || !protection.stop || !protection.target) await this.flattenUnprotected(position);
              }
            } catch (closeError) {
              await this.events
                .add(
                  "UNPROTECTED_CLOSE_FAILED",
                  `${position.symbol}: ${closeError.message}`,
                  "CRITICAL",
                  { positionId: position.id },
                )
                .catch(() => {});
            }
        }
        if(position.status==='CLOSED')throw error;
        await position.update({
          status: mode === "LIVE" ? "RECONCILING" : "ERROR",
          thesis: { ...position.thesis, executionFailure: {...position.thesis?.executionFailure,code:error.code || 'UNKNOWN', message:error.message, at:new Date().toISOString()} },
        });
        throw error;
      }
    });
  }
  async openPaper(position, op, plan, policy) {
    const intent=await db.Order.create({positionId:position.id,mode:'PAPER',symbol:position.symbol,kind:'ENTRY',
      clientOrderId:orderClientId(position,'ENTRY'),status:'SUBMITTING',side:op.direction,quantity:plan.quantity,filledQuantity:0});
    const params={quantity:plan.quantity,newClientOrderId:intent.clientOrderId};
    let check;
    try {
      if(!this.entryAdmission)throw Object.assign(Error('Falta la admisión final canónica.'),{code:'REJECTED_ENTRY_ADMISSION',admissionReason:'ADMISSION_MISSING',postNotSent:true});
      try{check=await this.entryAdmission(position,params,intent);}
      catch(error){throw Object.assign(error,{postNotSent:true});}
      await require('./live-orders').settleFinalAdmission(check,()=>this.commitPaperFill(position,op,plan,policy,intent,params,check));
      const risk=this.portfolio?.validatePostFill({...check.riskContext,op:{...op,referenceTarget:Number(position.targetPrice),targetCandidates:[Number(position.targetPrice)]},fillPrice:position.entryPrice,quantity:position.quantity,
        leverage:position.leverage,entryCommission:position.entryFee,policy,plan});
      if(risk){await position.update({thesis:{...position.thesis,postFillRisk:risk}});
        if(!risk.accepted){await this.closePaper(position,op.entryReference,'POST_FILL_RISK',1,op);
          throw Object.assign(Error('Fill simulado fuera de límites; cierre de seguridad confirmado.'),{code:'REJECTED_POST_FILL_RISK',risk});}}
    } catch(error){
      if(error.postNotSent)await intent.update({status:'NOT_SENT',filledQuantity:0});
      throw error;
    }
  }
  async recordPostFillEconomics(position,op,commission){
    const result=require('./live-fees').economicViability({...op,stopPrice:Number(position.stopPrice),referenceTarget:Number(position.targetPrice)},position.policySnapshot,
      {mode:position.mode,exchange:position.exchangeSnapshot,quantity:Number(position.quantity),fillPrice:Number(position.entryPrice),entryCommission:commission,liquidity:op.executionLiquidity});
    const previous=position.thesis?.economicViability?.expectedNetTargetR??null;
    const evidence={...result.evidence,postFillExpectedNetTargetR:result.evidence.expectedNetTargetR,degradation:previous==null?null:previous-result.evidence.expectedNetTargetR,timestamp:new Date().toISOString()};
    const degraded=!result.accepted;
    const first=degraded&&!position.thesis?.postFillEconomicsDegraded;
    await position.update({thesis:{...position.thesis,postFillEconomics:evidence,postFillExpectedNetTargetR:evidence.postFillExpectedNetTargetR,postFillEconomicsDegraded:degraded}});
    if(first)await this.events.add('POST_FILL_ECONOMICS_DEGRADED',`${position.symbol}: net target post-fill bajo el contrato de admisión.`,'WARN',{positionId:position.id,...evidence});
    // Filled exposure remains under the existing risk/protection contract.
    // Economics degradation alone never requests a market close.
  }
  async commitPaperFill(position,op,plan,policy,intent,params,check) {
    await this.paperTransaction(async transaction=>{
      const bot=await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
      if(bot.mode!=='PAPER'||bot.state!=='RUNNING')throw Object.assign(Error('Motor detenido antes del fill simulado.'),{code:'REJECTED_ENTRY_ADMISSION',admissionReason:'ENGINE_OR_CONFIGURATION_CHANGED',postNotSent:true});
      const owned=await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE});
      const durable=await db.Order.findOne({where:{clientOrderId:intent.clientOrderId,positionId:position.id},transaction,lock:transaction.LOCK.UPDATE});
      if(bot.mode!=='PAPER'||bot.state!=='RUNNING'||!owned?.managedByBot||owned.status!=='PENDING_ENTRY'||durable?.status!=='SUBMITTING')
        throw Object.assign(Error('Ownership/admisión PAPER perdida antes del fill.'),{code:'REJECTED_ENTRY_ADMISSION',admissionReason:'OWNERSHIP_OR_ADMISSION_LOST',postNotSent:true});
      // No await between the last common check and the first exposure write.
      check.verifyFinancialState?.(bot);check();
      const fill=this.paperFill(op,policy);
      const economics=require('./live-fees').economicViability(op,policy,{mode:'PAPER',quantity:Number(params.quantity),exchange:position.exchangeSnapshot,feeEstimate:position.exchangeSnapshot?.accountCapabilities?.feeEstimate,liquidity:op.executionLiquidity});
      if(!economics.accepted||economics.evidence.projectedFill!==fill.entry)throw Object.assign(Error(economics.reason||'PAPER_PROJECTION_CHANGED'),{code:'REJECTED_ENTRY_ADMISSION',postNotSent:true,economicRejectionReason:economics.reason,economicViability:economics.evidence});
      position.thesis={...position.thesis,economicViability:economics.evidence,postFillExpectedNetTargetR:economics.evidence.expectedNetTargetR};
    const entryFilledAt=new Date().toISOString();
    const entry = n(fill.entry),
      qty = n(params.quantity),
      fee = (entry * qty * n(policy.paperFeePct)) / 100,
      risk = Math.abs(entry - n(op.stopPrice)) * qty,
      initialExecution = { entryPrice: entry, quantity: qty, notional: entry * qty, margin: entry * qty / n(plan.leverage), leverage: plan.leverage, riskUsd: risk, entryCost: fill.cost, source: 'CONFIRMED_PAPER_FILL' };
      await position.update(
        {
          quantity:qty,remainingQuantity:qty,
          entryPrice: entry,
          targetPrice:require('./live-orders').initialTarget(entry,op.stopPrice,op.direction,policy,op.strategy,position.exchangeSnapshot,op.targetCandidates[0],op.exitTargetConstraint??op.featuresSnapshot?.exitTargetConstraint),
          actualSlippagePct: fill.slippagePct,
          notional: entry * qty,
          margin: (entry * qty) / n(plan.leverage),
          plannedRiskUsd: risk,
          initialRiskUsd: risk,
          entryFee: fee,
          fees: fee,
          funding: 0,
          fundingState: {...position.fundingState,accountingStatus:'KNOWN',accountingSource:'CONFIRMED_PAPER_FILL'},
          netPnl: -fee,
          realizedR: risk>0?-fee/risk:null,
          highestPrice: entry,
          lowestPrice: entry,
          status: "OPEN_PROTECTED",
          thesis: { ...position.thesis,strategyEntryEvidence:require('./micro-entry').fillEvidence(op,Date.parse(entryFilledAt)), entryFilledAt,entryFilledAtSource:'CONFIRMED_PAPER_FILL', initialExecution, postFillRisk: fill.risk },
        },
        { transaction },
      );
      await bot.update(
        { paperBalance: n(bot.paperBalance) - fee },
        { transaction },
      );
      let entryOrder=intent;
      await intent.update({status:'FILLED',quantity:qty,filledQuantity:qty,averagePrice:entry},{transaction});
      for (const [kind, price, status] of [
        ["SL", op.stopPrice, "ACTIVE"],
        ["TP", position.targetPrice, "ACTIVE"],
      ]) {
        const order = await db.Order.create(
          {
            positionId: position.id,
            mode: "PAPER",
            symbol: position.symbol,
            kind,
            clientOrderId: `BOTV3_${position.id}_${kind}`,
            status,
            side: op.direction,
            quantity: qty,
            filledQuantity: kind === "ENTRY" ? qty : 0,
            averagePrice: kind === "ENTRY" ? entry : null,
            stopPrice: kind === "ENTRY" ? null : price,
            workingType: "MARK_PRICE",
          },
          { transaction },
        );
      }
      await db.Fill.create(
        {
          positionId: position.id,
          orderId: entryOrder.id,
          mode: "PAPER",
          symbol: position.symbol,
          side: op.direction,
          quantity: qty,
          price: entry,
          commission: fee,
          commissionAsset: position.settlementAsset || "USDT",
          expectedPrice: op.entryReference,
          slippagePct: fill.slippagePct,
          executedAt: new Date(),
        },
        { transaction },
      );
    });
    this.onEntryFilled?.(position);
    this.entryTelemetry(position);
  }
  entryTelemetry(position){
    // Financial commit / LIVE SL+TP confirmation have already succeeded.
    // Observer failures never escape into the execution error handler.
    try{this.firstMinutes?.enqueue(position);}catch{if(this.firstMinutes)this.firstMinutes.failures=(this.firstMinutes.failures||0)+1;}
    try{this.onEntryProtected?.(position);}catch{this.telemetryFailures=(this.telemetryFailures||0)+1;}
  }
  async recoverPaperPending() {
    this.paperStopRecovery ||= new Map();
    const recovering=await db.Position.findAll({where:{mode:'PAPER',managedByBot:true,status:['OPEN_PROTECTED','OPEN_UNPROTECTED','RECONCILING']}});
    for(const p of recovering)if(p.mode==='PAPER'&&require('./stop-replacement').active(p.thesis?.stopReplacement))this.paperStopRecovery.set(p.id,p.symbol);
    const pending=await db.Position.findAll({where:{mode:'PAPER',managedByBot:true,status:'PENDING_ENTRY'}});
    for(const candidate of pending){
      if(candidate.mode!=='PAPER'||candidate.status!=='PENDING_ENTRY')continue;
      await this.paperTransaction(async transaction=>{
        const p=await db.Position.findByPk(candidate.id,{transaction,lock:transaction.LOCK.UPDATE});
        if(!p?.managedByBot||p.mode!=='PAPER'||p.status!=='PENDING_ENTRY')return;
        const fills=await db.Fill.findAll({where:{positionId:p.id,mode:'PAPER'},transaction,lock:transaction.LOCK.UPDATE});
        const orders=await db.Order.findAll({where:{positionId:p.id,mode:'PAPER'},transaction,lock:transaction.LOCK.UPDATE});
        const entry=orders.find(o=>o.kind==='ENTRY'&&o.status==='FILLED');
        const confirmed=fills.filter(f=>entry&&f.orderId===entry.id),qty=confirmed.reduce((sum,f)=>sum+n(f.quantity),0);
        const validFills=confirmed.length===fills.length&&confirmed.every(f=>f.mode==='PAPER'&&f.commission!=null&&
          f.commissionAsset===(p.settlementAsset||'USDT')&&[n(f.price),n(f.quantity),new Date(f.executedAt).getTime(),n(f.commission)].every(Number.isFinite)&&n(f.price)>0&&n(f.quantity)>0&&n(f.commission)>=0);
        if(entry&&validFills&&qty>0&&n(p.leverage)>0&&Math.abs(qty-n(entry.filledQuantity))<1e-10&&
          ['SL','TP'].every(kind=>orders.some(o=>o.kind===kind&&o.status==='ACTIVE'&&o.workingType==='MARK_PRICE'&&n(o.stopPrice)==n(kind==='SL'?p.currentStop||p.stopPrice:p.targetPrice)))){
          const price=confirmed.reduce((sum,f)=>sum+n(f.price)*n(f.quantity),0)/qty;
          const fee=confirmed.reduce((sum,f)=>sum+n(f.commission),0),risk=Math.abs(price-n(p.stopPrice))*qty;
          await p.update({status:'OPEN_PROTECTED',entryPrice:price,quantity:qty,remainingQuantity:qty,
            notional:price*qty,margin:price*qty/n(p.leverage),initialRiskUsd:risk,plannedRiskUsd:risk,entryFee:fee,fees:fee,netPnl:-fee,realizedR:risk>0?-fee/risk:null,
            thesis:{...p.thesis,entryFilledAt:new Date(Math.max(...confirmed.map(f=>new Date(f.executedAt).getTime()))).toISOString(),
              entryFilledAtSource:'DURABLE_PAPER_FILL',pendingEntryRecovery:{status:'CONFIRMED_FILL_RESTORED',at:new Date().toISOString()}}},{transaction});
        }else if(!fills.length&&!orders.some(o=>n(o.filledQuantity)>0)){
          await p.update({status:'ENTRY_FAILED',quantity:0,remainingQuantity:0,notional:0,margin:0,plannedRiskUsd:0,initialRiskUsd:0,
            closedAt:new Date(),closeReason:'ENTRY_NOT_SENT',thesis:{...p.thesis,pendingEntryRecovery:{status:'ABORTED_NO_FILL',at:new Date().toISOString()},
              executionState:{orderStatus:'NOT_SENT',exposure:'NONE',fillConfirmed:false,reconciliationPending:false}}},{transaction});
          await db.Order.update({status:'NOT_SENT',filledQuantity:0},{where:{positionId:p.id,mode:'PAPER',kind:'ENTRY'},transaction});
        }else{
          await p.update({status:'MANUAL_REVIEW_REQUIRED',thesis:{...p.thesis,pendingEntryRecovery:{status:'INCONSISTENT_DURABLE_EVIDENCE',at:new Date().toISOString()}}},{transaction});
        }
        await db.Event.create({mode:'PAPER',type:'PAPER_PENDING_ENTRY_RECOVERED',level:p.status==='MANUAL_REVIEW_REQUIRED'?'ERROR':'INFO',
          message:`${p.symbol}: recovery de intent PAPER sin inferir fills.`,metadata:{positionId:p.id,status:p.status,evidence:p.thesis.pendingEntryRecovery}},{transaction});
      });
    }
  }
  async confirmProtections(position, kinds) {
    let lastReadCode=null;
    const deadline=Date.now()+5000;
    const bounded=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Ventana de confirmación de protección agotada.'),{code:'PROTECTION_CONFIRMATION_TIMEOUT'})),Math.max(1,deadline-Date.now()));})]);}finally{clearTimeout(timer);}};
    for(let attempt=0;attempt<4;attempt++) {
      try {
        const [rows,listing]=await bounded(Promise.all([this.binance.positions(),this.binance.openOrders(position.symbol).then(open=>({open}),error=>({open:[],error}))]));
        const open=listing.open;
        if(listing.error)lastReadCode=listing.error.code || 'BINANCE_READ_ERROR';
        const row=rows.find(r=>r.symbol===position.symbol && Math.abs(n(r.positionAmt))>0);
        if(!row)throw Object.assign(Error('La exposición cambió mientras se confirmaban protecciones.'),{code:'EXECUTION_STATE_UNKNOWN'});
        const candidates=[...open];
        for(const kind of kinds) {
          const id=orderClientId(position,kind);
          if(!candidates.some(o=>o.clientOrderId===id && ['NEW','WORKING'].includes(o.status))) {
            const point=await bounded(this.binance.orderByClientId(position.symbol,id,true));
            if(point)candidates.push(point);
          }
        }
        const protection=protectiveOrders(row,candidates.filter(o=>kinds.some(kind=>o.clientOrderId===orderClientId(position,kind))),position);
        if(kinds.every(kind=>{
          const order=kind==='SL'?protection.stop:protection.target;
          return order?.clientOrderId===orderClientId(position,kind) && ['NEW','WORKING'].includes(order.status) && Math.abs(n(order.stopPrice)-n(kind==='SL'?position.stopPrice:position.targetPrice))<1e-12;
        })) {
          await this.events.add('LIVE_PROTECTION_CONFIRMED',`${position.symbol}: ${kinds.join('/')} confirmado por REST.`,'INFO',{positionId:position.id,attempts:attempt+1,orders:kinds.map(kind=>{const o=kind==='SL'?protection.stop:protection.target;return {symbol:o.symbol,clientOrderId:o.clientOrderId,orderId:o.orderId,status:o.status};})});
          return row;
        }
      } catch(error) {
        if(['EXECUTION_STATE_UNKNOWN','BINANCE_ORDER_IDENTITY_MISMATCH'].includes(error.code))throw error;
        lastReadCode=error.code || 'BINANCE_READ_ERROR';
      }
      if(Date.now()>=deadline)break;
      if(attempt<3)await (this.protectionWait || (ms=>new Promise(r=>setTimeout(r,ms))))(Math.min(250*2**attempt,deadline-Date.now()));
    }
    throw Object.assign(Error(`No se pudo confirmar ${kinds.join('/')} en Binance.`),{code:'PROTECTION_UNCONFIRMED',protectionKinds:kinds,lastReadCode});
  }
  async openLive(position, op, plan, exchange, riskContext) {
    await this.binance.assertTrading(position);
    const remoteBefore = (await this.binance.positions()).filter(p => Math.abs(n(p.positionAmt)) > 0);
    if (remoteBefore.some(p => p.symbol === position.symbol)) throw Object.assign(Error('Binance tiene una posición previa en el contrato; la entrada se cancela.'), { code: 'REJECTED_EXTERNAL_POSITION_CONFLICT' });
    const asset = (await this.binance.account()).assets?.find(a => a.asset === position.settlementAsset);
    if (!asset || n(asset.availableBalance) < n(plan.margin)) throw Object.assign(Error('El margen disponible real cambió antes de la orden.'), { code: 'INSUFFICIENT_CAPITAL' });
    const preOrder = this.portfolio.validatePostFill({ ...riskContext, opportunity: op, fillPrice: op.entryReference, quantity: plan.quantity, leverage: plan.leverage, policy: position.policySnapshot, exchange, plan });
    if (!preOrder.accepted) throw Object.assign(Error(`Validación final previa a la orden: ${preOrder.violations.join(', ')}.`), { code: 'REJECTED_PRE_ORDER_RISK', risk: preOrder });
    const mode = await this.binance.positionMode();
    if (mode.dualSidePosition === true || mode.dualSidePosition === "true")
      throw Error(
        "LIVE autónomo requiere ONE-WAY; HEDGE permanece sólo lectura.",
      );
    await this.binance.configure(
      position.symbol,
      {
        marginMode: position.policySnapshot.marginMode || "ISOLATED",
        leverage: plan.leverage,
      },
      position,
    );
    const entryQuantity=await this.binance.qQty(position.symbol,plan.quantity);
    if (Math.abs(Number(entryQuantity)-Number(plan.quantity)) > 1e-9)
      throw Object.assign(Error('La cantidad LIVE planeada no coincide con el escalón de Binance.'),{code:'EXCHANGE_FILTER'});
    await this.binance.validate(position.symbol,entryQuantity,op.entryReference);
    let commissionRate=null;
    try {commissionRate=await this.binance.commissionRate(position.symbol);} catch(error) {
      await this.events.add('LIVE_FEE_ESTIMATE_FALLBACK',`${position.symbol}: no se pudo consultar la tasa de comisión futura; se usa el límite conservador V3.`, 'WARN',{positionId:position.id,code:error.code||'BINANCE_READ_ERROR'});
    }
    await position.update({thesis:{...position.thesis,liveFeeEstimate:require('./live-fees').liveFeeEstimate(commissionRate,position.policySnapshot.liveFeeEstimatePct)}});
    // Account-specific fees can only strengthen the common floor; normalized
    // capability inputs apply through the same authority in either mode.
    exchange.accountCapabilities={...exchange.accountCapabilities,feeEstimate:position.thesis.liveFeeEstimate};
    const long = op.direction === "LONG",
      entryResult = await this.order(position, "ENTRY", {
          type: "MARKET",
          side: long ? "BUY" : "SELL",
          quantity: entryQuantity,
        }),
      entry = entryResult.remote;
    if (
      entry.status !== "FILLED" ||
      n(entry.avgPrice) <= 0 ||
      n(entry.executedQty) <= 0
    ) {
      if (n(entry.executedQty) > 0 && n(entry.avgPrice) > 0) await position.update({entryPrice:n(entry.avgPrice),quantity:n(entry.executedQty),remainingQuantity:n(entry.executedQty),status:'OPEN_UNPROTECTED'});
      throw Object.assign(Error('Entrada LIVE pendiente de reconciliar por REST.'), {code:['REJECTED','EXPIRED','CANCELED'].includes(entry.status) && n(entry.executedQty) === 0 ? 'REJECTED_ENTRY_NO_FILL' : 'EXECUTION_STATE_UNKNOWN'});
    }
    const actual = n(entry.avgPrice),
      qty = n(entry.executedQty),
      tick =
        (exchange.filters || []).find((x) => x.filterType === "PRICE_FILTER")
          ?.tickSize || ".01",
      stop = quantize(op.stopPrice, tick, "round"),
      target = quantize(require('./live-orders').initialTarget(actual,stop,op.direction,position.policySnapshot,op.strategy,exchange,op.targetCandidates[0],op.exitTargetConstraint??op.featuresSnapshot?.exitTargetConstraint), tick, "round"),
      checked = this.portfolio?.validatePostFill({
        ...riskContext,
        op: { ...op, stopPrice: stop, referenceTarget: target, targetCandidates: [target] },
        fillPrice: actual,
        quantity: qty,
        leverage: plan.leverage,
        policy: position.policySnapshot,
        exchange,
        plan,
      });
    const fillConfirmedAt=Date.now(),exchangeFillAt=Number(entry.updateTime),validExchangeFillAt=Number.isFinite(exchangeFillAt)&&exchangeFillAt>0&&exchangeFillAt<=fillConfirmedAt+1000;
    await position.update({
      entryPrice: actual,
      actualSlippagePct:
        (actual / n(op.entryReference) - 1) * (long ? 100 : -100),
      quantity: qty,
      remainingQuantity: qty,
      status: "OPEN_UNPROTECTED",
      thesis: { ...position.thesis,strategyEntryEvidence:require('./micro-entry').fillEvidence(op,validExchangeFillAt?exchangeFillAt:fillConfirmedAt), entryFilledAt:new Date(validExchangeFillAt?exchangeFillAt:fillConfirmedAt).toISOString(),entryFilledAtSource:validExchangeFillAt?'FILLED_ORDER_UPDATE_TIME':'CONFIRMATION_TIME_BOUND', postFillRisk: checked },
    });
    if (checked && !checked.accepted) {
      await this.flattenUnprotected(position);
      throw Object.assign(
        Error(`Fill LIVE fuera de límites: ${checked.violations.join(", ")}.`),
        { code: "REJECTED_POST_FILL_RISK", risk: checked },
      );
    }
    const risk = Math.abs(actual - n(stop)) * qty;
    await position.update({
      notional: actual * qty,
      margin: (actual * qty) / n(plan.leverage),
      plannedRiskUsd: risk,
      initialRiskUsd: risk,
      stopPrice: stop,
      currentStop: stop,
      targetPrice: target,
    });
    this.onEntryFilled?.(position);
    await this.order(position, "SL", {
      type: "STOP_MARKET",
      side: long ? "SELL" : "BUY",
      positionSide: "BOTH",
      closePosition: true,
      stopPrice: stop,
      workingType: "MARK_PRICE",
    });
    await this.confirmProtections(position,['SL']);
    await this.order(position, "TP", {
      type: "TAKE_PROFIT_MARKET",
      side: long ? "SELL" : "BUY",
      positionSide: "BOTH",
      closePosition: true,
      stopPrice: target,
      workingType: "MARK_PRICE",
    });
    const stopRow=await this.confirmProtections(position,['SL','TP']);
    await position.update({status:'OPEN_PROTECTED',thesis:{...position.thesis,executionState:{orderStatus:'FILLED',fillConfirmed:true,exposure:'PROTECTED',protectionsConfirmed:true,entryOrderId:String(entry.orderId),clientOrderId:orderClientId(position,'ENTRY')}}});
    this.entryTelemetry(position);
    await this.recordPostFillEconomics(position,op);
    // Do not delay the hard stop for accounting. Once protected, confirm actual
    // entry commissions and recheck the net budget before authorizing entries.
    let fills=[];
    try {fills=require('./live-trades').uniqueTrades((await this.binance.trades(position.symbol, {startTime:new Date(position.openedAt).getTime() - 60000,limit:1000})).filter(fill => String(fill.orderId) === String(entry.orderId)));}
    catch(error){await position.update({thesis:{...position.thesis,commissionAccounting:{status:'FILL_UNKNOWN',settlementAsset:position.settlementAsset,commissions:[],pendingReason:'USER_TRADES_READ_FAILED',entryOrderId:String(entry.orderId),readErrorCode:error.code||'BINANCE_REQUEST_FAILED'}}});return;}
    if (Math.abs(fills.reduce((sum, fill) => sum + n(fill.qty), 0) - qty) > 1e-8) {await position.update({thesis:{...position.thesis,commissionAccounting:{status:'FILL_UNKNOWN',settlementAsset:position.settlementAsset,commissions:[],pendingReason:'ENTRY_TRADES_INCOMPLETE',entryOrderId:String(entry.orderId)}}});return;}
    for (const fill of fills) await db.Fill.findOrCreate({where:{mode:'LIVE',symbol:position.symbol,positionId:position.id,exchangeTradeId:String(fill.id)},defaults:{positionId:position.id,orderId:entryResult.local.id,mode:'LIVE',symbol:position.symbol,exchangeTradeId:String(fill.id),side:fill.side,quantity:fill.qty,price:fill.price,commission:fill.commission,commissionAsset:fill.commissionAsset,realizedPnl:fill.realizedPnl,expectedPrice:position.expectedEntryPrice,slippagePct:position.actualSlippagePct,executedAt:new Date(n(fill.time))}});
    const commissionAccounting = await valueCommissions(fills,position.settlementAsset,position.thesis?.commissionAccounting,this.commissionResolver,{estimateRatePct:position.thesis?.liveFeeEstimate?.ratePct??position.policySnapshot.liveFeeEstimatePct});
    await position.update({thesis:{...position.thesis,commissionAccounting,initialExecution:{entryPrice:actual,quantity:qty,notional:actual*qty,margin:actual*qty/n(plan.leverage),leverage:plan.leverage,riskUsd:risk,source:'CONFIRMED_BINANCE_FILL'}}});
    if (commissionAccounting.status === 'PENDING') {
      const estimate=commissionAccounting.riskConvertedTotal;
      if(estimate===null)throw Object.assign(Error('No existe reserva verificable para la comisión pendiente.'),{code:'ACCOUNTING_RESERVE_UNAVAILABLE'});
      const estimatedRisk=this.portfolio.validatePostFill({ ...riskContext, op:{...op,stopPrice:stop,targetCandidates:[target],entryReference:n(stopRow.markPrice)||op.entryReference},fillPrice:actual,quantity:qty,leverage:plan.leverage,policy:position.policySnapshot,exchange,entryCommission:estimate,plan });
      await position.update({entryFee:null,fees:null,netPnl:null,realizedR:null,thesis:{...position.thesis,postFillRisk:{...estimatedRisk,commissionEstimated:true,commissionReserve:estimate},accountingRiskUnsafe:!estimatedRisk.accepted}});
      await this.events.add('COMMISSION_VALUATION_PENDING',pendingMessage,'WARN',{positionId:position.id,executionState:position.thesis.executionState,commissions:commissionAccounting.commissions});
      return;
    }
    const commission = commissionAccounting.convertedTotal;
    const netChecked = this.portfolio.validatePostFill({ ...riskContext, op: { ...op, stopPrice: stop, targetCandidates: [target], entryReference: n(stopRow.markPrice) || op.entryReference }, fillPrice: actual, quantity: qty, leverage: plan.leverage, policy: position.policySnapshot, exchange, entryCommission: commission, plan });
    await position.update({ entryFee: commission, fees: commission, netPnl: -commission,realizedR:risk>0?-commission/risk:null, thesis: { ...position.thesis, postFillRisk: netChecked, initialExecution: { entryPrice: actual, quantity: qty, notional: actual * qty, margin: actual * qty / n(plan.leverage), leverage: plan.leverage, riskUsd: risk, source: 'CONFIRMED_BINANCE_FILL' } } });
    await this.recordPostFillEconomics(position,op,commission);
    if (!netChecked.accepted) throw Object.assign(Error('Riesgo neto LIVE post-comisión fuera de límites.'), { code: 'REJECTED_POST_FILL_RISK', risk: netChecked });
    await position.update({ status: "OPEN_PROTECTED" });
  }
  async flattenUnprotected(position) {
    // A previous emergency MARKET remains authoritative through timeout,
    // restart and periodic retries. Never allocate a competing CLOSE intent.
    if (await db.Order.findOne({ where: { mode:'LIVE', positionId:position.id, kind:'CLOSE',
      status: { [require('sequelize').Op.notIn]: ['CANCELED','CANCELLED','REJECTED','EXPIRED','NOT_SENT'] } } }))
      throw Object.assign(Error('Cierre de seguridad pendiente de conciliación.'), { code:'ORDER_UNCERTAIN',positionIds:[position.id] });
    const remote = (await this.binance.positions()).find(
      (row) =>
        row.symbol === position.symbol && Math.abs(n(row.positionAmt)) > 0,
    );
    if (!remote) return;
    if (Math.abs(n(remote.positionAmt)) > n(position.remainingQuantity) + 1e-8 || (n(remote.positionAmt) > 0) !== (position.side === 'LONG')) throw Object.assign(Error('La posición Binance no coincide con la cantidad/lado propios. Requiere revisión manual; no se modifica exposición externa.'), { code: 'LIVE_OWNERSHIP_CONFLICT' });
    const cause=position.thesis?.executionFailure?.code || 'REJECTED_POST_FILL_RISK';
    const reason=cause==='REJECTED_POST_FILL_RISK'?'SAFETY_FLATTEN_POST_FILL_RISK':'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED';
    await position.update({closeReason:reason,thesis:{...position.thesis,safetyClose:{reason,cause,at:new Date().toISOString()}}});
    await this.events.add(
      "UNPROTECTED_AUTO_CLOSE",
      `${position.symbol}: cierre reduce-only por riesgo post-fill o protección incompleta.`,
      "CRITICAL",
      {positionId:position.id,cause,reason},
    );
    const close = (
      await this.order(
        position,
        "CLOSE",
        {
          type: "MARKET",
          side: position.side === "LONG" ? "SELL" : "BUY",
          quantity: String(Math.abs(n(remote.positionAmt))),
          reduceOnly: true,
        },
        String(Date.now()),
      )
    ).remote;
    if (close.status !== "FILLED")
      throw Error("Cierre automático no confirmado por REST.");
  }
  async closePaper(position, price, reason = "MANUAL", fraction = 1, executionContext = null) {
    const confirmationStarted=performance.now();
    if (position.managedByBot === false || position.strategy === 'IMPORTED' || position.mode !== 'PAPER') throw Object.assign(Error('Sólo se cierran posiciones PAPER propias.'), { code: 'IMPORTED_READ_ONLY' });
    if (this.closing.has(position.id)) return false;
    this.closing.add(position.id);
    try {
      let current, final = false, closedQty = 0;
      const applied = await this.paperTransaction(async (transaction) => {
        const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
        current = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!current || current.managedByBot === false || current.strategy === 'IMPORTED' || current.mode !== 'PAPER' || current.status !== 'OPEN_PROTECTED') return false;
        if(reason==='PARTIAL_TAKE_PROFIT'&&current.partialTaken)return false;
        const reduction=reason==='PARTIAL_TAKE_PROFIT'&&current.policySnapshot?.strategyRevision===require('./live-fees').REVISION
          ? require('./live-orders').strategyPartialQuantity(current,fraction) : require('./live-orders').reductionQuantity(current,fraction);
        const remaining = n(current.remainingQuantity), qty = reduction.quantity;
        if (qty <= 0) return false;
        const policy = current.policySnapshot || {},
          cost = paperExecutionPrice(price, current.side, policy, executionContext || { ...(current.thesis?.opportunity || {}), source: 'ENTRY_SNAPSHOT_FALLBACK' }, 'EXIT'),
          fill = cost.price, fee = fill * qty * n(policy.paperFeePct) / 100,
          gross = (fill - n(current.entryPrice)) * qty * (current.side === 'LONG' ? 1 : -1);
        final = remaining - qty < 1e-10;
        closedQty = qty;
        const nextNet = n(current.netPnl) + gross - fee,
          nextGross = n(current.grossPnl) + gross,
          nextFees = n(current.fees) + fee,
          nextQty = final ? 0 : reduction.remainingQuantity,
          nextRisk = final
            ? 0
            : (n(current.plannedRiskUsd) * nextQty) / remaining,
          order = await db.Order.create(
            {
              positionId: current.id,
              mode: "PAPER",
              symbol: current.symbol,
              kind: final ? "CLOSE" : "PARTIAL",
              clientOrderId: `BOTV3_${current.id}_${final ? "CLOSE" : `PARTIAL_${Date.now()}`}`,
              status: "FILLED",
              side: current.side === "LONG" ? "SELL" : "BUY",
              quantity: qty,
              filledQuantity: qty,
              averagePrice: fill,
            },
            { transaction },
          );
        const closedAt=final ? new Date() : null;
        const fundingEvidence=final ? require('./accounting').fundingResult({...(current.toJSON ? current.toJSON() : current),status:'CLOSED',closedAt}) : null;
        await current.update(
          {
            remainingQuantity: nextQty,
            plannedRiskUsd: nextRisk,
            margin: final ? 0 : n(current.margin)*nextQty/remaining,
            notional: final ? 0 : n(current.notional)*nextQty/remaining,
            grossPnl: nextGross,
            fees: nextFees,
            ...(fundingEvidence?.fundingKnown && current.funding==null ? {funding:fundingEvidence.fundingAmount,
              fundingState:{...current.fundingState,accountingStatus:'KNOWN',accountingSource:fundingEvidence.fundingSource}} : {}),
            netPnl: nextNet,
            realizedR: nextNet / Math.max(1e-12, n(current.initialRiskUsd)),
            partialTaken: !final || current.partialTaken,
            exitPrice: final ? fill : current.exitPrice,
            status: final ? "CLOSED" : "OPEN_PROTECTED",
            closedAt,
            closeReason: final ? reason : null,
            exitState: {
              ...(current.exitState || {}),
              ...(!final ? require('./stop-improvement').partialMilestone(current,{orderId:order.id},null) : {}),
              partialTaken: !final || current.partialTaken,
              lastExitReason: reason,
              lastExitAt: new Date().toISOString(),
              lastExecutionCost: cost,
              executionCosts: [...(current.exitState?.executionCosts || []), { orderId: order.id, quantity: qty, at: new Date().toISOString(), ...cost }],
            },
          },
          { transaction },
        );
        if(final){
          const observations=require('./trade-analytics').freezePositionExcursion(current,current.closedAt,fill);
          if(Object.keys(observations).length)await current.update(observations,{transaction});
        }
        await bot.update(
          { paperBalance: n(bot.paperBalance) + gross - fee },
          { transaction },
        );
        await db.Fill.create(
          {
            positionId: current.id,
            orderId: order.id,
            mode: "PAPER",
            symbol: current.symbol,
            side: order.side,
            quantity: qty,
            price: fill,
            commission: fee,
            commissionAsset: current.settlementAsset || "USDT",
            realizedPnl: gross,
            expectedPrice: price,
            slippagePct: cost.slippagePct,
            executedAt: new Date(),
          },
          { transaction },
        );
        if (final)
          await db.Order.update(
            { status: "CANCELED" },
            {
              where: { positionId: current.id, status: "ACTIVE" },
              transaction,
            },
          );
        return true;
      });
      if (!applied) return false;
      if (final) {
        await this.events.add(
          "POSITION_CLOSED",
          `${current.symbol} ${reason} · ${n(current.netPnl).toFixed(2)}`,
          "INFO",
          { positionId: current.id },
        );
      } else {
        // The partial is committed. Schedule protection independently of the next contract tick.
        require('./technical-metrics').metrics.observe('paperPartialConfirmation',performance.now()-confirmationStarted);
        this.onPartialConfirmed?.(current);
        await this.events.add(
          "POSITION_PARTIAL",
          `${current.symbol}: salida parcial ${closedQty}.`,
          "INFO",
          { positionId: current.id },
        );
      }
      return true;
    } finally {
      this.closing.delete(position.id);
    }
  }
  async replaceLiveStop(position,newStop,reason='PROTECTED_STOP') {
    return this.exclusive(async()=>{
      const current=await db.Position.findByPk(position.id);
      if(!current?.managedByBot||current.mode!=='LIVE')throw Object.assign(Error('Posición ajena: sólo lectura.'),{code:'LIVE_OWNERSHIP_CONFLICT'});
      const rules=current.policySnapshot?.strategyPolicies?.[current.strategy] || current.policySnapshot?.exitRules?.[current.strategy] || {};
      const partialBE=reason==='BREAK_EVEN' && current.status==='RECONCILING' && current.partialTaken===true &&
        n(current.remainingQuantity)>0 && require('./stop-improvement').breakEvenEligible(current,-Infinity,rules);
      if(current.status!=='OPEN_PROTECTED'&&!partialBE)return false;
      if((await db.Order.findAll({where:{...liveExecutionState.pendingWhere,positionId:current.id},attributes:['kind','status']})).some(liveExecutionState.unresolved))return false;
      if(partialBE && !(await db.Order.findAll({where:{positionId:current.id,mode:'LIVE',kind:'PARTIAL',status:'FILLED'}}))
        .some(order=>order.kind==='PARTIAL'&&order.status==='FILLED'&&n(order.filledQuantity)>0))return false;
      return new (require('./stop-replacement').StopReplacement)(this).replace(current,newStop,reason);
    });
  }
  async recoverStopReplacements() {
    const positions=await db.Position.findAll({where:{mode:'LIVE',managedByBot:true,status:active}});
    const errors=[];
    for(const p of positions)if(require('./stop-replacement').active(p.thesis?.stopReplacement)){
      this.revision=(this.revision||0)+1;
      try{await new (require('./stop-replacement').StopReplacement)(this).recover(p);}
      catch(error){errors.push(error);}
    }
    // A crash may occur after the confirmed partial checkpoint and before a
    // replacement intent exists. Resume the protection milestone during recovery.
    for(const p of positions){
      const rules=p.policySnapshot?.strategyPolicies?.[p.strategy] || p.policySnapshot?.exitRules?.[p.strategy] || {};
      if(!['OPEN_PROTECTED','RECONCILING'].includes(p.status) || !p.partialTaken || !(n(p.remainingQuantity)>0) ||
        !require('./stop-improvement').breakEvenEligible(p,-Infinity,rules) || require('./stop-improvement').breakEvenApplied(p) ||
        require('./stop-replacement').active(p.thesis?.stopReplacement))continue;
      const orders=await db.Order.findAll({where:{positionId:p.id,mode:'LIVE'}});
      if(orders.some(liveExecutionState.unresolved) || !orders.some(order=>order.kind==='PARTIAL'&&order.status==='FILLED'&&n(order.filledQuantity)>0))continue;
      this.revision=(this.revision||0)+1;
      try{
        const buffer=require('./live-fees').breakEvenBuffer(p);
        if(buffer===null)throw Object.assign(Error('No se puede estimar el buffer de comisiones LIVE.'),{code:'LIVE_FEE_ESTIMATE_INVALID'});
        await new (require('./stop-replacement').StopReplacement)(this).replace(p,n(p.entryPrice)+(p.side==='LONG'?buffer:-buffer),'BREAK_EVEN');
      }catch(error){if(!(error.code==='INVALID_STOP_IMPROVEMENT'&&error.retryableBreakEven===true))errors.push(error);}
    }
    return errors;
  }
  async closeLiveFraction(position, fraction, reason = "PARTIAL", observedR = null) {
    return this.exclusive(async () => {
      const current = await db.Position.findByPk(position.id);
      if (!current?.managedByBot)
        throw Error("Posición importada: sólo lectura.");
      if (current.partialTaken || current.status !== 'OPEN_PROTECTED' || require('./stop-replacement').active(current.thesis?.stopReplacement)) return false;
      if((await db.Order.findAll({where:{...liveExecutionState.pendingWhere,positionId:current.id},attributes:['kind','status']})).some(liveExecutionState.unresolved))return false;
      const contract=await this.binance.exchange(current.symbol,{requireTrading:false});
      const reductionPosition={...current.toJSON(),exchangeSnapshot:contract};
      const qty = (reason==='PARTIAL_TAKE_PROFIT'&&current.policySnapshot?.strategyRevision===require('./live-fees').REVISION
        ? require('./live-orders').strategyPartialQuantity(reductionPosition,fraction) : require('./live-orders').reductionQuantity(reductionPosition,fraction)).text;
      if (n(qty) <= 0) throw Error("Cantidad parcial inválida.");
      // A confirmed intent survives a crash before the Position update. Reuse it;
      // the deterministic identity also makes an ambiguous intent lookup-only.
      const previous=(await db.Order.findAll({where:{positionId:current.id,mode:'LIVE',kind:'PARTIAL',status:'FILLED'}}))
        .find(order=>order.kind==='PARTIAL'&&order.status==='FILLED'&&n(order.filledQuantity)>0);
      const result = previous ? {status:'FILLED',executedQty:previous.filledQuantity,orderId:previous.exchangeOrderId} : (
        await this.order(
          current,
          "PARTIAL",
          {
            type: "MARKET",
            side: current.side === "LONG" ? "SELL" : "BUY",
            quantity: qty,
            reduceOnly: true,
          },
          "strategy-partial",
        )
      ).remote;
      if (result.status !== "FILLED")
        throw Error("Salida parcial LIVE no confirmada.");
      await current.update({
        status: "RECONCILING",
        partialTaken: true,
        remainingQuantity: Math.max(0, n(current.remainingQuantity) - n(result.executedQty)),
        exitState: { ...(current.exitState || {}), lastExitReason: reason,
          ...require('./stop-improvement').partialMilestone(current,result,observedR) },
      });
      return result;
    });
  }
  async closeLive(position, reason = "MANUAL", unique = Date.now().toString(36)) {
    return this.exclusive(async () => {
      position=await db.Position.findByPk(position.id);
      if(!position||['CLOSED','ENTRY_FAILED'].includes(position.status)||require('./stop-replacement').active(position.thesis?.stopReplacement))return false;
      if (!position.managedByBot)
        throw Error("Posición importada: sólo lectura.");
      // A previous market close owns this position until reconciliation. The
      // next tick/manual callback must not allocate a second closing intent.
      if(await db.Order.findOne({where:{mode:'LIVE',positionId:position.id,kind:'CLOSE',[require('sequelize').Op.or]:[{status:null},{status:{[require('sequelize').Op.notIn]:['CANCELED','CANCELLED','REJECTED','EXPIRED','NOT_SENT']}}]}}))return false;
      await this.binance.assertTrading(position, "CLOSE");
      const remote = (await this.binance.positions()).find(
        (x) => x.symbol === position.symbol && Math.abs(n(x.positionAmt)) > 0,
      );
      if (!remote)
        throw Error(
          "Binance informa posición flat; reconcilie antes de cerrar.",
        );
      if (Math.abs(n(remote.positionAmt)) > n(position.remainingQuantity) + 1e-8 || (n(remote.positionAmt) > 0) !== (position.side === 'LONG')) throw Object.assign(Error('La exposición Binance cambió fuera de V3. No se cerrará una cantidad ajena.'), { code: 'LIVE_OWNERSHIP_CONFLICT' });
      const result = (
        await this.order(
          position,
          "CLOSE",
          {
            type: "MARKET",
            side: position.side === "LONG" ? "SELL" : "BUY",
            quantity: String(Math.abs(n(remote.positionAmt))),
            reduceOnly: true,
          },
          unique,
        )
      ).remote;
      if (result.status !== "FILLED") throw Error("Cierre no confirmado.");
      const still = (await this.binance.positions()).some(
        (x) => x.symbol === position.symbol && Math.abs(n(x.positionAmt)) > 0,
      );
      if (still) throw Error("Binance sigue informando posición abierta.");
      for (const item of (
        await this.binance.openOrders(position.symbol)
      ).filter((x) => x.clientOrderId?.startsWith(`BOTV3_${position.id}_`)))
        await this.binance.cancel(item, position);
      await position.update({ status: "RECONCILING", closeReason: reason });
      return true;
    });
  }
}
module.exports = ExecutionService;
