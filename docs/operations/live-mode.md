# Modo LIVE

Esta guía describe Futures V3 Pro. FX LIVE utiliza Binance Spot, ownership propio y su habilitación independiente `FX_LIVE_ENABLED`; consulte [Operación FX](fx-engine.md).

LIVE usa dinero real. Por defecto `LIVE_AUTONOMOUS_ENABLED=false`. Seleccionar el contexto LIVE exige confirmación y sólo consulta Binance; no habilita órdenes. START LIVE tiene sus propios gates y confirmación de dinero real. Antes de permitir entradas, V3 verifica credenciales, Futures account, posición mode, REST y reconciliación. El modo de órdenes autónomas actual requiere ONE-WAY, SINGLE-ASSET e ISOLATED. HEDGE se bloquea para ejecución automática.

Las posiciones externas se importan como `managedByBot=false`: se muestran en lectura, junto con SL/TP detectados por símbolo, lado, `positionSide`, tipo y condición `reduceOnly`/`closePosition`. Una cantidad similar no basta para confirmar protección. No se cancelan, modifican ni cierran. Una externa en el contrato propuesto bloquea esa entrada; las demás se evalúan por exposición de cuenta, dirección, correlación y disponibilidad Binance. Una externa sin TP/SL no bloquea simplemente por existir: se utiliza una estimación conservadora de exposición, claramente identificada. Sólo posiciones **propias V3** sin reconciliar/protección bloquean el requisito de protección del preflight. PAPER es un contexto independiente: para consultarlo debe cambiar explícitamente de modo. No se muestran datos de ambos modos juntos.

Una entrada LIVE usa filtros y leverage brackets reales, cantidad cuantizada, clientOrderId persistente, MARKET, confirmación REST, precio/cantidad reales, segunda validación post-fill, Stop primero y luego Take Profit condicionales confirmados. Ante timeout consulta por clientOrderId y nunca reintenta POST a ciegas. Si el fill rompe un hard limit o queda sin protección, intenta cierre reduce-only y deja `RECONCILING` para revisión. STOP/PAUSE no cancelan SL/TP Binance.

La arquitectura de salida incluye parcial reduce-only, reemplazo seguro de Stop para break-even/trailing y cierre reduce-only por time stop. Cada acción se confirma por REST y sólo afecta posiciones `managedByBot=true`. La reconciliación persiste fills, comisión, realized PnL y funding; una posición externa permanece read-only.

Un cambio a `DEGRADED` bloquea entradas nuevas, pero no bloquea completar SL/TP o un cierre reduce-only de una posición propia ya abierta. Las protecciones detectadas en posiciones importadas se identifican por tipo y lado de cierre; un Stop Loss que ya quedó por encima del precio de entrada (por ejemplo, tras moverlo a beneficio) sigue siendo reconocido como Stop Loss.

`LIVE_AUTONOMOUS_ENABLED=false` es el valor por defecto. Entrada/protección/partial/replace reales necesitan autorización y validación separadas en la cuenta del operador; un mock o diagnóstico read-only no certifica ejecución real. Configuración → Preparación LIVE distingue servidor deshabilitado de fallas de credenciales y de saldo insuficiente. El capital asignado se valida contra availableBalance de la stablecoin, no contra wallet total. En un ejemplo mock, available=1.250 permite 1.000 y rechaza 1.500; no son datos de una cuenta real. R de una importada sin riesgo inicial fiable se muestra —, no se deduce del fallback conservador de exposición. No publique diagnósticos locales de Binance sin revisión. Consulte [Arquitectura](../architecture/overview.md) y [mantenimiento](repository-maintenance.md).

## Patrimonio, disponible y riesgo externo

- **Patrimonio Binance**: `marginBalance` de `assets[]` para la stablecoin elegida; si falta, `walletBalance + unrealizedProfit`. Incluye el efecto de posiciones propias y externas. No representa margen libre.
- **Disponible Binance**: `availableBalance` de ese mismo asset. Binance ya contempla margen y obligaciones externas; V3 no vuelve a descontarlos.
- **Capital asignado V3**: autorización del usuario, limitada por saldo utilizable. Configurar 7 con disponible 7,22 es válido; configurar 10 no lo es.
- **Disponible V3 (cash)**: `max(0,realizedCapital-reservaV3)`, donde `realizedCapital=max(0,min(authorizedCapital,realizedBotEquity,walletBalance))`. Reserva=`sum(entryPrice*remainingQuantity/leverage)`. No incorpora flotante. **Utilizable**=`max(0,min(DisponibleV3,capitalEfectivo-usedMarginV3,availableBalance))`; capital efectivo=`max(0,min(realizedCapital,botEquity,accountEquity))`. La reserva a entrada y el margen nativo son cifras distintas. [Fuente única](../reference/capital-management.md).
- **Riesgo V3**: suma de `plannedRiskUsd` exclusivamente de posiciones propias. Externas no consumen el número máximo de posiciones V3 ni su concentración por estrategia, ni generan R propio/performance.
- **Exposición externa**: notional, margen, PnL externo y riesgo estimado separados. El PnL externo afecta patrimonio Binance, nunca PnL V3.

Con un SL realmente confirmado por REST y del lado correcto del mark: `riesgoExternoEstimado = |mark - stop| × cantidad`. Sin SL verificado se conserva el proxy existente de `5% × notional`; **no es una pérdida máxima garantizada**. El detalle identifica la fuente, advertencias, liquidación y protecciones consultadas. Un stop inconsistente o buffer de liquidación insuficiente bloquea nuevas entradas por seguridad.

La seguridad de cuenta usa los porcentajes ya configurados, sin modificarlos: `límiteCuenta = patrimonioBinance × maxTotalOpenRiskPct / 100`. Si riesgo externo estimado + riesgo propio alcanza ese límite, motivo `EXTERNAL_EXPOSURE`. El límite **propio** sigue siendo `riskBasisV3 × maxTotalOpenRiskPct / 100`; agotarlo devuelve `MAX_V3_OPEN_RISK`. Dirección y correlación tienen presupuestos propios V3 y presupuestos de cuenta separados, con la misma política porcentual. Una oportunidad se limita al remanente de ambos; datos de correlación insuficientes mantienen la hipótesis conservadora existente para el mismo lado.

Otros motivos precisos: `INSUFFICIENT_BINANCE_AVAILABLE`, `EXTERNAL_POSITION_CONFLICT`, `DIRECTIONAL_EXPOSURE`, `CORRELATED_EXTERNAL_EXPOSURE`, `DAILY_LOSS`, `WEEKLY_LOSS`, `MAX_DRAWDOWN`. Tener una externa compatible **no** bloquea LIVE automáticamente. El preflight muestra capital solicitado/disponible, evaluación externa, estados correcto/pendiente/bloqueado y número de requisitos cumplidos. START además exige habilitación explícita del servidor, confirmación de dinero real y datos frescos.

Un rechazo de START por política/capital/exposición mantiene el motor detenido y comunica `riskLockReason`; no inventa un fallo técnico `DEGRADED`. Fallas reales de DB/REST/reconciliación siguen degradando el subsistema. Salud del sistema y bloqueo financiero son estados distintos.

Al reiniciar en contexto LIVE con credenciales configuradas, la recuperación consulta la cuenta/posiciones/protecciones antes del primer dashboard. No espera al timer periódico para importar exposición externa y no envía órdenes. Un error de lectura se registra y el preflight sigue exigiendo confirmación REST fresca antes de permitir entradas.

Las pruebas aisladas y el procedimiento operativo se describen en [Mantenimiento](repository-maintenance.md). Las entradas nuevas guardan snapshot financiero inicial en thesis.initialExecution; reconciliación sólo cambia remainingQuantity, nocional/margen actuales y stop vigente. Quantity propia permanece inicial; al cerrar exposición/riesgo remanentes son cero y el detalle histórico usa evidencia de entrada/fills. Registros antiguos sin leverage inicial verificable muestran No disponible.

## Recuperación LIVE

Posiciones abiertas ofrece Cerrar todas con confirmación de símbolos y contexto. Pausa entradas antes del snapshot propio y reutiliza el cierre manual MARKET reduce-only. Excluye externas y otras monedas/modos. No reintenta una orden incierta ni reanuda entradas al terminar; informa resultados por símbolo. [Protocolo persistido](../reference/order-reconciliation.md#cierre-conjunto-manual).

LIVE puede auto-reanudar desde DEGRADED únicamente por MARKET_WS_STALE del componente MARKET_WS, después de validar mercado y todos los timeframes requeridos, DB/lease/ownership, reconciliación posterior al incidente, ejecución, fills, protecciones, exposición, contabilidad y riesgo. START permanece bloqueado durante AUTO_RECOVERY_PENDING. Ownership perdido, reconciliación pendiente, órdenes inciertas, BINANCE_FILL_UNKNOWN, protección incompleta y cualquier causa fuera de esa allowlist exigen intervención; una causa crítica posterior reemplaza al stale y no se auto-reanuda. Las comisiones conocidas pendientes de valoración pueden coexistir con recuperación si su reserva financiera es válida. Protecciones ya colocadas en Binance son independientes del proceso; la gestión local requiere conectividad y ownership. /health distingue infraestructura recuperada de autorización para entradas. La allowlist PAPER no amplía la de LIVE. Reiniciar Node deja entradas STOPPED.

## Trazabilidad LIVE

La trazabilidad utiliza órdenes propias `BOTV3_`, trades reconciliados, income de funding y snapshots confirmados. La reconciliación persiste fills idempotentes y eventos de funding identificados; no atribuye trades externos. Posiciones antiguas cuyo tamaño/leverage inicial fue sobrescrito y carecen de entry fills o snapshot confirmado muestran **No disponible**.

## Comisiones multi-activo LIVE

El proveedor público Spot valora cada fill con la vela UTC completa de 1m y conserva nativo, fuente, camino y evidencia. Una valoración pendiente no degrada por sí sola una exposición protegida con reserva válida; los netos exactos permanecen pendientes. No deshabilitar feeBurn como workaround. [Convención, estados y reintentos](../reference/live-commissions.md). La presentación prioriza el total equivalente en la moneda activa y conserva el desglose nativo bajo detalle; no altera native fees, Binance, balances ni protecciones.

## Compatibilidad V3 Pro y runner LIVE

Futures utiliza exclusivamente V3 Pro, sin selector. Instalar código no autoriza START. Signal/Regime/features/score/ranking/confirmación/revalidación/riesgo/ExitManager son compartidos con PAPER. Binance sigue siendo fuente de fills, fees multi-activo, funding, balance, filtros y exposición.

Runner es opcional y policy-versioned. Conserva Hard Stop obligatorio y añade TP distante de seguridad (default8R) mediante Algo Orders existentes. OPEN_PROTECTED continúa exigiendo SL+TP confirmados; no se introdujo ausencia de protección ni se relajó safety flatten. Parcial usa MARKET reduce-only existente, Stop replacement confirma antes de limpiar protección anterior, y reconciliación debe confirmar remanente antes de continuar. Client IDs, ownership, close-all, lease, accounting pending y BNB valuation mantienen sus controles. Las pruebas LIVE son mocks, no validación financiera del exchange real.

---

[Volver al índice](../README.md)
