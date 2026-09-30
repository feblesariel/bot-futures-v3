# Auditoría exacta del motor de decisiones V3

## Mapa de hallazgos previo a los cambios — 30/09/2026

Revisión sobre `b34c59c`, exclusivamente fuentes y documentación. No hay DB, dependencias ni instalación operativa en esta PC. La observación de 22,53 USDT de otra PC no permite atribuir retrospectivamente un cap concreto sin su Decision/Position/policy.

| Subsistema | Clase | Evidencia en HEAD anterior / resolución prevista |
|---|---|---|
| Sizing | B DESIGN / C STRUCTURAL | `plan` acepta cualquier remanente positivo que pase filtros; falta proporción mínima respecto de riesgo solicitado. Registrar presupuestos y constraint; agregar policy relativa, sin mínimo nocional absoluto. |
| Historial | A BUG | `closePaper` pone margin/notional a cero; Detalle muestra esos remanentes como tamaño histórico. Snapshot confirmado de entrada y proyección de evidencia antigua, sin fabricar margen/leverage ausentes. |
| Concurrencia | A BUG | `decide` activa decisionBusy después de await config; dos callers pueden pasar el guard. Adquirir antes de await y comprobar cupos persistidos dentro de ejecución. |
| LIVE cantidad | A BUG | `reconcileLive` reemplaza quantity propia con remaining; MFE/MAE e historial pierden cantidad original tras parciales. Preservar exposición inicial. |
| PAPER contabilidad | A BUG | Configuration se lee antes de la cola transaccional: callbacks distintos pueden escribir desde el mismo balance viejo. Recargar con lock dentro de la transacción. |
| Ejecución / ownership | A BUG / C STRUCTURAL | STOP o pérdida de lease entre preparación y fill/espera de cola requieren revalidación. Guard transaccional PAPER y ownership al comenzar la tarea; target LIVE cuantizado incluido en post-fill. |
| PAPER costos | B DESIGN | Entrada adaptativa, salida base; el cero configurable del adaptive max se sustituye por default mediante `||`. Compartir modelo adverso auditable y stress Research. |
| Research temporal | A BUG | Cada símbolo detecta antes de que todos los features del timestamp estén actualizados; la posición puede usar correlación del minuto anterior según orden de datasets. Separar fases de timeline. |
| Research exits | A BUG / E LIMITATION | Stop en gap llena al stop incluso si open es peor; MFE/MAE incluye toda la vela aunque el stop cerró antes. Modelar gap adverso y etiquetar excursiones OHLC aproximadas. |
| Research evidencia | A BUG / B DESIGN | API etiqueta backtest con versión Challenger pero simula policy Champion; gate acepta conteo IS o Shadow incompleto. Vincular configuración evaluada y exigir evidencia OOS para promoción. |
| Research funding | A BUG | Bloques fijos300d pueden superar limit1000 cuando intervalo<8h; avanzar por timestamp del último evento y fallar ante descarga/datos inválidos. |
| Trend Pullback | B DESIGN / D HYPOTHESIS | Traza conserva pullback anterior mientras dirección no cambia; producción admite cercanía EMA sin pullback. Acotar continuidad del diagnóstico; conservar baseline y variantes explícitas Research. |
| MR | B DESIGN / D HYPOTHESIS | Candidato armado sobrevive régimen incompatible sin evaluación; close/HIGH_VOL/regime transitions son hipótesis. Invalidar lifecycle incompatible, investigar variantes sin alterar RSI75/25. |
| Breakout | D HYPOTHESIS | Compresión<=1 y ATR entre timeframes son proxies; agregar variantes y métricas, sin tuning productivo. |
| Scanner | C STRUCTURAL / D HYPOTHESIS | Top N por volumen limita recall. Escalas spread/funding fijas ya documentadas: conservar comparabilidad y publicar referencias; diagnóstico exige panel ampliado independiente. |
| Score | C STRUCTURAL / D HYPOTHESIS | Calidades de familia parcialmente constantes; buckets10p actuales no permiten comparación70–74,etc. Etiquetar componentes y agregar calibración descriptiva/OOS. |
| Correlación | C STRUCTURAL / E LIMITATION | Unknown conservador correcto; falta id de posición/ventana/impacto explícito; ventanas cortas no garantizan estabilidad bajo stress. |
| Learning | B DESIGN / C STRUCTURAL | effectiveSample es suma de pesos, no ESS Kish; adjustment.sample suma grupos solapados. Mostrar count, peso, ESS y muestra única; conservar fórmula de ajuste y hard limits. |
| Capital / docs | B DESIGN / DOCUMENTATION | LIVE_MODE da fórmula anterior de disponible; audit riskBasis ignora cash realizado y funding dice8h fijo aunque Exit usa metadata. Unificar semántica de HEAD. |
| Tests | C STRUCTURAL / TECHNICAL DEBT | No existe suite permanente. Agregar Node test runner, dobles aislados y pruebas de invariantes; no ejecutar suite dependiente aquí. |

A=bug demostrable; B=inconsistencia de diseño; C=mejora estructural; D=hipótesis que requiere evidencia; E=limitación. Ninguna clasificación implica rentabilidad ni ejecución validada. Estado inicial de pruebas operativas: **NOT_TESTED_IN_THIS_ENVIRONMENT**.

La auditoría original del30/09/2026 partió de `b34c59c` y luego se integró en `bf6dd38`. Los apartados1–15 describen las fuentes resultantes con los ajustes UI del apartado17; el apartado16 conserva el informe y estado Git al cierre de la auditoría original. No es validación de rentabilidad. Los snapshots históricos prevalecen sobre defaults actuales. Consulte [consolidación](PRODUCT_CONSOLIDATION.md) y [suite/plan operativo](REPOSITORY_MAINTENANCE.md).

## 1. Universo y datos

`UniverseService.refresh` (`backend/src/services/universe.js`) cruza ExchangeInfo, ticker 24 h, bookTicker y premiumIndex públicos. Requiere `contractType=PERPETUAL`, `status=TRADING`, `quoteAsset=marginAsset=settlementAsset`. La selección USDC/USDT utiliza metadata, no solamente el sufijo.

Requisitos adicionales: whitelist opcional, no blacklist, precio positivo, volumen cotizado >= `minQuoteVolume` (default 10 millones) y spread <= `maxSpreadPct` (default 0,12%). Spread = `100*(ask-bid)/((ask+bid)/2)`. Bid inválido o ask <= bid produce Infinity y descarta el mercado. Volumen bajo, blacklist y spread tienen razones explícitas. El listado inicial ordena elegibles primero y volumen descendente; **solamente los Top N por volumen reciben análisis profundo** (default 20, máximo 50). No se analiza continuamente todo contrato descubierto.

`liquidityProxy=quoteVolume/max(0.0001,spreadPct)`. `topBookNotional=bid*bidQty+ask*askQty` sólo representa el mejor nivel, no profundidad completa. También se guardan trades 24 h, funding vigente, próximo timestamp de funding, precio y cambios 24 h.

`MarketService` (`market.js`) hidrata 120 velas por 5m/15m/1h/4h; features necesitan 60. WS recibe 5m intravela para Active Watch y posiciones abiertas. Contextos mayores se renuevan en escaneo REST; el cálculo de régimen 1h/4h excluye velas todavía abiertas usando openTime + duración <= reloj actual. Timing 5m/15m sí admite intravela; los contextos mayores cerrados se renuevan entre escaneos. Research aplica la misma separación. Frescura por edad de recepción: 5m `MARKET_WS_STALE_MS` (default 60 s), 15m 35 min, 1h 130 min, 4h 9 h. No es una garantía independiente sobre cada timestamp histórico de Binance; se evita operar si las recepciones exceden esos límites.

Watchdog cada segundo; reconnect REST→cerrar sockets anteriores→WS nuevo→primer update válido. Backoff 15 s * 2^(intentos-1), máximo 5 min. Recycle preventivo default 3 h, deshabilitable con intervalo cero. No es un requisito de Binance ni cierra DB/posiciones. Cada contrato vigilado tiene un stream 5m; actualmente no son combined streams.

## 2. Watch Priority exacto

`MarketScanner.priority` (`scanner.js`), cada factor acotado a 0–100:

| Factor | Peso | Cálculo previo al peso |
|---|---:|---|
| Liquidez | 20% | `clamp(log10(max(1,quoteVolume/1e6))*25)` |
| Spread | 15% | `clamp(100-spreadPct/0.12*100)` |
| Volatilidad | 15% | ATR% 5m >0,08 y <3: 90; en otro caso <5: 55; restante: 15 |
| Claridad de régimen | 20% | confidence del clasificador |
| Proximidad a setup | 20% | máximo de previews de estrategias elegibles |
| Funding | 5% | `clamp(100-abs(funding)/0.002*100)` |
| Actividad | 5% | `clamp(volumeRatio5m*60)` |

`watchPriorityScore=sum(factor*peso)`, redondeado a 2 decimales. Referencias 0,12% y 0,002 aquí son constantes de normalización; no siguen automáticamente cambios de los filtros configurados.

Preview MR = `max(0,100-min(abs(RSI-overbought),abs(RSI-oversold))*5)`.

Preview TP = `max(0,100-abs(close15m-EMA20_15m)/ATR15m*45)`.

Preview Breakout = `max(0,100-abs(close5m-rangeHigh/Low15m)/ATR5m*35)` según dirección.

Active Watch default 5, máximo 10. Orden: priority descendente, después volumen. El cutoff es el score del N.º contrato. Se conserva residente durante default 10 min si todavía >= cutoff-8. Después se rellenan plazas por ranking. No existe desempate alfabético explícito. El timer usa `max(60000,policy.scanMinutes*60000)` (default 5 minutos), con validación de 1 a 1.440 minutos. SCAN_INTERVAL_MS ya no gobierna el escaneo.

## 3. Features exactas

`calculate` (`features.js`) usa `technicalindicators`:

| Feature | Ventana / definición |
|---|---|
| EMA | EMA20 y EMA50 en cada timeframe; alpha=2/(periodo+1) |
| Pendiente EMA | `100*(EMAactual/EMAde4velasatrás-1)`; no pendiente por hora normalizada |
| RSI | Wilder RSI14 sobre closes, incluyendo close intravela 5m |
| ATR | Wilder ATR14: true range sobre high/low/previous close |
| ATR% | `100*ATR/currentClose` |
| Percentil ATR | porcentaje de últimos 60 ATR <= ATR actual; todos se dividen por el close actual, por lo que equivale a percentil ATR absoluto |
| ROC5 | `100*(close/close5velasatrás-1)` |
| Volumen medio | 20 velas anteriores, excluyendo actual |
| Volume ratio | `volumeActual/max(1,volumenMedio20)`; la vela intravela todavía puede tener poco volumen |
| Rango | máximo/mínimo de 20 velas anteriores; ancho/close *100 |
| Swing reciente | máximo/mínimo de 5 velas anteriores, excluye actual |
| HH/HL/LH/LL | compara esas 5 con las 5 previas; no pivots confirmados con velas futuras |
| Compresión | media high-low de últimas 5 / media de primeras 15 del rango previo20 |
| Returns | últimos 60 log(close/previousClose) con timestamp de candle, usados para correlación |
| ATR expansion ratio | ATR actual / media de los 20 ATR anteriores del mismo timeframe; diagnóstico y variante Research, sin decisión productiva nueva |

No hay ADX, MACD ni nuevos indicadores. Distancia EMA/ATR y extensión breakout se calculan en las estrategias/preview. Bid/ask/funding/spread viven en metadata del mercado y oportunidad, no en el cálculo OHLC.

## 4. Régimen y confidence

`classify` (`regime.js`):

- TREND_UP: EMA20>EMA50 en 1h **y** 4h; ambas pendientes EMA20 positivas.
- TREND_DOWN: desigualdades y pendientes inversas.
- Si no existe esa alineación, RANGE si abs(slope1h)<0,25, abs(slope4h)<0,5 y percentil ATR1h<85.
- Resto UNCERTAIN; faltan contextos: confidence0, otro incierto:40.
- Confidence tendencia = `min(95,60+round(abs(slope1h)*15+abs(slope4h)*10))`; RANGE=65.
- HIGH_VOLATILITY: percentil ATR1h>=85 **o** ATR%1h>=5. LOW: percentil<=20 si no HIGH. Resto NORMAL.

94/100 significa pendientes alineadas de magnitud que satisfacen esa fórmula. **No significa 94% de probabilidad de ganar**, ni contiene calibración estadística de aciertos.

## 5. Selector explícito

`StrategySelector.select` (`selector.js`):

| Régimen | MR | Trend Pullback | Breakout |
|---|---|---|---|
| RANGE | habilitada si toggle ON | deshabilitada | deshabilitada |
| TREND_UP + no HIGH | deshabilitada | LONG | LONG |
| TREND_DOWN + no HIGH | deshabilitada | SHORT | SHORT |
| Tendencia + HIGH | normalmente deshabilitada | bloqueada | bloqueada |
| UNCERTAIN | bloqueada | bloqueada | bloqueada |

Se eliminó `weakTrendAllowed`: su rama confidence<58 era inalcanzable con tendencias >=60. Configuraciones antiguas se normalizan ignorando ese flag retirado. MR se mantiene RANGE-only; no se rebajó la confidence ni se amplió producción a tendencias débiles.

## 6. Mean Reversion

`StrategyEngine.meanReversion` + `LegacyRsi` (`strategies.js`, `legacy-rsi.js`): RSI14 5m, defaults75/25, dinámica ON, short medium80/extreme85; long medium20/extreme15; trails5/8/10. OFF usa fixedTrail5, ignora niveles dinámicos.

Estados: WAITING_RESET/IDLE→EXTREME_ARMED→SIGNAL_TRIGGERED o EXPIRED_WAITING_RESET; COOLDOWN/POSITION_OPEN bloquean candidatos. Se exige primero salida de zona y nueva entrada; candidato UUID, enteredAt no cambia con nuevos extremos; vencimiento15min desde enteredAt. SHORT requiere `highest-current>=trail`; LONG `current-lowest>=trail`. Evento armed y expired una vez por candidato. El cierre real V3 llama `positionClosed`, alimenta cooldown por closedAt; restart recupera cooldown de cierres, pero descarta candidato intravela. Final de cooldown exige nueva salida/reentrada.

Default cooldown MR30min, configurable. El callback actual aplica el cooldown MR al contexto RSI después de cierres de otras estrategias también. Cooldown por contrato default30min es un filtro separado de ejecución.

Stop LONG=`min(recentLow15m-0.35*ATR15m,entry-ATR15m)`, SHORT=`max(recentHigh+buffer,entry+ATR)`. Target2R. Riesgo de transformación rango→tendencia queda en `risks`.

## 7. Trend Pullback: lo que realmente verifica

Tendencia 1h/4h alineada significa exactamente las EMA/slope de §4; no requiere todos los HH/HL de todos los timeframes.

LONG:

1. `close15m>recentLow15m && (higherLow || close15m>EMA50_15m)`.
2. `abs(close15m-EMA20_15m)/ATR15m <= pullbackAtr` (default1,1).
3. `close5m>EMA20_5m && ROC5>0 && RSI5m>=48`.
4. `volumeRatio5m>=0,35`.

SHORT: `close15m<recentHigh && (lowerHigh || close15m<EMA50)`, misma distancia, close5m<EMA20, ROC5<0, RSI<=52, mismo volumen.

“Pullback a 0,60 ATR” significa **distancia absoluta**, no profundidad de retroceso desde un máximo. No se comprueba que anteriormente hubo una corrección ni un nuevo cruce de EMA; se comprueba ubicación más momentum vigente. “Structure preserved” puede pasar por close>EMA50 aunque higherLow sea false. Volume0,35 no significa una explosión de volumen. Estas precisiones son importantes para investigar recuperaciones débiles; una muestra pequeña de pérdidas no demuestra por sí sola entradas tempranas.

Stop LONG=`min(recentLow15m-0.45*ATR15m,entry-ATR15m)`; SHORT inverso con max. Target2,2R. Setup quality85, structure88; momentum=`75+min(20,abs(ROC5)*10)`.

## 8. Breakout/Momentum

Solamente dirección del régimen. LONG close5m>rangeHigh15m, SHORT close5m<rangeLow15m. Rango excluye vela actual, últimas20 velas15m. Requiere compression15m<=1; volumeRatio5m>=1,25; ATR%5m>=ATR%1h*0,45; distancia de ruptura/ATR5m<=1,8. Esa expansión compara ATR de dos timeframes, no exige que ATR esté creciendo respecto de la muestra anterior.

Stop LONG=rangeHigh15m-0,6ATR15m; SHORT=rangeLow+0,6ATR. Target2,3R. Setup88, structure90, momentum80, volatility suitability85 constantes. No agrega estrategias.

## 9. Oportunidad, score y ranking

Objeto: UUID, símbolo/settlement, estrategia, dirección, régimen/confidence, entryReference MARKET, invalidation/stop, distancia%, targets/RR, featuresSnapshot, liquidez/spread/funding/nextFundingTime, score/desglose, razones/riesgos/warnings, createdAt/validUntil/status. TTL default5min. Revalidación: fresco WS/MTF, elegibilidad actual, mismo régimen, spread/funding dentro del límite e invalidación no cruzada. No vuelve a ejecutar todo el detector de setup antes de cada fill; contexto fino puede variar dentro del TTL.

`score` (`scoring.js`) con defaults; cada término positivo clamp0–peso:

| Factor | Máximo | Cálculo |
|---|---:|---|
| Regime |14| confidence/100 *14 |
| Setup |12| setupQuality/100 *12 |
| Structure |12| structureQuality/100 *12 |
| Momentum |10| momentumQuality/100 *10 |
| Volume |8| min(volumeRatio5m/1,5,1)*8 |
| Liquidity |9| quality/100*9; quality=clamp((log10(max(1,quoteVolume))-6)/3*70 + min(20,log10(max(1,topBookNotional))*4) + min(10,log10(max(1,activity))*2),0,100) |
| Volatility |8| volatilitySuitability/100 *8 |
| Reward/risk |12| min(expectedRR/3,1)*12 |
| Spread |7| (1-min(spreadPct/0,12,1))*7 |
| Funding |4| (1-min(max(0,signedCost)*500,1))*4; signedCost=fundingRate*(LONG:+1,SHORT:-1)*holdingHours/fundingIntervalHours |
| Correlation |0 a -4| si abs(corr)>=0,7: -min(4,abs(corr)*4) |
| Historical adjustment |-5 a +5| Learning acotado |

Positivos suman96; no se añade 4 por ausencia de correlación. `base=sum positivos`; `finalScore=clamp(round((base+correlation+history)*100)/100,0,100)`. Componentes se redondean a3decimales. Funding puntúa la tasa firmada por dirección y horizonte previsto (Time Stop de la estrategia). LONG positivo paga; SHORT positivo recibe y conserva como máximo los 4 puntos, sin bonificación extra. Intervalo de funding usa metadata pública fundingInfo cuando está disponible; fallback 8h queda etiquetado como estimación. Se conservan scores históricos. Liquidity ahora usa volumen, mejor nivel del book y actividad, sin spread; spread tiene un componente independiente. Se retiró correlationScorePenalty, que no gobernaba ningún cálculo; pesos Champion siguen pudiendo sustituir DEFAULT_WEIGHTS.

Volatility suitability MR/TP =85 cuando ATR%5m>0,08 y<3, restante55; Breakout85. Muchas calidades son constantes de familia, no estimaciones de éxito aprendidas.

Minimum score default70, configurable. Ranking se agrupa en ventana3s (`engine.onTick`); compara **score**, RR, liquidez, menor spread, menor abs(funding), símbolo y estrategia, en ese orden. No hay banda de empate ±X puntos: RR interviene sólo si score exactamente igual. Candidatos de una misma tesis se deduplican; batchSelection persiste alternativas/rangos/criterios. No hay desempate histórico extra. Score se prepara contra portfolio inicial del batch; después de cada apertura se recalcula el presupuesto para la siguiente, no se reordena todo el batch desde cero. Se revalida elegibilidad actual/régimen/frescura/precio y RR antes de cada plan; signalEntryReference conserva la referencia de detección.

## 10. Portfolio, sizing, leverage y post-fill

`PortfolioRiskEngine` (`portfolio.js`): Pearson de hasta60 returns1h, mínimo20. Se emparejan únicamente timestamps compartidos, con mínimo 20 y máximo 60 observations. Sample menor al mínimo devuelve value=null/status=INSUFFICIENT_DATA; varianza cero produce INSUFFICIENT_VARIANCE, nunca coeficiente cero ficticio. Correlación desconocida de la misma dirección se trata conservadoramente como 1 para presupuesto/scoring, y se muestra desconocida en UI.

Sumas propias: openRisk=sum(plannedRiskUsd) sólo de posiciones V3; un cero explícito válido sigue siendo cero, no se convierte en 5% del nocional. Sólo riesgo propio ausente/inválido usa fallback=5% nocional. LONG/SHORT propios suman riesgos por lado; net=LONG-SHORT. Las externas se excluyen también de maxPositions y concentración por estrategia; se evalúan separadamente con riesgo mark-stop confirmado o proxy de 5% del notional, límites de cuenta sobre patrimonio Binance y disponible real. No tienen R propio V3. [Fórmulas externas y motivos](LIVE_MODE.md#patrimonio-disponible-y-riesgo-externo). La correlación reserva riesgo cuando misma dirección y corr>=policy.threshold(default0,7); presupuesto correlacionado V3 y presupuesto correlacionado de cuenta externa son independientes. Pares con positionId, riesgo, coeficiente, sample, rango temporal, supuesto conservador e inclusión en presupuesto quedan auditables. Se conservan tres mecanismos intencionales: penalización de ranking (threshold fijo0,7), multiplier de sizing0,65 (threshold policy) y hard cap agregado correlacionado. No son muestras independientes ni probabilidades; no existe modelo VaR.

Risk basis=`capital` operativo calculado por AccountingService; OFF añade cap initialBotEquity. Capital=`max(0,min(realizedCapital,botEquity,accountEquity))`; realizedCapital no incluye flotante ni ganancias externas. OPEN risk máximo=riskBasis*maxTotalOpenRiskPct/100. Máximos directional/strategy/correlated/symbol tienen la misma base. Cuenta de posiciones y conflicto de símbolo bloquean entradas. Externas afectan exposición y Binance disponible sin restar dos veces margen. Fórmula única: [Capital](CAPITAL_MANAGEMENT.md).

```
quality = clamp((score-55)/35, 0.35, 1)
volatility = ATR%5m>2 ? 0.7 : ATR%5m<0.05 ? 0.75 : 1
correlation = maxSameDirectionCorr>=threshold ? 0.65 : 1
drawdown = normal 1; DD>=0.4*hardDD 0.75; DD>=0.75*hardDD 0.5
historical = clamp(learningMultiplier,0.8,1.1)  // Learning produce como máximo1.05
liquidity = spread>0.65*maxSpread ? 0.8 : 1
requestedRiskPct = maxPerTradePct * producto de multiplicadores
riskUSD = min(requestedRiskPct*riskBasis/100, maxPerTradeRisk, presupuesto total restante,
              presupuesto directional/strategy/correlated restantes, symbolCap)
stopFraction = abs(entry-invalidation)/entry
notional = riskUSD/stopFraction
quantity = floor((notional/entry)/stepSize)*stepSize
```

MaxPerTrade y símbolo tienen caps explícitos incluso si Learning positivo eleva requestedPct. Se rechaza stopFraction<0,001 o>0,15 y RR<1,5. authorizedRisk/requestedRisk debe ser >=minimumEffectiveRiskFraction (default0,5) tras caps, capital, quantization y reserva de costos PAPER. Un remanente positivo menor se rechaza con REJECTED_INSUFFICIENT_MEANINGFUL_RISK; un presupuesto cero tiene motivo direccional/estrategia/correlación/riesgo específico. No se etiqueta todo como capital insuficiente. Véase justificación y budgets en [Portfolio Risk](PORTFOLIO_RISK.md).

Leverage: menor entero empezando1 que permite notional/leverage<=freeCapital, hasta maxLeverage. Si no cabe, reduce notional a free*maxLeverage. Bracket limita initialLeverage; liquidationDistance aproximada=`1/leverage-maintenanceRatio` (fallback0,005); requiere stopFraction*liquidationSafetyMultiple(default1,5)<liquidationDistance. No es el precio exacto de liquidación Binance: no utiliza `cum`, comisiones ni fórmula completa de tiers.

Quantization aplica MARKET_LOT_SIZE con step positivo o LOT_SIZE; verifica minQty/maxQty/minNotional. Tras redondear se recalculan notional/margin/risk y menor leverage entero suficiente. PAPER preparePaperPlan anticipa comisión/mark adverso del modelo determinista y reduce cantidad resolviendo el presupuesto neto; jamás relaja caps. Valida otra vez maxPerTrade/symbol/total/directional/strategy/correlated/positions/allocated/leverage/bracket/liquidation/RR/fracción. Post-fill inadmisible: no posición PAPER financiada, REJECTED_POST_FILL_RISK. Execution comprueba además cupos persistidos dentro del lock de entrada. LIVE confirma fill y SL/TP cuantizados; si viola límites intenta flatten reduce-only de cantidad propia; una exposición ajena mezclada bloquea la mutación y exige revisión. La comisión LIVE se confirma con trades({startTime,limit}) y revalida después de proteger.

Riesgo planificado es distancia al stop * qty: **no incluye fees ni gaps futuros**. Por eso un Stop Loss puede perder más de1R neto sin violar el sizing inicial. Esto debe considerarse antes de interpretar resultados como una brecha post-fill.

## 11. ExitManager

`exit.js`, reglas del snapshot de cada posición:

| Estrategia | Target | Parcial | BE | Trailing | Time stop |
|---|---:|---|---|---|---|
| MR |2R|1R:50% remanente|1R|ATR desde2R, distancia2ATR15m|8h |
| TP |2,2R|1,5R:33%|1,5R|Swing desde2R, swing15m ±0,25ATR|36h |
| Breakout |2,3R|1R:33%|1R|ATR desde1,5R, distancia2ATR15m|12h |

Orden PAPER por precio recibido: Hard stop→target→partial→BE→trailing→time stop. R para triggers = movimiento favorable del precio / distancia **inicial** al stop, no ROI ni net R. Time stop sólo si excedió horas y R<0,25. Stop sólo mejora, nunca se aleja. BE=entry±2*entry*paperFeePct/100; LIVE usa ese buffer configurado como estimación, no garantiza neto cero real.

Trailing SWING ahora recibe estructura fresca del MarketService, no el swing congelado de entrada. Sin contexto fresco mantiene stop confirmado. ATR usa features actuales cuando disponibles, fallback ATR de entrada. R_BASED bloquea `max(0,floor(R)-1)*distanciaInicial` desde entry. MFE/MAE económicos usan cantidad **original**, aunque haya parciales; son excursión de la exposición inicial observada, no flujo de caja realizado.

LIVE hard SL/TP viven en Binance y son closePosition con workingType MARK_PRICE. Los triggers avanzados de parcial/BE/trailing reciben el precio de contrato del WS; el PnL mostrado procede del mark Binance. Parcial reduce-only; BE/trailing crean y confirman stop nuevo antes de cancelar viejo. Externa no se modifica. Restart usa intenciones y clientOrderId propios. Semántica de cierre: STOP_LOSS, BREAK_EVEN, TRAILING_STOP, PROTECTED_STOP, TAKE_PROFIT, TIME_STOP, MANUAL. Motivos históricos corregidos en presentación sin borrar el dato registrado original.

PAPER entrada y salida comparten `paper-costs.js`: base + min(adaptiveMax, spreadFraction*0,35 + (quoteVolume<50M?0,0003:0) + min(0,0005,ATR%/10000)), siempre adverso. Liquidez usa volumen cotizado, no liquidityProxy inflado al dividir por spread. Cero adaptiveMax se respeta. Salida usa último scan público/features actuales o fallback de entrada etiquetado; cada Fill conserva referencia/slippage y exitState el contexto del último costo. No emula profundidad completa ni gaps intratick. Funding PAPER usa intervalHours de metadata guardada, fallback8h; sigue manteniendo tasa de entrada y usa precio observado al contabilizar: estimación explícita, no funding exacto. Research usa eventos históricos disponibles y un fallo de descarga termina ERROR.

## 12. Learning, versionado y Research

`LearningEngine.stats`: últimas500 cerradas propias del modo y stablecoin activos (PAPER limita además a la generación actual), half-life90d, minimum50 operaciones por grupo. `weight=0.5^(ageDays/halfLifeDays)`. ExpectancyR simple=media realizedR; weighted= sum(R*w)/sumw. PF=sum net positivos/abs(sum net negativos), null si no pérdidas. Buckets score10puntos; volatilidad LOW<0,3, HIGH>1,5, NORMAL restante. Grupos strategy, regime, symbol, settlement, direction, volatility, score, strategy+regime, strategy+regime+direction.

Adjustment usa los3 grupos anidados strategy/regime/direction, strategy/regime, strategy con count suficiente. Promedia weightedExpectancyR; points=`clamp(round(expectancy*300)/100,-5,5)`; sizing=`clamp(1+expectancy*0.1,0.8,1.05)`. Se conserva esa fórmula. `sample=max(count)` de los grupos elegibles evita contar el mismo trade tres veces; `contextEvidence` informa cada perspectiva y `independentSamples=false`. `weightSum=sum(w)` y `effectiveSampleSize=(sum(w))²/sum(w²)` (Kish) se distinguen; `effectiveSample` conserva el viejo weightSum como compatibilidad. ESS no corrige autocorrelación ni crea independencia. El gate sigue usando count bruto: cambiarlo requiere evidencia. Cache5min; nunca cambia hard limits.

Champion/Challenger guarda weights/policies/minScore versionados. La API Research evalúa Champion por defecto; `useChallenger=true` evalúa realmente su policy/pesos. Guarda hash de configuración completa. Promoción requiere motor detenido, PROMOVER y walk-forward compartido OOS del Challenger exacto, >=3 ventanas, minimumSampleSize cierres OOS y sin advertencias de evidencia. Este gate mínimo no certifica edge ni sustituye revisión OOS/stress. Shadow hard SL/TP conserva valor diagnóstico y cero órdenes; su conteo solo ya no autoriza promoción. No hay auto-promote.

Research `simulate` reutiliza StrategyEngine, score, PortfolioRiskEngine.plan/postFill y cálculo trailing. Histórico1m aproxima intravela5m; contextos mayores cerrados, sin velas futuras. Stop gana si stop/target coinciden en misma1m. Se corrigió expiración histórica comparada erróneamente con Date.now del host y saldo que omitía funding. Holdout local ejecuta simulaciones separadas sin posiciones heredadas desde in-sample.

Research productivo ejecuta el cálculo en un worker thread y usa `simulatePortfolio`: un timeline común administra posiciones antes de comparar candidatos, comparte saldo/margen/riesgo, llama plan/postFill y mantiene locks diarios/semanales/DD, concentración y correlación por timestamps. Cierres alimentan cooldown de símbolo y RSI. `portfolioize` ya no participa del flujo productivo. Production y Research usan HTF cerradas. Límites restantes: proxies históricos de spread/profundidad, filtros actuales, scoring base sin reentrenamiento Learning, batching por minuto y aproximación OHLC. No se anuncia validación suficiente para LIVE.

Walk-forward: train/test/step configurables; warm-up10d, IS y OOS separados. Config fija por ventanas, no entrenamiento ML ni optimización automática. Ahora se rechaza step<test para evitar OOS superpuestos. Cada ventana obtiene drawdown mark-to-market de la cartera compartida y conserva aparte DD de cierres; el agregado OOS sobre trades es de cierres y no representa una única trayectoria capitalizada entre ventanas. Se conserva la advertencia sobre longestDD si la recuperación no ocurre antes del final.

## 13. Trazabilidad y límites de la evidencia

`engine.journal`, `persistOpportunity`, `finalizeOpportunity`: Decisions/Opportunities/MarketSnapshots/Positions/Orders/Fills permiten recuperar símbolo, régimen, features, desglose, cartera, sizing, motivos e IDs. La pantalla usa paginación real de todo el histórico en backend (20 por página, máximo 100) y filtros de UTC/date/symbol/strategy/outcome/regime/environment. Todas las lecturas de posiciones, oportunidades, decisiones, eventos, learning y research se restringen al contexto activo; links anidados también se validan. PnL y excursiones se mantienen en memoria; MFE/MAE se guarda al primer update, checkpoints cada 30s y flush al cierre/cambio de contexto/shutdown, no por tick.

Una penalización de correlación y un rechazo REJECTED_CORRELATION son resultados distintos. Reconstruya cada decisión desde sus snapshots e IDs; no infiera un rechazo que no fue registrado. Pruebas de fixtures no son selecciones espontáneas de mercado ni justifican tuning productivo.

## 14. Instrumentación Trend Pullback, sin tuning productivo

`PullbackTrace.observe` v2 registra trendDetectedAt, pullbackStartedAt, extremo previo, máxima profundidad adversa, distancia EMA20, EMA touch/cross, higherLow/lowerHigh, ROC5/RSI/volume ratio/volumen medio, recoveryEventAt y confirmationAt. Conserva hasta 48 slots de vela (actualizaciones de la misma vela reemplazan el slot), no un array infinito por tick. Reinicia ante gap>5min, pullback con edad>=48×5min, pérdida de elegibilidad, cierre o reset de contexto. Se persiste en features.setupTrace del candidato y en decisiones NO_SETUP deduplicadas por símbolo/vela 5m.

TREND_OBSERVED, NEAR_EMA, REAL_PULLBACK_OCCURRED y RECOVERY_CONFIRMED son diagnóstico. La corrección observada es movimiento adverso de precio, no una certificación de swing estructural. El requisito de un pullback previo o higherLow estricto sólo se aplica a variantes Research solicitadas explícitamente; no modifica thresholds productivos (1,1 ATR, RSI48/52, volumen0,35, buffer0,45 ATR). setupTrace conserva tiempos, profundidad, volumen candidato al primer acercamiento a EMA, volumen de recuperación y volumen trigger sólo cuando pasan todos los filtros del setup; se consulta mediante API/journal. Una recuperación inferida por trayectoria no prueba que el trade ganará.

## 15. Separación de entornos y reset

PAPER/LIVE poseen políticas, stablecoin, versiones Champion/Challenger y datasets separados. Migración 013 normaliza el presupuesto PAPER al initial capital simulado sin reset de rendimiento; LIVE conserva una asignación independiente. Cambiar contexto exige STOPPED y ninguna posición propia abierta; cancela timers/callbacks, espera jobs en vuelo, vacía caches/WS/watchlist y recarga el nuevo contexto. Requests del modo anterior son rechazados por el backend, y React descarta respuestas antiguas mediante epoch.

Reset total PAPER es transaccional, con confirmación RESET PAPER y aceptación adicional de posiciones simuladas abiertas. Borra Position/Order/Fill, Decision/Opportunity/Event/MarketSnapshot/BacktestRun/FinancialAccount/RiskState PAPER, reinicia capital y versiones PAPER, y vacía runtime/cooldowns/shadow. No toca filas LIVE ni secrets/login. Research en ejecución bloquea reset/cambio de entorno para evitar que un job repueble el dataset borrado.

## 16. Informe de cierre de auditoría — 30/09/2026

Registro histórico de la auditoría original; el ajuste de presentación posterior se describe en el apartado17.

### 16.1 Resumen ejecutivo

Se revisaron las rutas relevantes V3 de datos/scanner/features, selector/detectores/scoring, cartera/riesgo/capital, ejecución/gestión/reconciliación, accounting/Learning, Research/worker/API y frontend financiero, contrastadas con los17 documentos obligatorios. Base Git: b34c59c; cambios sin commit. Esta PC no tiene instalación operativa, dependencias, DB, historia PAPER ni posiciones del caso observado. No se utilizó Binance, ni siquiera para obtener datos públicos.

El resultado implementado concentra las mejoras productivas en invariantes: riesgo significativo relativo, sizing reconstruible, contabilidad serializada, guards de ejecución, historial inicial y trazabilidad. Las variantes estratégicas permanecen en Research. No se modificaron los defaults de RSI75/25, TP1,1ATR/RSI48–52/volumen0,35, Breakout, targets/parcial/BE/trailing, minScore70, topN20, leverage ni maxPositions. El nuevo default de admisión relativo0,50 es una decisión operativa explícita; no proviene de optimización ni acredita que sea el óptimo económico.

**No hay resultados de rentabilidad ni pruebas de producción PASS.** Build, suite, MySQL, worker real, navegador, PAPER, recovery y cualquier ejecución LIVE: **NOT_TESTED_IN_THIS_ENVIRONMENT**. Este informe describe implementación/revisión estática, no certificación operativa.

### 16.2 Hallazgos clasificados y resolución

| Clasificación final | Hallazgo | Resolución / evidencia pendiente |
|---|---|---|
| BUG (A) | Detalle CLOSED confundía notional/margin remanentes con historia; LIVE sobrescribía quantity al reconciliar | Snapshot confirmado, proyección de fills/evidencia y separación remaining; registros antiguos sin evidencia siguen desconocidos |
| BUG (A) | decisionBusy después de await permitía callers concurrentes; faltaba guard de cupos persistidos dentro de ejecución | Guard síncrono, exclusión de entradas y count persistido; suite de concurrencia creada, no ejecutada |
| BUG (A) | Balance PAPER leído antes de cola; funding/cierre manual podían sobrescribir netPnl/cantidad de una instancia vieja | Configuration y Position frescos bajo locks en cola transaccional; test de cash events concurrentes; integración MySQL pendiente |
| BUG / STRUCTURAL (A/C) | STOP/lease perdido entre preparación y tarea encolada; validación de target LIVE sin tick final | PAPER verifica RUNNING dentro de transacción y lease al comenzar la tarea; post-fill usa target cuantizado; LIVE no ejecutado |
| BUG (A) | Parámetro numérico startTime de trades se descartaba al expandir args | Objeto {startTime,limit}; confirmación REST privada pendiente, sin conexión aquí |
| BUG (A) | Adaptive max cero sustituido por default; liquidez proxy podía subestimar costo PAPER | Nullish default y quoteVolume real en modelo compartido; costo futuro sigue siendo proxy |
| BUG (A) | Research dependía del orden de datasets para correlación contemporánea; cooldown RSI usaba reloj del host | Dos fases por timestamp y reloj histórico; pruebas de orden/prefijo temporal preparadas |
| BUG (A) | Research omitía gap adverso de stop, usaba extrema posteriores al cierre, cortaba trades completos a2.000 | Stop desde open adverso, excursiones de salida conservadoras y muestra íntegra; limitación OHLC explícita |
| BUG (A) | Funding Research podía truncarse a1.000 eventos; errores de descarga devenían financiación cero | Paginación por evento/deduplicación, ERROR ante fallo; test creado, descarga pendiente |
| BUG / DESIGN (A/B) | Etiqueta Challenger con policy Champion y promoción por conteo IS/Shadow | Evaluación real/versionada/hash, gate de OOS exacto; no auto-promote ni certificación estadística |
| DESIGN / STRUCTURAL (B/C) | Cualquier remanente positivo podía consumir un slot y carecía de explicación financiera | minimumEffectiveRiskFraction, presupuestos/multiplicadores/constraint y detalle humano |
| DESIGN (B) | Extremo MR sobrevivía a régimen incompatible; PullbackTrace reutilizaba observación vieja | Invalidación MR y trazas acotadas/reset; RSI/condiciones baseline conservadas |
| STRUCTURAL (C) | Score aparentaba precisión sin explicar constantes; correlación sin posición/ventana; muestra Learning inflada | Fuentes de componentes, pairs completos, count único/weightSum/ESS, diagnósticos por bucket |
| DOCUMENTATION (B/C) | Disponible/Utilizable/riskBasis/funding describían generaciones distintas; link de informe ausente; suite retirada | Semántica de código unificada en documentación existente, link reparado, suite permanente documentada |
| STRATEGY HYPOTHESIS (D) | Pullback real/HL, MR close/HIGH_VOL, compresión/expansión BO, TopN, calibración score, exits/costos | Variantes/diagnósticos explícitos Research; sin cambio silencioso de producción |
| TECHNICAL DEBT / LIMITATION (E) | Paridad histórica de book/filtros/Learning, Shadow reducido, datos antiguos, ejecución exacta/liquidación/stress | Delimitado abajo; no se fabricó evidencia ni se añadió VaR/ML para ocultarlo |

### 16.3 Micro posiciones y sizing

La observación externa de22,53 USDT es compatible con un remanente de presupuesto, pero no demuestra qué límite actuó ni su stop/margen/leverage. Sin su policy y journal no se atribuye causa real. El ejemplo de la suite es sólo mecánico: base10.000, pedido50, remanente direccional0,4506, stop2% ⇒ nocional22,53 y fracción0,9012%; el nuevo guard debe rechazarlo antes de crear una posición financiada.

Se mantiene Stop→riesgo→nocional→cantidad→menor leverage entero necesario. requestedRisk ya incorpora multiplicadores; authorizedRisk refleja caps/capital/redondeo/costos de entrada PAPER. El default0,50 permite recortar como máximo la mitad del pedido adicionalmente a esos multiplicadores. Está justificado como límite simple de uso del slot y conservación de intención, no como edge estimado. No se añade un mínimo absoluto ni otra barrera riesgo/base o notional/base sin fundamento de costo fijo/edge.

plan.sizing y postFillRisk permiten reconstruir pedido, base, presupuestos antes/después de costo y resultado final. La comisión/mark adverso determinista PAPER se reserva antes de abrir para que un plan al límite no viole automáticamente los caps tras su propio fill. LIVE siempre depende del fill/comisión confirmados y puede requerir flatten; jamás aumenta límites para aceptarlo. Un nocional pequeño intencional puede continuar siendo válido: la policy prohíbe residuos relativos, no importes pequeños universalmente.

### 16.4 Análisis por subsistema

| Subsistema | Comportamiento resultante / siguiente evidencia |
|---|---|
| Trend Pullback | Baseline conserva trend continuation near EMA. PullbackTrace v2, volúmenes candidato/recovery/trigger, profundidad/touch/cross/HL-LH persistidos. Research compara baseline/pullback real/HL-LH/sin fallback y sensibilidad; HL y quitar fallback pueden coincidir por la estructura lógica actual. No equivale a validar un pivot ni edge |
| Mean Reversion | RSI5m intrabar, extremo/expiry/cooldown/reset conservados. Régimen incompatible invalida candidato armado; luego exige nueva salida/reentrada. Research close-only/veto HIGH_VOL y agrupación por cambio observado de régimen; restart no reconstruye extremo intrabar |
| Breakout | Compresión<=1 y ATR5m>=0,45×ATR1h se conservan como proxies. Research compresión, ATR temporal del mismo timeframe, volumen/extensión, retorno al rango, stop-outs y MAE/MFE; sin tuning |
| Scanner | Universo→TopN volumen→análisis→Watch→ActiveWatch conservado. Escalas spread/funding fijas se publican y documentan. Recall20/30/50 sólo con panel independiente completo/timestamps; adquirirlo sigue pendiente, no se infiere desde Top20 |
| Opportunity Score | Ranking explicable, constantes de familia etiquetadas; ningún score/confidence es probabilidad. Buckets70–74/75–79/80–84/85–89/90+ incluyen sample/win rate/R/net/PF/DD cierres/MAE/MFE; admitidos/cerrados tienen sesgo de selección |
| Correlación | Pearson1h20–60 timestamps únicos/alineados; null desconocido conserva supuesto conservador mismo lado. positionId/coeficiente/status/sample/ventana/riesgo incluido y multipliers permiten reconstruir impacto. Penalidad ranking, sizing y cap tienen fines distintos; ventanas cortas no garantizan estabilidad bajo stress |
| Exits | Parcial/BE/trailing/time stop y prioridad se conservan. Suite cubre gestión productiva PAPER y cálculo Research; exitEvents/stopUpdates y contrafactuales NO_PARTIAL/NO_BE/NO_TRAILING permiten estudiar captura. MFE/MAE no es cash ni trayectoria de ticks reconstruida |
| PAPER | ENTRY/EXIT usan costo adverso común, inputs por salida ligados a orderId y fees separadas. Spread del último scan no es book de cada tick. Funding interval metadata/fallback8h existe en HEAD; tasa inicial/precio observado/downtime siguen estimados. Cost stress×1,5/2 sólo Research |
| Learning | Fórmula points±5/sizing0,8–1,05 y count gate conservados; count/weightSum/Kish ESS separados. Grupos anidados no se suman; ESS no crea independencia ni corrige autocorrelación. No ML/LLM ni modificación de hard limits |
| Accounting / capital | Una fuente financiera: realizado/cash/reserva/utilizable separados. Ganancia flotante no reinvertida, pérdida flotante limita capacidad sin asiento ficticio. Locks de balance/posición evitan escrituras desde snapshot financiero viejo; semántica UI/API/docs alineada |
| Decision Journal / UI | Guarda batch comparado, score, original signal reference, plan/multiplicadores/caps/constraints y cambio post-fill. Detalle ofrece resumen, explicación humana de entrada/sizing y tamaño histórico; desgloses técnicos/gestión/fills se consultan en API/journal. Datos antiguos ausentes: No disponible |

### 16.5 Cambios no realizados y fundamento

No se promueve ninguna variante, no se modifica minScore ni thresholds por resultados recientes, no se optimizan stops/targets/leverage y no se afirma rentabilidad. No hay muestra local ni OOS para respaldar esos cambios. No se cambia producción a candle-close MR ni se exige pullback real TP; únicamente se completan lifecycle/trazas y herramientas para probar hipótesis.

No se implementa VaR/covariance matrix ni ML/LLM: la información y el alcance actuales no justifican su costo ni permiten entrenar/calibrar sin leakage. No se añade otro suelo económico absoluto. No se inventa margen/leverage inicial LIVE antiguo desde exposición actual. No se emula order book/funding exacto ni ticks faltantes. Shadow no se reescribe como una segunda cartera completa; por eso su conteo no sustituye la nueva evidencia OOS.

V2, lockfiles, dependencias y migraciones existentes no se modifican. No se crea DB, cuenta, usuario, posición local, configuración operativa ni fixture de producción. No se ejecutan setup, install, migrate, build, doctor, servidor/frontend/motor, PAPER, Reset PAPER ni Binance. No commit ni push.

### 16.6 Archivos modificados y nuevos

Archivos existentes modificados (41; sólo V3):

```text
README.md
package.json
backend/package.json
backend/src/server.js
backend/src/services/engine.js
backend/src/services/execution.js
backend/src/services/exit.js
backend/src/services/features.js
backend/src/services/learning.js
backend/src/services/legacy-rsi.js
backend/src/services/policy-validation.js
backend/src/services/policy.js
backend/src/services/portfolio.js
backend/src/services/pullback-trace.js
backend/src/services/research-portfolio.js
backend/src/services/research-worker.js
backend/src/services/research.js
backend/src/services/scanner-view.js
backend/src/services/scanner.js
backend/src/services/scoring.js
backend/src/services/strategies.js
frontend/src/App.jsx
frontend/src/format.js
docs/ARCHITECTURE.md
docs/AUTONOMOUS_ENGINE.md
docs/BACKTESTING.md
docs/CAPITAL_MANAGEMENT.md
docs/CONFIGURATION.md
docs/DECISION_ENGINE_AUDIT.md
docs/GLOSSARY.md
docs/LEARNING_ENGINE.md
docs/LIVE_MODE.md
docs/MARKET_SCANNER.md
docs/OPPORTUNITY_SCORING.md
docs/PAPER_MODE.md
docs/PORTFOLIO_RISK.md
docs/PRODUCT_CONSOLIDATION.md
docs/REPOSITORY_MAINTENANCE.md
docs/STRATEGIES.md
docs/TROUBLESHOOTING.md
docs/USER_MANUAL.md
```

Archivos nuevos (10):

```text
backend/src/services/paper-costs.js
backend/src/services/position-history.js
backend/src/services/research-analysis.js
backend/test/helpers.js
backend/test/risk.test.js
backend/test/execution.test.js
backend/test/exits.test.js
backend/test/accounting-learning-history.test.js
backend/test/research.test.js
backend/test/market-strategies.test.js
```

**Migraciones nuevas: ninguna.** Se reutilizan JSON existentes thesis/allocation/features/proposal/portfolio/exitState y policy con default normalizado. La nueva policy aplica al cargar una configuración heredada que no tenga el campo; no altera snapshots antiguos ni exige backfill. Revisar este nuevo default al actualizar la PC operativa. Las migraciones001–015 siguen siendo las existentes.

### 16.7 Suite permanente y estado

Se agregan43 declaraciones de test en6 archivos, más helpers, usando node:test. npm test raíz delega a backend. No se agregan dependencias; requiere las normales ya declaradas. Helpers sustituye models/config antes de importar servicios, falla ante DB no prevista y usa guard de red. No necesita una instalación financiera operativa ni DB para la corrida unitaria en un entorno con dependencias.

Cobertura preparada: sizing/fracción/caps/post-fill/quantization; maxPositions/concurrencia/STOP/lease; stale y HTF cerradas; ownership e idempotencia; historial cerrado/fills/parciales; parcial/BE/trailing/time stop; balance y funding/cierre concurrentes; realizado/flotante/reinversión; Learning count/ESS/solapamiento; Research prefijo temporal/capital compartido/orden/cooldown/OOS/costos/funding/buckets/evidencia Challenger. Matriz por archivo en [mantenimiento](REPOSITORY_MAINTENANCE.md#suite-permanente).

**Todos estos tests están NOT_TESTED_IN_THIS_ENVIRONMENT.** El conteo anterior es estático, no tests aprobados. Los dobles mecánicos no simulan una DB productiva para declarar que funciona. El build JSX y la QA visual también requieren el entorno preparado.

### 16.8 Validado en esta PC

Controles realmente ejecutados, sin evaluar servicios:

- Lectura/contraste de fuentes y documentación relevante; búsqueda de usos, fórmulas, imports/exports y persistencia; revisión del diff.
- Node v20.18.0: node --check en57 archivos .js de backend/tests/scripts y syntax-only ESM por stdin para .js frontend;0 errores. No valida JSX, resolución de paquetes externos ni comportamiento.
- Búsqueda estática de140 referencias relativas require/import:0 archivos destino ausentes. No equivale a ejecutar imports ni garantiza compatibilidad de SDK.
- Parse JSON de5 manifests/lockfiles con herramientas builtin;0 errores. Lockfiles sin cambios; no resolución/instalación de dependencias.
- Revisión de links locales README/docs: sin destinos de archivo ausentes. No certifica anchors o URLs externas.
- git diff --check sin errores; git status/diff revisados. Cambios confinados al repo V3, sin commit/push. No se crearon artefactos operativos.

Estos resultados autorizan únicamente la conclusión de coherencia/sintaxis estática en el alcance indicado.

### 16.9 Requiere validación en la PC operativa

| Pendiente | Motivo / comprobación exacta |
|---|---|
| npm test | Dependencias ausentes aquí; ejecutar los43 casos y registrar resultado real, corrigiendo fallos antes de PAPER |
| build/JSX/UI | Dependencias y navegador; compilar y revisar Detalle nuevo/antiguo, unidades y resumen desktop/móvil |
| migrate/doctor | DB/instalación ausentes; comprobar esquema existente, backups, migraciones y conservación del ledger |
| MySQL/worker/API | Aislamiento/locks/cola/recovery reales no reproducidos aquí; validar transacciones y Research en instalación preparada |
| Scanner/PAPER/exits | Requieren servicios/datos públicos; esperar triggers reales o dejar integración pendiente; tests técnicos no prueban oportunidad espontánea |
| Research/OOS/recall/costos | Faltan datasets/panel ampliado; obtener muestra temporal independiente, hashes y análisis por símbolo/régimen |
| LIVE/privada | No autorizado en esta tarea; queda fuera del procedimiento PAPER y requiere validación/autorización separadas |

Estado de todas las filas: **NOT_TESTED_IN_THIS_ENVIRONMENT**. El [procedimiento operativo de21 pasos](REPOSITORY_MAINTENANCE.md#validación-en-la-pc-operativa) especifica backup/versión/policy, deps, migrations, build, doctor, suite, PAPER/scanner/señal/sizing normal/micro rejection/SL-TP/parcial/BE/trailing/time stop/cierre/historia/accounting/Learning/Research y restart/ownership. No se ejecutó ningún paso operativo aquí. Registrar PASS sólo con evidencia ejecutada; señal/triggers ausentes permanecen pendientes, sin forzarlos mediante tuning.

### 16.10 Riesgos residuales e hipótesis pendientes

1. El nuevo suelo0,50 puede rechazar oportunidades que antes entraban y bajar frecuencia. Debe observarse admisión/utilización/slot/costos; no se justifica bajarlo para producir más trades ni subirlo por ganadores recientes. No certifica relevancia económica absoluta.
2. PAPER slippage sigue siendo un proxy; spread/liquidez del scan pueden envejecerse durante stress. Stops/gaps/latencia/libro real pueden perder más de1R y fees/funding futuros no están incluidos en el riesgo al SL. No existe garantía de liquidación exacta.
3. Funding PAPER mantiene tasa de entrada y precio observado, no mark/time exactos de cada evento perdido. Recovery/downtime no fabrica ticks ni pagos exactos. Corregir fidelidad requiere evidencia temporal/ledger de funding independiente.
4. Correlación20–60 horas no controla cambios de régimen/stress ni relaciones no lineales. Unknown conserva supuesto prudente. ESS Kish sólo corrige concentración de pesos, no dependencia entre trades.
5. Research aproxima intravela desde OHLC1m; gaps/datos incompletos, proxies de book, filtros actuales, supervivencia de símbolos y falta de reentrenamiento Learning impiden equivalencia exacta productiva. Guardar hashes identifica el dataset, no demuestra su integridad de mercado.
6. OOS por ventana reinicia capital y posiciones; agregado de cierres no es una trayectoria capitalizada continua. Buckets tienen selección/censura de abiertos y DD de cierres. Sensibilidad sobre el holdout consume esa evidencia: confirmar en otro período no inspeccionado.
7. Shadow conserva hard SL/TP simples sin todas las salidas/costos/cartera del Research compartido. No basta para promoción. El gate OOS implementado es un mínimo de identidad/muestra/ventanas, no exige significancia ni rentabilidad positiva por sí mismo: revisión humana indispensable.
8. Top20 puede omitir setups; no hay medición real de recall en esta PC. El collector Top50 independiente y sus costos/observaciones aún deben obtenerse; un panel de conteos no prueba su propio lifecycle.
9. Datos iniciales LIVE antiguos sobrescritos sin fills/snapshot pueden ser irrecuperables; se muestra desconocido. No se hace reparación retrospectiva ficticia de registros antiguos.
10. Exclusión de entradas/cupos y cola financiera se probarán mecánicamente y en MySQL. Portfolio/marks tienen timestamps de observación, no atomicidad universal con ticks o confirmaciones remotas. Integración debe validar cambios de saldo, STOP/lease, gestión/cierre concurrentes y recovery; PAPER no demuestra LIVE.

Hipótesis D prioritarias: pullback real vs proximidad EMA; HL-LH/fallback; MR close/HIGH_VOL/cambio cercano de régimen; compresión/expansión temporal/false breakout; recall TopN; discriminación de score por bucket; costos stress; aporte marginal de parcial/BE/trailing. Exigen más muestra PAPER y OOS temporal, control de leakage/múltiples comparaciones, robustness por símbolo/régimen y revisión manual. No se infiere edge por intuición ni por esta implementación.

### 16.11 Documentación y estado Git final

Se actualizaron los17 documentos obligatorios, además de README y GLOSSARY, manteniendo este documento como auditoría y REPOSITORY_MAINTENANCE como suite/procedimiento. Funding ya era metadata+fallback8h en HEAD base; la divergencia antigua era documental. Disponible/Utilizable/riskBasis se corrigieron según AccountingService, no se alteró su fórmula para fabricar capital. Versiones de ejecución/modelos se conservan por snapshot; no se reetiqueta historia.

Estado final esperado/revisado:41 archivos tracked modificados +10 nuevos (51 paths). Git HEAD sigue en b34c59c; ningún archivo staged, ningún commit/push. git diff --stat describe sólo tracked; los10 nuevos se muestran con git status --short --untracked-files=all y no deben omitirse al revisar/integrar. git diff --check limpio. El worktree es deliberadamente no limpio porque contiene esta implementación pendiente de revisión y validación operativa.

## 17. Ajuste de presentación tras revisión del frontend

Sobre HEAD `bf6dd38`, a pedido del operador: Mercados muestra Watch Score con dos decimales fijos en tabla y chips Active Watch; spread/funding también con dos decimales fijos en porcentaje. Funding conserva conversión tasa×100 y ausencia de datos se presenta como —. El formato conserva el valor y ranking internos.

Se retiraron de PositionDetail los desplegables «Detalle de señal, score y sizing» y «Recorrido de la operación». Se conserva el resumen financiero/histórico y «Por qué abrió esta operación» con explicación humana del sizing. Los desgloses de señal, presupuestos, score, Learning, correlación, trazas, fills y gestión siguen persistidos y disponibles en API/journal. El cambio es de presentación y no modifica backend, estrategias, riesgo ni contabilidad.

En Configuración → Estrategias → Reversión a la media, el check «Dynamic RSI» ocupa una fila independiente encima de la grilla de inputs. Sobrecompra/Sobreventa vuelven a iniciar la primera fila juntas; el valor dynamicEnabled y su guardado conservan el comportamiento anterior.

Build JSX y revisión visual en navegador: **NOT_TESTED_IN_THIS_ENVIRONMENT**. En PC preparada, ejecutar `npm run build` y comprobar Mercados con scores enteros/fraccionarios y porcentajes cero/positivos/negativos, además de Detalle abierto/cerrado y registros antiguos sin datos; las dos secciones retiradas no deben aparecer. No requiere migraciones.
## Auditoría de recuperación

ENGINE_STATE_CHANGED registra transiciones deduplicadas con causa, componente, código y política. Event/Decision correlacionan el ciclo; un Event sin stack/SQL no identifica la sentencia del deadlock. En 2026-09-30 10:17 UTC hubo ENGINE_ERROR por deadlock MySQL y DEGRADED persistido, sin evidencia registrada de pérdida de lease. fail() era un latch sin retry; scan/exits continuaban. Mantenimiento nuevo valida infraestructura, scanner, posiciones, riesgo y contexto antes de recuperación PAPER conocida; causas desconocidas, lease perdido y LIVE requieren START/reconciliación.
En el mismo proceso anterior, NEARUSDT ejecutó partial y break-even mientras DEGRADED (Events 54/55), hubo un START explícito recibido a las 10:42 UTC (Events 58/61), y NEARUSDT cerró por TAKE_PROFIT a las 10:52 UTC (Event 68). El código nuevo aún no estaba cargado. El historial no atribuye el actor del START.

## Auditoría de trazabilidad de posiciones

La inspección read-only de NEARUSDT confirmó evidencia suficiente para reconstruir: apertura 119 a 5,071757, margen 603,5391, SL inicial 4,962020, riesgo 13,0588; parcial 39,27 a 5,235213 con PnL bruto 6,4189, comisión 0,0925, margen liberado 199,1679 y remanente 79,73; BE a 5,076322 tres segundos después; cierre final por TAKE_PROFIT. No se modificó la operación para obtener esta evidencia.

La API no fabrica pasos ausentes. Initial exposure usa fill/snapshot confirmado; current exposure usa remanente persistido; timeline agrupa fills por Order y ordena stop/funding/recovery. El neto de posición conserva la fuente de verdad `Position.netPnl` y se verifica contra bruto − fees + funding. El desglose diario se obtiene directamente de fills del día.
# Límite entre decisión y ejecución LIVE (30/09/2026)

La oportunidad SOLUSDC SHORT #12 pasó selección y plan, y Binance llenó la entrada aunque Decision/Opportunity quedaron `REJECTED_EXECUTION` tras una excepción contable. Por ello `REJECTED_EXECUTION` no demuestra ausencia de fill. La [auditoría LIVE](LIVE_AUDIT_2026-09-30.md) exige reconstruir intent, clientOrderId, órdenes y userTrades para clasificar un resultado de ejecución. No modifica la lógica de estrategia ni evalúa su rentabilidad.
