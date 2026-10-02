# Diagnóstico

Diagnostique con el runtime y su evidencia antes de modificar estados. Health, Events, Orders y Fills deben permitir distinguir infraestructura, ejecución, contabilidad y límites financieros.

## Evidencia inicial

Capture hora UTC, revisión cargada, PID/uptime, modo, moneda, health, error y stack sanitizados. Para ejecución LIVE incluya Position, intent, clientOrderId, orderId, trades y protecciones. No registre claves, firma ni headers sensibles.

No reinicie, pulse START, cancele órdenes ni cierre posiciones para silenciar un incidente. Si detecta exposición propia sin protección, informe inmediatamente y solicite una acción operativa explícita.

## Síntomas frecuentes

| Síntoma | Comprobación |
| --- | --- |
| MySQL o esquema no disponible | doctor y configuración de la instalación; no recrear una cuenta con historia |
| Sesión web interrumpida | Sólo 401 limpia autenticación; 500/503/red conservan sesión y permiten retry |
| Market stale | WS, firewall/proxy y HTF frescos; REST del scanner no sustituye frames WS |
| Universo vacío | Stablecoin, ExchangeInfo y filtros de volumen/spread |
| LIVE_DISABLED | Gate deliberado del servidor; no habilitarlo para silenciar el mensaje |
| RISK_LOCKED | Motivo y límites diarios/semanales/DD; gestión continúa si infraestructura es válida |
| REJECTED_POST_FILL_RISK | Precio, filtros o costos volvieron inseguro el plan; no relajar caps para forzar entrada |
| INSUFFICIENT_MEANINGFUL_RISK | Constraint y proporción del riesgo aprobado respecto del solicitado |
| ORDER_UNCERTAIN / SUBMITTING | Resolver intent por client ID e historia antes de otra ENTRY |
| Comisión pendiente | Nativos, timestamp, precio histórico e intentos de valoración |

## Sesión y lease

La sesión JWT dura 12 horas y se renueva mientras el navegador está abierto. Logout no detiene backend.

El lease es un GET_LOCK en conexión MySQL dedicada, con heartbeat y verificación de IS_USED_LOCK. Al perderlo se bloquean entradas y escrituras de managers hasta recuperar ownership. El WS puede seguir recibiendo precios. Tras recuperación se exige START explícito; no usar un cambio manual de DB para simular propiedad.

## Diagnóstico de DEGRADED

Consulte degradedReason/component, lastError, requiresManualStart, recoveryState, lease, DB y mercado. Un proceso vivo y lastReconciliation reciente no prueban un estado de ejecución resuelto.

PAPER puede recuperar fallos transitorios después de verificar infraestructura y estado. LIVE auto-recupera únicamente MARKET_WS_STALE cuando DB/lease/ownership, mercado multi-timeframe, reconciliación, ejecución, fills, exposición, protecciones, contabilidad y riesgo pasan los guards. CONNECTED y marketFresh=true por sí solos no autorizan RUNNING. Durante AUTO_RECOVERY_PENDING, START está bloqueado y las nuevas entradas permanecen detenidas. Una causa crítica posterior se registra como ENGINE_DEGRADATION_ESCALATED y requiere intervención. Un lock financiero puede coexistir con salud técnica correcta; una comisión valorativamente pendiente puede coexistir con ejecución protegida.

## Orden incierta y posición flat

Flat actual sólo prueba exposición actual. Combine order lookup, allOrders, userTrades y órdenes/protecciones propias. Un único -2013 no demuestra que nunca existió ENTRY. Sin evidencia suficiente mantenga reservas; MANUAL_REVIEW_REQUIRED exige revisión y sigue bloqueando START.

Un intento definitivamente sin fill termina ENTRY_FAILED, conservando historia sin inventar un trade cerrado. Flat con entradas y salidas exige reconstruir el trade. [Reglas completas](../reference/order-reconciliation.md).

## Comisiones y resultados

COMMISSION_VALUATION_PENDING conserva comisión nativa conocida sin equivalente histórico. Revise thesis.commissionAccounting, fillTimestamp, attempts/nextRetryAt y evidencia Spot. No cerrar la posición ni desactivar pago BNB para resolver contabilidad. Si la vela del minuto del fill aún está abierta, esperar cierre y backoff es normal. El subtotal confirmado no incluye reservas; un neto pendiente no contradice el saldo Binance. [Desglose y convención](../reference/live-commissions.md).

BINANCE_FILL_UNKNOWN significa trades incompletos y bloquea entradas. Activo desconocido, contradicción o reserva inválida también bloquean. [Comisiones LIVE](../reference/live-commissions.md).

Para PnL realizado hoy, compare fills propios desde 00:00 UTC: gross realized menos fees valoradas. Nunca restar monedas distintas. Funding se muestra aparte; margen liberado no es ganancia.

## Historia y posiciones externas

Compare Position, Orders, Fills y snapshots en lectura. Un remanente menor requiere evidencia de salida; un stop nuevo requiere stopUpdates para atribuir motivo. Funding antiguo sin eventos sólo puede mostrarse acumulado. Sin evidencia, No disponible es correcto: no crear eventos retrospectivos.

Una externa se consulta en LIVE y no recibe gestión V3. Un conflicto en el mismo contrato bloquea ENTRY; otras se evalúan con exposición de cuenta. Compare side, positionSide, cantidad y trigger antes de atribuir protección. [LIVE](live-mode.md).

## Errores de infraestructura

Out of sort memory no es lease perdido. Historial, Decisions y listas de Opportunities paginan/ordenan IDs antes de cargar detalle, para evitar filesort de JSON históricos de varios MB. La segunda lectura conserva los documentos completos y restaura el orden en memoria; no necesita reescribir ni borrar historia. Diagnostique query/plan real antes de aumentar sort_buffer_size.

ERR_INTERNAL_ASSERTION en internalConnectMultipleTimeout indica TCP/DNS interno de Node, sin identificar por sí solo Binance, MySQL o Telegram. Preserve stack, versión, hora y recentConnections sanitizadas. Una excepción desconocida requiere shutdown seguro, sin retry ciego de órdenes.

Si cambió APP_MASTER_KEY, restaure la original desde backup para descifrar claves existentes. No genere otra. Research interrumpido queda ERROR y utiliza worker; un fallo no autoriza reset PAPER.

## Actualización y recovery

Build no carga backend en ejecución. Preserve evidencia antes de restart y compruebe después ownership, exposición, fills y SL/TP. La inicialización deja entradas STOPPED; START debe superar preflight y reconciliación.

[Mantenimiento](repository-maintenance.md), [Motor autónomo](../architecture/autonomous-engine.md) y [Capital](../reference/capital-management.md).

---

[Volver al índice](../README.md)
