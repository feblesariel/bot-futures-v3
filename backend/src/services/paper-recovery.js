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
  if (rules.timeStopHours) levels.push({ kind: 'TIME_STOP', at: new Date(stamp(position.openedAt) + n(rules.timeStopHours) * 3600000).toISOString(), price: entry + direction * unit * .25 });
  return levels;
}
function possibleTriggers(position, range, until) {
  const long = position.side === 'LONG';
  return recoveryLevels(position).filter(level => level.kind === 'TIME_STOP'
    ? until > stamp(level.at) && (long ? range.low < level.price : range.high > level.price)
    : level.kind === 'SL' ? (long ? range.low <= level.price : range.high >= level.price)
    : (long ? range.high >= level.price : range.low <= level.price));
}
function evaluateRange(position, rows, from, until) {
  const usable = rows.filter(row => row.from <= until && row.until >= from).sort((a,b) => a.from-b.from);
  let covered = from, low = Infinity, high = -Infinity;
  for (const row of usable) {
    if (![row.from,row.until,row.low,row.high].every(Number.isFinite) || row.until < row.from || !validPrice(row.low) || row.high < row.low) return { safe:false, reason:'HISTORY_INVALID' };
    if (row.from > covered) return { safe:false, reason:'HISTORY_INCOMPLETE' };
    covered = Math.max(covered,row.until+1); low=Math.min(low,row.low); high=Math.max(high,row.high);
  }
  if (covered <= until || !usable.length) return { safe:false, reason:'HISTORY_INCOMPLETE' };
  const range={low,high}, triggers=possibleTriggers(position,range,until);
  return {safe:!triggers.length,reason:triggers.length?'DOWNTIME_LEVEL_POSSIBLE':'NO_LEVEL_CROSSED',range,triggers,barCount:usable.length};
}
class PaperRecovery {
  constructor(readCandles) { this.readCandles=readCandles; }
  async assess(position, price, now, currentCandle) {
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
    const proof=evaluateRange(position,rows,from,until);
    // Include the two directly observed prices as well; OHLC cannot establish
    // an execution order or fill price. Only a proof of *no action* can resume.
    if(proof.range) {
      proof.range.low=Math.min(proof.range.low,n(position.exitState.lastObservedPrice),price);
      proof.range.high=Math.max(proof.range.high,n(position.exitState.lastObservedPrice),price);
      const first=position.exitState.recovery?.status==='MANUAL_REVIEW_REQUIRED'?(position.exitState.recovery.firstFreshPrice??position.exitState.recovery.price):null;
      if(validPrice(first)){proof.range.low=Math.min(proof.range.low,n(first));proof.range.high=Math.max(proof.range.high,n(first));}
      proof.triggers=possibleTriggers(position,proof.range,until);proof.safe=!proof.triggers.length;
      proof.reason=proof.safe?'NO_LEVEL_CROSSED':'DOWNTIME_LEVEL_POSSIBLE';
    }
    return {...base,...proof};
  }
}
module.exports={PaperRecovery,recoveryLevels,possibleTriggers,evaluateRange};
