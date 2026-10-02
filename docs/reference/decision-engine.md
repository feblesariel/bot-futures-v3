# Motor de decisiones

Referencia de reglas, fórmulas y fuentes implementadas. Los snapshots de una operación prevalecen sobre los defaults actuales; un score no es una probabilidad ni una prueba de rentabilidad.

## Identidad y terminalidad de Oportunidades V3 Pro

La identidad nueva es `mode:asset:symbol:strategy:direction:V3.1:signal:UUID`. El UUID representa la tesis activa emitida por el detector: cambiar `cycleId` no crea otra Opportunity. Una nueva tesis emitida con otro UUID sí tiene identidad independiente. Un reinicio busca la clave canónica o el UUID exacto en `decisionHistory.activeInstance`, scoped por contexto, contrato, estrategia y dirección. Reutiliza el registro anterior sin reescribir claves ni fusionar duplicados históricos.

La fecha de detección Pro pertenece a la primera observación de la tesis y no se desplaza con cada actualización o ciclo. Las features y sus timestamps continúan describiendo cada observación real. Se conserva la fecha almacenada de los registros anteriores, sin reconstruir ni reescribir historia.

El primer terminal publicado queda inmutable (status, motivo, fecha y vínculo a posición). Un terminal no vuelve a DETECTED/WATCHING/READY. Evidencia posterior puede agregarse al historial como `POST_TERMINAL_EVIDENCE`, sin reemplazar el resultado. La pérdida de confirmación de un UUID removido por el detector finaliza su observación como INVALIDATED; el vencimiento usa EXPIRED. No modifica los checks del detector ni su persistencia.

Durante el handoff ya iniciado hacia ejecución, resets/expiry no publican un terminal prematuro: conservan evidencia y esperan el resultado real del pipeline. El marcador transitorio sólo protege trazabilidad; no altera órdenes, stops, reconciliation ni permisos financieros. Tanto terminales concurrentes como resultados posteriores mantienen una única causa principal. Las observaciones auxiliares posteriores no modifican el checklist principal.

Score bajo con señal todavía viva es `SCORE_BELOW_THRESHOLD`, no terminal. Los scores conservan snapshots exactos y hashes propios; revalidar no modifica snapshots anteriores. Decisions Pro equivalentes se deduplican por UUID, estado, reason, score, snapshot y posición, con firma persistida para restart. V3 Base conserva su identidad y comportamiento anteriores. No se migran balances, historia ni configuración financiera.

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

Active Watch default 8, máximo 10. Orden: priority descendente, después volumen. El cutoff es el score del N.º contrato. Se conserva residente durante default 10 min si todavía >= cutoff-8. Después se rellenan plazas por ranking. No existe desempate alfabético explícito. El timer usa `max(60000,policy.scanMinutes*60000)` (default 5 minutos), con validación de 1 a 1.440 minutos. SCAN_INTERVAL_MS ya no gobierna el escaneo.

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

Sumas propias: openRisk=sum(plannedRiskUsd) sólo de posiciones V3; un cero explícito válido sigue siendo cero, no se convierte en 5% del nocional. Sólo riesgo propio ausente/inválido usa fallback=5% nocional. LONG/SHORT propios suman riesgos por lado; net=LONG-SHORT. Las externas se excluyen también de maxPositions y concentración por estrategia; se evalúan separadamente con riesgo mark-stop confirmado o proxy de 5% del notional, límites de cuenta sobre patrimonio Binance y disponible real. No tienen R propio V3. [Fórmulas externas y motivos](../operations/live-mode.md#patrimonio-disponible-y-riesgo-externo). La correlación reserva riesgo cuando misma dirección y corr>=policy.threshold(default 0,7); presupuesto correlacionado V3 y presupuesto correlacionado de cuenta externa son independientes. Pares con positionId, riesgo, coeficiente, sample, rango temporal, supuesto conservador e inclusión en presupuesto quedan auditables. Se conservan tres mecanismos intencionales: penalización de ranking (threshold fijo0,7), multiplier de sizing0,65 (threshold policy) y hard cap agregado correlacionado. No son muestras independientes ni probabilidades; no existe modelo VaR.

Risk basis=`capital` operativo calculado por AccountingService; OFF añade cap initialBotEquity. Capital=`max(0,min(realizedCapital,botEquity,accountEquity))`; realizedCapital no incluye flotante ni ganancias externas. OPEN risk máximo=riskBasis*maxTotalOpenRiskPct/100. Máximos directional/strategy/correlated/symbol tienen la misma base. Cuenta de posiciones y conflicto de símbolo bloquean entradas. Externas afectan exposición y Binance disponible sin restar dos veces margen. Fórmula única: [Capital](capital-management.md).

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

MaxPerTrade y símbolo tienen caps explícitos incluso si Learning positivo eleva requestedPct. Se rechaza stopFraction<0,001 o>0,15 y RR<1,5. authorizedRisk/requestedRisk debe ser >=minimumEffectiveRiskFraction (default 0,5) tras caps, capital, quantization y reserva de costos PAPER. Un remanente positivo menor se rechaza con REJECTED_INSUFFICIENT_MEANINGFUL_RISK; un presupuesto cero tiene motivo direccional/estrategia/correlación/riesgo específico. No se etiqueta todo como capital insuficiente. Véase justificación y budgets en [Portfolio Risk](portfolio-risk.md).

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

Research productivo ejecuta el cálculo en un worker thread y usa `simulatePortfolio`: un timeline común administra posiciones antes de comparar candidatos, comparte saldo/margen/riesgo, llama plan/postFill y mantiene locks diarios/semanales/DD, concentración y correlación por timestamps. Cierres alimentan cooldown de símbolo y RSI. `portfolioize` ya no participa del flujo productivo. Production y Research usan HTF cerradas. Límites restantes: proxies históricos de spread/profundidad, filtros actuales, scoring base V3 o Learning cronológico V3 Pro, batching por minuto y aproximación OHLC. No se anuncia validación suficiente para LIVE.

Walk-forward: train/test/step configurables; warm-up10d, IS y OOS separados. Config fija por ventanas, no entrenamiento ML ni optimización automática. Ahora se rechaza step<test para evitar OOS superpuestos. Cada ventana obtiene drawdown mark-to-market de la portafolio compartida y conserva aparte DD de cierres; el agregado OOS sobre trades es de cierres y no representa una única trayectoria capitalizada entre ventanas. Se conserva la advertencia sobre longestDD si la recuperación no ocurre antes del final.

## 13. Trazabilidad y límites de la evidencia

`engine.journal`, `persistOpportunity`, `finalizeOpportunity`: Decisions/Opportunities/MarketSnapshots/Positions/Orders/Fills permiten recuperar símbolo, régimen, features, desglose, portafolio, sizing, motivos e IDs. La pantalla usa paginación real de todo el histórico en backend (20 por página, máximo 100) y filtros de UTC/date/symbol/strategy/outcome/regime/environment. Todas las lecturas de posiciones, oportunidades, decisiones, eventos, learning y research se restringen al contexto activo; links anidados también se validan. PnL y excursiones se mantienen en memoria; MFE/MAE se guarda al primer update, checkpoints cada 30s y flush al cierre/cambio de contexto/shutdown, no por tick.

Una penalización de correlación y un rechazo REJECTED_CORRELATION son resultados distintos. Reconstruya cada decisión desde sus snapshots e IDs; no infiera un rechazo que no fue registrado. Pruebas de fixtures no son selecciones espontáneas de mercado ni justifican tuning productivo.

## 14. Instrumentación Trend Pullback, sin tuning productivo

`PullbackTrace.observe` v2 registra trendDetectedAt, pullbackStartedAt, extremo previo, máxima profundidad adversa, distancia EMA20, EMA touch/cross, higherLow/lowerHigh, ROC5/RSI/volume ratio/volumen medio, recoveryEventAt y confirmationAt. Conserva hasta 48 slots de vela (actualizaciones de la misma vela reemplazan el slot), no un array infinito por tick. Reinicia ante gap>5min, pullback con edad>=48×5min, pérdida de elegibilidad, cierre o reset de contexto. Se persiste en features.setupTrace del candidato y en decisiones NO_SETUP deduplicadas por símbolo/vela 5m.

En V3 Base TREND_OBSERVED, NEAR_EMA, REAL_PULLBACK_OCCURRED y RECOVERY_CONFIRMED son diagnóstico. La corrección observada es movimiento adverso de precio, no una certificación de swing estructural. En V3 Base el requisito de pullback previo o higherLow estricto se aplica a variantes Research; V3 Pro productivo lo exige según policy. Esto conserva los thresholds del baseline V3 (1,1 ATR, RSI48/52, volumen0,35, buffer0,45 ATR). setupTrace conserva tiempos, profundidad, volumen candidato al primer acercamiento a EMA, volumen de recuperación y volumen trigger sólo cuando pasan todos los filtros del setup; se consulta mediante API/journal. Una recuperación inferida por trayectoria no prueba que el trade ganará.

## 15. Separación de entornos y reset

PAPER/LIVE poseen políticas, stablecoin, versiones Champion/Challenger y datasets separados. Migración 013 normaliza el presupuesto PAPER al initial capital simulado sin reset de rendimiento; LIVE conserva una asignación independiente. Cambiar contexto exige STOPPED y ninguna posición propia abierta; cancela timers/callbacks, espera jobs en vuelo, vacía caches/WS/watchlist y recarga el nuevo contexto. Requests del modo anterior son rechazados por el backend, y React descarta respuestas antiguas mediante epoch.

Reset total PAPER es transaccional, con confirmación RESET PAPER y aceptación adicional de posiciones simuladas abiertas. Borra Position/Order/Fill, Decision/Opportunity/Event/MarketSnapshot/BacktestRun/FinancialAccount/RiskState PAPER, reinicia capital y versiones PAPER, y vacía runtime/cooldowns/shadow. No toca filas LIVE ni secrets/login. Research en ejecución bloquea reset/cambio de entorno para evitar que un job repueble el dataset borrado.

## 16. Presentación y recovery

El detalle humano utiliza contexto persistido de entrada y muestra Inicial → Actual sólo ante diferencias confirmadas. Presenta hasta tres motivos principales; el desglose técnico completo permanece en API/journal y persistencia, sin secciones avanzadas en el modal normal. Los datos históricos ausentes se muestran como No disponible; un neto sin fees valoradas queda pendiente. [Presentación](../getting-started/user-manual.md#posiciones-y-detalle).

Una Decision REJECTED_EXECUTION no prueba ausencia de fill. Para clasificar el resultado se consultan intent, clientOrderId, órdenes y trades. La resolución e idempotencia se documentan en [Reconciliación](order-reconciliation.md).

## 17. Neto LIVE y aprendizaje

Learning excluye PENDING y FILL_UNKNOWN, incluso si un registro antiguo conserva netPnl cero. La valoración completa invalida su cache. Fee nativa conocida sin equivalente histórico no equivale a fallo de ejecución si posición, protección y reserva están confirmadas. [Comisiones](live-commissions.md).

## 18. Límites y validación

Las reglas deterministas se verifican con la suite permanente. Transacciones, WebSocket, worker, interfaz y ejecución real requieren comprobaciones de integración separadas. [Procedimiento](../operations/repository-maintenance.md).

## V3 Pro productivo

Las ecuaciones baseline V3 anteriores permanecen disponibles. V3 Pro no es un Challenger obligatorio: policy.strategyEngineVersion selecciona una implementación compartida por PAPER/LIVE. Véanse [estrategias](../trading/strategies.md) y [score](../trading/opportunity-scoring.md) para reglas nuevas. Las nuevas Opportunities/Decisions incluyen versión en JSON; claves de tesis incluyen versión para evitar sobrescribir historia de otro motor.

Pullback real, recovery y confirmación reemplazan NEAR_EMA como admisión TP. BO añade expansión ATR temporal/cuerpo/cierre y pace. Regime utiliza separación/eficiencia/ATR relativo correcto. RevalidateOpportunity es stateless y vuelve a comprobar la tesis, no sólo TTL/elegibilidad. Score se actualiza con la evidencia vigente antes de ejecutar en ambos modos. Los cambios no relajan PortfolioRisk ni el flujo LIVE seguro.

Runner opcional TP/BO conserva parciales defaults y hard SL+TP de seguridad confirmado. Los snapshots guardan versión, exitPolicy, partialTaken, BE, trailing, Stop, time stop y excursiones. Hitos0,25/0,5/1/1,5/2/3/4R conservan primer timestamp observado; timeToPartial sólo se registra tras parcial confirmado. MFE/MAE se normalizan contra distancia inicial y cantidad original. MAE before winner significa máxima excursión adversa antes del cierre neto positivo; giveback usa precio de salida registrado (ponderado cuando la contabilidad así lo informa). Ticks/OHLC no prueban un camino continuo; históricos sin cruces no reciben timestamps inventados.

Learning V3 Pro utiliza bootstrap symbol-day/confianza; Research lo alimenta con cierres previos y reloj histórico. V3 conserva fórmula de Learning y Research base. Comparaciones y factor isolation no activan políticas ni declaran ganador.

## Oportunidades: lifecycle explicable

Oportunidades muestra únicamente Opportunities activas al abrirse. `DETECTED`, `WATCHING` y `READY` cuentan; `EXECUTED`, cualquier descarte, `INVALIDATED` y `EXPIRED` no cuentan. Esta definición se comparte con Centro de mando. Las únicas tabs son En evaluación, Ejecutadas y No ejecutadas. Esta última agrupa todos los estados terminales no ejecutados, incluidos REJECTED y variantes, INVALIDATED y EXPIRED; conserva status, terminalReason e historia sin modificaciones. El histórico utiliza paginación backend (20 por página, máximo 100), orden detectedAt DESC / id DESC y scope de entorno/moneda. GET /api/decision-opportunities/counts agrega los estados en SQL sin cargar filas históricas. El contador activo de la UI procede del mismo snapshot del Centro de mando, y la agregación usa el mismo predicado canónico. /opportunities es la ruta visible; /decisions mantiene compatibilidad mediante redirect en el navegador.

`decisionHistory.lifecycle` guarda transiciones con timestamp, tipo, código interno, razón humana y evidencia disponible. `CONFIRMATION_STARTED`, `CONFIRMATION_CONFIRMED` y `CONFIRMATION_RESET` acompañan al certificado V3 Pro existente. Los códigos de reset describen condiciones reales: por ejemplo `RSI_RECOVERY_LOST`, `MOMENTUM_LOST`, `ATR_EXPANSION_LOST`, `REGIME_NO_LONGER_ELIGIBLE` y `FRESHNESS_LOST`. Los checks con más de una condición conservan el motivo compuesto; no se atribuye arbitrariamente la falla a una sola parte. Valores anteriores/actuales/requeridos se guardan sólo si existen.

Expiración y resultados terminales quedan en la misma historia, sin una segunda fila de Decision por cada tick. Un TTL cuyo inicio de confirmación fue observado, sin confirmación posterior, muestra que no confirmó a tiempo; no inventa la condición que la interrumpió. Si no se instrumentó la confirmación histórica, el motivo muestra No disponible. Una incidencia de ejecución no prueba ausencia de fill. El detalle termina en execution handoff y enlaza la posición cuando existe.

El checklist diferencia Cumplió, No cumplió y No evaluado / sin evidencia persistida. Históricos sin policy snapshot muestran No disponible para los thresholds de entonces; nunca se sustituyen por configuración actual. Las rutas de auditoría originales no cambian.

La presentación utiliza fecha y hora canónicas, sin salto de línea, y ordena fecha, contrato, dirección, estrategia, estado, score y resultado. Todas las pantallas usan `DD/MM/AAAA HH:mm:ss`, formato de 24 horas y zona horaria local del navegador; las timelines comparten el mismo criterio horario. Las columnas distribuyen todo el ancho disponible. En tablet/móvil las filas se apilan. El detalle comparte el lenguaje visual de posiciones: identidad, conclusión inmediata, resumen compacto y razones de la estrategia traducidas únicamente desde checks aprobados persistidos. Score y mínimo proceden del snapshot y se muestran con dos decimales; la composición queda colapsada.

La timeline principal muestra hitos y un único terminal identificado por el código/motivo publicados para la Opportunity. Eventos posteriores o descartes auxiliares permanecen en Información técnica, cerrada inicialmente junto con los controles, parámetros y evidencia completa. La proyección frontend no evalúa estrategias, no completa checks ausentes y no modifica lifecycle, historial ni persistencia.

---

[Volver al índice](../README.md)
