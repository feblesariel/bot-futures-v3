# Cuenta, presupuesto y rendimiento del bot

Account Equity es el valor de toda la cuenta: PAPER balance más PnL flotante; LIVE marginBalance Binance de la stablecoin seleccionada.

Allocated Capital es un techo autorizado de gasto, no depósito, retiro, ganancia ni pérdida. La parte de Binance no asignada nunca entra en drawdown del bot.

Bot Equity = initialBotEquity + sum(netPnl propio V3) + sum(unrealizedPnl propio V3). Net PnL incluye comisiones, funding, parciales y fees de posiciones abiertas. Externas quedan fuera de esta curva.

Available Capital = max(0,min(authorizedCapital,botEquity,accountEquity) − usedMarginV3), limitado por accountAvailable. authorizedCapital es allocation más beneficio neto realizado autorizado para reinversión. Riesgo disponible = maxTotalOpenRiskPct*riskBasis/100 − openRisk; es otro presupuesto. Externas consumen available Binance y exposición, sin restar dos veces su margen al presupuesto V3.

## First run y cambios administrativos

Capital inicial PAPER 1.500 USDC inicializa balance, initial equity, allocation y high-water mark en 1.500, PnL/DD/pérdidas cero. No existe saldo financiero 5000 antes del onboarding; 5000 del formulario es sólo una propuesta editable.

En LIVE, guardar allocatedCapital después no cambia balance, Bot Equity, history ni picos. En la UI PAPER ya no se configura un techo financiero aparte: el presupuesto es el capital inicial PAPER; para cambiarlo se usa Reiniciar PAPER, no guardar límites de riesgo. Se registra CAPITAL_ALLOCATION_CHANGE con antes/después. Neutralización exacta: no sumar ni restar ese cambio de límite de gasto a la curva económica. No se reescala rendimiento histórico. Aumentar techo no aporta dinero a initialBotEquity: financiar cuenta iniciada requiere mecanismo explícito futuro o nuevo período PAPER confirmado.

Reiniciar PAPER es un RESET TOTAL: STOPPED, confirmación literal `RESET PAPER` y aceptación adicional si se descartan posiciones PAPER abiertas. Borra el dataset PAPER completo y reinicia saldo, asignación, initial/peak, bases, locks y Champion/Challenger PAPER. No conserva history/Orders/Fills del experimento anterior. LIVE queda intacto. La generación identifica la nueva cuenta, no un archivo visible de la anterior.

La UI PAPER muestra Capital PAPER, Disponible, PnL y Riesgo; no obliga a distinguir las variables contables internas. En LIVE sí se separan saldo Binance, capital autorizado a V3 y disponible para V3. Las políticas y monedas de cada modo se conservan por separado. Al migrar no se sobrescriben balances ni ledgers existentes: sólo un reset explícito elimina datos.

Cambiar USDC/USDT exige STOPPED y sin posiciones. PAPER cambia denominación ficticia a 1:1, preservando curva, bases/pico/locks; no simula conversión real ni ganancia FX. PAPER_SETTLEMENT_CHANGE registra transición y se invalidan oportunidades anteriores. LIVE usa ledger independiente por stablecoin, sin convertir dinero real.

## Drawdown y períodos

```
peakBotEquity = max(initialBotEquity,peakPersistido,botEquityActual)
drawdownPct = peak>0 ? max(0,peak-botEquity)/peak*100 : 0
dailyPnl = botEquity-dailyStartBotEquity
dailyLossPct = dailyStart>0 ? max(0,-dailyPnl)/dailyStart*100 : 0
weeklyPnl = botEquity-weeklyStartBotEquity
weeklyLossPct = weeklyStart>0 ? max(0,-weeklyPnl)/weeklyStart*100 : 0
```

FinancialAccounts persiste bases por mode:asset. Día UTC, semana lunes UTC. Allocation no cambia bases. Límites incluyen flotante propio/fees, no solamente cierres. Locks diarios/semanales se mantienen hasta rollover; DD puede desbloquear al recuperar. Backend indica DAILY_LOSS/WEEKLY_LOSS/MAX_DRAWDOWN/MAX_V3_OPEN_RISK/INSUFFICIENT_CAPITAL y valores exactos. En LIVE también distingue INSUFFICIENT_BINANCE_AVAILABLE y EXTERNAL_EXPOSURE: la exposición externa no se suma al riesgo abierto propio V3. [Definiciones y límites de cuenta](LIVE_MODE.md#patrimonio-disponible-y-riesgo-externo).

Rollover usa último equity observado. Downtime que cruza medianoche no permite recuperar exactamente el mark de esa medianoche; migración reconstruye parte de cierres guardados. No se inventa precisión histórica.

System Health no pasa UNSAFE por pérdidas. STOPPED sin mercado requerido es READY; lock financiero puede coexistir con HEALTHY. UNSAFE indica integridad/protección, DEGRADED problemas técnicos.

Centro de mando y reporte diario usan dailyStartBotEquity real del ledger, no una base inferida restando los trades cerrados al equity actual. “PnL de hoy (con flotante)” incluye variación económica y costes; las estadísticas de cierres, R y 7/30 días siguen siendo de trades cerrados. Así no se confunden resultados realizados con mark-to-market.

Risk basis=capital operativo; OFF añade cap initialBotEquity. El porcentaje máximo de riesgo, leverage y límites de cartera no cambian al reinvertir.

## Reinversión OFF / AUTOMATIC / MANUAL

Beneficio elegible=max(0,sum(netPnl propio V3)), incluido funding y comisiones registrados, excluido el flotante y cualquier posición externa. AUTOMATIC autoriza ese beneficio; OFF autoriza cero; MANUAL autoriza min(beneficio elegible, importe acumulado aprobado explícitamente). Capital autorizado=allocatedCapital+beneficio reinvertido efectivo. Capital operativo=max(0,min(capital autorizado,Bot Equity,Account Equity)). Siempre se limita el disponible por margen propio y Disponible Binance.

Ejemplo MANUAL: beneficio 125, autorizado 75, pendiente 50. Si las pérdidas reducen beneficio a 20, la reinversión efectiva se reduce a 20. La autorización nunca genera un asiento de PnL ni reescala initial/peak/daily/weekly equity. La API exige STOPPED, modo MANUAL y beneficio realizado suficiente; registra PROFIT_REINVESTMENT_AUTHORIZED. Los datos permanecen separados por entorno y asset en FinancialAccounts.manualReinvestedProfit. El reset PAPER explícito pone la autorización a cero. La migración 014 agrega el campo sin modificar saldos o historia.

El booleano histórico autoCompound se interpreta como AUTOMATIC/OFF mientras no exista reinvestmentMode explícito; no se reescriben configuraciones existentes al arrancar. Una edición desde la nueva UI guarda la modalidad y el booleano compatible.

La validación post-fill también reserva comisión de entrada PAPER y deterioro inmediato de equity por fill adverso contra la referencia. Recalcula capital/base y rechaza si margen o riesgo superarían los mismos límites después de esos costos. Research utiliza esta misma validación. LIVE confirma primero SL/TP, después consulta los fills de la entry propia y su comisión real en userTrades; valida nuevamente el presupuesto neto antes de OPEN_PROTECTED. Si no puede confirmar fills/comisión o el neto viola límites, el flujo de error cierra exclusivamente la exposición propia comprobada. Una comisión en otro asset exige conversión confirmada; no se inventa una tarifa real usando la comisión PAPER.

## Migraciones financieras y de contexto

FinancialAccounts, paperInitialEquity, paperAccountStartedAt y paperGeneration se agregan sin borrar datos. Onboarding completo sin Position/Order/Fill PAPER se inicializa desde allocation. Con actividad conserva balance e infiere initial=balance−netPnL propio guardado. No se resetea por diferencia de números. Settlement histórico se etiqueta una vez, no con UPDATE masivo repetido.

011-v3-paper-default-zero quita el DEFAULT 5000 que conservaban columnas MySQL de instalaciones anteriores. Cambia sólo metadata (`ALTER COLUMN ... SET DEFAULT 0`), no valores existentes, history ni configuración de capital. Doctor verifica el default SQL además del modelo y la migración.

012 agrega modo explícito a snapshots, oportunidades, decisiones y eventos, y políticas/moneda/versiones por entorno. 013 alinea únicamente el presupuesto PAPER heredado al capital inicial simulado: no modifica balance, ledger, PnL, drawdown, history ni capital LIVE. Si PAPER está activo exige detenerlo antes de migrar. Se registra un evento administrativo cuando cambia ese presupuesto. Se comprobó en la instalación: saldo/initial/pico siguieron en 1.000 USDC mientras el techo antiguo de 5 pasó a 1.000; FinancialAccount LIVE quedó intacto. La API rechaza cambiar capital PAPER guardando configuración y dirige al reset explícito.

Detalles: [auditoría del motor](DECISION_ENGINE_AUDIT.md) y [consolidación de producto](PRODUCT_CONSOLIDATION.md).
