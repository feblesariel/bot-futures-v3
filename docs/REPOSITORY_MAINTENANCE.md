# Mantenimiento del repositorio

Se versionan fuentes backend/frontend, assets reales, `package.json` y lockfiles de backend/frontend, migraciones 001–015, setup, doctor, README y documentación funcional. No se eliminan migraciones ya aplicadas ni se resetea la base para limpiar el repositorio.

Comandos operativos desde `V3`: `npm run setup` (primera instalación), `npm run install:all`, `npm run migrate`, `npm run build`, `npm run doctor` y `npm start`. `npm run setup` compila el frontend. Express sirve `frontend/dist`, generado por build y excluido de Git.

Los scripts de smoke, fixtures, runners aislados, QA visual y análisis puntuales de auditorías anteriores se retiraron porque no participan en instalación ni operación normal. Esto reduce la cobertura automatizada disponible; una validación profunda futura requiere reconstruir una suite permanente en un entorno aislado. Nunca se deben ejecutar pruebas destructivas sobre una base de uso real.

No versionar `node_modules`, `.qa-tools`, `.env` locales, logs, caches, coverage, `frontend/dist`, screenshots ni `reports/`. Los reportes locales pueden contener balances, posiciones y otros datos privados. `V3_FINAL_AUDIT_AND_LIVE_CERTIFICATION.md` se conserva únicamente como evidencia histórica de lo que se inspeccionó y de las limitaciones declaradas; no sustituye la documentación operativa ni certifica órdenes reales.

Antes de subir cambios, revise `git diff --check`, `git diff`, `git status --short` y archivos no ignorados. Verifique que no haya secretos ni resultados privados. Si un secreto ya se publicó, ignorarlo no limpia la historia: requiere rotación y revisión del historial Git.

## Retención operativa

Maintenance revisa retención como máximo una vez por hora por entorno, transaccionalmente, con lotes de hasta 1.000 por tabla. NO_SETUP/WATCHING se muestrean por símbolo/estrategia/estado cada cinco minutos, sin duplicar todo el payload MTF, y se conservan siete días (un ciclo semanal de diagnóstico). Rechazos de validación/riesgo y oportunidades terminales sin operación se conservan treinta días (ventana mensual de revisión). Fallos de ejecución/post-fill, decisiones EXECUTED, Shadow, ownership, ledger, posiciones, órdenes, fills y contextos de entrada no se purgan por este mecanismo. Se protegen vínculos positionId y referencias de tesis persistidas; una Opportunity con decisiones restantes tampoco se elimina en cascada.

MarketSnapshots conserva catorce días de comparaciones de scanner y nunca elimina el ciclo activo. Nuevos snapshots sólo guardan metadata/ranking/selector, no OHLC/MTF sin consumidores; las features completas de entrada quedan en el contexto del trade. CandleCache público de Research expira a noventa días desde su escritura/actualización: caché reconstructible para experimentos trimestrales, no datos financieros. BacktestRuns/versión/parámetros/resultados se conservan porque sirven como evidencia de promoción; no se almacenan copias permanentes adicionales de estadísticas Learning, que se reconstruyen desde cierres. Eventos operativos sin posición caducan a 180 días; eventos ligados a posiciones y cambios administrativos de capital/stablecoin se conservan. Estos plazos son política operativa explícita, no parámetros de trading ni prueba de rentabilidad.
