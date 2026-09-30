# Clasificación de régimen

Se usan EMA 20/50 y pendiente en 1h/4h para `TREND_UP`/`TREND_DOWN`. Pendientes débiles y sin tendencia alineada permiten `RANGE`; los casos mixtos son `UNCERTAIN` y no se operan. ATR relativo/percentil etiqueta volatilidad alta o baja. La confianza 0-100 expresa acuerdo de reglas, **no** probabilidad de ganar.

El scanner y el detalle muestran evidencia legible (`regime.evidence`). Un cambio de régimen no reescribe una posición ya abierta; su tesis y política se guardan como snapshot. La clasificación inicial es transparente y deliberadamente sencilla; requiere investigación out-of-sample antes de confiar en su capacidad predictiva.

---

[Volver al índice](../README.md)
