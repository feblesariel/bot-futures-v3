# Aprendizaje controlado

Se guardan oportunidad, régimen, features, score desglosado, tesis, riesgo, versiones, resultado neto, R, MFE y MAE. `LearningEngine` agrupa la ventana rolling (500 por defecto) por estrategia, régimen, símbolo, dirección, volatilidad, score, estrategia+régimen y estrategia+régimen+dirección. Aplica decay con half-life de 90 días. Sólo con `minimumSampleSize=50` un contexto puede ajustar score, siempre entre -5 y +5. Nunca modifica hard limits.

Champion es la política activa. Challenger versiona score mínimo, pesos y políticas de estrategia/salida. La promoción exige motor detenido, confirmación y al menos `minimumSampleSize` outcomes shadow o un backtest del Challenger con esa muestra. No hay auto-promote.

Shadow ejecuta su propio `StrategyEngine` y configuración Challenger sobre el mismo market data: detecta tesis, puntúa y pasa por portfolio sin reutilizar la decisión Champion. Persiste `SHADOW_OPEN/SHADOW_CLOSED`, fees, slippage, R y resultado; crea cero órdenes y cero posiciones LIVE. Sus outcomes actuales usan hard Stop/Target, por lo que no sustituyen una validación PAPER prolongada de partial/trailing.

No hay código autoeditable, entrenamiento ML ni auto-optimización directa en LIVE. Expectancy observada con pocas operaciones no justifica cambiar reglas. Use research y out-of-sample antes de considerar promoción.
