// JSON lifecycle/confirmation timestamps retain milliseconds; MySQL DATETIME(0)
// columns are reporting/index fields, never a replacement confirmation identity.
const {isActiveOpportunity}=require('./opportunity-lifecycle');
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const millis=value=>value instanceof Date?value.getTime():typeof value==='number'?value:
  typeof value==='string'&&value.trim()?Date.parse(value):NaN;
const authoritative=e=>e.authoritative!==false&&e.authoritative!==0&&e.evidence?.authoritative!==false&&e.evidence?.authoritative!==0&&e.type!=='POST_TERMINAL_EVIDENCE';
const terminalTypes=new Set(['OPPORTUNITY_REJECTED','OPPORTUNITY_INVALIDATED','OPPORTUNITY_EXPIRED','OPPORTUNITY_EXECUTED']);
function confirmationStart(op){
 const start=op.confirmation?.conditionValidSince;
 return Number.isFinite(start)?start:millis(op.timestamp);
}
function detectedTime(record){
 const h=record.decisionHistory||{},instance=h.activeInstance;
 const own=(h.lifecycle||[]).filter(e=>(!instance||e.instance===instance)&&authoritative(e));
 const created=own.find(e=>e.type==='OPPORTUNITY_CREATED')||own.find(e=>e.type==='CONFIRMATION_STARTED');
 const start=record.features?.signalConfirmation?.conditionValidSince;
 return Number.isFinite(millis(created?.at))?millis(created.at):Number.isFinite(start)?start:millis(record.detectedAt);
}
function lifecycleEvents(row,input,{includeDiagnostics=false}={}){
 const h=row.decisionHistory||{},owner=row.activeInstance||h.activeInstance,instance=owner==='null'?null:owner;
 const events=input.map((event,index)=>({event,order:Number.isFinite(event.ordinal)?event.ordinal:index+1}))
  .sort((a,b)=>a.order-b.order).filter(({event:e})=>!instance||e.instance===instance);
 const terminal=parse(row.terminalEvidence)||h.terminal||{};
 const closing=events.find(({event:e})=>authoritative(e)&&terminalTypes.has(e.type)&&(!terminal.code||e.code===terminal.code||e.type==='OPPORTUNITY_'+terminal.code));
 // Never enlarge a coarse legacy boundary by a second. Exact persisted JSON
 // or its terminal event wins; otherwise preserve the conservative scalar bound.
 const end=isActiveOpportunity(row)?NaN:[terminal.at,closing?.event.at,row.finalizedAt].map(millis).find(Number.isFinite);
 const boundary=events.find(({event:e})=>authoritative(e)&&terminalTypes.has(e.type)&&millis(e.at)===end);
 const seen=new Set();
 return events.filter(({event:e,order})=>{
  const at=millis(e.at);
  if(!includeDiagnostics&&!authoritative(e))return false;
  if(Number.isFinite(end)&&(!Number.isFinite(at)||at>end||at===end&&boundary&&order>boundary.order))return false;
  if(e.key){const key=String(e.instance||'')+':'+e.key;if(seen.has(key))return false;seen.add(key);}
  return true;
 }).map(({event})=>event);
}
module.exports={millis,confirmationStart,detectedTime,lifecycleEvents};
