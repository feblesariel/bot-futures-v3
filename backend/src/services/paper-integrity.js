const { QueryTypes } = require('sequelize');
const { databaseError } = require('./database-persistence-health');
const millis = value => value == null ? NaN : new Date(value).getTime();
const cachedEvents = new WeakMap();
// Projection only. Historical positions, fills and accounting are never patched.
function assess(positions, events) {
  const windows = [];
  const ordered = events.map(event => ({ event, metadata: typeof event.metadata === 'string' ? JSON.parse(event.metadata) : event.metadata || {} }))
    .sort((a,b) => millis(a.metadata.from || a.metadata.since || a.event.createdAt) - millis(b.metadata.from || b.metadata.since || b.event.createdAt));
  for (const { event, metadata } of ordered) {
    const code = metadata.error?.code || metadata.code;
    if (!['DB_PERSISTENCE_INCIDENT','PAPER_PERSISTENCE_GAP'].includes(event.type) &&
        !(event.type === 'ENGINE_ERROR' && databaseError({ code }))) continue;
    const at = millis(metadata.from || metadata.since || event.createdAt);
    const until = millis(metadata.until || metadata.lastFailureAt || event.createdAt);
    if (!Number.isFinite(at) || !Number.isFinite(until)) continue;
    const previous = windows.at(-1);
    if (previous && at - millis(previous.until) <= 60000) {
      previous.until = new Date(Math.max(until, millis(previous.until))).toISOString();
      previous.events++; previous.firstEventId = Math.min(previous.firstEventId, event.id); previous.lastEventId = Math.max(previous.lastEventId, event.id);
    } else windows.push({ from: new Date(at).toISOString(), until: new Date(until).toISOString(),
      firstEventId: event.id, lastEventId: event.id, events: 1, evidence: 'PERSISTENCE_INTERRUPTED' });
  }
  const affectedPositions = positions.map(p => p.toJSON ? p.toJSON() : p).filter(p => p.mode === 'PAPER').flatMap(p => {
    const intervals = windows.filter(w => millis(p.openedAt) <= millis(w.until) &&
      (p.closedAt == null || millis(p.closedAt) >= millis(w.from)));
    const durable = p.exitState?.operationalIntegrity;
    return intervals.length || durable?.status === 'REVIEW_REQUIRED' ? [{ positionId: p.id, symbol: p.symbol,
      status: 'REVIEW_REQUIRED', intervals, durableEvidence: durable || null, fillsInferred: false }] : [];
  });
  return { state: windows.length || affectedPositions.length ? 'REVIEW_REQUIRED' : 'NO_RECORDED_GAPS',
    measurementValid: !(windows.length || affectedPositions.length), windows, affectedPositions,
    fillsInferred: false, historicalResultsUnchanged: true };
}
async function read(db, bot, positions, transaction) {
  if (bot.mode !== 'PAPER') return null;
  const since = bot.paperAccountStartedAt || bot.accountingPeriod?.startedAt || new Date(0);
  const key = String(since), cache = cachedEvents.get(db.sequelize);
  if (!transaction && cache?.key === key && Date.now() - cache.at < 10000) return assess(positions, cache.events);
  const events = await db.sequelize.query(`SELECT id,type,createdAt,
    JSON_OBJECT('code',COALESCE(JSON_EXTRACT(metadata,'$.error.code'),JSON_EXTRACT(metadata,'$.code')),
      'since',JSON_EXTRACT(metadata,'$.since'),'from',JSON_EXTRACT(metadata,'$.from'),
      'until',JSON_EXTRACT(metadata,'$.until'),'lastFailureAt',JSON_EXTRACT(metadata,'$.lastFailureAt')) AS metadata
    FROM Events WHERE mode=$mode AND type IN ('ENGINE_ERROR','DB_PERSISTENCE_INCIDENT','PAPER_PERSISTENCE_GAP')
      AND createdAt >= $since ORDER BY createdAt,id`, { bind: { mode: 'PAPER',
      since }, type: QueryTypes.SELECT, transaction });
  if (!transaction) cachedEvents.set(db.sequelize, { key, at: Date.now(), events });
  return assess(positions, events);
}
module.exports = { assess, read };
