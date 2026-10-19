class StrategySelector{
  select({regime,features,policy}){
    const result=[],p=policy.strategyPolicies||{};const add=(strategy,eligible,direction,reason,quality=0)=>result.push({strategy,eligible,direction,reason,quality});
    if(!regime||regime.name==='UNCERTAIN'&&!regime.rangeContext?.valid){for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])add(strategy,false,null,'Régimen incierto: no se habilitan estrategias.');return result;}
    const high=regime.volatility==='HIGH_VOLATILITY',direction=regime.name==='TREND_UP'?'LONG':regime.name==='TREND_DOWN'?'SHORT':null;
    const context=direction&&features?require('./regime').directionalContext(features,policy,direction,regime.frozenBreakout):null,compatible=Boolean(direction&&(!context||context.valid));
    const range=require('./scalping').meanReversionEligible(regime);
    add('MEAN_REVERSION',Boolean(p.MEAN_REVERSION?.enabled&&range),null,high?'HIGH_VOLATILITY: Mean Reversion bloqueada.':range?'Rango verificado compatible con reversión; requiere agotamiento y trigger.':'Deshabilitada sin rango verificado o ante expansión peligrosa.',regime.rangeContext?.valid?regime.rangeContext.quality:range?regime.confidence:0);
    add('TREND_PULLBACK',Boolean(p.TREND_PULLBACK?.enabled&&compatible),direction,!compatible?(context?.code||'Requiere contexto direccional válido.'):'Dirección local válida; requiere impulso, corrección y estructura.',direction?regime.confidence:0);
    add('BREAKOUT',Boolean(p.BREAKOUT?.enabled&&compatible),direction,!compatible?(context?.code||'Sin dirección principal para validar la ruptura.'):'Puede vigilar ruptura a favor de la tendencia.',direction?regime.confidence:0);
    return result;
  }
}
module.exports=StrategySelector;
