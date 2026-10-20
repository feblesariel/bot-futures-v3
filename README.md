# Trading Bot V3

Bot de Binance USD-M Futures con **Trend Pullback, Mean Reversion y Breakout**.
Una sola configuración operativa: señales recuperadas de septiembre y gestión
de hasta tres horas. No hay frecuencia ni rentabilidad demostradas.

## 1. Arquitectura

Universo → scanner → Watch → setup → confirmación → Score → economics
→ Risk/sizing → admisión final → ejecución → protección → gestión y contabilidad.

- Backend Node.js/Express, Sequelize/MySQL, REST y WebSockets de Binance.
- Frontend React/Vite; configuración, mercados, oportunidades y posiciones.
- `scalping.js` comparte las reglas de señales; su nombre es histórico.
- `live-fees.js` evalúa costos; `portfolio.js` gobierna sizing y presupuestos.
- `execution.js`, `exit.js` y reconciliación gestionan exposición e intents.
- Fingerprint y contrato separan cohortes; no seleccionan modelos alternativos.

## 2. Instalación e inicio

Requiere Node.js 20+, npm, MySQL y acceso a Binance Futures.
Desde la raíz, en una instalación nueva:

```sh
npm run setup
npm start
```

Setup instala dependencias, prepara entorno, esquema, usuario y frontend.
Puede solicitar credenciales MySQL administrativas; no compartirlas ni registrarlas.
`npm run db:init` inicializa el esquema: **no ejecutarlo sobre una medición activa**.
La instalación nueva comienza PAPER/STOPPED, sin capital autorizado.
El puerto se muestra al arrancar; no asumir siempre 3003.

## 3. Entorno y configuración

Usar `backend/.env.example` como referencia. Conservar `.env` fuera de Git.
Configura MySQL, puerto, secretos de sesión/cifrado y autorización LIVE.
Las credenciales Binance se administran mediante la aplicación, sin permisos de retiro.
`npm run doctor` es diagnóstico de instalación, no parte del tick.

La policy guardada prevalece sobre defaults compatibles.
Guardar Estrategias requiere STOPPED, autorización y ausencia de transiciones.
No hay adopción automática durante PLAY, restart ni consultas GET.
El plan común anterior requiere adopción explícita del nuevo plan por estrategia.
Una revisión incompatible bloquea entradas hasta su actualización explícita.
Las posiciones abiertas conservan su `policySnapshot` original.

## 4. PAPER y LIVE

PAPER simula fills adversos, fees, funding y protecciones con precios observados.
No demuestra liquidez futura ni secuencia intrabar exacta; requiere backend activo.
LIVE usa fills y comisiones confirmados, SL/TP nativos y conciliación con Binance.
La admisión y los límites monetarios son comunes.
STOP impide nuevas entradas; **no cierra posiciones existentes**.
No cancelar protecciones mientras exista exposición sin resolución confirmada.

## 5. Universo, scanner y Watch

Contratos perpetuos compatibles, TRADING, volumen mínimo5M, spread máximo0,12%,
funding permitido y listas configuradas. Scanner3min, Top100 y Watch25 dinámico.
Se conservan ranking, residencia, cobertura RANGE y promociones existentes.
Watch, posiciones y episodios comparten suscripciones sin duplicarlas.
WS aporta precio/timing; REST hidrata contexto. Datos stale bloquean entradas.
1h/4h usan contexto cerrado; 5m/15m pueden contener la vela actual observada.
No se usan precios futuros ni cierres históricos como fills ejecutables.

## 6. Estrategias actuales

Detección recuperada de `c54c5d7b0117cb97e7cda32bd8d743147acf516b`, 28/09/2026.
EMA20/50 y pendientes alineadas1h/4h definen TREND_UP/DOWN.
Sin alineación, pendientes débiles permiten RANGE; el percentil ATR no lo veta.
La gestión común de esta documentación sustituye objetivos y tiempos históricos.

| Estrategia | Setup y confirmación | SL técnico |
| --- | --- | --- |
| Pullback | Tendencia1h/4h; distancia EMA20 15m≤1,1ATR; estructura compatible; EMA/ROC/RSI5m recuperados; volumen≥0,35 | Swing15m±0,45ATR; distancia al menos1ATR15m |
| Mean Reversion | RANGE; RSI14 75/25, reset/cruce nuevo y recuperación dinámica5/8/10 puntos | Swing15m±0,35ATR; distancia al menos1ATR15m |
| Breakout | Ruptura de rango previo20 velas15m; compresión≤1; volumen≥1,25; ATR%5m≥0,45×ATR%1h; extensión≤1,8ATR5m | Nivel roto±0,60ATR15m |

LONG/SHORT simétricos. Pullback usa RSI≥48 LONG o≤52 SHORT.
MR usa RSI14 Wilder de 5m (incluye la vela en formación observada por WS).
Requiere15 valores de precio para el indicador; el pipeline exige60 barras, hidrata120
y conserva hasta200. Usa el historial disponible, sin duplicar la vela actual.
No se localizó código V1 en las fuentes revisadas: las bandas siguientes están
verificadas en `legacy-rsi.js` de V3, commit de septiembre citado arriba.
Trail LONG: mínimo observado >20→5, (15,20]→8, ≤15→10 puntos.
Trail SHORT: máximo observado <80→5, [80,85)→8, ≥85→10 puntos.
Arma sólo tras salir y volver a entrar en 25/75; el extremo observado determina
la recuperación, sin repetir señales. Candidato válido15min desde el cruce,
sin renovar el reloj al profundizar el extremo. Restart exige reset/cruce nuevo.
RANGE es clasificación de pendientes 1h/4h, no prueba de contactos de una caja.
MR no exige otro patrón de precio1m; el trail RSI es su confirmación vigente.
No se añade certificado1m, retest obligatorio ni reconstrucción V8 del impulso.
Opportunity conserva identidad, SL y TTL5min de fábrica; cooldown30min.
Los setups publicados no renuevan TTL ni cambian invalidación para aprobar.

## 7. Score, economics y volatilidad

Score mínimo70; pondera régimen, setup, estructura, momentum, volumen, liquidez,
volatilidad, R:R, spread, funding y correlación. Learning limita su ajuste a±2.
Score no autoriza exceder Risk ni sustituye una señal válida.

HIGH_VOLATILITY sigue visible: percentil ATR1h≥85 o ATR/precio1h≥5%.
**La etiqueta sola no bloquea ninguna estrategia.** MR aún exige RANGE;
Pullback y Breakout exigen dirección. No existe otro veto equivalente.
Se guarda la etiqueta separada de rechazos estratégicos, económicos y financieros.

Economics pondera ambos cierres según la estrategia: **1,35R /1,125R /1,625R brutos**
en Pullback/MR/Breakout si se ejecutan ambos objetivos; no son expectancy.
Incluye entrada adversa, fees, spread/slippage y cantidades cuantizadas.
Exige beneficio favorable neto positivo y pérdida estimada al SL válida.
No aplica un mínimo geométrico/neto oculto de1,5R al plan actual.
Ese campo permanece sólo para interpretar snapshots anteriores.
Si parcial o remanente incumplen lotes mínimos, no se autoriza ese tamaño.

Registra ganancia neta, pérdida neta al SL, W/L, equilibrio y sensibilidades,
incluyendo parcial seguido del SL original, retorno a entrada o BE ajustado por costos.
Funding: reserva débitos de la cotización/calendario conocidos hasta180min; si faltan,
lo declara desconocido. No presume futuros créditos ni garantiza la tasa futura.
W/L puede ser menor que uno: el escenario binario requiere más del50% de acierto.
BE, time stops, gaps y funding cambian el resultado; esto no demuestra expectancy.

## 8. Sizing, margen y Risk

La cantidad depende del presupuesto y distancia al SL, nunca de gastar capital.
Se cuantiza y verifica leverage, brackets, liquidación y filtros Binance.
Un preflight de profundidad puede reducir cantidad sin mover SL ni ampliar riesgo.
Participación máxima10%; residual mínimo50% del riesgo solicitado.
La admisión final puede conservar o reducir cantidad, nunca aumentarla.

| Límite AGGRESSIVE | Valor |
| --- | --- |
| Riesgo por operación / total abierto | 1% /3% |
| Posiciones propias / leverage máximo | 4 /5x |
| Pérdida diaria / semanal / drawdown | 3% /6% /12% |

Se conservan presupuestos de dirección, estrategia, símbolo y correlación.
Exposición externa consume capacidad real y permanece sólo lectura.
Riesgo geométrico no garantiza pérdida neta máxima: fees/gaps pueden aumentarla.

Reserva20% y asignación normal30%, sin obligación de consumo.
En el último slot se liberan la reserva futura y el techo normal por posición.
Queda un colchón operativo calculado con leverage máximo, fees y slippage.
Disponible real de Binance y todos los límites financieros siguen siendo obligatorios.
Se usa la misma regla en sizing inicial, reserva de costos y post-fill.

Ejemplo: capital300, tres posiciones con margen180 y disponible120.
Fees0,06%, slippage0,02%+0,12%, leverage máximo5: colchón3,90USDT.
Último slot: presupuesto116,10 en vez de60; la cantidad puede requerir mucho menos.
No se libera margen comprometido ni se resetean pérdidas/locks.

## 9. Parcial y TP final

| Estrategia | Parcial a +0,75R | TP final nominal | Remanente | Total bruto nominal |
| --- | --- | --- | --- | --- |
| Trend Pullback | 40% inicial | +1,75R | 60% | 1,35R |
| Mean Reversion | 50% inicial | +1,50R | 50% | 1,125R |
| Breakout | 30% inicial | +2R | 70% | 1,625R |

Cantidades cuantizadas hacia abajo; BE sólo tras parcial confirmado, trailing apagado,
y máximo180min desde el fill inicial en las tres estrategias.
MR limita el TP al primer soporte/resistencia significativo ya corroborado en5m/15m.
Esa referencia queda congelada con el setup; no se mueve para reparar economics.
Si impide el parcial0,75R o el beneficio neto positivo, el plan no se admite.

R usa entrada real y SL inicial, nunca cantidad residual ni stop movido.
El TP se calcula una vez desde el fill inicial, sujeto a PRICE_FILTER.
La Opportunity ofrece una proyección; no se inventa un fill para igualarla.
Intents/flags durables evitan repetir parciales durante reconnect/restart.
Un MFE antiguo no habilita parcial si el precio actual ya perdió el umbral.
Un salto directo al TP puede cerrar todo antes del parcial; no se inventa ese fill.

## 10. Protección, tiempo y recuperación

BE asigna fee de entrada al remanente y reserva fees/slippage de su salida.
No garantiza neto cero con gaps/funding. Si está cruzado o no mejora, conserva el SL.
Trailing desactivado por contrato. BE del remanente no garantiza beneficio neto total.

Se conserva reemplazo: **cancelar SL anterior, crear y confirmar el nuevo**.
Existe una ventana sin SL; intents, recovery e incidentes gestionan los fallos.
No se crean stops incompatibles ni se repite un POST ambiguo.
El TP nativo cubre el remanente mediante cierre de posición.

A los180min solicita cierre total reduce-only, motivo TIME_STOP, sin extensión.
El fill inicial persistido conserva el reloj tras parciales y restart.
Requiere backend, precio fresco, ownership y conciliación; no garantiza fill puntual.
SL/TP permanecen hasta confirmar cierre/FLAT y resolver órdenes.
Snapshots anteriores conservan todas sus reglas originales.

## 11. Persistencia y observabilidad

MySQL conserva configuración, oportunidades, decisiones, eventos, posiciones,
órdenes, fills, FinancialAccounts y RiskStates. No borrar históricos para medir.
Conciliación contrasta exposición/intents; ambigüedad bloquea entradas nuevas.
Ownership/lease e idempotencia son obligatorios; externas no se modifican.
PAPER/LIVE, generaciones y etapas se separan sin ocultar pérdidas previas.

First Minutes y excursiones guardan observaciones causales, no precios futuros.
Shadow/order flow es opcional y no decide entradas ni sizing.
Learning exige muestras elegibles y mantiene sus límites de influencia.
Telemetría no sustituye evidencias financieras ni autoriza órdenes.

Logs rotan a25MiB, sin eliminar archivos históricos automáticamente.
Archivos rotados y TelemetrySnapshots requieren retención/mantenimiento revisados.
No se promete crecimiento ilimitado sin costo. Artefactos y logs se ignoran en Git.

## 12. Carpetas

- `backend/src/services/`: señales, datos, Risk, ejecución, salidas y accounting.
- `backend/src/models/`: esquema; `backend/scripts/`: instalación y utilidades.
- `backend/test/`, `backend/test-support/`: regresiones y herramientas offline.
- `frontend/src/`, `frontend/test/`: interfaz y pruebas.
- `shared/`: contratos comunes; `scripts/`: setup, doctor y documentación.
- Dependencias, `frontend/dist/` y logs no se borran mientras estén en uso.

## 13. Actualización controlada

1. Revisar cambios/pruebas; obtener autorización operativa separada.
2. Detener nuevas entradas explícitamente; resolver posiciones/intents y conciliar.
3. Respaldar datos/configuración y desplegar conservando snapshots/protecciones.
4. Con STOPPED y sin transiciones, guardar explícitamente Estrategias.
5. Verificar fingerprint, entorno, capital, fees, Risk y salud antes de PLAY.
6. Crear otra etapa financiera sólo con autorización y precondiciones cumplidas.

No reiniciar daily/weekly loss, drawdown, locks o RiskStates para habilitar entradas.
Editar archivos no actualiza el backend cargado ni la policy guardada.
Esta intervención no aplicó los cambios al proceso3003 ni a su medición.

## 14. Validación y mantenimiento

Validación focalizada: parcial, TP, BE, restart, TIME_STOP, HIGH sin veto,
margen, economics, paridad y saga de reemplazo del SL.
Los tests sustituyen DB/transportes y no envían órdenes reales.

```sh
node --test backend/test/intraday-management.test.js
npm run docs:check
git diff --check
```

No son backtests ni evidencia de rentabilidad. No se ejecutaron capturas largas,
replays, suites completas ni build sobre el frontend servido.
Se recomienda una medición PAPER completa antes de considerar LIVE.

## 15. Diagnóstico seguro

Ante fallos de datos, MySQL, ownership o conciliación, no forzar entradas.
Conservar logs, IDs, timestamps y causas antes de intervenir.
No repetir órdenes ambiguas ni modificar exposición externa.
No ejecutar setup, db:init, migraciones o resets activos sin autorización.
Conservar .env, backups, historial, snapshots y tests de recuperación.
