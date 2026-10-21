# Trading Bot V3

Bot para Binance USD-M Futures con backend Node.js/Express, Sequelize/MySQL
y frontend React/Vite. Opera en PAPER o LIVE con señales, riesgo, ejecución,
protecciones, historial y contabilidad separados por entorno.

Este documento describe el código del checkout. Los cambios en disco requieren build y despliegue controlado; no implican que el proceso activo esté actualizado.

## 1. Instalación y configuración

Requisitos: Node.js 20+, npm, MySQL con InnoDB y funciones JSON, y acceso HTTPS/WSS
a Binance Futures. Utilizar una base y un usuario MySQL dedicados al proyecto.

Desde la raíz, para una instalación nueva:

```sh
npm run setup
```

El asistente instala dependencias cuando corresponde, prepara `backend/.env`,
configura MySQL, inicializa el esquema, crea el usuario de acceso y compila la web.
En instalaciones existentes conserva las claves y comprueba su compatibilidad.
No utilizar setup o inicialización como procedimiento de recuperación financiera.

La plantilla de configuración es [backend/.env.example](backend/.env.example).

| Variables | Propósito |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión MySQL |
| `APP_MASTER_KEY`, `SESSION_SECRET` | Cifrado de credenciales y sesión |
| `PORT`, `FRONTEND_URL` | Servicio HTTP y origen del frontend |
| `LIVE_AUTONOMOUS_ENABLED` | Autorización del servidor para operar LIVE |

Conservar `APP_MASTER_KEY`: cambiarla impide descifrar credenciales existentes.
Las claves Binance y Telegram se administran desde la aplicación. No versionar
`.env`, secretos ni credenciales. La API Binance no necesita permisos de retiro.

## 2. Arranque y detención

```sh
npm start
```

El backend sirve API y `frontend/dist` en `http://localhost:3003` por defecto.
Una instalación nueva comienza en PAPER/STOPPED, sin capital autorizado.
PLAY/START inicia el motor en el entorno seleccionado tras sus comprobaciones.
STOP bloquea entradas y mantiene la gestión de posiciones; no las cierra.

Para detener el proceso de consola, usar `Ctrl+C`; el backend maneja el apagado.
Detenerlo interrumpe la gestión PAPER. Un reinicio requiere START para nuevas
entradas y puede reconciliar exposición existente antes de esa autorización.

Desarrollo local, en dos terminales:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Vite utiliza el puerto 5174 y redirige API/health al backend 3003 por defecto.

## 3. Estrategias

Los detectores activos están en [strategies.js](backend/src/services/strategies.js).
El contexto principal utiliza 1h/4h; estructura y niveles, 15m; señal y momentum, 5m.

- **Trend Pullback:** tendencia EMA20/50 alineada en 1h/4h, estructura 15m,
  proximidad a EMA20 15m y recuperación de momentum, RSI y volumen en 5m.
- **Mean Reversion:** régimen RANGE de 1h/4h y cruce nuevo del RSI14 5m hacia
  extremo, seguido de recuperación. Requiere reset y respeta vencimiento/cooldown.
- **Breakout:** ruptura del rango de las 20 velas 15m anteriores, en dirección
  del contexto, con compresión, volumen y expansión, sin perseguir extensión excesiva.

Una señal no autoriza una orden: debe superar Score, costos, liquidez, Risk y
validación final con datos frescos. Los parámetros efectivos están en Configuración.

## 4. Gestión de posiciones

Configurar cada estrategia en **Objetivos y gestión de posición**. R representa
la distancia entre entrada efectiva y SL inicial; los filtros de tick/lot se respetan.

| Control | Predeterminado en las tres estrategias |
| --- | --- |
| TP parcial / porcentaje | +0,75 R / 35% |
| TP final / porcentaje restante | +1,25 R / 65% |
| Break-even | Habilitado, después del parcial confirmado |
| Cierre automático por tiempo | Activado, 180 minutos |

Los objetivos y porcentajes son individuales y configurables. Los porcentajes
suman 100%; el TP final supera al parcial. El SL nace de la estructura de la señal.
BE mejora el stop sólo tras confirmar el parcial, con el tratamiento actual de costos.

**Cierre automático por tiempo** permite Activado o Desactivado (sin límite de tiempo).
Activado muestra `maxHoldingMinutes`; desactivado conserva los minutos configurados
pero no ejecuta TIME_STOP. SL, TP, BE, Risk y cierre manual siguen vigentes. El reloj parte del fill inicial y no se reinicia por parciales ni reinicios del proceso.

Cada posición congela su policy y sus reglas: editar Configuración no cambia las
ya abiertas. Los snapshots históricos sin el flag conservan su comportamiento original.
El reemplazo del SL sigue: cancelar anterior → confirmar cancelación → crear nuevo
→ confirmar protección. Un fallo o estado incierto exige recuperación segura.

## 5. Riesgo y margen

El capital autorizado limita la operativa. Los perfiles Conservador, Moderado y
Agresivo establecen presupuestos por operación, exposición total, dirección,
estrategia, correlación y símbolo, además de límites diarios, semanales y drawdown.

El sizing considera distancia al stop, costos, liquidez ejecutable, filtros Binance,
apalancamiento permitido y margen disponible. La reserva y concentración se ajustan
al número de posiciones; el último cupo conserva un colchón de costos operativos.
El beneficio flotante no aumenta por sí solo el capital autorizado ni el presupuesto.
Los límites efectivos y el máximo de posiciones se consultan en Configuración.

## 6. Scanner

El universo valida contratos PERPETUAL/TRADING compatibles con la moneda de
liquidación, volumen, spread, funding, listas y metadatos oficiales.
Top100 y Watch25 son capacidades máximas, no cantidades garantizadas.

El ranking considera liquidez, actividad, volatilidad, cercanía de setup y residencia;
Watch también conserva cobertura de RANGE. Monitorear un símbolo no exige una
estrategia elegible ni autoriza entradas. HIGH_VOLATILITY es informativo: el selector
mantiene sus reglas de régimen y los controles financieros siguen siendo obligatorios.
REST hidrata contexto y WebSocket aporta observaciones; los datos obsoletos bloquean admisión.

## 7. PAPER, LIVE y recuperación

PAPER simula ejecución, comisiones, slippage, funding y protecciones con evidencia
observada. Necesita backend, datos de mercado y MySQL disponibles para gestionarse.
LIVE utiliza órdenes nativas Binance y fills/comisiones confirmados. Requiere
`LIVE_AUTONOMOUS_ENABLED=true`, credenciales válidas y confirmación de fondos reales.

Antes de START, revisar entorno, capital, datos frescos, exposición propia/externa,
órdenes pendientes, protecciones y estado de reconciliación. Mantener separados ambos entornos.
No cambiar de entorno ni resetear PAPER como solución a una incidencia.

Los fallos persistentes de DB bloquean entradas. La recuperación exige pruebas
durables de escritura/lectura y reconciliación de checkpoints, no sólo un SELECT exitoso. PAPER detecta lagunas de gestión y señala posiciones para revisión sin inventar fills
ni alterar resultados históricos. Un reinicio no elimina una revisión pendiente.
Las operaciones y su interpretación se conservan en historial y contabilidad.

## 8. MySQL y almacenamiento

La persistencia usa binds reales, formas SQL acotadas, parches JSON selectivos,
deduplicación y omisión de UPDATE sin cambios. Las transiciones críticas se persisten
inmediatamente y los checkpoints sólo se reconocen después de confirmar su durabilidad.

[database-options.js](backend/src/services/database-options.js) limita el pool a ocho
conexiones y la caché mysql2 a 256 sentencias por conexión. La expulsión libera
sentencias mediante el driver. No aumentar el límite global para ocultar una fuga.

La configuración de binlogs pertenece al servidor MySQL; el bot no la modifica.
Comprobar `@@GLOBAL.log_bin`, tamaño y retención según necesidades de replicación y
recuperación. No borrar binlogs manualmente ni cambiar parámetros globales compartidos.
Los parches JSON reducen escrituras de aplicación; no garantizan binlogs pequeños.

MYSQL_STORAGE_HEALTH mide espacio y crecimiento del volumen completo: no demuestra
por sí solo crecimiento de MySQL. Un estado crítico o no verificable bloquea entradas.
Los logs operativos tienen rotación; conservar los diarios de incidentes necesarios
para recuperación. La retención de telemetría no reemplaza una política de conservación financiera.

## 9. Comandos de mantenimiento y verificación

Ejecutar desde la raíz, salvo indicación. Inicialización sólo con el motor detenido.

| Comando | Uso |
| --- | --- |
| `npm run setup` | Instalación asistida, esquema, usuario y build |
| `npm run db:init` | Crear esquema faltante; rechaza columnas incompatibles |
| `npm run doctor` | Verificar entorno, conexión, esquema, usuario y build |
| `npm run build` | Compilar frontend para servirlo desde el backend |
| `npm run docs:check` | Comprobar documentación y enlaces locales |
| `git diff --check` | Detectar errores de formato en cambios |

Pruebas focalizadas sin acceso productivo a DB ni transportes:

```sh
node --test --test-concurrency=1 backend/test/database-persistence.test.js backend/test/persistence-volume.test.js backend/test/storage-health.test.js
node --test --test-concurrency=1 backend/test/time-stop.test.js backend/test/position-management.test.js backend/test/intraday-management.test.js
npm --prefix frontend test -- test/time-stop.test.mjs test/position-management.test.mjs test/persistence-integrity.test.mjs
```

La integración `node backend/test-support/prepared-statements-integration.cjs` requiere
un `mysqld` de prueba (`TRADING_V3_TEST_MYSQLD`); crea una instancia temporal aislada.
No ejecutarla en una tarea que prohíba iniciar procesos. No es necesaria para arrancar el bot.
Los scripts `npm test` y `npm --prefix backend test` ejecutan suites amplias; seleccionar
archivos o grupos para verificaciones acotadas y revisar fallos antes de autorizar operación.

## 10. Estructura del proyecto

- `backend/src/`: API, configuración, modelos y servicios del motor.
- `backend/scripts/`: inicialización operativa del esquema.
- `backend/test/`, `backend/test-support/`: pruebas, fixtures y simulación aislada de fallos.
- `frontend/src/`: interfaz React; `frontend/test/` y `test-support/`: verificaciones de UI.
- `frontend/dist/`: build servido por el backend; generado y excluido de Git.
- `scripts/`: instalación, diagnóstico y validación documental.
- `shared/`: identidad compartida del producto.

El esquema est? en modelos y `schema.js`, sin migraciones ni seeders separados.
`.env`, dependencias instaladas, logs y builds permanecen locales y fuera de Git.
