# Modo PAPER

Esta guía describe PAPER Futures V3 Pro. FX PAPER tiene capital, ledger e inventario propios y utiliza books Spot, sin velas ni score; consulte [Operación FX](fx-engine.md).

PAPER usa mercado Binance público real: universo, candles REST, WS 5m, RSI intravela, features, régimen, estrategias, score, portafolio y límites. Sólo fills/órdenes/balance/TP/SL son simulados y persistidos en MySQL. Cada entrada descuenta comisión; cada salida agrega comisión y slippage adverso. Se crean ENTRY/SL/TP simulados y una posición `OPEN_PROTECTED` con cantidad, nocional, margen, Stop y Target.

El wallet PAPER mantiene un único balance en la stablecoin configurada. Si se selecciona USDC, sólo se consideran contratos PERPETUAL cotizados y marginados en USDC, y todo capital/PnL se muestra en USDC. No se puede cambiar la moneda mientras el motor está activo o existen posiciones abiertas.

El motor gestiona varias posiciones PAPER por símbolo. Según la policy ejecuta hard Stop/Target, salida parcial, break-even con buffer de fees, trailing ATR/swing/R y time stop. Actualiza remaining quantity, órdenes, fills, fees, funding, PnL, riesgo restante, R, MFE y MAE sin crear trades separados en History. STOP/PAUSE impiden entradas pero mantienen WS en contratos abiertos. Tras reiniciar recupera posición, stop actual, parcial y trailing desde DB. Nunca ejecuta fills con precio stale.

El fill PAPER aplica slippage base más spread/liquidez/volatilidad. Después del fill se repiten todos los hard limits; si empeora el riesgo se registra `REJECTED_POST_FILL_RISK` y no nace una posición. La contabilidad multi-símbolo se serializa transaccionalmente para no perder actualizaciones de balance.

Entrada y salidas (incluyendo parcial, stop y time stop) comparten el modelo adverso `ADVERSE_PROXY_V1`: base + min(adaptiveMax, spread/100*0,35 + penalidad0,0003 si quoteVolume<50M + min(0,0005,ATR%/10000)). Cero adaptiveMax desactiva esa parte. Salidas usan metadata del último scan y ATR vigente; si no están disponibles usan contexto de entrada identificado como fallback. Es un proxy, no libro histórico ni certificación de fill durante stress. Fill guarda referencia/slippage; thesis.initialExecution y exitState.executionCosts por orderId/cantidad/timestamp conservan los inputs del modelo en cada salida, además del último costo.

Antes de ejecutar, preparePaperPlan reserva comisión de entrada y pérdida inmediata por precio adverso dentro de los mismos caps; reduce cantidad, nunca amplía riesgo. Después repite validación post-fill, incluida fracción mínima del riesgo solicitado. Fees/slippage/gaps futuros no forman parte de 1R planificado al SL.

Funding HEAD ya usa intervalo de metadata (fallback8h), no8h fijo siempre. La tasa de entrada se mantiene para pagos posteriores y el precio utilizado es el observado al contabilizar; rateSource/estimated lo declaran. Cambios posteriores de tasa/intervalo y downtime siguen siendo limitaciones. No se fabrican ticks/fills ni funding exacto ausente. Research stress x1,5/x2 evalúa costos separadamente.

Al cerrar, margin/notional/remainingQuantity actuales pueden ser cero; el detalle prioriza entrada/salida y tamaño inicial confirmado. El remanente queda en evidencia avanzada. El historial antiguo se reconstruye sólo desde datos persistidos fiables; margen/leverage desconocidos no se inventan.

La herramienta **Prueba técnica PAPER** genera un LONG/SHORT con precio WS real y pasa por ranking, riesgo y ejecución PAPER. Omite el detector estratégico y el cooldown de reentrada de pruebas; respeta capital, exposición, lock y filtros. Verifica el circuito, no la rentabilidad. Sus operaciones se excluyen de Learning.

PAPER y LIVE son contextos independientes. En PAPER no se consulta ni se muestra la cuenta Binance privada, sus posiciones ni sus métricas financieras. Una posición LIVE externa no bloquea la simulación. Para consultar Binance se cambia explícitamente a LIVE con el motor detenido y sin posiciones propias abiertas.

Configuración → Reiniciar PAPER Futures elimina definitivamente la simulación Futures: posiciones, órdenes, fills, history, decisiones, oportunidades, reportes Research PAPER, snapshots, balances, locks, cooldowns, estadísticas y shadow PAPER. Requiere escribir `RESET PAPER`; si hay posiciones simuladas abiertas exige además aceptar su descarte. El nuevo capital inicializa saldo y presupuesto con el mismo importe y PnL/DD/costos en cero. No cancela ni modifica nada en Binance y no borra FX, LIVE, usuario ni secretos.

## Posiciones abiertas durante DEGRADED

DEGRADED bloquea nuevas entradas. Con lease y precio fresco, onTick sigue llamando ExitManager para hard SL, TP, partial, break-even, trailing, time stop, MFE/MAE, PnL y checkpoints. Funding y revaluación continúan por mantenimiento. No se simulan fills sin datos/DB. START y restart preservan posiciones y cooldowns: initialize recupera OPEN_PROTECTED y suscribe sus símbolos. [Estados y recuperación](../architecture/autonomous-engine.md).

## Gestión PAPER

Entrada, parcial y cierre quedan en Orders/Fills. `thesis.initialExecution` conserva cantidad, precio, nocional, margen, leverage y riesgo iniciales. `remainingQuantity/notional/margin/plannedRiskUsd/currentStop` describen lo que queda. Stop updates sólo se guardan cuando mejoran y se deduplican al presentarlos. Cada funding PAPER futuro guarda hora programada, importe, tasa, cantidad y precio observado; no se inventan pagos antiguos.

Tras restart, el detalle reconstruye apertura, parciales, BE, trailing, funding y cierre desde MySQL. No depende de memoria runtime ni escribe por tick para formar la timeline.

Cerrar todas pausa nuevas entradas y procesa sólo posiciones PAPER propias de la stablecoin activa, mediante el cierre manual y precios frescos existentes. No envía órdenes Binance. Un símbolo sin precio reciente devuelve error individual; los demás se procesan. El motor queda PAUSED y no reanuda automáticamente. [Protocolo](../reference/order-reconciliation.md#cierre-conjunto-manual).

Las comisiones PAPER ya están en la stablecoin simulada: Comisiones hoy muestra sólo su total, sin BNB ni equivalentes redundantes. Conserva tarifa y fills simulados existentes. [Lectura del detalle](../getting-started/user-manual.md#posiciones-y-detalle).

## V3 Pro productivo en PAPER

Futures PAPER ejecuta exclusivamente V3 Pro sobre mercado público, con señal/score/revalidación/riesgo/salidas iguales a LIVE. Fills, fees, slippage, funding y balance permanecen simulados. Cambiar de contexto no resetea la simulación.

PARTIAL_RUNNER utiliza ExitManager productivo: parcial una vez, BE y trailing hacia un TP distante de seguridad. Los milestones/excursiones se guardan en exitState; la recuperación usa el snapshot original. Costos o fill adverso pueden rechazar un setup idéntico que un fill diferente permitiría: esa diferencia pertenece a ejecución/post-fill.

---

[Volver al índice](../README.md)
