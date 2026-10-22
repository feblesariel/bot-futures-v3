// Fixed labels, 60 minute buckets and lifetime totals. No timers, SQL or events.
// Evaluations/attempts are counts of calls, not independent opportunities.
const FILTERS=['RANGE_BREAK','COMPRESSION','VOLUME','EXPANSION','EXTENSION'];
const STAGES=['CONFIRMED','REUSED','DETECTION_INVALIDATED','REVALIDATION_APPROVED','REVALIDATION_REJECTED','SCORE_APPROVED','RISK_APPROVED','EXECUTION_APPROVED','ECONOMICS_APPROVED','EXECUTED','EXPIRED','INVALIDATED','TTL_REJECTED','SCORE_REJECTED','RISK_BLOCKED','EXECUTION_REJECTED','ECONOMICS_REJECTED','OTHER_REJECTED'];
class BreakoutObservation {
  constructor(){this.total={};this.minutes=new Map();this.startedAt=null;this.latestMinute=-Infinity;}
  count(label,now=Date.now()){
    if(!Number.isFinite(now))return;
    this.startedAt??=now;
    const slot=Math.floor(now/60000)*60000;
    // Clock regressions must not retain unbounded or out-of-window buckets.
    if(slot>this.latestMinute){
      this.latestMinute=slot;
      for(const key of this.minutes.keys())if(key<=slot-60*60000)this.minutes.delete(key);
    }
    this.total[label]=(this.total[label]||0)+1;
    if(slot<=this.latestMinute-60*60000)return;
    if(!this.minutes.has(slot))this.minutes.set(slot,{});
    const row=this.minutes.get(slot);row[label]=(row[label]||0)+1;
  }
  selection(regime,eligible,now){
    const name=['TREND_UP','TREND_DOWN','RANGE','UNCERTAIN'].includes(regime)?regime:'UNKNOWN';
    this.count('evaluations',now);this.count('regime.'+name,now);this.count(eligible?'eligible':'ineligible',now);
  }
  filters(checks,now){
    this.count('detectorCalls',now);
    for(const key of FILTERS)this.count('filter.'+key+'.'+(checks[key]?'PASS':'FAIL'),now);
    const first=FILTERS.find(key=>!checks[key]);
    this.count(first?'firstFailure.'+first:'allFiltersPassed',now);
  }
  stage(stage,now){if(STAGES.includes(stage))this.count('stage.'+stage,now);}
  rejection(status,now){
    const stage=status==='RISK_LOCKED'?'RISK_BLOCKED':status==='REJECTED_LOW_SCORE'?'SCORE_REJECTED':
      status==='EXPIRED'?'TTL_REJECTED':['INVALIDATED','REJECTED_SETUP_NO_LONGER_VALID'].includes(status)?'REVALIDATION_REJECTED':
      /ECONOMIC|NET_RISK|LOW_RR/.test(status)?'ECONOMICS_REJECTED':
      /EXECUTION|ENTRY_ADMISSION|LIQUIDITY/.test(status)?'EXECUTION_REJECTED':'OTHER_REJECTED';
    this.stage(stage,now);
  }
  snapshot(now=Date.now()){
    const minutes=[...this.minutes].filter(([at])=>at>now-60*60000&&at<=now).sort((a,b)=>a[0]-b[0]);
    return {scope:'PROCESS_LIFETIME_AND_LAST_60_MINUTES',reset:'PROCESS_RESTART',
      counting:'EVALUATION_AND_ADMISSION_ATTEMPTS_NOT_UNIQUE_OPPORTUNITIES',
      startedAt:this.startedAt==null?null:new Date(this.startedAt).toISOString(),
      total:{...this.total},minutes:minutes.map(([at,counts])=>({from:new Date(at).toISOString(),until:new Date(at+60000).toISOString(),counts:{...counts}}))};
  }
}
const breakoutObservation=new BreakoutObservation();
module.exports={BreakoutObservation,breakoutObservation};
