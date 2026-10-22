const db = require('../models');
const { Op, where, json } = require('sequelize');
const { randomUUID } = require('node:crypto');
const keyed = key => where(json('metadata.key'), key);
const waiting = new Set(['PENDING', 'RETRY', 'SENDING']);

// An outbox in the existing Events table. Legacy claims are deliberately never
// replayed. SENT means the API accepted a message, not that a device received it.
class NotificationDelivery {
  constructor(telegram, { now = Date.now, logger, canSend = () => true } = {}) {
    Object.assign(this, { telegram, now, logger, canSend });
    this.maxAttempts = 4;
    this.leaseMs = 30000;
    this.notBefore = 0;
  }
  async locked(task) {
    return db.sequelize.transaction(async transaction => {
      await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
      return task(transaction);
    });
  }
  async epoch(startedAt) {
    const record = await this.locked(async transaction =>
      await db.Event.findOne({ where: { type: 'TELEGRAM_OUTBOX_EPOCH', [Op.and]: keyed('outbox:v1') }, transaction }) ||
      db.Event.create({ mode: 'SYSTEM', type: 'TELEGRAM_OUTBOX_EPOCH', level: 'INFO', message: 'Inicio de recuperación de avisos nuevos.',
        // Financial DATETIME columns have second precision. Keep the boundary
        // in that same precision so a crash in the activation second is covered.
        metadata: { key: 'outbox:v1', since: Math.floor(startedAt/1000)*1000 } }, { transaction }));
    return Number(record.metadata.since);
  }
  async register(key, context, category, message, { suppressed = false, positionId = null, disabled = false, errorCode = null, occurredAt = this.now() } = {}) {
    return this.locked(async transaction =>
      await db.Event.findOne({ where: { type: 'TELEGRAM_DELIVERY', [Op.and]: keyed(key) }, transaction }) ||
      db.Event.create({ mode: context.mode, type: 'TELEGRAM_DELIVERY', level: 'INFO', message: disabled?'Aviso omitido por la configuración de Telegram.':'Aviso operativo pendiente.',
        metadata: { key, category, positionId, settlementAsset: context.settlementAsset, outboxVersion: 1,
          text: disabled||suppressed?null:message, parseMode: 'HTML', suppressed, status: suppressed ? 'SUPPRESSED' : disabled?'DISABLED':'PENDING', attemptCount: 0,
          occurredAt, errorCode, nextAttemptAt: disabled||suppressed?null:this.now(), attempts: [] } }, { transaction }));
  }
  result(record, extra = {}) {
    const m = record.metadata;
    return { deliveryStatus: m.status, attemptCount: m.attemptCount, attemptedAt: m.lastAttemptAt, ...extra };
  }
  async cooldown() {
    const record=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:[
      where(json('metadata.outboxVersion'),1),where(json('metadata.httpStatus'),429),
      where(json('metadata.nextAttemptAt'),{[Op.gt]:this.now()})]},order:[['id','DESC']]});
    this.notBefore=Math.max(this.notBefore,Number(record?.metadata.nextAttemptAt)||0);
  }
  async cancel(key) {
    return this.locked(async transaction=>{
      const record=await db.Event.findOne({where:{type:'TELEGRAM_DELIVERY',[Op.and]:keyed(key)},transaction});
      if(record?.metadata.outboxVersion===1&&waiting.has(record.metadata.status))
        await record.update({metadata:{...record.metadata,status:'SUPERSEDED',attemptId:null,leaseUntil:null,text:null}},{transaction});
    });
  }
  async attempt(record) {
    if(!waiting.has(record.metadata.status))return this.result(record,{duplicate:true});
    const availability=await this.telegram.availability?.();
    if(availability && (!availability.ready || availability.enabledAt &&
        new Date(record.metadata.occurredAt||record.createdAt).getTime()<Date.parse(availability.enabledAt)))
      return this.skip(record,availability.ready?'BEFORE_ACTIVATION':availability.errorCode);
    await this.cooldown();
    if (!this.canSend() || this.now() < this.notBefore) return this.result(record);
    const claimed = await this.locked(async transaction => {
      const current = await db.Event.findOne({ where: { id: record.id, type: 'TELEGRAM_DELIVERY' }, transaction });
      if (!current || current.metadata.outboxVersion !== 1) return null;
      const m = current.metadata, now = this.now();
      if (!waiting.has(m.status) || Number(m.nextAttemptAt) > now || m.status === 'SENDING' && Number(m.leaseUntil) > now) return null;
      if (m.attemptCount >= this.maxAttempts) {
        await current.update({ metadata: { ...m, status: 'DELIVERY_UNCONFIRMED', leaseUntil: null } }, { transaction });
        return null;
      }
      const attemptId = randomUUID(), at = new Date(now).toISOString();
      await current.update({ metadata: { ...m, status: 'SENDING', attemptId, leaseUntil: now + this.leaseMs,
        attemptCount: m.attemptCount + 1, lastAttemptAt: at,
        attempts: [...(m.attempts || []), { attempt: m.attemptCount + 1, at, outcome: 'STARTED' }] } }, { transaction });
      return { current, attemptId };
    });
    if (!claimed) {
      const current = await db.Event.findOne({ where: { id: record.id, type: 'TELEGRAM_DELIVERY' } });
      return this.result(current || record, { duplicate: true });
    }
    const { current, attemptId } = claimed;
    // No lock/financial callback is held while Telegram is contacted. Attempts
    // and leases are committed first, so a crash cannot silently consume a key.
    let result;
    try { result = await this.telegram.send(current.metadata.text, { parseMode: current.metadata.parseMode }); }
    catch { result = { ok: false, retryable: true, ambiguous: true, errorCode: 'TRANSPORT_UNCONFIRMED' }; }
    result ||= { ok: false, retryable: true, ambiguous: true, errorCode: 'EMPTY_RESPONSE' };
    const httpStatus = Number.isInteger(result.httpStatus) ? result.httpStatus : null;
    const errorCode = /^[A-Z0-9_]{1,64}$/.test(result.errorCode || '') ? result.errorCode : null;
    const retryable = result.retryable !== false && !result.disabled && !result.ignored;
    const retryAfter=Number(result.retryAfterMs);
    const delay = Math.max(1000 * 4 ** (current.metadata.attemptCount - 1), Number.isFinite(retryAfter)?retryAfter:0);
    if (httpStatus === 429) this.notBefore = Math.max(this.notBefore, this.now() + delay);
    const status = result.ok ? 'SENT' : result.disabled ? 'DISABLED' :
      retryable && current.metadata.attemptCount < this.maxAttempts ? 'RETRY' : result.ambiguous ? 'DELIVERY_UNCONFIRMED' : 'FAILED';
    const saved = await this.locked(async transaction => {
      const latest = await db.Event.findOne({ where: { id: current.id, type: 'TELEGRAM_DELIVERY' }, transaction });
      if (latest.metadata.attemptId !== attemptId) return latest;
      const m = latest.metadata, attempts = [...m.attempts];
      attempts[attempts.length - 1] = { ...attempts.at(-1), outcome: status, httpStatus, errorCode,
        ambiguous: result.ambiguous === true, finishedAt: new Date(this.now()).toISOString() };
      await latest.update({ metadata: { ...m, status, attempts, httpStatus, errorCode, leaseUntil: null,
        nextAttemptAt: status === 'RETRY' ? this.now() + delay : null,
        acceptedAt: result.ok ? new Date(this.now()).toISOString() : null,
        telegramMessageId: result.ok && Number.isInteger(result.messageId) ? result.messageId : null,
        // Terminal messages no longer need the rendered financial payload.
        text: waiting.has(status) ? m.text : null } }, { transaction });
      return latest;
    });
    this.logger?.[['SENT','DISABLED'].includes(saved.metadata.status)?'debug':'warn']?.({ type: 'TELEGRAM_ATTEMPT', eventId: saved.id, category: saved.metadata.category,
      attempt: saved.metadata.attemptCount, status: saved.metadata.status, httpStatus, errorCode });
    return this.result(saved, { ok: saved.metadata.status === 'SENT', disabled: result.disabled });
  }
  async skip(record,errorCode) {
    const saved=await this.locked(async transaction=>{
      const current=await db.Event.findOne({where:{id:record.id,type:'TELEGRAM_DELIVERY'},transaction});
      // An HTTP request already in flight may have been accepted. Preserve its
      // lease/result rather than claiming that disabling could recall it.
      if(current&&waiting.has(current.metadata.status)&&!(current.metadata.status==='SENDING'&&Number(current.metadata.leaseUntil)>this.now()))
        await current.update({metadata:{...current.metadata,status:errorCode==='TELEGRAM_CREDENTIALS_REQUIRED'?'CONFIGURATION_REQUIRED':'DISABLED',errorCode,text:null,nextAttemptAt:null,leaseUntil:null}},{transaction});
      return current||record;
    });
    return this.result(saved,{disabled:true});
  }
  async drain() {
    const availability=await this.telegram.availability?.();
    if(!availability||availability.ready)await this.cooldown();
    const records = await db.Event.findAll({ where: { type: 'TELEGRAM_DELIVERY', [Op.and]: [
      where(json('metadata.outboxVersion'), 1),
      { [Op.or]: [
        { [Op.and]: [where(json('metadata.status'), { [Op.in]: ['PENDING','RETRY'] }),where(json('metadata.nextAttemptAt'),{[Op.lte]:this.now()})] },
        { [Op.and]: [where(json('metadata.status'),'SENDING'),where(json('metadata.leaseUntil'),{[Op.lte]:this.now()})] },
      ] }] },
      order: [['id', 'ASC']], limit: 25 });
    for (const record of records) { if (!this.canSend()) break; await this.attempt(record); }
  }
}
module.exports = { NotificationDelivery, waiting };
