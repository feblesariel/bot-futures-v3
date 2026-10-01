import {engineDisplayName} from '../product';
import React, {useEffect,useState} from 'react';
import {api} from '../api';
import {money,num,percent,formatR,date} from '../format';
import {Card,Button,Alert,DataTable as Table} from './ui';

// Research requests historical public data. It never changes the operating
// engine version, starts trading or submits execution orders.
export default function Research({config}) {
  const [runs,setRuns]=useState([]),[stats,setStats]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [symbol,setSymbol]=useState(`BTC${config.settlementAsset}`),[days,setDays]=useState(60),[walkForward,setWalkForward]=useState(true);
  const refresh=async()=>{
    const [history,learning]=await Promise.all([api.get('/backtests'),api.get('/learning')]);
    setRuns(history);setStats(learning.stats||[]);
  };
  useEffect(()=>{let active=true;Promise.all([api.get('/backtests'),api.get('/learning')]).then(([history,learning])=>{if(active){setRuns(history);setStats(learning.stats||[]);}}).catch(e=>{if(active)setError(e.message);});return ()=>{active=false;};},[config.mode,config.settlementAsset]);
  const run=async()=>{setBusy(true);setError('');try{await api.post('/backtests',{symbols:symbol.split(',').map(s=>s.trim().toUpperCase()).filter(Boolean),days,strategyEngineVersion:'3.1',compareVersions:true,walkForward});await refresh();}catch(e){setError(e.message);}finally{setBusy(false);}};
  const capture=async()=>{setBusy(true);setError('');try{await api.post('/research/scanner-recall',{});await refresh();}catch(e){setError(e.message);}finally{setBusy(false);}};
  return <>
    <Card title="Research · V3 Base / V3 Pro">
      <p className="hint">Mismo dataset, capital, límites y costos. Comparación descriptiva; no selecciona ni activa un motor operativo.</p>
      {error&&<Alert tone="danger">{error}</Alert>}
      <div className="form-grid">
        <label>Contratos<input value={symbol} onChange={e=>setSymbol(e.target.value)} placeholder={`BTC${config.settlementAsset}, ETH${config.settlementAsset}`}/></label>
        <label>Días<input type="number" min="1" max="365" value={days} onChange={e=>setDays(Number(e.target.value))}/></label>
        <label className="switch"><input type="checkbox" checked={walkForward} onChange={e=>setWalkForward(e.target.checked)}/><span>Walk-forward OOS · 30 / 10 días, sin solapamiento</span></label>
      </div>
      <div className="button-group"><Button disabled={busy||runs.some(r=>r.status==='RUNNING')||!symbol.trim()||!(days>0)} onClick={run}>Comparar V3 Base / V3 Pro</Button><Button variant="ghost" disabled={busy} onClick={()=>refresh().catch(e=>setError(e.message))}>Actualizar resultados</Button></div>
      <details><summary>Medición de recall del scanner</summary><p className="hint">Captura pública Top50 con lifecycle independiente V3 Base / V3 Pro. No cambia el scanner operativo. Repita capturas para observar corrección y confirmación; no equivale a recall intratick.</p><Button variant="ghost" disabled={busy||runs.some(r=>r.status==='RUNNING')} onClick={capture}>Capturar observación Top20 / 30 / 50</Button></details>
      <p className="hint">Incluye costos ×1, ×1,5 y ×2. Requiere warm-up y muestra OOS suficiente; no declara un ganador.</p>
    </Card>
    {runs.map(run=><Card key={run.id} title={`${run.symbol} · ${date(run.createdAt)} · ${run.status}`}>
      {run.error&&<Alert tone="danger">{run.error}</Alert>}
      {run.metrics?.scannerRecallVersions&&Object.entries(run.metrics.scannerRecallVersions).map(([version,result])=><section key={version}><h3>{engineDisplayName(version)} · {result.status}</h3><Table headers={['Top N','Capturados','Perdidos','Recall','Tiempo análisis']} rows={(result.rows||[]).map(r=><tr key={r.topN}><td>{r.topN}</td><td>{r.captured}</td><td>{r.missed}</td><td>{r.recall==null?'Sin señales suficientes':percent(r.recall*100)}</td><td>{num(r.analysisMs)} ms</td></tr>)}/><p className="hint">{result.reason||result.caveat}</p></section>)}
      {run.metrics?.versionComparison?<>
        <Table headers={['Motor / costos','Trades','PnL cerrado','Expectancy R','PF','Win rate','DD','Fees']} rows={run.metrics.versionComparison.rows.map(r=><tr key={`${r.strategyEngineVersion}:${r.costMultiplier}`}><td>{engineDisplayName(r.strategyEngineVersion)} · ×{r.costMultiplier}</td><td>{r.metrics.trades}</td><td>{money(r.metrics.netPnl,run.settlementAsset)}</td><td>{formatR(r.metrics.expectancyR)}</td><td>{num(r.metrics.profitFactor)}</td><td>{percent(r.metrics.winRate)}</td><td>{percent(r.metrics.maxDrawdownPct)}</td><td>{money(r.metrics.fees,run.settlementAsset)}</td></tr>)}/>
        <details><summary>Calidad del score y evidencia OOS</summary>{run.metrics.versionComparison.rows.filter(r=>r.costMultiplier===1).map(r=><section key={r.strategyEngineVersion}>
          <h3>{engineDisplayName(r.strategyEngineVersion)}</h3>
          <p className="hint">Ganador medio {money(r.metrics.averageWin,run.settlementAsset)} · Perdedor medio {money(r.metrics.averageLoss,run.settlementAsset)} · MFE {money(r.metrics.averageMfe,run.settlementAsset)} · MAE {money(r.metrics.averageMae,run.settlementAsset)} · Tiempo acumulado {(r.metrics.timeInMarketMs/3600000).toFixed(1)} h · Contribución cola {r.metrics.tailContribution==null?'Sin evidencia':percent(r.metrics.tailContribution*100)}</p>
          <Table headers={['Score','Count','Win rate','Net R','PF','MFE','MAE','Avg winner','Avg loser','DD cierres']} rows={Object.entries(r.outcomeAnalysis.scoreBuckets).map(([bucket,s])=><tr key={bucket}><td>{bucket}</td><td>{s.count}</td><td>{percent(s.winRate)}</td><td>{formatR(s.expectancyR)}</td><td>{num(s.profitFactor)}</td><td>{money(s.averageMfe,run.settlementAsset)}</td><td>{money(s.averageMae,run.settlementAsset)}</td><td>{money(s.averageWinner,run.settlementAsset)}</td><td>{money(s.averageLoser,run.settlementAsset)}</td><td>{money(s.closedTradeDrawdownUsd,run.settlementAsset)}</td></tr>)}/>
          <p className="hint">OOS: {r.walkForward?.aggregateOos?.trades??'No evaluado'} trades · {r.walkForward?.windows?.length??0} ventanas. Score no es probabilidad de ganar.</p>
          {r.warnings.map(w=><p className="hint" key={w}>{w}</p>)}
        </section>)}</details>
        <details><summary>Robustez bajo costos adversos</summary>{run.metrics.versionComparison.rows.filter(r=>r.costMultiplier>1).map(r=><p className="hint" key={`${r.strategyEngineVersion}:${r.costMultiplier}`}>{engineDisplayName(r.strategyEngineVersion)} ×{r.costMultiplier}: {r.warnings.join(' ')||'Resultado descriptivo; validar fuera de muestra.'} OOS: {r.walkForward?.aggregateOos?.trades??'No evaluado'} trades.</p>)}</details>
      </>:<p className="hint">{run.status==='RUNNING'?'Calculando sobre datos históricos. Actualice para consultar el resultado.':run.metrics?.scannerRecallVersions?'Captura explícita: no modifica Top N ni crea órdenes.':'Resultado previo: '+(run.metrics?.trades??0)+' trades.'}</p>}
    </Card>)}
    <Card title={`Learning · ${engineDisplayName(config.policy?.strategyEngineVersion||'3')} · ${config.mode} · ${config.settlementAsset}`}>
      <p className="hint">Datasets separados por entorno, stablecoin y versión. ESS no implica independencia.</p>
      <Table headers={['Estrategia','Count','Weight sum','ESS','Clusters','Expectancy R','IC 95%']} rows={stats.filter(s=>s.key.startsWith('strategy:')).map(s=><tr key={s.key}><td>{s.key.slice(9)}</td><td>{s.count}</td><td>{num(s.weightSum)}</td><td>{num(s.effectiveSampleSize)}</td><td>{s.clusterCount}</td><td>{formatR(s.weightedExpectancyR)}</td><td>{s.confidenceInterval?s.confidenceInterval.map(v=>formatR(v)).join(' / '):'Evidencia insuficiente'}</td></tr>)} empty="Sin outcomes elegibles para este contexto y versión."/>
    </Card>
  </>;
}
