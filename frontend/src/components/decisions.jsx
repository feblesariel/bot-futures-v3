import React, { useEffect, useRef, useState } from 'react';
import { engineDisplayName } from '../product';
import { api } from '../api';
import { num, date, money, formatDuration, formatConfidence, formatScore, timelineTime } from '../format';
import { decisionState, regimeName, decisionCause, decisionConclusion, primaryTerminal, decisionMilestones, evaluationReasons, evaluationSeconds } from '../decision-presentation';
import { decisionHelp, decisionTabs, decisionTabCounts, decisionsDataset, historyRequest, decisionPageAfterRefresh } from '../decision-help';
import { Card, Badge, Button, EmptyState, LoadingState, ErrorState, Pagination, Modal, MetricCard } from './ui';
import PositionDetail from './position-detail';

const available = value => value == null ? 'No disponible' : formatScore(value);
export function ParameterHelp({ name }) {
  return decisionHelp[name] ? <span className="decision-help" tabIndex="0" aria-label={decisionHelp[name]}><span aria-hidden="true">i</span><span role="tooltip">{decisionHelp[name]}</span></span> : null;
}
function DecisionBadge({ item }) { return <Badge size="sm" tone={item.active ? 'warn' : item.status === 'EXECUTED' ? 'good' : ''}>{decisionState(item)}</Badge>; }
export function EvaluationMetric({ dashboard, open }) {
  return <button type="button" className="metric evaluation-metric" onClick={open} title="Ver las mismas oportunidades en Oportunidades"><span>Oportunidades en evaluación</span><strong>{dashboard.activeDecisions?.total ?? '—'}</strong></button>;
}
export function DecisionPosition({ id, close }) {
  const [position, setPosition] = useState(null), [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.get('/positions/' + id).then(value => { if (active) setPosition(value); }).catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [id]);
  return position ? <PositionDetail position={position} close={close}/> : <Modal title="Posición vinculada" close={close}>{error ? <p role="alert">{error}</p> : <LoadingState/>}</Modal>;
}
export function DecisionsList({ dataset, filter = 'active', open }) {
  if (!dataset.rows.length) return <EmptyState>{filter === 'active' ? 'No hay oportunidades en evaluación.' : 'No hay oportunidades para este filtro.'}</EmptyState>;
  return <div className="decision-list" role="region" aria-label="Oportunidades"><div className="decision-columns" aria-hidden="true">{['Fecha / hora', 'Contrato', 'Dirección', 'Estrategia', 'Estado / etapa', 'Score', 'Resultado'].map(label => <span key={label}>{label}</span>)}</div>{dataset.rows.map(item => <button type="button" className="decision-row" key={item.id} onClick={() => open(item)} aria-label={`Ver oportunidad de ${item.symbol}, ${decisionState(item)}`}>
    <time className="decision-time" dateTime={item.detectedAt} title={date(item.detectedAt)}>{date(item.detectedAt)}</time><b className="decision-symbol" title={item.symbol}>{item.symbol}</b><span className="decision-side"><Badge size="sm" tone={item.direction === 'LONG' ? 'good' : 'danger'}>{item.direction}</Badge></span><span className="decision-strategy">{item.strategyName}</span><span className="decision-stage"><DecisionBadge item={item}/></span><span className="decision-score">{item.score == null ? '—' : formatScore(item.score)}<small className="mobile-only">Score</small></span><span className="decision-result">{item.humanReason}</span>
  </button>)}</div>;
}
const evidenceLabels = { extremeValue: 'RSI al armado', extremeRsi: 'RSI extremo', currentRsi: 'RSI actual', recovery: 'Recovery RSI', requiredTrail: 'Trail requerido', currentRequiredTrail: 'Trail requerido', previousValue: 'Valor anterior', currentValue: 'Valor observado', requiredValue: 'Valor requerido', threshold: 'Umbral', mode: 'Modo', requiredMs: 'Persistencia requerida (ms)', conditionValidSince: 'Condición válida desde (ms)', confirmationAt: 'Confirmación (ms)', score: 'Score', minScore: 'Score mínimo', riskUsd: 'Riesgo autorizado', thresholdMinutes: 'Validez (min)', previousStatus: 'Estado anterior', lastKnownStage: 'Última etapa registrada', direction: 'Dirección', regime: 'Régimen', regimeConfidence: 'Confianza exacta', compression: 'Compresión', atrExpansionRatio: 'Expansión ATR', level: 'Nivel de ruptura', volumePace: 'Volume pace', bodyToRange: 'Cuerpo / rango', closeLocation: 'Ubicación del cierre', depthAtr: 'Profundidad (ATR)', durationMs: 'Duración (ms)', candidateVolumeRatio: 'Volumen candidato', recoveryVolumeRatio: 'Volumen recovery' };
function Evidence({ data = {} }) {
  const entries = Object.entries(data).filter(([key]) => evidenceLabels[key]);
  return <>{entries.length > 0 && <dl className="decision-evidence">{entries.map(([key, value]) => <div key={key}><dt>{evidenceLabels[key]}</dt><dd>{value == null ? 'No disponible' : typeof value === 'object' ? JSON.stringify(value) : typeof value === 'number' ? num(value, 4) : String(value)}</dd></div>)}</dl>}{data.snapshotId && <p className="hint">Snapshot de score: {data.snapshotId}</p>}{data.snapshot && <details><summary>Inputs y pesos exactos del score</summary><pre>{JSON.stringify(data.snapshot, null, 2)}</pre></details>}{data.failures?.map((failure, index) => <div className="decision-failure" key={index}><p>{failure.reason}</p><Evidence data={failure}/><small>Código: {failure.code}</small></div>)}</>;
}
function DecisionChecks({ items }) {
  return <ul className="decision-checklist">{items.map(check => <li key={check.key} data-state={check.state}><span aria-hidden="true">{check.state === 'PASS' ? '✓' : check.state === 'FAIL' ? '✕' : '—'}</span><div><b>{check.label}</b> <ParameterHelp name={check.key}/><small>{check.state === 'PASS' ? 'Cumplió' : check.state === 'FAIL' ? check.reason : 'No evaluado / sin evidencia persistida'}{check.key === 'score' && check.value != null && ` · Último valor ${formatScore(check.value)} / mínimo ${available(check.threshold)}`}</small></div></li>)}</ul>;
}
export function DecisionDetail({ item, close, viewPosition }) {
  const policy = item.policyValues, strategy = policy?.strategy;
  const evaluated = item.checklist.filter(check => check.state !== 'NOT_EVALUATED'), missing = item.checklist.filter(check => check.state === 'NOT_EVALUATED');
  const strategyParameters = {
    MEAN_REVERSION: [['dynamicEnabled', 'Dynamic RSI', 'trail'], ['longMediumThreshold', 'RSI LONG: trail medio', 'rsi'], ['longExtremeThreshold', 'RSI LONG: trail máximo', 'rsi'], ['shortMediumThreshold', 'RSI SHORT: trail medio', 'rsi'], ['shortExtremeThreshold', 'RSI SHORT: trail máximo', 'rsi'], ['extremeValidityMinutes', 'Validez candidato RSI (min)', 'ttl']],
    TREND_PULLBACK: [['pullbackAtr', 'Distancia máxima EMA (ATR)', 'ema'], ['minPullbackDepthAtr', 'Corrección mínima (ATR)', 'structure'], ['minPullbackDurationSeconds', 'Corrección mínima (s)', 'setup'], ['recoveryRsiLong', 'RSI recovery LONG', 'recovery'], ['recoveryRsiShort', 'RSI recovery SHORT', 'recovery'], ['minVolumeRatio', 'Volume pace mínimo', 'volume'], ['requireStructuralSwing', 'Swing estructural requerido', 'structure']],
    BREAKOUT: [['maxCompression', 'Compresión máxima', 'compression'], ['minAtrExpansionRatio', 'Expansión ATR mínima', 'atr'], ['maxExtensionAtr', 'Extensión máxima (ATR)', 'extension'], ['minVolumeRatio', 'Volume pace mínimo', 'volume'], ['minBodyToRange', 'Cuerpo / rango mínimo', 'candle'], ['minCloseLocation', 'Ubicación de cierre mínima', 'candle']],
  }[item.strategy] || [];
  const scoreParts = [['regime', 'Régimen'], ['setup', 'Setup'], ['structure', 'Estructura'], ['momentum', 'Momentum'], ['volume', 'Volumen'], ['volatility', 'Volatilidad'], ['liquidity', 'Liquidez'], ['rewardRisk', 'R:R'], ['spread', 'Spread'], ['funding', 'Funding'], ['correlation', 'Correlación'], ['historicalAdjustment', 'Learning']];
  const reasons = evaluationReasons(item), milestones = decisionMilestones(item), terminal = primaryTerminal(item);
  const duration = evaluationSeconds(item);
  const lowScore = ['REJECTED_LOW_SCORE', 'LOW_SCORE'].includes(item.technical?.code || item.status);
  return <Modal title={item.symbol} close={close} className="decision-detail">
    <header className="decision-identity"><Badge size="sm" tone={item.direction === 'LONG' ? 'good' : 'danger'}>{item.direction}</Badge><span>{item.strategyName}</span>{item.strategyEngineVersion && <Badge size="sm">{engineDisplayName(item.strategyEngineVersion)}</Badge>}<DecisionBadge item={item}/></header>
    <p className="decision-date"><time dateTime={item.detectedAt}>{date(item.detectedAt)}</time></p>
    <p className="decision-conclusion">{decisionConclusion(item)}</p>
    <div className="decision-overview" aria-label="Resumen de la oportunidad">
      {item.regime?.name && <MetricCard label="Régimen" value={regimeName(item.regime.name)} sub={item.regime.confidence == null ? undefined : (item.regime.heuristic ? 'Calidad: ' : 'Confianza: ') + formatConfidence(item.regime.confidence)} help={decisionHelp.regime}/>}
      <div className="decision-score-card"><MetricCard label={<><span>Score</span> <ParameterHelp name="score"/></>} value={item.score == null ? item.active ? 'En evaluación' : 'No evaluado' : formatScore(item.score) + ' / 100'} sub={item.scoreMin == null ? undefined : 'Mínimo requerido: ' + formatScore(item.scoreMin)} help={decisionHelp.score}/>{item.score != null && <progress value={item.score} max="100" aria-label="Score de la oportunidad"/>}</div>
      <MetricCard label="Resultado" value={decisionState(item)}/>
      {duration != null && <MetricCard label="Duración" value={formatDuration(duration)}/>}
    </div>
    {item.score != null && <details className="decision-score-composition"><summary>Ver composición del score</summary><dl className="decision-evidence">{scoreParts.map(([key, label]) => <div key={key}><dt>{label} <ParameterHelp name={key}/></dt><dd>{available(item.scoreBreakdown?.[key])}</dd></div>)}</dl><p className="hint">Contribuciones ponderadas persistidas; no son probabilidades.</p></details>}
    {!item.active && <section className="decision-outcome"><h3>Por qué terminó</h3><strong>{decisionCause(item)}</strong>{lowScore && item.score != null && item.scoreMin != null && <p>{formatScore(item.score)} / {formatScore(item.scoreMin)} requerido</p>}</section>}
    {reasons.length > 0 && <section className="decision-evaluation"><h3>Por qué se evaluó</h3><ul className="entry-reasons">{reasons.map(reason => <li key={reason.key}><span aria-hidden="true">✓</span> {reason.label} <ParameterHelp name={reason.key}/></li>)}</ul></section>}
    {milestones.length > 0 && <section><h3>Hitos de la evaluación</h3><ol className="decision-timeline">{milestones.map((event, index) => <li key={event.key || index}><time dateTime={event.at || undefined} title={date(event.at)}>{timelineTime(event.at)}</time><div className="timeline-event"><h4>{event.title}</h4></div></li>)}</ol></section>}
    <details className="decision-technical"><summary>Información técnica</summary>
      <dl className="decision-evidence"><div><dt>Código del resultado principal</dt><dd>{item.technical?.code || item.status}</dd></div><div><dt>Opportunity ID</dt><dd>{item.id}</dd></div><div><dt>Decision IDs</dt><dd>{item.technical?.decisionIds?.join(', ') || item.decisionId || 'No disponible'}</dd></div><div><dt>Candidate ID</dt><dd>{item.technical?.candidateId || 'No disponible'}</dd></div><div><dt>Motivo persistido</dt><dd>{item.technical?.reasons || 'No disponible'}</dd></div>{item.regime?.confidence != null && <div><dt>Confianza exacta</dt><dd>{String(item.regime.confidence)}</dd></div>}</dl>
      <details><summary>Controles evaluados y evidencia ausente</summary><DecisionChecks items={[...evaluated, ...missing]}/></details>
    <details><summary>Parámetros de esta evaluación</summary><dl className="decision-evidence">{[['Régimen', item.regime?.name, 'regime'], ['Confidence', item.regime?.confidence, 'confidence'], ['Score mínimo', policy?.minScore, 'score'], ['Confirmación', strategy?.confirmationMode, 'confirmation'], ['Persistencia requerida (s)', strategy?.confirmationSeconds, 'confirmation'], ['Validez Opportunity (min)', policy?.opportunityTtlMinutes, 'ttl'], ['RSI sobreventa', strategy?.oversold, 'rsi'], ['RSI sobrecompra', strategy?.overbought, 'rsi'], ['Trail fijo RSI', strategy?.fixedTrail, 'trail'], ['Trail dinámico mínimo', strategy?.trailMin, 'trail'], ['Trail dinámico medio', strategy?.trailMed, 'trail'], ['Trail dinámico máximo', strategy?.trailMax, 'trail'], ['Spread máximo (%)', policy?.maxSpreadPct, 'spread'], ['Funding absoluto máximo', policy?.maxFundingAbs, 'funding'], ['Cooldown (min)', policy?.symbolCooldownMinutes, 'cooldown']].filter(([, value, key]) => !['rsi', 'trail'].includes(key) || item.strategy === 'MEAN_REVERSION').map(([label, value, help]) => <div key={label}><dt>{label} <ParameterHelp name={help}/></dt><dd>{value == null ? 'No disponible' : String(value)}</dd></div>)}</dl></details>
    <details><summary>Riesgo y capital evaluados</summary>{item.allocation ? <><dl className="decision-evidence"><div><dt>Riesgo autorizado <ParameterHelp name="risk"/></dt><dd>{item.allocation.plan?.riskUsd == null ? 'No disponible' : money(item.allocation.plan.riskUsd)}</dd></div><div><dt>Capital <ParameterHelp name="capital"/></dt><dd>{item.allocation.portfolio?.freeCapital == null && item.allocation.state?.freeCapital == null ? 'No disponible' : money(item.allocation.portfolio?.freeCapital ?? item.allocation.state?.freeCapital)}</dd></div></dl>{item.allocation.plan?.detail && <p>{item.allocation.plan.detail}</p>}</> : <p className="hint">No evaluado / sin evidencia persistida.</p>}</details>
    <details><summary>Filtros de la estrategia y límites de la evaluación</summary><dl className="decision-evidence">{strategyParameters.map(([key, label, help]) => <div key={key}><dt>{label} <ParameterHelp name={help}/></dt><dd>{strategy?.[key] == null ? 'No disponible' : typeof strategy[key] === 'boolean' ? strategy[key] ? 'Sí' : 'No' : String(strategy[key])}</dd></div>)}{[['maxOpenPositions', 'Máximo de posiciones', 'maxPositions'], ['maxRiskPerTradePct', 'Riesgo por operación (%)', 'risk'], ['maxTotalOpenRiskPct', 'Riesgo abierto máximo (%)', 'risk'], ['maxDirectionalRiskPct', 'Riesgo por dirección (%)', 'risk'], ['maxStrategyRiskPct', 'Riesgo por estrategia (%)', 'risk'], ['maxCorrelatedRiskPct', 'Riesgo correlacionado (%)', 'correlation'], ['correlationThreshold', 'Umbral de correlación', 'correlation'], ['minimumEffectiveRiskFraction', 'Fracción mínima de riesgo autorizado', 'risk'], ['maxLeverage', 'Leverage máximo', 'capital']].map(([key, label, help]) => <div key={key}><dt>{label} <ParameterHelp name={help}/></dt><dd>{policy?.[key] == null ? 'No disponible' : String(policy[key])}</dd></div>)}</dl></details>
    <details><summary>¿Qué significa?</summary><dl className="decision-glossary">{Object.entries(decisionHelp).map(([key, text]) => <div key={key}><dt>{scoreParts.find(([name]) => name === key)?.[1] || ({ confidence: 'Confidence', recovery: 'Recovery', risk: 'Riesgo autorizado', capital: 'Capital', cooldown: 'Cooldown', confirmation: 'Confirmación', revalidation: 'Revalidación', freshness: 'Frescura', ttl: 'Validez', rsi: 'RSI', trail: 'Trail', maxPositions: 'Máximo de posiciones', ema: 'EMA', atr: 'ATR', compression: 'Compresión', extension: 'Extensión', candle: 'Calidad de vela' })[key] || key}</dt><dd>{text}</dd></div>)}</dl></details>

      <details><summary>Registro completo de eventos y evidencia</summary><p className="hint">Conserva todos los registros originales. El resultado principal es el publicado para esta oportunidad; otros resultados registrados son evidencia auxiliar.</p><ol className="decision-technical-timeline">{(item.timeline || []).map((event, index) => <li key={event.key || index}><time dateTime={event.at || undefined}>{date(event.at)}</time><b>{event.title || event.type}</b>{event.code && <small>Código: {event.code}</small>}{event.reason && <p>{event.reason}</p>}{event.key === terminal?.key ? <small>Resultado principal</small> : <small>Registro de evidencia</small>}<Evidence data={event.evidence}/></li>)}</ol></details>
      {item.missingEvidence?.map(text => <p className="hint" key={text}>{text}</p>)}
    </details>
    {item.positionId != null && <footer className="decision-footer"><Button variant="small ghost" onClick={() => viewPosition(item.positionId)}>Ver posición</Button></footer>}
  </Modal>;
}
export default function Decisions({ dashboard, viewPosition }) {
  const [filter, setFilter] = useState('active'), [page, setPage] = useState(1), [historical, setHistorical] = useState(null), [loading, setLoading] = useState(false), [error, setError] = useState(''), [selected, setSelected] = useState(null), [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState(''), [retry, setRetry] = useState(0);
  const request = useRef(0);
  const [counts, setCounts] = useState(null), [countsError, setCountsError] = useState(false);
  useEffect(() => {
    let active = true, inFlight = false, controller;
    const load = async () => {
      if (inFlight) return;
      inFlight = true; controller = new AbortController();
      try { const value = await api.get('/decision-opportunities/counts', { signal: controller.signal }); if (active) { setCounts(value); setCountsError(false); } }
      catch { if (active) setCountsError(true); }
      finally { inFlight = false; }
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => { active = false; controller?.abort(); clearInterval(timer); };
  }, []);
  useEffect(() => {
    const plan = historyRequest(filter, page);
    if (!plan) { setLoading(false); setError(''); return; }
    let active = true, inFlight = false, controller;
    setLoading(true); setHistorical(null); setError('');
    const load = async () => {
      if (inFlight) return;
      inFlight = true; controller = new AbortController();
      try { const value = await api.get(plan.url, { params: plan.params, signal: controller.signal }); if (active) { setHistorical(value); setError(''); } }
      catch (failure) { if (active) setError(failure.message); }
      finally { inFlight = false; if (active) setLoading(false); }
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => { active = false; controller?.abort(); clearInterval(timer); };
  }, [filter, page, retry]);
  useEffect(() => () => { request.current++; }, []);
  const dataset = decisionsDataset(dashboard, filter, historical, page);
  const totals = decisionTabCounts(dashboard, counts);
  useEffect(() => { const next = decisionPageAfterRefresh(filter, page, dataset.pages); if (next !== page) setPage(next); }, [filter, dataset.pages, page]);
  async function open(row) {
    const id = ++request.current; setSelected(row); setDetailLoading(true); setDetailError('');
    try { const value = await api.get('/decision-opportunities/' + row.id); if (id === request.current) setSelected(value); }
    catch (failure) { if (id === request.current) setDetailError(failure.message); }
    finally { if (id === request.current) setDetailLoading(false); }
  }
  const close = () => { request.current++; setSelected(null); };
  if (!dashboard.activeDecisions) return <Card title="Oportunidades"><p className="hint" role="status">No disponible el seguimiento actual de oportunidades.</p></Card>;
  return <Card title="Oportunidades" className="decisions-page"><p className="hint">Seguimiento de oportunidades detectadas y evaluadas por el motor.</p><div className="decision-tabs" role="tablist" aria-label="Estado de las oportunidades">{decisionTabs.map(([key, label]) => <button type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'selected' : ''} key={key} onClick={() => { setFilter(key); setPage(1); setHistorical(null); }}>{label}<span>{totals[key] ?? '—'}</span></button>)}</div>
    {countsError && <p className="hint" role="status">Recuento histórico no disponible. Se reintentará automáticamente.</p>}
    {loading ? <LoadingState/> : error ? <ErrorState message={error} retry={() => setRetry(value => value + 1)}/> : <><DecisionsList dataset={dataset} filter={filter} open={open}/><Pagination page={page} pages={dataset.pages} setPage={setPage}/></>}
    {selected && (detailLoading || detailError ? <Modal title={`${selected.symbol} · Oportunidad`} close={close}>{detailLoading ? <LoadingState/> : <ErrorState message={detailError} retry={() => open(selected)}/>}</Modal> : <DecisionDetail item={selected} close={close} viewPosition={viewPosition}/>)}
  </Card>;
}
