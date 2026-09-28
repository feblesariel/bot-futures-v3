# PAPER autónomo

PAPER usa mercado Binance público real: universo, candles REST, WS 5m, RSI intravela, features, régimen, estrategias, score, cartera y límites. Sólo fills/órdenes/balance/TP/SL son simulados y persistidos en MySQL. Cada entrada descuenta comisión; cada salida agrega comisión y slippage adverso. Se crean ENTRY/SL/TP simulados y una posición `OPEN_PROTECTED` con cantidad, nocional, margen, Stop y Target.

El wallet PAPER mantiene un único balance en la stablecoin configurada. Si se selecciona USDC, sólo se consideran contratos PERPETUAL cotizados y marginados en USDC, y todo capital/PnL se muestra en USDC. No se puede cambiar la moneda mientras el motor está activo o existen posiciones abiertas.

El motor gestiona varias posiciones PAPER por símbolo. Según la policy ejecuta hard Stop/Target, salida parcial, break-even con buffer de fees, trailing ATR/swing/R y time stop. Actualiza remaining quantity, órdenes, fills, fees, funding, PnL, riesgo restante, R, MFE y MAE sin crear trades separados en History. STOP/PAUSE impiden entradas pero mantienen WS en contratos abiertos. Tras reiniciar recupera posición, stop actual, parcial y trailing desde DB. Nunca ejecuta fills con precio stale.

El fill PAPER aplica slippage base más spread/liquidez/volatilidad. Después del fill se repiten todos los hard limits; si empeora el riesgo se registra `REJECTED_POST_FILL_RISK` y no nace una posición. La contabilidad multi-símbolo se serializa transaccionalmente para no perder actualizaciones de balance.

La herramienta **Prueba técnica PAPER** genera un LONG/SHORT con precio WS real y pasa por ranking, riesgo y ejecución PAPER. Omite el detector estratégico y el cooldown de reentrada de pruebas; respeta capital, exposición, lock y filtros. Es útil para verificar el circuito, no para evaluar rentabilidad. `npm run smoke:paper-api` requiere variables explícitas y una base aislada; crea y cierra operaciones ficticias.

PAPER y LIVE son contextos independientes. En PAPER no se consulta ni se muestra la cuenta Binance privada, sus posiciones ni sus métricas financieras. Una posición LIVE externa no bloquea la simulación. Para consultar Binance se cambia explícitamente a LIVE con el motor detenido y sin posiciones propias abiertas.

Configuración → Reiniciar PAPER elimina definitivamente toda la simulación: posiciones, órdenes, fills, history, decisiones, oportunidades, reportes Research PAPER, snapshots, balances, locks, cooldowns, estadísticas y shadow PAPER. Requiere escribir `RESET PAPER`; si hay posiciones simuladas abiertas exige además aceptar su descarte. El nuevo capital inicializa saldo y presupuesto con el mismo importe y PnL/DD/costos en cero. No cancela ni modifica nada en Binance y no borra LIVE, usuario ni secretos.
