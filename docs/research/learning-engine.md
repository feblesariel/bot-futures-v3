# Aprendizaje

## Dataset

El dataset se particiona por modo y stablecoin. Sólo entran posiciones propias cerradas del entorno activo; posiciones externas quedan excluidas. PAPER usa la generación actual. Cambiar de modo limpia cache y carga sus versiones de Champion/Challenger; nunca importa automáticamente aprendizaje del otro modo. Reset TOTAL PAPER borra sus outcomes/snapshots y reinicia sus versiones, manteniendo LIVE intacto.

En LIVE se excluyen operaciones con comisiones PENDING o fills FILL_UNKNOWN, incluso si un registro histórico tiene netPnl cero. La valoración completa invalida la cache. Performance separa grossPnl, nativos por activo, fees settlement valoradas, pendientes, funding y neto; un neto incompleto no se trata como exacto. [Comisiones LIVE](../reference/live-commissions.md).

## Agrupación y ajustes

Se guardan oportunidad, régimen, features, score desglosado, tesis, riesgo, versiones, resultado neto, R, MFE y MAE. `LearningEngine` agrupa la ventana rolling (500 por defecto) por estrategia, régimen, símbolo, dirección, volatilidad, score, estrategia+régimen y estrategia+régimen+dirección. Aplica decay con half-life de 90 días. Sólo con `minimumSampleSize=50` un contexto puede ajustar score, siempre entre -5 y +5. Nunca modifica hard limits.

## Champion, Challenger y Shadow

Champion es la política activa. Challenger versiona score mínimo, pesos y políticas de estrategia/salida. Promoción exige motor detenido, PROMOVER y walk-forward OOS del Challenger realmente evaluado (hash/versión/mode/asset coincidentes), >=3 ventanas, minimumSampleSize cierres OOS y sin advertencias. Conteo IS o Shadow hard SL/TP no basta. No hay auto-promote; este gate mínimo no certifica edge.

Shadow ejecuta su propio `StrategyEngine` y configuración Challenger sobre el mismo market data: detecta tesis, puntúa y pasa por portfolio sin reutilizar la decisión Champion. Persiste `SHADOW_OPEN/SHADOW_CLOSED`, fees, slippage, R y resultado; crea cero órdenes y cero posiciones LIVE. Sus outcomes actuales usan hard Stop/Target, por lo que no sustituyen una validación PAPER prolongada de partial/trailing.

No hay código autoeditable, entrenamiento ML ni auto-optimización directa en LIVE. Expectancy observada con pocas operaciones no justifica cambiar reglas. Research y sus APIs se conservan para validación interna y evidencia del gate Champion/Challenger; no tienen pantalla de usuario ni generan trabajo por visitar el dashboard.

## Presentación y tamaño de muestra

Centro de mando muestra Sin datos, Recolectando datos o Activo. Cuenta operaciones cerradas propias con neto completo del modo/stablecoin actuales (y generación PAPER), dentro de learningWindowTrades. Activo significa que al menos una estrategia tiene minimumSampleSize operaciones; no garantiza muestra suficiente para todos los contextos. El progreso por estrategia evita confundir el total global con la muestra mínima. Un fallo de consulta se muestra No disponible, no cero operaciones.

Cada grupo expone count bruto, weightSum=sum(w) y effectiveSampleSize=(sum(w))²/sum(w²) (Kish). El campo antiguo effectiveSample sigue significando suma de pesos, sólo por compatibilidad. ESS describe concentración de pesos, no independencia temporal ni de símbolos. Los grupos strategy/regime/direction, strategy/regime y strategy son anidados; adjustment.sample usa max(count), equivalente a su unión, y contextEvidence guarda cada grupo. No se suman muestras solapadas. La fórmula de score/sizing y el gate count>=minimumSampleSize se conservan: un gate ESS requiere investigación independiente.

Contexto Learning se persiste dentro de la oportunidad/tesis al decidir. Research actual aplica pesos de configuración y scoring determinista, pero no reproduce entrenamiento contextual online. ML/LLM continúa fuera del loop de trading: no se añadió IA. [Validación y alcance](../operations/repository-maintenance.md).

---

[Volver al índice](../README.md)
