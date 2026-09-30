# LIVE autónomo: seguridad y alcance

LIVE usa dinero real. Por defecto `LIVE_AUTONOMOUS_ENABLED=false`. Seleccionar el contexto LIVE exige confirmación y sólo consulta Binance; no habilita órdenes. START LIVE tiene sus propios gates y confirmación de dinero real. Antes de permitir entradas, V3 verifica credenciales, Futures account, posición mode, REST y reconciliación. El modo de órdenes autónomas actual requiere ONE-WAY e ISOLATED. HEDGE se bloquea para ejecución automática.

Las posiciones externas se importan como `managedByBot=false`: se muestran en lectura, junto con SL/TP detectados por símbolo, lado, `positionSide`, tipo y condición `reduceOnly`/`closePosition`. Una cantidad similar no basta para confirmar protección. No se cancelan, modifican ni cierran. Una externa en el contrato propuesto bloquea esa entrada; las demás se evalúan por exposición de cuenta, dirección, correlación y disponibilidad Binance. Una externa sin TP/SL no bloquea simplemente por existir: se utiliza una estimación conservadora de exposición, claramente identificada. Sólo posiciones **propias V3** sin reconciliar/protección bloquean el requisito de protección del preflight. PAPER es un contexto independiente: para consultarlo debe cambiar explícitamente de modo. No se muestran datos de ambos modos juntos.

Una entrada LIVE usa filtros y leverage brackets reales, cantidad cuantizada, clientOrderId persistente, MARKET, confirmación REST, precio/cantidad reales, segunda validación post-fill, Stop primero y luego Take Profit condicionales confirmados. Ante timeout consulta por clientOrderId y nunca reintenta POST a ciegas. Si el fill rompe un hard limit o queda sin protección, intenta cierre reduce-only y deja `RECONCILING` para revisión. STOP/PAUSE no cancelan SL/TP Binance.

La arquitectura de salida incluye parcial reduce-only, reemplazo seguro de Stop para break-even/trailing y cierre reduce-only por time stop. Cada acción se confirma por REST y sólo afecta posiciones `managedByBot=true`. La reconciliación persiste fills, comisión, realized PnL y funding; una posición externa permanece read-only.

Un cambio a `DEGRADED` bloquea entradas nuevas, pero no bloquea completar SL/TP o un cierre reduce-only de una posición propia ya abierta. Las protecciones detectadas en posiciones importadas se identifican por tipo y lado de cierre; un Stop Loss que ya quedó por encima del precio de entrada (por ejemplo, tras moverlo a beneficio) sigue siendo reconocido como Stop Loss.

`LIVE_AUTONOMOUS_ENABLED=false` es el valor por defecto. Entrada/protección/partial/replace reales necesitan autorización y validación separadas en la cuenta del operador; un mock o diagnóstico read-only no certifica ejecución real. Configuración → Preparación LIVE distingue servidor deshabilitado de fallas de credenciales y de saldo insuficiente. El capital asignado se valida contra availableBalance de la stablecoin, no contra wallet total. En un ejemplo mock, available=1.250 permite 1.000 y rechaza 1.500; no son datos de una cuenta real. R de una importada sin riesgo inicial fiable se muestra —, no se deduce del fallback conservador de exposición. No publique diagnósticos locales de Binance sin revisión. Consulte [consolidación](PRODUCT_CONSOLIDATION.md) y [mantenimiento](REPOSITORY_MAINTENANCE.md).

## Patrimonio, disponible y riesgo externo

- **Patrimonio Binance**: `marginBalance` de `assets[]` para la stablecoin elegida; si falta, `walletBalance + unrealizedProfit`. Incluye el efecto de posiciones propias y externas. No representa margen libre.
- **Disponible Binance**: `availableBalance` de ese mismo asset. Binance ya contempla margen y obligaciones externas; V3 no vuelve a descontarlos.
- **Capital asignado V3**: autorización del usuario, limitada por saldo utilizable. Configurar 7 con disponible 7,22 es válido; configurar 10 no lo es.
- **Disponible V3 (cash)**: `max(0,realizedCapital-reservaV3)`, donde `realizedCapital=max(0,min(authorizedCapital,realizedBotEquity,walletBalance))`. Reserva=`sum(entryPrice*remainingQuantity/leverage)`. No incorpora flotante. **Utilizable**=`max(0,min(DisponibleV3,capitalEfectivo-usedMarginV3,availableBalance))`; capital efectivo=`max(0,min(realizedCapital,botEquity,accountEquity))`. La reserva a entrada y el margen nativo son cifras distintas. [Fuente única](CAPITAL_MANAGEMENT.md).
- **Riesgo V3**: suma de `plannedRiskUsd` exclusivamente de posiciones propias. Externas no consumen el número máximo de posiciones V3 ni su concentración por estrategia, ni generan R propio/performance.
- **Exposición externa**: notional, margen, PnL externo y riesgo estimado separados. El PnL externo afecta patrimonio Binance, nunca PnL V3.

Con un SL realmente confirmado por REST y del lado correcto del mark: `riesgoExternoEstimado = |mark - stop| × cantidad`. Sin SL verificado se conserva el proxy existente de `5% × notional`; **no es una pérdida máxima garantizada**. El detalle identifica la fuente, advertencias, liquidación y protecciones consultadas. Un stop inconsistente o buffer de liquidación insuficiente bloquea nuevas entradas por seguridad.

La seguridad de cuenta usa los porcentajes ya configurados, sin modificarlos: `límiteCuenta = patrimonioBinance × maxTotalOpenRiskPct / 100`. Si riesgo externo estimado + riesgo propio alcanza ese límite, motivo `EXTERNAL_EXPOSURE`. El límite **propio** sigue siendo `riskBasisV3 × maxTotalOpenRiskPct / 100`; agotarlo devuelve `MAX_V3_OPEN_RISK`. Dirección y correlación tienen presupuestos propios V3 y presupuestos de cuenta separados, con la misma política porcentual. Una oportunidad se limita al remanente de ambos; datos de correlación insuficientes mantienen la hipótesis conservadora existente para el mismo lado.

Otros motivos precisos: `INSUFFICIENT_BINANCE_AVAILABLE`, `EXTERNAL_POSITION_CONFLICT`, `DIRECTIONAL_EXPOSURE`, `CORRELATED_EXTERNAL_EXPOSURE`, `DAILY_LOSS`, `WEEKLY_LOSS`, `MAX_DRAWDOWN`. Tener una externa compatible **no** bloquea LIVE automáticamente. El preflight muestra capital solicitado/disponible, evaluación externa, estados correcto/pendiente/bloqueado y número de requisitos cumplidos. START además exige habilitación explícita del servidor, confirmación de dinero real y datos frescos.

Un rechazo de START por política/capital/exposición mantiene el motor detenido y comunica `riskLockReason`; no inventa un fallo técnico `DEGRADED`. Fallas reales de DB/REST/reconciliación siguen degradando el subsistema. Salud del sistema y bloqueo financiero son estados distintos.

Al reiniciar en contexto LIVE con credenciales configuradas, la recuperación consulta la cuenta/posiciones/protecciones antes del primer dashboard. No espera al timer periódico para importar exposición externa y no envía órdenes. Un error de lectura se registra y el preflight sigue exigiendo confirmación REST fresca antes de permitir entradas.

Los antiguos runners de certificación y QA se retiraron del repositorio. `npm run doctor` es diagnóstico operativo, no certificación de ejecución LIVE.

La nueva suite permanente usa dobles unitarios y no envía órdenes: [mantenimiento](REPOSITORY_MAINTENANCE.md). LIVE conserva validación separada **NOT_TESTED_IN_THIS_ENVIRONMENT**. Las entradas nuevas guardan snapshot financiero inicial en thesis.initialExecution; reconciliación sólo cambia remainingQuantity, nocional/margen actuales y stop vigente. Quantity propia permanece inicial; al cerrar exposición/riesgo remanentes son cero y el detalle histórico usa evidencia de entrada/fills. Registros antiguos sin leverage inicial verificable muestran No disponible.
## Recuperación LIVE

LIVE nunca auto-reanuda nuevas entradas desde DEGRADED. Ownership perdido, reconciliación pendiente, órdenes inciertas y protección incompleta exigen revisión y START con preflight/reconciliación. Protecciones ya colocadas en Binance son independientes del proceso; la gestión local requiere conectividad y ownership. /health distingue infraestructura recuperada de autorización para entradas. La política PAPER no autoriza LIVE.

## Trazabilidad LIVE

La auditoría usa sólo órdenes propias `BOTV3_`, trades reconciliados, income de funding y snapshots confirmados. La reconciliación persiste fills idempotentes y eventos de funding identificados; no atribuye trades externos. Posiciones antiguas cuyo tamaño/leverage inicial fue sobrescrito y carecen de entry fills o snapshot confirmado muestran **No disponible**.
# Auditoría LIVE del 30/09/2026

Antes de cualquier START posterior al incidente `COMMISSION_CONVERSION_REQUIRED`, revisar [el informe de auditoría](LIVE_AUDIT_2026-09-30.md). El fill real puede cobrar comisión en BNB aun cuando SOLUSDC liquide en USDC. V3 conserva el importe/asset nativo, exige cotización histórica verificable para valorarlo y bloquea nuevas entradas si faltan fills o valuación. `OPEN_PROTECTED` requiere SL y TP confirmados en Binance. Un restart para cargar este cambio requiere autorización y reconciliación previa; ninguna prueba de esta auditoría envió órdenes LIVE.
