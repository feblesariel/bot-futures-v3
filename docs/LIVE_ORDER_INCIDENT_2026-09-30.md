# Incidente LIVE LITUSDT: rechazo de precisión y reconciliación estancada

Captura: 30/09/2026, 15:10–15:12 UTC. Directorio privado `reports/incident-lit-20260930/`, ignorado por Git, con hash SHA-256 de los archivos y fuentes previas al cambio. La consulta inicial de reloj SQL falló por un alias reservado; `db-clock-corrected.json` confirma UTC 15:37 frente a hora local MySQL 12:37. No se reinició ni detuvo Node, no se pulsó START y no se hicieron writes Binance ni cambios manuales de DB.

**Corrección de contexto:** la configuración capturada era `LIVE` con `settlementAsset=USDT`; la posición #1 y el contrato eran LITUSDT. La premisa USDC del reporte del operador no coincide con la DB de este runtime.

## Timeline y prueba de Binance

| UTC | Evidencia | Resultado |
| --- | --- | --- |
| 15:02:55–15:03:00 | Opportunity #2, `TREND_PULLBACK` SHORT, plan y Position #1 | Plan de 2,3 LIT, margen 9,085 USDT, riesgo 0,331330290345 USDT. `thesis.allocation.sizing.quantity` conserva `2.3000000000000003`. |
| 15:03:03 | Order #1 | Intent ENTRY `BOTV3_1_ENTRY`, `SUBMITTING`, sin exchangeOrderId. |
| 15:03:04 | Event #17 `BINANCE_REQUEST_AUDIT` | Se alcanzó POST lógico `/fapi/v1/order` ENTRY. |
| 15:03:08 | Event #18 `BINANCE_REQUEST_AUDIT` | El POST devolvió código Binance `-1111`; el audit anterior sólo guardó `ERROR`, 4293 ms y tres búsquedas por client ID, sin mensaje ni quantity. |
| 15:03:09 | Event #19–21 | `BinanceService.submit` convirtió el rechazo en `ORDER_UNCERTAIN`; motor `RUNNING → DEGRADED`, motivo `EXECUTION_STATE_UNKNOWN`. Opportunity #2 y Decision #214 terminaron `REJECTED_EXECUTION` sin positionId. |
| 15:03:26 en adelante | Events de reconciliación cada ~30 s | `lastReconciliation` avanza, pero `Order.status=SUBMITTING` y Position #1 `RECONCILING` permanecen. |
| 15:12:39–15:12:42 | Consultas privadas READ ONLY | `positionRisk=0`, cero openOrders y openAlgoOrders, `allOrders=[]`, `userTrades=[]`, `income=[]`; GET por `BOTV3_1_ENTRY` respondió `-2013 Order does not exist`. |

No hay orderId, fill parcial/completo, comisión, SL/TP, flatten ni exposición actual. La solicitud POST sí se intentó y obtuvo un **rechazo de validación**; no se creó una orden de Binance. `-1111` corresponde a precisión excesiva en la [referencia de errores de Binance](https://developers.binance.com/en/docs/products/derivatives-trading-portfolio-margin/error-code). El snapshot público de ExchangeInfo para LITUSDT informó `MARKET_LOT_SIZE.stepSize=0.1` y `quantityPrecision=1`; la ruta de código anterior enviaba `String(plan.quantity)`, que para el número conservado en `thesis` da `2.3000000000000003`. El body HTTP original no se registró, por lo que ese string es una **inferencia reproducible del código y del plan**, no una transcripción de red. La respuesta `-1111` y la ausencia de orden/trades corroboran la causa.

El proceso Node seguía escuchando en el puerto 3003 (PID 12152 durante la captura). No había archivos de log del backend fuera de dependencias en el workspace; Events #17–21 preservan el audit y el stack de `binance.js:114 → execution.js:82 → openLive:343 → engine.decide:1233`. El audit anterior no conservaba el mensaje textual ni el cuerpo del rechazo HTTP, sólo el código `-1111`.

## Causa y semántica de seguridad

`PortfolioRisk.plan` multiplicaba un entero de pasos por `0.1`, conservando el residuo de punto flotante. `BinanceService.validate` comparaba cantidades numéricamente con tolerancia y no verificaba la serialización que enviaría el SDK. `openLive` formaba `quantity: String(plan.quantity)`. Luego `submit` capturaba cualquier error POST, hacía tres búsquedas por clientOrderId y, al no encontrar la orden, descartaba el `-1111` y emitía `ORDER_UNCERTAIN`. `Execution.order` sólo actualizaba Order después de `poll`; por eso el rechazo dejó `SUBMITTING` y sin orderId. El reconciliador anterior sólo finalizaba no-fill cuando GET por client ID devolvía una orden remota terminal; `-2013` no cumplía esa condición. `exchangeFlatConfirmed=true` describe el presente, mientras `exposure=UNKNOWN` representaba la historia de la ENTRY aún no resuelta: la UI mezclaba esos dos tiempos.

La regla nueva no usa una sola respuesta `-2013` ni un plazo como prueba de no-fill. Un rechazo remoto terminal con `executedQty=0`, trades vacíos, posición flat y sin orden propia abierta puede finalizar directamente. Para una orden ausente con rechazo `-1111` del POST, requiere además el audit persistido o error clasificado, al menos 60 s desde el intent, **dos pasadas de reconciliación**, `allOrders` completo (<1000), `userTrades` sin trades desde la apertura y ausencia de protecciones propias. Si falta esa prueba, conserva reserva y ownership; al superar 10 minutos pasa a `MANUAL_REVIEW_REQUIRED`, que sigue bloqueando START, sin convertir incertidumbre en PnL cero. Una ENTRY realmente llenada se reconstruye por orderId y trades; flat ahora nunca significa no-fill histórico.

## Cambios y validación

El plan redondea al decimal del `stepSize` de Binance, y el wrapper canoniza `quantity` justo antes del POST; el audit nuevo registra la cantidad enviada sin secretos. El error `-1111` conserva su código, se clasifica `BINANCE_ORDER_REJECTED` y cambia el intent local a `REJECTED`; una respuesta aceptada se persiste antes de `poll`. El reconciliador lee `allOrders`, `userTrades`, posición, órdenes abiertas y Event de rechazo para resolver incluso el intent anterior #1 tras un futuro restart; serializa reconciliaciones simultáneas y expone estado de resolución, intentos y momento de la última verificación. La UI distingue posición plana ahora de resultado histórico incierto. `ENTRY_FAILED` es un intento sin operación: cantidad, margen y riesgo actuales cero; precios/fees/net PnL de ejecución nulos; el plan y su historia siguen en `thesis`, Events, Opportunity, Decision y Order.

Los tests aislados cubren cantidad `2.3000000000000003 → "2.3"`, POST normal FILLED, timeout con lookup FILLED o NEW, `-1111`, timeout verdaderamente incierto, CANCELED/REJECTED/EXPIRED, fill parcial, orden que aparece después, contradicción de trades, `-2013` inicial, deadline manual, replay del audit #18, idempotencia y bloqueo backend de START. Los writes LIVE reales y el restart **no** se probaron. El Node operativo continúa con el código anterior hasta autorización de restart; ninguna prueba envió órdenes a Binance.

Validación final antes de restart: `npm test` (119 backend y 1 frontend, todos pasan), `npm run build`, `npm run doctor` y `git diff --check` (todos exit 0). Nueva consulta privada READ ONLY a las 15:54:49 UTC: `positionAmt=0`, cero órdenes regulares/algo/históricas y cero trades; GET por client ID sigue devolviendo `-2013`. La Position #1 sigue `RECONCILING` y el motor `DEGRADED` porque el Node aún ejecuta el código anterior.
