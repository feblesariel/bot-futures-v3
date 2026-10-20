class StrategySelector{
  select({regime,features,policy}){
    const result=[],p=policy.strategyPolicies||{};const add=(strategy,eligible,direction,reason,quality=0)=>result.push({strategy,eligible,direction,reason,quality});
    if(!regime){for(const strategy of ['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'])add(strategy,false,null,'Sin contexto 5m.');return result;}
    const direction=features?require('./intraday-setup').historicalDirection(features):regime.pullbackContext?.direction;
    const range=Boolean(regime.rangeContext?.valid),consolidation=Boolean(regime.consolidationContext?.valid);
    add('MEAN_REVERSION',Boolean(p.MEAN_REVERSION?.enabled&&range),null,range?'Rango local 5m corroborado.':'Sin rango local seguro para revertir.',range?regime.rangeContext.quality:0);
    add('TREND_PULLBACK',Boolean(p.TREND_PULLBACK?.enabled&&direction),direction,!direction?'Requiere tendencia 1h/4h alineada.':'Pullback histórico 15m con recuperación 5m.',direction?regime.confidence:0);
    // Direction comes from the actual broken edge, including a breakout from
    // RANGE/UNCERTAIN. Do not require the EMA trend to change first.
    add('BREAKOUT',Boolean(p.BREAKOUT?.enabled&&consolidation),null,consolidation?'Vigila ambos bordes del rango 5m.':'Falta estructura cerrada 5m.',consolidation?regime.consolidationContext.quality:0);
    return result;
  }
}
module.exports=StrategySelector;
