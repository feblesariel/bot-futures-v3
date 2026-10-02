# Integración con Binance

Esta referencia describe Futures V3 Pro. El transporte Binance Spot y sus endpoints, filters, depth, comisiones y estados pertenecen al [FX Engine](../architecture/fx-engine.md), con preparación [operativa independiente](../operations/fx-engine.md).

Pipeline LIVE y fuentes utilizadas por `backend/src/services/binance.js`. El cliente Futures es `binance-api-node@0.13.10`. Las protecciones utilizan la API algo USD-M; la conversión de comisiones utiliza Spot público.

## Pipeline LIVE

| Etapa | Fuente o acción | Persistencia y condición |
| --- | --- | --- |
| Opportunity → selección → plan | Mercado, filtros, brackets y cuenta | Opportunity/Decision y presupuesto; no equivalen a fill |
| Preflight | Account, positionRisk, positionMode y órdenes abiertas | Capital, filtros, modo y ownership válidos; HEDGE bloquea ejecución |
| Posición → intent → client ID | Escritura local antes del POST | Position/Order con `BOTV3_<positionId>_<kind>` estable |
| Margin y leverage | Lectura; configuración si corresponde | Sólo contrato flat y ownership; nueva lectura de confirmación |
| ENTRY MARKET | POST order | Quantity canónica, side y client ID; respuesta incierta se consulta |
| Confirmación | GET order y userTrades | executedQty, avgPrice, trades y realizedPnl; parcial es exposición real |
| STOP → TAKE PROFIT | POST/GET algoOrder | Side opuesto, BOTH, closePosition, MARK_PRICE; confirmar ambos |
| Comisión y post-fill risk | Trades y valoración histórica | Nativos persistidos; reserva si falta conversión |
| OPEN_PROTECTED | Exposición y protecciones confirmadas | Ownership y estado exchange inequívocos |
| Parcial | Cierre reduce-only | Cantidad cuantizada, fills propios y tamaño inicial preservado |
| BE / trailing | Nuevo STOP → confirmar → cancelar anterior | Evitar ventana sin protección; Orders y ownership |
| Funding | Income `FUNDING_FEE` | Asiento real por tranId; no costo proyectado |
| Cierre y reconciliación | Posición, órdenes, trades e income | Flat actual y fills balanceados; historia conservada |
| Accounting y recovery | Account y ledger V3 | Sin segundo POST ENTRY; START requiere estado seguro |

## Endpoints

| Clase | Método y endpoint | Uso / parámetros relevantes |
| --- | --- | --- |
| PUBLIC | GET `/fapi/v1/time` | Reloj para firma |
| PUBLIC | GET `/fapi/v1/exchangeInfo` | Contratos, settlement y filtros |
| PUBLIC | GET `/fapi/v1/klines`; WS klines | symbol, interval, rango y límite |
| PUBLIC | GET `/fapi/v1/ticker/24hr`, `/fapi/v1/ticker/bookTicker` | Liquidez y spread |
| PUBLIC | GET `/fapi/v1/premiumIndex`, `/fapi/v1/fundingInfo`, `/fapi/v1/fundingRate` | Mark, proyección e historia pública |
| PUBLIC | GET Spot `/api/v3/exchangeInfo`, `/api/v3/klines` | Valoración histórica; no ejecución Futures |
| SIGNED READ | GET `/fapi/v2/account`, `/fapi/v2/positionRisk` | Balances, cantidad, margen y exposición |
| SIGNED READ | GET `/fapi/v1/positionSide/dual`, `/fapi/v1/leverageBracket`, `/fapi/v1/commissionRate` | Modo, límites y tasa futura estimada |
| SIGNED READ | GET `/fapi/v1/order`, `/fapi/v1/allOrders`, `/fapi/v1/openOrders` | symbol, origClientOrderId/orderId, rango y límite |
| SIGNED READ | GET `/fapi/v1/algoOrder`, `/fapi/v1/openAlgoOrders` | clientAlgoId/algoId; protecciones |
| SIGNED READ | GET `/fapi/v1/userTrades`, `/fapi/v1/income` | Fills/fees y funding; rangos y deduplicación |
| SIGNED READ | GET `/fapi/v1/feeBurn` | Diagnóstico pago BNB; no getter USD-M en este SDK |
| SIGNED WRITE | POST `/fapi/v1/order`, `/fapi/v1/algoOrder` | ENTRY/CLOSE/PARTIAL y STOP/TP |
| SIGNED WRITE | POST `/fapi/v1/marginType`, `/fapi/v1/leverage` | Configuración con guards |
| SIGNED WRITE | DELETE `/fapi/v1/order`, `/fapi/v1/algoOrder` | Cancelación propia verificada |

Los IDs regulares y algo son distintos. No sustituir endpoints por Portfolio Margin ni COIN-M. Wrapper y SDK instalado determinan la serialización efectiva.

## Timeouts, retries y errores

`signedTime` sincroniza reloj y las órdenes usan recvWindow 5000. Las lecturas Futures tienen deadline 12 s y hasta tres intentos para fallos temporales; `-1021` resync del reloj y 429/418/`-1003` limitan consultas. Un POST incierto consulta por client ID sin repetir el envío.

Una respuesta `-2013` no prueba por sí sola ausencia de orden. Rechazo determinista conserva `BINANCE_ORDER_REJECTED`; incertidumbre conserva `ORDER_UNCERTAIN`. [Reconciliación](order-reconciliation.md).

## Ownership, accounting y auditoría

Binance confirma exposición, fills, funding y balances. MySQL conserva intención e historia. Las externas no reciben gestión V3 ni cuentan como performance propia. Available Binance ya incluye obligaciones externas; no descontar dos veces su margen.

Income se deduplica por tranId y falla conservadoramente ante paginación ambigua. Comisión real viene de trades; commissionRate sólo estima costos futuros. [Capital](capital-management.md) y [Comisiones](live-commissions.md).

`BINANCE_REQUEST_AUDIT` registra operación, endpoint lógico, symbol, IDs, quantity, status, duración, retries y código. Nunca API secret, signature ni headers sensibles. Evidencia financiera permanece en Orders, Fills y thesis.

## Alcance de validación

Lecturas pueden comprobar cuenta, filtros y ejecuciones existentes. Mocks comprueban invariantes sin escribir en Binance. ENTRY, nuevas protecciones, parciales, reemplazo de stop y fallos durante escrituras requieren validación LIVE autorizada; no se prueban con build o lecturas.

Referencias oficiales: [USD-M account](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account), [USD-M trade](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade) y [SDK](https://github.com/ccxt/binance-api-node).

---

[Volver al índice](../README.md)
