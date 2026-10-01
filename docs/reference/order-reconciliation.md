# Reconciliación de órdenes LIVE

La posición local, el resultado de una orden y la exposición actual son hechos distintos. V3 resuelve el intent con evidencia Binance antes de liberar reservas o permitir entradas.

## Intent y envío

Position y Order se crean antes del POST. Order conserva clientOrderId estable y comienza SUBMITTING. La aceptación se persiste antes del polling; un rechazo determinista conserva su código y pasa a REJECTED. Un timeout no autoriza un segundo POST.

La cantidad se cuantiza con filtros Binance y serializa canónicamente. Por ejemplo, `2.3000000000000003` con step `0.1` se envía como `"2.3"`. La comparación numérica con tolerancia no reemplaza la serialización.

## Fuentes de resolución

Reconciliation combina lookup por client ID, allOrders, userTrades, positionRisk, órdenes abiertas y protecciones propias. Conserva timestamp del intent, intentos y evidencia de rechazo.

`exchangeFlatConfirmed=true` describe el presente; no prueba si hubo entrada y posterior cierre. `REJECTED_EXECUTION` en Decision tampoco demuestra ausencia de fill.

| Evidencia | Resolución |
| --- | --- |
| NEW o resultado incierto | Mantener intent, reservas y reconciliación |
| PARTIALLY_FILLED o trades propios | Reconstruir exposición real y comprobar protección |
| FILLED | Confirmar cantidad, precio y todos los trades |
| Orden terminal sin executedQty, sin trades, flat y sin orden propia abierta | Intent sin fill confirmado |
| Flat con entradas/salidas balanceadas | Posición histórica cerrada, PnL y fees conservados |
| Un solo `-2013` | Insuficiente para concluir no-fill |
| Fuentes contradictorias o incompletas | Bloqueo y revisión; no fabricar cierre |

## Orden ausente y no-fill

Para una orden ausente con rechazo de precisión `-1111` del POST, la regla implementada exige ese código persistido y estado local REJECTED, al menos 60 s desde el intent y dos pasadas de reconciliación. También allOrders completo, trades vacíos desde apertura, posición flat y ausencia de órdenes/protecciones propias. Otros rechazos no se resuelven por esta regla específica sin evidencia adicional.

Historial que alcanza el límite no se considera completo. El tiempo por sí solo nunca prueba ausencia de fill. Sin evidencia se mantienen reservas y ownership; después de 10 minutos se pasa a MANUAL_REVIEW_REQUIRED, que sigue bloqueando START.

## Posición provisional

Una entrada definitivamente sin fill se representa como ENTRY_FAILED, no trade cerrado ficticio con PnL cero. Remaining quantity, margen y riesgo actuales son cero; precios, fees y neto de ejecución quedan nulos. Plan, intent, Events, Opportunity, Decision y Order conservan historia.

Con fills reales se reconstruyen entradas, salidas, cantidades, precios, fees y realized PnL; sólo se finaliza al coincidir historia y exposición.

## Recovery y START

START se rechaza en backend durante ORDER_UNCERTAIN, RECONCILING o revisión manual pendiente. Restart no reenvía ENTRY. Reconciliation es serializada e idempotente; un callback viejo no debe devolver una resolución definitiva a estado incierto.

Health distingue exposición actual, fill histórico y resolución de orden. Las reservas sólo se liberan con resultado definitivo. [Motor autónomo](../architecture/autonomous-engine.md) y [Diagnóstico](../operations/troubleshooting.md).

## Verificación

`live-order-resolution.test.js` cubre POST normal, timeout con orden posterior, terminales, aparición tardía, flat histórico, deadline, idempotencia y START. Usa dobles; fallos reales de red durante escrituras requieren validación LIVE autorizada.

## Cierre conjunto manual

`POST /api/positions/close-all` exige `requestId`, modo y settlement activos, y confirmación LIVE. El backend bloquea entradas sin esperar un ciclo de UI, deja PAUSED, espera ejecuciones previas y toma un snapshot exclusivamente propio. Usa `closeLive`/`closePaper` existentes; LIVE conserva cantidad propia, MARKET reduce-only, fill, ownership y limpieza de protecciones del cierre manual.

El Event `POSITIONS_CLOSE_ALL` conserva contexto, snapshot y resultado individual. Antes de un cierre se persiste `thesis.closeAllAttempt`; el `requestId` produce el identificador CLOSE estable de cada posición. Repetir un request comparte o devuelve la operación guardada, sin reenviar MARKET. Un claim interrumpido, estado incierto o intent CLOSE previo requiere reconciliación. Nuevos requestId tampoco eluden esos controles. No se continúa automáticamente una operación interrumpida tras restart.

`GET /api/positions/close-all/:requestId` consulta resultados en el contexto activo y refleja cierres reconciliados posteriormente. Un resultado parcial no afirma cierre total; mantiene entradas pausadas. START queda bloqueado durante la operación y luego requiere decisión explícita y los gates habituales.

---

[Volver al índice](../README.md)
