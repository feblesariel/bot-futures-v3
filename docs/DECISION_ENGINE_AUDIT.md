# Auditoría exacta del motor de decisiones V3

Lectura del código al 28/09/2026. No es una descripción aspiracional ni una validación de rentabilidad. Los valores guardados en cada operación prevalecen sobre defaults actuales. Consulte [consolidación de producto](PRODUCT_CONSOLIDATION.md) y [pruebas reproducibles](REPOSITORY_MAINTENANCE.md). Esta revisión documenta reglas del código, no resultados privados de una cuenta.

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

Minimum score default70, configurable. Ranking se agrupa en ventana3s (`engine.onTick`); compara **score**, RR, liquidez, menor spread, menor abs(funding), en ese orden. No hay banda de empate ±X puntos: RR interviene sólo si score exactamente igual. No hay desempate histórico extra ni concentración fuera de score/risk. Score se prepara contra portfolio inicial del batch; después de cada apertura se recalcula el presupuesto para la siguiente, no se reordena todo el batch desde cero.

## 10. Portfolio, sizing, leverage y post-fill

`PortfolioRiskEngine` (`portfolio.js`): Pearson de hasta60 returns1h, mínimo20. Se emparejan únicamente timestamps compartidos, con mínimo 20 y máximo 60 observations. Sample menor al mínimo devuelve value=null/status=INSUFFICIENT_DATA; varianza cero produce INSUFFICIENT_VARIANCE, nunca coeficiente cero ficticio. Correlación desconocida de la misma dirección se trata conservadoramente como 1 para presupuesto/scoring, y se muestra desconocida en UI.

Sumas propias: openRisk=sum(plannedRiskUsd) sólo de posiciones V3; un cero explícito válido sigue siendo cero, no se convierte en 5% del nocional. Sólo riesgo propio ausente/inválido usa fallback=5% nocional. LONG/SHORT propios suman riesgos por lado; net=LONG-SHORT. Las externas se excluyen también de maxPositions y concentración por estrategia; se evalúan separadamente con riesgo mark-stop confirmado o proxy de 5% del notional, límites de cuenta sobre patrimonio Binance y disponible real. No tienen R propio V3. [Fórmulas externas y motivos](LIVE_MODE.md#patrimonio-disponible-y-riesgo-externo). La correlación reserva riesgo cuando misma dirección y corr>=policy.threshold(default0,7); presupuesto correlacionado V3 y presupuesto correlacionado de cuenta externa son independientes. Pares con riesgo/coeficiente y marca external quedan auditables. Se conserva **penalización de score y reducción de sizing**, dos mecanismos intencionalmente distintos; no existe modelo VaR.

Risk basis=`min(allocated,botEquity,accountEquity)`; OFF autoCompound añade cap initialBotEquity. OPEN risk máximo=riskBasis*maxTotalOpenRiskPct/100. Máximos directional/strategy/correlated/symbol tienen misma base. Cuenta de posiciones y conflicto de símbolo bloquean entradas. Externas nunca contribuyen a Bot Equity; sí consumen exposición/riesgo y Binance available, no se resta dos veces su margen del presupuesto propio.

```
quality = clamp((score-55)/35, 0.35, 1)
volatility = ATR%5m>2 ? 0.7 : ATR%5m<0.05 ? 0.75 : 1
correlation = maxSameDirectionCorr>=threshold ? 0.65 : 1
drawdown = normal 1; DD>=0.4*hardDD 0.75; DD>=0.75*hardDD 0.5
historical = clamp(learningMultiplier,0.8,1.1)  // Learning produce como máximo1.05
liquidity = spread>0.65*maxSpread ? 0.8 : 1
requestedRiskPct = maxPerTradePct * producto de multiplicadores
riskUSD = min(requestedRiskPct*riskBasis/100, presupuesto total restante,
              presupuesto directional/strategy/correlated restantes, symbolCap)
stopFraction = abs(entry-invalidation)/entry
notional = riskUSD/stopFraction
quantity = floor((notional/entry)/stepSize)*stepSize
```

`maxSymbolRiskPct<=maxRiskPerTradePct` actúa como cap final incluso si el multiplicador histórico positivo eleva requestedPct. Se rechaza stopFraction<0,001 o>0,15 y RR<1,5.

Leverage: menor entero empezando1 que permite notional/leverage<=freeCapital, hasta maxLeverage. Si no cabe, reduce notional a free*maxLeverage. Bracket limita initialLeverage; liquidationDistance aproximada=`1/leverage-maintenanceRatio` (fallback0,005); requiere stopFraction*liquidationSafetyMultiple(default1,5)<liquidationDistance. No es el precio exacto de liquidación Binance: no utiliza `cum`, comisiones ni fórmula completa de tiers.

Quantization aplica MARKET_LOT_SIZE con step positivo o LOT_SIZE; verifica minQty/maxQty/minNotional. Tras redondear se recalculan notional/margin/risk. PAPER obtiene fill adverso y **valida otra vez** maxPerTrade/total/directional/strategy/correlated/positions/allocated/leverage/bracket/liquidation. Post-fill inadmisible: no posición PAPER, `REJECTED_POST_FILL_RISK`. LIVE confirma fill y, si viola límites, intenta flatten reduce-only de cantidad propia; una exposición ajena mezclada bloquea la mutación y exige revisión.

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

PAPER entry slippage = base + min(adaptiveMax, spreadFraction*0,35 + (liquidity<50M?0,0003:0) + min(0,0005,ATR%/10000)). Exit usa slippage base. Fees por fill; funding PAPER usa tasa/nextFundingTime guardados y luego supone8h: intervalos y tasas posteriores variables requieren mejora, no se afirma contabilidad funding exacta a largo plazo. Funding histórico Research usa los eventos reales descargados.

## 12. Learning, versionado y Research

`LearningEngine.stats`: últimas500 cerradas propias del modo y stablecoin activos (PAPER limita además a la generación actual), half-life90d, minimum50 operaciones por grupo. `weight=0.5^(ageDays/halfLifeDays)`. ExpectancyR simple=media realizedR; weighted= sum(R*w)/sumw. PF=sum net positivos/abs(sum net negativos), null si no pérdidas. Buckets score10puntos; volatilidad LOW<0,3, HIGH>1,5, NORMAL restante. Grupos strategy, regime, symbol, settlement, direction, volatility, score, strategy+regime, strategy+regime+direction.

Adjustment sólo usa los3 grupos strategy/regime/direction, strategy/regime, strategy con sample suficiente. Promedia weightedExpectancyR; points=`clamp(round(expectancy*300)/100,-5,5)`; sizing=`clamp(1+expectancy*0.1,0.8,1.05)`. Grupos se solapan: sample agregado puede contar mismo trade varias veces, **no es muestra independiente**. Mínimo usa count sin decay, no effectiveSample. Cache5min. No cambia hard limits, indicadores ni código fuente. Sin muestra suficiente no aplica ajuste.

Champion/Challenger guarda weights/policies/minScore versionados. Promoción requiere evidencia backtest/shadow con sample mínimo y confirmación humana; no es automática. Shadow usa config independiente y mercado compartido, 0 órdenes Binance; sus outcomes simulados no certifican performance LIVE.

Research `simulate` reutiliza StrategyEngine, score, PortfolioRiskEngine.plan/postFill y cálculo trailing. Histórico1m aproxima intravela5m; contextos mayores cerrados, sin velas futuras. Stop gana si stop/target coinciden en misma1m. Se corrigió expiración histórica comparada erróneamente con Date.now del host y saldo que omitía funding. Holdout local ejecuta simulaciones separadas sin posiciones heredadas desde in-sample.

Research productivo ejecuta el cálculo en un worker thread y usa `simulatePortfolio`: un timeline común administra posiciones antes de comparar candidatos, comparte saldo/margen/riesgo, llama plan/postFill y mantiene locks diarios/semanales/DD, concentración y correlación por timestamps. Cierres alimentan cooldown de símbolo y RSI. `portfolioize` ya no participa del flujo productivo. Production y Research usan HTF cerradas. Límites restantes: proxies históricos de spread/profundidad, filtros actuales, scoring base sin reentrenamiento Learning, batching por minuto y aproximación OHLC. No se anuncia validación suficiente para LIVE.

Walk-forward: train/test/step configurables; warm-up10d, IS y OOS separados. Config fija por ventanas, no entrenamiento ML ni optimización automática. Ahora se rechaza step<test para evitar OOS superpuestos. Cada ventana obtiene drawdown mark-to-market de la cartera compartida y conserva aparte DD de cierres; el agregado OOS sobre trades es de cierres y no representa una única trayectoria capitalizada entre ventanas. Se conserva la advertencia sobre longestDD si la recuperación no ocurre antes del final.

## 13. Trazabilidad y límites de la evidencia

`engine.journal`, `persistOpportunity`, `finalizeOpportunity`: Decisions/Opportunities/MarketSnapshots/Positions/Orders/Fills permiten recuperar símbolo, régimen, features, desglose, cartera, sizing, motivos e IDs. La pantalla usa paginación real de todo el histórico en backend (20 por página, máximo 100) y filtros de UTC/date/symbol/strategy/outcome/regime/environment. Todas las lecturas de posiciones, oportunidades, decisiones, eventos, learning y research se restringen al contexto activo; links anidados también se validan. PnL y excursiones se mantienen en memoria; MFE/MAE se guarda al primer update, checkpoints cada 30s y flush al cierre/cambio de contexto/shutdown, no por tick.

Una penalización de correlación y un rechazo REJECTED_CORRELATION son resultados distintos. Reconstruya cada decisión desde sus snapshots e IDs; no infiera un rechazo que no fue registrado. Pruebas de fixtures no son selecciones espontáneas de mercado ni justifican tuning productivo.

## 14. Instrumentación Trend Pullback, sin tuning productivo

`PullbackTrace.observe` registra trendDetectedAt, pullbackStartedAt, extremo previo, máxima profundidad adversa, distancia EMA20, EMA touch/cross, higherLow/lowerHigh, ROC5/RSI/volume ratio/volumen medio, recoveryEventAt y confirmationAt. Conserva hasta 48 slots de vela (actualizaciones de la misma vela reemplazan el slot), no un array infinito por tick. Se persiste en features.setupTrace del candidato y en decisiones NO_SETUP deduplicadas por símbolo/vela 5m.

TREND_OBSERVED, NEAR_EMA, REAL_PULLBACK_OCCURRED y RECOVERY_CONFIRMED son diagnóstico. La corrección observada es movimiento adverso de precio, no una certificación de swing estructural. El requisito de un pullback previo o higherLow estricto sólo se aplica a variantes Research solicitadas explícitamente; no modifica thresholds productivos (1,1 ATR, RSI48/52, volumen0,35, buffer0,45 ATR). El detalle muestra tiempos, profundidad, volumen candidato al primer acercamiento a EMA, volumen de recuperación y volumen trigger sólo cuando pasan todos los filtros del setup. Una recuperación inferida por trayectoria no prueba que el trade ganará.

## 15. Separación de entornos y reset

PAPER/LIVE poseen políticas, stablecoin, versiones Champion/Challenger y datasets separados. Migración 013 normaliza el presupuesto PAPER al initial capital simulado sin reset de rendimiento; LIVE conserva una asignación independiente. Cambiar contexto exige STOPPED y ninguna posición propia abierta; cancela timers/callbacks, espera jobs en vuelo, vacía caches/WS/watchlist y recarga el nuevo contexto. Requests del modo anterior son rechazados por el backend, y React descarta respuestas antiguas mediante epoch.

Reset total PAPER es transaccional, con confirmación RESET PAPER y aceptación adicional de posiciones simuladas abiertas. Borra Position/Order/Fill, Decision/Opportunity/Event/MarketSnapshot/BacktestRun/FinancialAccount/RiskState PAPER, reinicia capital y versiones PAPER, y vacía runtime/cooldowns/shadow. No toca filas LIVE ni secrets/login. Research en ejecución bloquea reset/cambio de entorno para evitar que un job repueble el dataset borrado.
