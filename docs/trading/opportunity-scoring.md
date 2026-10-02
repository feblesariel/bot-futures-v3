# Score de oportunidades

`score()` es determinista para la misma oportunidad. El breakdown persistido contiene `base`, régimen, setup, estructura, momentum, volumen, liquidez, volatilidad, R:R, spread, funding, correlación, ajuste histórico y `finalScore`. El ajuste histórico queda limitado a ±5 y exige muestra suficiente.

El score total se acota a 0-100. `minScore=70` por defecto es un criterio de ranking, no una probabilidad ni un óptimo validado. En producción un empate exacto de score usa R:R, liquidez, menor spread y menor abs(funding), en ese orden. La concentración se controla en PortfolioRiskEngine, no es un desempate separado. Después del score aún pueden rechazar riesgo, correlación, capital, filtros, cooldown, oportunidad stale o salud del sistema. El lifecycle persistido usa DETECTED/WATCHING/READY/EXECUTED/REJECTED/EXPIRED/INVALIDATED.

## Corrección de costos y liquidez

Liquidity (máximo 9 puntos) ya no reutiliza spread: quality = clamp((log10(max(1,quoteVolume))-6)/3*70 + min(20,log10(max(1,topBookNotional))*4) + min(10,log10(max(1,activity))*2),0,100). Puntos=quality/100*9. Spread conserva sus 7 puntos independientes: (1-min(spreadPct/0,12,1))*7. Top book es un proxy del mejor nivel, no profundidad completa.

Funding (máximo 4): signedCost=rate*(LONG:+1,SHORT:-1)*holdingHours/intervalHours; points=(1-min(max(0,signedCost)*500,1))*4. LONG con tasa positiva paga; SHORT con positiva recibe. Cobrar funding no añade puntos por encima del cap. Horizon usa Time Stop de estrategia, no una garantía de duración; intervalo usa metadata Binance fundingInfo o fallback 8h identificado. No se reescriben scores históricos.

Correlación resta hasta 4 puntos cuando abs(coeficiente)>=0,7. Correlación desconocida de la misma dirección recibe supuesto conservador, no coeficiente cero. Portfolio aplica además reducción de sizing: ranking y riesgo son mecanismos separados y auditados, no un descuento oculto duplicado. Se eliminó la antigua opción correlationScorePenalty que no controlaba esta fórmula. Detalles completos: [auditoría actual](../reference/decision-engine.md).

scoreBreakdown.componentSources identifica las calidades dinámicas Pro. Decimales reproducen la fórmula y no son precisión predictiva. Spread conserva escala 0,12% y correlación de ranking umbral 0,7; los caps configurables son controles separados.

Research agrega calibración descriptiva por buckets 70–74/75–79/80–84/85–89/90+: count, frecuencia de wins, expectancy R/neta, PF, DD de cierres y MAE/MFE. Hay sesgo por minScore/admisión y censura de posiciones abiertas; no se usa para cambiar minScore ni convertir score en probabilidad. Ranking empata por score, RR, liquidez, spread y absFunding, finalmente por símbolo/estrategia. batchSelection guarda alternativas/rango; el riesgo se actualiza después de cada fill sin rerank global. Los resultados empíricos requieren una muestra documentada.

## Score dinámico V3 Pro

Se mantienen pesos, escala0–100, minScore y ajuste Learning±5. V3 Pro calcula setupQuality, structureQuality, momentumQuality, volumeQuality y volatilitySuitability continuas: TP usa profundidad/duración/distancia EMA, recovery, HL/LH/fallback, separación/régimen, ROC/RSI/eficiencia/persistencia y pace; BO usa compresión/penetración/extensión, estabilidad de rango, cuerpo/cierre/ROC, volumen y ATR expansion; MR usa extremo RSI, distancia a media, espacio dentro de rango, volatilidad y recovery.

componentSources identifica métricas dinámicas y la oportunidad conserva breakdown, evidencia y versión. El score sigue siendo calidad interna, no probabilidad de ganar. Runner puntúa y valida RR al target tradicional de referencia, no usa8R de seguridad para fabricar calidad. La revalidación actualiza features/qualities y vuelve a puntuar antes del último plan sin mutar lifecycle del detector. dynamicScoreEnabled permite aislamiento en Research, sin activar cambios globales.

La evaluación histórica de calibración de octubre2026 no promovió parámetros: Pro conserva `minScore=70`, aporte de régimen `quality/100×14`, persistencia15s y checks de entrada/mantenimiento actuales. La calidad Pro sigue siendo una heurística de separación/eficiencia, con orden y clasificación intactos. Las sondas de minScore y mapping monotónico train-only no demostraron un edge OOS robusto; bandas de mantenimiento requieren evidencia intraminuto. Resultado: INSUFFICIENT_EVIDENCE, no una afirmación de rentabilidad. [Protocolo y evidencia](../research/backtesting.md#evidencia-de-calibración-pro-2026-10-01).

Buckets por versión añaden count, win rate, expectancy net R, PF, MFE/MAE, ganador/perdedor medios y DD de cierres. Ausencia de muestra se indica explícitamente; DD de buckets no es DD mark-to-market de una portafolio independiente.

## Lectura del score en Oportunidades

En V3 Pro, cada observación material conserva `scoreSnapshot`: inputs y features escalares copiados, pesos, ajuste Learning, correlación, desglose y hash SHA256. `SCORE_CALCULATED` / `SCORE_RECALCULATED` apuntan a ese snapshot; la revalidación identifica sus propias features y vuelve a puntuar cuando las actualiza. Nunca se atribuyen features posteriores al score anterior. La calidad de régimen conserva su precisión en evidencia JSON, aunque las columnas históricas INTEGER sigan existiendo por compatibilidad.

Un score inferior al mínimo mientras el mismo UUID continúa en `alphaPending` y dentro del TTL se registra como `SCORE_BELOW_THRESHOLD`, con estado WATCHING. Es una evaluación intermedia, no un descarte definitivo: el score puede mejorar. La UI dice «Score insuficiente · continúa en evaluación». Expiry, invalidación u otro terminal real concluyen la oportunidad una sola vez. Los inputs exactos están disponibles dentro de Información técnica, cerrada inicialmente.

Oportunidades muestra el score y las contribuciones ponderadas exactamente como quedaron persistidos, sin recalcularlos en React. El score no es probabilidad de ganar. Confidence describe acuerdo entre reglas de régimen y tampoco representa probabilidad de éxito.

El mínimo proviene del policy snapshot guardado al iniciar la evaluación final (`EVALUATION_STARTED`) o, antes de esa etapa, de `decisionHistory.policySnapshot.minScore`; un registro anterior sin snapshot muestra No disponible. El desglose está colapsado y explica régimen, setup, estructura, momentum, volumen, volatilidad, liquidez, R:R, spread, funding, correlación y ajuste histórico de Learning. Un score calculado no prueba que el pipeline haya evaluado o aprobado minScore: el checklist lo distingue.

---

[Volver al índice](../README.md)

Los snapshots nuevos excluyen series returns y arrays que no consume score(). La historia de score se muestrea a cambios ≥1 punto o 30 segundos, hasta 12 observaciones por oportunidad; la revalidación financiera final conserva su evidencia. Decisions intermedias se deduplican con firma persistida. No se purga ni reescribe historia previa.
