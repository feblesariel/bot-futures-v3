# Estrategias

## Versiones productivas

V3 Base es el baseline compatible. V3 Pro es una versión productiva del mismo StrategyEngine, seleccionable independientemente en PAPER y LIVE. No necesita promoción desde Research. La selección inicial sigue siendo V3 Base; actualizar código no activa V3 Pro. Se conserva toda tesis histórica y cada posición nueva guarda strategyEngineVersion, policySnapshot y versionSnapshot.

Ningún detector llama a Binance ni depende del entorno. PAPER y LIVE comparten señal, features, régimen, score, ranking, confirmación, revalidación, riesgo, Stop y gestión. Sólo ejecución y contabilidad usan realidades diferentes. Los umbrales son hipótesis iniciales versionadas, no parámetros optimizados ni prueba de rentabilidad.

## Baseline V3

- MEAN_REVERSION conserva LegacyRsi: RANGE, RSI 75/25, trails dinámicos, candidateId, expiry, WAITING_RESET y salida/reentrada fresca tras cooldown.
- TREND_PULLBACK admite proximidad EMA20 15m (1,1 ATR), estructura HL/LH o fallback EMA50 y recovery 5m (RSI 48/52, ROC y volumen 0,35). PullbackTrace v2 es diagnóstico; un pullback previo no es obligatorio.
- BREAKOUT usa rango 15m, compresión <=1, volumen 1,25 y proxy ATR%5m >=0,45 × ATR%1h, con extensión máxima 1,8 ATR.

No se modifican fórmulas de señales o scores históricos V3. StrategySelector deshabilita familias incompatibles y no habilita estrategias en UNCERTAIN.

## Trend Pullback V3 Pro

La secuencia obligatoria es TREND_OBSERVED → REAL_PULLBACK_OCCURRED → RECOVERY_CONFIRMED → confirmación → entrada. NEAR_EMA no alcanza. PullbackTrace conserva 48 slots 5m; un gap mayor a 5 minutos, cambio de dirección/régimen o cierre elimina evidencia anterior.

El default exige una corrección observada de al menos 0,35 ATR15m y 30 segundos entre inicio y primera recuperación. La recuperación requiere precio al lado favorable de EMA20 5m, ROC con dirección favorable y RSI LONG >=48 / SHORT <=52. Se conservan extremo previo, profundidad, duración, distancia/touch/cross EMA, estructura, recoveryEventAt, condiciones observadas y confirmationAt. Una corrección más profunda invalida la recuperación anterior. Se utiliza únicamente evidencia disponible al observar cada evento.

requireStructuralSwing=true exige Higher Low LONG / Lower High SHORT. allowEma50StructureFallback=false es el default; autorizar el fallback exige además desactivar el swing obligatorio. La razón humana distingue swing real de fallback autorizado.

## Breakout V3 Pro

Se exige ruptura vigente del rango 15m, extensión positiva dentro de maxExtensionAtr, compresión continua, volumen fiable y calidad direccional de vela. ATR temporal = ATR5m actual / media de los 20 ATR anteriores, excluyendo el actual; mínimo inicial 1,05. Defaults nuevos: bodyToRange >=0,50 y closeLocation direccional >=0,70. Una policy nueva usa maxCompression=0,85; parámetros comunes guardados explícitamente se conservan y deben revisarse al seleccionar versión.

El score diferencia compresión, penetración, extensión, cuerpo, ubicación de cierre, volumen y expansión. Una mecha sola no confirma ruptura. Stop permanece detrás del nivel roto más buffer ATR.

## Confirmación y volumen

V3 Pro conserva volumeRatioRaw y volumePaceNormalized. Pace de vela abierta = ratioRaw / elapsedFraction, fiable sólo después del mínimo configurado (default 60 s, rango 30–300 s); antes es desconocido, no una división explosiva. Vela cerrada utiliza volumen completo.

DETECTED → CONFIRMED → EXECUTABLE distingue detección, persistencia y admisión actual. PERSISTENCE requiere condiciones vigentes durante 15 segundos por defecto y reinicia al desaparecer. CANDLE_CLOSE utiliza features de la última vela 5m cerrada y vuelve a comprobar el precio actual antes de ejecutar. STRUCTURAL combina swing y persistencia para TP. No hay sleeps en StrategyEngine. MR conserva su lifecycle y extremo original mientras se confirma recovery.

## Salidas y revalidación

HARD_TARGET conserva targets tradicionales: MR2R, TP2,2R, BO2,3R. PARTIAL_RUNNER está disponible para TP/BO: parcial + BE/protección + trailing como salida principal, con Hard Stop obligatorio y target distante de seguridad configurable (default 8R). El target de seguridad no infla el score ni sustituye el RR de referencia en validación post-fill. Parciales y time stops permanecen compatibles; runner no se activa por defecto.

La revalidación stateless comprueba otra vez tesis, régimen, dirección, estructura/rango, recovery/trail, momentum, volumen, volatilidad, extensión, invalidación y RR. Devuelve REJECTED_SETUP_NO_LONGER_VALID si se perdió el setup, aunque su TTL siga vigente. No avanza el lifecycle. Consulte [score](opportunity-scoring.md), [riesgo](../reference/portfolio-risk.md) y [Research](../research/backtesting.md).

## Evidencia de lifecycle en Oportunidades

La observabilidad no cambia las reglas V3 Base / V3 Pro. Mean Reversion registra el armado RSI con candidateId, dirección, RSI inicial, trail y política; cambios de trail dinámico y señal completada guardan extremo, RSI vigente y recovery. No se persiste cada variación del RSI. El mínimo/máximo relevante queda en la evidencia de señal; no se presenta como una serie completa de ticks.

V3 Pro registra inicio, confirmación y pérdida del certificado. El reset conserva el motivo real del detector, por ejemplo pérdida del trail RSI con RSI anterior/actual y nivel requerido. La validez del candidato RSI y el TTL de Opportunity se presentan por separado.

Trend Pullback reutiliza PullbackTrace para tendencia, acercamiento EMA, corrección y recovery; la evidencia incluye estructura, momentum y volumen disponibles. Breakout conserva nivel/rango, compresión, expansión ATR, volumen y calidad de vela disponibles. Los estados se traducen sólo para presentación. Toda historia anterior incompleta muestra No disponible; no se reconstruye retrospectivamente desde el mercado actual.

---

[Volver al índice](../README.md)
