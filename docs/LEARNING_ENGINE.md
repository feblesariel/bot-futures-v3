# Aprendizaje controlado

El dataset se particiona por modo y stablecoin. Sólo entran posiciones propias cerradas del entorno activo; posiciones externas quedan excluidas. PAPER usa la generación actual. Cambiar de modo limpia cache y carga sus versiones de Champion/Challenger; nunca importa automáticamente aprendizaje del otro modo. Reset TOTAL PAPER borra sus outcomes/snapshots y reinicia sus versiones, manteniendo LIVE intacto.

Se guardan oportunidad, régimen, features, score desglosado, tesis, riesgo, versiones, resultado neto, R, MFE y MAE. `LearningEngine` agrupa la ventana rolling (500 por defecto) por estrategia, régimen, símbolo, dirección, volatilidad, score, estrategia+régimen y estrategia+régimen+dirección. Aplica decay con half-life de 90 días. Sólo con `minimumSampleSize=50` un contexto puede ajustar score, siempre entre -5 y +5. Nunca modifica hard limits.

Champion es la política activa. Challenger versiona score mínimo, pesos y políticas de estrategia/salida. La promoción exige motor detenido, confirmación y al menos `minimumSampleSize` outcomes shadow o un backtest del Challenger con esa muestra. No hay auto-promote.

Shadow ejecuta su propio `StrategyEngine` y configuración Challenger sobre el mismo market data: detecta tesis, puntúa y pasa por portfolio sin reutilizar la decisión Champion. Persiste `SHADOW_OPEN/SHADOW_CLOSED`, fees, slippage, R y resultado; crea cero órdenes y cero posiciones LIVE. Sus outcomes actuales usan hard Stop/Target, por lo que no sustituyen una validación PAPER prolongada de partial/trailing.

No hay código autoeditable, entrenamiento ML ni auto-optimización directa en LIVE. Expectancy observada con pocas operaciones no justifica cambiar reglas. Research y sus APIs se conservan para validación interna y evidencia del gate Champion/Challenger; no tienen pantalla de usuario ni generan trabajo por visitar el dashboard.

Centro de mando muestra Sin datos, Recolectando datos o Activo. Cuenta operaciones cerradas propias del modo/stablecoin actuales (y generación PAPER), dentro de learningWindowTrades. Activo significa que al menos una estrategia tiene minimumSampleSize operaciones; no garantiza muestra suficiente para todos los contextos ni cambios continuos. El progreso por estrategia evita confundir el total global con la muestra mínima. Un fallo de consulta se muestra No disponible, no como cero operaciones. Los cálculos y límites de ajuste siguen sin cambios.
