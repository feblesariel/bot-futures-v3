const db = require('../models');
const { Op, where, json } = require('sequelize');
const { formatNotification, isKnownReason, reconciliationReasons } = require('./notification-formatters');
const { projectPositionHistory, historicalSize } = require('./position-history');
const { NotificationDelivery, waiting } = require('./notification-delivery');
const { partialNet, finalFillsConfirmed, beConfirmed } = require('./notification-accounting');
const plain = row => row?.toJSON ? row.toJSON() : row;
const keyed = key => where(json('metadata.key'), key);
const positionEvents = new Set(['POSITION_OPENED','POSITION_CLOSED','POSITION_PARTIAL','MANUAL_BINANCE_CLOSE','MANUAL_BINANCE_PARTIAL','COMMISSION_VALUED','SAFETY_POSITION_CLOSED','STOP_UPDATED','SL_REPLACE_STATE']);
const criticalEvents = new Set(['UNPROTECTED_AUTO_CLOSE','UNPROTECTED_CLOSE_FAILED','LIVE_OWNERSHIP_CONFLICT','LIVE_MANUAL_REVIEW_REQUIRED','LIVE_ORDER_ERROR','PROTECTION_FAILED','LEASE_LOST','LIVE_RECONCILIATION_TIMEOUT','BINANCE_AUTH_FAILURE']);
const timestamp = value => value==null ? NaN : new Date(value).getTime();

class OperationalNotifications {
  constructor(engine, telegram, { now = () => Date.now(), incidentDelayMs = 10000, incidentCooldownMs = 300000 } = {}) {
    Object.assign(this, { engine, telegram, now });
    this.startedAt = now();
    this.queue = Promise.resolve();
    this.baselineOpen = new Set();
    this.sweepSince = this.startedAt;
    this.closed = false;
    this.incidentDelayMs=incidentDelayMs;this.incidentCooldownMs=incidentCooldownMs;
    this.pendingPositions=new Set();
    this.pendingSince=new Map();
    this.capitalObservations=new Map();
    this.delivery=new NotificationDelivery(telegram,{now,logger:engine.logger,canSend:()=>!this.closed});
  }
  enqueue(task) {
    // Only the observer waits for Telegram. Financial callbacks never do.
    this.queue = this.queue.then(() => this.closed ? undefined : task()).catch(() => {
      this.engine.logger?.warn?.({type:'TELEGRAM_OBSERVER_ERROR',code:'NOTIFICATION_PROCESSING_FAILED'});
    });
    return this.queue;
  }
  start() {
    this.observing=true;
    // Observe the existing risk computation wherever it runs, including
    // headless decisions and post-fill checks. Never compute risk here.
    if (this.engine.portfolio?.state) {
      const portfolio=this.engine.portfolio,original=portfolio.state;
      this.originalRiskState=original;
      this.observedRiskState=async (...args)=>{
        const risk=await original.apply(portfolio,args);
        void this.observeRisk({mode:args[0],settlementAsset:args[1]?.settlementAsset},risk).catch(()=>{});
        return risk;
      };
      portfolio.state=this.observedRiskState;
    }
    this.enqueue(async()=>{await this.initializeObserver();await this.recoverLifecycle(await this.engine.config());});
    this.engine.events.onOperationalEvent = event => {
      if(positionEvents.has(event.type)||criticalEvents.has(event.type)||['ENGINE_STATE_CHANGED','ENGINE_DEGRADATION_ESCALATED','MARKET_SYMBOL_STALE','MARKET_SYMBOL_RECOVERED'].includes(event.type))
        return this.enqueue(() => this.onEvent(event));
    };
    this.timer = setInterval(() => { if (!this.sweeping) { this.sweeping=true; void this.enqueue(() => this.sweep()).finally(()=>{this.sweeping=false;}); } }, 5000);
    this.timer.unref();
  }
  async initializeObserver() {
    this.notificationSince=await this.delivery.epoch(this.startedAt);
    const open=await db.Position.findAll({where:{managedByBot:true,status:'OPEN_PROTECTED'}});
    this.baselineOpen=new Set(open.filter(p=>timestamp(p.openedAt)<this.notificationSince).map(p=>p.id));
    this.initialized=true;
    await this.delivery.drain();
    for(const p of open)if(!this.baselineOpen.has(p.id))await this.observePosition(p);
    const bot=await this.engine.config();
    await this.recoverLifecycle(bot);
    await this.recoverCloses(bot);
  }
  async recoverLifecycle(bot) {
    if(this.notificationSince==null)return;
    const records=await db.Event.findAll({where:{mode:bot.mode,type:['ENGINE_STATE_CHANGED','POSITION_OPENED'],
      createdAt:{[Op.gte]:new Date(this.notificationSince)},id:{[Op.gt]:this.lifecycleCursor||0}},order:[['id','ASC']],limit:25});
    for(const event of records){await this.onEvent(event);this.lifecycleCursor=event.id;}
  }
  stop() {
    this.closed=true; clearInterval(this.timer); this.engine.events.onOperationalEvent=null;
    if(this.observedRiskState&&this.engine.portfolio?.state===this.observedRiskState)this.engine.portfolio.state=this.originalRiskState;
  }
  async deliver(key, type, data, options={}) {
    const category = ({START:'engine',STOP:'engine',RECOVERY:'incident',ENTRY:'entry',PARTIAL:'partial',BREAK_EVEN:'partial',CLOSE:'close',DEGRADED:'incident',CRITICAL:'incident'})[type];
    const config=await db.TelegramConfiguration.findOne();
    if(category && config?.notificationPreferences?.[category] === false) return {disabled:true};
    const occurredAt=options.occurredAt??this.now(),enabledAt=Date.parse(config?.notificationPreferences?._delivery?.enabledAt);
    const beforeActivation=Number.isFinite(enabledAt)&&timestamp(occurredAt)<enabledAt;
    const disabled=process.env.DISABLE_NOTIFICATIONS==='true'||!config?.enabled||beforeActivation;
    const message=formatNotification(type,data);
    if (!message) return {ignored:true};
    const context=data.position||data;
    const marker=await this.delivery.register(key,context,type,message,{...options,occurredAt,disabled,errorCode:disabled?(beforeActivation?'BEFORE_ACTIVATION':'TELEGRAM_DISABLED'):null});
    if(marker.metadata.status==='DISABLED')return this.delivery.result(marker,{disabled:true});
    if (marker.metadata.suppressed) return {suppressed:true};
    return this.delivery.attempt(marker);
  }
  async onEvent(event) {
    if(this.observing&&!this.initialized)await this.initializeObserver();
    const meta=event.metadata||{};
    if (positionEvents.has(event.type) && meta.positionId) {
      const position=await db.Position.findByPk(meta.positionId);
      if (position) await this.observePosition(position,{openingEvent:event.type==='POSITION_OPENED'?event:null});
      return;
    }
    if (['MARKET_SYMBOL_STALE','MARKET_SYMBOL_RECOVERED'].includes(event.type)) {
      const bot=await this.engine.config();
      const recovered=event.type==='MARKET_SYMBOL_RECOVERED';
      if(meta.transport?.shared!==true){
        const position=await db.Position.findOne({where:{mode:bot.mode,symbol:meta.symbol,managedByBot:true,status:'OPEN_PROTECTED'}});
        await this.incident(`market:${bot.mode}:${bot.settlementAsset}:${meta.symbol}`,{mode:bot.mode,settlementAsset:bot.settlementAsset,symbol:meta.symbol,market:true,
          reason:'MARKET_WS_STALE',globalHealthy:this.normalOperation(bot),globalBlocked:this.engine.market.snapshot?.().globalBlocked===true,
          protectionsConfirmed:position?.status==='OPEN_PROTECTED'&&position?.thesis?.executionState?.protectionsConfirmed===true},
          {recovered,delayMs:position?this.incidentDelayMs:Math.max(60000,this.incidentDelayMs)});
        return;
      }
      if(recovered&&!this.allWatchedFresh())return;
      // Shared transport incidents are one market episode, never one alert per
      // affected contract. Financial protection incidents retain their own keys.
      await this.incident(`market:${bot.mode}:${bot.settlementAsset}:global`,{mode:bot.mode,settlementAsset:bot.settlementAsset,market:true,sharedMarket:true,
        occurredAt:event.createdAt||this.now(),reason:'MARKET_WS_STALE',globalHealthy:this.normalOperation(bot),globalBlocked:this.engine.market.snapshot?.().globalBlocked===true}, {recovered});
      return;
    }
    if (event.type!=='ENGINE_STATE_CHANGED' && event.type!=='ENGINE_DEGRADATION_ESCALATED' && !criticalEvents.has(event.type)) return;
    const bot=await this.engine.config();
    const positions=await db.Position.findAll({where:{mode:event.mode,settlementAsset:meta.settlementAsset||bot.settlementAsset,managedByBot:true,status:['PENDING_ENTRY','OPEN_PROTECTED','OPEN_UNPROTECTED','RECONCILING','CLOSING','MANUAL_REVIEW_REQUIRED']}});
    const affected=positions.find(p=>(meta.positionIds||[]).includes(p.id));
    const data={mode:event.mode,settlementAsset:meta.settlementAsset||bot.settlementAsset,openPositions:positions.length,state:meta.to||bot.state,reason:isKnownReason(meta.errorCode)?meta.errorCode:meta.reason||meta.errorCode,symbol:affected?.symbol,
      autoRecoverable:meta.autoRecoverable,requiresManualStart:meta.requiresManualStart,entriesBlocked:true,at:event.createdAt,
      pendingProtections:positions.some(p=>Number(p.remainingQuantity)>0&&(p.status!=='OPEN_PROTECTED'||p.mode==='LIVE'&&p.thesis?.executionState?.protectionsConfirmed!==true)),
      protectedPositions:positions.filter(p=>p.status==='OPEN_PROTECTED'&&(p.mode!=='LIVE'||p.thesis?.executionState?.protectionsConfirmed===true)).length,
      managingPositions:Boolean(this.engine.reconcileTimer),protectionsConfirmed:positions.length>0&&positions.every(p=>p.status==='OPEN_PROTECTED'&&(p.mode!=='LIVE'||p.thesis?.executionState?.protectionsConfirmed===true))};
    let type;
    if (criticalEvents.has(event.type)) {
      const p=meta.positionId?await db.Position.findByPk(meta.positionId):null;
      Object.assign(data,{symbol:p?.symbol,reason:event.type==='UNPROTECTED_CLOSE_FAILED'?'SAFETY_CLOSE_FAILED':meta.reason||p?.thesis?.safetyClose?.reason||(reconciliationReasons.has(event.type)?event.type:'EXECUTION_FAILED'),safetyCloseRequested:event.type==='UNPROTECTED_AUTO_CLOSE',safetyCloseFailed:event.type==='UNPROTECTED_CLOSE_FAILED',state:event.type==='UNPROTECTED_CLOSE_FAILED'?'RECONCILING':p?.status||data.state,
        protectionsConfirmed:p?.status==='OPEN_PROTECTED'&&(p.mode!=='LIVE'||p.thesis?.executionState?.protectionsConfirmed===true)});
      if(['LEASE_LOST','LIVE_RECONCILIATION_TIMEOUT','BINANCE_AUTH_FAILURE'].includes(event.type))data.reason=event.type==='LIVE_RECONCILIATION_TIMEOUT'?'RECONCILIATION_TIMEOUT':event.type;
      type='CRITICAL';
    } else if (meta.to==='RUNNING') {
      if (meta.from==='STARTING') await this.lifecycle(event,'START',data);
      await this.recoverIncidents(bot);return;
    } else if (['PAUSED','STOPPED'].includes(meta.to) && meta.from && !['STARTING','STOPPED','PAUSED'].includes(meta.from)) {
      await this.lifecycle(event,'STOP',data);return;
    } else if (['DEGRADED','ERROR'].includes(meta.to)) type=meta.component==='EXECUTION'?'CRITICAL':'DEGRADED';
    else if (meta.to==='RECONCILING' && ['RUNNING','DEGRADED','RECONCILING'].includes(meta.from)) type='DEGRADED';
    if (type) {
      data.market=['MARKET_WS_STALE','MARKET_NOT_READY'].includes(data.reason);
      if(data.market){data.sharedMarket=true;data.symbol=undefined;data.occurredAt=event.createdAt||this.now();}
      const family=reconciliationReasons.has(data.reason)?'reconciliation':data.reason;
      const scope=family==='reconciliation'?'global':data.symbol || 'global';
      const key=data.market?`market:${event.mode}:${data.settlementAsset}:global`:`problem:${event.mode}:${data.settlementAsset}:${family}:${scope}`;
      await this.incident(key,data,{immediate:type==='CRITICAL',type});
    }
  }
  async lifecycle(event,type,data) {
    if (event.id==null) return;
    const context=event.metadata?.notificationContext || {},key=`engine:${event.id}:${type}`;
    const observed=this.capitalObservations.get(`${data.mode}:${data.settlementAsset}`);
    const payload={...data,policy:context.policy,analyzedMarkets:context.analyzedMarkets,activeWatch:context.activeWatch,
      operatingCapital:observed && this.now()-observed.at>=0 && this.now()-observed.at<=30000 ? observed.capital : null};
    const record=await db.sequelize.transaction(async transaction=>{
      await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
      return await db.Event.findOne({where:{type:'TELEGRAM_ENGINE_PENDING',[Op.and]:keyed(key)},transaction}) ||
        db.Event.create({mode:data.mode,type:'TELEGRAM_ENGINE_PENDING',level:'INFO',message:'Notificación de transición del motor.',metadata:{key,type,data:payload,state:'WAITING'}},{transaction});
    });
    await this.flushLifecycle(record);
  }
  async flushLifecycle(record) {
    if (record.metadata.state!=='WAITING' || this.engine.starting || this.engine.stopping) return;
    if (new Date(record.createdAt).getTime()<(this.notificationSince ?? this.startedAt)) {
      await record.update({metadata:{...record.metadata,state:'DONE'}});return;
    }
    const {type,data,key}=record.metadata,bot=await this.engine.config();
    const observed=this.capitalObservations.get(`${data.mode}:${data.settlementAsset}`);
    if(observed && this.now()-observed.at>=0 && this.now()-observed.at<=30000) data.operatingCapital=observed.capital;
    if (bot.mode===data.mode && bot.settlementAsset===data.settlementAsset &&
        (type==='START'?bot.state==='RUNNING':['PAUSED','STOPPED'].includes(bot.state))) await this.deliver(key,type,data,{occurredAt:record.createdAt});
    await record.update({metadata:{...record.metadata,state:'DONE'}});
  }
  async observePosition(record,{openingEvent=null}={}) {
    const p=plain(record);
    if (!p.managedByBot || p.strategy==='IMPORTED') return;
    const bot=await this.engine.config();
    if(p.mode!==bot.mode || p.settlementAsset!==bot.settlementAsset ||
      p.mode==='PAPER' && Number(bot.paperGeneration)>0 && Number(p.paperGeneration)!==Number(bot.paperGeneration) ||
      p.mode==='LIVE' && this.activeCloseScope?.mode==='LIVE' && Number(p.thesis?.accountingPeriod?.generation || 1)!==this.activeCloseScope.generation)return;
    const [orders,fills] = await Promise.all([
      db.Order.findAll({where:{positionId:p.id},order:[['id','ASC']]}),db.Fill.findAll({where:{positionId:p.id},order:[['id','ASC']]})
    ]);
    const view=this.engine.positionView?.(record)||p;
    const audit=projectPositionHistory(view,orders,fills);
    if (!audit) return;
    const size=historicalSize(p,orders,fills),position={...view,...audit,baseAsset:this.engine.universe?.get(p.symbol)?.baseAsset,exitPrice:p.exitPrice||size?.averageExitPrice};
    const state=p.thesis?.executionState||{};
    const since=Math.max(this.pendingSince.get(p.id) ?? this.notificationSince ?? this.startedAt,this.notificationSince ?? -Infinity);
    let accountingPending=false;
    const liveReady=p.mode!=='LIVE'||(state.fillConfirmed===true&&state.protectionsConfirmed===true&&!state.reconciliationPending&&
      !['ORDER_UNCERTAIN','AWAITING_RECONCILIATION','MANUAL_REVIEW_REQUIRED'].includes(state.orderResolutionState)&&p.thesis?.commissionAccounting?.status!=='FILL_UNKNOWN'&&
      p.thesis?.postFillRisk?.accepted!==false&&!p.thesis?.accountingRiskUnsafe);
    const entryOrderIds=new Set(orders.filter(o=>o.kind==='ENTRY').map(o=>String(o.id)));
    const hasEntryFill=fills.some(f=>entryOrderIds.has(String(f.orderId))&&Number(f.quantity)>0);
    const ownedEntryFill=p.mode!=='LIVE'||hasEntryFill;
    // POSITION_OPENED is emitted after protected execution/post-fill admission.
    // A short-lived trade may already be CLOSED when its observer runs. Keep
    // that durable opening fact without changing the actual position status.
    const historicalOpen=p.status==='CLOSED'&&hasEntryFill&&size?.quantity>0&&openingEvent?.type==='POSITION_OPENED'&&
      Number(openingEvent.metadata?.positionId)===Number(p.id)&&timestamp(openingEvent.createdAt)>=since&&
      p.thesis?.postFillRisk?.accepted!==false&&!p.thesis?.accountingRiskUnsafe;
    const entryConfirmed=p.status==='OPEN_PROTECTED'&&liveReady&&size?.quantity>0||historicalOpen;
    // OPEN_PROTECTED precedes the final net post-fill check. A sweep must
    // wait until that execution releases its lock, even if the stop is ready.
    if (entryConfirmed && ownedEntryFill && !this.engine.execution?.lock && !this.baselineOpen.has(p.id)) {
      await this.deliver(`position:${p.id}:entry`,'ENTRY',{position:historicalOpen?{...position,status:'OPEN_PROTECTED'}:position},{positionId:p.id,occurredAt:p.openedAt});
    }
    for (const event of audit.managementTimeline) {
      if (new Date(event.at).getTime()<since) continue;
      if (['PARTIAL_EXIT','MANUAL_BINANCE_PARTIAL'].includes(event.type)) {
        // A filled order response alone is not enough: require owned fills.
        if (!fills.some(f=>String(f.orderId)===String(event.orderId))) continue;
        if (p.mode==='LIVE' && (p.thesis?.commissionAccounting?.status==='FILL_UNKNOWN' || state.reconciliationPending || state.historicalFillState!=='CONFIRMED')) {
          accountingPending=true;await this.waitPosition(p,since);continue;
        }
        const net=partialNet(p,event.orderId,orders,fills);
        await this.deliver(`position:${p.id}:partial:${event.orderId}`,'PARTIAL',{position,partial:{netPnl:net,
          accountingConfirmed:net!==null,valuationPending:net===null,
          bePending:p.exitState?.breakEven?.eligible===true&&!p.exitState.breakEven.applied}},{positionId:p.id,occurredAt:event.at});
      }
      if(beConfirmed(p,event,orders))await this.deliver(`position:${p.id}:be:${event.id}`,'BREAK_EVEN',{position,confirmed:true},{positionId:p.id,occurredAt:event.at});
    }
    if(p.status==='CLOSED' && Number.isFinite(timestamp(p.closedAt)) && timestamp(p.closedAt)>=since) {
      const result=audit.realizedResult;
      // R is a derived statistic and is no longer printed. A missing R must
      // not silence a durable close with fully reconciled fills/fees/funding.
      const notificationBlock=result.blockingReason==='REALIZED_R_PENDING'?null:result.blockingReason;
      if(result.blockingReason==='REALIZED_R_PENDING')position.realizedResult={...result,accountingComplete:true,blockingReason:null};
      const previousDelivery=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(`position:${p.id}:close`)}});
      if(previousDelivery){
        const pending=await db.Event.findOne({where:{type:'TELEGRAM_PENDING',[Op.and]:keyed(`position:${p.id}:accounting`)}}) ||
          await this.waitPosition(p,since,{kind:'FINAL_CLOSE',dedupeKey:`position:${p.id}:close`,closeReason:p.closeReason,closedAt:p.closedAt,
            accountingComplete:result.accountingComplete,fundingKnown:result.fundingKnown,fundingAmount:result.fundingAmount,realizedR:result.realizedR});
        if(pending.metadata.state==='WAITING')await this.finishPosition(p.id,{deliveryStatus:previousDelivery.metadata.status,
          attemptCount:previousDelivery.metadata.attemptCount,attemptedAt:previousDelivery.metadata.lastAttemptAt},pending);
        return;
      }
      const blockingReason=!(size?.quantity>0) ? 'ENTRY_FILL_EVIDENCE_MISSING' : notificationBlock || (!finalFillsConfirmed(p,orders,fills) ? 'EXIT_FILL_EVIDENCE_INCOMPLETE' : null) ||
        (p.mode==='LIVE' && result.source!=='POSITION_ACCOUNTING' ? 'ACCOUNTING_INCOMPLETE' : null);
      const pending=await this.waitPosition(p,since,{kind:'FINAL_CLOSE',dedupeKey:`position:${p.id}:close`,closeReason:p.closeReason,closedAt:p.closedAt,
        accountingComplete:blockingReason===null,fundingKnown:result.fundingKnown,fundingAmount:result.fundingAmount,
        fundingSource:result.fundingSource,realizedR:result.realizedR,blockingReason});
      if(blockingReason)return;
      // The outbox owns retries; the position key is independent of partials.
      let delivery;
      try {delivery=await this.deliver(`position:${p.id}:close`,'CLOSE',{position},{positionId:p.id,occurredAt:p.closedAt});}
      catch {
        await this.waitPosition(p,since,{blockingReason:'NOTIFICATION_PREPARATION_FAILED'});
        return;
      }
      await this.finishPosition(p.id,delivery,pending);
    }
    if (p.status==='OPEN_PROTECTED' && !accountingPending && this.pendingPositions.has(p.id)) await this.finishPosition(p.id);
  }
  async finishPosition(id,delivery=null,pendingRecord=null) {
    this.pendingPositions.delete(id);this.pendingSince.delete(id);
    const pending=pendingRecord || await db.Event.findOne({where:{type:'TELEGRAM_PENDING',[Op.and]:keyed(`position:${id}:accounting`)}});
    if(!pending)return;
    const status=delivery?.deliveryStatus;
    const state=!delivery || ['SENT','DISABLED'].includes(status) ? 'DONE' : waiting.has(status) ? 'WAITING' : status ? 'REVIEW_REQUIRED' : 'WAITING';
    const metadata={...pending.metadata,state,finalStatus:status || (delivery?.disabled?'DISABLED':delivery?.ignored?'FORMATTER_UNAVAILABLE':'DONE'),
      ...(delivery?{attemptCount:delivery.attemptCount ?? (status==='CLAIMED'?null:['SENT','DELIVERY_UNCONFIRMED'].includes(status)?1:0),
        lastAttemptAt:delivery.attemptedAt || null,blockingReason:state==='WAITING'?(waiting.has(status)?'DELIVERY_RETRY_PENDING':delivery.disabled?'NOTIFICATION_DISABLED':'FORMATTER_UNAVAILABLE'):
          state==='REVIEW_REQUIRED'?(status==='DISABLED'?'NOTIFICATION_DISABLED':status==='SUPPRESSED'?'NOTIFICATION_SUPPRESSED':'DELIVERY_UNCONFIRMED'):null}:{} )};
    await pending.update({metadata});
    if(state==='WAITING'){this.pendingPositions.add(id);this.pendingSince.set(id,metadata.since);}
  }
  async waitPosition(p,since,evidence={}) {
    this.pendingPositions.add(p.id);this.pendingSince.set(p.id,since);
    return db.sequelize.transaction(async transaction=>{
      await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
      const key=`position:${p.id}:accounting`;
      const previous=await db.Event.findOne({where:{type:'TELEGRAM_PENDING',[Op.and]:keyed(key)},transaction});
      const metadata={...previous?.metadata,key,positionId:p.id,environment:p.mode,since,state:'WAITING',attemptCount:previous?.metadata.attemptCount || 0,
        ...evidence,lastEvaluatedAt:new Date(this.now()).toISOString()};
      if(previous){
        if(previous.metadata.state==='REVIEW_REQUIRED')return previous;
        const changed=Object.keys(evidence).some(k=>JSON.stringify(previous.metadata[k])!==JSON.stringify(evidence[k]));
        if(previous.metadata.state!=='WAITING' || changed || this.now()-Date.parse(previous.metadata.lastEvaluatedAt || 0)>=30000)
          await previous.update({metadata},{transaction});
        return previous;
      }
      return db.Event.create({mode:p.mode,type:'TELEGRAM_PENDING',level:'INFO',message:'Notificación pendiente de contabilidad confirmada.',metadata},{transaction});
    });
  }
  async closeRecoveryScope(bot) {
    // Only the selected measurement/lifecycle. No accounting computations or writes.
    let generation,startedAt;
    if(bot.mode==='PAPER'){generation=Number(bot.paperGeneration);startedAt=timestamp(bot.paperAccountStartedAt);}
    else {
      const stage=await require('./accounting').capitalStage(bot);
      const ledger=stage || await db.FinancialAccount.findOne({where:{accountKey:`LIVE:${bot.settlementAsset}`}});
      generation=stage ? Number(stage.accountKey.split(':').at(-1)) : 1;
      startedAt=timestamp(ledger?.startedAt || ledger?.createdAt);
    }
    if(!(generation>0) || !Number.isFinite(startedAt) || startedAt>this.now())return null;
    const latest=await require('./latest-record')(db.Event,{mode:bot.mode,type:'TELEGRAM_ENGINE_PENDING',createdAt:{[Op.lte]:new Date(this.startedAt)},[Op.and]:[
      where(json('metadata.type'),'START'),where(json('metadata.state'),'DONE'),where(json('metadata.data.settlementAsset'),bot.settlementAsset)]});
    if(latest && Number.isFinite(timestamp(latest.metadata.data?.at || latest.createdAt)))startedAt=Math.max(startedAt,timestamp(latest.metadata.data?.at || latest.createdAt));
    return {mode:bot.mode,settlementAsset:bot.settlementAsset,generation,startedAt};
  }
  async recoverCloses(bot) {
    const scope=await this.closeRecoveryScope(bot);
    if(scope && this.notificationSince!=null)scope.startedAt=Math.max(scope.startedAt,this.notificationSince);
    this.activeCloseScope=scope;
    if(!scope)return;
    const scopeKey=JSON.stringify(scope);
    if(scopeKey!==this.closeRecoveryKey){this.closeRecoveryKey=scopeKey;this.closeRecoveryCursor=0;}
    const candidates=await db.Position.findAll({where:{mode:scope.mode,settlementAsset:scope.settlementAsset,managedByBot:true,status:'CLOSED',
      ...(scope.mode==='PAPER'?{paperGeneration:scope.generation}:{}),closedAt:{[Op.gte]:new Date(scope.startedAt)},id:{[Op.gt]:this.closeRecoveryCursor}},order:[['id','ASC']],limit:25});
    for(const record of candidates){
      const p=plain(record);
      if(p.mode!==scope.mode || p.settlementAsset!==scope.settlementAsset || p.status!=='CLOSED' || timestamp(p.closedAt)<scope.startedAt ||
        Number(p.mode==='PAPER'?p.paperGeneration:p.thesis?.accountingPeriod?.generation || 1)!==scope.generation)continue;
      // Existing legacy claims stay terminal. Only v1 outbox records retry.
      this.pendingSince.set(p.id,scope.startedAt);
      await this.observePosition(record);
    }
    if(candidates.length)this.closeRecoveryCursor=Math.max(this.closeRecoveryCursor,...candidates.map(p=>Number(p.id)));
  }
  async incident(key,data,{recovered=false,immediate=false,type='DEGRADED',delayMs=this.incidentDelayMs}={}) {
    const record=await db.sequelize.transaction(async transaction=>{
      await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
      let previous=await require('./latest-record')(db.Event,{type:'TELEGRAM_INCIDENT',[Op.and]:keyed(key)},{transaction});
      // Reuse incidents written with the older per-code keys. Delivery keys
      // use the incident row id, so grouping must preserve that identity.
      if (!previous && key===`problem:${data.mode}:${data.settlementAsset}:reconciliation:global`) {
        const legacy=await db.Event.findAll({where:{mode:data.mode,type:'TELEGRAM_INCIDENT',[Op.and]:where(json('metadata.state'),'OPEN')},transaction});
        previous=legacy.find(item=>item.metadata.state==='OPEN' && item.metadata.data?.settlementAsset===data.settlementAsset &&
          reconciliationReasons.has(item.metadata.data?.reason) && typeof item.metadata.key==='string' && item.metadata.key.startsWith(`problem:${data.mode}:${data.settlementAsset}:`));
        if (previous) await previous.update({metadata:{...previous.metadata,key}},{transaction});
      }
      if (recovered) {
        if (!previous || previous.metadata.state!=='OPEN') return null;
        const alert=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(`incident:${previous.id}:open`)},transaction});
        await previous.update({metadata:{...previous.metadata,data:{...previous.metadata.data,...data},state:'CLOSED',recoveredAt:new Date(this.now()).toISOString(),recoveryPending:alert?.metadata.status==='SENT',normalOperation:data.normalOperation===true}},{transaction});
        return previous;
      }
      if (previous?.metadata.state==='OPEN') {
        if (!previous.metadata.notified && !previous.metadata.alertAttempted) await previous.update({metadata:{...previous.metadata,
          data:{...previous.metadata.data,...data},type:immediate?type:previous.metadata.type,
          dueAt:immediate?new Date(this.now()).toISOString():previous.metadata.dueAt,suppressed:immediate?false:previous.metadata.suppressed}},{transaction});
        return previous;
      }
      const cooldown=!immediate && previous && this.now()-Date.parse(previous.metadata.recoveredAt)<this.incidentCooldownMs;
      return db.Event.create({mode:data.mode,type:'TELEGRAM_INCIDENT',level:'INFO',message:'Incidente de notificación registrado.',metadata:{key,state:'OPEN',data,type,
        startedAt:new Date(this.now()).toISOString(),dueAt:new Date(this.now()+(immediate?0:delayMs)).toISOString(),notified:false,suppressed:Boolean(cooldown)}},{transaction});
    });
    if (record) {
      if(record.metadata.state==='CLOSED'&&!record.metadata.recoveryPending)await this.delivery.cancel(`incident:${record.id}:open`);
      await this.flushIncident(record);
    }
  }
  async flushIncident(record) {
    const m=record.metadata;
    if (m.state==='CLOSED') {
      if (!m.recoveryPending) return;
      const alert=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(`incident:${record.id}:open`)}});
      if (alert?.metadata.status!=='SENT') {await record.update({metadata:{...m,recoveryPending:false}});return;}
      await this.deliver(`incident:${record.id}:recovery`,'RECOVERY',{...m.data,normalOperation:m.normalOperation,
        incidentSeconds:(Date.parse(m.recoveredAt)-Date.parse(m.startedAt))/1000},{occurredAt:m.recoveredAt});
      await record.update({metadata:{...record.metadata,recoveryPending:false}});return;
    }
    if (m.notified || m.alertAttempted || m.suppressed || this.now()<Date.parse(m.dueAt)) return;
    if (!m.data.symbol && m.data.market) {
      const positions=await db.Position.findAll({where:{mode:m.data.mode,settlementAsset:m.data.settlementAsset,managedByBot:true,status:'OPEN_PROTECTED'}});
      m.data.protectedPositions=positions.filter(p=>p.status==='OPEN_PROTECTED'&&(p.mode!=='LIVE'||p.thesis?.executionState?.protectionsConfirmed===true)).length;
    }
    if (m.data.market && m.data.symbol) {
      const position=await db.Position.findOne({where:{mode:m.data.mode,symbol:m.data.symbol,managedByBot:true,status:['OPEN_PROTECTED','OPEN_UNPROTECTED','RECONCILING','CLOSING','MANUAL_REVIEW_REQUIRED']}});
      const market=this.engine.market.snapshot?.();
      if (!position && market && !market.watched?.includes(m.data.symbol)) {await record.update({metadata:{...m,state:'CLOSED',recoveredAt:new Date(this.now()).toISOString(),recoveryPending:false}});return;}
      m.data.protectionsConfirmed=position?.status==='OPEN_PROTECTED' && position?.thesis?.executionState?.protectionsConfirmed===true;
      m.data.globalBlocked=market?.globalBlocked===true;
      m.data.globalHealthy=this.normalOperation(await this.engine.config());
    }
    const key=`incident:${record.id}:open`;
    await this.deliver(key,m.type,m.data,{occurredAt:m.data.occurredAt||m.startedAt});
    const delivery=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(key)}});
    await record.update({metadata:{...record.metadata,alertAttempted:Boolean(delivery),notified:delivery?.metadata.status==='SENT',suppressed:!delivery || ['DISABLED','SUPPRESSED'].includes(delivery?.metadata.status)}});
  }
  async recoverIncidents(bot) {
    const safe=this.engine.currentLiveSafety?.(bot);
    if (bot.state!=='RUNNING' || safe && safe.state!=='CONFIRMED' || this.engine.execution?.lock || this.engine.accountingWarnings?.length) return;
    const records=await db.Event.findAll({where:{mode:bot.mode,type:'TELEGRAM_INCIDENT',[Op.and]:where(json('metadata.state'),'OPEN')}});
    for(const record of records) {
      const m=record.metadata;
      if (m.data.settlementAsset!==bot.settlementAsset || m.type==='RISK_LOCK') continue;
      if(m.data.protectionMark&&!this.engine.exits?.markObservation?.(m.data.symbol))continue;
      if (m.data.market && (m.data.sharedMarket?!this.allWatchedFresh():m.data.symbol?!this.engine.market.fresh(m.data.symbol):!this.engine.marketReady())) continue;
      await this.incident(m.key,{...m.data,normalOperation:this.normalOperation(bot)},{recovered:true});
    }
  }
  allWatchedFresh() {
    const market=this.engine.market.snapshot?.(),watched=market?.watched;
    return Boolean(watched?.length&&watched.every(symbol=>this.engine.market.fresh(symbol)&&this.engine.market.timeframeFresh?.(symbol)!==false));
  }
  normalOperation(bot) {
    const risk=this.capitalObservations.get(`${bot.mode}:${bot.settlementAsset}`),safe=this.engine.currentLiveSafety?.(bot);
    return Boolean(bot.state==='RUNNING' && !this.engine.starting && !this.engine.stopping && !this.engine.contextBusy &&
      !this.engine.degradation && !this.engine.databaseBlocked && !this.engine.accountingWarnings?.length &&
      (!safe || safe.state==='CONFIRMED') && this.engine.marketReady() && risk && this.now()-risk.at>=0 && this.now()-risk.at<=30000 &&
      ['NORMAL','REDUCED_RISK'].includes(risk.state));
  }
  observeRisk(bot,risk) { return this.enqueue(()=>this.riskTransition(bot,risk)); }
  async observeMarkCoverage(bot){
    const exits=this.engine.exits;if(!exits?.observedPositions||!exits.markObservation)return;
    this.markCoverageEpisodes ||= new Map();const active=new Set(),now=this.now();
    for(const {position:p} of exits.observedPositions.values()){
      if(p.status==='CLOSED'||p.mode!==bot.mode||(p.settlementAsset||'USDT')!==bot.settlementAsset)continue;
      const key=`protection-mark:${p.mode}:${bot.settlementAsset}:${p.symbol}`;
      if(exits.markObservation(p.symbol))continue;active.add(key);
      let episode=this.markCoverageEpisodes.get(key);
      if(!episode){episode={since:now,reported:false,data:{mode:p.mode,settlementAsset:bot.settlementAsset,symbol:p.symbol,
        protectionMark:true,reason:'MARK_PRICE_UNAVAILABLE',state:bot.state}};this.markCoverageEpisodes.set(key,episode);}
      if(!episode.reported&&now-episode.since>=this.incidentDelayMs){await this.incident(key,episode.data,{immediate:true,type:'CRITICAL'});episode.reported=true;}
    }
    for(const [key,episode] of this.markCoverageEpisodes)if(!active.has(key)){
      if(episode.reported)await this.incident(key,{...episode.data,normalOperation:this.normalOperation(bot)},{recovered:true});
      this.markCoverageEpisodes.delete(key);
    }
  }
  async riskTransition(bot,risk) {
    // Keep the canonical observation for incident recovery copy. Ordinary risk
    // and capacity changes are intentionally silent; financial risk is untouched.
    this.capitalObservations.set(`${bot.mode}:${bot.settlementAsset}`,{capital:risk.operatingCapital,state:risk.state,at:this.now()});
  }
  async sweep() {
    // Persisted data only: never REST calls, orders or accounting mutations.
    if(this.observing&&!this.initialized)await this.initializeObserver();
    const since=this.sweepSince,next=this.now(),bot=await this.engine.config();
    await this.observeMarkCoverage(bot);
    await this.delivery.drain();
    await this.recoverCloses(bot);
    await this.recoverLifecycle(bot);
    for(const record of await db.Event.findAll({where:{type:'TELEGRAM_ENGINE_PENDING',[Op.and]:where(json('metadata.state'),'WAITING')}})) await this.flushLifecycle(record);
    const pending=await db.Event.findAll({where:{mode:bot.mode,type:'TELEGRAM_PENDING',[Op.and]:where(json('metadata.state'),'WAITING')}});
    for(const row of pending){
      if(this.notificationSince!=null&&row.metadata.kind==='FINAL_CLOSE'&&timestamp(row.metadata.closedAt)<this.notificationSince)continue;
      this.pendingPositions.add(row.metadata.positionId);this.pendingSince.set(row.metadata.positionId,row.metadata.since);
    }
    const positions=await db.Position.findAll({where:{mode:bot.mode,settlementAsset:bot.settlementAsset,...(bot.mode==='PAPER' && Number(bot.paperGeneration)>0?{paperGeneration:Number(bot.paperGeneration)}:{}),managedByBot:true,status:['OPEN_PROTECTED','CLOSED'],[Op.or]:[
      {updatedAt:{[Op.gte]:new Date(since-1000)}},{id:{[Op.in]:[...this.pendingPositions]}},
      // A restart must not lose a close waiting on canonical fees/funding.
      {closedAt:{[Op.gte]:new Date(this.startedAt)},status:'CLOSED'}
    ]},order:[['id','ASC']]});
    for(const p of positions)await this.observePosition(p);
    this.sweepSince=next;
    await this.recoverIncidents(bot);
    const incidents=await db.Event.findAll({where:{type:'TELEGRAM_INCIDENT',[Op.or]:[where(json('metadata.state'),'OPEN'),where(json('metadata.recoveryPending'),'true')]}});
    for(const incident of incidents)await this.flushIncident(incident);
  }
}
module.exports=OperationalNotifications;
