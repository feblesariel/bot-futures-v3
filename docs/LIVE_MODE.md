# LIVE autónomo: seguridad y alcance

LIVE usa dinero real. Por defecto `LIVE_AUTONOMOUS_ENABLED=false`. Cambiar a LIVE y pulsar START exige confirmación. Antes de permitir entradas, V3 verifica credenciales, Futures account, posición mode, REST y reconciliación. El modo de órdenes autónomas actual requiere ONE-WAY e ISOLATED. HEDGE se bloquea para ejecución automática.

Las posiciones externas se importan como `managedByBot=false`: se muestran en lectura, junto con SL/TP detectados por símbolo, lado, `positionSide`, tipo y condición `reduceOnly`/`closePosition`. Una orden de cantidad similar sin condición de cierre no se presenta como protección confirmada. No se cancelan, modifican ni cierran. Por seguridad, mientras exista una posición externa u órdenes ajenas abiertas, el inicio autónomo LIVE queda bloqueado (riesgo/exposición no verificable). PAPER puede usarse simultáneamente.

Una entrada LIVE usa filtros y leverage brackets reales, cantidad cuantizada, clientOrderId persistente, MARKET, confirmación REST, precio/cantidad reales, segunda validación post-fill, Stop primero y luego Take Profit condicionales confirmados. Ante timeout consulta por clientOrderId y nunca reintenta POST a ciegas. Si el fill rompe un hard limit o queda sin protección, intenta cierre reduce-only y deja `RECONCILING` para revisión. STOP/PAUSE no cancelan SL/TP Binance.

La arquitectura de salida incluye parcial reduce-only, reemplazo seguro de Stop para break-even/trailing y cierre reduce-only por time stop. Cada acción se confirma por REST y sólo afecta posiciones `managedByBot=true`. La reconciliación persiste fills, comisión, realized PnL y funding; una posición externa permanece read-only.

Un cambio a `DEGRADED` bloquea entradas nuevas, pero no bloquea completar SL/TP o un cierre reduce-only de una posición propia ya abierta. Las protecciones detectadas en posiciones importadas se identifican por tipo y lado de cierre; un Stop Loss que ya quedó por encima del precio de entrada (por ejemplo, tras moverlo a beneficio) sigue siendo reconocido como Stop Loss.

**No se hicieron órdenes LIVE reales en el entorno de desarrollo.** `LIVE_AUTONOMOUS_ENABLED=false` sigue siendo el guard principal. Account, position mode, posiciones, conditional orders, exchange filters, leverage brackets, fills/funding y recovery deben validarse read-only contra su cuenta; entrada/protección/partial/replace necesitan una autorización separada y un entorno seguro. La UI muestra `PRIVATE_VALIDATION_REQUIRED` hasta entonces.
