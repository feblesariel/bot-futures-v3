# Motor autónomo

Cada ciclo descubre el universo, escanea `topN`, actualiza régimen y espera setups. Las actualizaciones WS actualizan el cierre abierto 5m y generan oportunidades. El motor agrupa candidatos durante tres segundos, vuelve a validar frescura/régimen/estructura/spread/funding y ordena por score, R:R, liquidez, spread y funding. Así no ejecuta el primer tick recibido si existe una alternativa mejor dentro del batch.

Orden de decisión: mercado elegible → régimen compatible → setup → score → cooldown por contrato → riesgo/correlación/capital → ejecución. `NO TRADE` es correcto cuando ninguna oportunidad cumple. Cada entrada o descarte relevante queda en `Decision` con razones, score, features y propuesta. Las oportunidades vencen a los cinco minutos.

STOP/PAUSE deshabilitan entradas; las posiciones PAPER existentes mantienen mercado y evaluación de TP/SL. Después de reiniciar, se recuperan desde MySQL y se vuelve a suscribir cada contrato. Si el WS queda stale, no hay entradas ni fills PAPER: el watchdog reconstruye candles REST, reconecta y vuelve automáticamente de DEGRADED a RUNNING sólo con datos actuales, DB operativa y reconciliación segura.

El riesgo se valida antes de cuantizar, después de filtros/step size y después del fill. La última validación repite riesgo por trade/total/dirección/estrategia/correlación, capital, margen, nocional, leverage, posiciones, filtros y seguridad de liquidación. Una infracción termina como `REJECTED_POST_FILL_RISK` sin posición PAPER.

Una oportunidad de prueba PAPER de la UI pasa por `AutonomousEngine.decide`, `PortfolioRiskEngine` y `ExecutionService`; omite sólo el detector de estrategia y la espera de reentrada de pruebas. Nunca toca endpoints de trading reales.

decisionBusy se adquiere antes del primer await. Updates intrabar de la misma tesis se agrupan conservando el último; cada batch archiva ranking/alternativas/tiebreaks en batchSelection. Se revalida frescura, régimen y selector justo antes de planificar cada candidato. Cambios de referencia/RR se conservan separados del precio original de señal; no se vuelve a correr todo el detector con estado ni se reordena globalmente el batch.

Cada plan guarda sizing completo y constraint; remanente positivo demasiado pequeño es REJECTED_INSUFFICIENT_MEANINGFUL_RISK. PAPER reserva el costo de entrada estimado antes de abrir y vuelve a validar después. ExecutionService comprueba cupos persistidos dentro de su exclusión y contabiliza RECONCILING; clearContext/shutdown esperan decisiones explícitas en vuelo. Rechazos de ejecución conservan plan/portfolio y códigos precisos.

No hay ejecución validada en esta PC: **NOT_TESTED_IN_THIS_ENVIRONMENT**. [Suite y recuperación](REPOSITORY_MAINTENANCE.md#validación-en-la-pc-operativa).
