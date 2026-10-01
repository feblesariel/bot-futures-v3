import React from 'react';
import {Card} from './ui';

const strategies = [
  ['MEAN_REVERSION', 'Reversión a la media', 'Mercados laterales clasificados como rango.'],
  ['TREND_PULLBACK', 'Retroceso en tendencia', 'Tendencia clara en 1h/4h.'],
  ['BREAKOUT', 'Ruptura / momentum', 'Compresión seguida de una ruptura relevante.'],
];

// Presentation metadata only. Values and defaults remain owned by policy.
const fields = {
  overbought: ['Sobrecompra', 'Entrada a zona para candidato SHORT.'],
  oversold: ['Sobreventa', 'Entrada a zona para candidato LONG.'],
  shortMediumThreshold: ['Umbral SHORT medio', 'Desde este RSI se exige el trail medio.'],
  shortExtremeThreshold: ['Umbral SHORT extremo', 'Desde este RSI se exige el trail extremo.'],
  longMediumThreshold: ['Umbral LONG medio', 'Debajo de este RSI se exige el trail medio.'],
  longExtremeThreshold: ['Umbral LONG extremo', 'Debajo de este RSI se exige el trail extremo.'],
  trailMin: ['Trail normal', 'Retroceso requerido en un extremo normal.'],
  trailMed: ['Trail medio', 'Retroceso requerido al superar el umbral medio.'],
  trailMax: ['Trail extremo', 'Retroceso requerido al superar el umbral extremo.'],
  fixedTrail: ['Fixed Trail', 'Retroceso requerido cuando Dynamic RSI está desactivado.'],
  extremeValidityMinutes: ['Validez del extremo (min)', 'Plazo del candidato antes de exigir salida y reentrada de zona.'],
  cooldownMinutes: ['Cooldown tras cierre (min)', 'Espera después del cierre; los datos de mercado continúan activos.'],
  pullbackAtr: ['Cercanía del pullback (ATR)', 'Distancia máxima a EMA20 de 15m. V3 Pro exige además corrección previa.'],
  minPullbackDepthAtr: ['Profundidad mínima (ATR)', '', .35],
  minPullbackDurationSeconds: ['Duración mínima del pullback (s)', '', 30],
  recoveryRsiLong: ['RSI recovery LONG', 'Momentum mínimo de 5m para recuperar dirección alcista.'],
  recoveryRsiShort: ['RSI recovery SHORT', 'Momentum máximo de 5m para recuperar dirección bajista.'],
  confirmationSeconds: ['Persistencia (segundos)', 'Ventana de confirmación intrabar.', 15],
  minVolumeRatio: ['Volumen mínimo (ratio)', 'Actividad observada respecto del promedio reciente.'],
  minVolumePaceElapsedSeconds: ['Volumen fiable desde (segundos)', 'Tiempo mínimo para usar el ritmo de una vela abierta.', 60],
  maxCompression: ['Compresión máxima', 'Relación de rango reciente para exigir compresión previa.'],
  minAtrExpansionRatio: ['Expansión ATR temporal mínima', '', 1.05],
  minBodyToRange: ['Cuerpo / rango mínimo', '', .5],
  minCloseLocation: ['Cierre direccional mínimo (0–1)', '', .7],
  maxExtensionAtr: ['Extensión máxima (ATR)', 'Evita perseguir una ruptura demasiado alejada.'],
  stopAtrBuffer: ['Buffer de stop (ATR)', 'Margen detrás de la estructura que invalida el setup.'],
  targetR: ['Objetivo (R)', 'Distancia del objetivo en múltiplos del riesgo inicial.'],
  safetyTargetR: ['Target de seguridad (R)', 'Límite distante para el runner.', 8],
  partialAtR: ['Salida parcial en R', 'Nivel que activa el parcial.'],
  partialFraction: ['Fracción parcial', 'Parte de la cantidad a cerrar. Ejemplo: 0,5.'],
  breakEvenAtR: ['Break-even en R', 'Mueve el stop a entrada más el buffer de costos.'],
  trailingAtR: ['Trailing desde R', 'Nivel que activa el seguimiento del stop.'],
  trailingAtr: ['Distancia trailing (ATR)', 'Multiplicador de ATR para el stop móvil.'],
  timeStopHours: ['Time stop (h)', 'Cierra si no desarrolla al menos 0,25R dentro de este plazo.'],
};

function Group({title, children}) {
  return <fieldset className="strategy-group"><legend>{title}</legend><div className="strategy-grid form-grid">{children}</div></fieldset>;
}
function Toggle({label, help, checked, change}) {
  return <label className="switch strategy-toggle"><input type="checkbox" checked={checked} onChange={e=>change(e.target.checked)}/><span>{label}{help&&<small>{help}</small>}</span></label>;
}

export default function StrategySettings({policy, setPolicy}) {
  const alpha = policy.strategyEngineVersion === '3.1';
  const update = (name, key, value) => setPolicy(old=>({...old,strategyPolicies:{...old.strategyPolicies,[name]:{...old.strategyPolicies?.[name],[key]:value}}}));
  return <Card title="Estrategias" className="strategy-settings">
    {strategies.map(([name,title,description])=>{
      const value = policy.strategyPolicies?.[name] || {};
      const numbers = keys => keys.map(key=>{
        const [label,help,fallback] = fields[key];
        return <label className="strategy-field" key={key}><span className="strategy-field-title">{label}</span><input type="number" step="any" value={value[key]??fallback??''} onChange={e=>update(name,key,Number(e.target.value))}/>{help&&<small>{help}</small>}</label>;
      });
      const confirmation = alpha&&<>
        <label className="strategy-field"><span className="strategy-field-title">Confirmación</span><select value={value.confirmationMode||'PERSISTENCE'} onChange={e=>update(name,'confirmationMode',e.target.value)}><option value="PERSISTENCE">Persistencia intrabar</option><option value="CANDLE_CLOSE">Cierre de vela 5m</option>{name==='TREND_PULLBACK'&&<option value="STRUCTURAL">Estructura y persistencia</option>}</select></label>
        {numbers(['confirmationSeconds'])}
      </>;
      return <section className="strategy-option" key={name}>
        <Toggle label={title} help={description} checked={Boolean(value.enabled)} change={checked=>update(name,'enabled',checked)}/>
        <details><summary>Parámetros avanzados</summary><div className="strategy-groups">
          {name==='MEAN_REVERSION'&&<>
            <Group title="RSI / extremos">{numbers(['overbought','oversold','shortMediumThreshold','shortExtremeThreshold','longMediumThreshold','longExtremeThreshold'])}</Group>
            <Group title="Recovery / trail">
              <Toggle label="Dynamic RSI" help="Ajusta el trail según la profundidad del extremo. Desactivado usa Fixed Trail." checked={Boolean(value.dynamicEnabled)} change={checked=>update(name,'dynamicEnabled',checked)}/>
              {numbers(['trailMin','trailMed','trailMax','fixedTrail'])}{confirmation}
            </Group>
            <Group title="Validez / cooldown">{numbers(['extremeValidityMinutes','cooldownMinutes'])}</Group>
          </>}
          {name==='TREND_PULLBACK'&&<>
            <Group title="Pullback">{numbers(['pullbackAtr',...(alpha?['minPullbackDepthAtr','minPullbackDurationSeconds']:[])])}</Group>
            {alpha&&<Group title="Estructura">
              <Toggle label="Exigir Higher Low / Lower High" help="Exige un swing estructural confirmado." checked={value.requireStructuralSwing!==false} change={checked=>update(name,'requireStructuralSwing',checked)}/>
              <Toggle label="Permitir fallback EMA50" help="Usa EMA50 como estructura secundaria sólo si no se exige swing." checked={value.allowEma50StructureFallback===true} change={checked=>update(name,'allowEma50StructureFallback',checked)}/>
            </Group>}
            <Group title="Recovery / confirmation">{numbers(['recoveryRsiLong','recoveryRsiShort'])}{confirmation}</Group>
          </>}
          {name==='BREAKOUT'&&<>
            <Group title="Rango / compression">{numbers(['maxCompression',...(alpha?['minAtrExpansionRatio']:[])])}</Group>
            {alpha&&<Group title="Calidad de vela">{numbers(['minBodyToRange','minCloseLocation'])}</Group>}
            <Group title="Extensión / confirmation">{numbers(['maxExtensionAtr'])}{confirmation}</Group>
          </>}
          {alpha||name!=='MEAN_REVERSION'?<Group title="Volumen">{numbers([...(name!=='MEAN_REVERSION'?['minVolumeRatio']:[]),...(alpha?['minVolumePaceElapsedSeconds']:[])])}</Group>:null}
          <Group title="Salidas">
            {alpha&&name!=='MEAN_REVERSION'&&<>
              <label className="strategy-field"><span className="strategy-field-title">Salida final</span><select value={value.exitMode||'HARD_TARGET'} onChange={e=>update(name,'exitMode',e.target.value)}><option value="HARD_TARGET">Target tradicional</option><option value="PARTIAL_RUNNER">Parcial + runner</option></select><small>Runner: Stop obligatorio y protección tras parcial antes del trailing.</small></label>
              {value.exitMode==='PARTIAL_RUNNER'&&numbers(['safetyTargetR'])}
            </>}
            {numbers([...(name!=='MEAN_REVERSION'?['stopAtrBuffer']:[]),'targetR','partialAtR','partialFraction','breakEvenAtR','trailingAtR'])}
            <label className="strategy-field"><span className="strategy-field-title">Tipo de trailing</span><select value={value.trailingMode||'ATR'} onChange={e=>update(name,'trailingMode',e.target.value)}><option value="ATR">ATR</option><option value="SWING">Estructura / swing</option><option value="R_BASED">Escalones por R</option></select><small>ATR sigue volatilidad; swing sigue estructura; por R asegura múltiplos progresivos.</small></label>
            {numbers([...(value.trailingMode!=='R_BASED'?['trailingAtr']:[]),'timeStopHours'])}
          </Group>
        </div></details>
      </section>;
    })}
  </Card>;
}
