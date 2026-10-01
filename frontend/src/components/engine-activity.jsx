import React,{useEffect,useState} from 'react';

export default function EngineActivity({activity}) {
  const [expiredAt,setExpiredAt]=useState(-Infinity),deadline=activity?.validUntil?new Date(activity.validUntil).getTime():null;
  useEffect(()=>{
    if(!Number.isFinite(deadline))return;
    const timer=setTimeout(()=>setExpiredAt(Date.now()),Math.max(0,deadline-Date.now()));
    return()=>clearTimeout(timer);
  },[deadline]); // One freshness timeout, no additional requests or phase rotation.
  if(activity?.type==='DEGRADED')return null;
  const stale=Number.isFinite(deadline)&&(Date.now()>=deadline||expiredAt>=deadline);
  return <div className="engine-activity" data-activity={stale?'STALE':activity?.type||'UNAVAILABLE'}>
    <span className="engine-activity-label">Actividad actual</span>
    <div className="engine-activity-body">
      <span className="activity-dot" aria-hidden="true">●</span>
      <b>{stale?'Actividad sin actualizar':activity?.message||'Actividad no disponible'}</b>
      {(stale||activity?.detail)&&<small>{stale?'Esperando información reciente del motor':activity.detail}</small>}
    </div>
  </div>;
}
