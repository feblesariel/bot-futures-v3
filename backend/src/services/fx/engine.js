const { randomUUID }=require('node:crypto');
const { CORE,policy,fault }=require('./policy');
const { d,str }=require('./decimal');
const { FxStore,plain }=require('./store');
const Spot=require('./spot'),Market=require('./market'),Inventory=require('./inventory'),math=require('./math');
const { FxExecutor,CLOSED }=require('./execution');
const { Opportunities,evidence }=require('./opportunities');
class FxEngine {
  constructor(db,secrets,{liveEnabled=false,leaseReady=()=>true,adapter,market,notify=async()=>{},now=Date.now}={}) {
    Object.assign(this,{db,liveEnabled,leaseReady,notify,now});this.store=new FxStore(db);this.adapter=adapter||new Spot(secrets);this.market=market||new Market(this.adapter);this.mode='PAPER';this.busy=false;this.transition=false;this.stopRequested=false;this.closed=false;this.lastEvaluation=0;this.privateAt=0;this.lastRebalance=0;
    this.executor=new FxExecutor(this.store,this.adapter,this.market,{guard:(mode,p,operation)=>this.guard(mode,p,operation),notify:(type,data)=>this.notification(type,data),now});this.opportunities=new Opportunities(this.store);
    this.market.on('tick',()=>this.schedule());this.market.on('problem',()=>this.schedule());
  }
  async initialize() {
    const selected=(await this.store.rows('EngineState',{}, {limit:2})).find(s=>s.selected);this.mode=selected?.mode||'PAPER';
    for(const mode of ['PAPER','LIVE']){const row=await this.store.get('EngineState',mode);if(row.state!=='STOPPED')await row.update({state:'STOPPED',reason:'PROCESS_RESTART'});}
    await this.opportunities.initialize(this.mode);
    const config=await this.store.get('Configuration',this.mode);this.p=policy(config.policy);
    // Public observer only. Startup never authorizes a new cycle or funding.
    this.marketStart=this.market.start(this.p).catch(error=>this.degrade(error.code||'FX_MARKET_UNAVAILABLE')).catch(()=>{});
    this.maintenanceTimer=setInterval(()=>void this.maintenance().catch(e=>this.degrade(e.code||'FX_MAINTENANCE_ERROR')).catch(()=>{}),5000);this.maintenanceTimer.unref?.();
    const incomplete=await this.incomplete();if(incomplete.length){await this.store.patch('EngineState',this.mode,{state:'DEGRADED',reason:'FX_RESTART_RECOVERY_REQUIRED'});}
  }
  async config() { const row=await this.store.get('Configuration',this.mode);return {mode:this.mode,revision:row.revision,policy:policy(row.policy),liveAvailable:this.liveEnabled}; }
  async incomplete(mode=this.mode) { return this.store.rows('Cycle',{mode,completedAt:null},{limit:1000}); }
  async inventory(p=this.p) { const books=this.market.views(),rates=this.market.graph?math.rates(this.market.graph,books,p,this.now()):{USDT:1};return {rates,...Inventory.view(await this.store.rows('Inventory',{mode:this.mode},{limit:40}),rates,p,this.balances?Object.fromEntries(Object.entries(this.balances).map(([a,b])=>[a,b.total])):{})}; }
  async save(body) {
    if(this.transition||this.busy||this.executor.busy)throw fault('FX_BUSY');this.transition=true;
    try {
      const state=await this.store.get('EngineState',this.mode);if(state.state!=='STOPPED'||(await this.incomplete()).length)throw fault('FX_MUST_STOP','Detenga FX y resuelva ejecuciones pendientes antes de configurar.');
      const mode=body.mode||this.mode;if(!['PAPER','LIVE'].includes(mode))throw fault('FX_INVALID_MODE');if(mode!==this.mode&&(await this.incomplete(mode)).length)throw fault('FX_PENDING_EXECUTION');
      const config=await this.store.get('Configuration',mode),next=policy({...config.policy,...body.policy});
      if(body.revision!=null&&Number(body.revision)!==config.revision)throw fault('FX_CONFIG_CHANGED');
      const target=await this.store.get('EngineState',mode);if(target.bootstrapState!=='UNFUNDED'&&!d(next.capitalUSDT).eq(target.authorizedCapital))throw fault('FX_CAPITAL_ALREADY_ASSIGNED','La autorización ya está asignada. V1 conserva el capital autorizado al desarmarlo; puede modificar los límites sin reasignarlo.');
      if(mode==='LIVE'&&mode!==this.mode&&body.confirmLive!==true)throw fault('FX_LIVE_CONFIRMATION_REQUIRED');
      await this.store.transaction(async t=>{await this.store.patch('Configuration',mode,{policy:next,revision:config.revision+1},t);await this.store.patch('EngineState',this.mode,{selected:false},t);await this.store.patch('EngineState',mode,{selected:true},t);});
      this.mode=mode;this.p=next;this.privateAt=0;this.balances=null;await this.opportunities.initialize(mode);this.market.p=next;await this.market.discover();return this.config();
    }finally{this.transition=false;}
  }
  async refreshPrivate(p,{force=false}={}) {
    if(!force&&this.now()-this.privateAt<30000&&this.balances)return;
    const permission=await this.adapter.apiPermissions();if(permission.enableReading!==true||permission.enableSpotAndMarginTrading!==true)throw fault('FX_API_KEY_SPOT_PERMISSION');
    const account=await this.adapter.account();if(account.canTrade!==true||account.accountType!=='SPOT'||!Array.isArray(account.permissions))throw fault('FX_SPOT_TRADING_PERMISSION');
    this.balances=Object.fromEntries(account.balances.map(b=>[b.asset,{free:b.free,locked:b.locked,total:str(d(b.free).add(b.locked))}]));this.permissions=account.permissions;
    const fees={};for(const s of this.market.graph.symbols.keys()) {
      let cached=this.commissions?.[s];if(!cached||this.now()-cached.at>60000){cached={value:await this.adapter.commission(s),at:this.now()};this.commissions||={};this.commissions[s]=cached;}
      const c=cached.value;
      // Binance can debit discount BNB automatically. External BNB must never finance FX fees.
      if(c.discount?.enabledForAccount&&c.discount?.enabledForSymbol&&d(this.balances[c.discount.discountAsset]?.total||0).gt(0))throw fault('FX_EXTERNAL_DISCOUNT_ASSET','Binance cobraría fees en BNB ajeno a FX. Desactive el descuento BNB antes de autorizar FX LIVE.');
      fees[s]={BUY:math.feeRate(c,'BUY'),SELL:math.feeRate(c,'SELL')};
    }
    this.executor.feeCache=fees;this.executor.balances=this.balances;this.executor.permissions=this.permissions;this.privateAt=this.now();
  }
  async guard(mode,p,{cycle,kind,recovery=false,preflight=false}={}) {
    if(!this.leaseReady())throw fault('FX_DATABASE_LEASE_LOST');if(!p.enabled)throw fault('FX_DISABLED');
    if(mode!==this.mode)throw fault('FX_CONTEXT_CHANGED');
    const state=await this.store.get('EngineState',mode);
    if(!cycle&&!['STARTING','RUNNING','STOPPED'].includes(state.state))throw fault('FX_ENGINE_UNHEALTHY');
    if(!this.market.graph||this.now()-this.market.discoveredAt>1800000)throw fault('FX_EXCHANGE_INFO_STALE');
    if(!recovery&&kind==='ARBITRAGE'&&this.stopRequested&&!cycle)throw fault('FX_STOPPING');
    if(mode==='LIVE') {
      if(!this.liveEnabled)throw fault('FX_LIVE_DISABLED_BY_SERVER');await this.refreshPrivate(p,{force:!!cycle||preflight});
      const inventory=await this.store.rows('Inventory',{mode},{limit:40}),rates=math.rates(this.market.graph,this.market.views(),p,this.now()),mismatches=Inventory.mismatch(inventory,this.balances,state.accountBaseline,p,rates);
      if(mismatches.length){await this.store.incident(mode,'FX_LEDGER_MISMATCH',{items:mismatches});throw fault('FX_LEDGER_MISMATCH');}
      for(const row of inventory)if(d(this.balances[row.asset]?.free||0).lt(row.owned))throw fault('FX_OWNED_FUNDS_LOCKED');
    }
    if(!recovery){const incidents=await this.store.rows('Incident',{mode,status:'OPEN'},{limit:1000});if(incidents.some(i=>i.severity==='CRITICAL'))throw fault('FX_CRITICAL_INCIDENT_OPEN');}
  }
  async preview({unwind=false,starting=false}={}) {
    if(this.marketStart)await this.marketStart;const c=await this.config(),p=c.policy,state=await this.store.get('EngineState',this.mode),inventory=await this.inventory(p),checks=[];
    const check=(code,ok,message)=>checks.push({code,ok,message});
    check('FX_LEASE',this.leaseReady(),'Lease MySQL');check('FX_ENABLED',p.enabled,'Policy FX');check('FX_MARKETS',!!this.market.graph&&CORE.every(a=>inventory.rates[a]>0),'Mercados Spot y valores ARS/USDT/USDC');
    check('FX_STOPPED',state.state==='STOPPED'&&!this.busy&&(!this.transition||starting)&&!this.executor.busy,'FX detenido');check('FX_NO_PENDING',!(await this.incomplete()).length,'Ninguna ejecución pendiente');
    check('FX_NO_INCIDENTS',!(await this.store.rows('Incident',{mode:this.mode,status:'OPEN',severity:'CRITICAL'},{limit:1})).length,'Ningún incidente crítico pendiente');
    if(this.mode==='LIVE'){
      check('FX_LIVE_GATE',this.liveEnabled,'FX_LIVE_ENABLED');try{await this.refreshPrivate(p,{force:true});check('FX_PRIVATE',true,'Cuenta Spot, permisos y comisiones');
        const inventoryRows=await this.store.rows('Inventory',{mode:this.mode},{limit:40}),mismatch=Inventory.mismatch(inventoryRows,this.balances,state.accountBaseline,p,inventory.rates);check('FX_OWNERSHIP',!mismatch.length,'Ownership conciliado');
        check('FX_USDT_CAPITAL',state.bootstrapState!=='UNFUNDED'||d(this.balances.USDT?.free||0).gte(p.capitalUSDT),'USDT Spot libre suficiente');
      }catch(e){check(e.code||'FX_PRIVATE_ERROR',false,e.message);}
    }
    const target=CORE.map(asset=>({asset,target:p.inventoryTargets[asset],valueUSDT:p.capitalUSDT*p.inventoryTargets[asset],estimatedAmount:inventory.rates[asset]?p.capitalUSDT*p.inventoryTargets[asset]/inventory.rates[asset]:null}));
    const paths=this.market.graph?CORE.filter(a=>a!=='USDT').map(a=>({asset:a,paths:this.market.graph.paths(unwind?a:'USDT',unwind?'USDT':a).map(path=>path.map(e=>e.symbol))})):[];
    if(!unwind&&state.bootstrapState==='UNFUNDED')for(const market of paths){try{const quote=this.quoteConversion({from:'USDT',to:market.asset,amountUSDT:p.capitalUSDT*p.inventoryTargets[market.asset]},inventory,p);market.selected=quote.path.map(e=>e.symbol);market.estimatedCostBps=quote.costBps;target.find(i=>i.asset===market.asset).estimatedAmount=Number(quote.output);check('FX_PREPARATION_'+market.asset,true,'Preparación '+market.asset+' dentro de filtros y costos');}catch(error){check('FX_PREPARATION_'+market.asset,false,'Preparación '+market.asset+': '+error.code);}}
    return {mode:this.mode,capitalUSDT:p.capitalUSDT,bootstrapState:state.bootstrapState,revision:c.revision,target,markets:paths,checks,ready:checks.every(c=>c.ok),inventory,expiresAt:this.now()+30000,warning:this.mode==='LIVE'?'La preparación y las conversiones ejecutarán operaciones Spot reales con el capital FX autorizado.':'Fondos ficticios; mercado Spot público real.',unwind};
  }
  async start(body) {
    if(this.transition||this.busy||this.executor.busy)throw fault('FX_BUSY');this.transition=true;
    try {
      const preview=await this.preview({starting:true});if(body.confirm!==true||this.mode==='LIVE'&&body.confirmLive!==true)throw fault('FX_PLAY_CONFIRMATION_REQUIRED');
      if(body.revision!==preview.revision||Number(body.capitalUSDT)!==preview.capitalUSDT)throw fault('FX_PREVIEW_CHANGED');if(!preview.ready)throw fault('FX_PREFLIGHT_BLOCKED',preview.checks.filter(c=>!c.ok).map(c=>c.message).join('; '));
      this.p=(await this.config()).policy;this.stopRequested=false;await this.store.patch('EngineState',this.mode,{state:'STARTING',reason:null,startedAt:new Date()});
      const state=await this.store.get('EngineState',this.mode);
      if(state.bootstrapState==='UNFUNDED') {
        const baseline=this.mode==='LIVE'?Object.fromEntries(this.market.graph.assets.map(a=>[a,str(d(this.balances[a]?.total||0).sub(a==='USDT'?this.p.capitalUSDT:0))])):{};
        await this.store.fund(this.mode,this.p.capitalUSDT,baseline);
      }
      await this.bootstrap();if(this.stopRequested){await this.store.patch('EngineState',this.mode,{state:'STOPPED'});return this.snapshot();}
      await this.store.patch('EngineState',this.mode,{state:'RUNNING',reason:null});await this.notification('START',{mode:this.mode,capitalUSDT:this.p.capitalUSDT});this.schedule();return this.snapshot();
    }catch(error){await this.degrade(error.code||'FX_START_FAILED');throw error;}finally{this.transition=false;}
  }
  async bootstrap() {
    const state=await this.store.get('EngineState',this.mode);if(state.bootstrapState==='READY')return;
    const rebalance=await this.rebalance(true);const inventory=await this.inventory();
    if(inventory.items.filter(i=>CORE.includes(i.asset)).some(i=>Number(i.owned)<=0||Math.abs(i.deviation)>this.p.softBand))throw fault('FX_BOOTSTRAP_INCOMPLETE','El inventario quedó pendiente de preparación; no se reasigna capital.');
    await this.store.patch('EngineState',this.mode,{bootstrapState:'READY'});return rebalance;
  }
  quoteConversion(plan,inventory,p=this.p) {
    if(!this.market.graph||!(inventory.rates[plan.from]>0)||!(inventory.rates[plan.to]>0))throw fault('FX_REBALANCE_UNVALUED');
    const input=d(plan.amountUSDT).div(inventory.rates[plan.from]),choices=[];
    for(const path of this.market.graph.paths(plan.from,plan.to,2)){try{let amount=input,residualValue=d(0),spentUSDT=null;for(const edge of path){const symbol=this.market.graph.symbols.get(edge.symbol);
      if(this.mode==='LIVE'&&(symbol.permissionSets?.some(set=>!set.some(permission=>this.permissions?.includes(permission)))||symbol.allowedSelfTradePreventionModes&&!symbol.allowedSelfTradePreventionModes.includes('EXPIRE_TAKER')))throw fault('FX_SYMBOL_PERMISSION');
      const rate=this.executor.fees(this.mode,p)[edge.symbol]?.[edge.side];if(rate==null)throw fault('FX_FEES_UNAVAILABLE');
      const leg=math.planLeg(edge,amount,symbol,this.market.views().get(edge.symbol),p,rate,{now:this.now(),adverseBps:this.mode==='PAPER'?p.paperAdverseSlippageBps:0});if(!leg.full||d(leg.input).div(amount).lt(.5))throw fault('FX_DEPTH_INSUFFICIENT');spentUSDT??=d(leg.input).mul(inventory.rates[plan.from]);if(CORE.includes(edge.from))residualValue=residualValue.add(d(leg.inputResidual).mul(inventory.rates[edge.from]));amount=d(leg.output);
    }const outputValue=amount.mul(inventory.rates[plan.to]),value=outputValue.add(residualValue),cost=d(plan.amountUSDT).sub(value).div(spentUSDT).mul(10000);choices.push({path,input,output:amount,value,outputValue,spentUSDT,costBps:cost.toNumber()});}catch{}}
    if(!choices.length)throw fault('FX_REBALANCE_ROUTE_UNAVAILABLE');const allowed=choices.filter(c=>c.costBps<=p.maxRebalanceCostBps);if(!allowed.length)throw fault('FX_REBALANCE_COST_GUARD');allowed.sort((a,b)=>b.outputValue.cmp(a.outputValue)||a.costBps-b.costBps);return allowed[0];
  }
  async conversion(plan,{kind='REBALANCE',requestKey}={}) {
    const inventory=await this.inventory(),best=this.quoteConversion(plan,inventory);
    return this.executor.execute({mode:this.mode,route:{assets:[plan.from,...best.path.map(e=>e.to)],legs:best.path},input:best.input,kind,expected:{costBps:best.costBps,output:str(best.output)},policy:this.p,valuation:inventory.rates,requestKey});
  }
  async rebalance(bootstrap=false) {
    if(!bootstrap&&this.now()-this.lastRebalance<this.p.rebalanceCooldownMs)return null;this.lastRebalance=this.now();
    let inventory=await this.inventory(),plan=Inventory.rebalancePlan(inventory,this.p,{bootstrap});if(!plan)return null;
    const rebalance=await this.store.create('Rebalance',{id:randomUUID(),mode:this.mode,kind:bootstrap?'BOOTSTRAP':'AUTOMATIC',status:'RUNNING',reason:plan.reason,before:inventory,target:this.p.inventoryTargets,cycles:{ids:[]}});let cost=d(0);const ids=[];
    try {for(let count=0;count<6&&plan&&!this.stopRequested;count++){
      const cycle=await this.conversion(plan,{kind:bootstrap?'BOOTSTRAP':'REBALANCE',requestKey:`rebalance:${rebalance.id}:${count}`});ids.push(cycle.id);cost=cost.sub(cycle.actual?.netPnlUSDT||0);if(!CLOSED.has(cycle.status))throw fault('FX_REBALANCE_RECOVERY_REQUIRED');
      inventory=await this.inventory();plan=Inventory.rebalancePlan(inventory,this.p,{bootstrap});if(bootstrap&&inventory.items.filter(i=>CORE.includes(i.asset)).every(i=>Math.abs(i.deviation)<.02))break;
    }
      await rebalance.update({status:'COMPLETED',after:inventory,cycles:{ids},costUSDT:str(cost),costBps:Number(rebalance.before.equityUSDT)>0?cost.div(rebalance.before.equityUSDT).mul(10000).toNumber():0});if(!bootstrap)await this.notification('REBALANCE',plain(rebalance));return rebalance;
    }catch(error){await rebalance.update({status:'BLOCKED',after:await this.inventory(),cycles:{ids},costUSDT:str(cost)});if(error.code==='FX_REBALANCE_RECOVERY_REQUIRED')throw error;await this.store.incident(this.mode,error.code||'FX_REBALANCE_ERROR',{reason:plan?.reason},null,'WARNING');if(bootstrap)throw error;return rebalance;}
  }
  schedule() { if(this.closed||this.tickTimer||this.now()-this.lastEvaluation<250)return;this.tickTimer=setTimeout(()=>{this.tickTimer=null;void this.tick().catch(e=>this.degrade(e.code||'FX_TICK_ERROR')).catch(()=>{});},100);this.tickTimer.unref?.(); }
  async tick() {
    if(this.closed||this.busy||this.transition||this.executor.busy||this.stopRequested||!this.leaseReady())return;this.busy=true;
    try {
      const state=await this.store.get('EngineState',this.mode);if(state.state!=='RUNNING')return;this.lastEvaluation=this.now();
      await this.guard(this.mode,this.p,{kind:'ARBITRAGE'});const stats=await this.store.statistics(this.mode,this.now());if(Number(stats.dailyCapitalResultUSDT)<=-this.p.maxDailyLossUSDT)throw fault('FX_DAILY_LOSS_GUARD');const inventory=await this.inventory();if(!inventory.valuationComplete)throw fault('FX_INVENTORY_UNVALUED');
      const fees=this.executor.fees(this.mode,this.p),candidates=[],books=this.market.views();
      for(const route of this.market.graph.routes){const asset=route.assets[0],available=inventory.items.find(i=>i.asset===asset)?.available||0,rate=inventory.rates[asset];if(!(rate>0))continue;
        const usd=Math.min(Number(available)*rate,this.p.maxCycleNotional,this.p.capitalUSDT*this.p.maxCapitalPctPerCycle/100);if(usd<=0)continue;
        const op=math.executableOpportunity(route,d(usd).div(rate),this.market.graph,books,this.p,fees,this.now(),this.mode);op.expectedNetPnlUSDT=op.expectedNetPnl?str(d(op.expectedNetPnl).mul(rate)):null;
        if(op.eligible&&Number(op.expectedNetPnlUSDT)<this.p.minimumExpectedProfit){op.eligible=false;op.reason='FX_MINIMUM_PROFIT';}
        if(op.eligible&&!Inventory.allowsCycle(inventory,op,this.p)){op.eligible=false;op.reason='FX_INVENTORY_HARD_GUARD';}
        const row=await this.opportunities.observe(this.mode,op,this.p,inventory,books,this.now());if(op.eligible&&row&&row.status==='ELIGIBLE')candidates.push({op,row,preference:Inventory.preference(inventory,op)});
      }
      candidates.sort((a,b)=>Math.abs(b.op.netEdgeBps-a.op.netEdgeBps)<=5?b.preference-a.preference:b.op.netEdgeBps-a.op.netEdgeBps);
      await this.opportunities.expire(this.now());
      const chosen=candidates.find(c=>c.row.status==='ELIGIBLE');
      if(chosen&&!this.stopRequested){const {op,row}=chosen;await row.update({status:'EXECUTION_STARTED',size:op.executableSize,grossEdgeBps:op.grossEdgeBps,netEdgeBps:op.netEdgeBps,expectedNetPnl:op.expectedNetPnl,evidence:{...evidence(op,this.p,inventory,books),materialHistory:row.evidence.materialHistory}});
        let cycle;try{cycle=await this.executor.execute({mode:this.mode,route:op.route,input:op.startAmount,expected:{...row.evidence,netPnlUSDT:op.expectedNetPnlUSDT},policy:this.p,valuation:inventory.rates,opportunityId:row.id,requestKey:'opportunity:'+row.id});}catch(error){await this.opportunities.terminal(row,'INVALIDATED',error.code||'FX_EXECUTION_ERROR',this.now());throw error;}
        await this.opportunities.terminal(row,cycle.status==='COMPLETED'?'EXECUTED':'INVALIDATED',cycle.status,this.now());
        if(!CLOSED.has(cycle.status))throw fault('FX_RECOVERY_REQUIRED');if(this.mode==='LIVE'&&cycle.status==='COMPLETED')await this.notification('CYCLE',plain(cycle));
      }else if(!this.stopRequested)await this.rebalance();
    }finally{this.busy=false;}
  }
  async stop() {
    this.stopRequested=true;await this.store.patch('EngineState',this.mode,{state:'STOPPING',reason:'USER_STOP'});
    while(this.busy||this.transition||this.executor.busy)await new Promise(r=>setTimeout(r,50));
    const pending=await this.incomplete();await this.store.patch('EngineState',this.mode,{state:pending.length?'DEGRADED':'STOPPED',reason:pending.length?'FX_RECOVERY_REQUIRED':null});await this.notification('STOP',{mode:this.mode,pending:pending.length});return this.snapshot();
  }
  async degrade(code) {
    if(this.closed)return;
    const state=await this.store.get('EngineState',this.mode).catch(()=>null);if(!state)return;if(state.state==='DEGRADED'&&state.reason===code)return;
    await state.update({state:state.state==='STOPPED'?'STOPPED':'DEGRADED',reason:code});
    if(state.state==='DEGRADED'){await this.store.incident(this.mode,code,{component:'FX'},null,['FX_BOOK_STALE','FX_MARKET_UNAVAILABLE'].includes(code)?'WARNING':'CRITICAL');await this.notification('DEGRADED',{mode:this.mode,reason:code});}
  }
  async maintenance() { if(this.closed)return;await this.opportunities.expire();if(!this.leaseReady())return;
    if(!this.busy&&!this.transition&&!this.executor.busy){this.busy=true;try{const pending=await this.incomplete();if(pending.length&&this.market.snapshot(this.p).healthy){try{if(this.mode==='LIVE')await this.refreshPrivate(this.p,{force:true});await this.executor.restart(this.mode);}catch(e){await this.degrade(e.code||'FX_RECONCILIATION_FAILED');}}}finally{this.busy=false;}
    }
    this.schedule();
  }
  async reconcile(body) {
    if(this.busy||this.transition||this.executor.busy)throw fault('FX_BUSY');this.transition=true;
    try {const state=await this.store.get('EngineState',this.mode);if(!['DEGRADED','STOPPED'].includes(state.state))throw fault('FX_MUST_STOP');
      if(this.mode==='LIVE')await this.refreshPrivate(this.p,{force:true});await this.executor.restart(this.mode,{recover:false});
      for(const cycle of await this.incomplete())if((await this.store.rows('Order',{cycleId:cycle.id},{limit:30})).some(o=>!o.accounted&&o.status!=='REJECTED'))throw fault('FX_PENDING_EXECUTION');
      const inventory=await this.inventory();if(this.mode==='LIVE'){
        const rows=await this.store.rows('Inventory',{mode:this.mode},{limit:40});if(rows.some(r=>d(this.balances[r.asset]?.total||0).lt(r.owned)))throw fault('FX_OWNED_BALANCE_MISSING');
        const mismatches=Inventory.mismatch(rows,this.balances,state.accountBaseline,this.p,inventory.rates);
        if(mismatches.length){if(body.confirmation!=='RECONCILE FX')throw fault('FX_MISMATCH_ACK_REQUIRED','Confirme RECONCILE FX para registrar los movimientos externos.');
          await state.update({accountBaseline:Object.fromEntries(this.market.graph.assets.map(a=>[a,str(d(this.balances[a]?.total||0).sub(rows.find(r=>r.asset===a)?.owned||0))]))});
          await this.store.create('LedgerEvent',{id:randomUUID(),mode:this.mode,type:'EXTERNAL_BASELINE_ACKNOWLEDGED',evidence:{items:mismatches}});
        }
      }
      await this.executor.restart(this.mode);if((await this.incomplete()).length)throw fault('FX_PENDING_EXECUTION');
      for(const incident of await this.store.rows('Incident',{mode:this.mode,status:'OPEN'},{limit:1000}))await incident.update({status:'RESOLVED',resolvedAt:new Date()});
      await state.update({state:'STOPPED',reason:null});await this.notification('RECOVERED',{mode:this.mode});return this.snapshot();
    }finally{this.transition=false;}
  }
  async unwind(body) {
    if(this.busy||this.transition||this.executor.busy)throw fault('FX_BUSY');this.transition=true;
    try {const state=await this.store.get('EngineState',this.mode);if(state.state!=='STOPPED'||(await this.incomplete()).length)throw fault('FX_MUST_STOP');
      const config=await this.config();if(body.confirmation!=='UNWIND FX'||body.revision!==config.revision||this.mode==='LIVE'&&body.confirmLive!==true)throw fault('FX_UNWIND_CONFIRMATION_REQUIRED');
      this.stopRequested=false;let inventory=await this.inventory();const before=inventory,operations=[];
      for(const item of inventory.items.filter(i=>i.asset!=='USDT'&&Number(i.available)>0))try{const cycle=await this.conversion({from:item.asset,to:'USDT',amountUSDT:Number(item.valueUSDT)},{kind:'UNWIND',requestKey:'unwind:'+body.requestId+':'+item.asset});operations.push(cycle.id);if(!CLOSED.has(cycle.status))throw fault('FX_RECOVERY_REQUIRED');}catch(error){if(this.executor.isDust(item.asset,item.available,this.p))continue;throw error;}
      inventory=await this.inventory();const costs=(await this.store.rows('Cycle',{id:operations},{limit:30})).reduce((s,c)=>s-Number(c.actual?.netPnlUSDT||0),0);await this.store.create('Rebalance',{id:randomUUID(),mode:this.mode,kind:'UNWIND',reason:'USER_CONFIRMED',status:'COMPLETED',before,after:inventory,cycles:{ids:operations},costUSDT:costs,costBps:Number(before.equityUSDT)>0?costs/Number(before.equityUSDT)*10000:0});
      // Ownership remains allocated after conversion. This action does not silently release capital or erase its ledger.
      await state.update({bootstrapState:'PREPARING'});return this.snapshot();
    }catch(e){await this.degrade(e.code||'FX_UNWIND_FAILED');throw e;}finally{this.transition=false;}
  }
  async snapshot() {
    const config=await this.config(),state=await this.store.get('EngineState',this.mode),inventory=await this.inventory(config.policy),statistics=await this.store.statistics(this.mode,this.now());
    const [opportunities,cycles,rebalances,incidents]=await Promise.all(['Opportunity','Cycle','Rebalance','Incident'].map(name=>this.store.rows(name,{mode:this.mode},{limit:30})));
    return {...config,state:state.state,reason:state.reason,bootstrapState:state.bootstrapState,authorizedCapital:state.authorizedCapital,marketHealth:this.market.snapshot(config.policy),privateHealth:this.mode==='LIVE'?this.adapter.health.private:'NOT_REQUIRED',inventory,fairValue:this.market.graph?math.fairValue(this.market.graph,this.market.views(),config.policy,this.now()):[],opportunities:opportunities.map(plain),cycles:cycles.map(plain),lastRebalance:plain(rebalances[0])||null,incidents:incidents.map(plain),pendingCycles:(await this.incomplete()).length,graph:this.market.graph?.view()||null,transition:this.transition||this.executor.busy||this.busy,statistics,accounting:{netPnlUSDT:statistics.netPnlUSDT,scope:'ALL_CLOSED_ARBITRAGE_CYCLES',totalCapitalResultUSDT:inventory.valuationComplete?Number(inventory.equityUSDT)-Number(state.authorizedCapital):null}};
  }
  async notification(type,data) { try { const inventoryState=type==='CYCLE'?(await this.inventory()).items.filter(i=>CORE.includes(i.asset)).map(i=>({asset:i.asset,pct:i.pct,band:i.band})):undefined;await this.notify(type,{...plain(data),mode:this.mode,inventoryState}); }catch{} }
  async shutdown() { this.closed=true;this.stopRequested=true;clearInterval(this.maintenanceTimer);clearTimeout(this.tickTimer);while(this.busy||this.transition||this.executor.busy)await new Promise(r=>setTimeout(r,50));this.market.stop(); }
}
module.exports=FxEngine;
