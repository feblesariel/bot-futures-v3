# Mantenimiento del repositorio

Guía para conservar un proyecto reproducible y actualizar una instalación sin borrar evidencia financiera ni confundir validaciones.

## Archivos del sistema

Se conservan fuentes, assets, package manifests y lockfiles, tests permanentes, migraciones, scripts de setup/doctor y documentación funcional. Las migraciones aplicadas no se eliminan. V2 permanece fuera del alcance de V3.

No se versionan node_modules, .env, secretos, frontend/dist, logs, caches, coverage ni reportes privados. El build genera frontend/dist, utilizado por Express: no eliminarlo de una instalación en uso para limpiar el repositorio. Tampoco borrar configuración, tablas o datos operativos.

No deje informes de incidente, evidencias privadas, dumps, screenshots, outputs ni scripts one-off en el working tree. Tras verificar su origen, elimine únicamente temporales creados para la tarea; incorpore conocimiento durable a las referencias canónicas. Conserve documentos históricos del usuario y tests permanentes, aunque sus nombres incluyan incident o audit. El historial financiero en MySQL no es un archivo descartable.

## Suite permanente

Ejecute desde la raíz:

~~~sh
npm test
npm run build
npm run docs:check
npm run doctor
git diff --check
~~~

Las pruebas Node reemplazan models/config y usan transportes aislados. Requieren dependencias, no servidor operativo ni claves Binance. Nunca utilice una base productiva como fixture.

| Grupo | Cobertura |
| --- | --- |
| risk / execution / exits | Sizing, filtros, caps, concurrencia, lease, idempotencia y salidas |
| live-audit / live-orders / live-commissions | Integración, respuestas inciertas, protecciones y comisiones |
| accounting / history / observability | PnL, capital, snapshots, parciales y trazabilidad |
| engine-recovery | Degradación, recuperación y START |
| market / strategies / research | Frescura, contexto, portafolio cronológica y OOS |
| frontend | Formatos, comisiones por settlement, pendientes y detalle de posición con disclosures |

Los archivos concretos están en backend/test y frontend/test. Conserve el resultado real de cada validación en el registro de entrega; no fijar conteos ni PASS históricos en estas guías.

## Validación en la PC operativa

1. Verifique proyecto, revisión, modo, moneda, configuración y proceso activo. Preserve evidencia del incidente antes de reiniciar.
2. Prepare backup verificable de DB y secretos. No ejecute setup para fabricar otra cuenta sobre una instalación con historia.
3. Instale dependencias con los lockfiles en una ventana preparada. Revise migraciones antes de aplicarlas; requieren motor detenido y autorización operativa.
4. Ejecute tests, build, docs:check, doctor y diff --check. Un fallo debe explicarse y resolverse según su causa; no sustituir datos con estados ficticios.
5. Reinicie sólo con autorización cuando corresponda. El proceso carga código de backend al arrancar; el build por sí solo no lo actualiza.
6. Después del restart, compruebe health, posiciones, ownership, órdenes, fills y protecciones antes de START. START no debe reenviar intents inciertos.
7. Valide PAPER en una instalación separada, sin resetear la cuenta habitual ni generar órdenes LIVE para probar.

Lecturas Binance, mocks y escrituras reales tienen alcances distintos. Las nuevas entradas, SL/TP, parciales, reemplazos de stop y fallos durante órdenes reales requieren validación LIVE autorizada y supervisada. Doctor comprueba preparación técnica, no certifica ejecución ni rentabilidad.

Las protecciones duras confirmadas permanecen en Binance durante una interrupción de Node; la gestión dinámica local se pausa. La inicialización deja entradas STOPPED. [Recovery](../architecture/autonomous-engine.md) y [reconciliación](../reference/order-reconciliation.md).

## Retención operativa

Maintenance revisa retención como máximo una vez por hora por entorno, transaccionalmente, con lotes de hasta 1.000 por tabla. NO_SETUP/WATCHING se muestrean por símbolo/estrategia/estado cada cinco minutos, sin duplicar todo el payload MTF, y se conservan siete días (un ciclo semanal de diagnóstico). Rechazos de validación/riesgo y oportunidades terminales sin operación se conservan treinta días (ventana mensual de revisión). Fallos de ejecución/post-fill, decisiones EXECUTED, Shadow, ownership, ledger, posiciones, órdenes, fills y contextos de entrada no se purgan por este mecanismo. Se protegen vínculos positionId y referencias de tesis persistidas; una Opportunity con decisiones restantes tampoco se elimina en cascada.

MarketSnapshots conserva catorce días de comparaciones de scanner y nunca elimina el ciclo activo. Nuevos snapshots sólo guardan metadata/ranking/selector, no OHLC/MTF sin consumidores; las features completas de entrada quedan en el contexto del trade. CandleCache público de Research expira a noventa días desde su escritura/actualización: caché reconstructible para experimentos trimestrales, no datos financieros. BacktestRuns/versión/parámetros/resultados se conservan porque sirven como evidencia de promoción; no se almacenan copias permanentes adicionales de estadísticas Learning, que se reconstruyen desde cierres. Eventos operativos sin posición caducan a 180 días; eventos ligados a posiciones y cambios administrativos de capital/stablecoin se conservan. Estos plazos son política operativa explícita, no parámetros de trading ni prueba de rentabilidad.

## Documentación

Use nombres en minúsculas con guiones y la estructura del [índice](../README.md). Mantenga un título principal, enlaces relativos y una referencia por concepto. Las guías no deben contener timelines privados, PIDs, estados Git o estados de runtime de una captura.

npm run docs:check inspecciona UTF-8, títulos, nombres, enlaces, anchors y cobertura del índice. No consulta red ni carga servicios del bot.

## Revisión de cambios

Revise git diff, git diff --check y git status --short, incluidos archivos nuevos. No publicar secretos o resultados privados. Si un secreto ya se publicó, ignorarlo no limpia la historia: requiere rotación y revisión del historial.

---

[Volver al índice](../README.md)
