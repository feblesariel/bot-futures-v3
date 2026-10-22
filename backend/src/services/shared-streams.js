const WebSocket = require('ws');
const {performance}=require('node:perf_hooks');
const { Distribution } = require('./technical-metrics');
const { limits, settings } = require('./scanner-scope');
const urls = Object.freeze({ market: 'wss://fstream.binance.com/market/stream', public: 'wss://fstream.binance.com/public/stream' });
const required = name => /@kline_5m$|@markPrice/.test(name);
// One owner per stream. Connections overlap only during a verified handover.
class SharedStreams {
  constructor({ WebSocketClass = WebSocket, now = Date.now, random = Math.random, controlMs = 500,
    connectMs = 1000, recycleMs = 3*3600000, handoverMs = 15000, staleMs = 60000 } = {}) {
    Object.assign(this,{WebSocketClass,now,random,controlMs,connectMs,recycleMs,handoverMs,staleMs});
    this.entries = new Map(); this.groups = []; this.sequence = 0; this.options = settings(); this.openAttempts = [];
    this.counts = {messages:0,duplicates:0,invalid:0,reconnects:0,recycles:0,recycleDeferred:0,controlMessages:0,errors:0};
    this.invalidReasons={json:0,envelope:0,missingTimestamp:0,futureTimestamp:0,staleTimestamp:0};this.staleByType={};
    this.dispatchMs = new Distribution(); this.eventAgeMs = new Distribution();
    this.controlAckMs = new Distribution(); this.controlTrace = [];this.lifecycle=[];
    this.controlCounts = { sent: 0, acknowledged: 0, timedOut: 0, rejected: 0, unknownAcknowledgements: 0, verified:0, lateAcknowledgements:0 };
  }
  traceControl(group, state, id, request, code) {
    const record = { at: this.now(), groupId: group.id, route: group.route, openedAt: group.openedAt,
      replacement: Boolean(group.previous), state, requestId: id, method: request.method,
      streamCount: request.names.length, streams: request.names.slice(0, 4), elapsedMs: Math.max(0, this.now() - request.at),
      ...(code ? { code } : {}) };
    this.controlTrace.push(record);
    if (this.controlTrace.length > 64) this.controlTrace.shift();
    return record;
  }
  traceLifecycle(group,state,error={}){
    this.lifecycle.push({at:this.now(),groupId:group.id,route:group.route,state,streams:group.desired.size,replacement:Boolean(group.previous),
      ...(error.code?{code:error.code}:{}),...(Number.isFinite(error.closeCode)?{closeCode:error.closeCode}:{})});
    if(this.lifecycle.length>64)this.lifecycle.shift();
  }
  configure(policy) { this.options = settings(policy); this.schedule(); }
  subscribe(name,callback,onError,{route='market',onOpen,priority=false}={}) {
    if (!urls[route]) throw Error('Invalid public stream route');
    let entry = this.entries.get(name);
    if (!entry) { entry={name,route,listeners:new Set(),priority,lastEventAt:null,lastReceivedAt:null,signature:null,owner:null};this.entries.set(name,entry); }
    if(entry.route!==route)throw Error('Stream route mismatch');
    const listener={callback,onError,onOpen};entry.listeners.add(listener); entry.priority ||= priority;
    this.schedule(); this.ensureTimer();
    let closed=false;
    const close=()=>{if(closed)return;closed=true;entry.listeners.delete(listener);if(!entry.listeners.size){this.entries.delete(name);this.schedule();}};
    close.probe=()=>this.probe();
    close.diagnostics=()=>{const owner=entry.owner,live=owner&&!owner.failed&&owner.socket?.readyState===1;
      return {state:closed?'CLOSED':live?'OPEN':owner?.failed?'ERROR':'CONNECTING',readyState:owner?.socket?.readyState??0,
        shared:true,groupId:owner?.id??null,subscribed:Boolean(live&&owner.acked.has(name)),lastMessageAt:entry.lastReceivedAt,
        lastHeartbeatAt:owner?.heartbeatAt??null,openedAt:owner?.openedAt??null};};
    return close;
  }
  ensureTimer(){if(!this.timer){this.timer=setInterval(()=>this.probe(),1000);this.timer.unref?.();}}
  schedule(){if(this.scheduled)return;this.scheduled=setImmediate(()=>{this.scheduled=null;this.reconcile();});}
  targets() {
    const counts=Object.fromEntries(Object.keys(urls).map(route=>[route,[...this.entries.values()].filter(e=>e.route===route).length]));
    const result={};for(const [route,count]of Object.entries(counts))result[route]=count?Math.ceil(count/(route==='market'?288:256)):0;
    // Measured ingress can split busy groups; never shrink by repeatedly moving healthy owners.
    for(const route of Object.keys(urls)){const load=this.groups.filter(g=>g.route===route).reduce((n,g)=>n+(g.rate||0),0);if(counts[route])result[route]=Math.max(result[route],Math.ceil(load/1200));}
    // Auxiliary consumers can temporarily disappear during recovery. Do not
    // compact nonempty owners and then recreate their connections on return.
    if(this.options.wsDistribution==='AUTOMATIC')for(const route of Object.keys(urls))result[route]=Math.max(result[route],
      this.groups.filter(g=>g.route===route&&[...g.desired].some(name=>this.entries.has(name))).length);
    if(this.options.wsDistribution==='MANUAL'){
      const total=Number(this.options.wsConnections),routes=Object.keys(counts).filter(r=>counts[r]);
      for(const route of routes)result[route]=Math.max(1,Math.floor(total*counts[route]/Math.max(1,Object.values(counts).reduce((a,b)=>a+b,0))));
      while(Object.values(result).reduce((a,b)=>a+b,0)<total&&routes.length)result[routes.reduce((a,b)=>counts[a]/result[a]>counts[b]/result[b]?a:b)]++;
    }
    for(const route of Object.keys(result))result[route]=Math.min(counts[route],Math.max(result[route],Math.ceil(counts[route]/limits.streamsPerConnection)));
    return result;
  }
  reconcile() {
    if(this.candidate?.previous){const old=this.candidate.previous;
      if(old.desired.size!==this.candidate.desired.size||[...old.desired].some(n=>!this.candidate.desired.has(n)))this.failure(this.candidate,{code:'WS_HANDOVER_MEMBERSHIP_CHANGED'});
    }
    const targets=this.targets();
    for(const route of Object.keys(urls)){
      let groups=this.groups.filter(g=>g.route===route);
      const growing=groups.length<targets[route];
      while(groups.length<targets[route]){const g={id:++this.sequence,route,desired:new Set(),acked:new Set(),failed:false};this.groups.push(g);groups.push(g);}
      // Retire empty groups before considering a nonempty healthy owner.
      groups.sort((a,b)=>Number([...b.desired].some(name=>this.entries.has(name)))-Number([...a.desired].some(name=>this.entries.has(name))));
      const keep=groups.slice(0,targets[route]),retiring=groups.slice(targets[route]);
      // Empty redundant groups may be removed immediately. Moving live streams waits for fresh data.
      for(const g of groups){for(const name of [...g.desired])if(!this.entries.has(name)){g.desired.delete(name);g.acked.delete(name);} }
      for(const entry of this.entries.values())if(entry.route===route&&!groups.some(g=>g.desired.has(entry.name))){
        const g=keep.filter(g=>g.desired.size<limits.streamsPerConnection).sort((a,b)=>a.desired.size-b.desired.size)[0];
        if(!g){this.counts.errors++;continue;}g.desired.add(entry.name);entry.owner=g;
      }
      // Scale-out gently transfers subscriptions without removing their old owner first.
      const moving=new Set(groups.flatMap(g=>[...(g.incoming||[])]));
      for(const source of retiring)for(const name of source.desired){if(moving.has(name))continue;
        const target=keep.slice().sort((a,b)=>a.desired.size-b.desired.size)[0];if(!target)continue;
        target.desired.add(name);target.incoming ||= new Set();target.incoming.add(name);moving.add(name);
      }
      for(const target of growing?keep:[]){const source=keep.slice().sort((a,b)=>b.desired.size-a.desired.size)[0];
        if(source&&source!==target&&source.desired.size-target.desired.size>1){const count=Math.floor((source.desired.size-target.desired.size)/2);
          for(const name of [...source.desired].filter(n=>!moving.has(n)).slice(-count)){target.desired.add(name);target.incoming ||= new Set();target.incoming.add(name);moving.add(name);}}
      }
      for(const g of groups){if(!g.desired.size){this.dispose(g);this.groups=this.groups.filter(x=>x!==g);continue;}if(!g.socket&&!g.connectTimer&&!g.failed)this.open(g);else this.sync(g);}
    }
    if(!this.entries.size){clearInterval(this.timer);this.timer=null;}
  }
  open(group,previous=null) {
    const now=this.now();this.openAttempts=this.openAttempts.filter(at=>now-at<300000);
    const wait=Math.max(0,(this.nextOpenAt||0)-now,this.openAttempts.length>=60?300000-(now-this.openAttempts[0]):0);
    if(wait){group.connectTimer=setTimeout(()=>{group.connectTimer=null;if(group.desired.size)this.open(group,previous);},wait);group.connectTimer.unref?.();return;}
    this.nextOpenAt=now+this.connectMs;this.openAttempts.push(now);
    group.failed=false;group.acked=new Set();group.sent=new Set();group.pending=new Map();group.seen=new Map();group.previous=previous;
    group.verifiedRequests=new Map();group.controlVerificationUsed=false;
    group.rateCount=0;group.rateAt=now;group.openedAt=now;group.heartbeatAt=now;group.nextControlAt=0;
    let socket;try{socket=new this.WebSocketClass(urls[group.route],{handshakeTimeout:4000});}catch(error){this.failure(group,error);return;}
    group.socket=socket;
    socket.on('open',()=>{if(group.socket!==socket)return;group.heartbeatAt=this.now();this.traceLifecycle(group,'OPEN');this.sync(group);});
    socket.on('ping',()=>{group.heartbeatAt=this.now();group.probeAt=null;}); // ws automatically returns the original ping payload.
    socket.on('pong',()=>{group.heartbeatAt=this.now();group.probeAt=null;});
    socket.on('message',buffer=>{if(group.socket===socket&&!group.failed)this.message(group,buffer);});
    socket.on('error',error=>{if(group.socket===socket)this.failure(group,error);});
    socket.on('close',closeCode=>{if(group.socket===socket)this.failure(group,Object.assign(Error('Shared stream closed'),{code:'WS_CLOSED',closeCode}));});
    if(previous){group.deadline=this.now()+this.handoverMs;this.candidate=group;}
  }
  sync(group) {
    // Do not overlap contradictory SUBSCRIBE/UNSUBSCRIBE requests. Their ACKs
    // can arrive out of order while scanner ownership is changing.
    if(group.failed||group.socket?.readyState!==1||group.controlTimer||group.pending?.size)return;
    const add=[...group.desired].filter(n=>!group.sent.has(n)),remove=[...group.sent].filter(n=>!group.desired.has(n));
    const names=(remove.length?remove:add).slice(0,128);if(!names.length)return;
    const wait=Math.max(0,group.nextControlAt-this.now());
    if(wait){group.controlTimer=setTimeout(()=>{group.controlTimer=null;this.sync(group);},wait);group.controlTimer.unref?.();return;}
    const method=remove.length?'UNSUBSCRIBE':'SUBSCRIBE',id=++this.sequence;
    const request = {method,names,at:this.now()};
    group.pending.set(id,request);this.controlCounts.sent++;this.traceControl(group,'SENT',id,request);
    for(const n of names)method==='SUBSCRIBE'?group.sent.add(n):group.sent.delete(n);
    group.nextControlAt=this.now()+this.controlMs;this.counts.controlMessages++;
    try{group.socket.send(JSON.stringify({method,params:names,id}),error=>{if(error)this.failure(group,error);});}catch(error){this.failure(group,error);}
    this.sync(group);
  }
  message(group,buffer) {
    const started=performance.now(),now=this.now();group.heartbeatAt=now;group.probeAt=null;this.counts.messages++;group.rateCount++;
    let envelope;try{envelope=JSON.parse(buffer.toString());}catch{this.counts.invalid++;this.invalidReasons.json++;return;}
    if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)){this.counts.invalid++;this.invalidReasons.envelope++;return;}
    if(envelope.id!=null){const request=group.pending.get(envelope.id);if(!request){
      const verified=group.verifiedRequests?.get(envelope.id);
      if(verified&&envelope.result===null&&!envelope.code){this.controlCounts.lateAcknowledgements++;this.traceControl(group,'LATE_ACKNOWLEDGED',envelope.id,verified);group.verifiedRequests.delete(envelope.id);}
      else this.controlCounts.unknownAcknowledgements++;return;}
      const listing=request.method==='LIST_SUBSCRIPTIONS';
      if(envelope.code||(listing?!Array.isArray(envelope.result)||!envelope.result.every(name=>typeof name==='string'):envelope.result!==null)){
        this.controlCounts.rejected++;this.failure(group,Object.assign(Error('Subscription rejected'),{code:'WS_SUBSCRIPTION_REJECTED'}));return;}
      group.pending.delete(envelope.id);this.controlCounts.acknowledged++;this.controlAckMs.observe(Math.max(0,now-request.at));this.traceControl(group,'ACKNOWLEDGED',envelope.id,request);
      if(listing){
        const previouslyAcked=group.acked;group.sent=new Set(envelope.result);group.acked=new Set(envelope.result);
        for(const id of request.verifies){const original=group.pending.get(id);if(!original)continue;
          group.pending.delete(id);group.verifiedRequests.set(id,original);this.controlCounts.verified++;
          const applied=original.names.every(name=>original.method==='SUBSCRIBE'?group.acked.has(name):!group.acked.has(name));
          this.traceControl(group,applied?'VERIFIED_APPLIED':'VERIFIED_NOT_APPLIED',id,original);}
        while(group.verifiedRequests.size>64)group.verifiedRequests.delete(group.verifiedRequests.keys().next().value);
        for(const name of group.acked)if(!previouslyAcked.has(name)){const e=this.entries.get(name);if(!group.previous&&e?.owner===group)for(const l of e.listeners)l.onOpen?.(now);}
      }else for(const name of request.names){if(request.method==='SUBSCRIBE'){group.acked.add(name);const e=this.entries.get(name);if(!group.previous&&e?.owner===group)for(const l of e.listeners)l.onOpen?.(now);}else group.acked.delete(name);}
      if(!group.pending.size&&group.sent.size===group.desired.size&&[...group.desired].every(name=>group.acked.has(name))){group.failures=0;group.controlVerificationUsed=false;}
      this.promote(group);this.sync(group);return;
    }
    const name=envelope.stream,data=envelope.data,entry=this.entries.get(name);
    if(!entry||!data||!group.desired.has(name))return;
    const eventAt=Number(data.E??data.T);if(!Number.isFinite(eventAt)||eventAt>now+1000||now-eventAt>this.staleMs){
      this.counts.invalid++;const reason=!Number.isFinite(eventAt)?'missingTimestamp':eventAt>now+1000?'futureTimestamp':'staleTimestamp';this.invalidReasons[reason]++;
      if(reason==='staleTimestamp'){const type=['kline_5m','kline_1m','markPrice','aggTrade','forceOrder','depth20'].find(type=>name.includes('@'+type))||'OTHER',prior=this.staleByType[type];
        this.staleByType[type]={count:(prior?.count||0)+1,maxAgeMs:Math.max(prior?.maxAgeMs||0,now-eventAt),lastAgeMs:now-eventAt,lastAt:now,lastStream:name,
          groupId:group.id,ownerGroupId:entry.owner?.id??null,route:group.route,replacement:Boolean(group.previous)};}
      return;}
    group.seen.set(name,{at:now,eventAt,data});this.promote(group);
    // Verified overlapping sockets share the same per-stream watermark. Admit
    // an observation from a replacement before the group handover as well:
    // buffering only its last value could lose a transient SL/TP touch or close.
    const verifiedOverlap=group.previous===entry.owner||group.incoming?.has(name);
    if((entry.owner!==group&&!verifiedOverlap)||!group.acked.has(name))return;
    const signature=[eventAt,data.u??data.a??'',data.k?.t??'',data.k?.x??''].join(':');
    if(eventAt<(entry.lastEventAt??-Infinity)||signature===entry.signature){this.counts.duplicates++;return;}
    entry.signature=signature;entry.lastEventAt=eventAt;entry.lastReceivedAt=now;this.eventAgeMs.observe(now-eventAt);
    for(const listener of entry.listeners){try{Promise.resolve(listener.callback(data)).catch(error=>listener.onError?.(error));}catch(error){listener.onError?.(error);}}
    this.dispatchMs.observe(performance.now()-started);
  }
  promote(group) {
    const now=this.now(),fresh=name=>group.acked.has(name)&&(!required(name)||group.seen.has(name)&&now-group.seen.get(name).at<Math.min(3000,this.staleMs)&&now-group.seen.get(name).eventAt<Math.min(3000,this.staleMs));
    if(group.previous){
      if(![...group.desired].every(fresh))return;
      const previous=group.previous;group.previous=null;
      for(const name of group.desired){const entry=this.entries.get(name);if(entry)entry.owner=group;}
      this.groups=this.groups.map(g=>g===previous?group:g);this.candidate=null;this.dispose(previous);this.counts.recycles++;
    }
    for(const name of [...group.incoming||[]])if(fresh(name)){
      const entry=this.entries.get(name),previous=entry?.owner;
      if(entry){entry.owner=group;previous?.desired.delete(name);if(previous)this.sync(previous);}group.incoming.delete(name);
      this.schedule();
    }
  }
  reportControlFailure(group,code) {
    const pending=[...group.pending||[]].filter(([,request])=>!request.failureReported);
    if (pending.length) {
      for(const [,request]of pending){request.failureReported=true;
        if(code==='WS_SUBSCRIPTION_TIMEOUT'&&this.now()-request.at>10000){request.timedOut=true;this.controlCounts.timedOut++;}}
      const details = { groupId: group.id, route: group.route, openedAt: group.openedAt,
        replacement: Boolean(group.previous), code, pendingCount: pending.length,
        requests: pending.slice(0, 8).map(([id, request]) => this.traceControl(group,
          code === 'WS_SUBSCRIPTION_TIMEOUT' && this.now() - request.at > 10000 ? 'TIMEOUT' : 'FAILED', id, request, code)) };
      this.lastControlFailure = details;
      try { this.onControlFailure?.(details); } catch { /* Diagnostics never interrupt reconnect or protection. */ }
    }
  }
  verifyControl(group) {
    this.reportControlFailure(group,'WS_SUBSCRIPTION_TIMEOUT');group.controlVerificationUsed=true;
    const id=++this.sequence,request={method:'LIST_SUBSCRIPTIONS',names:[],verifies:[...group.pending.keys()],at:this.now()};
    group.pending.set(id,request);group.nextControlAt=this.now()+this.controlMs;
    this.controlCounts.sent++;this.counts.controlMessages++;this.traceControl(group,'SENT',id,request);
    try{group.socket.send(JSON.stringify({method:request.method,id}),error=>{if(error)this.failure(group,error);});}catch(error){this.failure(group,error);}
  }
  failure(group,error) {
    if(group.failed||!group.desired.size)return;group.failed=true;this.counts.errors++;
    this.traceLifecycle(group,'FAILED',error);
    this.reportControlFailure(group,error.code||'WS_ERROR');
    this.disposeSocket(group);
    if(group.previous){clearTimeout(group.connectTimer);group.connectTimer=null;this.candidate=null;this.counts.recycleDeferred++;group.previous.retryRecycleAt=this.now()+30000;return;}
    for(const name of group.desired){const entry=this.entries.get(name);if(entry?.owner===group){entry.lastReceivedAt=null;for(const l of entry.listeners)l.onError?.(Object.assign(Error('Shared market group unavailable'),{code:error.code||'WS_ERROR'}));}}
    group.failures=(group.failures||0)+1;
    const delay=Math.min(60000,1000*2**Math.min(group.failures-1,6))*(.8+.4*this.random());
    group.connectTimer=setTimeout(()=>{group.connectTimer=null;if(!this.groups.includes(group)||!group.desired.size)return;this.counts.reconnects++;this.open(group);},delay);group.connectTimer.unref?.();
  }
  probe() {
    const now=this.now();
    for(const g of [...this.groups,...(this.candidate?[this.candidate]:[])]){
      if(g.failed)continue;
      if(g.previous&&now>g.deadline){this.failure(g,{code:'WS_HANDOVER_NOT_FRESH'});continue;}
      if(now-g.rateAt>=1000){g.rate=g.rateCount*1000/(now-g.rateAt);g.rateCount=0;g.rateAt=now;}
      if([...g.pending?.values()||[]].some(p=>!p.timedOut&&now-p.at>10000)){
        if(g.socket?.readyState===1&&!g.previous&&!g.controlVerificationUsed)this.verifyControl(g);
        else this.failure(g,{code:'WS_SUBSCRIPTION_TIMEOUT'});continue;
      }
      if(g.socket?.readyState===1&&now-g.heartbeatAt>this.staleMs){
        if(g.probeAt&&now-g.probeAt>this.staleMs)this.failure(g,{code:'WS_HEARTBEAT_TIMEOUT'});
        else if(!g.probeAt){g.probeAt=now;try{g.socket.ping();}catch(error){this.failure(g,error);}}
      }
    }
    // Revisit measured ingress independently of subscription changes. A busy
    // universe must be able to scale out while its membership stays constant.
    if(this.options.wsDistribution==='AUTOMATIC'&&now-(this.lastCapacityCheck||0)>=30000){
      this.lastCapacityCheck=now;const targets=this.targets();
      if(Object.keys(urls).some(route=>targets[route]!==this.groups.filter(g=>g.route===route).length))this.schedule();
    }
    if(!this.candidate&&this.recycleMs>0){const g=this.groups.find(g=>!g.failed&&g.socket?.readyState===1&&now-g.openedAt>=this.recycleMs&&now>=(g.retryRecycleAt||0));if(g)this.rotate(g);}
  }
  rotate(group) {
    if(this.candidate||group.failed)return false;
    const next={id:++this.sequence,route:group.route,desired:new Set(group.desired),acked:new Set(),failed:false};
    next.previous=group;this.candidate=next;this.open(next,group);return true;
  }
  recycle(){const group=this.groups.find(g=>!g.failed&&g.socket?.readyState===1);return group?this.rotate(group):false;}
  disposeSocket(group){clearTimeout(group.controlTimer);group.controlTimer=null;const socket=group.socket;group.socket=null;if(socket)socket.terminate?.();}
  dispose(group){group.desired.clear();clearTimeout(group.connectTimer);this.disposeSocket(group);}
  stop(){clearImmediate(this.scheduled);this.scheduled=null;clearInterval(this.timer);this.timer=null;for(const g of [...this.groups,...(this.candidate?[this.candidate]:[])])this.dispose(g);this.groups=[];this.candidate=null;this.entries.clear();}
  snapshot(){const now=this.now(),groups=[...this.groups,...(this.candidate?[this.candidate]:[])];
    return {connections:groups.filter(g=>g.socket?.readyState===1&&!g.failed).length,connecting:groups.filter(g=>g.socket?.readyState===0).length,
      requestedStreams:this.entries.size,subscribedStreams:[...this.entries.values()].filter(e=>e.owner?.acked.has(e.name)&&!e.owner.failed).length,
      ...this.counts,invalidReasons:{...this.invalidReasons},staleByType:structuredClone(this.staleByType),lifecycle:structuredClone(this.lifecycle),eventAgeMs:this.eventAgeMs.snapshot(),dispatchMs:this.dispatchMs.snapshot(),
      control:{...this.controlCounts,ackMs:this.controlAckMs.snapshot(),recent:this.controlTrace.map(record=>({...record,streams:[...record.streams]})),
        lastFailure:this.lastControlFailure?structuredClone(this.lastControlFailure):null},
      groups:groups.map(g=>({id:g.id,route:g.route,state:g.failed?'ERROR':g.socket?.readyState===1?'OPEN':'CONNECTING',streams:g.desired.size,confirmed:g.acked.size,messagesPerSecond:g.rate||0,ageMs:now-g.openedAt,replacing:Boolean(g.previous)}))};}
}
module.exports={SharedStreams,urls};
