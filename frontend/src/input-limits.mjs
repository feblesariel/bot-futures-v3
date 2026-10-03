export function inputLimits(rule,values={},scale=1){
 if(!rule)return {};
 let min=rule.min??rule.exclusiveMinimum,max=rule.max??rule.exclusiveMaximum;
 if(rule.maxField&&Number.isFinite(Number(values[rule.maxField])))max=Math.min(max??Infinity,Number(values[rule.maxField]));
 if(rule.minField&&Number.isFinite(Number(values[rule.minField])))min=Math.max(min??-Infinity,Number(values[rule.minField]));
 const minExclusive=(rule.minFieldExclusive===true||(rule.exclusiveMinimum!=null&&rule.min==null&&!rule.integer)),maxExclusive=(rule.maxFieldExclusive===true||(rule.exclusiveMaximum!=null&&rule.max==null));
 if(rule.integer&&rule.exclusiveMinimum!=null)min=Math.floor(rule.exclusiveMinimum)+1;
 return {min:min==null?undefined:min*scale,max:max==null?undefined:max*scale,minExclusive,maxExclusive,integer:rule.integer};
}
export function limitsText(bounds,unit=''){
 const fmt=n=>new Intl.NumberFormat('es-AR',{maximumFractionDigits:10}).format(n)+(unit?' '+unit:'');
 return [bounds.min!=null?(bounds.minExclusive?'Mayor que ':'Mínimo ')+fmt(bounds.min):null,bounds.max!=null?(bounds.maxExclusive?'Menor que ':'Máximo ')+fmt(bounds.max):null].filter(Boolean).join(' · ');
}
