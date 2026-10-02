# Learning y versiones

Learning usa exclusivamente operaciones propias de estrategias productivas, cerradas con resultado neto conocido. Excluye tests técnicos/importadas y LIVE con fills o comisiones pendientes. Los datasets se separan por environment, settlementAsset y strategyEngineVersion; PAPER además usa paperGeneration. Un registro histórico sin versión se interpreta como V3. La separación de versión se filtra en SQL antes del límite learningWindowTrades, sin reescribir filas anteriores.

## Grupos y métodos compatibles de V3 Pro

Se mantienen grupos por estrategia, régimen, símbolo, dirección, volatilidad y score; decaimiento por learningHalfLifeDays, minimumSampleSize, fórmula histórica de ajuste de score ±5 y multiplicador limitado. count es bruto, weightSum es suma de pesos y ESS=(sum(w))²/sum(w²) es Kish. effectiveSample conserva su significado antiguo de suma de pesos. Los grupos anidados no son muestras independientes ni se suman para inflar sample.

## V3 Pro confidence-aware

Cada grupo incorpora clusterCount e intervalo de confianza 95% de expectancy R ponderada. El bootstrap determinista remuestrea bloques symbol-day UTC, con 1.000 réplicas y semilla fija. Fechas de outcomes y asOf gobiernan el decaimiento; datos desconocidos no se inventan como R=0. Cluster count o ESS no demuestran independencia entre símbolos que comparten un shock de mercado.

El ajuste elige el grupo elegible más específico, exige minimumSampleSize, al menos 10 clusters y ESS20. Si el intervalo incluye cero o falta evidencia, ajuste=0 y multiplier=1. Evidencia robusta positiva/negativa permite ajuste limitado a ±5; multiplier conserva 0,80–1,05 y nunca relaja hard caps. learningConfidenceAware=false conserva el método compatible de investigación mediante policy explícita dentro de Pro; no habilita otro motor.

PAPER y LIVE usan exactamente estas reglas con sus respectivos outcomes/costos. Una señal no cambia por un switch de entorno; un historial realizado diferente sí puede producir un ajuste distinto. Research V3 Pro alimenta Learning cronológicamente con cierres previos de la simulación y reloj histórico, sin incluir trades futuros. V3 Research conserva scoring base compatible.

## Evidencia y presentación

El indicador del Centro de mando sigue mostrando estado y muestra del contexto Futures Pro. Research muestra count, weightSum, ESS, clusters, expectancy ponderada e intervalo; los buckets descriptivos incluyen 70–74, 75–79, 80–84, 85–89 y90+. Los datos Legacy V3 Base no alimentan ajustes Pro; los totales financieros sí suman el dinero real del contexto y exponen análisis separado por versión.

Champion/Challenger/Shadow se conservan para investigación. Una promoción requiere configuración exacta y walk-forward OOS suficiente, motor detenido y acción humana existente; no hay auto-promote. Futures ejecuta exclusivamente V3 Pro. Shadow ejecuta su detector independiente y no envía órdenes; sus salidas hard SL/TP no sustituyen validación de runner.

No hay LLM, entrenamiento generativo, autoedición ni aumento de caps. Un bootstrap no demuestra edge: validar en PAPER prolongado y OOS/cost stress. [Backtesting](backtesting.md) y [mantenimiento](../operations/repository-maintenance.md).

---

[Volver al índice](../README.md)
