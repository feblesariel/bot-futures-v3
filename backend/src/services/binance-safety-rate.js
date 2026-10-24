// Exchange restrictions apply to safety too. The longer local entry pause does
// not: after Retry-After a defensive request may run while entries stay paused.
const defensive=new Set(['READ','SL','TP','CLOSE','CANCEL_PROTECTION']);
function restriction(error,now=Date.now()){
 const status=Number(error.response?.status||error.status),code=Number(error.code);
 if(![429,418,403].includes(status)&&![-1003,-1015].includes(code))return null;
 const header=error.response?.headers?.get?.('retry-after')??error.response?.headers?.['retry-after'];
 const seconds=header==null?NaN:Number(header),parsed=Number.isFinite(seconds)?now+Math.max(0,seconds)*1000:Date.parse(header);
 const banned=Number(String(error.message||'').match(/\bbanned until (\d{13})\b/i)?.[1]||0);
 return {until:Math.max(banned,Number.isFinite(parsed)?parsed:now+([418,403].includes(status)?900000:60000)),
  scope:code===-1015&&status!==418&&status!==403?'ORDERS':'ALL',status,code:Number.isFinite(code)?code:null};
}
function check(service,purpose,isDefensive=false){
 const now=Date.now(),limits=service.safetyRestrictions||[];
 const blocking=limits.filter(r=>r.until>now&&(r.scope==='ALL'||!['READ','CANCEL_PROTECTION'].includes(purpose))).sort((a,b)=>b.until-a.until)[0];
 if(blocking)throw Object.assign(Error('Binance impide temporalmente esta acción; requiere recuperación o intervención independiente.'),
  {code:'BINANCE_RATE_LIMIT',status:503,postNotSent:true,retryAt:blocking.until,remoteRestriction:{...blocking}});
 if(!isDefensive&&service.cooldownUntil>now)throw Object.assign(Error('Nuevas entradas en pausa interna por rate limit.'),
  {code:'BINANCE_RATE_LIMIT',status:503,postNotSent:true,retryAt:service.cooldownUntil});
}
function remember(service,value){
 if(!value||!Number.isFinite(value.until)||!['ALL','ORDERS'].includes(value.scope))return;
 service.safetyRestrictions=[...(service.safetyRestrictions||[]).filter(r=>r.until>Date.now()),{...value}].slice(-8);
}
module.exports={defensive,restriction,check,remember};
