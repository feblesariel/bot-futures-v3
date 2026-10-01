# Riesgo de portafolio

Política hard: capital asignado, riesgo máximo/trade, riesgo total, riesgo LONG/SHORT, concentración por estrategia/símbolo/correlación, pérdida diaria/semanal, drawdown, leverage y posiciones máximas. El sizing define stop antes que cantidad: `riskUSD = riskBasis × risk%`, `notional = riskUSD / distanciaStop`; luego cuantiza por filtros Binance y recalcula riesgo. Leverage es el entero mínimo que cabe en margen/bracket, con buffer de liquidación respecto del stop. ISOLATED es el modo LIVE autónomo permitido.

Calidad, volatilidad, correlación, liquidez y drawdown reducen el riesgo solicitado. Learning suficiente puede modular sizing0,8–1,05, pero los caps per-trade/símbolo y demás hard limits siguen limitando el autorizado. La correlación Pearson usa hasta60 retornos rolling1h alineados por timestamps compartidos y mínimo20. Sample insuficiente devuelve null/INSUFFICIENT_DATA; se asume alta únicamente para riesgo de la misma dirección, sin mostrar0 ficticio. El fill se revalida contra todos los hard limits. Límites diarios/semanales y drawdown bloquean **nuevas entradas**, no el manejo de posiciones. Estados operativos actuales: NORMAL, REDUCED_RISK y RISK_LOCKED; el motivo se devuelve explícitamente.

Una posición LIVE externa se muestra sólo en LIVE y en lectura. No forma parte de `openRisk`, LONG/SHORT, notional, concentración por estrategia ni número de posiciones **propios V3**. Se devuelve separadamente en `externalExposure`. Una externa en el contrato propuesto bloquea esa entrada (`EXTERNAL_POSITION_CONFLICT`); las demás se evalúan sobre límites de cuenta basados en patrimonio Binance, dirección/correlación y availableBalance. Protección incompleta/estado sin reconciliar **de posiciones propias** bloquea preflight. Las externas sin protección se estiman conservadoramente, no se bloquean sólo por existir. No se inventa 1R para una posición externa. Fórmulas, fuentes y motivos: [LIVE](../operations/live-mode.md#patrimonio-disponible-y-riesgo-externo). PAPER permanece independiente y utilizable. Nunca se usa martingale, averaging down ni aumento de leverage para recuperar pérdidas.

## Riesgo significativo y trazabilidad

`allocation.sizing` conserva riskBasis, maxRiskPerTradePct, riskBeforeMultipliersUsd, todos los multiplicadores, requestedRiskUsd/Pct, presupuestos propios total/dirección/estrategia/símbolo/correlación/per-trade y, si corresponden, presupuestos de cuenta externa; capital libre y capacidad de margen; stopFraction; requestedNotional; authorizedRiskUsd; effectiveRiskPct; effectiveRiskFraction; authorizedNotional; quantity; leverage; margin; bindingConstraint(s) y reducción por cuantización/costos. JSON existente en Decision/Opportunity/Position: no requiere nuevas columnas ni backfill.

`minimumEffectiveRiskFraction=0.50`, configurable en `(0,1]`, exige `authorizedRiskUsd/requestedRiskUsd >= policy`. Requested ya incorpora calidad, volatilidad, correlación, drawdown, Learning y liquidez: el guard evalúa la reducción **adicional** por caps, capital y step. Una oportunidad con presupuesto cero recibe la categoría del cap agotado; una con presupuesto positivo insignificante recibe `REJECTED_INSUFFICIENT_MEANINGFUL_RISK` y `riskLockReason=INSUFFICIENT_MEANINGFUL_RISK`, nunca capital insuficiente ficticio.

0,50 expresa un límite operativo simple: admitir una señal sólo si el portfolio concede al menos la mitad de su riesgo intencional. No se dedujo de ganadores/perdedores, no es umbral de rentabilidad ni estima probabilidad. Los defaults per-trade0,5%, total1,5%, dirección1,1%, estrategia/correlación0,9% pueden dejar remanentes; la policy evita consumir un slot por esos residuos. En 10.000, requested50 y remanente0,4506 se rechaza (0,9012%), aunque un stop2% produjera nocional22,53. Es aritmética ilustrativa, no reconstrucción de la operación observada ni prueba ejecutada.

No se impone mínimo de dólares, margen, nocional/base o riesgo/base: sin un costo fijo o edge neto estimable no hay fundamento para otro suelo universal. Un nocional22 puede ser legítimo si la señal solicitó poco riesgo y el stop es amplio; el guard garantiza rechazo de **residuos relativos**, no prohíbe todo importe22.

PAPER resuelve además el límite de cantidad que admite el fill adverso/comisión conocidos del modelo (`preparePaperPlan`), cuantiza hacia abajo y elige el menor leverage suficiente. No relaja límites post-fill. Registra estimatedEntryCost, estimatedPostFillBudgetByConstraint, estimatedEquityDebit y estimatedPostFillRiskUsd separados del riesgo autorizado a referencia. El fill real/simulado guarda actualRisk y base neta en `postFillRisk`; se verifica otra vez fracción mínima, RR/lado de target, distancia SL y todos los caps.

Los tres controles de correlación son intencionales: score prioriza alternativas; multiplier0,65 modula riesgo solicitado; correlated cap limita concentración agregada. La penalización de ranking conserva umbral fijo0,7; multiplier/cap usan correlationThreshold configurable. Unknown del mismo lado conserva supuesto1 sólo para controles, con coeficiente null, status, sample, timestamps, positionId e inclusión en presupuesto persistidos. No son tres estimaciones independientes de riesgo ni un modelo VaR.

`maxOpenPositions` es entero y cuenta PENDING/OPEN/CLOSING/RECONCILING propios. `decide` adquiere guard antes de await; ExecutionService comprueba cupos persistidos dentro de su exclusión. El lease MySQL existente impide múltiples procesos propietarios de la misma DB. Las comprobaciones aisladas y operativas tienen distinto alcance: [Mantenimiento](../operations/repository-maintenance.md).

## Riesgo observable por posición

`initialRiskUsd` conserva el riesgo confirmado al abrir. `plannedRiskUsd` representa riesgo abierto al stop vigente y cantidad restante; no se sobrescribe la base inicial. La proyección informa reducción por parcial, mejora de stop o ambos. Margen liberado, PnL realizado, flotante y riesgo reducido son magnitudes separadas. Riesgo cero al stop no elimina slippage, gaps, comisiones o funding futuros.

## Invariantes V3 Pro

V3 Pro modifica calidad de señales, no hard limits. Se conservan risk per trade, total, direccional, estrategia, símbolo, correlación, pérdidas diaria/semanal, DD, leverage, max positions, minimumEffectiveRiskFraction, liquidation safety y post-fill. Score/estructura nuevos pueden reducir o cambiar el riesgo solicitado dentro de los mismos techos; no crean exposición autorizada adicional.

Runner mantiene SL obligatorio. El TP distante de seguridad no mejora artificialmente RR: PortfolioRisk usa referenceTarget/scoreExpectedRR V3 Pro para validar el target tradicional también después del fill. BTC beta, factor de mercado, retorno y correlación residual son diagnósticos de returns alineados por timestamp; con evidencia insuficiente devuelven desconocido y riskBudgetEffect=NONE. No modifican sizing ni los caps existentes.

---

## Auditoría de presets canónicos

CURRENT y FINAL se mantienen iguales: no se encontró una justificación para cambiar estos límites ni se usó evidencia de operaciones recientes para ajustarlos. Los porcentajes son topes sobre las bases del motor; no predicen rendimiento.

| Campo | Conservador CURRENT → FINAL | Moderado CURRENT → FINAL | Agresivo CURRENT → FINAL |
| --- | --- | --- | --- |
| Riesgo por operación (%) | 0,25 → 0,25 | 0,50 → 0,50 | 1,00 → 1,00 |
| Riesgo abierto total (%) | 0,75 → 0,75 | 1,50 → 1,50 | 3,00 → 3,00 |
| Dirección (%) | 0,50 → 0,50 | 1,10 → 1,10 | 2,20 → 2,20 |
| Estrategia (%) | 0,50 → 0,50 | 0,90 → 0,90 | 1,80 → 1,80 |
| Correlación (%) | 0,50 → 0,50 | 0,90 → 0,90 | 1,80 → 1,80 |
| Símbolo (%) | 0,25 → 0,25 | 0,50 → 0,50 | 1,00 → 1,00 |
| Pérdida diaria (%) | 1,00 → 1,00 | 2,00 → 2,00 | 3,00 → 3,00 |
| Pérdida semanal (%) | 2,00 → 2,00 | 4,00 → 4,00 | 6,00 → 6,00 |
| Drawdown (%) | 5,00 → 5,00 | 8,00 → 8,00 | 12,00 → 12,00 |
| Posiciones | 2 → 2 | 3 → 3 | 4 → 4 |
| Leverage | 2 → 2 | 3 → 3 | 5 → 5 |

Son los 11 campos controlados por cada preset. minimumEffectiveRiskFraction (factory 0,50), correlationThreshold (factory 0,70) y liquidationSafetyMultiple (factory 1,50) conservan sus valores al seleccionar perfil. Scanner y estrategias también quedan fuera.

Los caps por dirección, estrategia y correlación son menores que el total; el cap por símbolo coincide con el techo por operación. Conservador permite como máximo 0,50% inicial con dos posiciones al techo, aunque su cap agregado es 0,75%: ese margen no obliga a utilizarlo. Moderado puede llegar a 1,50%; Agresivo tiene cuatro slots pero el cap total limita a 3% y la concentración puede reducirlo antes. Pérdida semanal supera diaria y drawdown supera semanal en los tres perfiles. Estos frenos se complementan; el cierre al stop puede exceder lo planificado por gaps/slippage.

Leverage reduce el margen necesario y no amplía el risk budget. La asignación sigue calculada a partir del stop y los caps. No se introducen martingale, averaging down ni revenge sizing. La consulta de BacktestRun encontró cero ejecuciones COMPLETED: no hay evidencia OOS disponible para comparar los tres presets ni justificar optimalidad: conservar valores evita tuning arbitrario, y no representa una validación empírica de PnL.

[Volver al índice](../README.md)
