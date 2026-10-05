const db = require('../models');
const { Op, where, json } = require('sequelize');
const { formatNotification, isKnownReason } = require('./notification-formatters');
const { projectPositionHistory, historicalSize } = require('./position-history');
const plain = row => row?.toJSON ? row.toJSON() : row;
const keyed = key => where(json('metadata.key'), key);
const positionEvents = new Set(['POSITION_OPENED','POSITION_CLOSED','POSITION_PARTIAL','STOP_UPDATED','STRATEGY_COOLDOWN']);
const criticalEvents = new Set(['UNPROTECTED_AUTO_CLOSE','UNPROTECTED_CLOSE_FAILED','LIVE_OWNERSHIP_CONFLICT','LIVE_ORDER_ERROR','PROTECTION_FAILED','SAFETY_POSITION_CLOSED','LEASE_LOST','LIVE_RECONCILIATION_TIMEOUT','BINANCE_AUTH_FAILURE']);

class OperationalNotifications {
  constructor(engine, telegram, { now = () => Date.now(), trailingIntervalMs = 60000 } = {}) {
    Object.assign(this, { engine, telegram, now, trailingIntervalMs });
    this.startedAt = now();
    this.queue = Promise.resolve();
    this.baselineOpen = new Set();
    this.sweepSince = this.startedAt;
    this.closed = false;
  }
  enqueue(task) {
    // Only the observer waits for Telegram. Financial callbacks never do.
    this.queue = this.queue.then(() => this.closed ? undefined : task()).catch(() => {});
    return this.queue;
  }
  start() {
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
    this.enqueue(async()=>{this.baselineOpen=new Set((await db.Position.findAll({where:{managedByBot:true,status:'OPEN_PROTECTED'}})).map(p=>p.id));});
    this.engine.events.onOperationalEvent = event => {
      if(positionEvents.has(event.type)||criticalEvents.has(event.type)||['ENGINE_STATE_CHANGED','ENGINE_DEGRADATION_ESCALATED'].includes(event.type))
        return this.enqueue(() => this.onEvent(event));
    };
    this.timer = setInterval(() => { if (!this.sweeping) { this.sweeping=true; void this.enqueue(() => this.sweep()).finally(()=>{this.sweeping=false;}); } }, 5000);
    this.timer.unref();
  }
  stop() {
    this.closed=true; clearInterval(this.timer); this.engine.events.onOperationalEvent=null;
    if(this.observedRiskState&&this.engine.portfolio?.state===this.observedRiskState)this.engine.portfolio.state=this.originalRiskState;
  }
  async claim(key, context, type, { suppressed = false, positionId = null, throttle = false } = {}) {
    return db.sequelize.transaction(async transaction => {
      // The singleton lock serializes claims across workers/restarts. No
      // financial row is changed, and the HTTP call is outside this lock.
      await db.Configuration.findOne({ where:{singletonKey:1}, transaction, lock:transaction.LOCK.UPDATE });
      if (await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(key)},transaction})) return null;
      if (throttle) {
        const last=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:[
          where(json('metadata.positionId'),positionId),where(json('metadata.category'),'TRAILING'),where(json('metadata.suppressed'),false)
        ]},order:[['id','DESC']],transaction});
        if (last && this.now()-new Date(last.createdAt).getTime()<this.trailingIntervalMs) suppressed=true;
      }
      return db.Event.create({mode:context.mode,type:'TELEGRAM_DELIVERY',level:'INFO',message:'Notificación operativa registrada.',metadata:{key,category:type,positionId,settlementAsset:context.settlementAsset,suppressed,status:suppressed?'SUPPRESSED':'CLAIMED'}},{transaction});
    });
  }
  async deliver(key, type, data, options={}) {
    const category = ({START:'engine',STOPPED:'engine',PAUSE:'engine',RECOVERY:'engine',ENTRY:'entry',PARTIAL:'partial',STOP:'protection',CLOSE:'close',SAFETY_CLOSED:'incident',RISK_LOCK:'risk',DEGRADED:'incident',CRITICAL:'incident'})[type];
    const config=await db.TelegramConfiguration.findOne();
    if(category && config?.notificationPreferences?.[category] === false) return {disabled:true};
    const message=formatNotification(type,data);
    if (!message) return {ignored:true};
    const context=data.position||data;
    const marker=await this.claim(key,context,options.throttle?'TRAILING':type,options);
    if (!marker) return {duplicate:true};
    if (marker.metadata.suppressed) return {suppressed:true};
    // At most one POST. A transport timeout can mean Telegram accepted it;
    // automatic retries cannot guarantee idempotency on Telegram's API.
    let result;
    try { result=await this.telegram.send(message); } catch { result={ok:false}; }
    await marker.update({metadata:{...marker.metadata,status:result?.ok?'SENT':result?.disabled?'DISABLED':'DELIVERY_UNCONFIRMED'}}).catch(()=>{});
    return result;
  }
  async onEvent(event) {
    const meta=event.metadata||{};
    if (positionEvents.has(event.type) && meta.positionId) {
      const position=await db.Position.findByPk(meta.positionId);
      if (position) await this.observePosition(position);
      return;
    }
    if (event.type!=='ENGINE_STATE_CHANGED' && event.type!=='ENGINE_DEGRADATION_ESCALATED' && !criticalEvents.has(event.type)) return;
    const bot=await this.engine.config();
    const positions=await db.Position.findAll({where:{mode:event.mode,settlementAsset:meta.settlementAsset||bot.settlementAsset,managedByBot:true,status:['PENDING_ENTRY','OPEN_PROTECTED','OPEN_UNPROTECTED','RECONCILING','CLOSING','MANUAL_REVIEW_REQUIRED']}});
    const affected=positions.find(p=>(meta.positionIds||[]).includes(p.id));
    const data={mode:event.mode,settlementAsset:meta.settlementAsset||bot.settlementAsset,openPositions:positions.length,state:meta.to||bot.state,reason:isKnownReason(meta.errorCode)?meta.errorCode:meta.reason||meta.errorCode,symbol:affected?.symbol,
      autoRecoverable:meta.autoRecoverable,requiresManualStart:meta.requiresManualStart,entriesBlocked:true,at:event.createdAt,
      managingPositions:Boolean(this.engine.reconcileTimer),protectionsConfirmed:positions.length>0&&positions.every(p=>p.status==='OPEN_PROTECTED')};
    let type;
    if (criticalEvents.has(event.type)) {
      const p=meta.positionId?await db.Position.findByPk(meta.positionId):null;
      Object.assign(data,{symbol:p?.symbol,reason:event.type==='UNPROTECTED_CLOSE_FAILED'?'SAFETY_CLOSE_FAILED':meta.reason||p?.thesis?.safetyClose?.reason||(event.type==='LIVE_OWNERSHIP_CONFLICT'?event.type:'EXECUTION_FAILED'),safetyCloseRequested:event.type==='UNPROTECTED_AUTO_CLOSE',safetyCloseFailed:event.type==='UNPROTECTED_CLOSE_FAILED',state:event.type==='UNPROTECTED_CLOSE_FAILED'?'RECONCILING':p?.status||data.state});
      if(['LEASE_LOST','LIVE_RECONCILIATION_TIMEOUT','BINANCE_AUTH_FAILURE'].includes(event.type))data.reason=event.type==='LIVE_RECONCILIATION_TIMEOUT'?'RECONCILIATION_TIMEOUT':event.type;
      type=event.type==='SAFETY_POSITION_CLOSED'?'SAFETY_CLOSED':'CRITICAL';
    } else if (meta.to==='RUNNING' && meta.reason==='AUTO_RECOVERY') {
      const incident=await db.Event.findOne({where:{mode:event.mode,type:'ENGINE_STATE_CHANGED',id:{[Op.lt]:event.id},[Op.and]:where(json('metadata.to'),'DEGRADED')},order:[['id','DESC']]});
      Object.assign(data,{reason:incident?.metadata?.reason,durationSeconds:incident?(new Date(event.createdAt)-new Date(incident.createdAt))/1000:null,healthy:true});
      type='RECOVERY';
    } else if (meta.to==='RUNNING') {
      const captured=meta.notificationContext||{};
      Object.assign(data,{policy:captured.policy,strategyEngineVersion:captured.policy?.strategyEngineVersion,capital:captured.policy?.allocatedCapital,
        analyzedMarkets:captured.analyzedMarkets,activeWatch:captured.activeWatch,healthy:true});
      type='START';
    } else if (meta.to==='PAUSED') type='PAUSE';
    else if (meta.to==='STOPPED') type='STOPPED';
    else if (['DEGRADED','RECONCILING','ERROR'].includes(meta.to)) type=meta.component==='EXECUTION'?'CRITICAL':'DEGRADED';
    if (type) await this.deliver(`event:${event.id}`,type,data);
  }
  async observePosition(record) {
    const p=plain(record);
    if (!p.managedByBot || p.strategy==='IMPORTED') return;
    const [orders,fills] = await Promise.all([
      db.Order.findAll({where:{positionId:p.id},order:[['id','ASC']]}),db.Fill.findAll({where:{positionId:p.id},order:[['id','ASC']]})
    ]);
    const view=this.engine.positionView?.(record)||p;
    const audit=projectPositionHistory(view,orders,fills);
    if (!audit) return;
    const size=historicalSize(p,orders,fills),position={...view,...audit,baseAsset:this.engine.universe?.get(p.symbol)?.baseAsset,exitPrice:p.exitPrice||size?.averageExitPrice};
    const state=p.thesis?.executionState||{};
    const liveReady=p.mode!=='LIVE'||(state.fillConfirmed===true&&state.protectionsConfirmed===true&&!state.reconciliationPending&&
      !['ORDER_UNCERTAIN','AWAITING_RECONCILIATION','MANUAL_REVIEW_REQUIRED'].includes(state.orderResolutionState)&&p.thesis?.commissionAccounting?.status!=='FILL_UNKNOWN'&&
      p.thesis?.postFillRisk?.accepted!==false&&!p.thesis?.accountingRiskUnsafe);
    const entryConfirmed=p.status==='OPEN_PROTECTED'&&liveReady&&size?.quantity>0;
    const entryOrderIds=new Set(orders.filter(o=>o.kind==='ENTRY').map(o=>String(o.id)));
    const ownedEntryFill=p.mode!=='LIVE'||fills.some(f=>entryOrderIds.has(String(f.orderId))&&Number(f.quantity)>0);
    // OPEN_PROTECTED precedes the final net post-fill check. A sweep must
    // wait until that execution releases its lock, even if the stop is ready.
    if (entryConfirmed && ownedEntryFill && !this.engine.execution?.lock && !this.baselineOpen.has(p.id)) {
      const opportunity=p.thesis?.opportunity?.dbId?await db.Opportunity.findByPk(p.thesis.opportunity.dbId):null;
      await this.deliver(`position:${p.id}:entry`,'ENTRY',{position,decisionHistory:opportunity?.decisionHistory},{positionId:p.id});
    }
    for (const event of audit.managementTimeline) {
      if (new Date(event.at).getTime()<this.startedAt) continue;
      if (event.type==='PARTIAL_EXIT') {
        // A filled order response alone is not enough: require owned fills.
        if (!fills.some(f=>String(f.orderId)===String(event.orderId)) || p.mode==='LIVE'&&p.thesis?.commissionAccounting?.status==='FILL_UNKNOWN') continue;
        const d=event.data;
        await this.deliver(`position:${p.id}:partial:${event.orderId}`,'PARTIAL',{position,partial:{closedPct:d.percentage,price:d.price,netPnl:d.netPnl,realizedR:d.realizedR,
          triggerR:d.triggerR,remainingPct:size?.quantity>0&&d.remainingQuantity!=null?d.remainingQuantity/size.quantity*100:null,commission:d.commission,valuationPending:d.netPnl==null||d.commission==null}},{positionId:p.id});
      } else if (['BREAK_EVEN_ACTIVATED','TRAILING_ACTIVATED','STOP_MOVED'].includes(event.type)) {
        // Persisted stop updates are written only after the current pipeline
        // confirms the replacement. Reconciliation must confirm LIVE too.
        if (!entryConfirmed) continue;
        const trailing=String(event.reason).includes('TRAILING');
        await this.deliver(`position:${p.id}:${event.reason==='BREAK_EVEN'?'be':event.id}`,'STOP',{position,update:{...event.data,reason:event.reason,confirmed:true}},{positionId:p.id,throttle:trailing});
      }
    }
    if(p.status==='CLOSED'&&new Date(p.closedAt).getTime()>=this.startedAt&&size?.quantity>0&&
      (p.mode!=='LIVE'||state.exchangeFlatConfirmed===true&&state.orderResolutionState==='CLOSE_CONFIRMED'))
      await this.deliver(`position:${p.id}:close`,'CLOSE',{position},{positionId:p.id});
  }
  observeRisk(bot,risk) { return this.enqueue(()=>this.riskTransition(bot,risk)); }
  async riskTransition(bot,risk) {
    const locked=risk.state==='RISK_LOCKED',key=`risk:${bot.mode}:${bot.settlementAsset}`;
    const marker=await db.sequelize.transaction(async transaction=>{
      await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
      const previous=await db.Event.findOne({where:{type:'TELEGRAM_RISK_STATE',[Op.and]:keyed(key)},order:[['id','DESC']],transaction});
      if (previous?.metadata?.locked===locked&&previous?.metadata?.reason===(risk.riskLockReason||null))return null;
      return db.Event.create({mode:bot.mode,type:'TELEGRAM_RISK_STATE',level:'INFO',message:'Estado de notificación de riesgo.',metadata:{key,locked,reason:risk.riskLockReason||null}},{transaction});
    });
    if(locked&&marker)await this.deliver(`risk-event:${marker.id}`,'RISK_LOCK',{mode:bot.mode,settlementAsset:bot.settlementAsset,state:risk.state,reason:risk.riskLockReason,openPositions:risk.ownPositionCount,
      dailyLoss:risk.riskLockReason==='DAILY_LOSS'&&risk.riskMetrics?.dailyPnl!=null?Math.max(0,-risk.riskMetrics.dailyPnl):null,dailyLimit:risk.riskLockReason==='DAILY_LOSS'?risk.riskMetrics?.dailyLossLimit:null,
      weeklyLoss:risk.riskLockReason==='WEEKLY_LOSS'&&risk.riskMetrics?.weeklyPnl!=null?Math.max(0,-risk.riskMetrics.weeklyPnl):null,weeklyLimit:risk.riskLockReason==='WEEKLY_LOSS'?risk.riskMetrics?.weeklyLossLimit:null,managingPositions:Boolean(this.engine.reconcileTimer)});
  }
  async sweep() {
    // Persisted data only: never REST calls, orders or accounting mutations.
    const since=this.sweepSince,next=this.now();
    const positions=await db.Position.findAll({where:{managedByBot:true,updatedAt:{[Op.gte]:new Date(since-1000)},status:['OPEN_PROTECTED','CLOSED']},order:[['id','ASC']]});
    for(const p of positions)await this.observePosition(p);
    this.sweepSince=next;
  }
}
module.exports=OperationalNotifications;
