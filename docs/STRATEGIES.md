# Estrategias iniciales

- `MEAN_REVERSION`: reutiliza la máquina legacy RSI de V2 y sólo es elegible en rango (sin la antigua opción inalcanzable weakTrendAllowed). RSI 5m incluye la vela abierta. Mantiene `candidateId`, notificación única, trails configurables, expiry, `WAITING_RESET`, cooldown desde el cierre y salida/reentrada fresca obligatoria.
- `TREND_PULLBACK`: opera a favor de tendencia 1h/4h, verifica proximidad a EMA20 15m, estructura o fallback EMA50 y momentum vigente 5m. No exige que una corrección previa real haya ocurrido. PullbackTrace archiva ese diagnóstico; las variantes más estrictas sólo se estudian en Research sin auto-promote. Stop detrás de estructura/ATR.
- `BREAKOUT`: ruptura de rango 15m a favor de tendencia, compresión, expansión ATR y confirmación de volumen 5m; rechaza extensiones tardías mediante `maxExtensionAtr`.

`StrategySelector` recibe régimen, volatilidad y features, y devuelve cada familia como elegible o deshabilitada con dirección y motivo. En `UNCERTAIN` no habilita ninguna. Cada estrategia produce invalidación estructural más buffer ATR y una política propia de parcial, break-even, trailing y time stop.

Las tres devuelven una oportunidad normalizada con entrada de referencia, invalidación, target, R:R, razones y vencimiento. Ninguna estrategia llama a Binance. Los umbrales son reglas iniciales, no parámetros optimizados ni afirmación de rentabilidad. Los cambios de política se aplican al reiniciar el motor; cada trade guarda snapshot.

La auditoría conserva RSI75/25, proximidad TP1,1ATR/recovery48–52/volumen0,35, compresión BO<=1 y ATR%5m>=0,45ATR%1h. No hay tuning estratégico. MR invalida candidatos al perder elegibilidad de régimen; conserva cooldown/POSITION_OPEN y exige nueva salida/reentrada al volver. Evita utilizar un extremo armado antes de RANGE→TREND→RANGE como señal nueva.

PullbackTrace v2 conserva48 slots5m, reemplaza intrabar, reinicia tras gap de observación>5min, al perder elegibilidad/dirección, cerrar o vencer la corrección observada a4h. Es diagnóstico acotado: un mínimo movimiento adverso observado no demuestra una corrección económicamente relevante. requirePriorPullback es una hipótesis de Research; HL/LH y sin EMA50 son variantes equivalentes respecto del filtro estructural actual, no dos muestras independientes.

Research-only permite MR al cierre/veto HIGH_VOL y expansión temporal ATR para BO; la instancia productiva StrategyEngine no recibe researchRules. Oportunidades guardan cambio de régimen observado y setupTrace/volúmenes cuando existen, consultables en API/journal. [Comparaciones OOS](BACKTESTING.md) pendientes **NOT_TESTED_IN_THIS_ENVIRONMENT**.
