# Diagnóstico

## Sesión, lease MySQL e historial

La sesión JWT dura 12 horas y se renueva cada 30 minutos mientras el navegador está abierto. Únicamente un 401 de autenticación limpia la sesión; 500, 503 y fallos de red conservan el token y permiten reintentar. El logout del navegador no detiene el backend.

El lease es un GET_LOCK exclusivo de una conexión MySQL dedicada. Tiene heartbeat ajustado a wait_timeout y verificación de IS_USED_LOCK. Al perderlo se bloquean entradas y escrituras de managers hasta recuperar ownership; el WS continúa recibiendo precios. El servidor intenta reconectar y adquirir el mismo lock. Tras recuperación exige START explícito. Las protecciones LIVE ya confirmadas permanecen en Binance. PAPER no puede confirmar fills durante una caída de DB: al volver procesa precio fresco actual, sin inventar fills o MFE de ticks perdidos.

Out of sort memory es distinto de lease lost. Historial y Decisions ordenan primero IDs y después cargan sólo la página. Órdenes/fills/JSON completos se consultan al abrir detalle. No se cambia sort_buffer_size. El EXPLAIN de la regresión en la DB aislada de la auditoría usó el índice `position_mode_status_closed` con backward index scan, sin filesort; no es un plan medido en la otra PC.

`ERR_INTERNAL_ASSERTION` en `internalConnectMultipleTimeout` indica un fallo dentro de la conexión TCP/DNS de Node, no identifica por sí solo MySQL, Binance ni Telegram. El log de `uncaughtException` incluye `recentConnections`: componente/operación, host e IP sanitizados, puerto, estado, reintentos y tiempo transcurrido. No contiene rutas, queries, headers ni credenciales. Conserve el stack completo, la versión exacta de Node, timestamp y esas conexiones al reportarlo. Una excepción interna de origen desconocido sigue causando shutdown seguro; no se reintenta una orden ni se reanuda el motor automáticamente. Las protecciones LIVE ya confirmadas viven en Binance. Si el error reaparece, identifique el socket pendiente/fallido y el componente antes de atribuirlo a un servicio.

Los incidentes anteriores de lease, memoria de ordenación y sesión fueron observados en otra PC. La ausencia de un schema o un fallo de doctor en esta PC no explica retroactivamente esos incidentes. Para confirmar si `Out of sort memory` persiste después del arreglo se necesita timestamp, versión desplegada, SQL/endpoint y plan de la DB afectada; no aumente `sort_buffer_size` a ciegas.

Si doctor informa que la DB configurada no existe, restaure/verifique la instalación correcta antes de operar: no corresponde recrear una cuenta con historia durante una auditoría.

Cambiar de PAPER/USDT a un contexto LIVE/USDC previamente guardado restaura la moneda de LIVE, no la cambia. Posiciones externas LIVE no bloquean cambios dentro de PAPER. El modo actual debe estar detenido y sin posiciones propias para salir de él. Un START rechazado por LIVE deliberadamente deshabilitado no cambia un motor STOPPED a DEGRADED; una falla técnica real sí puede degradarlo. El diagnóstico Binance común informa autenticación/modo técnico sin mostrar balances o posiciones del otro entorno.

- `npm run doctor`: Node, `.env`, secretos, MySQL, esquema 001–015 y frontend build. No revela secretos.
- PAPER con saldo pero presupuesto heredado demasiado pequeño: aplique la migración 013 con el motor detenido. Alinea el techo PAPER a su capital inicial, sin borrar ni reiniciar rendimiento. No confundir con Reiniciar PAPER, que sí elimina toda la simulación.
- Research tarda y antes cortaba consultas: el cálculo ahora corre en worker thread; la API y gestión de posiciones siguen respondiendo. Una ejecución interrumpida al apagar queda ERROR y puede repetirse.
- Decisiones antiguas: use filtros y paginación del servidor; los días del filtro son UTC. Para ver otro entorno cambie modo con el motor detenido y sin posiciones propias.
- `RESET PAPER`: elimina definitivamente toda la simulación. No es recuperar datos ni resetear Binance; antes de confirmar considere exportar lo necesario.
- Pantalla de carga o error inicial: use **Reintentar**. La vista indica si respondieron backend y MySQL; **Ver detalles técnicos** muestra endpoint/código sin reemplazar el mensaje humano. Una base vacía es válida y debe abrir el asistente de primera ejecución.
- Stablecoin sin contratos: revise que eligió USDC/USDT y que los filtros de volumen/spread no dejaron el universo vacío. V3 valida `contractType`, `status`, `quoteAsset` y `marginAsset` en ExchangeInfo. No inicie el motor hasta encontrar contratos elegibles.
- `DEGRADED` / WS sin datos: revise conectividad a `wss://fstream.binance.com`, firewall/proxy y `MARKET_WS_STALE_MS`. El scanner REST puede funcionar aunque el WS no entregue frames; V3 no abrirá entradas hasta recibirlos. El watchdog resincroniza candles y reconecta con backoff. `MARKET_WS_RECYCLE_MS=10800000` realiza recycle preventivo cada 180 min; `0` lo deshabilita.
- MySQL no disponible: no se abren entradas. Si la cuenta técnica existente funciona, `npm run setup` no pide nuevamente contraseña root. Si la base fue eliminada, setup solicita credenciales administrativas para recrearla sin tocar V2.
- Cambió `APP_MASTER_KEY`: restaure la clave original desde backup; no genere otra si ya hay credenciales cifradas. Nunca copie `.env` a repositorios públicos.
- `LIVE_DISABLED`: es deliberado; `LIVE_AUTONOMOUS_ENABLED=false` por defecto. No lo habilite sólo para silenciar el error. Primero valide conexión privada, posiciones importadas y protección en Binance.
- Posición externa: sólo se muestra en LIVE, en lectura. Conflicto en el mismo contrato o exposición de cuenta insegura bloquea nuevas entradas LIVE; PAPER no recibe sus métricas. Ausencia de TP/SL externa no equivale automáticamente a un bloqueo: se informa la estimación conservadora y se evalúan límites de cuenta. Si existe una protección pero se detecta de forma inconsistente, compare tipo, `positionSide`, side, cantidad y trigger en Binance antes de operar.
- `RISK_LOCKED`: revisar pérdida diaria/semanal, drawdown y posiciones abiertas; las posiciones continúan gestionadas.
- `REJECTED_POST_FILL_RISK`: el precio simulado/real o el redondeo volvió inseguro un plan que era válido antes del fill. Es un rechazo esperado; no aumente límites sólo para ocultarlo.
- Backtest y producción difieren: el simulador usa resolución 1m y no conoce orden intraminuto ni profundidad histórica. Funding se incorpora sólo donde Binance entrega datos. Consulte [BACKTESTING](BACKTESTING.md).

Para verificar instalación normal use `npm run doctor` y `/health`. Los antiguos smokes que escribían posiciones se retiraron; ninguna prueba destructiva debe apuntar a la base habitual.

## LIVE: patrimonio, disponible y exposición externa

No compare capital asignado con **Patrimonio Binance** para decidir si hay margen libre: revise **Disponible Binance**. El patrimonio puede ser alto y el disponible muy pequeño por posiciones u obligaciones existentes.

Si `Riesgo V3 = 0` y aparece `EXTERNAL_EXPOSURE`, no se atribuyó la posición externa al bot: su riesgo estimado excede el presupuesto de seguridad de **cuenta** o presenta protección/liquidación inconsistente. Detalle de posición informa la fuente de estimación. Sin stop verificado, 5% de notional es un proxy conservador, no un límite de pérdida garantizado. No adopte ni modifique una posición externa desde V3 para resolverlo; gestiónela en Binance y vuelva a comprobar preparación.

`INSUFFICIENT_BINANCE_AVAILABLE`: revise asignación V3 frente a availableBalance, considerando margen propio ya comprometido. `EXTERNAL_POSITION_CONFLICT`: otra posición ya ocupa el contrato, aunque el resto de la cartera sea compatible. `MAX_V3_OPEN_RISK`: sí se agotó el riesgo **propio** V3. Dirección/correlación pueden rechazar un candidato concreto sin bloquear todos los mercados. La mera presencia de una externa no impide iniciar si los requisitos financieros y de seguridad se cumplen.

La actualización del dashboard comparte una única consulta por contexto entre polling y acciones. Un timeout cancela la consulta; sus timers se limpian al finalizar. Errores de un contexto anterior no reemplazan datos ya recuperados. Si una actualización tarda más de 15 segundos, se conservan los últimos datos y se reintenta automáticamente; no implica que el motor se haya detenido.

## Sizing e historial

- REJECTED_INSUFFICIENT_MEANINGFUL_RISK: hay presupuesto positivo, pero insuficiente respecto del solicitado. Revisar sizing.requestedRiskUsd/authorizedRiskUsd/effectiveRiskFraction/bindingConstraint; no equivale a capital insuficiente. Capital, riesgo total, dirección, estrategia, símbolo, correlación y step/costos se distinguen.
- REJECTED_MAX_POSITIONS: cupos propios configurados agotados, incluidos pendientes/reconciling. No inferir maxPositions desde capturas; consultar policy vigente. La suite ensaya concurrencia sin escribir DB.
- REJECTED_DIRECTIONAL_RISK / REJECTED_STRATEGY_RISK / REJECTED_RISK_BUDGET: presupuesto cero del cap indicado. Datos insuficientes de correlación mantienen supuesto conservador, con coefficient null/status/sample.
- Histórico con exposición restante cero: revisar tamaño inicial en Detalle; No disponible indica falta de evidencia antigua, no una posición de tamaño cero. No ejecutar RESET PAPER para corregir presentación.
- REJECTED_POST_FILL_RISK: incluye ahora RR/target/lado SL/fracción significativa además de caps/costos. PAPER reserva su fill estimado antes de ejecutar; LIVE mantiene guard tras fill real. Revisar violations exactas; no relajar límites para ocultarlas.
- Gate Challenger sin evidencia: un viejo run etiquetado con versión pero sin hash/policy efectivamente evaluada y OOS compartido ya no sirve. Repetir Research explícito con useChallenger en PC preparada; un conteo de Shadow SL/TP no valida trailing/parciales.

Todos esos escenarios operativos están **NOT_TESTED_IN_THIS_ENVIRONMENT**. No se ejecutó doctor aquí porque requiere DB/dependencias. [Validación posterior](REPOSITORY_MAINTENANCE.md#validación-en-la-pc-operativa).
## Diagnóstico de DEGRADED

1. Sin reiniciar, guardar /health, hora local/UTC, PID/uptime, mercado, engineState, degradedReason, degradedSince, recoveryState y lease.
2. Consultar solo lectura Configuration, Event (ENGINE_STATE_CHANGED, ENGINE_ERROR, MARKET_DEGRADED, LEASE_RECOVERED), Decision y posiciones. IS_USED_LOCK confirma conexión propietaria. No llamar GET_LOCK desde una sesión diagnóstica.
3. Si requiresManualStart=false, comprobar marketFresh, lease, scan y posiciones; mantenimiento reintenta. Si recoveryState=RECOVERED_WAITING_FOR_MANUAL_START, revisar manualStartReason y luego usar START.
4. Si faltan stack o SQL, no inferir tabla exacta. Conservar logs antes del restart.

Incidente 2026-09-30 10:17:00 UTC: Event 47 ENGINE_ERROR registró deadlock MySQL; Configuration pasó a DEGRADED a las 10:17:01. Event 48 confirmó scan posterior; IS_USED_LOCK devolvió propietario 4243 y el código anterior no registraba eventos de lease; no hay prueba histórica de una pérdida de ownership. Tres posiciones OPEN_PROTECTED siguieron actualizando PnL/MFE/MAE. El código anterior degradaba en fail() y recuperaba solo si marketRecoveryPending=true, por eso quedó enganchado. El evento no guardó stack, errorCode ni SQL; la operación y tablas exactas no son reconstruibles. Crash/reboot se distinguen por PID/uptime y requieren arranque externo.
Evolución observada sin intervención diagnóstica: Event 54 registró salida parcial de NEARUSDT a las 10:37:12 UTC mientras el motor seguía degradado; Event 55 movió su stop a break-even. Event 58 ENGINE_STARTING a las 10:42:29 y Event 61 ENGINE_RUNNING a las 10:42:50 muestran un START explícito recibido por el proceso existente (el historial no identifica quién lo solicitó). Event 68 cerró NEARUSDT por TAKE_PROFIT a las 10:52:21. A las 10:56 quedan dos posiciones OPEN_PROTECTED, PUMPUSDT y 0GUSDT, con el mismo PID Node 19444 y lease owner 4243. Ninguna de estas transiciones prueba que el código nuevo esté cargado.

## El detalle no muestra un evento esperado

Compare en sólo lectura Position, Orders y Fills. Una cantidad restante menor necesita un Order/Fill de salida para describir precio, fee y PnL; un stop distinto necesita `exitState.stopUpdates` para atribuir el motivo. Funding antiguo sin `fundingState.events` sólo puede mostrarse acumulado. No edite JSON ni cree eventos retrospectivos. Si la evidencia no existe, **No disponible** es el resultado correcto.

Si PnL realizado hoy parece inesperado, compare en sólo lectura los Fills ejecutados desde 00:00 UTC: suma de `realizedPnl` menos `commission`. Funding no pertenece a esa tarjeta. Margen liberado tras parcial no debe aparecer como ganancia.
# `COMMISSION_VALUATION_PENDING` / `BINANCE_FILL_UNKNOWN`

Si una comisión de `userTrades` llega en otro activo, revisar `Position.thesis.commissionAccounting.commissions` (amount, asset, tradeId, orderId, executedAt) y los IDs Binance antes de START. `COMMISSION_VALUATION_PENDING` indica exposición reconciliada pero valor contable sin cotización histórica; `BINANCE_FILL_UNKNOWN` indica que los trades no cubren la cantidad ejecutada. Ambos bloquean nuevas entradas. Comprobar por READ ONLY posición, órdenes regulares/algo y userTrades; una exposición LIVE sin SL requiere intervención inmediata, sin enviar órdenes desde una auditoría. Incidente real y procedimiento: [auditoría](LIVE_AUDIT_2026-09-30.md).
