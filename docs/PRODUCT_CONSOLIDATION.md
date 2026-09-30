# Consolidación de producto V3

Esta referencia conserva decisiones técnicas vigentes, no datos de una cuenta,
capturas de QA ni resultados de una ejecución puntual. Las fórmulas detalladas
están en [Decision Engine](DECISION_ENGINE_AUDIT.md).

## Contextos y capital

PAPER y LIVE tienen políticas, moneda, datasets y versiones de aprendizaje
separados. Las vistas/API usan el contexto activo. Cambiarlo exige motor detenido,
ninguna posición propia abierta y ningún Research en ejecución. Las respuestas
del contexto anterior se descartan; mercado, watchlist y caches se reconstruyen.

PAPER presenta capital, disponible, PnL y riesgo. First run define el saldo inicial
y presupuesto. Reset total exige escribir RESET PAPER y aceptar expresamente
el descarte de posiciones simuladas si las hubiera; elimina datos derivados
PAPER, no LIVE, credenciales ni usuario. No es una acción de mantenimiento.

LIVE presenta cuenta Binance, presupuesto V3 y disponible. Una externa es sólo
lectura: afecta disponibilidad/exposición, no performance propia. La asignación
no puede superar el capital realmente utilizable. Véanse [capital](CAPITAL_MANAGEMENT.md)
y [restricciones LIVE](LIVE_MODE.md).

## Datos, decisiones y presentación

El intervalo visible `policy.scanMinutes` gobierna el timer del scanner.
La correlación empareja returns por timestamps comunes y declara muestras
insuficientes; funding considera dirección/horizonte. Liquidez y spread tienen
componentes independientes. Trend Pullback archiva trayectoria diagnóstica sin
cambiar automáticamente reglas productivas.

Research usa cartera cronológica compartida en worker, límites de riesgo y
salidas; los contextos 1h/4h utilizan velas cerradas, el timing permite intrabar.
MFE/MAE se mantienen en memoria y checkpoints, no se escribe cada tick.
Decisiones tiene paginación backend y filtros por contexto.

La UI comparte layout/componentes, formatos por tick/step y moneda, tablas
resumidas con detalles secundarios y filas apiladas en móvil. Active Watch usa
wrap/gap. Backend/system/market/engine/risk son indicadores distintos. First run
y errores de bootstrap tienen vistas recuperables, no un fondo vacío.

## Alcance de validación

Los antiguos scripts aislados de auditoría y QA se retiraron; ahora se mantiene
una suite mínima en backend/test. Consulte [mantenimiento](REPOSITORY_MAINTENANCE.md). Fixtures/mock no equivalen a entradas
espontáneas ni certifican ejecución LIVE. Un diagnóstico privado sólo valida
lectura. PAPER es el modo inicial y LIVE permanece deshabilitado por defecto.

Límites documentados: reconstrucción OHLC intrabar, proxies históricos de
spread/profundidad, filters actuales en Research, liquidación aproximada y
funding PAPER estimado entre eventos. No se afirma rentabilidad, validación de
24 horas ni autorización de órdenes por el hecho de compilar/pasar smokes.

La revisión30/09 evita residuos de riesgo relativo, archiva presupuestos/constraints, conserva tamaño inicial frente a remanente cerrado y explica sizing en el resumen humano de Detalle. Tras la revisión de frontend solicitada por el operador se retiraron los desplegables técnicos de señal/score/sizing y recorrido; la API/journal conserva los datos para auditoría. Mercados presenta Watch Score, spread y funding con dos decimales fijos. Reconciliación propia conserva quantity inicial; operaciones antiguas sólo usan fills/snapshots verificables, con No disponible si falta evidencia. Centro de mando/Cartera usan semántica única de cash V3/utilizable.

Research amplía sensibilidad TP/MR/BO/costos/exits y buckets de score sin promoción automática ni tuning productivo. Promoción exige OOS de configuración efectivamente evaluada. Scanner mantiene escalas fijas documentadas y ofrece análisis de recall sólo con panel independiente completo. Learning muestra ESS/desduplicación de muestra sin cambiar su fórmula. Estado de suite/build/UI/DB/mercado: **NOT_TESTED_IN_THIS_ENVIRONMENT**; la auditoría sólo ejecuta controles estáticos.
