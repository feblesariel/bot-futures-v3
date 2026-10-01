# Comisiones LIVE

Una comisión confirmada en BNB u otro activo es un hecho contable normal. V3 conserva importe y moneda originales; el equivalente en USDT/USDC es una valoración derivada. Nunca suma unidades distintas ni sustituye la comisión Binance por una tarifa PAPER.

## Evidencia por fill

| Campo | Significado |
| --- | --- |
| `tradeId`, `orderId`, `fillTimestamp` | Identidad y momento de ejecución |
| `nativeAmount`, `nativeAsset` | Comisión primaria confirmada |
| `sourceAsset`, `targetAsset` | Monedas de origen y liquidación |
| `conversionRate`, `convertedAmount` | Tasa histórica y equivalente |
| `priceTimestamp`, `source`, `sourceType`, `interval` | Procedencia y convención |
| `symbol`, `conversionPath`, `reference` | Mercados y evidencia |
| `valuationStatus` | Valorada o pendiente |

`Fill.commission`/`commissionAsset` conserva evidencia nativa. `Position.thesis.commissionAccounting.commissions` conserva importes textuales y valoración por fill. Los alias históricos `amount`, `asset`, `executedAt` y `conversionPrice` siguen compatibles. Duplicados idénticos no suman dos veces; contradicciones bloquean contabilidad.

Cada fill utiliza su timestamp. Los nativos se agrupan sólo por activo; el total settlement reúne equivalentes valorados. Una comisión cero no necesita inventar una tasa.

## Fuente histórica

El proveedor usa Binance **Spot público**, sin ticker actual ni precio de derivado:

1. `GET /api/v3/exchangeInfo` verifica mercados y activos.
2. Prioriza par directo, luego inverso. Si no existen, busca un puente de dos mercados por USDT, USDC o BTC, en ese orden.
3. Cada tramo usa el cierre de la vela UTC 1m que contiene el fill, después de cerrar y con volumen/trades positivos.
4. Un puente exige el mismo minuto en ambos tramos. No presupone USDT = USDC.
5. Si existe par directo pero falla su precio histórico, mantiene PENDING sin cambiar silenciosamente de fuente.

`CLOSED_UTC_MINUTE_CLOSE` conserva la vela y referencia SHA-256. Es una aproximación histórica de hasta un minuto, no precio exacto al milisegundo ni una conversión ejecutada. Una valoración persistida válida se reutiliza aunque cambie el precio actual.

Ejemplo ilustrativo: `0.00001 BNB` con cierre histórico `600 USDT/BNB` equivale a `0.006 USDT`. Ambos importes permanecen diferenciados.

## Presentación en la stablecoin activa

La cifra principal suma equivalentes históricos de fees reales en `settlementAsset`, nunca unidades nativas ni estimate + actual. La card se titula Comisiones hoy y muestra dos decimales; un importe positivo menor a 0,01 se presenta como «< 0,01 USDT/USDC». Usa hasta dos líneas secundarias; Detalle del rendimiento conserva equivalentes con hasta ocho decimales y nativos originales. El redondeo visual no altera lo persistido.

| Caso ilustrativo | Valor principal | Desglose secundario |
| --- | --- | --- |
| Sólo USDT | 0,03 USDT | Ninguno |
| Sólo USDC | 0,02 USDC | Ninguno |
| BNB + USDT | 0,03 USDT | 0,00002941 BNB ≈ 0,0226 USDT · 0,0095 USDT |
| Sólo BNB, contexto USDC | 0,02 USDC | 0,000028 BNB ≈ 0,0218 USDC |
| Conversión incompleta | 0,02 USDT confirmados | Pendiente: 0,00000291 BNB |

No aparecen filas con importe cero. BNB es un caso habitual, no una restricción: la UI acepta cualquier activo validado. En USDC se prioriza BNBUSDC histórico; un bridge sólo utiliza mercados y evidencia ya verificados por el proveedor.

`commissionPresentation` proyecta `settlementAsset`, `total`, `confirmedTotal`, `valuationStatus` y `assets[]`. Cada asset contiene `nativeAmount`, `settlementEquivalent`, `confirmedSettlementEquivalent`, `pendingNativeAmount` y estado. El total definitivo es null si falta algún equivalente; reservas y estimaciones quedan fuera. Accounting publica `selected.commissionSummary`; el detalle utiliza `realizedResult.commissionSummary`. React formatea sin convertir ni sumar dinero.

Una vela aún abierta deja PENDING y el retry normal espera su cierre; no es un fallo de ejecución. Al completar la valoración, el siguiente refresh actualiza la cifra y habilita el neto definitivo. Fuentes, timestamps, tasa, camino y referencias por fill siguen en API y persistencia; no se renderizan como una sección avanzada del modal normal.

## Reserva provisional

Mientras falta conversión, `convertedAmount=null`. La reserva se registra aparte:

```text
provisionalAmount = notional ejecutado × tasa estimada LIVE
riskConvertedTotal = equivalentes valorados + reservas pendientes
```

La tasa procede del snapshot `liveFeeEstimate`: máximo entre tasa taker Binance y piso `liveFeeEstimatePct`. Si falta, se usa estimación LIVE de la policy histórica, default 0,06 %. `paperFeePct` sólo corresponde a PAPER.

Al valorar, el costo confirmado **sustituye** la reserva. No se suman ambos ni se descuentan otra vez del balance Binance. La reserva no garantiza el precio máximo de cualquier activo: si no puede reconstruirse o hay inconsistencia, se bloquean entradas. Ganancias pendientes no autorizan reinversión.

## Reintentos e idempotencia

PENDING conserva `attempts`, `lastAttemptAt`, `nextRetryAt` y código sanitizado. Reconciliation reintenta con backoff de 30 s, 60 s, 120 s, hasta 15 min. Estos datos sobreviven restart.

El proveedor tiene timeout 8 s, metadata TTL una hora y cache de 512 velas completas. Sólo consulta precios; no cambia posiciones, mueve stops ni envía órdenes. La reconciliación general mantiene sus funciones independientes de ejecución.

## Estados y métricas

Con fill, cantidad, exposición, ownership, SL/TP y reserva confirmados, `COMMISSION_VALUATION_PENDING` es warning. RUNNING puede coexistir con `accountingState=PARTIALLY_VALUED`. Esto no inicia automáticamente un motor detenido o degradado.

| Métrica | Durante PENDING |
| --- | --- |
| Wallet, margin balance y available Binance | Confirmados por Binance |
| Posición, mark, notional, margen, SL/TP y flotante | Disponibles |
| Riesgo estructural y cupos | Disponibles |
| Disponible, Utilizable y Risk Basis V3 | Reserva explícita; estimados |
| Gross realized PnL y funding confirmado | Disponibles |
| Comisión nativa | Disponible por activo |
| Fees settlement y neto exacto | Pendientes; no cero ficticio |
| Bot Equity exacto | Pendiente; cálculo de riesgo estimado |
| Learning y estadísticas netas | Excluyen operaciones pendientes |

Fills incompletos, exposición/protección incierta, ownership perdido, activo desconocido o contradicciones mantienen bloqueo. `ACCOUNTING_RESERVE_UNAVAILABLE`, `COMMISSION_ASSET_UNKNOWN`, `LIVE_ACCOUNTING_INVALID` y `ACCOUNTING_RISK_UNSAFE` son distintos de falta temporal de precio. Trades desaparecidos conservan evidencia y producen `FILL_UNKNOWN`.

Al completar una operación cerrada se invalida cache Learning y se habilita su neto. [Contabilidad](capital-management.md) y [Aprendizaje](../research/learning-engine.md).

## Diagnóstico y validación

Revise en lectura userTrades, IDs, nativos, timestamps y evidencia. Para PENDING consulte intentos y próximo retry. No cierre una posición para resolver valoración ni desactive pago BNB como workaround.

Los tests específicos cubren fuentes, errores, restart, reservas y safety con mocks. La persistencia y health tras restart requieren comprobación operativa; no certifican órdenes LIVE.

Esquemas oficiales: [Spot market data](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market) y [cuenta USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account).

---

[Volver al índice](../README.md)
