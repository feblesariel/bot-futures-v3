# Capital asignado

`allocatedCapital` es techo duro de margen operativo. El motor usa `capital = min(allocatedCapital, equity)`, resta margen abierto y nunca financia una operación con el resto de la cuenta. PAPER usa su balance simulado; LIVE usa el equity Futures consultado por REST.

Con `autoCompound=ON`, el riesgo se calcula sobre el capital operativo actual **hasta** el techo asignado. Tras pérdidas cae automáticamente; una recuperación permite crecer hasta ese techo. Con OFF se conserva el capital base para que ganancias no eleven el tamaño, pero las pérdidas siguen reduciendo tamaño para no sobreusar equity. No hay objetivo diario de ganancia.

El panel distingue equity, margen usado/libre y riesgo abierto/disponible. El PnL PAPER incluye comisión por fill y slippage base más ajuste acotado por spread, liquidez y volatilidad. Si Binance entrega tasa y próximo evento, PAPER aplica ese funding al cruzar el timestamp; no inventa tasas faltantes. El balance singleton se actualiza mediante una cola transaccional serial para evitar deadlocks entre símbolos concurrentes.
