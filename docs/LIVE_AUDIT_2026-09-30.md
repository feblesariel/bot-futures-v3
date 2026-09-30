# Auditoría técnica LIVE USD-M, 30 de septiembre de 2026

Estado: **apto sólo para revisión y futura prueba controlada, no certificado para dinero real**. Esta revisión no creó órdenes, canceló órdenes, modificó posiciones, cambió margen/leverage, editó MySQL ni reinició el proceso operativo. El código nuevo sigue sin cargar en el Node que estaba activo al comenzar el incidente. Evidencia privada y sanitizada: `reports/incident-20260930/` (ignorada por Git). No publicar ese directorio: contiene datos financieros y de cuenta.

## Incidente SOLUSDC

Secuencia UTC (hora Argentina = UTC−03): oportunidad #12 SHORT `MEAN_REVERSION` seleccionada 13:01:50; posición propia #5 creada 13:01:55; `BOTV3_5_ENTRY` MARKET SELL, orderId 14264412616, llenó 0,37 SOL a 121,62 a las 13:01:58.102; tradeId 413590511, comisión 0,00002087 BNB. SL algoId 2000001477720082, `BOTV3_5_SL`, BUY STOP_MARKET 122,26 y TP algoId 2000001477720480, `BOTV3_5_TP`, BUY TAKE_PROFIT_MARKET 120,23 fueron NEW; expiraron al cerrar. El código anterior intentó sumar la comisión BNB al accounting USDC, lanzó `COMMISSION_CONVERSION_REQUIRED` tras las protecciones y antes de marcar `OPEN_PROTECTED`, ejecutó flatten reduce-only `BOTV3_5_CLOSE_1790773327488`, orderId 14264418977, llenó 0,37 a 121,63 a las 13:02:08.212; tradeId 413590692, realizedPnl −0,0037 USDC y comisión 0,00002087 BNB. Total comisión nativa 0,00004174 BNB. El valor histórico USDC no está demostrado. El motor pasó a `DEGRADED/UNSAFE`, `ENGINE_FAILURE/EXECUTION` a las 13:02:09.130. La posición local quedó `RECONCILING`, remainingQuantity 0,37 y margen/riesgo reservados; los fills estaban persistidos. Binance devolvió posición SOLUSDC flat y ninguna orden abierta; la auditoría de cuenta posterior también encontró cero posiciones activas. La app tenía `feeBurn=true`: pago en BNB es compatible con este hecho observado, no una prueba de cotización BNB/USDC histórica.

La causa raíz es doble: `execution.openLive` persistía `OPEN_PROTECTED` **después** de procesar comisiones, de modo que un error contable activaba el flatten de exposición ya protegida; `engine.syncLiveAccounting` repetía el error antes de finalizar la posición plana. No se encontró en Events un stack anterior completo; la ruta de código original y el error se preservaron con hash. El nuevo código guarda comisión nativa y bloquea métricas de valor desconocido; la reconciliación cierra la posición flat confirmada sin borrar el historial y conserva una advertencia contable específica. No se fabrica conversión BNB/USDC con un precio actual.

## Pipeline e invariantes

| Etapa | Fuente / persistencia | Estado seguro y error |
| --- | --- | --- |
| Opportunity → selección → `PortfolioRisk.plan` | Scanner público, ExchangeInfo, brackets, cuenta/posiciones; Opportunity y Decision | Se exige contrato perpetuo USD-M, filtros y presupuesto; riesgo depende del capital autorizado, no del PnL flotante externo. |
| Preflight | `/fapi/v2/account`, `/fapi/v2/positionRisk`, positionMode, filtros y comisión estimada | Una exposición existente del mismo símbolo bloquea ENTRY; HEDGE es sólo lectura. |
| Posición → intent → clientOrderId | `Position` y `Order` locales antes del POST, `BOTV3_<positionId>_<kind>` | Un intent persistido no se reenvía si la respuesta original es incierta; se consulta por client ID. |
| Margin/leverage | `positionRisk`; si difieren, POST `/fapi/v1/marginType`, `/fapi/v1/leverage` | Sólo con contrato flat y ownership; se verifica por otra lectura. Estos writes no se ejecutaron en esta auditoría. |
| ENTRY MARKET | POST `/fapi/v1/order` con symbol, side, type, quantity, newClientOrderId, recvWindow | GET por client ID y polling, sin segundo POST ciego. Rejected/no-fill se finaliza sólo con confirmación; NEW/desconocido conserva `RECONCILING`. |
| Fill y riesgo post-fill | GET `/fapi/v1/order`, `/fapi/v1/userTrades`; `Order`, `Fill`, `Position` | Usa executedQty, avgPrice y trades; parcial se trata como exposición real. Si no se conocen todos los trades, `BINANCE_FILL_UNKNOWN` bloquea nuevas entradas. |
| SL → TP | POST/GET `/fapi/v1/algoOrder`; GET `/fapi/v1/openAlgoOrders` | STOP_MARKET/TAKE_PROFIT_MARKET, BUY/SELL opuesto, `positionSide=BOTH`, `closePosition=true`, `workingType=MARK_PRICE`; estado `OPEN_PROTECTED` sólo tras confirmar ambos en Binance. |
| Protección fallida | positionRisk + open algo orders | Si hay exposición propia sin ambos protectores, flatten reduce-only; si no se puede demostrar ownership, no se toca y se informa incidente crítico. No se ejecutó ningún flatten durante esta auditoría. |
| Comisión real | `userTrades`: id, orderId, time, commission, commissionAsset | Native fee durable; valoración sólo con cotización auditada al instante del fill. Si falta, `COMMISSION_VALUATION_PENDING`, net/fees en moneda de liquidación desconocidos y nuevas entradas bloqueadas. |
| Parcial, BE, trailing | `Execution.closeLiveFraction` / `replaceLiveStop`; REST Binance y Orders | Parcial usa reduceOnly; stop nuevo se confirma antes de cancelar el viejo. Restarts entre ambos pasos dependen de reconciliación y aún necesitan prueba LIVE. |
| Funding y cierre | GET `/fapi/v1/income` `FUNDING_FEE`, userTrades, positionRisk | Funding realizado del libro Binance por tranId; no se usa tasa proyectada como asiento. Cierre conserva quantity inicial y pone remainingQuantity/margin/risk en cero sólo con posición flat y trades balanceados. |
| Recovery | GET order por client ID, open orders/algo, positionRisk, trades, income, account | Sin POST de ENTRY desde recovery. Exposición/protección incierta bloquea entradas. `START` debe pasar preflight y reconciliación. |

## Inventario REST y WebSocket

Todos los métodos `futures*` del SDK local `binance-api-node` v0.13.10 apuntan a `fapi.binance.com`; los condicionales recientes se normalizan como algo orders. `signedTime` sincroniza `/fapi/v1/time` y envía recvWindow=5000 para órdenes. Lecturas tienen deadline de 12 s, hasta tres intentos sólo para errores temporales, resync `-1021`, pausa ante 429/418/`-1003`. Los POST de órdenes nunca se reintentan ciegamente. Timeout tras POST se resuelve por client ID; si sigue desconocido se conserva el intent y se bloquea.

| Clase | Endpoint lógico | Uso y parámetros decisivos | Verificación 30/09 |
| --- | --- | --- | --- |
| PUBLIC | time, exchangeInfo, klines/WS klines, markPrice/premiumIndex, fundingRate, fundingInfo, ticker/24hr, bookTicker | Scanner, filtros, reloj, mark, funding proyectado | exchangeInfo SOLUSDC sí; resto por código/tests, sin muestreo individual completo |
| SIGNED READ | account, positionRisk, positionSide/dual, leverageBracket, commissionRate | equity/disponible, exposición y margen, brackets, taker futuro | sí: cuenta, posiciones, modo, brackets y tasa SOLUSDC |
| SIGNED READ | openOrders + openAlgoOrders, order + algoOrder, allOrders, userTrades, income | clientOrderId, protecciones, fills/fees y funding real; `startTime`, `endTime`, `limit` | sí: open, allOrders, trades, income, client IDs; sin orden activa al final |
| SIGNED WRITE | order, algoOrder, marginType, leverage, cancelOrder/algoOrder | ENTRY/CLOSE/PARTIAL, SL/TP, configuración, cancelación propia | sólo código/mocks; **ningún write** ejecutado durante auditoría |

El SDK y la API oficial distinguen orderId regular y algoId/clientAlgoId para protecciones. No usar los parámetros de Portfolio Margin ni COIN-M como sustitutos. Referencia: [Binance USD-M account](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account), [Binance USD-M trade](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade).

## Configuración por contexto

`GET /api/config` expone `policyFields` con categoría, fuente y editabilidad. `PUT /api/config` rechaza campos desconocidos, datos derivados de Binance y cambios PAPER_ONLY en LIVE/LIVE_ONLY en PAPER. Al cambiar entorno, la UI solicita restaurar la política guardada del destino, sin enviar knobs de simulación del origen.

| Campo(s) | PAPER | LIVE | Fuente | Editable |
| --- | --- | --- | --- | --- |
| `paperFeePct`, `paperSlippagePct`, `paperAdaptiveSlippageMaxPct` | simula fills/costos | inaplicable | Policy V3 PAPER | sólo PAPER |
| `paperInitialEquity`, `paperBalance`, reset | cuenta simulada | inaplicable | ledger PAPER | reset PAPER, prohibido en LIVE |
| `liveFeeEstimatePct` | inaplicable | piso de seguridad del fee futuro; `commissionRate` Binance si responde | Binance + policy V3 | sólo LIVE, como estimación |
| `maxRiskPerTradePct`, `maxTotalOpenRiskPct`, `maxDirectionalRiskPct`, `maxStrategyRiskPct`, `maxCorrelatedRiskPct`, `maxSymbolRiskPct`, `maxOpenPositions`, `maxLeverage` | sí | sí, sujeto a Binance | Policy V3 | sí, con motor STOPPED |
| Scanner, estrategias, score, cooldown, trailing/BE y límite de capital asignado | sí | sí | Policy V3 | sí, con motor STOPPED |
| Balances, margen, posición, realized fee, funding cobrado, commissionAsset, filtros, brackets | simulado o no disponible | real | Binance | sólo lectura |
| `mode`, `state`, Orders/Fills/Events, estado de health | runtime | runtime | V3 | sólo lectura |

La tasa de `/fapi/v1/commissionRate` observada en SOLUSDC fue taker 0,000400 como fracción = 0,04%; **no** representa la comisión nativa BNB de los fills. Se conservó el piso de seguridad LIVE 0,06% para BE; el valor real sólo procede de userTrades. `paperFeePct` queda en rutas PAPER, research y shadow sin órdenes reales.

## Accounting, ownership y limitaciones

El `account` de Binance es autoridad para walletBalance, marginBalance, availableBalance, unrealizedProfit y márgenes. V3 calcula capital asignado, Bot Equity y risk basis propios. Exposición externa reduce la disponibilidad para seguridad; jamás se atribuye a la performance V3 ni se puede modificar por funciones de ejecución con guard de ownership. `positionRisk` es autoridad para cantidad/side; `Order`/`Fill`/client ID preservan propiedad e historia. Una comisión de otro asset nunca se suma como USDC/USDT. Una tasa de conversión futura sólo es válida si guarda asset par, timestamp del fill, fuente y referencia; hoy no hay proveedor histórico configurado, por lo que BNB queda pendiente de valuación. Funding LIVE viene de income, deduplicado por `tranId`; la paginación mantiene el timestamp límite y falla cerrada si Binance devuelve una página indistinguible.

Se añadieron eventos `BINANCE_REQUEST_AUDIT` para POST/confirmación de órdenes con operación, endpoint lógico, símbolo, IDs, estado, duración, retries y código; no contienen secreto, signature ni headers. La clasificación nueva distingue valuación pendiente, fills incompletos, exposición no protegida y estado de orden incierto. No hay una taxonomía uniforme completa para todos los errores REST históricos; algunos siguen como `ENGINE_FAILURE`. La política conservadora sigue siendo bloquear entradas cuando no se puede demostrar estado exchange/financiero.

## Matriz de validación

| Comprobación | Alcance |
| --- | --- |
| Cuenta/balance/positionRisk/openOrders/allOrders/userTrades/income/brackets/exchangeInfo/commissionRate/positionMode SOLUSDC | READ ONLY contra Binance real, snapshots locales privados; sin exposición activa en la observación |
| Idempotencia de ENTRY por intent/client ID, fills múltiples y parciales, comisión misma/distinta moneda, valor histórico presente/ausente, SL/TP confirmados/fallidos, flatten simulado, recuperación flat, configuración por modo, filtros, funding y capital | Mocks/fixtures y tests permanentes; **no demuestran** comportamiento de writes reales |
| Margin/leverage real, ENTRY/SL/TP nuevo, parcial, BE/trailing, reemplazo de stop, failover/restart con exposición real, rechazo/rate-limit/timeout de escritura real | **REQUIERE VALIDACIÓN LIVE AUTORIZADA** con plan de riesgo y supervisión; no ejecutado |
| Cuantización en todos los símbolos y filtros cambiantes, funding mezclado en contratos con intervención externa, historial >1000 trades, disponibilidad operativa de quote histórico BNB/USDC | Límites conocidos; mantienen bloqueo o requieren auditoría adicional antes de declarar producción segura |

No hay migración: comisión nativa ya cabe en `Fill`; estado/conversión se guarda en JSON `Position.thesis`. El restart es necesario para cargar los cambios de backend; **no se hizo**. Antes de autorizarlo, revisar diff y tomar otra captura READ ONLY de cuenta, posiciones y órdenes; después del restart, sólo reconciliar y comprobar health, sin pulsar START. La validación LIVE posterior requiere aprobación separada.
