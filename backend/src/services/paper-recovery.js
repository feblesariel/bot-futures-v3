const { breakEvenApplied } = require('./stop-improvement');
const n = value => Number(value);
const validPrice = value => Number.isFinite(n(value)) && n(value) > 0;
const stamp = value => value == null ? NaN : new Date(value).getTime();
function recoveryLevels(position) {
  const entry = n(position.entryPrice), initialStop = n(position.stopPrice), long = position.side === 'LONG';
  const rules = position.policySnapshot?.strategyPolicies?.[position.strategy] || position.policySnapshot?.exitRules?.[position.strategy] || {};
  const unit = Math.abs(entry - initialStop), direction = long ? 1 : -1;
  const levels = [{ kind: 'SL', price: n(position.currentStop || initialStop) }, { kind: 'TP', price: n(position.targetPrice) }];
  if (rules.partialAtR && !position.partialTaken) levels.push({ kind: 'PARTIAL', price: entry + direction * unit * n(rules.partialAtR) });
  if (rules.breakEvenAtR && !breakEvenApplied(position)) levels.push({ kind: 'BREAK_EVEN', price: entry + direction * unit * n(rules.breakEvenAtR) });
  if (rules.trailingAtR) levels.push({ kind: 'TRAILING', price: entry + direction * unit * n(rules.trailingAtR) });
  if (rules.timeStopEnabled !== false) {
    const hasMinutes=Object.hasOwn(rules,'maxHoldingMinutes');
    const start=stamp(hasMinutes?position.thesis?.entryFilledAt||position.openedAt:position.openedAt);
    const holdingMs=hasMinutes?n(rules.maxHoldingMinutes)*60000:n(rules.maxHoldingHours)*3600000;
    const stagnationMs=Object.hasOwn(rules,'timeStopMinutes')?n(rules.timeStopMinutes)*60000:n(rules.timeStopHours)*3600000;
    if (rules.timeStopEnabled !== true && stagnationMs > 0 && Number.isFinite(start+stagnationMs))
      levels.push({kind:'TIME_STOP',at:new Date(start+stagnationMs).toISOString(),price:entry+direction*unit*.25});
    if (holdingMs > 0 && Number.isFinite(start+holdingMs))
      levels.push({kind:'MAX_HOLDING_TIME',at:new Date(start+holdingMs).toISOString(),inclusive:rules.strictHoldingLimit===true});
  }
  return levels;
}
function possibleTriggers(position, range, until, levelFilter=()=>true) {
  const long = position.side === 'LONG';
  return recoveryLevels(position).filter(levelFilter).filter(level => level.kind === 'MAX_HOLDING_TIME' ? until > stamp(level.at) || level.inclusive && until === stamp(level.at) : level.kind === 'TIME_STOP'
    ? until > stamp(level.at) && (long ? range.low < level.price : range.high > level.price)
    : level.kind === 'SL' ? (long ? range.low <= level.price : range.high >= level.price)
    : (long ? range.high >= level.price : range.low <= level.price));
}
function evaluateRange(position, rows, from, until, levelFilter) {
  const usable = rows.filter(row => row.from <= until && row.until >= from).sort((a,b) => a.from-b.from);
  let covered = from, low = Infinity, high = -Infinity;
  for (const row of usable) {
    if (![row.from,row.until,row.low,row.high].every(Number.isFinite) || row.until < row.from || !validPrice(row.low) || row.high < row.low) return { safe:false, reason:'HISTORY_INVALID' };
    if (row.from > covered) return { safe:false, reason:'HISTORY_INCOMPLETE' };
    covered = Math.max(covered,row.until+1); low=Math.min(low,row.low); high=Math.max(high,row.high);
  }
  if (covered <= until || !usable.length) return { safe:false, reason:'HISTORY_INCOMPLETE' };
  const range={low,high}, triggers=possibleTriggers(position,range,until,levelFilter);
  return {safe:!triggers.length,reason:triggers.length?'DOWNTIME_LEVEL_POSSIBLE':'NO_LEVEL_CROSSED',range,triggers,barCount:usable.length};
}
class PaperRecovery {
  constructor(readCandles,readMarkCandles) { this.readCandles=readCandles;this.readMarkCandles=readMarkCandles; }
  async markProtection(position,from,until,mark) {
    if(!mark||until-mark.eventTime>require('../config').staleMs)return {safe:false,reason:'MARK_OBSERVATION_MISSING'};
    if(until-from>86400000)return {safe:false,reason:'HISTORY_RANGE_TOO_LONG'};
    const rows=[];
    try{
      for(let cursor=Math.floor(from/60000)*60000;cursor<=until;){
        const batch=await this.readMarkCandles({symbol:position.symbol,interval:'1m',startTime:cursor,endTime:until,limit:1000});
        if(!Array.isArray(batch)||!batch.length)break;
        for(const row of batch){
          const at=n(row.openTime);
          if(at<cursor||at>until||n(row.closeTime)!==at+59999)return {safe:false,reason:'MARK_HISTORY_INVALID'};
          rows.push({from:at,until:Math.min(n(row.closeTime),until),low:n(row.low),high:n(row.high)});
        }
        const next=Math.max(...batch.map(row=>n(row.openTime)))+60000;if(next<=cursor)break;cursor=next;
      }
    }catch{return {safe:false,reason:'MARK_HISTORY_UNAVAILABLE'};}
    const proof=evaluateRange(position,rows,from,until,level=>['SL','TP'].includes(level.kind));
    if(proof.range){proof.range.low=Math.min(proof.range.low,mark.price);proof.range.high=Math.max(proof.range.high,mark.price);
      proof.triggers=possibleTriggers(position,proof.range,until,level=>['SL','TP'].includes(level.kind));proof.safe=!proof.triggers.length;}
    return {...proof,source:'PUBLIC_MARK_PRICE_OHLC',fillsInferred:false};
  }
  async assess(position, price, now, currentCandle,mark) {
    const from=stamp(position.exitState?.lastObservedAt), until=now;
    const window={from:Number.isFinite(from)?new Date(from).toISOString():null,to:new Date(until).toISOString(),durationSeconds:Number.isFinite(from)?(until-from)/1000:null};
    const base={window,levels:recoveryLevels(position),fillsInferred:false,source:'FUTURES_CONTRACT_PRICE_OHLC'};
    if (!Number.isFinite(from) || from > until || !validPrice(position.exitState?.lastObservedPrice)) return {...base,safe:false,reason:'OBSERVATION_MISSING'};
    if (!validPrice(price) || !validPrice(position.currentStop || position.stopPrice) || !validPrice(position.targetPrice)) return {...base,safe:false,reason:'LEVELS_INVALID'};
    // The fresh WS candle is a conservative superset for the unfinished end
    // of the window. Earlier evidence comes only from closed 1m contract bars.
    const liveStart=n(currentCandle?.openTime), liveEnd=liveStart+300000;
    if (!Number.isFinite(liveStart) || now<liveStart || now>=liveEnd || !validPrice(currentCandle?.low) || !validPrice(currentCandle?.high) || n(currentCandle.low)>price || n(currentCandle.high)<price) return {...base,safe:false,reason:'FRESH_CANDLE_MISSING'};
    const rows=[{from:liveStart,until:now,low:n(currentCandle.low),high:n(currentCandle.high)}];
    if (from<liveStart) {
      const startTime=Math.floor(from/60000)*60000, count=(liveStart-startTime)/60000;
      if (!this.readCandles || count>1440) return {...base,safe:false,reason:count>1440?'HISTORY_RANGE_TOO_LONG':'HISTORY_UNAVAILABLE'};
      try {
        for(let cursor=startTime;cursor<liveStart;) {
          const batch=await this.readCandles({symbol:position.symbol,interval:'1m',startTime:cursor,endTime:liveStart-1,limit:Math.min(1000,(liveStart-cursor)/60000)});
          if(!Array.isArray(batch)||!batch.length)break;
          for(const row of batch) {
            const openTime=n(row.openTime), closeTime=n(row.closeTime);
            if(openTime<cursor||openTime>=liveStart||closeTime!==openTime+59999||closeTime>=now)return {...base,safe:false,reason:'HISTORY_INVALID'};
            rows.push({from:openTime,until:closeTime,low:n(row.low),high:n(row.high)});
          }
          const next=Math.max(...batch.map(row=>n(row.openTime)))+60000;
          if(!Number.isFinite(next)||next<=cursor)break;cursor=next;
        }
      } catch(error) { return {...base,safe:false,reason:'HISTORY_UNAVAILABLE',errorCode:String(error.code||'PUBLIC_HISTORY_ERROR')}; }
    }
    // Contract bars bound management milestones only. When a mark reader is
    // supplied (runtime), they cannot substitute for MARK_PRICE protection.
    const filter=this.readMarkCandles?level=>!['SL','TP'].includes(level.kind):undefined;
    const proof=evaluateRange(position,rows,from,until,filter);
    // Include the two directly observed prices as well; OHLC cannot establish
    // an execution order or fill price. Only a proof of *no action* can resume.
    if(proof.range) {
      proof.range.low=Math.min(proof.range.low,n(position.exitState.lastObservedPrice),price);
      proof.range.high=Math.max(proof.range.high,n(position.exitState.lastObservedPrice),price);
      const first=position.exitState.recovery?.status==='MANUAL_REVIEW_REQUIRED'?(position.exitState.recovery.firstFreshPrice??position.exitState.recovery.price):null;
      if(validPrice(first)){proof.range.low=Math.min(proof.range.low,n(first));proof.range.high=Math.max(proof.range.high,n(first));}
      proof.triggers=possibleTriggers(position,proof.range,until,filter);proof.safe=!proof.triggers.length;
      proof.reason=proof.safe?'NO_LEVEL_CROSSED':'DOWNTIME_LEVEL_POSSIBLE';
    }
    if(this.readMarkCandles){
      const protection=await this.markProtection(position,from,until,mark);
      return {...base,...proof,safe:proof.safe&&protection.safe,markProtection:protection,
        triggers:[...(proof.triggers||[]),...(protection.triggers||[])],source:'CONTRACT_MANAGEMENT_AND_MARK_PROTECTION_OHLC'};
    }
    return {...base,...proof};
  }
}
module.exports={PaperRecovery,recoveryLevels,possibleTriggers,evaluateRange};
