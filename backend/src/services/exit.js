const db = require("../models");
const { improvedStop, breakEvenApplied, breakEvenEligible } = require('./stop-improvement');
const n = (value) => Number(value || 0);
const holdingLimitMs=rules=>Object.hasOwn(rules,'maxHoldingMinutes')?n(rules.maxHoldingMinutes)*60000:n(rules.maxHoldingHours)*3600000;
const entryAt=(position,rules)=>Object.hasOwn(rules,'maxHoldingMinutes')?Date.parse(position.thesis?.entryFilledAt||position.openedAt):new Date(position.openedAt).getTime();
function stopCloseReason(position) {
  const last = position.exitState?.stopUpdates?.at(-1)?.reason || '';
  if (last.includes('TRAILING')) return 'TRAILING_STOP';
  if (last === 'BREAK_EVEN') return 'BREAK_EVEN';
  if (Number(position.currentStop) !== Number(position.stopPrice)) return 'PROTECTED_STOP';
  return 'STOP_LOSS';
}
class ExitManager {
  constructor(execution, events, onClosed = () => {}, options = {}) {
    Object.assign(this, { execution, events, onClosed });
    this.execution.paperStopMark=symbol=>this.markObservation(symbol);
    this.busy = new Set();
    this.checkpoints = new Map();
    this.observedPositions = new Map();
    this.recovered = new Set();
    this.reviewChecks = new Map();
    this.persistenceFailures = new Map();
    this.durableObservations = new Map();
    this.pendingBreakEven=new Map();
    this.execution.onPartialConfirmed=position=>this.requestBreakEven(position);
    this.marks=new Map();this.markStreams=new Map();this.markRetries=new Map();this.markQueues=new Map();this.markFailures=new Map();this.markStarted=new Map();
    this.watchMark=options.watchMark;this.contractPrice=options.contractPrice;
    this.paperRecovery = new (require('./paper-recovery').PaperRecovery)(options.readCandles,options.readMarkCandles);
  }
  restorePaper(positions) {
    for (const position of positions) if (position.mode === 'PAPER') this.recovered.add(position.id);
  }
  trackPosition(position, now=Date.now()) {
    if(!position?.managedByBot||position.exitState?.excursion?.frozenAt||!['OPEN_PROTECTED','OPEN_UNPROTECTED','RECONCILING'].includes(position.status))return;
    if (!this.durableObservations.has(position.id)) this.durableObservations.set(position.id,
      position.exitState?.lastObservedAt || position.thesis?.entryFilledAt || position.openedAt);
    if (position.exitState?.operationalIntegrity?.status === 'REVIEW_REQUIRED' && position.exitState?.recovery?.status === 'MANUAL_REVIEW_REQUIRED')
      this.persistenceFailures.set(position.id, { ...position.exitState.operationalIntegrity });
    const existing=this.observedPositions.get(position.id);
    if(existing){existing.position=position;return existing;}
    // Legacy rows have no precise fill boundary: begin new collection at recovery,
    // retaining only already persisted evidence, never candle extrema/downtime.
    const fillAt=Date.parse(position.thesis?.entryFilledAt||position.thesis?.initialExecution?.filledAt||'');
    const point={position,entryAt:Number.isFinite(fillAt)?fillAt:new Date(position.openedAt).getTime(),filledAt:Number.isFinite(fillAt)?Math.max(fillAt,now):now,lastAt:0,markCoverage:{scope:'SINCE_TRACK_POSITION',entryFilledAt:Number.isFinite(fillAt)?fillAt:null,requestedAt:now,firstValidAt:null,firstEventAt:null,firstDelayMs:null,lastEventAt:null,lastReceivedAt:null,maxEventGapMs:0,maxReceivedGapMs:0},excursion:structuredClone(this.checkpoints.get(position.id)?.excursion||position.exitState?.excursion||null)};
    this.observedPositions.set(position.id,point);this.ensureMarkStream(position.symbol);return point;
  }
  ensureMarkStream(symbol) {
    if(!this.watchMark||this.markStreams.has(symbol))return;
    if(!this.markProbe){
      this.markProbe=setInterval(()=>{
        const now=Date.now(),timeout=require('../config').staleMs;
        for(const [symbol,close] of this.markStreams){
          close.probe?.(now,timeout);
          if(now-(this.marks.get(symbol)?.receivedAt||this.markStarted.get(symbol)||now)>timeout&&!this.markObservation(symbol,now))
            this.markStreamFailure(symbol,{code:'WS_MARK_PRICE_STALE'});
        }
      },5000);this.markProbe.unref?.();
    }
    this.markStarted.set(symbol,Date.now());
    try{const close=this.watchMark(symbol,mark=>this.onMarkPrice(symbol,mark),error=>this.markStreamFailure(symbol,error));this.markStreams.set(symbol,close);}
    catch(error){this.markStreamFailure(symbol,error);}
  }
  markStreamFailure(symbol,error){
      this.markStreams.get(symbol)?.();this.markStreams.delete(symbol);this.marks.delete(symbol);
      if(this.markRetries.has(symbol))return;
      Promise.resolve(this.events.add?.('MARK_PRICE_STREAM_RECONNECT',`${symbol}: reconectando observación pública MARK_PRICE.`,'WARN',
        {symbol,code:error?.code||'WS_ERROR',fillsInferred:false})).catch(()=>{});
      const timer=setTimeout(()=>{this.markRetries.delete(symbol);
        if([...this.observedPositions.values()].some(p=>p.position.symbol===symbol&&p.position.status!=='CLOSED'))this.ensureMarkStream(symbol);
      },Math.min(30000,2000*2**Math.min(this.markFailures.get(symbol)||0,4)));timer.unref?.();this.markRetries.set(symbol,timer);
      this.markFailures.set(symbol,(this.markFailures.get(symbol)||0)+1);
  }
  requestBreakEven(position) {
    if(position.mode!=='PAPER')return;
    const rules=position.policySnapshot?.strategyPolicies?.[position.strategy]||position.policySnapshot?.exitRules?.[position.strategy]||{};
    if(!breakEvenEligible(position,-Infinity,rules)||breakEvenApplied(position))return;
    const at=Date.now();this.pendingBreakEven.set(position.id,{symbol:position.symbol,at});
    const eligibleAt=Date.parse(position.exitState?.breakEven?.eligibleAt);if(Number.isFinite(eligibleAt))require('./technical-metrics').metrics.observe('partialRecordedToBeEnqueued',Math.max(0,at-eligibleAt));
    require('./technical-metrics').metrics.count('breakEvenQueued');
    this.breakEvenJobs ||= new Set();
    const job=new Promise(resolve=>setImmediate(resolve)).then(()=>this.retryBreakEven(position.symbol)).catch(()=>require('./technical-metrics').metrics.count('breakEvenErrors')).finally(()=>this.breakEvenJobs.delete(job));
    this.breakEvenJobs.add(job);
  }
  async retryBreakEven(symbol) {
    if(this.shuttingDown||this.busy.has(symbol))return;
    for(const [id,pending] of this.pendingBreakEven){
      if(pending.symbol!==symbol||pending.busy||this.execution.closing.has(id))continue;
      pending.busy=true;const metrics=require('./technical-metrics').metrics;
      try{
        metrics.observe('partialToBeQueue',Math.max(0,Date.now()-pending.at));
        const p=await db.Position.findByPk(id),rules=p?.policySnapshot?.strategyPolicies?.[p.strategy]||p?.policySnapshot?.exitRules?.[p.strategy]||{};
        if(!p||p.status!=='OPEN_PROTECTED'||breakEvenApplied(p)||!breakEvenEligible(p,-Infinity,rules)){this.pendingBreakEven.delete(id);continue;}
        const validationStarted=performance.now(),mark=this.markObservation(symbol);if(!mark){metrics.count('breakEvenAwaitingFreshMark');continue;}
        const buffer=require('./live-fees').breakEvenBuffer(p),next=p.side==='LONG'?n(p.entryPrice)+buffer:n(p.entryPrice)-buffer;
        const valid=require('./stop-improvement').validateStopImprovement(p,next,{markPrice:mark.price,tick:require('./stop-improvement').stopTick(p),filters:p.exchangeSnapshot?.filters||[]});
        metrics.observe('breakEvenPriceValidation',performance.now()-validationStarted);
        if(!valid.accepted){metrics.count('breakEvenValidationDeferred');continue;}
        const start=Date.now();const changed=await this.updatePaperStop(p,next,'BREAK_EVEN');
        metrics.observe('breakEvenReplace',Date.now()-start);
        if(changed){metrics.observe('partialToBeProtected',Date.now()-pending.at);this.pendingBreakEven.delete(id);this.trackPosition(p);}
      }finally{pending.busy=false;}
    }
  }
  markObservation(symbol,now=Date.now()) {
    const mark=this.marks.get(symbol);
    return mark&&now>=mark.receivedAt&&now-mark.eventTime<=require('../config').staleMs&&now-mark.receivedAt<=require('../config').staleMs?mark:null;
  }
  releasePosition(position) {
    this.pendingBreakEven.delete(position.id);
    this.observedPositions.delete(position.id);
    this.durableObservations.delete(position.id); this.persistenceFailures.delete(position.id);
    if([...this.observedPositions.values()].some(p=>p.position.symbol===position.symbol&&p.position.status!=='CLOSED'))return;
    this.markStreams.get(position.symbol)?.();this.markStreams.delete(position.symbol);this.marks.delete(position.symbol);
    clearTimeout(this.markRetries.get(position.symbol));this.markRetries.delete(position.symbol);
    this.markFailures.delete(position.symbol);
    this.markStarted.delete(position.symbol);
    if(!this.markStreams.size&&!this.markRetries.size){clearInterval(this.markProbe);this.markProbe=null;}
  }
  stopMarkStreams() {
    for(const close of this.markStreams.values())close();for(const timer of this.markRetries.values())clearTimeout(timer);
    this.markStreams.clear();this.markRetries.clear();this.marks.clear();this.markFailures.clear();this.markStarted.clear();
    clearInterval(this.markProbe);this.markProbe=null;
  }
  onMarkPrice(symbol,observation) {
    const price=Number(observation.price),eventTime=Number(observation.eventTime),receivedAt=Number(observation.receivedAt??Date.now()),now=Date.now();
    if(![price,eventTime,receivedAt].every(Number.isFinite)||price<=0||now-receivedAt>require('../config').staleMs||
      receivedAt-eventTime>require('../config').staleMs||eventTime>receivedAt+1000||receivedAt>now+1000||eventTime<=(this.marks.get(symbol)?.eventTime||0))return Promise.resolve(false);
    const mark={price,eventTime,receivedAt,source:observation.source||'PUBLIC_MARK_PRICE_WS'};this.marks.set(symbol,mark);this.markFailures.delete(symbol);
    for(const point of this.observedPositions.values()){
      if(point.position.symbol!==symbol||point.position.status==='CLOSED'||eventTime<=point.filledAt||receivedAt<=point.filledAt)continue;
      const c=point.markCoverage;
      if(!c)continue;
      if(c.firstValidAt==null){c.firstValidAt=receivedAt;c.firstEventAt=eventTime;c.firstDelayMs=Math.max(0,receivedAt-c.requestedAt);require('./technical-metrics').metrics.observe('protectionFirstMark',c.firstDelayMs);}
      if(c.lastEventAt!=null)c.maxEventGapMs=Math.max(c.maxEventGapMs,eventTime-c.lastEventAt);
      if(c.lastReceivedAt!=null)c.maxReceivedGapMs=Math.max(c.maxReceivedGapMs,receivedAt-c.lastReceivedAt);
      c.lastEventAt=eventTime;c.lastReceivedAt=receivedAt;
    }
    if (db.sequelize.persistenceHealth?.blocked && !db.sequelize.persistenceHealth.writeReady) return Promise.resolve(false);
    // Capture the protection actually installed when this mark arrived. A stop
    // installed later cannot be triggered retrospectively by an earlier mark.
    const touched=[...this.observedPositions.values()].filter(point=>{
      const p=point.position;return p.symbol===symbol&&p.mode==='PAPER'&&p.status==='OPEN_PROTECTED'&&eventTime>point.filledAt&&receivedAt>point.filledAt;
    }).map(point=>{
      const p=point.position,long=p.side==='LONG',stop=Number(p.currentStop||p.stopPrice),target=Number(p.targetPrice);
      return {id:p.id,reason:(long?price<=stop:price>=stop)?stopCloseReason(p):(long?price>=target:price<=target)?'TAKE_PROFIT':null,stop,target};
    }).filter(p=>p.reason);
    // Queue every accepted mark observation; coalescing could lose a fleeting SL/TP touch.
    const queuedAt=performance.now();
    const process=async()=>{
      require('./technical-metrics').metrics.observe('protectionMarkQueue',performance.now()-queuedAt);
      for(const touch of touched){
        const current=await require('../models').Position.findByPk(touch.id);
        if(!current?.managedByBot||current.mode!=='PAPER'||current.status!=='OPEN_PROTECTED'||current.exitState?.recovery?.status==='MANUAL_REVIEW_REQUIRED'||this.recovered.has(current.id))continue;
        if(!current.exitState?.protectionTrigger)await this.execution.paperTransaction(async transaction=>{
          const latest=await db.Position.findByPk(current.id,{transaction,lock:transaction.LOCK.UPDATE});
          if(!latest?.managedByBot||latest.mode!=='PAPER'||latest.status!=='OPEN_PROTECTED')return;
          const exitState={...latest.exitState,protectionTrigger:latest.exitState?.protectionTrigger||{reason:touch.reason,stop:touch.stop,target:touch.target,mark}};
          await latest.update({exitState},{transaction});current.set({exitState});
        });
        if(!current.exitState?.protectionTrigger)continue;
        const contract=Number(this.contractPrice?.(symbol));
        if(!(contract>0))continue; // A mark is a trigger, never an invented contract fill.
        const closed=await this.execution.closePaper(current,contract,current.exitState.protectionTrigger.reason,1,{...current.thesis?.opportunity,protectionObservation:mark,source:'MARK_PRICE_TRIGGER'});
        if(closed){this.releasePosition(current);await this.onClosed(current,new Date());}
      }
      await this.retryBreakEven(symbol);
      return true;
    };
    const task=(this.markQueues.get(symbol)||Promise.resolve()).then(process);this.markQueues.set(symbol,task.catch(()=>{}));
    return task;
  }
  observePrice(symbol, price, at, observedAt=Date.now()) {
    this.observeCandle(symbol,{close:price,eventTime:at,observedAt});
  }
  observeCandle(symbol, candle) {
    const price=Number(candle.close),at=Number(candle.eventTime),observedAt=Number(candle.observedAt??Date.now());
    const staleMs=require('../config').staleMs;
    if(![price,at,observedAt].every(Number.isFinite)||price<=0||observedAt-at>staleMs||at>observedAt+1000)return;
    for(const point of this.observedPositions.values()){
      const p=point.position;
      if(p.symbol!==symbol||p.status==='CLOSED'||p.exitState?.excursion?.frozenAt||at<=point.filledAt||observedAt<=point.filledAt||at<=point.lastAt)continue;
      if(at-(point.lastAt||point.filledAt)>staleMs)point.continuationCoverageLost=true;
      point.lastAt=at;
      const unit=Math.abs(n(p.entryPrice)-n(p.stopPrice));
      if(!(unit>0))continue;
      const openTime=Number(candle.openTime),high=Number(candle.high),low=Number(candle.low);
      // The complete candle must belong to this observation session. A candle
      // containing entry/restart cannot prove when its accumulated high/low occurred.
      const wholePostFill=candle.openTime!=null&&Number.isFinite(openTime)&&openTime>=point.filledAt&&openTime<=at&&
        [high,low].every(Number.isFinite)&&low>0&&high>=price&&low<=price;
      const favorable=p.side==='LONG'?high:low;
      const prices=wholePostFill?[{price:favorable,source:'POST_FILL_OHLC',candleOpenTime:openTime,observedAt},{price,source:'OBSERVED_PRICE'}]:[{price,source:'OBSERVED_PRICE'}];
      let improved=false;
      for(const observation of prices){
        const r=(observation.price-n(p.entryPrice))*(p.side==='LONG'?1:-1)/unit;
        if(point.excursion&&r<=point.excursion.maxMfeR&&-r<=point.excursion.maxMaeR)continue;
        point.excursion=require('./trade-analytics').observeExcursion(point.excursion,{...observation,entry:n(p.entryPrice),stop:n(p.stopPrice),openedAt:point.entryAt,at,partial:p.partialTaken,target:n(p.targetPrice)});
        improved=true;
      }
      if(!improved)continue;
      const previous=this.checkpoints.get(p.id),e=point.excursion,entry=n(p.entryPrice),long=p.side==='LONG';
      this.checkpoints.set(p.id,{values:{mfe:Math.max(n(p.mfe),n(previous?.values?.mfe),e.maxMfeR*unit*n(p.quantity)),mae:Math.max(n(p.mae),n(previous?.values?.mae),e.maxMaeR*unit*n(p.quantity)),highestPrice:Math.max(n(p.highestPrice)||entry,n(previous?.values?.highestPrice)||entry,entry+(long?e.maxMfeR:e.maxMaeR)*unit),lowestPrice:Math.min(n(p.lowestPrice)||entry,n(previous?.values?.lowestPrice)||entry,entry-(long?e.maxMaeR:e.maxMfeR)*unit)},excursion:e,observation:{lastObservedPrice:price,lastObservedAt:new Date(at).toISOString()},at:previous?.at||0});
    }
  }
  persistenceInterrupted(error, incident, positions) {
    const points = positions ? positions.map(p => this.trackPosition(p)).filter(Boolean) : this.observedPositions.values();
    for (const point of points) {
      const p = point.position;
      if (p.mode !== 'PAPER' || p.status === 'CLOSED') continue;
      const previous = this.persistenceFailures.get(p.id);
      this.persistenceFailures.set(p.id, { ...(previous || { id: incident.id,
        from: this.durableObservations.get(p.id) || p.exitState?.lastObservedAt || p.openedAt,
        since: incident.since }), until: incident.lastFailureAt, code: incident.code });
      this.recovered.add(p.id);
    }
  }
  async reconcilePersistence(market) {
    for (const id of this.persistenceFailures.keys()) {
      const position = await db.Position.findByPk(id);
      if (!position || position.status === 'CLOSED') { this.persistenceFailures.delete(id); this.checkpoints.delete(id); continue; }
      const candle = market.books.get(position.symbol)?.['5m']?.at(-1);
      if (!candle || !market.fresh(position.symbol)) continue;
      await this.recoveryGate(position, Number(candle.close), Date.now(), candle, { persistenceRecovery: true });
    }
    return this.persistenceFailures.size === 0;
  }
  async recoveryGate(position, price, now, currentCandle, options = {}) {
    if (position.mode !== 'PAPER') return false;
    const previous=position.exitState?.recovery, review=previous?.status==='MANUAL_REVIEW_REQUIRED';
    const durableAt = this.durableObservations.get(position.id) || position.exitState?.lastObservedAt;
    if (durableAt && now-new Date(durableAt).getTime()>require('../config').staleMs && !this.persistenceFailures.has(position.id))
      this.persistenceFailures.set(position.id, { id: `durable:${position.id}:${new Date(durableAt).toISOString()}`,
        from: new Date(durableAt).toISOString(), since: new Date(durableAt).toISOString(),
        until: new Date(now).toISOString(), code: 'DURABLE_CHECKPOINT_GAP' });
    if (!review && !this.recovered.has(position.id)) {
      if (durableAt && now-new Date(durableAt).getTime()>require('../config').staleMs) {
        this.recovered.add(position.id);
      }
      else return previous?.resumeAfter ? now<=new Date(previous.resumeAfter).getTime() : false;
    }
    if(review && now<(this.reviewChecks.get(position.id)||0))return true;
    this.reviewChecks.set(position.id,now+60000);
    const proof=await this.paperRecovery.assess(position,price,now,currentCandle,this.markObservation(position.symbol,now));
    const gap = this.persistenceFailures.get(position.id);
    const recovery={...(review?previous:{}),status:proof.safe?'RESUMED':'MANUAL_REVIEW_REQUIRED',reason:proof.safe?'NO_LEVEL_CROSSED':'DOWNTIME_SEQUENCE_UNKNOWN',
      at:previous?.status==='MANUAL_REVIEW_REQUIRED'?previous.at:new Date(now).toISOString(),
      price:previous?.status==='MANUAL_REVIEW_REQUIRED'?previous.price:price,
      lastPersistedAt:previous?.status==='MANUAL_REVIEW_REQUIRED'?previous.lastPersistedAt:position.updatedAt,
      lastKnownPrice:position.exitState?.lastObservedPrice ?? null,lastKnownAt:position.exitState?.lastObservedAt ?? null,
      firstFreshPrice:review?(previous.firstFreshPrice??previous.price):price,firstFreshAt:review?(previous.firstFreshAt??previous.at):new Date(now).toISOString(),
      lastAssessmentAt:new Date(now).toISOString(),evidence:proof,fillsInferred:false,
      ...(proof.safe?{resumeAfter:new Date(now).toISOString()}:{}),};
    const funding = position.fundingState || {}, next = n(funding.nextFundingTime), interval = Math.max(1, n(funding.intervalHours || 8)) * 3600000;
    const fundingState = next && next <= now ? { ...funding, skippedDuringDowntime: { from: next, until: now }, nextFundingTime: next + (Math.floor((now - next) / interval) + 1) * interval } : funding;
    const persisted=await this.execution.paperTransaction(async transaction=>{
      const current=await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE});
      if(!current||current.mode!=='PAPER'||current.status!=='OPEN_PROTECTED')return false;
      const gapEvidence = gap ? { ...gap, until: new Date(now).toISOString(), status: 'REVIEW_REQUIRED',
        durableAt: current.exitState?.lastObservedAt || null, assessment: proof.reason, fillsInferred: false } : null;
      const exitState={...current.exitState,recovery,...(proof.safe?{lastObservedAt:new Date(now).toISOString(),lastObservedPrice:price}:{}),
        ...(gapEvidence ? { operationalIntegrity: gapEvidence } : {})};
      const previousGapId = current.exitState?.operationalIntegrity?.id;
      await current.update({exitState,fundingState},{transaction});
      if (gapEvidence && previousGapId !== gapEvidence.id) {
        const existing = await db.Event.findOne({ where: { type: 'PAPER_PERSISTENCE_GAP', mode: 'PAPER',
          metadata: { gapId: `${position.id}:${gap.id}` } }, transaction });
        if (!existing) await db.Event.create({ type: 'PAPER_PERSISTENCE_GAP', mode: 'PAPER', level: 'WARN',
          message: `${position.symbol}: gestión PAPER interrumpida; resultados requieren revisión.`,
          metadata: { ...gapEvidence, positionId: position.id, gapId: `${position.id}:${gap.id}` } }, { transaction });
      }
      const acknowledged = () => {
        position.set({exitState,fundingState}); this.checkpoints.delete(position.id);
        if (proof.safe) { this.persistenceFailures.delete(position.id); this.durableObservations.set(position.id, exitState.lastObservedAt); }
      };
      if (transaction.afterCommit) transaction.afterCommit(acknowledged); else acknowledged();
      return true;
    }, options);
    this.recovered.delete(position.id);
    if(persisted&&(!review||proof.safe))await this.events.add('PAPER_PRICE_RECOVERY', `${position.symbol}: ${recovery.reason}.`, proof.safe?'INFO':'WARN', { positionId: position.id, symbol: position.symbol, mode:'PAPER', ...recovery });
    return true;
  }
  async resolvePaperReview(positionId, action, expectedRecoveryAt, actorId, freshPrice) {
    const fail=(message,code='PAPER_REVIEW_CONFLICT',status=409)=>Object.assign(Error(message),{code,status});
    if(!['CONTINUE','CLOSE'].includes(action)||!expectedRecoveryAt)throw fail('Seleccione una resolución PAPER válida.','PAPER_REVIEW_INPUT',400);
    const bot=await db.Configuration.findOne({where:{singletonKey:1}});
    if(bot.mode!=='PAPER')throw fail('Esta resolución sólo está disponible en PAPER.','PAPER_REVIEW_NOT_AVAILABLE');
    let position=await db.Position.findByPk(positionId);
    if(!position||position.mode!=='PAPER'||!position.managedByBot||position.strategy==='IMPORTED')throw fail('Sólo se resuelven posiciones PAPER propias.','PAPER_REVIEW_NOT_AVAILABLE');
    if(position.settlementAsset!==bot.settlementAsset||position.paperGeneration!==bot.paperGeneration)throw fail('La posición no pertenece al contexto PAPER actual.','PAPER_REVIEW_NOT_AVAILABLE');
    if(this.busy.has(position.symbol))throw fail('La posición está procesando un precio. Reintente.','POSITION_BUSY');
    this.busy.add(position.symbol);
    try {
      const recovery=position.exitState?.recovery;
      if(recovery?.at!==expectedRecoveryAt)throw fail('La revisión cambió. Actualice el detalle antes de resolver.');
      if(recovery?.resolution?.action===action)return {success:true,alreadyResolved:true};
      if(recovery?.status!=='MANUAL_REVIEW_REQUIRED'||position.status!=='OPEN_PROTECTED')throw fail('La posición ya no tiene esta revisión pendiente.');
      const observation=freshPrice(position.symbol),now=Date.now();
      if(!observation||!Number.isFinite(Number(observation.price))||Number(observation.price)<=0||!Number.isFinite(Number(observation.at))||now-Number(observation.at)>require('../config').staleMs)throw fail('Espere un precio PAPER fresco.','MARKET_STALE');
      const resolution={action,actorId,at:new Date(now).toISOString(),price:Number(observation.price),priceAsOf:new Date(observation.at).toISOString(),fillsInferred:false};
      if(action==='CLOSE') {
        if(!await this.execution.closePaper(position,resolution.price,'PAPER_RECOVERY_MANUAL',1,observation.executionContext))throw fail('El cierre no pudo aplicarse.');
        await this.onClosed(position,new Date());
      }
      await this.execution.paperTransaction(async transaction=>{
        const bot=await db.Configuration.findOne({where:{singletonKey:1},transaction,lock:transaction.LOCK.UPDATE});
        const current=await db.Position.findByPk(positionId,{transaction,lock:transaction.LOCK.UPDATE});
        if(bot.mode!=='PAPER'||current?.exitState?.recovery?.at!==expectedRecoveryAt||
          (action==='CONTINUE'&&current?.exitState?.recovery?.status!=='MANUAL_REVIEW_REQUIRED'))throw fail('Cambió el contexto PAPER.');
        const next={...current.exitState,recovery:{...current.exitState.recovery,status:action==='CLOSE'?'CLOSED':'RESUMED',reason:action==='CLOSE'?'USER_CLOSE_CURRENT_PRICE':'USER_CONTINUE_CURRENT_STATE',resolution,
          ...(action==='CONTINUE'?{resumeAfter:resolution.at}:{})},...(action==='CONTINUE'?{lastObservedAt:resolution.at,lastObservedPrice:resolution.price}:{})};
        const funding=current.fundingState||{},due=n(funding.nextFundingTime),interval=Math.max(1,n(funding.intervalHours||8))*3600000;
        const fundingState=due&&due<=now?{...funding,skippedDuringDowntime:{from:due,until:now},nextFundingTime:due+(Math.floor((now-due)/interval)+1)*interval}:funding;
        await current.update({exitState:next,fundingState},{transaction});
        await db.Event.create({mode:'PAPER',type:'PAPER_REVIEW_RESOLVED',level:'INFO',message:`${current.symbol}: revisión resuelta desde el estado actual.`,metadata:{positionId:current.id,symbol:current.symbol,recoveryAt:expectedRecoveryAt,...resolution}},{transaction});
      });
      this.recovered.delete(positionId);this.checkpoints.delete(positionId);this.reviewChecks.delete(positionId);
      this.persistenceFailures.delete(positionId);
      if (action === 'CONTINUE') this.durableObservations.set(positionId, resolution.at);
      else this.durableObservations.delete(positionId);
      return {success:true,action};
    } finally {this.busy.delete(position.symbol);}
  }
  async applyFunding(position, price, now) {
    const state = position.fundingState || {},
      next = n(state.nextFundingTime);
    if (
      position.mode !== "PAPER" ||
      !next ||
      next > now ||
      state.lastAppliedTime === next
    )
      return position;
    let payment = 0;
    const applied = await this.execution.paperTransaction(async (transaction) => {
      const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
      const current = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current || current.mode !== 'PAPER' || !current.managedByBot || current.status !== 'OPEN_PROTECTED') return false;
      const currentState = current.fundingState || {}, currentNext = n(currentState.nextFundingTime);
      if (!currentNext || currentNext > now || currentState.lastAppliedTime === currentNext) return false;
      const currentInterval = Math.max(1,n(currentState.intervalHours || current.thesis?.opportunity?.fundingIntervalHours || 8));
      payment = n(current.remainingQuantity) * n(price) * n(currentState.rate) * (current.side === 'LONG' ? -1 : 1);
      await current.update(
        {
          funding: n(current.funding) + payment,
          netPnl: n(current.netPnl) + payment,
          realizedR: n(current.initialRiskUsd)>0?(n(current.netPnl)+payment)/n(current.initialRiskUsd):null,
          fundingState: {
            ...currentState,
            lastAppliedTime: currentNext,
            intervalHours: currentInterval,
            estimated: true,
            rateSource: 'ENTRY_RATE_HELD_CONSTANT',
            nextFundingTime: currentNext + currentInterval * 3600000,
            events: [
              ...(currentState.events || []),
              {
                id: `PAPER:${current.id}:${currentNext}`,
                at: new Date(currentNext).toISOString(),
                amount: payment,
                rate: n(currentState.rate),
                quantity: n(current.remainingQuantity),
                price: n(price),
                asset: current.settlementAsset,
                source: 'PAPER_ESTIMATE_ENTRY_RATE',
              },
            ],
          },
        },
        { transaction },
      );
      await bot.update(
        { paperBalance: n(bot.paperBalance) + payment },
        { transaction },
      );
      return true;
    });
    if (!applied) return db.Position.findByPk(position.id);
    await this.events.add(
      "PAPER_FUNDING",
      `${position.symbol}: funding simulado ${payment.toFixed(4)}.`,
      Math.abs(payment) > 0 ? "INFO" : "DEBUG",
      { positionId: position.id },
    );
    return db.Position.findByPk(position.id);
  }
  async updatePaperStop(position,next,reason){
    if(reason==='BREAK_EVEN'&&breakEvenApplied(position))return false;
    this.execution.paperStopMark=symbol=>this.markObservation(symbol);
    return require('./paper-stop-replacement').replace(this.execution,position,next,reason,this.markObservation(position.symbol));
  }
  trailingPrice(position, rules, high, low, r, currentFeatures = null, now=Date.now()) {
    if(rules.trailingTimeframe==='5m'){
      const f=currentFeatures?.['5m'];if(!f||!Number.isFinite(f.atr)||!Number.isFinite(f.lastUpdated)||now-f.lastUpdated<0||now-f.lastUpdated>60000)return n(position.currentStop);
      const contract=require('./algorithm-contract'),attempt=this.observedPositions.get(position.id)?.trailingAttemptAt,
        confirmed=Date.parse(position.exitState?.stopUpdates?.at(-1)?.at||'');
      if([attempt,confirmed].some(at=>Number.isFinite(at)&&(now<at||now-at<contract.localTrailingMinIntervalMs)))return n(position.currentStop);
      const proposed=position.side==='LONG'?high-f.atr*n(rules.trailingAtr):low+f.atr*n(rules.trailingAtr);
      const noise=Math.max(f.atr*.2,n(position.thesis?.opportunity?.spreadPct)/100*f.close*2);
      const improvement=(proposed-n(position.currentStop))*(position.side==='LONG'?1:-1),minimum=Math.max(f.atr*contract.localTrailingMinImprovementAtr,2*Number(require('./stop-improvement').stopTick(position)));
      return Math.abs(f.close-proposed)<noise||improvement<minimum?n(position.currentStop):proposed;
    }
    const atr = n(
        currentFeatures?.['15m']?.atr || position.thesis?.opportunity?.featuresSnapshot?.["15m"]?.atr ||
          position.thesis?.opportunity?.features?.["15m"]?.atr,
      ),
      long = position.side === "LONG",
      mode = rules.trailingMode || "ATR";
    if (mode === "SWING") {
      // A swing at entry is not a live trailing reference. If fresh structure
      // is unavailable, keep the confirmed stop instead of inventing a level.
      if (!currentFeatures?.['15m']) return n(position.currentStop);
      const buffer = atr * 0.25,
        level = long
          ? n(
              currentFeatures['15m'].recentLow,
            ) - buffer
          : n(
              currentFeatures['15m'].recentHigh,
            ) + buffer;
      return level;
    }
    if (mode === "R_BASED") {
      const unit = Math.abs(n(position.entryPrice) - n(position.stopPrice)),
        locked = Math.max(0, Math.floor(r) - 1);
      return long
        ? n(position.entryPrice) + unit * locked
        : n(position.entryPrice) - unit * locked;
    }
    return long
      ? high - atr * n(rules.trailingAtr || 2)
      : low + atr * n(rules.trailingAtr || 2);
  }
  observeTrailingCandidate(position,rules,high,low,r,features,now){
    let reason=null;
    if(!this.runnerReady(position,rules))reason='NOT_RUNNER_READY';
    else if(rules.trailingMode==='SWING'&&!features?.['15m'])reason='STRUCTURE_UNAVAILABLE';
    const next=reason?null:this.trailingPrice(position,rules,high,low,r,features,now);
    if(!reason&&!Number.isFinite(next))reason='STRUCTURE_UNAVAILABLE';
    if(!reason&&improvedStop(position,next)===null)reason='NOT_IMPROVEMENT';
    const mark=this.markObservation(position.symbol,now);
    if(!reason&&!mark)reason='MARK_DATA_UNAVAILABLE';
    if(!reason){const validation=require('./stop-improvement').validateStopImprovement(position,next,{markPrice:mark.price,tick:require('./stop-improvement').stopTick(position),filters:position.exchangeSnapshot?.filters||[]});if(!validation.accepted)reason=validation.crossed?'MARK_CROSSED':'FILTER_OR_MARK_VALIDATION_FAILED';}
    if(!reason)return;
    this.trailingDiagnosticSlots ||= new Map();const key=position.id+':'+reason;
    if(now-(this.trailingDiagnosticSlots.get(key)||0)<300000)return;
    this.trailingDiagnosticSlots.set(key,now);if(this.trailingDiagnosticSlots.size>256)this.trailingDiagnosticSlots.delete(this.trailingDiagnosticSlots.keys().next().value);
    void this.events.add('TRAILING_CANDIDATE_REJECTED',`${position.symbol}: candidato trailing ${reason}.`,'DEBUG',{positionId:position.id,reason,candidate:next,currentStop:Number(position.currentStop),observedAt:new Date(now).toISOString()}).catch(()=>{});
  }
  async flush(position) {
    const point = this.checkpoints.get(position.id);
    if (!point) return;
    const save = async (latest, options) => {
      if (!latest || !latest.managedByBot || !(latest.status==='OPEN_PROTECTED' || latest.status==='RECONCILING'&&latest.partialTaken===true) ||
        latest.exitState?.excursion?.frozenAt || !(n(latest.remainingQuantity)>0)) {
        this.checkpoints.delete(position.id);return;
      }
      const values = {...point.values,exitState:{...latest.exitState,...point.observation,...(point.excursion?{excursion:point.excursion}:{})}};
      if (Object.keys(point.values).some(key => n(latest[key]) !== n(point.values[key])) || JSON.stringify(latest.exitState) !== JSON.stringify(values.exitState)) await latest.update(values, options);
      const acknowledged = () => {
        position.set(values); point.at = Date.now();
        this.durableObservations.set(position.id, values.exitState.lastObservedAt);
      };
      if (options.transaction?.afterCommit) options.transaction.afterCommit(acknowledged); else acknowledged();
    };
    if (position.mode === 'PAPER') {
      await this.execution.paperTransaction(async transaction => {
        const latest = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
        await save(latest, { transaction });
      });
    } else await db.sequelize.transaction(async transaction=>
      save(await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE}),{transaction}));
  }
  async flushAll() {
    if (require('../config').databaseLeaseReady === false) return;
    for (const id of this.checkpoints.keys()) {
      const position = await db.Position.findByPk(id);
      if (position && position.managedByBot && position.status === 'OPEN_PROTECTED') await this.flush(position);
      else this.checkpoints.delete(id);
    }
  }
  async observePartial(position,price,now){
    if(!position)return;
    const point=this.checkpoints.get(position.id);if(!point?.excursion||!position.partialTaken)return;
    point.excursion=require('./trade-analytics').observeExcursion(point.excursion,{price:Number(price),entry:Number(position.entryPrice),stop:Number(position.stopPrice),openedAt:new Date(position.openedAt).getTime(),at:now,partial:true,target:Number(position.targetPrice)});
    const observed=this.observedPositions.get(position.id);if(observed){observed.position=position;observed.excursion=point.excursion;}
    await this.flush(position);
  }
  runnerReady(position,rules){
    if(rules.exitMode!=='PARTIAL_RUNNER')return true;
    return position.partialTaken===true&&(Number(position.currentStop)-Number(position.entryPrice))*(position.side==='LONG'?1:-1)>=0;
  }
  closedObservations(position, closedAt, lastPrice) {
    const cached=this.checkpoints.get(position.id);
    return require('./trade-analytics').freezePositionExcursion(position,closedAt,lastPrice,this.observedPositions?.get(position.id)?.excursion||cached?.excursion);
  }
  async retainBreakEven(position, r, rules, now) {
    if (!breakEvenEligible(position,r,rules) || breakEvenApplied(position) || position.exitState?.breakEven?.eligible) return;
    const save=async(latest,options)=>{
      if (!latest || !['OPEN_PROTECTED','RECONCILING'].includes(latest.status) || !(n(latest.remainingQuantity)>0) || !breakEvenEligible(latest,r,rules) ||
        breakEvenApplied(latest) || latest.exitState?.breakEven?.eligible) return;
      const exitState={...latest.exitState,breakEven:{...latest.exitState?.breakEven,eligible:true,
        eligibleAt:new Date(now).toISOString(),triggerR:n(rules.breakEvenAtR),source:latest.partialTaken?'PARTIAL_CONFIRMED':'OBSERVED_PRICE'}};
      await latest.update({exitState},options);position.set({exitState});
    };
    if(position.mode==='PAPER')await this.execution.paperTransaction(async transaction=>
      save(await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE}),{transaction}));
    else await db.sequelize.transaction(async transaction=>
      save(await db.Position.findByPk(position.id,{transaction,lock:transaction.LOCK.UPDATE}),{transaction}));
  }
  holdingDue(position,rules,r,now,features){
    if(rules.timeStopEnabled===false)return false;
    const limit=holdingLimitMs(rules),age=now-entryAt(position,rules);
    if(!(limit>0)||!Number.isFinite(age))return false;
    if(rules.strictHoldingLimit===true)return age>=limit;
    if(age<=limit)return false;
    const grace=n(rules.continuationGraceMinutes)*60000,m=features?.['5m'],sign=position.side==='LONG'?1:-1;
    const continued=grace>0&&age<=limit+grace&&r>=1&&position.status==='OPEN_PROTECTED'&&
      breakEvenApplied(position)&&n(position.currentStop)>0&&(n(position.currentStop)-n(position.entryPrice))*sign>=0&&
      Number.isFinite(m?.lastUpdated)&&now>=m.lastUpdated&&now-m.lastUpdated<=60000&&
      (m.close-m.ema20)*sign>0&&m.roc5*sign>0;
    return !continued;
  }
  timeStopDue(position, rules, r, now, features) {
    if(rules.timeStopEnabled===false)return false;
    // Explicit policies use the configured absolute deadline only. Do not
    // resurrect a legacy stagnation timer hidden in the strategy defaults.
    if(rules.timeStopEnabled===true)return this.holdingDue(position,rules,r,now,features);
    const age = now - entryAt(position,rules),limit=holdingLimitMs(rules);
    // Read only this position's snapshot. Legacy rows have no absolute cap.
    return Number.isFinite(age) && age >= 0 && (
      this.holdingDue(position,rules,r,now,features) ||
      (Object.hasOwn(rules,'timeStopMinutes')?n(rules.timeStopMinutes)*60000:n(rules.timeStopHours)*3600000)>0 &&
      age > (Object.hasOwn(rules,'timeStopMinutes')?n(rules.timeStopMinutes)*60000:n(rules.timeStopHours)*3600000) && r < 0.25
    );
  }
  localExitReason(position,rules,r,excursion,features,now){
    if(rules.strictHoldingLimit===true||!Object.hasOwn(rules,'maxHoldingMinutes'))return null;
    const filled=entryAt(position,rules),age=now-filled,m=features?.['5m'];
    if(!Number.isFinite(filled)||age<0||!m||!Number.isFinite(m.lastUpdated)||now-m.lastUpdated<0||now-m.lastUpdated>60000)return null;
    const candles=(features.microCandles||[]).filter(c=>c.closed===true&&c.openTime>=filled&&c.closeTime===c.openTime+60000&&c.closeTime<=now&&c.eventTime>=c.closeTime&&c.eventTime<=now&&c.receivedAt>=c.closeTime&&c.receivedAt<=now&&now-c.receivedAt<=120000&&Number.isFinite(c.close)).slice(-2);
    const e=position.thesis?.opportunity?.localSetup||position.thesis?.opportunity?.featuresSnapshot?.localSetup,sign=position.side==='LONG'?1:-1;
    if(e&&candles.length===2&&candles.every(c=>(c.close-e.invalidationLevel)*sign<0)&&(m.close-m.ema20)*sign<0&&m.roc5*sign<0)return 'THESIS_INVALIDATED';
    // Recovery cannot prove absence of progress while the backend was offline.
    // Only an observation session started near the confirmed fill can use MFE
    // to exit early. The explicit stagnation/holding timers still use current R.
    const observer=this.observedPositions.get(position.id),observedFromEntry=observer&&observer.filledAt-filled<=5000&&!observer.continuationCoverageLost;
    if(observedFromEntry&&age>n(rules.continuationReviewMinutes)*60000&&(excursion.maxMfeR||0)<n(rules.continuationMinMfeR)&&r<0)return 'NO_CONTINUATION';
    return null;
  }
  async onPrice(symbol, price, now = Date.now(), currentFeatures = null, executionContext = null, recoveryCandle = null) {
    if (this.busy.has(symbol)) return;
    this.busy.add(symbol);
    try {
      for(const [id,pendingSymbol] of this.execution.paperStopRecovery||[]){
        if(pendingSymbol!==symbol||this.execution.closing.has(id))continue;
        this.execution.closing.add(id);
        try{const p=await db.Position.findByPk(id);if(p){this.trackPosition(p,now);await require('./paper-stop-replacement').recover(this.execution,p,this.markObservation(symbol,now));}}
        finally{this.execution.closing.delete(id);}
      }
      const positions = await db.Position.findAll({
        where: { mode: (await db.Configuration.findOne({ where: { singletonKey: 1 }, attributes: ["mode"] })).mode, symbol, status: ["OPEN_PROTECTED", "RECONCILING"], managedByBot: true },
      });
      for (let position of positions) {
        this.trackPosition(position,now);
        if(recoveryCandle?.eventTime!=null){
          const at=Number(recoveryCandle.eventTime),receivedAt=Number(recoveryCandle.observedAt??now),boundary=this.observedPositions.get(position.id)?.filledAt;
          if(![at,receivedAt].every(Number.isFinite)||receivedAt-at>require('../config').staleMs||at>receivedAt+1000||at<=boundary||receivedAt<=boundary)continue;
        }
        const snapshotRules=position.policySnapshot?.strategyPolicies?.[position.strategy] || position.policySnapshot?.exitRules?.[position.strategy] || {};
        if(position.status==='RECONCILING' && !(position.mode==='LIVE' && position.partialTaken===true &&
          n(position.remainingQuantity)>0 && breakEvenEligible(position,-Infinity,snapshotRules) && !breakEvenApplied(position)))continue;
        if (await this.recoveryGate(position, n(price), now, recoveryCandle)) continue;
        position = await this.applyFunding(position, price, now);
        if (!position || !['OPEN_PROTECTED','RECONCILING'].includes(position.status) || !(n(position.remainingQuantity)>0) || position.exitState?.excursion?.frozenAt) continue;
        const cached = this.checkpoints.get(position.id);
        if (cached) position.set(cached.values);
        const entry = n(position.entryPrice),
          unit = Math.abs(entry - n(position.stopPrice)),
          long = position.side === "LONG",
          favorable = (n(price) - entry) * (long ? 1 : -1),
          adverse = -favorable,
          r = unit > 0 ? favorable / unit : 0,
          high = Math.max(n(position.highestPrice), n(price)),
          low =
            n(position.lowestPrice) > 0
              ? Math.min(n(position.lowestPrice), n(price))
              : n(price);
        const values = {
          highestPrice: high,
          lowestPrice: low,
          mfe: Math.max(
            n(position.mfe),
            Math.max(0, favorable) * n(position.quantity),
          ),
          mae: Math.max(
            n(position.mae),
            Math.max(0, adverse) * n(position.quantity),
          ),
        };
        position.set(values);
        const observed=this.observedPositions.get(position.id);
        const prior=observed?.excursion||cached?.excursion||position.exitState?.excursion;
        if(observed&&now-(prior?.lastAt||observed.filledAt)>require('../config').staleMs)observed.continuationCoverageLost=true;
        const excursion=require('./trade-analytics').observeExcursion(prior,{price:n(price),entry,stop:n(position.stopPrice),openedAt:observed?.entryAt??new Date(position.openedAt).getTime(),at:Number(recoveryCandle?.eventTime??now),partial:position.partialTaken,target:n(position.targetPrice)});
        if(observed)observed.excursion=excursion;
        const acquiredR=Math.max(r,excursion.maxMfeR||0);
        values.mfe=Math.max(values.mfe,(excursion.maxMfeR||0)*unit*n(position.quantity));
        values.mae=Math.max(values.mae,(excursion.maxMaeR||0)*unit*n(position.quantity));
        values.highestPrice=Math.max(high,entry+(long?excursion.maxMfeR:excursion.maxMaeR)*unit);
        values.lowestPrice=Math.min(low,entry-(long?excursion.maxMaeR:excursion.maxMfeR)*unit);
        position.set(values);
        this.checkpoints.set(position.id, { values, excursion, observation: { lastObservedPrice: n(price), lastObservedAt: new Date(now).toISOString() }, at: cached?.at || now });
        if (!cached || now - cached.at >= 30000) await this.flush(position);
        const rules =
            position.policySnapshot?.strategyPolicies?.[position.strategy] ||
            position.policySnapshot?.exitRules?.[position.strategy] ||
            {},
          stop = n(position.currentStop) || n(position.stopPrice),
          target = n(position.targetPrice);
        const maxHoldingReached = this.holdingDue(position,rules,r,now,currentFeatures);
        const triggerR=rules.strictHoldingLimit===true?r:acquiredR;
        const localExit=this.localExitReason(position,rules,r,excursion,currentFeatures,now);
        if (position.mode === "PAPER") {
          const mark=this.markObservation(symbol,now);
          if (position.exitState?.protectionTrigger || mark && mark.eventTime>observed.filledAt && (long ? mark.price <= stop : mark.price >= stop)) {
            await this.flush(position);
            await this.execution.closePaper(position, price, position.exitState?.protectionTrigger?.reason||stopCloseReason(position), 1, executionContext);
            await this.onClosed(position, new Date());
            continue;
          }
          if (mark && mark.eventTime>observed.filledAt && (long ? mark.price >= target : mark.price <= target)) {
            await this.flush(position);
            await this.execution.closePaper(position, price, "TAKE_PROFIT", 1, executionContext);
            await this.onClosed(position, new Date());
            continue;
          }
          if (maxHoldingReached||localExit) {
            await this.flush(position);
            if (await this.execution.closePaper(position, price, localExit||"TIME_STOP", 1, executionContext))
              await this.onClosed(position, new Date());
            continue;
          }
          if (
            rules.partialAtR &&
            triggerR >= n(rules.partialAtR) &&
            !position.partialTaken
          ) {
            await this.flush(position);
            await this.execution.closePaper(
              position,
              price,
              "PARTIAL_TAKE_PROFIT",
              n(rules.partialFraction || 0.5),
              executionContext,
            );
            position = await db.Position.findByPk(position.id);
            await this.observePartial(position, price, now);
            if (!position || position.status !== 'OPEN_PROTECTED' || !(n(position.remainingQuantity)>0)) continue;
          }
          await this.retainBreakEven(position,acquiredR,rules,now);
          if (breakEvenEligible(position,acquiredR,rules) && !breakEvenApplied(position)) {
            const buffer = require('./live-fees').breakEvenBuffer(position),
              next = long ? entry + buffer : entry - buffer;
            await this.updatePaperStop(position, next, "BREAK_EVEN");
          }
          if(rules.trailingAtR&&acquiredR>=n(rules.trailingAtR))this.observeTrailingCandidate(position,rules,values.highestPrice,values.lowestPrice,r,currentFeatures,now);
          if (rules.trailingAtR && acquiredR >= n(rules.trailingAtR) && this.runnerReady(position,rules)) {
            const next = this.trailingPrice(position, rules, values.highestPrice, values.lowestPrice, r, currentFeatures, now);
            if (Number.isFinite(next))
            {
              if(rules.trailingTimeframe==='5m'&&improvedStop(position,next)!==null&&observed)observed.trailingAttemptAt=now;
              await this.updatePaperStop(
                position,
                next,
                `${rules.trailingMode || "ATR"}_TRAILING`,
              );
            }
          }
          if (this.timeStopDue(position, rules, r, now, currentFeatures)) {
            await this.flush(position);
            await this.execution.closePaper(position, price, "TIME_STOP", 1, executionContext);
            await this.onClosed(position, new Date());
          }
        } else {
          // Binance owns hard SL/TP. Advanced exits modify only positions created
          // by V3 and every action is confirmed through ExecutionService REST.
          if (maxHoldingReached||localExit) {
            await this.flush(position);
            await this.execution.closeLive(position, localExit||"TIME_STOP");
            continue;
          }
          if (
            rules.partialAtR &&
            triggerR >= n(rules.partialAtR) &&
            !position.partialTaken
          ) {
            await this.flush(position);
            await this.execution.closeLiveFraction(
              position,
              n(rules.partialFraction || 0.5),
              "PARTIAL_TAKE_PROFIT",
              acquiredR,
            );
            position = await db.Position.findByPk(position.id);
            await this.observePartial(position, price, now);
            if (!position || !['OPEN_PROTECTED','RECONCILING'].includes(position.status) || !(n(position.remainingQuantity)>0)) continue;
          }
          await this.retainBreakEven(position,acquiredR,rules,now);
          if (breakEvenEligible(position,acquiredR,rules) && !breakEvenApplied(position)) {
            const buffer = require('./live-fees').breakEvenBuffer(position);
            if (buffer === null) throw Object.assign(Error('No se puede estimar el buffer de comisiones LIVE.'),{code:'LIVE_FEE_ESTIMATE_INVALID'});
            const next = long ? entry + buffer : entry - buffer;
            if (long ? next > stop : next < stop) {
              try { await this.execution.replaceLiveStop(position, next, 'BREAK_EVEN'); }
              catch(error){
                // The level may already be crossed after a confirmed partial.
                // No cancellation occurred: retain the old STOP and eligibility.
                if(error.code==='INVALID_STOP_IMPROVEMENT' && error.retryableBreakEven===true)continue;
                throw error;
              }
            }
            position=await db.Position.findByPk(position.id);
          }
          if (!position || position.status!=='OPEN_PROTECTED') continue;
          if(rules.trailingAtR&&acquiredR>=n(rules.trailingAtR))this.observeTrailingCandidate(position,rules,values.highestPrice,values.lowestPrice,r,currentFeatures,now);
          if (rules.trailingAtR && acquiredR >= n(rules.trailingAtR) && this.runnerReady(position,rules)) {
            const next = this.trailingPrice(position, rules, values.highestPrice, values.lowestPrice, r, currentFeatures, now);
            const confirmedStop = n(position.currentStop);
            if (long ? next > confirmedStop : next < confirmedStop) {
              if(rules.trailingTimeframe==='5m'&&observed)observed.trailingAttemptAt=now;
              try {await this.execution.replaceLiveStop(position, next, `${rules.trailingMode || 'ATR'}_TRAILING`);}
              catch(error){if(error.code!=='INVALID_STOP_IMPROVEMENT'||!error.retryableStopImprovement)throw error;}
            }
          }
          if (this.timeStopDue(position, rules, r, now, currentFeatures))
            await this.execution.closeLive(position, "TIME_STOP");
        }
      }
    } finally {
      this.busy.delete(symbol);
    }
  }
}
module.exports = ExitManager;
module.exports.stopCloseReason = stopCloseReason;
