// Pure projection of existing evidence. Missing stages stay null, never zero.
const ms=x=>x==null?null:typeof x==='number'?x:Number.isFinite(Date.parse(x))?Date.parse(x):null;
function timeline(position,opportunity,events=[]){
  const op=position.thesis?.opportunity||{},micro=op.microEntry||{},life=opportunity?.decisionHistory?.lifecycle||[];
  const first=type=>life.find(e=>e.type===type)?.at;
  const clientOrderId=position.thesis?.executionState?.clientOrderId;
  const audit=clientOrderId?events.find(e=>e.type==='BINANCE_REQUEST_AUDIT'&&e.metadata?.clientOrderId===clientOrderId&&e.metadata?.timing):null;
  const protect=events.filter(e=>e.type==='LIVE_PROTECTION_CONFIRMED'&&Number(e.metadata?.positionId)===Number(position.id));
  const stages={detected:ms(op.timestamp||opportunity?.detectedAt),armed:ms(first('CONFIRMATION_STARTED')),recovery:ms(op.setupTrace?.recoveryEventAt||op.breakoutEvidence?.at||op.meanReversionEvidence?.at),
    certificate:ms(micro.candle?.closeTime),trigger:ms(micro.triggerCrossAt),selection:ms(op.batchSelection?.comparedAt),admission:ms(position.thesis?.finalAdmission?.at),
    post:ms(audit?.metadata.timing.postSentAt),ack:ms(audit?.metadata.timing.ackAt),fill:ms(position.thesis?.entryFilledAt),
    stopConfirmed:ms(protect.find(e=>/SL confirmado/.test(e.message))?.createdAt),targetConfirmed:ms(protect.find(e=>/SL\/TP confirmado/.test(e.message))?.createdAt)};
  const pairs={marketRecovery:['detected','recovery'],marketCertificate:['recovery','certificate'],marketTrigger:['certificate','trigger'],processSelection:['trigger','selection'],processAdmission:['selection','admission'],dispatch:['admission','post'],restAck:['post','ack'],exchangeFill:['post','fill'],stopProtection:['fill','stopConfirmed'],targetProtection:['fill','targetConfirmed']};
  const durations=Object.fromEntries(Object.entries(pairs).map(([k,[a,b]])=>[k,stages[a]!=null&&stages[b]!=null&&stages[b]>=stages[a]?stages[b]-stages[a]:null]));
  return {positionId:position.id,stages,durations,units:'ms',clock:'LOCAL_AND_EXCHANGE_NOT_ATOMIC',fillTimeSource:position.thesis?.entryFilledAtSource??'NOT_RECORDED',databaseLatency:'NOT_SEPARATELY_MEASURED'};
}
function summarize(rows){const keys=[...new Set(rows.flatMap(x=>Object.keys(x.durations)))];return Object.fromEntries(keys.map(k=>{const a=rows.map(r=>r.durations[k]).filter(Number.isFinite).sort((x,y)=>x-y),percentile=p=>a.length?a[Math.max(0,Math.ceil(p*a.length)-1)]:null;return[k,{n:a.length,missing:rows.length-a.length,coverage:rows.length?a.length/rows.length:0,p50:percentile(.5),p95:percentile(.95),max:a.at(-1)??null}];}));}
module.exports={timeline,summarize};
