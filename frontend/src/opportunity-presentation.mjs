const labels={regime:'Tendencia alineada',setup:'Retroceso confirmado',structure:'Estructura preservada',momentum:'Recuperación del impulso',volume:'Participación suficiente',recovery:'Reversión confirmada'};
export const humanSentence=value=>{const text=String(value||'').trim().replace(/;/g,'.').replace(/\bRecovery\b/gi,'Recuperación').replace(/\bMomentum\b/gi,'impulso').replace(/\bSetup\b/gi,'señal').replace(/\bPullback\b/gi,'retroceso');return text.replace(/(^|[.!?]\s+)([a-záéíóúñ])/g,(_,prefix,c)=>prefix+c.toUpperCase());};
export function opportunityPresentation(detail){
 const checks=new Map((detail.checklist||[]).map(x=>[x.key,x]));
 const keys=detail.strategy==='TREND_PULLBACK'?['regime','setup','structure','momentum','volume']:detail.strategy==='BREAKOUT'?['regime','setup','recovery','momentum','volume']:['regime','setup','recovery','volume'];
 const names={...labels,...(detail.strategy==='BREAKOUT'?{setup:'Rango comprimido',recovery:'Ruptura vigente'}:detail.strategy==='MEAN_REVERSION'?{regime:'Contexto lateral',setup:'Extremo observado'}:{})};
 const signal=keys.filter(key=>checks.has(key)).map(key=>({...checks.get(key),label:names[key]}));
 const confirmed=checks.get('confirmation')?.state==='PASS',setup=checks.get('setup')?.state==='PASS';
 const descriptions={TREND_PULLBACK:'Se observó un retroceso dentro de la tendencia, como posible continuación.',BREAKOUT:'Se observó una ruptura de un rango comprimido a favor de la tendencia.',MEAN_REVERSION:'Se observó una reversión desde un extremo dentro de un contexto lateral.'};
 let summary=setup?descriptions[detail.strategy]||'Se detectó una tesis de operación.': 'No hay evidencia suficiente para resumir el setup de esta tesis.';
 if(detail.strategy==='TREND_PULLBACK'&&setup&&checks.get('momentum')?.state==='PASS'&&checks.get('structure')?.state==='PASS')summary='Se observó un retroceso dentro de la tendencia y el precio recuperó impulso sin invalidar la estructura.';
 const milestones={OPPORTUNITY_CREATED:'Detectada',CONFIRMATION_CONFIRMED:'Confirmada',SCORE_APPROVED:'Calidad aprobada',RISK_APPROVED:'Riesgo aprobado',OPPORTUNITY_EXECUTED:'Entrada ejecutada',OPPORTUNITY_REJECTED:'Rechazada',OPPORTUNITY_INVALIDATED:'Invalidada',OPPORTUNITY_EXPIRED:'Vencida'};
 const latest=new Map();for(const event of detail.timeline||[])if(milestones[event.type]&&(event.type!=='OPPORTUNITY_CREATED'||!latest.has(event.type)))latest.set(event.type,event);
 const timeline=[...latest.values()].sort((a,b)=>new Date(a.at)-new Date(b.at)).map(e=>({...e,title:milestones[e.type]}));
 return {summary:confirmed&&setup?summary.replace('Se observó','Se confirmó'):summary,signal,timeline,reason:detail.active||detail.status==='EXECUTED'?null:humanSentence(detail.reasonItems?.[0]||detail.conclusion||detail.humanReason)};
}
