# Manual de uso

Guía del panel y sus estados. Para preparar la aplicación, consulte [Instalación](installation.md). PAPER simula operaciones; LIVE utiliza la cuenta real y exige habilitación y preflight separados.

## Primer uso

1. En una instalación nueva, ejecute setup y arranque el servidor. Ingrese con el usuario creado por el asistente.
2. Seleccione PAPER, USDC o USDT, capital y perfil de riesgo. La moneda define universo y unidades. Los perfiles rellenan límites, no predicen rentabilidad.
3. Revise capital, riesgo por operación, riesgo total, leverage y posiciones máximas.
4. Inicie el motor sólo en el entorno previsto. STARTING carga datos; RUNNING requiere mercado fresco y estado seguro.

En una instalación con historia, revise su contexto antes de cualquier actualización. No use reset para resolver incidentes.

## Navegación

| Vista | Función |
| --- | --- |
| Centro de mando | Estado, capital, PnL, riesgo, posiciones, mercados y aprendizaje |
| Mercados | Universo, prioridad del scanner y Active Watch |
| Portafolio | Balances, posiciones e historial propio |
| Configuración | Políticas, credenciales y preparación LIVE |
| Ayuda | Glosario y significado de métricas |

Learning aparece como indicador. Research no está disponible como pantalla del producto por ahora; su infraestructura, Shadow y decisiones detalladas siguen disponibles mediante API autenticada. /research vuelve a Centro de mando. El dashboard no inicia experimentos por visitarlo.

## Capital y límites

En PAPER, Capital PAPER define saldo ficticio inicial y presupuesto. En LIVE, Capital a operar autoriza una parte de la cuenta Binance. Cambiar esa asignación no reinicia balances ni performance.

Reinvertir ganancias ON autoriza beneficio neto realizado propio; OFF mantiene presupuesto base. El flotante y los resultados externos no se reinvierten. Ambos modos respetan patrimonio, disponible y caps. Leverage es un techo, no amplía el riesgo autorizado.

Los cambios de política requieren motor detenido. Una posición conserva su snapshot de entrada. Cambiar PAPER/LIVE o moneda exige las condiciones de contexto; no mezcla datos de los dos modos. [Configuración](../operations/configuration.md).

## Lectura del dashboard

| Cifra | Interpretación |
| --- | --- |
| Balance de margen | Saldo más flotante; LIVE procede de Binance |
| Disponible V3 | Cash realizado autorizado, libre después de reserva propia |
| Capacidad operativa actual | Subtexto de Disponible V3 sólo cuando es materialmente menor; limitado por patrimonio, seguridad y capacidad de cuenta |
| PnL no realizado V3 | Flotante sobre cantidad restante propia |
| PnL realizado hoy V3 | Fills propios de hoy UTC menos fees valoradas; funding aparte |
| Resultados 7/30 días | Neto completo de operaciones cerradas en la ventana |
| Riesgo abierto | Distancia al stop por cantidad restante; distinto del margen |

Una externa puede mover el balance Binance sin generar performance V3. Portafolio aproxima el total USDT/USDC a USD y no incluye otros activos en ese total. [Fórmulas y fuentes](../reference/capital-management.md).

Si falta valoración de una comisión, los balances Binance y el riesgo estructural siguen visibles. El neto exacto permanece pendiente; disponible V3 utiliza reserva identificada como estimación.

## Posiciones y detalle

El detalle muestra símbolo, estrategia, entorno y stablecoin, seguido de PnL, R y duración. En abiertas se ven entrada, precio actual, tamaño/margen, SL, TP y riesgo; si tamaño y margen coinciden no se duplican. Inicial → Actual aparece sólo ante cambios confirmados. En cerradas se priorizan resultado final, motivo, entrada → salida, cantidad inicial, comisiones y funding; el remanente cero se conserva en backend sin dominar la presentación.

Por qué entró muestra estrategia, score y hasta tres razones legibles del contexto persistido. El modal termina después de estos motivos; no renderiza análisis completo ni detalle técnico y financiero. Las proyecciones, snapshots, IDs, órdenes, fills, conversiones y evidencia completa permanecen en backend/persistencia para auditoría. No utiliza mercado actual para explicar el pasado. Score y confidence no son probabilidades.

Después de un parcial, la cantidad inicial se conserva y el remanente disminuye. Margen liberado vuelve a disponibilidad y no es ganancia. Una posición CLOSED conserva tamaño y precios iniciales confirmados, aunque restante sea cero.

Qué fue haciendo muestra apertura, parcial, BE, trailing, cambios de stop, funding, cierre y recovery relevante. Se basa en snapshots, Orders, Fills, stopUpdates y eventos; no muestra polls, ticks ni retries. Cada cierre conserva su identificador y motivo, sin duplicar su resumen. El time stop sólo dice Ejecutado cuando fue la causa real; de otro modo queda No activado. Un cierre de seguridad explica su causa humana; sus códigos y evidencia permanecen en backend. Datos sin evidencia muestran No disponible. Una externa es sólo lectura y no recibe gestión atribuida a V3.

### Cerrar todas y enlaces al mercado

Cerrar todas aparece en Posiciones abiertas sólo con posiciones propias del contexto activo. La confirmación lista símbolos, modo y stablecoin. Al confirmar, V3 pausa nuevas entradas, espera las ejecuciones ya iniciadas, toma un snapshot propio y procesa los cierres mediante el flujo manual existente. LIVE utiliza MARKET reduce-only; PAPER requiere precio fresco. Externas, otro modo y otra moneda quedan excluidos. El resultado es individual; fallos o incertidumbre no se presentan como «Todo cerrado». El motor termina PAUSED y no reanuda automáticamente. Una ejecución que ya estaba en vuelo puede completar antes del snapshot y quedar incluida.

Recargar consulta el resultado persistido; no vuelve a enviar cierres. Una confirmación incierta mantiene reconciliación y nunca reintenta MARKET a ciegas. [Reconciliación e idempotencia](../reference/order-reconciliation.md).

Los contratos de Posiciones abiertas y Mercados abren el [mercado oficial Binance Futures](https://www.binance.com/en/futures/BTCUSDT) del símbolo en otra pestaña. No se encontró una temporalidad por URL documentada y confiable: V3 no añade parámetros supuestos ni afirma haber seleccionado un intervalo. El gráfico conserva la selección que Binance aplique.

Disponible V3 sigue mostrando cash libre realizado y autorizado. Capacidad operativa actual aparece sólo si es menor por al menos 0,01 stablecoin y 0,5% del cash; es una regla visual, no un cambio financiero. El tooltip explica restricciones de patrimonio y seguridad. Si coinciden o la diferencia es menor, no hay segundo importe.

## Estados y recuperación

Motor autónomo muestra Actividad actual dentro del panel existente: escaneo, análisis consolidado, evaluación real, espera o gestión. Un símbolo aparece sólo si permanece en evaluación al menos tres segundos. Cupos completos muestran Límite de posiciones alcanzado; entradas pausadas y motor detenido nunca se presentan como búsqueda de entradas. Degradación y reconciliación tienen prioridad. El próximo escaneo es aproximado y sólo aparece con un timer programado; sin actualización durante 15 segundos se muestra Actividad sin actualizar. No hay animaciones ni frases simuladas.

El timeline del detalle utiliza hora compacta de 24 horas, siempre en una línea, con fecha completa en el tooltip. SL y TP comparten la fila Protección; valores largos pueden apilarse en móvil. Las cuatro tarjetas de Rendimiento V3 comparten dimensiones, padding y tipografía, con cuatro, dos o una columna según el espacio.

| Estado o mensaje | Significado |
| --- | --- |
| STARTING | Cargando y validando datos |
| RUNNING | Motor habilitado para evaluar entradas |
| PAUSED / STOPPED | Entradas deshabilitadas; no elimina protecciones |
| DEGRADED | Incidente bloquea entradas; revisar causa humana y detalles |
| OPEN_PROTECTED | Posición propia con SL/TP simulados o confirmados según modo |
| RECONCILING / ORDER_UNCERTAIN | Resultado de ejecución pendiente; START debe bloquearse |
| Comisión pendiente de valoración | Importe nativo conocido; neto exacto pendiente |

PAPER puede recuperar fallos transitorios después de validar infraestructura. LIVE también recupera automáticamente MARKET_WS_STALE, únicamente tras validar mercado, DB/ownership, reconciliación segura, ejecución, fills, exposición, protecciones, contabilidad y riesgo. Durante AUTO_RECOVERY_PENDING se bloquean nuevas entradas y el botón START; al recuperarse vuelve al estado normal sin intervención. Una causa crítica o no incluida en la allowlist exige revisión manual. RECOVERED_WAITING_FOR_MANUAL_START requiere revisar el incidente antes de iniciar. Restart deja entradas STOPPED.

Las protecciones duras LIVE permanecen en Binance durante una interrupción de Node; la gestión dinámica necesita proceso, datos y ownership. [Motor autónomo](../architecture/autonomous-engine.md) y [Diagnóstico](../operations/troubleshooting.md).

## Mercados

Confianza conserva la escala backend 0–100: muestra como máximo un decimal con coma y / 100 en una línea; ausencia = —. No se recorta ni reescala el dato.

Watch Score ordena de mayor a menor, con empate por símbolo y sin score al final. Score, spread y funding muestran dos decimales; los dos últimos son porcentajes. Ausencias se muestran como —.

Actualizar vuelve a consultar la vista, no fuerza un nuevo escaneo. Market Data se supervisa y recupera automáticamente mediante watchdog, backoff, hidratación REST y reconstrucción de sockets. Mercados no ofrece reconexión manual. Active Watch se muestra por Watch Score descendente en Centro de mando; la tabla de Mercados conserva score y pertenencia a Active Watch.

## Preparación LIVE

Guarde API Key/Secret cifrados y pruebe conexión. El preflight muestra ✓ correcto, ! pendiente y × bloqueado. Comprueba credenciales, cuenta, modo, capital, exposición y restricciones; no autoriza una orden por mostrar requisitos correctos.

Una externa en el mismo contrato bloquea ENTRY; otras se evalúan con límites de cuenta. No se cierran, cancelan ni modifican desde esta preparación. Seleccionar LIVE para lectura no habilita ejecución autónoma. [Condiciones LIVE](../operations/live-mode.md).

Comisiones hoy y las comisiones del detalle priorizan el total equivalente en la stablecoin activa. Si todas son USDT/USDC del contexto, muestran sólo el total. Si hay BNB u otros activos, añaden un desglose nativo compacto; Detalle del rendimiento permite leerlo completo. Mientras falta conversión, muestran el subtotal confirmado y los nativos pendientes; el neto definitivo y los resultados 7/30 días permanecen pendientes. Una comisión conocida sin convertir no equivale a un fill incierto; fills incompletos sí bloquean entradas. Learning espera el neto completo. [Comisiones LIVE](../reference/live-commissions.md).

## Reset PAPER

Reiniciar PAPER elimina toda la simulación. Exige motor detenido, escribir RESET PAPER y aceptar el descarte de posiciones simuladas si las hubiera. El nuevo capital define saldo y presupuesto; LIVE, usuario y credenciales permanecen intactos.

No es un procedimiento de diagnóstico ni de mantenimiento. [PAPER](../operations/paper-mode.md).

## Conexión y notificaciones

Binance y Telegram muestran Configurado, Incompleto o Sin configurar según las credenciales cifradas almacenadas. Los inputs permanecen vacíos para protegerlas; no significan que falten. Telegram separa Configurado de Activado: puede conservar token/chat y estar desactivado. Con ambos campos vacíos puede cambiar Activado sin reemplazar secretos; para sustituirlos complete el par. Binance exige ambas claves nuevas y motor detenido para reemplazarlas. Configurado no certifica conexión ni permisos. No publique .env ni regenere APP_MASTER_KEY.

Telegram es un canal operativo: inicio, pausa/detención, degradación, recuperación automática confirmada, apertura protegida y con fills confirmados, parcial ejecutado, break-even, trailing confirmado, cierre, risk lock e incidentes críticos. Candidatos RSI, DETECTED/WATCHING, expiración, score insuficiente, confirmation reset y no trade pertenecen a Oportunidades y nunca generan mensajes Telegram. La apertura explica evidencia real de cada estrategia y la gestión esperada del snapshot. Fees/neto pendientes se declaran; funding procede de accounting. Una falla Telegram no cambia riesgo, posiciones ni reconciliación.

Si falla la carga inicial, use Reintentar y consulte detalles técnicos. Una base nueva válida abre onboarding. Un 500/503 o fallo de red no elimina la sesión; logout del navegador no detiene el backend.

## Elegir motor y validar V3 Pro

En Configuración, Motor estratégico permite V3 Base / V3 Pro. Cada entorno conserva su selección; seleccionar PAPER no modifica LIVE. Guarde con motor detenido y sin posiciones propias abiertas si cambia versión. Instalar una actualización no activa V3 Pro ni START. Parámetros avanzados de estrategia incluyen confirmación, estructura y runner opcional; caps y parciales defaults se conservan.

El detalle de posición muestra un badge V3 Base / V3 Pro y motivos reales: pullback confirmado, HL/LH o fallback autorizado, recovery y volumen. Sigue siendo simple, con resumen/gestión/timeline/motivos, sin paneles técnicos nuevos.

La infraestructura Research conserva comparación V3 Base / V3 Pro sobre mismos datos, costos ×1/1,5/2, walk-forward OOS, buckets y confianza de Learning. No está expuesta en la navegación normal. La API autenticada conserva capturas públicas Top20/30/50 sin modificar scanner ni enviar órdenes.

## Oportunidades

Oportunidades responde qué detectó el bot, hasta dónde llegó una oportunidad y por qué terminó. Al abrirse muestra En evaluación: las mismas Opportunities que cuenta Centro de mando. Si no hay ninguna, muestra «No hay oportunidades en evaluación». La pantalla tiene tres tabs: En evaluación, Ejecutadas y No ejecutadas. Los dos históricos se consultan únicamente al seleccionar el tab, con páginas backend de 20 resultados, ordenados por fecha de detección e ID descendentes. No ejecutadas agrupa REJECTED y sus variantes, INVALIDATED, EXPIRED y otros terminales no ejecutados, conservando el estado y motivo exactos. Los tres contadores proceden del backend; En evaluación usa el mismo snapshot del Centro de mando. La ruta canónica es /opportunities y /decisions redirige conservando parámetros y fragmento.

Cada fila resume fecha/hora, contrato, dirección, estrategia, estado/etapa, score y resultado. En móvil se adapta a una card. Al abrirla aparecen conclusión humana, condiciones cumplidas/no cumplidas/no evaluadas y timeline. El desglose de score, parámetros, riesgo, ayuda y código técnico se abren progresivamente. El icono de información explica cada concepto. Score y confidence no son probabilidades de ganar.

En V3 Pro, «Score insuficiente · continúa en evaluación» indica una evaluación intermedia de una señal vigente: no se abrió posición y el motor puede volver a evaluarla. Cuando termina, la oportunidad conserva un único resultado principal; los eventos posteriores quedan como evidencia auxiliar. «Calidad» de régimen es una heurística de contexto, no una probabilidad. Información técnica permite consultar inputs, pesos y hashes exactos de cada score, sin sustituir la conclusión humana.

Los parámetros provienen de la política guardada con la evaluación. Si un histórico no guardó un valor o motivo, se muestra No disponible. La pantalla no envía órdenes ni influye en las decisiones del motor. Una entrada ejecutada enlaza Ver posición; su gestión posterior pertenece a Portafolio e Historial.

Active Watch comparte chips compactos en Mercados y Centro de mando, conserva orden/Watch Score y abrevia sólo visualmente el sufijo de la moneda. La tabla conserva el contrato completo. En pantallas estrechas, el desplazamiento horizontal mantiene chips legibles.

---

[Volver al índice](../README.md)
