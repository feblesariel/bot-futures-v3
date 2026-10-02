# FX Engine · Binance Spot

FX y Futures V3 Pro son motores independientes dentro de V3 Trading Bot. Cada motor tiene su contexto PAPER/LIVE, capital, jobs, health y controles. Sólo comparten proceso, MySQL, autenticación, credenciales cifradas y el lease de proceso. Una falla Spot no cambia el estado de Futures; perder MySQL/lease bloquea ambos. FX nunca consulta ni transfiere capital Futures.

## Componentes y flujo

`backend/src/services/fx/` contiene policy, graph, book, market, math, inventory, store, opportunities, execution, engine, routes, spot y notifications. El adapter Spot encapsula transporte firmado y público; graph/math/execution admiten dobles de prueba. V1 implementa exclusivamente Binance Spot. No hay retiros, depósitos, P2P, otros venues ni señales direccionales.

```text
exchangeInfo + volumen público → MarketGraph
bookTicker + diff depth + snapshot REST → LocalBook
books + fees + ownership + policy → edge por profundidad
eligibilidad económica → preferencia de inventario → preflight
intent persistido → LIMIT IOC → fills → ledger → siguiente leg
fallo conocido → unwind protegido; resultado incierto → conciliación
```

Startup inicia únicamente un observador público. No asigna fondos ni inicia nuevos ciclos. El engine queda detenido después de reiniciar; las ejecuciones anteriormente autorizadas se concilian/recuperan cuando es seguro. PLAY confirmado autoriza bootstrap y autonomía. STOP bloquea nuevos ciclos, espera la ejecución activa y conserva el inventario. La preparación nunca reasigna dos veces la misma autorización.

## Graph y mercado

El graph descubre símbolos TRADING con permiso Spot y órdenes LIMIT. Crea SELL base→quote y BUY quote→base; nunca deduce orientación del nombre del símbolo. Núcleo: ARS/USDT/USDC. Los puentes permitidos necesitan mercado ARS y stablecoin, además de volumen USDT mínimo. Auto discovery opcional mantiene un máximo de ocho puentes. Se enumeran ciclos simples de tres o cuatro legs, sin repetir activos y con ARS más una stablecoin; máximo 300 rutas. Las conversiones y recovery usan paths de hasta dos legs. La búsqueda de tamaño por profundidad tiene un presupuesto fijo de intentos y nunca relaja fees, filtros o edge.

Una conexión combined escucha bookTicker y depth@100ms. Primero se conecta/bufferea, después obtiene snapshot de hasta 1.000 niveles. Descarta updates anteriores, verifica U/u contra lastUpdateId y reconstruye ante gaps. Recibe cantidades cero como eliminaciones. Staleness usa recepción y timestamp exchange, no last price. Un book de hasta 100 niveles por lado sirve para evaluar cantidades; no se extrapola profundidad fuera de esos niveles. Si no alcanza, la operación se rechaza.

REST tiene una cola propia, presupuesto conservador de 1.800 weight/min, control de headers/Retry-After y backoff. Discovery se refresca cada 15 minutos; WS se recicla antes de 24 horas y reconecta con backoff. Spot y Futures utilizan hosts y límites de mercado distintos; FX no crea loops REST por tick.

## Matemática y fees

Para una leg SELL se consume BID; BUY consume ASK. Cada leg cuantiza precio y cantidad y recorre profundidad dentro de un límite de slippage. La siguiente recibe la salida neta realmente simulada/ejecutada. Los residuos del activo inicial siguen siendo propios; residuos intermedios no fabrican beneficio esperado.

```text
grossEdgeBps = (producto de tasas top bid/ask - 1) × 10.000
costos ejecutables = diferencia entre salida top y salida por profundidad/fees/rounding
netEdgeBps = grossEdgeBps - costos ejecutables - executionBufferBps
expectedNetPnl = startAmount × netEdgeBps / 10.000
```

Se registran fees estimadas, slippage/rounding, bottleneck, tamaño, edades y buffer por separado. Min edge y beneficio esperado mínimo se aplican antes de la preferencia de inventario. El score Futures no participa en FX. Fair Value muestra bandas bid/ask directas y sintéticas; su diferencia no prueba ejecutabilidad.

PAPER usa una fee explícita de policy. LIVE consulta account/commission y permiso de API key mediante GET /sapi/v1/account/apiRestrictions: taker + buyer/seller de standard, tax y special. Cero sólo se utiliza cuando la cuenta lo informa. Fills conservan commission amount, commission asset y valoración derivada USDT. No se adopta una promoción como constante. Si el descuento Binance utilizaría BNB externo, LIVE se bloquea; una fee inesperada o no valorable conserva la reserva y requiere conciliación.

## Capital, ownership e inventario

El usuario autoriza una cantidad USDT-equivalent. PAPER crea ese saldo ficticio en USDT. LIVE verifica USDT Spot libre y reserva contablemente sólo la autorización. Ejemplo: 500 USDT personales y autorización 100 → owned FX 100, external 400. No se importan otros holdings como fondos del bot.

Bootstrap convierte owned USDT hacia ARS/USDC para aproximar un tercio por nodo en USDT-equivalent. Con 100 USDT se buscan aproximadamente 33,33 por activo; spreads, fees y filtros modifican cantidades y patrimonio final. Estos pesos son un default operativo, no una optimización económica.

Inventory distingue owned, reserved, available, in-flight/pending, dust y external. Cada settlement tiene deltas y saldos posteriores en ledger transaccional. La reserva acompaña los activos obtenidos y se libera únicamente al cerrar de forma segura. Las comisiones no pueden debitar holdings externos desde el ledger.

Entre oportunidades económicamente elegibles y cercanas en edge, se favorece el activo inicial deficitario. Esto cambia los pesos por el beneficio de ese ciclo; no convierte un arbitraje negativo en positivo. Desviación blanda activa conversión automática del nodo excedente al deficitario. Banda dura impide aumentar una desviación fuera del límite. Si la conversión no cumple costo/depth/filters/frescura, se registra BLOCKED y se espera. El costo conserva el valor del input núcleo no gastado por lotes; no lo confunde con una pérdida. La preparación exige cotizaciones simulables y filtros antes de asignar capital. Puentes no integran targets; material residual requiere recovery, dust queda identificado.

LIVE compara owned y el piso externo registrado al autorizar contra balances reales. Un débito externo material o fondos propios insuficientes bloquea nuevas operaciones. No inventa transferencias ni incorpora depósitos personales. La recuperación administrativa de movimientos externos requiere confirmación explícita y evidencia; nunca reduce owned para ocultar faltantes. La contabilidad de ownership no es una subcuenta Binance: operaciones manuales concurrentes pueden causar un incidente y deben reconciliarse.

## Ejecución y recuperación

Estados del engine: STOPPED, STARTING, RUNNING, STOPPING, DEGRADED. Estados del ciclo: PLANNED, LEG_N_SUBMITTED, LEG_N_FILLED, COMPLETED, RECOVERY_REQUIRED, RECOVERING, RECOVERED, FAILED_SAFE.

Intent y clientOrderId determinístico `fx_…` se guardan antes del único POST. LIMIT IOC protege precio. No hay retry ciego: timeout/5xx consulta por origClientOrderId y obtiene myTrades; si la ausencia sigue siendo ambigua conserva UNKNOWN, reservas e incidente. Un rechazo definitivo sin fills permite FAILED_SAFE. La ejecución consulta comisiones y filtros de cuenta, valida PRICE_FILTER, LOT_SIZE, NOTIONAL/MIN_NOTIONAL, límites por cuenta y PERCENT_PRICE con avgPrice. La preflight vuelve a evaluar edge justo antes del primer envío. Después de cada fill reevalúa el tail y usa cantidad neta real.

PAPER consume libros públicos al planear y otra vez después de latencia configurable, con slippage adverso, fills parciales, fees y residuos. No necesita claves privadas. LIVE confirma trades antes de accounting; una evidencia incompleta no se considera beneficio realizado.

Una leg fallida determina holdings residuales y busca una conversión protegida hacia núcleo dentro de los límites de costo y notional. Recovery tiene legs/fills propios y costo separado; el neto incluye pérdidas. Si no puede hacerlo sin superar límites, conserva RECOVERY_REQUIRED y bloquea nuevos ciclos. No se fuerza MARKET: V1 ejecuta recovery protegido; la opción de emergency market no activa una ruta de ejecución MARKET automática.

Restart consulta órdenes pendientes antes de cualquier recovery y jamás repite el bootstrap o POST ambiguo. Una intención PAPER sin resultado persistido exige revisión segura. Recovery continúa con secuencias nuevas después de las legs conciliadas; el límite de 24 órdenes por ciclo impide bucles de recuperación sin límite. Su costo se reconstruye desde cada leg/fill y la valoración guardada antes de enviarla, incluso después de una interrupción. Fees se muestran por separado para evitar doble cómputo. Reconciliar consulta primero órdenes propias; sólo después permite reconocer cambios externos con owned respaldado y recuperar exposición. No vuelve a PLAY automáticamente.

## Contabilidad y persistencia

Tablas nuevas: FxConfigurations, FxEngineStates, FxInventories, FxOpportunities, FxCycles, FxLegs, FxOrders, FxFills, FxLedgerEvents, FxRebalances, FxIncidents. Contexto mode explícito en cada entidad; órdenes indican venue BINANCE_SPOT y ownership FX. DECIMAL(36,12), arithmetic Decimal y transacciones protegen saldo/reservas. IDs y request keys únicos permiten idempotencia.

Cada ciclo conserva EXPECTED separado de ACTUAL: capital inicial/final, gross, fees, slippage, recovery cost, net USDT-equivalent, edge real y duración. El neto compara holdings núcleo con valoración ejecutable fija al inicio; residuos puente clasificados dust quedan excluidos del beneficio. Esto es una convención contable explícita, no una conversión realizada de cada residuo a USDT. Bootstrap/rebalance/unwind tienen costos de conversión, separados del PnL de arbitraje. Estadísticas agregan todos los ciclos cerrados del contexto; la UI reciente pagina y no determina los totales.

Oportunidades se deduplican por routeKey y contexto. Ticks equivalentes no escriben; cambios materiales conservan un historial acotado de 16 observaciones. Estados terminales son inmutables. Evidence incluye los tres primeros niveles por lado, niveles realmente consumidos en la simulación, update IDs, fees, tamaño, inventario y policy relevante, con presupuesto estricto de 8 KB. Límite global: seis filas nuevas y 30 actualizaciones materiales por minuto. No se persiste un book por tick ni megabytes repetitivos. Con evidence de 2–4 KB, el techo teórico de nuevas filas es 0,72–1,44 MB/h antes de índices; 8 KB permite 2,88 MB/h. Ejecuciones/fills reales se conservan aparte como evidencia financiera.

La migración 016 crea exclusivamente estas tablas/índices y los dos contextos detenidos sin fondos. El migrador custom no ofrece rollback destructivo; se puede repetir y verificar sin alterar historia financiera.

## Fuentes oficiales

- [Binance Spot REST API](https://github.com/binance/binance-spot-api-docs/blob/master/rest-api.md): exchangeInfo, account, order, myTrades, commission, myFilters y manejo de timeout.
- [Spot WebSocket Streams](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md): bookTicker, diff depth y procedimiento de libro local.
- [Spot filters](https://github.com/binance/binance-spot-api-docs/blob/master/filters.md).
- [Commission FAQ](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/commission_faq.md).

[Operación y configuración FX](../operations/fx-engine.md) · [Volver al índice](../README.md)
