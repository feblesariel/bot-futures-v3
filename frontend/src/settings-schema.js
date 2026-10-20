const field = (label, description, unit, range, effect, scale = 1) => ({
  label,
  description,
  unit,
  range,
  effect,
  scale,
  type: unit === "activado / desactivado" ? "boolean" : "number",
  explicit: true,
});
const limitEffect =
  "Aumentarlo permite más exposición; reducirlo limita las operaciones admitidas. No garantiza un mejor resultado.";
export const futuresFields = {
  allocatedCapital: field(
    "Capital asignado",
    "Autorización base, no saldo ni depósito. Con reinversión ON se amplía con ganancias netas realizadas y confirmadas. Las pérdidas reducen el capital operativo; el resto del saldo de Binance no amplía el patrimonio propio.",
    "moneda seleccionada",
    "Mayor que 0",
    limitEffect,
  ),
  maxRiskPerTradePct: field(
    "Riesgo máximo por operación",
    "Porcentaje máximo de la base de riesgo autorizada que puede perderse si el precio alcanza el Stop Loss.",
    "%",
    "Mayor que 0 y hasta el riesgo total",
    limitEffect,
  ),
  maxTotalOpenRiskPct: field(
    "Riesgo total abierto",
    "Máxima pérdida planificada sumando las posiciones propias abiertas.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxDirectionalRiskPct: field(
    "Riesgo por dirección",
    "Límite agregado para posiciones LONG o SHORT.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxStrategyRiskPct: field(
    "Riesgo por estrategia",
    "Máximo riesgo simultáneo dentro de una estrategia.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxCorrelatedRiskPct: field(
    "Riesgo correlacionado",
    "Limita la exposición a contratos que se mueven de forma similar.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxSymbolRiskPct: field(
    "Riesgo por contrato",
    "Riesgo máximo propio en un mismo contrato.",
    "%",
    "Hasta el riesgo por operación",
    limitEffect,
  ),
  maxDailyLossPct: field(
    "Pérdida máxima diaria",
    "Pausa nuevas entradas cuando el resultado del día contable alcanza este límite.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxWeeklyLossPct: field(
    "Pérdida máxima semanal",
    "Límite de pérdida durante la semana contable.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxDrawdownPct: field(
    "Caída máxima del patrimonio",
    "Caída tolerada desde el máximo de patrimonio propio registrado.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxLeverage: field(
    "Apalancamiento máximo",
    "Techo de apalancamiento; el tamaño también respeta capital, riesgo y límites de Binance.",
    "veces",
    "1 a 20",
    limitEffect,
  ),
  maxOpenPositions: field(
    "Posiciones simultáneas",
    "Máximo de posiciones propias abiertas al mismo tiempo.",
    "posiciones",
    "1 a 10",
    limitEffect,
  ),
  topN: field(
    "Mercados a analizar",
    "Cantidad máxima de contratos líquidos evaluados en cada escaneo.",
    "contratos",
    "1 a 100",
    "Más mercados amplían la búsqueda y el costo de consultas; menos la acotan.",
  ),
  watchN: field(
    "Seguimiento activo",
    "Cantidad de contratos observados de forma continua después del ranking.",
    "contratos",
    "1 a 25; no mayor al universo",
    "Más contratos amplían el seguimiento; menos reducen las suscripciones.",
  ),
  watchMinResidenceMinutes: field(
    "Permanencia mínima en seguimiento",
    "Evita cambios frecuentes del conjunto de contratos observados.",
    "min",
    "Mayor o igual que 0",
    "Un valor mayor conserva los contratos por más tiempo.",
  ),
  minQuoteVolume: field(
    "Volumen diario mínimo",
    "Piso de volumen cotizado 24 h para observar un contrato: 5.000.000 por defecto. No sustituye spread, funding ni la validación de profundidad de la orden en PAPER y LIVE.",
    "moneda / 24 h",
    "Desde 5.000.000",
    "Aumentarlo exige más liquidez y reduce el universo.",
  ),
  maxSpreadPct: field(
    "Spread máximo",
    "Diferencia máxima admitida entre compra y venta.",
    "%",
    "Mayor que 0",
    "Reducirlo exige precios de compra y venta más cercanos.",
  ),
  maxFundingAbs: field(
    "Funding máximo absoluto",
    "Máxima magnitud de la tasa de funding por período, tanto positiva como negativa, admitida por el scanner.",
    "%",
    "Mayor o igual que 0",
    "Reducirlo excluye contratos con funding más alto.",
    100,
  ),
  minScore: field(
    "Calidad mínima de la señal",
    "Fallback global de calidad cuando una estrategia no define su propio umbral. No representa probabilidad de ganar.",
    "puntos / 100",
    "Mayor que 0 y hasta 100",
    "Aumentarlo exige más calidad antes de entrar; reducirlo admite más señales.",
  ),
  scanMinutes: field(
    "Intervalo de escaneo",
    "Tiempo entre actualizaciones del universo de contratos. El runtime aplica un piso de un minuto, aunque se guarde un intervalo menor.",
    "min",
    "Mayor que 0 y hasta 1.440",
    "Un intervalo mayor reduce consultas; uno menor actualiza más seguido.",
  ),
  symbolCooldownMinutes: field(
    "Espera tras cierre sin protección",
    "Espera tras STOP_LOSS u otros cierres: 20 min de fábrica. Tras TAKE_PROFIT, TRAILING_STOP, PROTECTED_STOP o BREAK_EVEN se aplica un máximo de 10 min.",
    "min",
    "Mayor o igual que 0",
    "Aumentarlo espacia las entradas sobre un mismo contrato.",
  ),
  opportunityTtlMinutes: field(
    "Vigencia de una señal",
    "Vigencia desde la detección original, sin renovar al revalidar. Default experimental: ocho minutos. Cero usa esa referencia del runtime.",
    "min",
    "Mayor que 0",
    "Una vigencia mayor conserva señales más tiempo, siempre con revalidación.",
  ),
  paperFeePct: field(
    "Comisión simulada",
    "Tasa aplicada a cada fill PAPER. El admission puede usar una tasa conservadora mayor; accounting registra la comisión simulada del fill.",
    "%",
    "Mayor o igual que 0",
    "Aumentarlo eleva el costo de la simulación; no modifica las comisiones LIVE.",
  ),
  paperSlippagePct: field(
    "Deslizamiento base PAPER",
    "Componente base del cambio adverso de precio PAPER, al que se suma el componente adaptativo de mercado.",
    "%",
    "Mayor o igual que 0",
    "Aumentarlo vuelve la simulación más exigente.",
  ),
  paperAdaptiveSlippageMaxPct: field(
    "Deslizamiento adaptativo máximo",
    "Techo del componente adaptativo PAPER calculado con spread, volumen y volatilidad. Se suma al deslizamiento base; no limita el deslizamiento total.",
    "%",
    "Mayor o igual que 0",
    "Un techo mayor admite más costo adverso en PAPER.",
  ),
  liveFeeEstimatePct: field(
    "Reserva estimada para comisiones",
    "Tasa conservadora por ejecución usada en economics y reservas LIVE. El admission respeta además el piso canónico; accounting usa fees confirmadas.",
    "%",
    "Mayor que 0 y hasta 1",
    "Aumentarlo reserva más capital antes de conocer las ejecuciones.",
  ),
  correlationThreshold: field(
    "Umbral de correlación",
    "Similitud de movimiento a partir de la cual se limita el riesgo conjunto.",
    "coeficiente",
    "0 a 1",
    "Reducirlo considera correlacionados más contratos.",
  ),
  minimumEffectiveRiskFraction: field(
    "Tamaño mínimo útil",
    "Fracción del riesgo solicitado que debe sobrevivir a los límites del portafolio.",
    "%",
    "Mayor que 0 y hasta 100",
    "Aumentarlo rechaza operaciones demasiado reducidas por los límites.",
    100,
  ),
  liquidationSafetyMultiple: field(
    "Distancia de seguridad a liquidación",
    "Margen exigido entre Stop Loss y liquidación según el riesgo de la operación.",
    "veces",
    "Mayor que 0",
    "Aumentarlo exige mayor distancia de seguridad.",
  ),
  minimumSampleSize: field(
    "Muestra mínima para aprendizaje",
    "Operaciones suficientes antes de habilitar ajustes respaldados por evidencia.",
    "operaciones",
    "Entero mayor que 0",
    "Aumentarlo exige más evidencia antes de ajustar.",
  ),
  learningWindowTrades: field(
    "Ventana de aprendizaje",
    "Máximo de operaciones recientes utilizadas para aprender.",
    "operaciones",
    "Entero mayor que 0",
    "Aumentarlo incluye más historia; reducirlo enfatiza datos recientes.",
  ),
  learningHalfLifeDays: field(
    "Peso de la evidencia reciente",
    "Tiempo para reducir a la mitad el peso de una observación histórica.",
    "días",
    "Mayor que 0",
    "Aumentarlo conserva más peso en datos antiguos.",
  ),
  regimeMinSeparationAtr: field(
    "Separación mínima de tendencia 1h",
    "Separación EMA20/50 en ATR de 1h necesaria para validar la dirección principal.",
    "ATR",
    "0 a 1",
    "Aumentarlo exige una tendencia más definida.",
  ),
  regimeMinEfficiency: field(
    "Eficiencia mínima de tendencia 1h",
    "Eficiencia direccional 1h necesaria para validar tendencia. 4h neutral reduce calidad y no bloquea.",
    "coeficiente",
    "0 a 1",
    "Aumentarlo exige movimientos menos erráticos.",
  ),
  regimeMinTimeframeEfficiency: field(
    "Eficiencia mínima principal 1h",
    "Piso de eficiencia 1h para Pullback y Breakout junto con la eficiencia mínima de régimen. 4h aporta contexto y sólo veta oposición fuerte.",
    "coeficiente", "0,10 a 1", "Aumentarlo exige más dirección en el timeframe principal 1h.",
  ),
  dynamicScoreEnabled: field(
    "Evaluación adaptativa",
    "Calcula calidad contextual de setup, estructura, momentum, volumen y volatilidad. Desactivado usa referencias neutras; no omite triggers ni Risk.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo permite la evaluación contextual existente.",
  ),
  useRelativeAtr: field(
    "Volatilidad relativa",
    "Selecciona ATR relativo o absoluto para el contexto de volatilidad y Score. Puede cambiar la clasificación HIGH_VOL; sus umbrales se conservan.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo utiliza la comparación contextual de volatilidad.",
  ),
  learningConfidenceAware: field(
    "Aprendizaje con confianza estadística",
    "Exige evidencia suficiente antes de aplicar los ajustes del aprendizaje.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo mantiene los controles de confianza de la lógica productiva.",
  ),
};
// Explicit metadata; input bounds remain supplied by /api/config.
const strategyMetadata = {
  minPriorImpulseAtr: ["Impulso previo mínimo", "Recorrido direccional previo observado en cierres 5m; no se sustituye por un Score alto.", "number", "ATR5m"],
  continuationGraceMinutes: ["Extensión excepcional con continuidad", "Minutos adicionales tras la permanencia objetivo, sólo con al menos 1R actual, BE confirmado y continuidad 5m fresca. Después rige el límite absoluto.", "number", "min"],
  enabled: ["Estrategia habilitada", "Permite nuevas oportunidades; no altera la gestión de posiciones abiertas.", "boolean", "activado / desactivado"],
  minScore: ["Score mínimo de la estrategia", "Calidad mínima revalidada antes de ejecutar. No sustituye el trigger estructural, economics ni Risk.", "number", "puntos / 100"],
  recoveryFreshnessMinutes: ["Vigencia máxima de recuperación", "Edad máxima del recovery real del pullback, también durante la espera de micro continuación. Al vencer exige una tesis nueva.", "number", "min"],
  pullbackAtr: ["Distancia máxima del retroceso", "Máxima separación del cierre 15m respecto de EMA20, normalizada por ATR15m. No mide profundidad de una corrección histórica.", "number", "ATR15m"],
  recoveryRsiLong: ["RSI mínimo LONG", "Umbral obligatorio de RSI 5m para la recuperación LONG.", "number", "RSI"],
  recoveryRsiShort: ["RSI máximo SHORT", "Umbral obligatorio de RSI 5m para la recuperación SHORT.", "number", "RSI"],
  minVolumeRatio: ["Volumen relativo mínimo", "Piso obligatorio de volumen 5m observado respecto del promedio de las veinte velas anteriores, sin extrapolar volumen intrabar.", "number", "veces"],
  minParticipationRatio: ["Participación mínima", "Piso obligatorio del volume pace respecto del volumen medio 5m; usa la última vela cerrada si la actual aún no es fiable.", "number", "veces"],
  minVolumePaceElapsedSeconds: ["Observación mínima del volumen", "Tiempo de la vela 5m necesario para usar su volume pace; antes se utiliza evidencia de la última vela cerrada.", "number", "s"],
  requireStructuralSwing: ["Estructura favorable como calidad", "Campo legacy conservado por compatibilidad. La estructura favorable puntúa calidad; sólo la estructura exclusivamente contraria bloquea.", "boolean", "activado / desactivado"],
  requireLocalMomentumAlignment: ["Pendiente EMA20 15m como calidad", "Campo legacy conservado por compatibilidad. Slope 15m débil penaliza Score; sólo pendiente claramente contraria bloquea. La pendiente 5m sólo es telemetría.", "boolean", "activado / desactivado"],
  requireUnambiguousStructure: ["Estructura HL/LH como calidad", "Campo legacy conservado por compatibilidad. HL/LH exclusivo favorable suma calidad. Ambos o ninguno permiten continuar con menor Score; el exclusivo contrario bloquea.", "boolean", "activado / desactivado"],
  allowEma50StructureFallback: ["Compatibilidad estructural EMA50", "Campo legacy conservado por compatibilidad; EMA50 ya no funciona como gate alternativo obligatorio.", "boolean", "activado / desactivado"],
  minPullbackDepthAtr: ["Profundidad mínima del retroceso", "Corrección mínima observada antes del recovery, normalizada por ATR15m.", "number", "ATR15m"],
  minPullbackDurationSeconds: ["Duración mínima del retroceso", "Valor vigente 0: sin espera artificial. La corrección observada y la recuperación 1m cerrada siguen siendo obligatorias.", "number", "s"],
  confirmationMode: ["Fuente de evaluación de señal", "Selecciona evaluación continua o vela 5m cerrada para el setup. La opción estructural también usa evaluación continua. La confirmación 1m canónica sigue siendo obligatoria.", "enum", "opción"],
  confirmationSeconds: ["Confirmación temporal legacy", "Campo legacy sin espera adicional. Una estructura CLOSED 1m válida y el trigger actual confirman; el tiempo por sí solo nunca autoriza la entrada.", "number", "s"],
  maxCompression: ["Compresión máxima del rango", "Media de amplitudes de las últimas cinco velas del rango previo de veinte velas 15m, dividida por la media de sus primeras quince.", "number", "coeficiente"],
  minExtensionAtr: ["Extensión mínima de ruptura", "Distancia mínima más allá del nivel roto en ATR5m. También delimita la zona de retest; se revalida antes de entrar.", "number", "ATR5m"],
  maxExtensionAtr: ["Extensión máxima de ruptura", "Máxima distancia del precio 5m desde el borde original del rango 15m, en ATR5m. No exige un retest adicional.", "number", "ATR5m"],
  viabilityCloseLocation: ["Cierre mínimo viable de ruptura", "Piso obligatorio de ubicación favorable en la vela 5m: hacia el máximo en LONG y hacia el mínimo en SHORT.", "number", "coeficiente"],
  minCloseLocation: ["Referencia de ubicación de cierre", "Referencia de calidad para Score de la ubicación favorable en la vela 5m; no sustituye el piso de viabilidad.", "number", "coeficiente"],
  minBodyToRange: ["Referencia de cuerpo de vela", "Referencia para Score: cuerpo absoluto dividido por amplitud de vela 5m. No añade un gate de cuerpo en acceptance 1m.", "number", "coeficiente"],
  minAtrExpansionRatio: ["Referencia de expansión ATR", "ATR5m respecto de su media reciente. Referencia de calidad para Score; la ruptura se confirma con precio y cierre observados.", "number", "veces"],
  oversold: ["RSI de sobreventa", "Un cruce nuevo del RSI 5m hacia esta zona arma LONG en RANGE después del reset. La recuperación RSI confirma la señal.", "number", "RSI"],
  overbought: ["RSI de sobrecompra", "Un cruce nuevo del RSI 5m hacia esta zona arma SHORT en RANGE después del reset. La caída desde su máximo confirma la señal.", "number", "RSI"],
  dynamicEnabled: ["Recuperación RSI dinámica", "Selecciona el trail mínimo, intermedio o máximo según la profundidad del extremo observado. Es la confirmación RSI original.", "boolean", "activado / desactivado"],
  fixedTrail: ["Recuperación RSI fija", "Puntos que debe recuperar el RSI cuando la recuperación dinámica está desactivada.", "number", "puntos RSI"],
  shortMediumThreshold: ["Umbral RSI intermedio SHORT", "Máximo RSI desde el cual se exige el trail intermedio SHORT.", "number", "RSI"],
  shortExtremeThreshold: ["Umbral RSI extremo SHORT", "Máximo RSI desde el cual se exige el trail máximo SHORT.", "number", "RSI"],
  longMediumThreshold: ["Umbral RSI intermedio LONG", "Mínimo RSI desde el cual se exige el trail intermedio LONG.", "number", "RSI"],
  longExtremeThreshold: ["Umbral RSI extremo LONG", "Mínimo RSI desde el cual se exige el trail máximo LONG.", "number", "RSI"],
  trailMin: ["Recuperación RSI mínima", "Puntos de recuperación obligatorios desde un extremo normal.", "number", "puntos RSI"],
  trailMed: ["Recuperación RSI intermedia", "Puntos de recuperación obligatorios desde un extremo intermedio.", "number", "puntos RSI"],
  trailMax: ["Recuperación RSI máxima", "Puntos de recuperación obligatorios desde un extremo profundo.", "number", "puntos RSI"],
  extremeValidityMinutes: ["Vigencia del extremo RSI", "Edad máxima desde el cruce original. Un extremo más profundo actualiza el máximo o mínimo, sin renovar este reloj.", "number", "min"],
  cooldownMinutes: ["Espera RSI legacy", "Fallback legacy del estado RSI de cualquier estrategia. Comparte el cooldown del símbolo: protegido máximo 10 min; STOP_LOSS espera global, 20 min de fábrica.", "number", "min"],
  maxRangePositionLong: ["Posición máxima en rango LONG", "Máxima fracción (precio − mínimo) / amplitud para LONG. Se revalida antes del fill contra el rango congelado del extremo.", "number", "fracción del rango"],
  minRangePositionShort: ["Posición mínima en rango SHORT", "Mínima fracción (precio − mínimo) / amplitud para SHORT. Se revalida antes del fill contra el rango congelado del extremo.", "number", "fracción del rango"],
  stopAtrBuffer: ["Buffer estructural del Stop Loss", "Buffer ATR15m detrás del swing en Pullback/MR o del nivel roto en Breakout. Conserva la fórmula y el piso de distancia propios de cada estrategia.", "number", "ATR15m"],
  targetR: ["TP final del remanente", "Objetivo respecto del riesgo geométrico inicial del fill. Cierra la cantidad restante después del TP parcial, sujeto a cuantización y ejecución.", "number", "R"],
  exitMode: ["Gestión de salida", "Objetivo fijo o target protector distante para PARTIAL_RUNNER. No cambia los niveles de parcial, BE o trailing.", "enum", "opción"],
  safetyTargetR: ["Objetivo de seguridad", "Target protector usado sólo en PARTIAL_RUNNER de TP/BO; no está activo con objetivo fijo.", "number", "R"],
  partialAtR: ["TP parcial", "Movimiento favorable respecto del riesgo geométrico inicial que habilita el cierre parcial. No garantiza el precio del fill.", "number", "R"],
  partialFraction: ["Porción del TP parcial", "Porcentaje de la cantidad inicial que se cierra al alcanzar el parcial, sujeto a lotes y cuantización Binance.", "number", "%"],
  breakEvenAtR: ["Nivel de break-even", "Referencia en R inicial para proteger la entrada; requiere además el parcial confirmado y contempla costos de salida.", "number", "R"],
  breakEvenAfterPartial: ["Break-even después del parcial confirmado", "Una reducción parcial confirmada habilita evaluar BE. Un intento pendiente o rechazado conserva el Stop anterior; no implica que BE ya esté aplicado.", "boolean", "activado / desactivado"],
  trailingMode: ["Tipo de Stop dinámico", "SWING usa estructura 15m con buffer canónico; ATR usa el múltiplo configurado; R_BASED bloquea ganancias por escalones de R.", "enum", "opción"],
  trailingAtR: ["Activación del trailing", "Desactivado en el contrato actual (0R). El remanente conserva SL y la protección break-even posterior al parcial confirmado.", "number", "R"],
  trailingAtr: ["Distancia del Stop dinámico ATR", "Múltiplo ATR15m en gestión ATR; Pullback utiliza swing 15m. El stop sólo mejora.", "number", "ATR15m"],
  timeStopHours: ["Plazo de evaluación temporal", "Pasado este tiempo se cierra sólo si el R actual de precio es menor que 0,25; no es una duración máxima absoluta.", "number", "h"],
  maxHoldingHours: ["Permanencia máxima", "Pasado este plazo se solicita el cierre por el mecanismo habitual, incluso con beneficio. Cero desactiva este límite; depende de mercado fresco y ejecución confirmada.", "number", "h"],
};
Object.assign(strategyMetadata,{
  minLocalPullbackAtr:["Profundidad local mínima","Corrección observada después del impulso, normalizada con ATR5m; no equivale a ATR15m.","number","ATR5m"],
  localStopBufferAtr:["Buffer de invalidación local","Se añade detrás del extremo real; el stop no se acerca para rescatar economics.","number","ATR5m"],
  minLocalStopAtr:["Stop mínimo frente al ruido","Rechaza invalidaciones demasiado próximas; no mueve el stop.","number","ATR5m"],
  maxLocalStopAtr:["Distancia local máxima del stop","Rechaza stops incompatibles con el horizonte corto.","number","ATR5m"],
  maxTargetAtr5m:["Recorrido máximo del target","Límite de recorrido observado/ATR5m; no predice duración ni rentabilidad.","number","ATR5m"],
  microMinBodyRatio:["Cuerpo mínimo 1m","Cuerpo/rango CLOSED; MR admite rechazo con mecha y cuerpo desde 0,20.","number","ratio"],
  microMinCloseLocation:["Ubicación del cierre 1m","Fracción favorable del rango de la vela cerrada.","number","ratio"],
  microMinRangeAtr:["Referencia de rango 1m","Rango relativo a ATR5m usado para calidad del Score; no es un veto adicional.","number","ATR5m"],
  microMaxRangeAtr:["Rango máximo 1m","Veta certificados demasiado expandidos.","number","ATR5m"],
  microMinVolumeRatio:["Referencia de participación 1m","Volumen relativo usado en Score. La participación mínima operativa se comprueba en el setup 5m.","number","ratio"],
  microMaxAgeSeconds:["Vigencia máxima del certificado","Edad del cierre y de su recepción; siempre exige cruce posterior actual.","number","s"],
  timeStopMinutes:["Estancamiento","Solicita cierre si el R actual es inferior a 0,25 después de este plazo.","number","min"],
  maxHoldingMinutes:["Permanencia máxima","180 minutos desde el fill inicial, sin extensiones ni reinicio por parciales o restart. El cierre requiere backend, precio fresco y conciliación.","number","min"],
  continuationReviewMinutes:["Revisión sin continuación","Cierre si sigue en pérdida y nunca llegó al MFE mínimo observado.","number","min"],
  continuationMinMfeR:["Progreso mínimo observado","MFE requerido para superar la revisión temprana.","number","R"],
  trailingTimeframe:["Temporalidad del trailing","Referencia local fresca 5m; si falta, conserva el stop confirmado.","enum","timeframe"],
});
const managementKeys = new Set(["stopAtrBuffer", "targetR", "partialAtR", "partialFraction", "breakEvenAtR", "breakEvenAfterPartial", "trailingMode", "trailingAtR", "trailingAtr", "timeStopHours", "maxHoldingHours", "exitMode", "safetyTargetR","localStopBufferAtr","minLocalStopAtr","maxLocalStopAtr","maxTargetAtr5m","timeStopMinutes","maxHoldingMinutes","continuationReviewMinutes","continuationGraceMinutes","continuationMinMfeR","trailingTimeframe"]);
export const strategySections = [
  ["Entrada y setup", key => !managementKeys.has(key) && !key.startsWith("confirmation") && !key.startsWith("micro")],
  ["Confirmación", key => key.startsWith("confirmation") || key.startsWith("micro")],
  ["Stop y target", key => ["stopAtrBuffer", "targetR", "exitMode", "safetyTargetR","localStopBufferAtr","minLocalStopAtr","maxLocalStopAtr","maxTargetAtr5m"].includes(key)],
  ["Gestión de posición", key => managementKeys.has(key) && !["stopAtrBuffer", "targetR", "exitMode", "safetyTargetR","localStopBufferAtr","minLocalStopAtr","maxLocalStopAtr","maxTargetAtr5m"].includes(key)],
];
export const strategyFlowHelp = {
  TREND_PULLBACK: "Tendencia EMA20/50 y pendientes 1h/4h alineadas, cercanía a EMA20 15m, estructura compatible y recuperación EMA/ROC/RSI con volumen 5m. Sin certificado 1m adicional.",
  BREAKOUT: "Ruptura del rango previo 15m a favor de la tendencia, con compresión, volumen, expansión ATR y extensión limitada. Sin secuencia adicional de aceptación o retest.",
  MEAN_REVERSION: "RANGE habilita RSI14 5m: salida y nueva entrada en 25/75, extremo observado y recuperación dinámica de 5/8/10 puntos. Stop estructural 15m y gestión común de parcial y TP.",
};
// These fields are present in policy but equality-validated by the backend's
// current operational contract. Display their real values without offering edits.
export const fixedStrategyFields = new Set(['targetR','partialAtR','partialFraction','breakEvenAtR','breakEvenAfterPartial','trailingAtR','maxHoldingMinutes','strictHoldingLimit']);
export const strategyStopCriteria = {
  TREND_PULLBACK: {value:'Swing 15m con buffer y piso de 1 ATR15m',description:'LONG: mínimo reciente 15m menos buffer; SHORT: máximo reciente más buffer. El stop queda al menos a 1 ATR15m de la entrada.'},
  MEAN_REVERSION: {value:'Extremo reciente 15m con buffer y piso de 1 ATR15m',description:'LONG: mínimo reciente 15m menos buffer; SHORT: máximo reciente más buffer. El stop queda al menos a 1 ATR15m de la entrada.'},
  BREAKOUT: {value:'Nivel roto del rango 15m con buffer',description:'LONG: nivel de ruptura menos buffer ATR15m; SHORT: nivel de ruptura más buffer. No utiliza automáticamente el extremo opuesto del rango.'},
};
const managementOrder = ['stopAtrBuffer','targetR','partialAtR','partialFraction','breakEvenAfterPartial','breakEvenAtR','trailingAtR','maxHoldingMinutes'];
export function strategyEntries(name, policy, include = () => true) {
  return Object.entries(policy)
    .filter(([key])=>(!["strictHoldingLimit","timeStopHours","maxHoldingHours","minPullbackDepthAtr","pullbackAtr","viabilityCloseLocation","minBodyToRange","minCloseLocation","recoveryRsiLong","recoveryRsiShort","confirmationMode","exitMode","safetyTargetR","trailingMode","trailingTimeframe"].includes(key)&&!(policy.partialAtR===0&&['partialFraction','breakEvenAfterPartial'].includes(key))&&!(policy.trailingAtR===0&&key==='trailingAtr')))
    .filter(([key]) => !["requireStructuralSwing", "requireLocalMomentumAlignment", "requireUnambiguousStructure", "allowEma50StructureFallback", "confirmationSeconds", "cooldownMinutes", "weakTrendAllowed"].includes(key) && include(key))
    .sort(([ka, a], [kb, b]) => ka === "enabled" ? -1 : kb === "enabled" ? 1 :
      managementOrder.includes(ka)&&managementOrder.includes(kb) ? managementOrder.indexOf(ka)-managementOrder.indexOf(kb) : Number(typeof b === "boolean") - Number(typeof a === "boolean"));
}
export function strategyField(key, value, name) {
  const definition = strategyMetadata[key];
  if (!definition) return {label: `Parámetro no reconocido (${key})`, description: "Campo inesperado sin metadata verificada. No se puede editar desde esta pantalla.", unit: "—", type: typeof value, explicit: false, readOnly: true};
  const [label, description, type, baseUnit] = definition, unit=key==='trailingAtr'?'ATR15m':baseUnit;
  return {...field(label, description+(name==='MEAN_REVERSION'&&key==='targetR'?' En MR, una referencia estructural significativa conocida puede limitar el TP efectivo; economics evalúa ese precio, sin mover el stop.':'')+(fixedStrategyFields.has(key)?' Sólo lectura: valor fijado por el contrato operativo; Guardar cambios no lo modifica.':''), unit, "", "", key === "partialFraction" ? 100 : 1), type,
    readOnly: fixedStrategyFields.has(key) || ["requireStructuralSwing", "requireLocalMomentumAlignment", "requireUnambiguousStructure", "allowEma50StructureFallback", "confirmationSeconds", "cooldownMinutes"].includes(key)};
}
export const rootSections = {
  risk: ["maxRiskPerTradePct", "maxTotalOpenRiskPct", "maxOpenPositions", "maxLeverage"],
  riskAdvanced: ["maxDailyLossPct", "maxWeeklyLossPct", "maxDrawdownPct", "maxDirectionalRiskPct", "maxStrategyRiskPct", "maxCorrelatedRiskPct", "maxSymbolRiskPct", "minimumEffectiveRiskFraction", "correlationThreshold", "liquidationSafetyMultiple"],
  scanner: ["topN", "watchN", "minQuoteVolume", "maxSpreadPct", "maxFundingAbs", "scanMinutes", "watchMinResidenceMinutes", "symbolCooldownMinutes", "opportunityTtlMinutes"],
  learning: ["minScore", "minimumSampleSize", "learningWindowTrades", "learningHalfLifeDays", "dynamicScoreEnabled", "useRelativeAtr", "learningConfidenceAware"],
  paper: ["paperFeePct", "paperSlippagePct", "paperAdaptiveSlippageMaxPct"],
  live: ["liveFeeEstimatePct"],
};
export const generalFields = {
  reinvestmentMode: {label: "Reinversión de beneficios", description: "Determina si los beneficios netos realizados amplían el capital operativo autorizado.", type: "enum", unit: "opción", explicit: true},
  riskProfile: {label: "Perfil de riesgo", description: "Aplica límites a nuevas entradas y exposición, conservando la policy de las posiciones existentes.", type: "enum", unit: "perfil", explicit: true},
  whitelist: {label: "Contratos permitidos", description: "Vacío permite todos los contratos que cumplan los filtros.", type: "list", unit: "símbolos separados por coma", explicit: true},
  blacklist: {label: "Contratos excluidos", description: "Contratos que nunca deben admitirse.", type: "list", unit: "símbolos separados por coma", explicit: true},
  settlementAsset: {label: "Moneda de liquidación", description: "Moneda del capital y resultados de Futuros. Cambiarla requiere no tener posiciones propias abiertas.", type: "enum", unit: "moneda", explicit: true},
};
export function policyPatch(draft, current) {
  const paths = ["allocatedCapital", "reinvestmentMode", "riskProfile", "whitelist", "blacklist", ...Object.values(rootSections).flat(), "strategyPolicies","marginReservePct","positionMarginTargetPct"];
  return Object.fromEntries(paths.filter(key => JSON.stringify(draft[key]) !== JSON.stringify(current[key])).map(key => [key, draft[key]]));
}
