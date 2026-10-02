# Clasificación de régimen

Se usan EMA 20/50 y pendiente en 1h/4h para `TREND_UP`/`TREND_DOWN`. Pendientes débiles y sin tendencia alineada permiten `RANGE`; los casos mixtos son `UNCERTAIN` y no se operan. ATR relativo/percentil etiqueta volatilidad alta o baja. La confianza 0-100 expresa acuerdo de reglas, **no** probabilidad de ganar.

El scanner y el detalle muestran evidencia legible (`regime.evidence`). Un cambio de régimen no reescribe una posición ya abierta; su tesis y política se guardan como snapshot. La clasificación inicial es transparente y deliberadamente sencilla; requiere investigación out-of-sample antes de confiar en su capacidad predictiva.

## Features y régimen V3 Pro

emaSeparationAtr=abs(EMA20-EMA50)/ATR. directionalEfficiency=abs(closeActual-close20)/sum(abs(deltaClose)) en los últimos20 intervalos, rango0–1. La calidad continua combina separación saturada y eficiencia promedio de 1h/4h; una tendencia alineada pero débil (default separación0,2ATR o eficiencia0,2) pasa a UNCERTAIN, sin convertir un threshold en tendencia perfecta.

relativeATR=ATR/close utiliza el close de cada observación histórica; relativeAtrPercentile compara los últimos60 valores correctamente normalizados. atrPercentile absoluto sigue como métrica auxiliar para las variantes Research explícitas; no se reinterpretan registros históricos. V3 Pro usa el nuevo percentil para régimen/volatilidad; useRelativeAtr permite aislamiento explícito en Research. ATR expansion referencia los20 ATR previos excluyendo el actual. Se usa reloj observado, HTF cerradas y ninguna vela futura; una vela5m abierta no inventa su volumen final ni su cierre.

---

[Volver al índice](../README.md)
