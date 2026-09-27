# Estrategias iniciales

- `MEAN_REVERSION`: reutiliza la máquina legacy RSI de V2 y sólo es elegible en rango (o tendencia débil si la policy lo permite). RSI 5m incluye la vela abierta. Mantiene `candidateId`, notificación única, trails configurables, expiry, `WAITING_RESET`, cooldown desde el cierre y salida/reentrada fresca obligatoria.
- `TREND_PULLBACK`: opera a favor de tendencia 1h/4h, busca corrección 15m que preserve estructura y recuperación de momentum 5m. Stop detrás de estructura/ATR.
- `BREAKOUT`: ruptura de rango 15m a favor de tendencia, compresión, expansión ATR y confirmación de volumen 5m; rechaza extensiones tardías mediante `maxExtensionAtr`.

`StrategySelector` recibe régimen, volatilidad y features, y devuelve cada familia como elegible o deshabilitada con dirección y motivo. En `UNCERTAIN` no habilita ninguna. Cada estrategia produce invalidación estructural más buffer ATR y una política propia de parcial, break-even, trailing y time stop.

Las tres devuelven una oportunidad normalizada con entrada de referencia, invalidación, target, R:R, razones y vencimiento. Ninguna estrategia llama a Binance. Los umbrales son reglas iniciales, no parámetros optimizados ni afirmación de rentabilidad. Los cambios de política se aplican al reiniciar el motor; cada trade guarda snapshot.
