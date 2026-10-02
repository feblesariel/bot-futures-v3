# Glosario

La interfaz incluye este glosario desde **Ayuda**. Estas definiciones describen el uso de V3; ninguna métrica aislada garantiza rentabilidad.

## Trading y riesgo

- **Margen**: garantía usada para sostener una posición. **Nocional**: exposición total.
- **Leverage**: relación entre exposición y margen; no reemplaza el Stop Loss ni aumenta el riesgo permitido.
- **R:R**: beneficio esperado relativo al riesgo inicial. **R**: resultado neto dividido por ese riesgo.
- **Capital asignado**: presupuesto inicial administrable. **Capital autorizado**: asignado más beneficio neto realizado reinvertible cuando ON. **Bot Equity**: patrimonio inicial más neto realizado y flotante propio. **Reserva V3**: margen comprometido; **Disponible V3**: cash realizado V3 menos reserva; **Utilizable**: capacidad limitada además por pérdidas flotantes y disponible de cuenta. Fórmulas completas en [Capital](capital-management.md).
- **Riesgo solicitado/autorizado**: presupuesto que la señal pide tras multiplicadores y riesgo concedido tras caps/capital/quantization/costos PAPER. **Fracción efectiva**: autorizado/solicitado; evita consumir un slot con riesgo residual, sin mínimo nocional absoluto.
- **Riesgo abierto total**: suma de pérdidas planificadas hasta Stop de todas las posiciones.
- **Drawdown**: caída desde el máximo de equity previo.
- **Correlación**: semejanza de movimientos entre mercados. **Exposición direccional**: riesgo acumulado LONG/SHORT.

## Mercado y estrategias

- **Top N**: contratos que reciben análisis multi-timeframe. **Active Watch**: contratos prioritarios con seguimiento WebSocket intravela.
- **Régimen**: tendencia alcista/bajista, lateral o sin dirección clara. Su confianza no es probabilidad de ganar.
- **Opportunity Score**: ranking explicable para comparar tesis; no es probabilidad de éxito.
- **RSI** mide momentum; **EMA** describe promedio/tendencia; **ATR** aproxima movimiento típico o volatilidad.
- **Reversión a la media** busca retorno desde un extremo en un rango. **Retroceso en tendencia** Pro exige corrección previa real, estructura autorizada, recovery y confirmación. **Ruptura/Momentum** exige rango, compresión, expansión ATR y calidad de vela.
- **Funding** es un pago periódico entre participantes; **spread** es la diferencia bid/ask; **slippage** es la diferencia entre precio esperado y fill.

## Performance y research

- **MFE/MAE**: máximo avance favorable/adverso mientras el trade estuvo abierto.
- **Profit Factor** en V3: suma de resultados netos positivos dividida por valor absoluto de los netos negativos; sin pérdidas es null, no rentabilidad infinita confirmada. **Expectancy**: resultado promedio observado.
- **Champion**: configuración vigente. **Challenger**: versión candidata. **Shadow**: decisiones hipotéticas con cero órdenes reales.
- **Backtest**: simulación histórica. **Walk-forward** de V3: evalúa una configuración fija en train y períodos posteriores OOS; no calibra ni promueve parámetros automáticamente.
- **Decay / half-life**: ponderación gradual que da más relevancia a evidencia reciente.
- **ESS**: tamaño efectivo por pesos (Kish); describe concentración de pesos, no independencia temporal. Contextos Learning superpuestos no crean trades nuevos.
- **Cantidad inicial / restante**: unidades confirmadas al abrir / unidades todavía expuestas. Al cerrar, restante es cero y la inicial se conserva.
- **Margen inicial / actual / liberado**: garantía confirmada al abrir / todavía reservada / diferencia liberada por reducción. Margen liberado no es PnL.
- **PnL realizado / no realizado**: resultado ya contabilizado por fills, fees y funding / valoración flotante de la cantidad restante.
- **Riesgo inicial / abierto**: pérdida planificada original al SL / distancia al stop vigente por cantidad restante. No incluye gaps ni costos futuros.
- **Parcial**: cierre de una fracción de la posición; libera margen, realiza PnL y reduce exposición.
- **Break-even (BE)**: mejora del stop hacia la entrada según el snapshot guardado; no garantiza resultado neto cero por costos o gaps.
- **Trailing**: actualización favorable del stop según la regla guardada; nunca debe ensancharlo.
- **Timeline de gestión**: secuencia de apertura, parciales, cambios de stop, funding, cierre y reconciliación basada sólo en evidencia persistida.

## Ejecución y contabilidad LIVE

- **Comisión nativa**: importe y commissionAsset exactos de userTrades.
- **Comisión valorada**: equivalente histórico con precio, fuente, referencia y timestamps conservados.
- **Comisiones confirmadas en settlement**: subtotal de equivalentes disponibles; con fees pendientes no es el total definitivo.
- **PnL neto definitivo**: realizado por precio menos comisiones valoradas más funding; pendiente cuando falta valoración.
- **SAFETY_FLATTEN_PROTECTION_UNCONFIRMED**: cierre de seguridad porque no se pudo demostrar protección Binance; distinto de Stop Loss o Take Profit.
- **COMMISSION_VALUATION_PENDING**: fee nativa confirmada sin equivalente; warning con reserva válida y ejecución protegida.
- **BINANCE_FILL_UNKNOWN**: trades incompletos; exige reconciliación y bloquea entradas.
- **Intent**: Order persistida antes del POST con clientOrderId estable.
- **OPEN_PROTECTED**: exposición propia con STOP y TAKE PROFIT confirmados.
- **ENTRY_FAILED**: intento definitivamente sin fill, distinto de una operación cerrada.
- **MANUAL_REVIEW_REQUIRED**: evidencia insuficiente tras deadline; mantiene bloqueo y reserva.
- **Reserva provisional**: estimación de seguridad, distinta de fee cobrada y neto exacto.
- **PARTIALLY_VALUED**: comisiones conocidas con equivalentes pendientes.
- **CLOSED_UTC_MINUTE_CLOSE**: cierre histórico Spot 1m del minuto del fill; no cotización exacta al milisegundo.
- **Conversion path**: mercados directos/inversos que justifican la tasa.

[Integración Binance](binance-api.md), [comisiones](live-commissions.md) y [reconciliación](order-reconciliation.md).

## Términos V3 Pro

| Término | Significado |
| --- | --- |
| V3 Pro | Único motor Futures productivo, PAPER/LIVE |
| Legacy V3 Base | Etiqueta de registros históricos; no es ejecutable |
| FX Engine | Arbitraje relativo Spot con capital/ledger independiente |
| Real pullback | Corrección previamente observada con profundidad/duración suficientes, antes del recovery |
| DETECTED / CONFIRMED / EXECUTABLE | Detectado / confirmación completa / tesis revalidada para admisión |
| Volume pace | Volumen relativo normalizado por tiempo de vela, desconocido antes del mínimo fiable |
| Relative ATR percentile | Percentil de ATR dividido por el close correspondiente de cada observación |
| Regime quality | Calidad continua de separación EMA/ATR y eficiencia; no probabilidad |
| Partial runner | Parcial, protección y trailing principal, con SL obligatorio y TP distante de seguridad |
| Reference target | Target tradicional usado en score/RR para no inflar calidad con el TP de seguridad |
| Cluster confidence | Intervalo bootstrap de bloques symbol-day; no garantiza independencia ni edge |
| Giveback R | Diferencia entre MFE R observado y R al precio de salida registrado |

---

[Volver al índice](../README.md)
