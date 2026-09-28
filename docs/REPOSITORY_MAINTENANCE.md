# Mantenimiento y limpieza del repositorio

## Qué se versiona

Conservar fuentes backend/frontend, assets reales, packages/lockfiles, migraciones
001–013 (sin borrar historia aplicada), setup/doctor, smokes/fixtures y docs vigentes.
Los módulos utilizados dinámicamente por workers, setup o tests también son fuente.

No versionar dependencias, `.qa-tools`, `.env` locales, logs, caches, coverage,
`frontend/dist` ni `reports/`. Todo `reports/` es salida regenerable de una prueba
o diagnóstico y puede contener información privada de cuenta/trades. La información
duradera pertenece a `docs/`, sin balances, posiciones ni muestras locales privadas.
Una ejecución manual puede regenerar los reports para uso local, no para el commit.

Antes del push puede eliminarse todo `reports/`, `.qa-tools/` y los temporales
de setup ya finalizados. Esto incluye screenshots, logs y diagnósticos privados
read-only; no son fixtures ni baselines necesarios para tests. Conservar los
scripts que los generan. También se ignoran outputs raíz `validation/`, `visual/`,
`screenshots/`, `tmp/`, `temp/`, `cache/` y los subdirectorios de outputs de `qa/`;
no se ignora `qa/` entero porque podría contener fuente útil.

Express sirve `frontend/dist`; una instalación nueva debe ejecutar `npm run setup`
(que compila) o instalar dependencias, migrar y ejecutar `npm run build` antes de
`npm start`. No se requiere versionar bundles ni mantener un lockfile raíz sin
dependencias. No eliminar los node_modules locales para limpiar Git: ya se ignoran.

## Pruebas aisladas

`npm run smoke` valida reglas puras. `npm run smoke:isolated` ejecuta equity,
autonomous, risk, shadow y paper; `smoke:product`, `smoke:live-flow` y
`smoke:first-run-isolated` cubren producto, ejecución LIVE en mock y APIs/restart.
`npm run smoke:setup` copia sólo fuente/lockfiles a una carpeta temporal e instala
desde cero en una DB vacía aislada; repite setup para verificar conservación de
secretos/login, y comprueba migrate/doctor/smoke/start/health/login/rutas React.
Los smokes directos que escriben en DB deben usarse sólo sobre bases descartables;
prefiera el runner aislado. Nunca active SMOKE_ALLOW_PAPER_DB sobre producción.

`backend/scripts/test-database.js` centraliza creación y limpieza. Cada runner crea
una base `v3_finance_smoke_*` y usuario temporal exclusivos, registrados en memoria,
y los elimina en `finally`, incluso si el test falla. También revierte provisioning
parcial. Un prefijo por sí solo NO autoriza DROP: cleanup exige el mismo recurso
creado por la invocación y la misma conexión administrativa. No descubre ni borra
bases previas/productivas. `npm run smoke:test-cleanup` comprueba éxito/fallo,
provisioning parcial, idempotencia y rechazo de recursos no registrados.

Para un MySQL de tests distinto configure DB_HOST/DB_PORT y
TEST_DB_ADMIN_USER/TEST_DB_ADMIN_PASSWORD en el entorno local (no los versione).
El fallback root/root es exclusivamente compatibilidad con desarrollo local.
Se requieren CREATE DATABASE/CREATE USER/GRANT/DROP sobre recursos de tests.
Un cierre forzado del proceso/OS o una caída de MySQL puede impedir finally;
revise recursos pendientes manualmente, sin borrado global por wildcard.

## QA visual opcional

Ejecute `npm run qa:install`: instala playwright-core con versión fijada en
`.qa-tools` ignorado, no agrega dependencias runtime ni descarga un navegador.
Usa Edge/Chrome instalado en Windows; en otro sistema o ubicación configure
QA_BROWSER_EXECUTABLE. Luego `npm run smoke:visual` y
`npm run smoke:visual-first-run` y `npm run smoke:visual-live`. Screenshots/logs se generan bajo `reports/visual`
y se pueden eliminar sin afectar las pruebas futuras. No hay paths de un equipo
particular embebidos en los smokes.

Los scripts `audit:trades` y `research:sensitivity` se conservan como herramientas
de diagnóstico/research reproducibles; sus datasets JSON/CSV no se versionan.
`DECISION_ENGINE_AUDIT` documenta fórmulas y reglas de código, y
`PRODUCT_CONSOLIDATION` explica contratos de producto vigentes: no son dumps de
una cuenta ni outputs de una corrida puntual.

## Antes del commit

Ejecute migrate/build/doctor/smoke y los smokes aislados críticos. Revise
`git diff --check`, `git diff`, `git status --short` y `git ls-files`.
Compruebe que secrets, dependencias, bundles y outputs nunca estén tracked;
`.gitignore` no retira archivos que ya estuvieran en un commit. Si se descubre un
secreto ya publicado, ignorarlo no repara el historial: requiere rotación/revisión.
No versionar diagnósticos privados aunque no contengan API secrets.
