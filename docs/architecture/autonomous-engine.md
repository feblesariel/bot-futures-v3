# Motor autónomo

Este pipeline pertenece a Futures V3 Pro. [FX Engine](fx-engine.md) tiene graph Spot, ejecución por legs, inventario, jobs y estado independientes; no utiliza estas velas ni el score Futures.

## Ciclo de decisión

Cada ciclo descubre el universo, escanea `topN`, actualiza régimen y espera setups. Las actualizaciones WS actualizan el cierre abierto 5m y generan oportunidades. El motor agrupa candidatos durante tres segundos, vuelve a validar frescura/régimen/estructura/spread/funding y ordena por score, R:R, liquidez, spread y funding. Así no ejecuta el primer tick recibido si existe una alternativa mejor dentro del batch.

Orden de decisión: mercado elegible → régimen compatible → setup → score → cooldown por contrato → riesgo/correlación/capital → ejecución. `NO TRADE` es correcto cuando ninguna oportunidad cumple. Cada entrada o descarte relevante queda en `Decision` con razones, score, features y propuesta. Las oportunidades vencen a los cinco minutos.

STOP/PAUSE deshabilitan entradas; las posiciones PAPER existentes mantienen mercado y evaluación de TP/SL. Después de reiniciar, se recuperan desde MySQL y se vuelve a suscribir cada contrato. Si el WS queda stale, no hay entradas ni fills PAPER: el watchdog reconstruye candles REST, reconecta y vuelve automáticamente de DEGRADED a RUNNING sólo con datos actuales, DB operativa y reconciliación segura.

El riesgo se valida antes de cuantizar, después de filtros/step size y después del fill. La última validación repite riesgo por trade/total/dirección/estrategia/correlación, capital, margen, nocional, leverage, posiciones, filtros y seguridad de liquidación. Una infracción termina como `REJECTED_POST_FILL_RISK` sin posición PAPER.

Una oportunidad de prueba PAPER de la UI pasa por `AutonomousEngine.decide`, `PortfolioRiskEngine` y `ExecutionService`; omite sólo el detector de estrategia y la espera de reentrada de pruebas. Nunca toca endpoints de trading reales.

decisionBusy se adquiere antes del primer await. Updates intrabar de la misma tesis se agrupan conservando el último; cada batch archiva ranking/alternativas/tiebreaks en batchSelection. Se revalida frescura, régimen y selector justo antes de planificar cada candidato. Cambios de referencia/RR se conservan separados del precio original de señal; no se vuelve a correr todo el detector con estado ni se reordena globalmente el batch.

Cada plan guarda sizing completo y constraint; remanente positivo demasiado pequeño es REJECTED_INSUFFICIENT_MEANINGFUL_RISK. PAPER reserva el costo de entrada estimado antes de abrir y vuelve a validar después. ExecutionService comprueba cupos persistidos dentro de su exclusión y contabiliza RECONCILING; clearContext/shutdown esperan decisiones explícitas en vuelo. Rechazos de ejecución conservan plan/portfolio y códigos precisos.

## Estados degradados y recuperación

El dashboard recibe `engineActivity`: tipo, mensaje, detalle, símbolo opcional, `since`, siguiente escaneo programado, actualización y caducidad. Es una proyección informativa de las operaciones en curso; no altera scanner, decisiones, riesgo ni ejecución. Escaneos y análisis rápidos se consolidan; un símbolo de oportunidad sólo se muestra si su evaluación permanece durante tres segundos. Al terminar una operación se retira inmediatamente su actividad, sin mantener un símbolo anterior como actual. El refresh existente de la pantalla evita cambios por tick; no hay frases rotativas ni polling adicional.

DEGRADED/RECONCILING, PAUSED/STOPPED, cupos completos y riesgo bloqueado tienen prioridad inmediata sobre análisis normal. Los cupos cuentan posiciones propias del modo y settlement activos; al alcanzar el límite no se presenta búsqueda de entradas. La gestión continua sólo se anuncia con posiciones protegidas, ownership de DB y streams de mercado frescos. `nextActionAt` procede del timer real; no se inventa una próxima acción. La actividad caduca tras 15 segundos sin actualización, mediante un único timeout visual; el aviso de degradación existente conserva su causa y prioridad.

DEGRADED bloquea nuevas entradas. El gestor de exits PAPER se ejecuta antes del guard de entradas y continúa con DB y precios frescos. No se inventan fills durante interrupciones.

MARKET_WS_STALE, TRANSIENT_DATABASE_ERROR (deadlock/timeout de lock), PUBLIC_REST_UNAVAILABLE (red del scanner) y TRANSIENT_CONNECTIVITY_ERROR son causas de recuperación automática en PAPER. Antes de volver a RUNNING se comprueban lease, DB, mercado y timeframes frescos, watchlist y scan reciente, posiciones protegidas y sus streams, contexto mode/stablecoin, política, riesgo financiero, timers únicos y ausencia de ejecución/decisión incierta. REST del scanner exige un scan nuevo.

La allowlist LIVE contiene únicamente MARKET_WS_STALE del componente MARKET_WS, originado desde RUNNING. Durante DEGRADED se bloquean nuevas entradas y START; la UI muestra «Recuperando automáticamente. Nuevas entradas temporalmente bloqueadas.». Para auto-resume se exige servidor LIVE habilitado, DB autenticada, lease HELD y ownership CONFIRMED, todos los streams/timeframes requeridos frescos, scan reciente, contexto sin cambios y ausencia de operaciones concurrentes. Se ejecuta la reconciliación LIVE existente y se verifica que haya terminado después de iniciar la validación, sin mismatch. Se revisan posiciones propias de todas las stablecoins y órdenes persistidas: ninguna orden ambigua o ENTRY pendiente, RECONCILING, MANUAL_REVIEW_REQUIRED, BINANCE_FILL_UNKNOWN, posición sin protección ni conflicto de exposición. Las posiciones activas necesitan fills y SL/TP confirmados por Binance y streams frescos. La valoración pendiente de una comisión conocida sólo es compatible si la validación financiera acepta su reserva; errores críticos bloquean. Riesgo debe ser NORMAL o REDUCED_RISK. Los guards se revisan nuevamente al encolar la transición; STOP/PAUSE, pérdida de lease o una causa manual posterior impiden reanudar.

Una causa crítica que aparece durante recuperación reemplaza el incidente automático y exige intervención. Ninguna causa fuera de la allowlist LIVE auto-reanuda, incluidos TRANSIENT_DATABASE_ERROR, PUBLIC_REST_UNAVAILABLE y TRANSIENT_CONNECTIVITY_ERROR. Al recuperar se limpia el incidente, recoveryPending=false, infrastructureRecovered=true, requiresManualStart=false y RUNNING. Se conservan los timers; MarketService reconstruye sockets sin duplicarlos y descarta callbacks de suscripciones retiradas. Reiniciar el proceso sigue dejando entradas STOPPED y exige START.

LEASE_LOST, START_FAILED, ENGINE_FAILURE desconocido, posiciones RECONCILING/OPEN_UNPROTECTED y riesgo bloqueado requieren revisión o START explícito. Tras recuperar el lease, recoveryState es RECOVERED_WAITING_FOR_MANUAL_START; el engine sigue DEGRADED. STOP/PAUSE expresos no se auto-reanudan. START reusa MarketService y reemplaza el único timer de scan.

Cada cambio emite Event ENGINE_STATE_CHANGED con from, to, reason, component, errorCode, autoRecoverable y requiresManualStart; from=to se deduplica. El reemplazo de un incidente automático por una causa manual emite ENGINE_DEGRADATION_ESCALATED sin fingir una transición de estado. LEASE_RECOVERED y ENGINE_RECOVERED_WAITING_FOR_MANUAL_START registran progreso. Los eventos operativos se retienen 180 días.

El endpoint /health agrega engineState, degradedReason, degradedSince, degradedComponent, infrastructureRecovered, recoveryState, requiresManualStart, manualStartReason, recoveryPending, retryAfterMs, leaseStatus, ownershipStatus, lease (conexión propietaria y heartbeat), marketState, marketFresh, databaseState, lastHealthyAt, lastRunningAt, lastRecoveryAt y lastError sanitizado. engine puede reflejar una degradación de mercado antes de persistirla; engineState es el valor persistido. marketFresh requiere WS y HTF frescos. Los últimos tiempos son de la vida del proceso actual y pueden ser null. Un DEGRADED heredado sin evento conocido se etiqueta UNKNOWN_PREVIOUS_INCIDENT y exige START manual.

Crash de Node, restart manual o reboot requieren arranque externo. initialize registra PROCESS_RESTART, restaura posiciones PAPER y cooldowns, deja entradas STOPPED y exige START. El arranque externo requiere un supervisor o procedimiento operativo separado.

## Persistencia de la gestión

Orders/Fills auditan apertura, parciales y cierres; `exitState.stopUpdates` audita BE/trailing; `fundingState.events` guarda pagos nuevos; Event con `positionId` aporta recovery/reconciliación relevante. MFE/MAE usa checkpoints y no se convierte en log de ticks. La API proyecta `initialExposure`, `currentExposure`, `realizedResult`, `unrealizedResult`, `riskEvolution`, `managementState` y `managementTimeline` con el `policySnapshot` de cada posición. El modal normal no renderiza el análisis completo ni evidencia técnica, conservados en backend. El cierre de seguridad mantiene el motivo de negocio; una posición cerrada por otra causa no marca el time stop como ejecutado.

Cerrar todas bloquea entradas inmediatamente, impide START durante la operación, persiste PAUSED y drena ejecuciones previas antes del snapshot. La operación excluye externas y otros contextos; usa cierre manual existente y mantiene PAUSED al terminar, incluso ante fallo parcial. No modifica la gestión autónoma ni elimina incertidumbres por presentación. [Protocolo](../reference/order-reconciliation.md#cierre-conjunto-manual).

## Recuperación LIVE

El intent y clientOrderId se persisten antes del POST. Ante timeout o respuesta desconocida, el motor consulta order history/userTrades/positionRisk; no reenvía MARKET desde el recovery. Fills incompletos o exposición sin protección bloquean entradas. Una comisión nativa conocida pendiente de valoración es warning contable con reserva LIVE si ejecución y protecciones están confirmadas. [Fuentes de ejecución](../reference/binance-api.md).

## Reintentos contables

La reconciliación reintenta valoración con backoff persistido de 30 s hasta 15 min. RUNNING puede coexistir con `accountingState=PARTIALLY_VALUED`; START exige fills, ownership, SL/TP y capital válidos. Una advertencia no autoriza reanudar automáticamente un estado detenido o degradado. [Política y persistencia](../reference/live-commissions.md).

## V3 Pro compartido y recuperación

Futures utiliza exclusivamente V3 Pro; PAPER y LIVE comparten StrategyEngine/Regime/score/PortfolioRisk/ExitManager. La confirmación DETECTED/CONFIRMED utiliza timestamps de eventos, sin sleeps ni un motor paralelo. EXECUTABLE requiere revalidación completa justo antes de plan/ejecución, además de salud/frescura/caps existentes.

Una posición conserva strategyEngineVersion en versionSnapshot, policySnapshot, targetPolicy, partialTaken, stopUpdates, stop vigente y excursion. Al recuperar no se convierte a la política global actual. Runner sólo permite trailing tras parcial y Stop al menos en BE, y continúa dependiendo de confirmación/reconciliación LIVE. Instalar esta versión requiere restart del backend; reiniciar no inicia Futures ni FX automáticamente. Futures siempre utiliza V3 Pro para nuevas operaciones.

## Observabilidad de oportunidades

La vista Oportunidades sigue detección, setup, confirmación, score, riesgo, revalidación y resultado terminal. La única definición activa está en `opportunity-lifecycle.js`: `DETECTED`, `WATCHING`, `READY`. El dashboard devuelve tanto las filas activas como el total obtenido de esas mismas filas; Oportunidades usa ese snapshot por defecto.

Se persisten transiciones significativas en `decisionHistory.lifecycle`: creación, inicio/confirmación/reset de confirmación, primer cálculo de score, aprobación de score/riesgo/revalidación y resultado. Repeticiones idénticas no agregan eventos ni estados a la historia. La instrumentación observa el resultado real del detector; no modifica thresholds, elegibilidad, ranking, sizing ni ejecución.

Maintenance conserva la semántica de vencimiento y agrega `OPPORTUNITY_EXPIRED`, con hora, estado anterior, última etapa conocida y TTL persistido cuando existe. Un reset conserva la condición perdida y su evidencia disponible. El checklist sólo marca pasos aprobados cuando hay evidencia de evaluación; un score calculado por debajo del mínimo no equivale a un filtro ejecutado. Los registros anteriores mantienen sus límites de evidencia.

---

## Canal operativo Telegram

OperationalNotifications observa eventos persistidos y proyecta Orders/Fills/Positions con position-history. No modifica el pipeline de ejecución ni sus gates. LIVE exige OPEN_PROTECTED, fillConfirmed, protectionsConfirmed y ausencia de incertidumbre de ejecución para avisar apertura. El aviso espera al cierre del lock de ejecución, exige un fill de ENTRY propio persistido y excluye post-fill rechazado o accountingRiskUnsafe. Parciales requieren fills propios; cierre LIVE requiere CLOSE_CONFIRMED y exchangeFlatConfirmed. Los avisos de stop consumen actualizaciones persistidas y protección vigente confirmada. Polling sólo lee datos persistidos; no consulta Binance ni recalcula accounting. Los bloqueos de riesgo se observan en el resultado del cálculo canónico, también en decisiones y verificaciones posteriores al fill sin dashboard abierto; el observador devuelve ese resultado intacto. Los errores de cierre de seguridad explican el intento no confirmado y la reconciliación pendiente.

TELEGRAM_DELIVERY es un registro duradero en Events con clave por posición/evento; la reserva se serializa con el lock del singleton, fuera del POST HTTP. Se conserva frente a retención normal. Apertura/cierre, parcial por orderId y stop por actualización tienen identidades estables. Cada transición real de degradación/recuperación tiene un único eventId. Trailing se limita a una notificación por posición por minuto sin limitar la gestión financiera.

Se realiza como máximo un POST por clave. Telegram no ofrece clave de idempotencia: si un timeout ocurre después de que el servidor aceptó el mensaje, se registra DELIVERY_UNCONFIRMED y no se reintenta automáticamente para evitar duplicados. Esto prioriza ausencia de duplicados y puede perder un aviso; no es garantía de entrega exactamente una vez. El inicio del observador no reenvía historia previa. Telegram desactivado y errores quedan registrados sin afectar motor, riesgo ni reconciliación. Los secretos, excepciones crudas y stack traces no forman parte de los formatters.

Market WebSocket conserva watchdog, stale detection, backoff, hidratación REST, rebuild y recuperación segura. Se retiró únicamente el endpoint /api/market/reconnect y su consumidor UI exclusivo; reconectar automáticamente continúa dentro del servicio MarketService.

[Volver al índice](../README.md)
