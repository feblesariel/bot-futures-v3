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
  activeScope: {...field('Alcance del seguimiento activo','Selección por ranking entre los candidatos elegibles, hasta el límite configurado y máximo 50.','opción','','Las posiciones abiertas conservan sus datos y protección.'),type:'enum',options:['ALL_ELIGIBLE','TOP_N']},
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
    "Candidatos analizados",
    "Máximo de elegibles explorados por escaneo, sin conexiones permanentes para los candidatos.",
    "contratos",
    "1 a 2.000",
    "Más mercados amplían la búsqueda y el costo de consultas; menos la acotan.",
  ),
  watchN: field(
    "Contratos en seguimiento",
    "Cantidad de contratos observados de forma continua después del ranking.",
    "contratos",
    "1 a 50",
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
    "Fracción del riesgo solicitado que debe sobrevivir al portafolio, profundidad y costos: 15% experimental de fábrica, común a PAPER y LIVE. No obliga a consumir el techo por operación.",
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
const strategyMetadata={
  enabled:["Estrategia habilitada","Habilita nuevas señales; las posiciones abiertas conservan su gestión congelada.","boolean","activado / desactivado"],
  minScore:["Score mínimo","Puntuación mínima exigida para admitir nuevas entradas de esta estrategia.","number","puntos / 100"],
  pullbackAtr:["Proximidad a EMA20 15m","Distancia máxima del cierre de 15m a EMA20, expresada en ATR de 15m.","number","ATR15m"],
  recoveryRsiLong:["RSI mínimo LONG","RSI exigido por la confirmación clásica LONG; la prueba local causal equivalente está disponible en ambos modos.","number","RSI"],
  recoveryRsiShort:["RSI máximo SHORT","RSI exigido por la confirmación clásica SHORT; la prueba local causal equivalente está disponible en ambos modos.","number","RSI"],
  minVolumeRatio:["Volumen relativo mínimo","","number","veces"],
  maxCompression:["Compresión 15m","Compresión máxima del rango cerrado de 15m antes de admitir una ruptura.","number","coeficiente"],
  maxExtensionAtr:["Extensión desde rango 15m","Distancia máxima del precio al borde roto, expresada en ATR de 5m.","number","ATR5m"],
  stopAtrBuffer:["Buffer del stop estructural","Buffer detrás del anclaje estructural: ATR5m en Pullback y ATR15m en las otras estrategias.","number","ATR15m"],
  partialAtR:["TP parcial","Recorrido desde el fill y stop inicial que activa el cierre parcial.","number","R"],
  partialFraction:["Porcentaje del parcial","Fracción de la cantidad inicial cerrada al confirmar el parcial; respeta los lotes del contrato.","number","%"],
  remainingFraction:["Porcentaje restante","Fracción inicial destinada a la salida final; complementa el parcial hasta el 100%.","number","%"],
  targetR:["Techo inicial del TP","Se aplica a la entrada de detección y stop original; el target queda congelado y el R:R desde fill puede variar.","number","R"],
  breakEvenEnabled:["Break-even habilitado","Permite mejorar el stop después de confirmar el parcial, con costos y redondeo del contrato.","boolean","activado / desactivado"],
  breakEvenAtR:["Activación de BE","Recorrido desde el fill que habilita la protección; requiere el parcial confirmado.","number","R"],
  breakEvenStopR:["Nivel del stop BE","Desde entrada, con el tratamiento actual de costos.","number","R"],
  timeStopEnabled:["Cierre automático por tiempo","Se aplica a nuevas posiciones; cada posición conserva su configuración.","boolean","activado / desactivado"],
  maxHoldingMinutes:["Tiempo máximo de posición","Duración máxima desde el fill inicial; parciales y reinicios no reinician este reloj.","number","min"],
  overbought:["RSI sobrecompra","Umbral de entrada a sobrecompra para armar un nuevo candidato RSI SHORT.","number","RSI"],
  oversold:["RSI sobreventa","Umbral de entrada a sobreventa para armar un nuevo candidato RSI LONG.","number","RSI"],
  dynamicEnabled:["Trail RSI dinámico","Selecciona el trail según la profundidad del extremo. No cambia sobrecompra/sobreventa.","boolean","activado / desactivado"],
  fixedTrail:["Trail RSI fijo","Recuperación en puntos RSI requerida cuando el trail dinámico está desactivado.","number","puntos RSI"],
  shortMediumThreshold:["Umbral intermedio SHORT","Nivel del extremo RSI SHORT que selecciona el trail intermedio.","number","RSI"],
  shortExtremeThreshold:["Umbral extremo SHORT","Nivel del extremo RSI SHORT que selecciona el trail máximo.","number","RSI"],
  longMediumThreshold:["Umbral intermedio LONG","Nivel del extremo RSI LONG que selecciona el trail intermedio.","number","RSI"],
  longExtremeThreshold:["Umbral extremo LONG","Nivel del extremo RSI LONG que selecciona el trail máximo.","number","RSI"],
  trailMin:["Trail mínimo","Recuperación RSI exigida en el nivel normal de profundidad del extremo.","number","puntos RSI"],
  trailMed:["Trail intermedio","Recuperación RSI exigida en el nivel intermedio de profundidad del extremo.","number","puntos RSI"],
  trailMax:["Trail máximo","Recuperación RSI exigida desde el extremo más profundo; no exige regresar al umbral de armado.","number","puntos RSI"],
  extremeValidityMinutes:["Vigencia del extremo RSI","Vigencia del candidato RSI desde su armado; un vencimiento requiere un cruce nuevo.","number","min"],
  cooldownMinutes:["Cooldown RSI","Espera RSI tras cerrar la posición; también se conserva el cooldown del símbolo de cualquier estrategia.","number","min"]
};
const managementKeys=new Set(['partialAtR','partialFraction','remainingFraction','targetR','breakEvenEnabled','breakEvenAtR','breakEvenStopR','timeStopEnabled','maxHoldingMinutes']);
export const strategySections=[['Entrada y setup',k=>!managementKeys.has(k)],['Objetivos y gestión de posición',k=>managementKeys.has(k)]];
export const strategyFlowHelp={TREND_PULLBACK:'Tendencia 1h/4h y estructura 15m coherentes, corrección significativa observada y recuperación 5m vigente.',MEAN_REVERSION:'RANGE 1h/4h, rango cerrado 15m y recuperación RSI 5m con reset y cruce nuevo.',BREAKOUT:'Rango de 20 cierres 15m, compresión y ruptura 5m con expansión ATR respecto de su propio historial.'};
export const fixedStrategyFields=new Set(['breakEvenAfterPartial','trailingAtR','strictHoldingLimit']);
export const strategyStopCriteria={TREND_PULLBACK:{value:'Extremo del retroceso y ATR5m',description:'Invalidación del retroceso observado con buffer de ruido ATR5m.'},MEAN_REVERSION:{value:'Borde del rango 15m y ATR15m',description:'Stop detrás del límite del rango cerrado, con buffer ATR15m.'},BREAKOUT:{value:'Borde roto 15m y ATR15m',description:'Buffer desde el nivel roto del rango de 20 cierres 15m.'}};
export function strategyEntries(name,policy,include=()=>true){return Object.entries(policy).filter(([key])=>strategyMetadata[key]&&include(key));}
export function strategyField(key,value,name){
 const m=strategyMetadata[key];if(!m)return {label:key,description:'',unit:'',readOnly:true,explicit:false};
 return {...field(m[0],key==='minVolumeRatio'?'Volumen actual normalizado por tiempo transcurrido, con exposición mínima del 20%.':m[1],key==='stopAtrBuffer'&&name==='TREND_PULLBACK'?'ATR5m':m[3],'','',['partialFraction','remainingFraction'].includes(key)?100:1),type:m[2],readOnly:fixedStrategyFields.has(key)};
}
export function strategyValuePatch(policy,key,value){
 const patch={...policy,[key]:value};
 if(key==='partialAtR'&&policy.breakEvenAtR===policy.partialAtR)patch.breakEvenAtR=value;
 if(typeof value==='number'&&['partialFraction','remainingFraction'].includes(key))patch[key==='partialFraction'?'remainingFraction':'partialFraction']=Number((1-value).toFixed(12));
 return patch;
}
export const rootSections = {
  risk: ["maxRiskPerTradePct", "maxTotalOpenRiskPct", "maxOpenPositions", "maxLeverage"],
  riskAdvanced: ["maxDailyLossPct", "maxWeeklyLossPct", "maxDrawdownPct", "maxDirectionalRiskPct", "maxStrategyRiskPct", "maxCorrelatedRiskPct", "maxSymbolRiskPct", "minimumEffectiveRiskFraction", "correlationThreshold", "liquidationSafetyMultiple"],
  scanner: ["activeScope", "topN", "watchN", "minQuoteVolume", "maxSpreadPct", "maxFundingAbs", "scanMinutes", "watchMinResidenceMinutes", "symbolCooldownMinutes", "opportunityTtlMinutes"],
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
  const paths = ["allocatedCapital", "reinvestmentMode", "riskProfile", "whitelist", "blacklist", ...Object.values(rootSections).flat(), "strategyPolicies"];
  return Object.fromEntries(paths.filter(key => JSON.stringify(draft[key]) !== JSON.stringify(current[key])).map(key => [key, draft[key]]));
}
