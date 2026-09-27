class StrategySelector{
  select({regime,policy}){
    const result=[],p=policy.strategyPolicies||{};const add=(strategy,eligible,direction,reason,quality=0)=>result.push({strategy,eligible,direction,reason,quality});
    if(!regime||regime.name==='UNCERTAIN'){for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])add(strategy,false,null,'Régimen incierto: no se habilitan estrategias.');return result;}
    const high=regime.volatility==='HIGH_VOLATILITY',direction=regime.name==='TREND_UP'?'LONG':regime.name==='TREND_DOWN'?'SHORT':null,weak=regime.confidence<58;
    add('MEAN_REVERSION',Boolean(p.MEAN_REVERSION?.enabled&&(regime.name==='RANGE'||(weak&&p.MEAN_REVERSION?.weakTrendAllowed))),null,regime.name==='RANGE'?'Rango compatible con reversión a la media.':'Deshabilitada para evitar operar contra una tendencia direccional.',regime.name==='RANGE'?regime.confidence:0);
    add('TREND_PULLBACK',Boolean(p.TREND_PULLBACK?.enabled&&direction&&!high),direction,!direction?'Requiere tendencia 1h/4h alineada.':high?'Volatilidad extrema: se bloquea una nueva entrada.':'Tendencia alineada; se busca corrección y recuperación.',direction?regime.confidence:0);
    add('BREAKOUT',Boolean(p.BREAKOUT?.enabled&&direction&&!high),direction,!direction?'Sin dirección principal para validar la ruptura.':high?'Volatilidad extrema: riesgo de perseguir el movimiento.':'Puede vigilar ruptura a favor de la tendencia.',direction?regime.confidence:0);
    return result;
  }
}
module.exports=StrategySelector;
