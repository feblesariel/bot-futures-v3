# Cuenta, presupuesto y rendimiento del bot

Account Equity es el valor de toda la cuenta: PAPER balance más PnL flotante; LIVE marginBalance Binance de la stablecoin seleccionada.

Allocated Capital es un techo autorizado de gasto, no depósito, retiro, ganancia ni pérdida. La parte de Binance no asignada nunca entra en drawdown del bot.

Bot Equity = initialBotEquity + sum(netPnl propio V3) + sum(unrealizedPnl propio V3). Net PnL incluye comisiones, funding, parciales y fees de posiciones abiertas. Externas quedan fuera de esta curva.

realizedBotEquity = initialBotEquity + sum(netPnl propio realizado). authorizedCapital = allocation + max(0,beneficio neto realizado) si reinversión ON; OFF mantiene allocation. realizedCapital = max(0,min(authorizedCapital,realizedBotEquity,walletBalance)). Reserva V3 = sum(entryPrice × remainingQuantity / leverage): cambia con fills, parciales/cierres o cambios reales de leverage, no con mark. Disponible V3 (cash) = max(0,realizedCapital − reserva V3): no incluye flotante. Capital efectivo = max(0,min(realizedCapital,botEquity,accountEquity)); margen utilizable = max(0,min(cash,capital efectivo − usedMarginV3,accountAvailable)). usedMarginV3 conserva el margen nativo/reconciliado, que puede revaluarse con mark en LIVE. Las pérdidas flotantes y Binance disponible restringen seguridad sin convertirse en eventos de cash. Si cash=1.000 y Binance disponible=800, se limita a 800, no se bloquea todo el bot por la mera diferencia. Riesgo disponible = maxTotalOpenRiskPct*riskBasis/100 − openRisk; es otro presupuesto. Externas consumen available Binance y exposición, sin restar dos veces su margen al presupuesto V3.

## First run y cambios administrativos

Capital inicial PAPER 1.500 USDC inicializa balance, initial equity, allocation y high-water mark en 1.500, PnL/DD/pérdidas cero. No existe saldo financiero 5000 antes del onboarding; 5000 del formulario es sólo una propuesta editable.

En LIVE, guardar allocatedCapital después no cambia balance, Bot Equity, history ni picos. En la UI PAPER ya no se configura un techo financiero aparte: el presupuesto es el capital inicial PAPER; para cambiarlo se usa Reiniciar PAPER, no guardar límites de riesgo. Se registra CAPITAL_ALLOCATION_CHANGE con antes/después. Neutralización exacta: no sumar ni restar ese cambio de límite de gasto a la curva económica. No se reescala rendimiento histórico. Aumentar techo no aporta dinero a initialBotEquity: financiar cuenta iniciada requiere mecanismo explícito futuro o nuevo período PAPER confirmado.

Reiniciar PAPER es un RESET TOTAL: STOPPED, confirmación literal `RESET PAPER` y aceptación adicional si se descartan posiciones PAPER abiertas. Borra el dataset PAPER completo y reinicia saldo, asignación, initial/peak, bases, locks y Champion/Challenger PAPER. No conserva history/Orders/Fills del experimento anterior. LIVE queda intacto. La generación identifica la nueva cuenta, no un archivo visible de la anterior.

Centro de mando presenta Balance de margen, Disponible V3 (cash), PnL no realizado V3 y PnL realizado hoy V3. Si restricciones de seguridad reducen el margen utilizable, se indica aparte. Cartera conserva Saldo disponible de la cuenta: es otra cifra y puede variar con flotante. Las políticas y monedas de cada modo se conservan por separado. No se sobrescriben balances ni ledgers existentes: sólo un reset explícito elimina datos.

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

La variación patrimonial diaria usa dailyStartBotEquity real del ledger, no una base inferida restando trades cerrados al equity actual. Se mantiene en Detalle del rendimiento y no se denomina PnL realizado. Las estadísticas de cierres, R y 7/30 días siguen siendo de operaciones cerradas.

## Cifras de cuenta y presentación

La proyección `AccountingService.presentation` es de lectura: no cambia ledger, bases ni lógica de riesgo. Cada cifra tiene una fuente única para Centro de mando y Cartera:

| Cifra | PAPER | LIVE | Flotante / costos / externas | Actualización |
| --- | --- | --- | --- | --- |
| Saldo de cartera | Configuration.paperBalance | assets[].walletBalance de Binance | Ya incorpora importes realizados, comisiones y funding registrados. LIVE incluye actividad externa de la cuenta. | Fills/funding/reconciliación, no sólo ticks |
| Balance de margen | paperBalance + suma de PnL no realizado | assets[].marginBalance (fallback walletBalance + unrealizedProfit) | Incluye flotante y, en LIVE, posiciones externas. No descuenta dos veces costos registrados. | PAPER con precios; LIVE con lectura REST |
| PnL no realizado V3 | (precio actual − entrada) × cantidad restante × signo | exchangeSnapshot.unrealizedPnl reconciliado | Sólo posiciones propias; sin fees/funding futuros. PAPER utiliza el último precio del stream 5m, no un mark oficial ni una liquidación ficticia. | PAPER con precios; LIVE con reconciliación |
| Saldo disponible | max(0, balance de margen − margen reservado de posiciones) | assets[].availableBalance, sin recalcularlo | PAPER puede variar con flotante. LIVE ya refleja obligaciones de la cuenta: no restar de nuevo margen externo. | Igual que el balance de margen |
| Disponible V3 (cash) | max(0,min(autorizado,initialBotEquity + netPnl realizado,paperBalance) − reserva V3) | Misma fórmula utilizando walletBalance del asset y reserva a precio de entrada | No incluye flotante propio ni externo ni revaloriza la reserva con mark. Beneficio ON sólo realizado; pérdidas, fees y funding realizados sí cambian cash. Margen utilizable sigue restringido por margen nativo, patrimonio real y accountAvailable. | Aperturas/parciales/cierres/costos realizados/configuración |
| PnL realizado hoy V3 | sum(Fills.realizedPnl) − sum(Fills.commission) | Misma fórmula sobre fills Binance reconciliados y con ownership V3 | Ventana 00:00 UTC–ahora por executedAt; incluye parciales y comisiones de entrada. Excluye flotante, externas y funding, mostrado aparte. Comisión en otra moneda sin conversión: no disponible, nunca suma monedas diferentes. | Al registrar fills/reconciliar |
| Comisiones hoy | sum(Fills.commission) de hoy UTC | Comisiones reconciliadas de hoy UTC | Incluye entradas, parciales y cierres propios, no todas las fees históricas de trades cerrados hoy. | Al registrar fills/reconciliar |
| Funding acumulado | sum(Position.funding) propio de la generación vigente | sum(Position.funding) propio reconciliado | Entorno y moneda actuales. Los registros PAPER antiguos no permiten reconstruir importes diarios exactos; no se los atribuye artificialmente a hoy. | Al registrar/reconciliar funding |
| Últimos 7/30 días | sum(Position.netPnl) de cierres en ventana móvil | Misma fórmula, posiciones propias | Neto completo del trade cerrado: incluye parciales, comisiones y funding, aunque se registraron en fechas anteriores. No equivale a cash flow diario. | Cuando cierra/reconcilia una operación |
| Riesgo abierto V3 | sum(plannedRiskUsd) de posiciones propias | Misma política vigente | Distancia al stop vigente × cantidad restante según el plan guardado; externas evaluadas por separado. No equivale al margen. | Stops/parciales/reconciliación |
| Margen utilizado | Reserva persistida de posiciones; decrece con parciales | positionInitialMargin y openOrderInitialMargin del asset | Binance disponible es source of truth; no se exige available = marginBalance − margin en todos los modos LIVE. | Parciales/reconciliación |
| Nocional / ROI | Nocional persistido y PnL no realizado / margen × 100 | Snapshot/posición Binance reconciliada y misma razón | Nocional no es riesgo; ROI no es retorno sobre todo el capital. | PAPER: PnL con precios, nocional/margen en fills; LIVE: reconciliación |

Bot Equity, capital operativo y Risk Basis mantienen las fórmulas anteriores. LONG/SHORT representan riesgo propio por dirección, no wallet ni PnL. «Valor al iniciar el día» y «Valor actual» eran bases/valor patrimonial V3 del ledger; no saldos Binance adicionales. Se retiran de la vista principal por redundancia, sin modificar su cálculo.

Cartera agrega únicamente USDT/USDC: en LIVE «Valor total estimado» = suma de balances de margen, con aproximación explícita 1 stablecoin = 1 USD (sin cotización FX ni activos no soportados). PAPER muestra su Balance total en la moneda simulada única. Su PnL realizado hoy V3 excluye actividad externa: no se presenta como rendimiento diario completo de la cuenta Binance. El dashboard consulta cada 4 s; Cartera/Mercados/historial cada 10 s. No se congelan cifras por estética.

Risk basis=capital operativo; OFF añade cap initialBotEquity. El porcentaje máximo de riesgo, leverage y límites de cartera no cambian al reinvertir.

## Reinvertir ganancias ON / OFF

Beneficio elegible=max(0,sum(netPnl propio V3)), incluido funding y comisiones registrados, excluido flotante y externas. ON (AUTOMATIC) autoriza todo ese beneficio; OFF autoriza cero. Capital autorizado=allocatedCapital+beneficio reinvertido. Capital realizado=max(0,min(capital autorizado,realizedBotEquity,walletBalance)); capital operativo=max(0,min(capital realizado,Bot Equity,Account Equity)). Disponible V3 es cash realizado menos reserva; Utilizable aplica además pérdidas flotantes, margen nativo y Disponible Binance. Ésta es también la semántica LIVE, sin una segunda fórmula.

Ejemplo: base 1.200 y beneficio neto realizado 100: ON autoriza 1.300; OFF autoriza 1.200. El patrimonio efectivo puede reducir ambas cifras. La autorización nunca genera un asiento de PnL ni reescala initial/peak/daily/weekly equity. La migración 015 exige STOPPED, convierte las políticas MANUAL activas y guardadas a OFF y registra la conversión. No amplía automáticamente una autorización anterior; el operador puede activar ON después. Conserva FinancialAccounts.manualReinvestedProfit y todos los eventos, snapshots y saldos históricos; el endpoint de autorización manual se retira.

El booleano histórico autoCompound se interpreta como AUTOMATIC/OFF mientras no exista reinvestmentMode explícito; no se reescriben configuraciones existentes al arrancar. Una edición desde la nueva UI guarda la modalidad y el booleano compatible.

La validación post-fill también reserva comisión de entrada PAPER y deterioro inmediato de equity por fill adverso contra la referencia. Recalcula capital/base y rechaza si margen o riesgo superarían los mismos límites después de esos costos. Research utiliza esta misma validación. LIVE confirma primero SL/TP, después consulta los fills de la entry propia y su comisión real en userTrades; valida nuevamente el presupuesto neto antes de OPEN_PROTECTED. Si no puede confirmar fills/comisión o el neto viola límites, el flujo de error cierra exclusivamente la exposición propia comprobada. Una comisión en otro asset exige conversión confirmada; no se inventa una tarifa real usando la comisión PAPER.

## Migraciones financieras y de contexto

FinancialAccounts, paperInitialEquity, paperAccountStartedAt y paperGeneration se agregan sin borrar datos. Onboarding completo sin Position/Order/Fill PAPER se inicializa desde allocation. Con actividad conserva balance e infiere initial=balance−netPnL propio guardado. No se resetea por diferencia de números. Settlement histórico se etiqueta una vez, no con UPDATE masivo repetido.

011-v3-paper-default-zero quita el DEFAULT 5000 que conservaban columnas MySQL de instalaciones anteriores. Cambia sólo metadata (`ALTER COLUMN ... SET DEFAULT 0`), no valores existentes, history ni configuración de capital. Doctor verifica el default SQL además del modelo y la migración.

012 agrega modo explícito a snapshots, oportunidades, decisiones y eventos, y políticas/moneda/versiones por entorno. 013 alinea únicamente el presupuesto PAPER heredado al capital inicial simulado: no modifica balance, ledger, PnL, drawdown, history ni capital LIVE. Si PAPER está activo exige detenerlo antes de migrar. Se registra un evento administrativo cuando cambia ese presupuesto. La documentación anterior describía un ejemplo de otra instalación (saldo/initial/pico1.000 USDC, techo antiguo5→1.000): no se verificó en esta PC ni se utiliza como evidencia de esta auditoría. La API rechaza cambiar capital PAPER guardando configuración y dirige al reset explícito.

Detalles: [auditoría del motor](DECISION_ENGINE_AUDIT.md) y [consolidación de producto](PRODUCT_CONSOLIDATION.md).

La lectura del balance para ENTRY/CLOSE/FUNDING PAPER se realiza bajo lock de Configuration dentro de la cola transaccional; CLOSE/FUNDING recargan también Position bajo lock para conservar funding/PnL/cantidad actual ante un cierre manual concurrente. No se crean cash movements por flotante ni por una autorización administrativa. Sizing y UI comparten los resultados de AccountingService. Las validaciones de contabilidad real, transacciones MySQL y reconciliación están **NOT_TESTED_IN_THIS_ENVIRONMENT**; la suite unitaria aislada y el plan operativo se documentan en [mantenimiento](REPOSITORY_MAINTENANCE.md).

## Exposición original y remanente

La exposición inicial confirmada se toma de `thesis.initialExecution`; si falta, sólo se aceptan entry Fills propios o evidencia post-fill confirmada. PAPER antiguo puede usar sus campos iniciales porque nunca se mutaron durante parciales. LIVE antiguo sin evidencia suficiente queda **No disponible**.

La exposición actual usa `remainingQuantity`, `notional` y `margin`. Margen liberado = margen inicial confirmado − margen actual; describe capital ya no reservado, no ganancia. Riesgo inicial permanece inmutable. Riesgo abierto usa stop vigente y cantidad restante; puede reducirse por cantidad, stop o ambos.

`realizedResult.netPnl` reconcilia `grossPnl - fees + funding`. El flotante usa sólo `remainingQuantity`. La tarjeta diaria aplica otra ventana: fills ejecutados hoy UTC menos sus comisiones, incluso para posiciones abiertas.
# Límite contable LIVE tras el incidente SOLUSDC

En LIVE una comisión con `commissionAsset` distinto del asset de liquidación se conserva nativa. Hasta recibir conversión histórica auditada, fees/net PnL en moneda de capital son desconocidos y V3 bloquea nuevas entradas; nunca contabiliza BNB como USDC. Una posición provisional sin fill sólo libera slot, margen y riesgo cuando Binance confirma orden terminal sin ejecución y exposición flat. Una entrada de respuesta incierta conserva la reserva y ownership hasta reconciliar. Véase [auditoría LIVE](LIVE_AUDIT_2026-09-30.md).
