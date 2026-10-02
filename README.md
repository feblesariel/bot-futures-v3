# Trading Bot V3

## Qué es

Una aplicación local para dos áreas financieras autónomas e independientes:

- **Futuros:** contratos perpetuos Binance, con estrategias de reversión a la media, retroceso en tendencia y ruptura de rango.
- **FX:** arbitraje relativo Binance Spot entre ARS, USDT y USDC, utilizando activos crypto como puentes transitorios cuando sus mercados existen.

Cada área tiene PAPER, LIVE, configuración, capital y controles PLAY/STOP propios. Pueden funcionar simultáneamente. PAPER utiliza precios públicos reales y fondos simulados; no necesita claves privadas. LIVE utiliza dinero real y requiere permisos, capital autorizado, datos actuales y habilitación explícita del servidor.

El producto no promete rentabilidad, operaciones frecuentes ni arbitraje sin riesgo. Fees, profundidad, cambios de precios, ejecución parcial y recuperación pueden producir pérdidas.

## Arquitectura

```text
React / Vite
  General: Centro de mando / Portafolio
  Futuros: Panel / Mercados / Oportunidades / Configuración
  FX: Panel / Oportunidades / Configuración
             │ API autenticada
Express / Node.js
  Futuros: scanner → estrategias → confirmación → riesgo → ejecución → gestión
  FX: discovery → libros → rutas → edge → ownership → ejecución → conciliación
             │ Sequelize / MySQL
  Configuración y cuentas independientes + órdenes, fills y ledger auditables
```

`backend/src/server.js` conecta ambos servicios. `services/engine.js` conserva la lógica productiva Futuros; su identificador técnico interno es `3.1`. No existe un selector ni una implementación ejecutable de la versión anterior. `services/fx/` contiene graph, libros, matemática decimal, inventario, ejecución Spot, persistencia y policy propios. `product-overview.js` construye la vista global. El proceso y la DB son compartidos; estados, reservas, jobs y health financieros son independientes. La pérdida del lease MySQL bloquea ambos porque es infraestructura común.

El frontend comparte tokens de diseño, componentes, formato financiero y presentación humana de errores. Las configuraciones son pantallas independientes. No hay First Start ni un wizard financiero global.

## Requisitos

- Node.js 20 o superior, npm y MySQL 8 local.
- Acceso a REST y WebSocket públicos Binance para PAPER.
- Edge o Chromium local para la prueba visual de regresión.
- Para LIVE: cuenta Binance apta para el mercado, API key de lectura/trading y saldo libre suficiente. No se necesitan permisos de retiro.

## Instalación

```sh
npm install
npm run setup
npm start
```

`npm install` instala dependencias backend y frontend. `setup` prepara MySQL y variables, crea el administrador sólo si no existe, aplica el esquema actual y compila la interfaz. Conserva secretos existentes. No lo utilices para reemplazar claves o recuperar datos de una cuenta real sin revisar su estado.

`doctor` verifica también que exista un usuario de acceso. Si falta, informa la instalación incompleta; el login explica cómo crear el administrador con `setup`. Una conexión Binance o Telegram ausente no impide utilizar PAPER después de iniciar sesión.

La aplicación compilada y la API se sirven en `http://localhost:3003`. `/health` es lectura pública. Para trabajar sobre React: `npm --prefix frontend run dev` utiliza el proxy hacia el backend; no inicia ninguna función financiera.

Si ya existen `.env`, DB y administrador:

```sh
npm run migrate
npm run build
npm run doctor
npm start
```

## Configuración inicial

La aplicación abre normalmente aunque una o ambas áreas no estén configuradas. Centro de mando muestra **No configurado** y ofrece su configuración correspondiente. Ningún guard de Futuros impide observar o configurar FX.

En Configuración Futuros, elegí entorno, moneda de liquidación y capital; revisá límites y guardá. La primera asignación PAPER crea su cuenta simulada. En Configuración FX se puede definir capital y moneda; también se eligen directamente al pulsar PLAY FX. Las opciones avanzadas incluyen explicación, unidad, referencia operativa y restricciones. No son valores económicamente óptimos.

Conexiones es un diálogo común accesible en la barra superior. Binance y Telegram se guardan cifrados. PAPER sigue disponible sin estas conexiones. Nunca publiques `.env`, secretos ni dumps de credenciales.

## Cómo iniciar

**PLAY Futuros:** revisa capital y riesgo antes de confirmar. LIVE añade consentimiento explícito y vuelve a verificar cuenta y seguridad. **STOP Futuros** detiene nuevas entradas; no equivale a cerrar posiciones existentes.

**PLAY FX:** elegí PAPER/LIVE, cantidad y USDT, USDC o ARS; pulsá **Revisar preparación**. El preview presenta equivalente USDT, inventario estimado, mercados y costos. PAPER no exige un checkbox financiero. LIVE muestra saldo real y requiere entender que habrá operaciones Spot reales. La confirmación inicia preparación y autonomía; no solicita consentimiento por cada arbitraje posterior.

Si el preview está bloqueado, el mensaje explica la condición real. Un costo superior al límite muestra costo estimado y máximo. **Actualizar precios** intenta confirmar los libros; **Editar límites** lleva a configuración. Un bloqueo económico no se elimina automáticamente aumentando límites.

## Futuros

La única lógica productiva es la anteriormente denominada V3 Pro. Sus estrategias, scoring, confirmación, régimen, riesgo, sizing, leverage, stops, objetivos, parcial, break-even, trailing y aprendizaje se mantienen. El componente RSI utilizado por reversión a la media pertenece a esta lógica actual.

El scanner construye el universo de contratos; estrategias producen señales que deben superar confirmación, calidad y controles de cartera antes de ejecutar. La gestión continúa administrando posiciones propias y conserva órdenes/fills/contabilidad. Las posiciones externas son de lectura y no se convierten en autorización del bot.

PAPER simula comisiones y slippage. LIVE persiste intents, consulta órdenes ambiguas y conserva la protección/reconciliación existentes. El capital autorizado es propio de Futuros: ni el wallet completo ni ganancias flotantes autorizan automáticamente más riesgo. La moneda de liquidación puede ser USDT o USDC cuando los contratos elegibles existen.

Configuración está organizada en General, Capital, Riesgo, Scanner, Estrategias, Gestión de posiciones, Evaluación/aprendizaje y PAPER/LIVE. Los controles avanzados no son recomendaciones de inversión.

## FX

### Market Graph y datos

`exchangeInfo` descubre símbolos Spot TRADING, orientación base/quote, permisos y filtros. Las rutas son ciclos simples acotados de tres conversiones, opcionalmente cuatro, alrededor de ARS/USDT/USDC. BTC/ETH u otros puentes sólo se admiten si están activos y cumplen liquidez. No se presume que un par histórico siga existiendo.

Se suscriben `bookTicker` y actualizaciones de profundidad. El libro local sigue el procedimiento oficial: buffer de updates, snapshot, continuidad de IDs `U/u`, descarte de eventos anteriores y resincronización ante gap. Los snapshots públicos usan hasta 100 niveles y tienen presupuesto de rate limit. Un watchdog confirma mercados silenciosos/desactualizados, con cola limitada y coalescencia por símbolo. La antigüedad del snapshot comienza al solicitarlo, no al recibirlo.

La salud se evalúa por dependencias utilizables. Un puente secundario desactualizado no bloquea una preparación o ruta con libros actuales. Nunca se considera fresco un libro por cambiar artificialmente su timestamp.

Fuentes oficiales: [REST Spot](https://github.com/binance/binance-spot-api-docs/blob/master/rest-api.md), [WebSocket y libro local](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md), [filtros](https://github.com/binance/binance-spot-api-docs/blob/master/filters.md).

### Bid/ask, edge y comisiones

Una compra consume ASK; una venta consume BID. Cada leg recorre profundidad real, aplica tick/step/notional, límite de precio y fees. La salida neta real de una leg dimensiona la siguiente. No se utilizan midpoint ni precios de velas para afirmar ejecutabilidad.

`netEdgeBps = grossEdgeBps − estimatedFeesBps − estimatedSlippageBps − executionBufferBps`. La cuantización y profundidad se reflejan en la simulación. También se exige ganancia mínima, capital disponible, edad máxima, ownership y límites. Preferir inventario sólo ordena oportunidades que ya cumplen los requisitos económicos; nunca vuelve positiva una oportunidad negativa.

PAPER utiliza supuestos de costos explícitos. LIVE consulta comisiones efectivas de cuenta/símbolo y conserva comisión nativa y equivalente de cada fill. No presupone fee cero en stablecoins. BNB externo para descuentos automáticos bloquea autorización: FX no utiliza fondos personales para financiar sus fees. Expected y actual están separados; unwind y pérdidas de recuperación forman parte del resultado real.

### Capital e inventario

Ejemplos de moneda inicial: `100 USDT`, `100 USDC` o `150000 ARS`. Se valora la moneda con mercados reales y se acredita exactamente esa cantidad nativa en su ledger. PAPER crea fondos simulados. LIVE comprueba el saldo libre de la moneda elegida y reserva contablemente sólo esa autorización. Nunca usa Futures ni el resto del balance Spot.

La preparación busca aproximadamente un tercio del equivalente USDT en ARS/USDT/USDC, conservando residuos de lote. El costo máximo inicial `maxBootstrapCostBps` es independiente del rebalanceo posterior `maxRebalanceCostBps`; ambos tienen default operativo de 40 bps. La independencia no elimina ninguno de los guards. Elegir otra moneda inicial no exige convertir primero todo a USDT si hay una conversión válida más directa.

Owned, reservado, disponible, pendiente, dust y externo se distinguen. Cambios externos materiales generan incidente y bloquean nuevas operaciones. Conciliar no inventa saldo propio ni transfiere fondos externos al ledger. Un reconocimiento de cambios externos requiere confirmación y balances suficientes para respaldar todo owned.

### Rebalanceo y ejecución

Primero se priorizan oportunidades económicamente elegibles compatibles con inventario. Después, conversiones explícitas pueden corregir bandas dentro del costo permitido. La banda dura impide empeorar el desbalance; si la conversión es insegura, espera. Se registran motivo, antes/después, órdenes y costos.

PAPER simula profundidad, límites, fees, latencia, variaciones del libro, fills parciales y residuos. LIVE persiste intent antes de POST, utiliza `clientOrderId` FX propio y LIMIT IOC con protección de precio. Un timeout no permite reenviar ciegamente: se consulta la identidad original y sus fills. La recuperación usa rutas protegidas hacia activos núcleo dentro de límites. No hay una ruta ordinaria MARKET sin límite de slippage.

Estados auditables: preparado, leg enviada/llenada, completado, recuperación requerida/en curso/recuperada y finalizado seguro. Si la recuperación no es posible, permanece un incidente visible y las reservas no se liberan inventando un resultado.

**STOP FX** bloquea nuevos ciclos y espera que la ejecución activa termine o quede identificada para recuperación. Conserva inventario; no convierte todo a USDT. **Desarmar capital FX**, disponible detenido, tiene preview y confirmación propios y convierte sólo owned dentro de filtros/límites. Puede conservar dust.

### Persistencia

FX no escribe una oportunidad completa por tick: deduplica estado, tamaño y edge equivalentes; registra cambios materiales con intervalo, cooldown y límite de creaciones. La evidencia tiene presupuesto de 8 KB, tres niveles de referencia más los niveles necesarios para reproducir la ejecución y hasta 16 cambios materiales. Órdenes/fills/ledger se conservan aparte. Una oportunidad terminal es inmutable.

## Centro de mando

Resumen de patrimonio, PnL del día, acumulado y disponible; dos tarjetas equivalentes con estado/entorno/capital/actividad y PLAY/STOP independientes. Actividad reciente está acotada; salud común es compacta. Las condiciones técnicas se presentan en lenguaje humano y el código queda en detalle colapsado.

## Portafolio

Consolida únicamente patrimonio propio del bot: equity Futuros más inventario owned FX valorado en USDT. Reservado y disponible son partes del equity; no se vuelven a sumar como patrimonio. USDC se valora con una referencia de mercado y una valoración faltante se muestra pendiente, no como cero ficticio.

PAPER y LIVE se separan: no se suman fondos simulados a dinero real. Si las áreas usan entornos distintos, se indica explícitamente. Una consulta privada opcional muestra balances externos Spot separados y nunca los incorpora al patrimonio autorizado. Posiciones son Futuros; FX se representa con inventario/ciclos. El historial permite Todos/Futuros/FX.

Los montos usan `es-AR`, cantidades razonables por activo, porcentajes y bps con equivalente, PnL firmado y duración humana. La precisión decimal financiera interna no se reduce. El día contable mostrado es UTC.

## Seguridad

- No inicia automáticamente ninguna área al arrancar el proceso.
- LIVE requiere gates del servidor y confirmación de inicio; no requiere retiro.
- No hay depósitos, retiros, P2P ni venues externos.
- Se verifica ownership, saldo, filtros, fees, libros y ejecuciones pendientes antes de operar.
- Un contexto se cambia únicamente detenido y sin trabajo financiero inconsistente.
- No se resetea historial para resolver posiciones u órdenes inciertas.
- Telegram avisa cambios operativos, ejecuciones confirmadas e incidentes relevantes; no cada tick/oportunidad.
- Mantener `APP_MASTER_KEY` evita perder acceso a credenciales cifradas.

## Base de datos

Un baseline `001-trading-bot-v3`, definido por los modelos actuales en `services/schema.js`, crea directamente **25 tablas**. `npm run migrate` es idempotente; no usa `sync({force:true})` ni altera silenciosamente un esquema incompatible.

Autenticación/conexiones: Users, ExchangeCredentials, TelegramConfigurations. Futuros: Configurations, Positions, Orders, Fills, Opportunities, Decisions, MarketSnapshots, RiskStates, FinancialAccounts, Events. Esquema: SchemaMigrations. FX: FxConfigurations, FxEngineStates, FxInventories, FxOpportunities, FxCycles, FxLegs, FxOrders, FxFills, FxLedgerEvents, FxRebalances, FxIncidents.

Research, BacktestRuns y CandleCaches no forman parte del producto actual. Índices sirven búsquedas por contexto/estado/fecha, identidad de fills y recuperación. El baseline no recrea migraciones históricas.

Limpieza local explícita, sólo en desarrollo:

```sh
npm run db:reset-local -- --confirm RESET_LOCAL
```

Exige backend apagado, DB local, lease exclusivo, ambas áreas detenidas, ninguna operación en vuelo y verificación Binance de lectura si hay credenciales. Si hay exposición real o identidad ambigua se bloquea sin borrar. Conserva usuario y credenciales cifradas; elimina configuración e historia financiera local y crea el baseline. No utilizarlo si no puede demostrarse ausencia de operaciones financieras reales.

Los resets PAPER se solicitan en la configuración del área, con confirmación explícita. Futuros y FX se resetean por separado y nunca afectan LIVE.

## Recuperación/restart

Antes de reiniciar, detener nuevas oportunidades y verificar ciclos/posiciones/órdenes pendientes. Futuros mantiene su reconciliación y protección. FX reconstruye ledger, inventario, órdenes/fills y reservations; el bootstrap funded/ready nunca vuelve a acreditar capital. Una ejecución incompleta requiere conciliación/recuperación antes de iniciar otras. El proceso vuelve detenido; el usuario decide PLAY.

Un gap WebSocket resincroniza el libro. Un rate limit respeta backoff. La DB tiene lease de proceso único. La pérdida de acceso a la cuenta no autoriza inventar fills o reiniciar intents. Restaurar un respaldo financiero incompatible con órdenes reales exige revisión previa.

## Variables de entorno

`backend/.env.example` contiene la referencia. Variables necesarias: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, APP_MASTER_KEY (32 bytes base64), SESSION_SECRET. PORT default 3003; FRONTEND_URL indica origen permitido.

`LIVE_AUTONOMOUS_ENABLED` habilita Futuros real; `FX_LIVE_ENABLED` habilita Spot real. Ambos default false y siguen independientes. MARKET_WS_STALE_MS, MARKET_WS_RECYCLE_MS, POSITION_RECONCILIATION_MS y ORDER_ACTIVE_POLL_MS conservan controles actuales. `DISABLE_NOTIFICATIONS=true` permite QA local sin enviar mensajes Telegram; no modifica la configuración guardada.

## Comandos

| Comando                         | Función                                                |
| ------------------------------- | ------------------------------------------------------ |
| `npm install`                   | Instalar backend/frontend                              |
| `npm run setup`                 | Preparar instalación y administrador                   |
| `npm run migrate`               | Crear/verificar baseline actual                        |
| `npm start`                     | Servir backend e interfaz compilada                    |
| `npm --prefix frontend run dev` | Desarrollo React                                       |
| `npm test`                      | Regresiones financieras y navegador con dobles seguros |
| `npm run build`                 | Compilar frontend                                      |
| `npm run doctor`                | Verificar instalación y esquema en lectura             |
| `npm run fx:doctor`             | Observar mercados/preview Spot, sin PLAY ni órdenes    |
| `npm run docs:check`            | Verificar esta documentación canónica                  |
| `git diff --check`              | Verificar formato del diff                             |

Las pruebas no necesitan cuenta financiera real y nunca envían órdenes LIVE. La prueba de navegador cubre las nueve vistas y 1920/1440/1280/1024/768/390/360 px; sus perfiles y capturas temporales no permanecen en el repositorio.

## Limitaciones

FX V1 tiene un solo ciclo simultáneo, Binance Spot como único venue y recuperación acotada. La profundidad local observa hasta 100 niveles; cantidades que requieren más liquidez no se afirman ejecutables. La disponibilidad ARS, fees y restricciones dependen de Binance y la cuenta. Costos superiores a límites, filtros mínimos o saldos insuficientes pueden impedir preparar o rebalancear capital.

La comisión nativa pendiente impide afirmar un neto definitivo. Un depósito, retiro, orden manual o descuento BNB externo puede requerir conciliación explícita. Desarmar capital puede conservar residuos mínimos. Una prueba LIVE con dobles demuestra flujo e idempotencia; no sustituye la validación económica/operativa real de la cuenta antes de autorizar LIVE.
