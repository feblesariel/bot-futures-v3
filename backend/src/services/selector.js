class StrategySelector{
  select({regime,features,policy}){
    const result=[],p=policy.strategyPolicies||{};const add=(strategy,eligible,direction,reason,quality=0)=>result.push({strategy,eligible,direction,reason,quality});
    if(!regime||regime.name==='UNCERTAIN'){for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])add(strategy,false,null,'Régimen incierto: no se habilitan estrategias.');return result;}
    const high=regime.volatility==='HIGH_VOLATILITY',direction=regime.name==='TREND_UP'?'LONG':regime.name==='TREND_DOWN'?'SHORT':null;
    const context=direction&&features?require('./regime').directionalContext(features,policy,direction):null,compatible=Boolean(direction&&(!context||context.valid));
    add('MEAN_REVERSION',Boolean(p.MEAN_REVERSION?.enabled&&regime.name==='RANGE'&&!high),null,high?'HIGH_VOLATILITY: Mean Reversion bloqueada.':regime.name==='RANGE'?'Rango compatible con reversión a la media.':'Deshabilitada para evitar operar contra una tendencia direccional.',regime.name==='RANGE'?regime.confidence:0);
    add('TREND_PULLBACK',Boolean(p.TREND_PULLBACK?.enabled&&compatible),direction,!compatible?(context?.code||'Requiere contexto direccional válido.'):(require('./scalping').enabled(policy)?'Dirección local válida; requiere impulso, corrección y estructura.':'Dirección 1h válida; se busca corrección y recuperación.'),direction?regime.confidence:0);
    add('BREAKOUT',Boolean(p.BREAKOUT?.enabled&&compatible),direction,!compatible?(context?.code||'Sin dirección principal para validar la ruptura.'):'Puede vigilar ruptura a favor de la tendencia.',direction?regime.confidence:0);
    return result;
  }
}
module.exports=StrategySelector;
