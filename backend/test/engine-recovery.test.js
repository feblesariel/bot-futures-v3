// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "telegram-simple": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers'),Notifications=service('operational-notifications'),{formatNotification}=service('notification-formatters'),{Op}=require('sequelize');
    const render=text=>text.replace(/<\/?b>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
    function fixture() {
      let now=Date.now();const sent=[],events=[],positions=[],orders=[],fills=[],bot={mode:'LIVE',settlementAsset:'USDT',state:'DEGRADED'};
      const matches=(e,w)=>{
        if(w.type && e.type!==w.type || w.mode && e.mode!==w.mode)return false;
        const compare=c=>e.metadata[c.attribute.path.split('.').at(-1)]===c.logic;
        const and=w[Op.and];if(and && !(Array.isArray(and)?and.every(compare):compare(and)))return false;
        const or=w[Op.or];return !or || or.some(compare);
      };
      resetModels({sequelize:{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>({})},
        FinancialAccount:{findOne:async()=>({accountKey:'LIVE:USDT',startedAt:new Date(now-1)})},
        TelegramConfiguration:{findOne:async()=>({notificationPreferences:{}})},
        Event:{max:async(_f,{where})=>events.filter(e=>matches(e,where)).at(-1)?.id??null,findByPk:async id=>events.find(e=>e.id===id),findOne:async({where})=>events.filter(e=>matches(e,where)).at(-1)||null,findAll:async({where})=>events.filter(e=>matches(e,where)),create:async data=>{const e=row({...data,id:events.length+1,createdAt:new Date(now)});events.push(e);return e;}},
        Position:{findAll:async()=>positions,findOne:async()=>positions.find(p=>p.status==='OPEN_PROTECTED')||null,findByPk:async id=>positions.find(p=>p.id===id)},
        Order:{findAll:async()=>orders},Fill:{findAll:async()=>fills}});
      const engine={config:async()=>bot,execution:{lock:false},market:{fresh:()=>false},marketReady:()=>false,currentLiveSafety:()=>({state:'CONFIRMED'}),positionView:p=>p};
      const n=new Notifications(engine,{send:async(text,options)=>{assert.equal(options.parseMode,'HTML');sent.push(render(text));return {ok:true};}},{now:()=>now});
      return {n,engine,bot,sent,events,positions,orders,fills,advance:ms=>now+=ms,now:()=>now};
    }
    const data={mode:'LIVE',settlementAsset:'USDT',reason:'MARKET_WS_STALE',market:true};
    test('important problem is emitted once after grace, one recovery, cooldown and restart retain deduplication',async()=>{
      const f=fixture();await f.n.incident('market',data);
      for(let i=0;i<20;i++)await f.n.incident('market',data);
      assert.equal(f.sent.length,0);f.advance(10001);await f.n.incident('market',data);await f.n.incident('market',data);
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/Datos de mercado insuficientes/);
      const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      await restart.incident('market',data);assert.equal(f.sent.length,1);
      await restart.incident('market',{...data,normalOperation:true},{recovered:true});await restart.incident('market',data,{recovered:true});
      assert.equal(f.sent.length,2);assert.match(f.sent[1],/OPERACIÓN NORMAL/);
      assert.match(f.sent[1],/Incidente: 10 s/);
      await restart.incident('market',data);f.advance(11000);await restart.incident('market',data);assert.equal(f.sent.length,2);
    });
    test('micro incident has neither alert nor recovery; safety critical incident alerts immediately',async()=>{
      const f=fixture();await f.n.incident('market',data);f.advance(10);await f.n.incident('market',data,{recovered:true});
      assert.equal(f.sent.length,0);
      await f.n.incident('lease',{...data,market:false,reason:'LEASE_LOST'},{immediate:true,type:'CRITICAL'});assert.equal(f.sent.length,1);
    });
    test('ambiguous Telegram delivery does not retry or duplicate across sweep/restart',async()=>{
      const f=fixture();let posts=0;f.n.telegram.send=async()=>{posts++;throw Error('timeout after acceptance');};
      await f.n.incident('lease',{...data,market:false,reason:'LEASE_LOST'},{immediate:true,type:'CRITICAL'});
      await f.n.incident('lease',data);await f.n.flushIncident(f.events.find(e=>e.type==='TELEGRAM_INCIDENT'));
      assert.equal(posts,1);assert.equal(f.events.find(e=>e.type==='TELEGRAM_DELIVERY').metadata.status,'DELIVERY_UNCONFIRMED');
    });
    function trade(f) {
      const p=row({id:1,mode:'LIVE',managedByBot:true,symbol:'XPLUSDT',settlementAsset:'USDT',strategy:'TREND_PULLBACK',side:'SHORT',status:'OPEN_PROTECTED',quantity:100,remainingQuantity:100,entryPrice:.09111,stopPrice:.09301,currentStop:.09301,targetPrice:.08769,initialRiskUsd:.19,
        fees:.01,grossPnl:0,netPnl:-.01,funding:0,openedAt:new Date(f.now()+1),updatedAt:new Date(f.now()+1),
        leverage:3,notional:9.111,margin:3.037,policySnapshot:{riskProfile:'AGGRESSIVE'},
        thesis:{initialExecution:{entryPrice:.09111,quantity:100,notional:9.111,margin:3.037,leverage:3,riskUsd:.19,source:'CONFIRMED_BINANCE_FILL'},opportunity:{score:63.4,expectedRR:2},
          executionState:{fillConfirmed:true,protectionsConfirmed:true,historicalFillState:'CONFIRMED'},commissionAccounting:{status:'VALUED'}}});
      f.positions.push(p);f.orders.push({id:1,kind:'ENTRY',filledQuantity:100});f.fills.push({id:1,orderId:1,quantity:100,price:.09111,commission:.01,commissionAsset:'USDT',realizedPnl:0,executedAt:p.openedAt});return p;
    }
    test('one opening and one message per actual partial; no stop/score/opportunity noise or guessed partial net',async()=>{
      const f=fixture(),p=trade(f);await f.n.observePosition(p);await f.n.observePosition(p);
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/^🔴 XPLUSDT · SHORT/);assert.match(f.sent[0],/Retroceso en tendencia/);assert.doesNotMatch(f.sent[0],/🟢/);
      assert.match(f.sent[0],/Nocional: 9,11 USDT/);assert.match(f.sent[0],/Margen: 3,04 USDT/);assert.match(f.sent[0],/Apalancamiento: 3×/);
      assert.match(f.sent[0],/Riesgo: 0,19 USDT/);assert.match(f.sent[0],/R:R: 1,80/);
      assert.doesNotMatch(f.sent[0],/UUID|orderId|clientOrderId|fingerprint|3\.2|Score/);
      f.orders.push({id:2,kind:'PARTIAL',createdAt:new Date(f.now()+2)});f.fills.push({id:2,orderId:2,quantity:33,price:.09,commission:.01,commissionAsset:'USDT',realizedPnl:.1,executedAt:new Date(f.now()+2)});
      p.remainingQuantity=67;p.notional=6.10437;p.margin=2.03479;p.fees=.02;p.grossPnl=.1;p.netPnl=.08;
      await f.n.observePosition(p);await f.n.observePosition(p);
      assert.equal(f.sent.length,2);assert.match(f.sent[1],/Parcial 33 %/);assert.match(f.sent[1],/Restante: 67 %/);
      assert.match(f.sent[1],/Salida: 0,09/);assert.match(f.sent[1],/Nocional restante: 6,10 USDT/);assert.match(f.sent[1],/Margen restante: 2,03 USDT/);
      assert.doesNotMatch(f.sent[1],/Resultado parcial:|R realizado:|🟢/);
      for(const type of ['STOPPED','PAUSE','OPPORTUNITY','SCORE','RECONCILIATION'])assert.equal(formatNotification(type,{position:p}),null);
    });
    test('close waits for canonical accounting, survives observer restart, sends confirmed NET exactly once',async()=>{
      const f=fixture(),p=trade(f);f.orders.push({id:2,kind:'CLOSE',createdAt:new Date(f.now()+2)});
      f.fills.push({id:2,orderId:2,quantity:100,price:.09,commission:.01,commissionAsset:'USDT',realizedPnl:.23,executedAt:new Date(f.now()+2)});
      Object.assign(p,{status:'CLOSED',remainingQuantity:0,closedAt:new Date(f.now()+2),closeReason:'TAKE_PROFIT',grossPnl:.23,fees:.02,funding:0,netPnl:.21,realizedR:1.95});
      Object.assign(p.thesis.executionState,{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED'});p.thesis.commissionAccounting.status='PENDING';
      await f.n.observePosition(p);assert.equal(f.sent.length,0);assert.equal(f.events.find(e=>e.type==='TELEGRAM_PENDING').metadata.state,'WAITING');
      f.advance(20000);const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      p.thesis.commissionAccounting.status='VALUED';await restart.sweep();await restart.sweep();
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/^✅ XPLUSDT · CERRADA CON GANANCIA/);
      assert.match(f.sent[0],/Motivo: Take Profit/);assert.match(f.sent[0],/Neto: \+0,21 USDT/);assert.match(f.sent[0],/R: \+1,95/);
      assert.equal(f.events.find(e=>e.type==='TELEGRAM_PENDING').metadata.state,'DONE');
    });
    test('STARTING, incomplete/reconciling transitions and scanner/internal events never notify',async()=>{
      const f=fixture();
      for(const type of ['SCANNER_DONE','OPPORTUNITY_CREATED','RECONCILIATION_CONFIRMED'])await f.n.onEvent({type,metadata:{},mode:'LIVE'});
      for(const to of ['STARTING','STOPPED','PAUSED','RECONCILING'])await f.n.onEvent({type:'ENGINE_STATE_CHANGED',metadata:{to},mode:'LIVE'});
      assert.equal(f.sent.length,0);assert.equal(f.events.length,0);
    });
    test('START only after RUNNING preparation finishes; lifecycle is once per durable transition, including restart',async()=>{
      const f=fixture(),context={policy:{...require('./helpers').currentPolicy(),allocatedCapital:97.83,riskProfile:'AGGRESSIVE',maxRiskPerTradePct:1},analyzedMarkets:100,activeWatch:25};
      await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital:97.82});
      const e={id:100,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'STARTING',to:'RUNNING',notificationContext:context}};
      f.bot.state='RUNNING';f.engine.starting=true;await f.n.onEvent(e);assert.equal(f.sent.length,0);
      f.engine.starting=false;await f.n.sweep();await f.n.onEvent(e);assert.equal(f.sent.length,1);
      assert.match(f.sent[0],/LIVE ACTIVO/);assert.match(f.sent[0],/Capital operativo: 97,82 USDT/);
      assert.match(f.sent[0],/Perfil: Agresivo/);assert.match(f.sent[0],/Riesgo\/trade: 1,00 %/);assert.match(f.sent[0],/Scanner: 100 mercados\nWatch: 25/);
      const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      await restart.onEvent(e);assert.equal(f.sent.length,1);
      f.bot.state='PAUSED';await restart.onEvent({id:101,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'RUNNING',to:'PAUSED',notificationContext:context}});
      await restart.onEvent({id:101,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'RUNNING',to:'PAUSED',notificationContext:context}});
      assert.equal(f.sent.length,2);assert.match(f.sent[1],/PAUSADO/);assert.match(f.sent[1],/Posiciones abiertas: 0/);
    });
    test('STOP shows canonical capital and protection only when confirmed; automatic recovery is not another START',async()=>{
      const f=fixture();trade(f);f.engine.reconcileTimer={};f.bot.state='STOPPED';
      await f.n.onEvent({id:200,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'RUNNING',to:'STOPPED',notificationContext:{policy:{...require('./helpers').currentPolicy(),allocatedCapital:97.83}}}});
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/continúan administradas/);assert.match(f.sent[0],/Posiciones abiertas: 1/);
      f.bot.state='RUNNING';await f.n.onEvent({id:201,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'DEGRADED',to:'RUNNING',reason:'AUTO_RECOVERY'}});
      assert.equal(f.sent.length,1,'automatic recovery only notifies a previously alerted incident');
    });
    for (const [code,gross,net,rr,header,motive] of [
      ['TAKE_PROFIT',.23,.21,1.95,'✅','Take Profit'],['STOP_LOSS',-.45,-.47,-1.04,'❌','Stop Loss'],
      ['BREAK_EVEN',0,-.02,-.04,'⚪','Punto de equilibrio'],['MANUAL_BINANCE_CLOSE',.16,.14,.88,'🔵','Salida realizada desde Binance.'],
      ['SAFETY_FLATTEN_POST_FILL_RISK',.01,-.01,-.05,'⚠️','R:R fuera del mínimo permitido'],
    ]) test('canonical close '+code+' is one concise message, no reconstruction or repeat after restart',async()=>{
      const f=fixture(),p=trade(f);
      f.orders.push({id:2,kind:'CLOSE'});f.fills.push({id:2,orderId:2,quantity:100,price:.09,commission:.01,commissionAsset:'USDT',realizedPnl:gross,executedAt:new Date(f.now()+2000)});
      Object.assign(p,{status:'CLOSED',remainingQuantity:0,closedAt:new Date(f.now()+2000),closeReason:code,exitPrice:.09,grossPnl:gross,fees:.02,netPnl:net,realizedR:rr});
      Object.assign(p.thesis.executionState,{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED'});
      p.thesis.postFillRisk={accepted:code!=='SAFETY_FLATTEN_POST_FILL_RISK',violations:['INVALID_TARGET_OR_RR']};
      await f.n.observePosition(p);assert.equal(f.sent.length,1);assert.ok(f.sent[0].startsWith(header));assert.ok(f.sent[0].includes(motive));
      assert.ok(f.sent[0].includes('Neto: '+(net>0?'+':'')+net.toFixed(2).replace('.',',')+' USDT'));assert.doesNotMatch(f.sent[0],/🟢/);
      assert.ok(f.sent[0].split('\n').length<=14);assert.doesNotMatch(f.sent[0],/UUID|clientOrderId|fingerprint|raw JSON/);
      const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      await restart.observePosition(p);assert.equal(f.sent.length,1);
    });
    test('watch-only stale waits for impact grace, explains selective exclusion, and recovers only if alerted',async()=>{
      const f=fixture();f.engine.market.snapshot=()=>({watched:['ACEUSDT','BTCUSDT'],globalBlocked:false,globalFresh:true});
      f.bot.state='RUNNING';f.engine.marketReady=()=>true;await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital:97.82});
      const e={type:'MARKET_SYMBOL_STALE',mode:'LIVE',metadata:{symbol:'ACEUSDT'}};
      await f.n.onEvent(e);assert.equal(f.sent.length,0);f.advance(10001);await f.n.sweep();
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/ACEUSDT · DATOS NO ACTUALIZADOS/);assert.match(f.sent[0],/El resto del bot continúa operativo/);
      assert.doesNotMatch(f.sent[0],/protecciones nativas/);
      await f.n.onEvent({...e,type:'MARKET_SYMBOL_RECOVERED'});await f.n.onEvent({...e,type:'MARKET_SYMBOL_RECOVERED'});
      assert.equal(f.sent.length,2);assert.match(f.sent[1],/ACEUSDT · DATOS RECUPERADOS/);
    });
    test('presentation never claims other entries are operational while paused or blocked by canonical risk',async()=>{
      const f=fixture();f.engine.marketReady=()=>true;f.bot.state='RUNNING';
      await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital:97.82});assert.equal(f.n.normalOperation(f.bot),true);
      f.bot.state='PAUSED';assert.equal(f.n.normalOperation(f.bot),false);
      f.bot.state='RUNNING';await f.n.riskTransition(f.bot,{state:'RISK_LOCKED',riskLockReason:'INSUFFICIENT_CAPITAL'});
      assert.equal(f.n.normalOperation(f.bot),false);
      f.advance(31000);assert.equal(f.n.normalOperation(f.bot),false,'old financial observations do not authorize a normal-operation claim');
    });
    test('opening and partial remain deduplicated across observer restart',async()=>{
      const f=fixture(),p=trade(f);await f.n.observePosition(p);
      f.orders.push({id:2,kind:'PARTIAL'});f.fills.push({id:2,orderId:2,quantity:33,price:.09,commission:.01,commissionAsset:'USDT',realizedPnl:.1,executedAt:new Date(f.now()+2)});
      Object.assign(p,{remainingQuantity:67,notional:6.10437,margin:2.03479,grossPnl:.1,fees:.02,netPnl:.08});await f.n.observePosition(p);
      const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      await restart.observePosition(p);await restart.observePosition(p);assert.equal(f.sent.length,2);
      assert.equal(f.events.filter(e=>e.type==='TELEGRAM_DELIVERY').length,2);
    });
    test('confirmed partial with fees awaiting valuation still reports the fill without inventing net PnL',async()=>{
      const f=fixture(),p=trade(f);f.n.baselineOpen.add(p.id);
      f.orders.push({id:2,kind:'PARTIAL'});f.fills.push({id:2,orderId:2,quantity:33,price:.09,commission:null,commissionAsset:'BNB',realizedPnl:.1,executedAt:new Date(f.now()+2)});
      p.remainingQuantity=67;p.thesis.commissionAccounting.status='PENDING';
      await f.n.observePosition(p);assert.equal(f.sent.length,1);assert.match(f.sent[0],/Parcial 33 %/);
      assert.doesNotMatch(f.sent[0],/Resultado parcial|R realizado|Comisiones|Funding/);
    });
    test('closure remains pending until canonical realized R is available',async()=>{
      const f=fixture(),p=trade(f);f.orders.push({id:2,kind:'CLOSE'});
      f.fills.push({id:2,orderId:2,quantity:100,price:.09,commission:.01,commissionAsset:'USDT',realizedPnl:.23,executedAt:new Date(f.now()+2)});
      Object.assign(p,{status:'CLOSED',remainingQuantity:0,closedAt:new Date(f.now()+2),closeReason:'TAKE_PROFIT',grossPnl:.23,fees:.02,netPnl:.21,realizedR:null});
      Object.assign(p.thesis.executionState,{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED'});
      await f.n.observePosition(p);assert.equal(f.sent.length,0);p.realizedR=1.95;
      await f.n.observePosition(p);assert.equal(f.sent.length,1);assert.match(f.sent[0],/R: \+1,95/);
    });
    test('normal capital evolution is silent but a sustained canonical insolvency emits one capital alert',async()=>{
      const f=fixture();
      for(const operatingCapital of [100,99.8,95])await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital});
      assert.equal(f.sent.length,0);
      const risk={state:'RISK_LOCKED',riskLockReason:'INSUFFICIENT_CAPITAL',operatingCapital:0};
      await f.n.riskTransition(f.bot,risk);assert.equal(f.sent.length,0);f.advance(10001);
      for(let i=0;i<10;i++)await f.n.riskTransition(f.bot,risk);
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/Trading Bot V3 · CAPITAL/);assert.match(f.sent[0],/Capital operativo: 0,00 USDT/);
      await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital:95});assert.equal(f.sent.length,2);
    });
    test('canonical daily/weekly/drawdown locks notify while ordinary capacity limits remain silent',async()=>{
      for(const reason of ['DAILY_LOSS','WEEKLY_LOSS','MAX_DRAWDOWN']) {
        const f=fixture();await f.n.riskTransition(f.bot,{state:'RISK_LOCKED',riskLockReason:reason,operatingCapital:95});
        await f.n.riskTransition(f.bot,{state:'RISK_LOCKED',riskLockReason:reason,operatingCapital:95});
        assert.equal(f.sent.length,1);assert.match(f.sent[0],/LÍMITE DE RIESGO/);assert.doesNotMatch(f.sent[0],/DAILY_LOSS|WEEKLY_LOSS|MAX_DRAWDOWN/);
      }
      const f=fixture();for(const riskLockReason of ['MAX_POSITIONS','MAX_V3_OPEN_RISK','MAX_TOTAL_OPEN_RISK'])await f.n.riskTransition(f.bot,{state:'RISK_LOCKED',riskLockReason});
      assert.equal(f.sent.length,0);
    });
    test('one serious Binance verification incident covers changing internal reconciliation codes',async()=>{
      const f=fixture();f.bot.state='RECONCILING';
      const event={type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'RUNNING',to:'RECONCILING',reason:'RECONCILIATION_REQUIRED'}};
      await f.n.onEvent(event);assert.equal(f.sent.length,0);f.advance(10001);
      for(const errorCode of ['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN','RECONCILIATION_FAILED'])await f.n.onEvent({...event,metadata:{from:'RECONCILING',to:'DEGRADED',reason:errorCode}});
      assert.equal(f.sent.length,1);assert.match(f.sent[0],/VERIFICANDO BINANCE/);
      assert.equal(f.events.filter(e=>e.type==='TELEGRAM_INCIDENT').length,1);
      assert.doesNotMatch(f.sent[0],/RECONCILIATION_REQUIRED|ORDER_UNCERTAIN|EXECUTION_STATE_UNKNOWN/);
    });
    test('failed or ambiguous alert cannot generate a recovery, including legacy notified markers',async()=>{
      const f=fixture();let posts=0;f.n.telegram.send=async()=>{posts++;return {ok:false};};
      await f.n.incident('failed',data,{immediate:true,type:'CRITICAL'});
      const incident=f.events.find(e=>e.type==='TELEGRAM_INCIDENT');assert.equal(incident.metadata.notified,false);assert.equal(incident.metadata.alertAttempted,true);
      await f.n.incident('failed',data,{immediate:true,type:'CRITICAL'});assert.equal(posts,1);
      incident.metadata.notified=true;await f.n.incident('failed',{...data,normalOperation:true},{recovered:true});assert.equal(posts,1);
      assert.equal(incident.metadata.recoveryPending,false);
    });
    test('new reconciliation grouping reuses the already-notified legacy incident after restart',async()=>{
      const f=fixture();await f.n.incident('problem:LIVE:USDT:ORDER_UNCERTAIN:global',{mode:'LIVE',settlementAsset:'USDT',reason:'ORDER_UNCERTAIN'},{immediate:true,type:'CRITICAL'});
      assert.equal(f.sent.length,1);const original=f.events.find(e=>e.type==='TELEGRAM_INCIDENT');
      const restart=new Notifications(f.engine,{send:async text=>{f.sent.push(render(text));return {ok:true};}},{now:f.now});
      await restart.onEvent({type:'LIVE_RECONCILIATION_TIMEOUT',mode:'LIVE',metadata:{}});
      assert.equal(f.sent.length,1);assert.equal(f.events.filter(e=>e.type==='TELEGRAM_INCIDENT').length,1);
      assert.equal(original.metadata.key,'problem:LIVE:USDT:reconciliation:global');
    });
    test('deferred RUNNING notification refreshes operating capital without using assigned capital',async()=>{
      const f=fixture();f.bot.state='RUNNING';f.engine.starting=true;
      await f.n.onEvent({id:501,type:'ENGINE_STATE_CHANGED',mode:'LIVE',metadata:{from:'STARTING',to:'RUNNING',notificationContext:{policy:{...require('./helpers').currentPolicy(),allocatedCapital:100}}}});
      assert.equal(f.sent.length,0);await f.n.riskTransition(f.bot,{state:'NORMAL',operatingCapital:96.47});
      f.engine.starting=false;await f.n.sweep();assert.equal(f.sent.length,1);
      assert.match(f.sent[0],/Capital operativo: 96,47 USDT/);assert.doesNotMatch(f.sent[0],/Capital asignado|100,00/);
    });
  },
  "telegram-close-accounting": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers'),Notifications=service('operational-notifications');
    const {fundingResult}=service('accounting'),{projectPositionHistory}=service('position-history'),{Op}=require('sequelize');
    function matches(value,where={}) {
      if(where.attribute?.path)return matches(where.attribute.path.split('.').reduce((v,k)=>v?.[k],value),where.logic);
      if(Array.isArray(where))return where.includes(value);
      if(where===null || typeof where!=='object' || where instanceof Date)return value===where;
      return Reflect.ownKeys(where).every(key=>{
        const expected=where[key];
        if(key===Op.and)return (Array.isArray(expected)?expected:[expected]).every(w=>matches(value,w));
        if(key===Op.or)return expected.some(w=>matches(value,w));
        if(key===Op.gte)return value>=expected;
        if(key===Op.lte)return value<=expected;
        if(key===Op.gt)return value>expected;
        if(key===Op.in)return expected.includes(value);
        if(key===Op.ne)return value!==expected;
        return matches(value?.[key],expected);
      });
    }
    function fixture(mode='PAPER') {
      let now=Date.parse('2026-10-09T13:00:00Z'),updates=0,transactionTail=Promise.resolve(),loseSendAck=false;
      const measurementStart=new Date(now-3600000),events=[],positions=[],orders=[],fills=[],sent=[];
      const bot={mode,settlementAsset:'USDT',state:'RUNNING',paperGeneration:1,paperAccountStartedAt:measurementStart};
      let stage=null;
      const select=(items,options={})=>{
        let values=items.filter(v=>matches(v,options.where));
        if(options.order)values=values.slice().sort((a,b)=>options.order[0][1]==='DESC'?b.id-a.id:a.id-b.id);
        return options.limit?values.slice(0,options.limit):values;
      };
      resetModels({sequelize:{transaction:fn=>{const task=transactionTail.then(()=>fn({LOCK:{UPDATE:'UPDATE'}}));transactionTail=task.catch(()=>{});return task;}},Configuration:{findOne:async()=>bot},
        FinancialAccount:{findOne:async options=>typeof options.where.accountKey==='string'?{accountKey:'LIVE:USDT',startedAt:measurementStart}:stage},
        TelegramConfiguration:{findOne:async()=>{if(bot.notificationReadFailure)throw Error('isolated notification config read failure');return {enabled:true,notificationPreferences:bot.preferences || {}};}},
        Event:{max:async(_f,options)=>Math.max(0,...select(events,options).map(e=>e.id))||null,findByPk:async id=>events.find(e=>e.id===id),findAll:async options=>select(events,options),findOne:async options=>select(events,options)[0] || null,
          create:async data=>{const e=row({...data,id:events.length+1,createdAt:new Date(now)}),update=e.update;e.update=async next=>{
            if(loseSendAck && e.type==='TELEGRAM_DELIVERY' && next.metadata?.status==='SENT'){loseSendAck=false;throw Error('lost DB ACK after Telegram HTTP');}
            updates++;return update.call(e,next);};events.push(e);return e;}},
        Position:{findAll:async options=>select(positions,options),findByPk:async id=>positions.find(p=>p.id===id)},
        Order:{findAll:async options=>select(orders,options)},Fill:{findAll:async options=>select(fills,options)}});
      const engine={config:async()=>bot,positionView:p=>p,execution:{lock:false},marketReady:()=>false,events:{}};
      const make=()=>new Notifications(engine,{send:async text=>{sent.push(text);return {ok:true};}},{now:()=>now});
      let n=make();
      const p=row({id:1,mode,paperGeneration:1,managedByBot:true,symbol:'CASEUSDT',settlementAsset:'USDT',strategy:'TREND_PULLBACK',side:'LONG',
        status:'OPEN_PROTECTED',quantity:100,remainingQuantity:100,entryPrice:100,stopPrice:99,currentStop:99,targetPrice:102,leverage:1,
        initialRiskUsd:100,grossPnl:0,fees:1,netPnl:-1,funding:0,realizedR:null,openedAt:new Date(now+1),updatedAt:new Date(now+1),
        fundingState:{nextFundingTime:now+10800000,lastAppliedTime:null,events:[]},
        thesis:{initialExecution:{quantity:100,entryPrice:100,leverage:1,riskUsd:100},commissionAccounting:{status:'VALUED'},
          executionState:{fillConfirmed:true,protectionsConfirmed:true,historicalFillState:'CONFIRMED'}}});
      positions.push(p);orders.push({id:1,positionId:1,kind:'ENTRY',createdAt:p.openedAt});
      fills.push({id:1,positionId:1,orderId:1,side:'BUY',quantity:100,price:100,commission:1,commissionAsset:'USDT',executedAt:p.openedAt});
      const addExit=(kind,quantity,price,gross)=>{
        now+=10000;const id=orders.length+1;
        orders.push({id,positionId:1,kind,status:'FILLED',filledQuantity:quantity,createdAt:new Date(now)});
        fills.push({id,positionId:1,orderId:id,side:'SELL',quantity,price,realizedPnl:gross,commission:1,commissionAsset:'USDT',executedAt:new Date(now)});
        p.remainingQuantity-=quantity;p.grossPnl+=gross;p.fees+=1;p.netPnl=p.grossPnl-p.fees+Number(p.funding || 0);p.realizedR=p.netPnl/100;p.updatedAt=new Date(now);
      };
      return {bot,p,positions,orders,fills,events,sent,measurementStart,engine,get n(){return n;},now:()=>now,advance:ms=>now+=ms,updates:()=>updates,
        restart:()=>{n=make();return n;},setStage:value=>stage=value,loseSendAck:()=>loseSendAck=true,
        partial:()=>{addExit('PARTIAL',33,101,33);p.partialTaken=true;},
        close:(reason='TAKE_PROFIT',gross=134,kind='CLOSE')=>{addExit(kind,p.remainingQuantity,102,gross);p.status='CLOSED';p.closedAt=new Date(now);p.closeReason=reason;
          Object.assign(p.thesis.executionState,{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED',reconciliationPending:false});},
        pending:()=>events.find(e=>e.type==='TELEGRAM_PENDING'),deliveries:category=>events.filter(e=>e.type==='TELEGRAM_DELIVERY'&&e.metadata.category===category)};
    }
    for(const mode of ['PAPER','LIVE']) {
      for(const [reason,icon]of [['TAKE_PROFIT','✅'],['STOP_LOSS','❌'],['BREAK_EVEN','⚪']])test(`${mode}: ENTRY → PARTIAL → BE → final ${reason}, one partial and one final`,async()=>{
        const f=fixture(mode);await f.n.onEvent({type:'POSITION_OPENED',metadata:{positionId:1}});
        f.partial();await f.n.onEvent({type:'POSITION_PARTIAL',metadata:{positionId:1}});
        f.p.exitState={stopUpdates:[{at:new Date(f.now()).toISOString(),price:100.1,reason:'BREAK_EVEN'}]};
        f.close(reason,reason==='STOP_LOSS'?-134:reason==='BREAK_EVEN'?-31:134);
        await f.n.onEvent({type:'POSITION_CLOSED',metadata:{positionId:1}});await f.n.observePosition(f.p);f.restart();await f.n.sweep();
        assert.equal(f.deliveries('ENTRY').length,1);assert.equal(f.deliveries('PARTIAL').length,1);assert.equal(f.deliveries('CLOSE').length,1);
        assert.equal(f.sent.length,3);assert.match(f.sent.at(-1),new RegExp(icon));assert.equal(f.pending().metadata.state,'DONE');
        assert.equal(f.pending().metadata.attemptCount,1);assert.equal(f.pending().metadata.finalStatus,'SENT');
      });
      for(const [reason,kind]of [['TAKE_PROFIT','TP'],['STOP_LOSS','SL'],['BREAK_EVEN','SL'],['TRAILING_STOP','SL'],['TIME_STOP','CLOSE'],['MANUAL','CLOSE'],['SAFETY_CLOSE_STOP_REPLACE','CLOSE'],...(mode==='LIVE'?[['MANUAL_BINANCE_CLOSE','MANUAL_BINANCE_CLOSE']]:[])])
        test(`${mode}: ${reason}/${kind} persisted fills converge on final observer`,async()=>{
          const f=fixture(mode);await f.n.observePosition(f.p);f.close(reason,reason==='STOP_LOSS'?-100:100,kind);
          await f.n.onEvent({type:reason==='MANUAL_BINANCE_CLOSE'?'MANUAL_BINANCE_CLOSE':'POSITION_CLOSED',metadata:{positionId:1}});
          await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);assert.equal(f.sent.length,2);
        });
      for(const funding of [0,5,-5])test(`${mode}: known funding ${funding} preserves net, R and final message`,async()=>{
        const f=fixture(mode);f.p.funding=funding;if(mode==='PAPER'&&funding)f.p.fundingState.events=[{amount:funding,at:new Date(f.now()).toISOString()}];
        f.close();await f.n.observePosition(f.p);const result=projectPositionHistory(f.p,f.orders,f.fills).realizedResult;
        assert.equal(result.fundingAmount,funding);assert.equal(result.fundingKnown,true);assert.equal(result.accountingComplete,true);
        assert.equal(result.netPnl,134-2+funding);assert.equal(result.realizedR,(134-2+funding)/100);assert.equal(f.deliveries('CLOSE').length,1);
      });
      test(`${mode}: incomplete funding stays WAITING across restart, then one final after accounting`,async()=>{
        const f=fixture(mode);f.close();f.p.funding=null;f.p.fundingState.accountingStatus='UNKNOWN';await f.n.observePosition(f.p);
        assert.equal(f.sent.length,0);assert.equal(f.pending().metadata.blockingReason,'FUNDING_UNKNOWN');assert.equal(f.pending().metadata.fundingKnown,false);
        const updates=f.updates();await f.n.observePosition(f.p);assert.equal(f.updates(),updates,'unchanged WAITING does not write each sweep');
        f.advance(60000);f.restart();await f.n.sweep();assert.equal(f.sent.length,0);
        f.p.funding=0;f.p.fundingState.accountingStatus='KNOWN';await f.n.sweep();await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);assert.equal(f.pending().metadata.state,'DONE');
      });
      test(`${mode}: crash before pending recovers current measurement close before notifier startedAt`,async()=>{
        const f=fixture(mode);f.close();f.advance(60000);f.restart();await f.n.sweep();await f.n.sweep();
        assert.equal(f.deliveries('CLOSE').length,1);assert.equal(f.pending().metadata.state,'DONE');
      });
      test(`${mode}: partial SENT + persisted final + crash recovers only missing final`,async()=>{
        const f=fixture(mode);f.partial();await f.n.observePosition(f.p);f.close();f.advance(60000);f.restart();await f.n.sweep();await f.n.sweep();
        assert.equal(f.deliveries('PARTIAL').length,1);assert.equal(f.deliveries('CLOSE').length,1);assert.equal(f.sent.length,3);
        assert.equal(f.deliveries('ENTRY').length,1);
      });
      test(`${mode}: close-all MANUAL result is one final per position`,async()=>{
        const f=fixture(mode);f.p.thesis.closeAllAttempt={requestId:'isolated-close-all'};f.close('MANUAL');await f.n.observePosition(f.p);await f.n.observePosition(f.p);
        assert.equal(f.deliveries('CLOSE').length,1);assert.match(f.sent[0],/🔵/);
      });
      for(const status of ['CLAIMED','SENT','DELIVERY_UNCONFIRMED'])test(`${mode}: crash with ${status} final claim never repeats HTTP`,async()=>{
        const f=fixture(mode);f.close();f.events.push(row({id:1,mode,type:'TELEGRAM_DELIVERY',createdAt:new Date(f.now()),metadata:{key:'position:1:close',category:'CLOSE',status}}));
        f.advance(60000);f.restart();await f.n.sweep();await f.n.sweep();assert.equal(f.sent.length,0);
        assert.equal(f.pending().metadata.state,status==='SENT'?'DONE':'REVIEW_REQUIRED');assert.equal(f.pending().metadata.finalStatus,status);
      });
    }
    test('PYTH equivalent legacy NULL proves no funding due; partial does not block final winner',async()=>{
      const f=fixture();Object.assign(f.p,{symbol:'PYTHUSDT',quantity:3995,remainingQuantity:2677,entryPrice:.084426696972,stopPrice:.08314,targetPrice:.0869,
        initialRiskUsd:5.140354403359,grossPnl:9.051418720784,fees:.307629327388,funding:null,netPnl:8.743789393395,realizedR:1.70100906,
        status:'CLOSED',closedAt:new Date(f.now()+20000),closeReason:'TAKE_PROFIT',exitPrice:.087002471120,partialTaken:true});
      f.p.thesis.initialExecution={quantity:3995,entryPrice:.084426696972,leverage:1,riskUsd:5.140354403359};
      Object.assign(f.orders[0],{filledQuantity:3995});Object.assign(f.fills[0],{quantity:3995,price:.084426696972,commission:.151778094482});
      f.orders.push({id:4,positionId:1,kind:'PARTIAL',status:'FILLED',filledQuantity:1318,createdAt:new Date(f.now()+10000)},
        {id:5,positionId:1,kind:'CLOSE',status:'FILLED',filledQuantity:2677,createdAt:f.p.closedAt});
      f.fills.push({orderId:4,positionId:1,side:'SELL',quantity:1318,price:.086062562926,realizedPnl:2.156071326776,commission:.051043706071,commissionAsset:'USDT',executedAt:new Date(f.now()+10000)},
        {orderId:5,positionId:1,side:'SELL',quantity:2677,price:.087002471120,realizedPnl:6.895347394008,commission:.104807526835,commissionAsset:'USDT',executedAt:f.p.closedAt});
      f.p.remainingQuantity=0;await f.n.onEvent({type:'POSITION_CLOSED',metadata:{positionId:1}});await f.n.observePosition(f.p);
      assert.equal(f.p.funding,null,'legacy resolution is read-only, not an UPDATE');assert.equal(f.deliveries('PARTIAL').length,1);assert.equal(f.deliveries('CLOSE').length,1);
      assert.match(f.sent.at(-1),/✅ PYTHUSDT · CERRADA CON GANANCIA/);assert.match(f.sent.at(-1),/Neto: \+8,74 USDT/);assert.match(f.sent.at(-1),/R: \+1,70/);
      assert.equal(f.pending().metadata.fundingAmount,0);assert.equal(f.pending().metadata.finalStatus,'SENT');
    });
    for(const corruption of ['missing schedule','payment contradicts NULL','payment contradicts zero','overdue payment','explicit unknown'])test(`PAPER refuses invented funding zero: ${corruption}`,async()=>{
      const f=fixture();f.close();f.p.funding=null;
      if(corruption==='missing schedule')f.p.fundingState={};
      if(corruption.startsWith('payment contradicts')){f.p.fundingState.events=[{amount:-1}];if(corruption.endsWith('zero'))f.p.funding=0;}
      if(corruption==='overdue payment')f.p.fundingState.nextFundingTime=f.now()-1;
      if(corruption==='explicit unknown'){f.p.funding=0;f.p.fundingState.accountingStatus='UNKNOWN';}
      assert.equal(fundingResult(f.p).fundingKnown,false);await f.n.observePosition(f.p);assert.equal(f.sent.length,0);assert.equal(f.pending().metadata.blockingReason,'FUNDING_UNKNOWN');
    });
    test('LIVE NULL remains unknown even when PAPER schedule could prove zero',async()=>{
      const f=fixture('LIVE');f.close();f.p.funding=null;await f.n.observePosition(f.p);assert.equal(fundingResult(f.p).fundingAmount,null);assert.equal(f.sent.length,0);
    });
    for(const field of ['commissions','R','reconciliation'])test(`explicit accounting blocker ${field} eventually retries once`,async()=>{
      const f=fixture('LIVE');f.close();
      const reason=field==='commissions'?'COMMISSION_VALUATION_PENDING':field==='R'?'REALIZED_R_PENDING':'ACCOUNTING_INCOMPLETE';
      if(field==='commissions')f.p.thesis.commissionAccounting.status='PENDING';if(field==='R')f.p.realizedR=null;if(field==='reconciliation')f.p.thesis.executionState.reconciliationPending=true;
      await f.n.observePosition(f.p);assert.equal(f.sent.length,0);assert.equal(f.pending().metadata.blockingReason,reason);
      f.p.thesis.commissionAccounting.status='VALUED';f.p.realizedR=f.p.netPnl/100;f.p.thesis.executionState.reconciliationPending=false;
      await f.n.observePosition(f.p);await f.n.observePosition(f.p);assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('recovery excludes other environment, asset, generation and prior START lifecycle',async()=>{
      const f=fixture();f.close();const old=row({...f.p.toJSON(),id:2,paperGeneration:0}),other=row({...f.p.toJSON(),id:3,mode:'LIVE'}),asset=row({...f.p.toJSON(),id:4,settlementAsset:'USDC'});
      f.positions.push(old,other,asset);f.events.push(row({id:1,mode:'PAPER',type:'TELEGRAM_ENGINE_PENDING',createdAt:new Date(f.now()+1),metadata:{type:'START',state:'DONE',data:{settlementAsset:'USDT',at:new Date(f.now()+1).toISOString()}}}));
      f.advance(60000);f.restart();await f.n.sweep();assert.equal(f.sent.length,0);
      f.p.closedAt=new Date(f.now()+1);f.p.updatedAt=f.p.closedAt;await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('LIVE recovery respects current financial stage generation',async()=>{
      const f=fixture('LIVE');f.setStage({accountKey:'LIVE:USDT:STAGE:2',startedAt:f.measurementStart});f.close();
      f.advance(60000);f.restart();await f.n.sweep();assert.equal(f.sent.length,0);
      f.p.thesis.accountingPeriod={generation:2};f.p.updatedAt=new Date(f.now());await f.n.sweep();
      // Reconciled during downtime: explicit current-stage pending is safely recoverable.
      f.restart();await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('missing measurement boundary fails closed for historical replay',async()=>{
      const f=fixture();f.close();delete f.bot.paperAccountStartedAt;f.advance(60000);f.restart();await f.n.sweep();assert.equal(f.sent.length,0);
    });
    test('CLOSED with remaining exposure is not a final accounting-complete notification',async()=>{
      const f=fixture();f.close();f.p.remainingQuantity=10;await f.n.observePosition(f.p);
      assert.equal(f.sent.length,0);assert.equal(f.pending().metadata.blockingReason,'ACCOUNTING_INCOMPLETE');
      f.p.remainingQuantity=0;await f.n.observePosition(f.p);assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('disabled notification has explicit WAITING and retries when preference is enabled',async()=>{
      const f=fixture();f.close();f.bot.preferences={close:false};await f.n.observePosition(f.p);
      assert.equal(f.pending().metadata.blockingReason,'NOTIFICATION_DISABLED');assert.equal(f.deliveries('CLOSE').length,0);
      f.bot.preferences={};await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('HTTP uncertainty preserves claim and REVIEW_REQUIRED, never falsely DONE or retried',async()=>{
      const f=fixture();f.close();let calls=0;f.n.telegram.send=async()=>{calls++;throw Error('timeout after acceptance');};
      await f.n.observePosition(f.p);assert.equal(calls,1);assert.equal(f.pending().metadata.state,'REVIEW_REQUIRED');assert.equal(f.pending().metadata.blockingReason,'DELIVERY_UNCONFIRMED');
      f.restart();await f.n.sweep();assert.equal(calls,1);assert.equal(f.sent.length,0);
    });
    test('pre-claim failure has explicit WAITING, then retries without losing final',async()=>{
      const f=fixture();f.close();f.bot.notificationReadFailure=true;await f.n.observePosition(f.p);
      assert.equal(f.sent.length,0);assert.equal(f.pending().metadata.blockingReason,'NOTIFICATION_PREPARATION_FAILED');
      f.bot.notificationReadFailure=false;await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('concurrent close observations serialize claim and send exactly once',async()=>{
      const f=fixture();f.close();await Promise.all([f.n.observePosition(f.p),f.n.observePosition(f.p)]);
      assert.equal(f.sent.length,1);assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('startup recovery runs before a new START lifecycle can exclude a downtime close',async()=>{
      const f=fixture();f.close();f.advance(60000);f.restart();f.n.start();
      try {await f.n.queue;assert.equal(f.deliveries('CLOSE').length,1);}finally{f.n.stop();}
    });
    test('a new START after notifier startup cannot shift its recovery boundary',async()=>{
      const f=fixture();f.close();f.advance(60000);f.restart();
      f.advance(1);f.events.push(row({id:1,mode:'PAPER',type:'TELEGRAM_ENGINE_PENDING',createdAt:new Date(f.now()),metadata:{type:'START',state:'DONE',data:{settlementAsset:'USDT',at:new Date(f.now()).toISOString()}}}));
      await f.n.sweep();assert.equal(f.deliveries('CLOSE').length,1);
    });
    test('HTTP acknowledged but SENT persistence fails: restart preserves claim without repeating send',async()=>{
      const f=fixture();f.close();f.loseSendAck();await f.n.observePosition(f.p);
      assert.equal(f.sent.length,1);assert.equal(f.deliveries('CLOSE')[0].metadata.status,'CLAIMED');assert.equal(f.pending().metadata.state,'REVIEW_REQUIRED');
      f.restart();await f.n.sweep();assert.equal(f.sent.length,1);
    });
  },
  "telegram-formatters": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service}=require('./helpers'),{formatNotification,money}=service('notification-formatters');
    const render=text=>text?.replace(/<\/?b>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
    const long={mode:'LIVE',symbol:'BTCUSDT',side:'LONG',strategy:'TREND_PULLBACK',settlementAsset:'USDT',status:'OPEN_PROTECTED',tickSize:'.01',
      entryPrice:67420.5,stopPrice:66870,currentStop:66870,targetPrice:68521.5,initialRiskUsd:.48,
      initialExposure:{entryPrice:67420.5,stopPrice:66870,targetPrice:68521.5,margin:12.5,notional:37.5,leverage:3,riskUsd:.48},
      thesis:{opportunity:{score:63,expectedRR:99}}};
    const short={...long,symbol:'ETHUSDT',side:'SHORT',strategy:'BREAKOUT',entryPrice:3412.8,stopPrice:3448.2,currentStop:3448.2,targetPrice:3342,
      initialExposure:{entryPrice:3412.8,stopPrice:3448.2,targetPrice:3342,margin:10.2,notional:30.6,leverage:3,riskUsd:.46}};
    test('LONG opening snapshot has confirmed size, initial RR and no Score',()=>{
      assert.equal(render(formatNotification('ENTRY',{position:long})),[
        '🟢 BTCUSDT · LONG','Retroceso en tendencia','','Entrada: 67.420,50','SL: 66.870,00','TP: 68.521,50','',
        'Margen: 12,50 USDT','Nocional: 37,50 USDT','Apalancamiento: 3×','Riesgo: 0,48 USDT','R:R: 2,00'].join('\n'));
    });
    test('SHORT opening snapshot never contains the LONG emoji or planned RR',()=>{
      const text=formatNotification('ENTRY',{position:short});
      assert.equal(render(text),['🔴 ETHUSDT · SHORT','Ruptura de rango','','Entrada: 3.412,80','SL: 3.448,20','TP: 3.342,00','',
        'Margen: 10,20 USDT','Nocional: 30,60 USDT','Apalancamiento: 3×','Riesgo: 0,46 USDT','R:R: 2,00'].join('\n'));
      assert.doesNotMatch(text,/🟢|LONG|Score|99/);
    });
    test('partial snapshot omits unattributed net/R and keeps direction and current protection',()=>{
      const text=formatNotification('PARTIAL',{position:{...long,currentStop:67420.5},partial:{closedPct:33,remainingPct:67,price:68050,netPnl:.11,realizedR:.42}});
      assert.equal(render(text),['🟡 BTCUSDT · Parcial 33 %','🟢 LONG · Retroceso en tendencia','','Salida: 68.050,00',
        'Restante: 67 %','SL actual: 67.420,50','TP: 68.521,50'].join('\n'));
      assert.doesNotMatch(text,/Resultado parcial|R realizado|0,11/);
      const confirmed=formatNotification('PARTIAL',{position:long,partial:{closedPct:33,price:68050,netPnl:.11,realizedR:.42,accountingConfirmed:true,valuationPending:false}});
      assert.match(confirmed,/<b>Resultado parcial: \+0,11 USDT<\/b>/);assert.match(confirmed,/R realizado: \+0,42/);
    });
    const closed=(base,reason,net,rr)=>({...base,status:'CLOSED',closeReason:reason,exitPrice:base.side==='SHORT'?3449.1:68521.5,realizedR:rr,
      openedAt:'2026-10-07T10:00:00Z',closedAt:'2026-10-07T12:14:00Z',
      realizedResult:{source:'POSITION_ACCOUNTING',netPnl:net,grossPnl:net+.05,commissions:.05,funding:0,reconciles:true},
      thesis:{commissionAccounting:{status:'VALUED'},postFillRisk:{violations:['INVALID_TARGET_OR_RR']}}});
    for(const [name,reason,base,net,rr,title,motive] of [
      ['TP winner','TAKE_PROFIT',long,.26,1.92,'✅ BTCUSDT · CERRADA CON GANANCIA','Motivo: Take Profit'],
      ['SL loser','STOP_LOSS',short,-.47,-1.04,'❌ ETHUSDT · CERRADA CON PÉRDIDA','Motivo: Stop Loss'],
      ['break even','BREAK_EVEN',long,-.02,-.12,'⚪ BTCUSDT · CERRADA EN EQUILIBRIO','Motivo: Punto de equilibrio'],
      ['Binance manual','MANUAL_BINANCE_CLOSE',short,.16,.95,'🔵 ETHUSDT · CIERRE MANUAL','Salida realizada desde Binance.'],
      ['safety flatten','SAFETY_FLATTEN_POST_FILL_RISK',short,-.01,-.05,'⚠️ ETHUSDT · CIERRE DE SEGURIDAD','Motivo: R:R fuera del mínimo permitido'],
    ])test(name+' has explicit result, separate direction and bold canonical net',()=>{
      const text=formatNotification('CLOSE',{position:closed(base,reason,net,rr)}),plain=render(text),lines=plain.split('\n');
      assert.equal(lines[0],title);assert.equal(lines[1],(base.side==='SHORT'?'🔴 SHORT':'🟢 LONG')+' · '+(base.strategy==='BREAKOUT'?'Ruptura de rango':'Retroceso en tendencia'));
      assert.ok(plain.includes(motive));assert.ok(text.includes('<b>Neto: '+money(net,'USDT',true)+'</b>'));
      assert.ok(lines.findIndex(line=>line.startsWith('Neto:'))<lines.findIndex(line=>line.startsWith('PnL bruto:'))||!plain.includes('PnL bruto:'));
      assert.ok(lines.length<=12);assert.match(plain,/Duración: 2 h 14 min/);if(base.side==='SHORT')assert.doesNotMatch(text,/🟢/);
    });
    test('positive break even, zero-net close and TP with net loss classify by reason/result separately',()=>{
      assert.match(render(formatNotification('CLOSE',{position:closed(short,'BREAK_EVEN',.02,.12)})),/^⚪/);
      assert.match(render(formatNotification('CLOSE',{position:closed(short,'TAKE_PROFIT',-.001,-.01)})),/^❌/);
      assert.match(render(formatNotification('CLOSE',{position:closed(short,'TIME_STOP',0,0)})),/^⚪/);
      assert.match(render(formatNotification('CLOSE',{position:closed(short,'TRAILING_STOP',.1,.5)})),/Motivo: Trailing Stop/);
    });
    const lifecycle={mode:'LIVE',settlementAsset:'USDT',operatingCapital:96.47,policy:{...require('./helpers').currentPolicy(),allocatedCapital:100,riskProfile:'AGGRESSIVE',maxRiskPerTradePct:1},analyzedMarkets:100,activeWatch:25};
    test('RUNNING snapshot reports actual operating capital and concise scan/watch context',()=>{
      assert.equal(render(formatNotification('START',lifecycle)),['▶️ Trading Bot V3 · LIVE ACTIVO','Capital operativo: 96,47 USDT','Perfil: Agresivo','Riesgo/trade: 1,00 %','',
        'Scanner: 100 mercados','Watch: 25','','Buscando oportunidades.'].join('\n'));
    });
    test('STOP snapshot reports owned positions and preserves safe management wording',()=>{
      assert.equal(render(formatNotification('STOP',{...lifecycle,openPositions:2,managingPositions:true,protectionsConfirmed:true})),[
        '⏸️ Trading Bot V3 · PAUSADO','No se abrirán nuevas posiciones.','','Posiciones abiertas: 2','Capital operativo: 96,47 USDT','Las posiciones existentes continúan administradas.'].join('\n'));
      assert.doesNotMatch(formatNotification('STOP',{...lifecycle,openPositions:0}),/continúan administradas/);
      assert.match(formatNotification('STOP',{...lifecycle,openPositions:2,protectionsConfirmed:false}),/requieren verificar/);
    });
    test('global and symbol incidents show impact in at most six lines',()=>{
      assert.equal(render(formatNotification('DEGRADED',{market:true,protectedPositions:2})),[
        '⚠️ Trading Bot V3 · ATENCIÓN','Datos de mercado insuficientes.','Nuevas entradas bloqueadas temporalmente.','Posiciones abiertas protegidas: 2'].join('\n'));
      assert.equal(render(formatNotification('DEGRADED',{market:true,symbol:'ACEUSDT',globalHealthy:true,protectionsConfirmed:true})),[
        '⚠️ ACEUSDT · DATOS NO ACTUALIZADOS','Nuevas entradas bloqueadas para este contrato.','El resto del bot continúa operativo.','La posición mantiene sus protecciones.'].join('\n'));
      assert.match(formatNotification('CRITICAL',{reason:'ORDER_UNCERTAIN'}),/VERIFICANDO BINANCE/);
      assert.match(formatNotification('RISK_LOCK',{reason:'INSUFFICIENT_CAPITAL',operatingCapital:0,settlementAsset:'USDT'}),/CAPITAL[\s\S]*Capital operativo: 0,00 USDT/);
    });
    test('recovery snapshot describes confirmed resumption and duration',()=>{
      assert.equal(render(formatNotification('RECOVERY',{market:true,normalOperation:true,incidentSeconds:28})),[
        '✅ Trading Bot V3 · OPERACIÓN NORMAL','Datos de mercado recuperados.','Nuevas entradas habilitadas nuevamente.','Incidente: 28 s'].join('\n'));
      assert.doesNotMatch(formatNotification('RECOVERY',{normalOperation:false}),/habilitadas nuevamente/);
    });
    test('missing optional data, raw identifiers and unknown enums never leak into messages',()=>{
      for(const text of [formatNotification('ENTRY',{position:{...short,initialExposure:{},tickSize:'.01',initialRiskUsd:null}}),
        formatNotification('START',{mode:'LIVE',policy:{...require('./helpers').currentPolicy(),allocatedCapital:100}}),formatNotification('STOP',{mode:'LIVE'}),
        formatNotification('CRITICAL',{reason:'service.js UUID-123',stack:'secret stack',orderId:'123'}),
        formatNotification('PARTIAL',{position:{symbol:'A<script>',side:'SHORT',strategy:'INTERNAL_ENUM'},partial:{}})]) {
        assert.doesNotMatch(text,/undefined|null|NaN|UUID|orderId|INTERNAL_ENUM|secret stack|<script>|Capital asignado|R: —/);
      }
      const p=closed(short,'STOP_LOSS',-.47,-1.04);p.thesis.commissionAccounting.status='PENDING';assert.equal(formatNotification('CLOSE',{position:p}),null);
    });
    test('tiny signed PnL remains visible and test connection message never resembles a trade',()=>{
      assert.equal(money(-.00012,'USDT',true),'-0,00012 USDT');assert.equal(money(.004,'USDT',true),'+0,004 USDT');
      assert.equal(formatNotification('TEST'),'🤖 Trading Bot V3\n\nTelegram conectado correctamente.');
      for(const type of ['STARTING','SCAN','SCORE','STOP_MOVED','OPPORTUNITY','RECONCILIATION','HEARTBEAT'])assert.equal(formatNotification(type,long),null);
    });
    test('transport sends HTML only when requested, using mocked credentials and HTTP exclusively',async()=>{
      const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),posts=[];
      const module={exports:{}},config={enabled:true,status:'CONNECTED',tokenCiphertext:'fake-token',chatIdCiphertext:'fake-chat'};
      vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/services/telegram.js'),'utf8'),{module,process:{env:{}},require:name=>{
        if(name==='axios')return {post:async(url,body)=>posts.push({url,body})};
        if(name==='../models')return {TelegramConfiguration:{findOne:async()=>config}};
        if(name==='../utils/crypto')return {decrypt:x=>x.ciphertext};
        if(name==='./connection-diagnostics')return {observe:(component,operation,host,job)=>job()};
        throw Error('Unexpected transport dependency');
      }});
      const telegram=new module.exports({add:async()=>{}});
      await telegram.send(formatNotification('ENTRY',{position:short}),{parseMode:'HTML'});
      await telegram.send(formatNotification('TEST'),{strict:true});
      assert.equal(posts.length,2);assert.equal(posts[0].body.parse_mode,'HTML');assert.equal(posts[1].body.parse_mode,undefined);
      assert.match(posts[0].body.text,/<b>🔴 ETHUSDT/);assert.equal(posts[1].body.text,'🤖 Trading Bot V3\n\nTelegram conectado correctamente.');
    });
  },
  "market-selective-recovery": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers'),Market=service('market'),Engine=service('engine');
    const cfg=require('../src/config'),{EventEmitter}=require('node:events');
    const tick=()=>new Promise(resolve=>setImmediate(resolve));
    async function fixture(symbols=['ACEUSDT','BTCUSDT','ETHUSDT','POSUSDT']) {
      const calls=[],sockets=[],events=[];
      const b={candles:async args=>{calls.push(args);const ms={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}[args.interval];return Array.from({length:120},(_,i)=>({openTime:Date.now()-(120-i)*ms,open:1,high:2,low:1,close:2,volume:10}));},
        candlesWs:(symbol,frame,callback,error)=>{
          if(frame==='1m')return ()=>{}; // This fixture observes the primary 5m transport only.
          const s={symbol,frame,callback,error,closed:false,messages:Date.now(),heartbeat:Date.now()};
          const close=()=>{s.closed=true;};close.diagnostics=()=>({state:s.closed?'CLOSED':'OPEN',lastMessageAt:s.messages,lastHeartbeatAt:s.heartbeat});
          sockets.push(s);return close;
        }};
      const m=new Market(b,()=>{},(...args)=>events.push(args));
      await m.watch(symbols);clearInterval(m.watchdog);m.watchdog=null;
      for(const s of sockets)s.callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:10,eventTime:Date.now()});
      await tick();calls.length=0;events.length=0;
      const stale=symbol=>{m.last.set(symbol,Date.now()-66844);m.accepted.set(symbol,m.last.get(symbol));m.frameUpdated.get(symbol)['5m']=m.last.get(symbol);};
      return {m,b,calls,sockets,events,stale};
    }
    test('Watch25 preserves strict majority, single-symbol isolation and selective recovery',async()=>{
      const symbols=Array.from({length:25},(_,i)=>'WATCH'+i+'USDT'),f=await fixture(symbols);try{
        assert.equal(f.m.streams.size,25);assert.equal(f.m.subscriptions.size,25);assert.equal(f.m.snapshot().globalFresh,true);
        f.stale(symbols[0]);await f.m.check();assert.equal(f.m.snapshot().health,'SYMBOL_STALE');assert.equal(f.m.snapshot().globalFresh,true);
        assert.equal(f.calls.length,0);assert.equal(f.sockets.length,25);assert.ok(f.sockets.every(s=>!s.closed));
        for(const symbol of symbols.slice(1,12))f.stale(symbol);await f.m.check();
        assert.equal(f.m.snapshot().quorum.fresh,13);assert.equal(f.m.snapshot().globalFresh,true,'13 fresh versus 12 stale is a strict majority');
        f.stale(symbols[12]);await f.m.check();assert.equal(f.m.snapshot().quorum.fresh,12);assert.equal(f.m.snapshot().globalFresh,false,'12 fresh versus 13 stale blocks');
        const failed=f.sockets[0];failed.closed=true;failed.error(Object.assign(Error('lost'),{code:'WS_CLOSED'}));
        await Promise.all([f.m.check(),f.m.check()]);assert.equal(f.m.selectiveReconnects,1);assert.equal(f.calls.length,4);assert.ok(f.calls.every(c=>c.symbol===symbols[0]));
        assert.ok(f.sockets.slice(1,25).every(s=>!s.closed));assert.equal(f.m.streams.size,25);assert.equal(f.m.subscriptions.size,25);
        f.sockets.at(-1).callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:11,eventTime:Date.now()+1});
        assert.equal(f.m.snapshot().quorum.fresh,13);assert.equal(f.m.snapshot().globalFresh,true);assert.equal(f.sockets.filter(s=>!s.closed).length,25);
      }finally{f.m.stop();}
    });
    test('Watch25 plus positions exceeds 25 subscriptions, includes positions in quorum and retains exit management',async()=>{
      const watch=Array.from({length:25},(_,i)=>'WATCH'+i+'USDT'),f=await fixture([...watch,'POSUSDT']),prices=[];
      const e=Object.create(Engine.prototype);Object.assign(e,{market:f.m,pendingTicks:new Map(),tickBusy:new Set(),analysisBusy:new Set(),execution:{},universe:{get:()=>({})},exits:{onPrice:async symbol=>prices.push(symbol)},config:async()=>({state:'DEGRADED'})});
      try{
        assert.equal(f.m.streams.size,26);assert.equal(f.m.subscriptions.size,26);assert.equal(f.m.snapshot().globalFresh,true);
        for(const symbol of watch.slice(0,13))f.stale(symbol);await f.m.check();
        assert.equal(f.m.snapshot().quorum.fresh,13);assert.equal(f.m.snapshot().globalFresh,false,'13/26 is a tie and must block entries');
        await e.onTick('POSUSDT',{close:2});assert.deepEqual(prices,['POSUSDT']);assert.equal(f.sockets.find(s=>s.symbol==='POSUSDT').closed,false);
        await f.m.watch([...watch,'POSUSDT','SECOND_POSITION']);clearInterval(f.m.watchdog);f.m.watchdog=null;
        f.sockets.at(-1).callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:11,eventTime:Date.now()+1});
        assert.equal(f.m.streams.size,27);assert.equal(f.m.subscriptions.size,27);assert.equal(f.m.snapshot().quorum.fresh,14);assert.equal(f.m.snapshot().globalFresh,true);
        assert.ok(f.sockets.slice(0,26).every(s=>!s.closed));assert.equal(f.m.selectiveReconnects,0);
      }finally{f.m.stop();}
    });
    test('66.8 seconds without trades on a healthy transport excludes only ACE, with no reconnect or artificial market heartbeat',async()=>{
      const f=await fixture();try{
        f.stale('ACEUSDT');await f.m.check();
        const state=f.m.snapshot(),ace=state.symbols.ACEUSDT;
        assert.equal(state.health,'SYMBOL_STALE');assert.equal(state.globalFresh,true);assert.equal(ace.cause,'MARKET_INACTIVITY');
        assert.ok(ace.ageMs>=66844);assert.equal(ace.transport.state,'OPEN');assert.ok(ace.lastMessageAt);assert.ok(ace.lastValidDataAt);
        assert.equal(f.calls.length,0);assert.equal(f.sockets.length,4);assert.ok(f.sockets.every(s=>!s.closed));assert.equal(f.m.reconnects,0);
        const events=f.events.length;await f.m.check();assert.equal(f.events.length,events,'no tick/watchdog event noise');
        assert.equal(f.m.diagnose('BTCUSDT').fresh,true);
        f.sockets[0].callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:11,eventTime:Date.now()+1});
        assert.equal(f.m.diagnose('ACEUSDT').fresh,true);assert.ok(f.m.snapshot().symbols.ACEUSDT.lastIncident.durationMs>=0);
      }finally{f.m.stop();}
    });
    test('disconnected symbol recovers alone, discards old callbacks and has exactly one active subscription',async()=>{
      const f=await fixture();try{
        const old=f.sockets[0],price=f.m.books.get('ACEUSDT')['5m'].at(-1).close;
        old.closed=true;old.error(Object.assign(Error('disconnected'),{code:'WS_CLOSED'}));
        await Promise.all([f.m.check(),f.m.check()]);
        assert.equal(f.m.selectiveReconnects,1);assert.equal(f.m.streams.size,4);assert.equal(f.m.subscriptions.size,4);
        assert.ok(f.sockets.slice(1,4).every(s=>!s.closed));assert.equal(f.calls.length,4);assert.ok(f.calls.every(c=>c.symbol==='ACEUSDT'));
        old.callback({startTime:Date.now(),open:1,high:999,low:1,close:999,volume:1,eventTime:Date.now()});
        assert.equal(f.m.books.get('ACEUSDT')['5m'].at(-1).close,price);assert.equal(f.m.fresh('ACEUSDT'),false,'REST cannot certify WS freshness');
        f.sockets.at(-1).callback({startTime:Date.now()-300000,open:1,high:3,low:1,close:3,volume:1,eventTime:Date.now()+1});
        assert.equal(f.m.diagnose('ACEUSDT').fresh,true);assert.equal(f.m.snapshot().globalFresh,true);
        assert.equal(f.sockets.filter(s=>s.symbol==='ACEUSDT'&&!s.closed).length,1);
      }finally{f.m.stop();}
    });
    test('expired 15m context refreshes just 15m and preserves the healthy 5m socket and accepted data',async()=>{
      const f=await fixture();try{
        const last=f.m.last.get('ACEUSDT');f.m.frameUpdated.get('ACEUSDT')['15m']=Date.now()-35*60000-1;
        await f.m.check();assert.deepEqual(f.calls.map(c=>[c.symbol,c.interval]),[['ACEUSDT','15m']]);
        assert.equal(f.sockets.length,4);assert.ok(f.sockets.every(s=>!s.closed));assert.equal(f.m.last.get('ACEUSDT'),last);
        assert.equal(f.m.contextRefreshes,1);assert.equal(f.m.diagnose('ACEUSDT').fresh,true);assert.equal(f.m.reconnects,0);
      }finally{f.m.stop();}
    });
    test('delayed scanner REST hydration cannot overwrite a newer valid WS candle or fabricate freshness',async()=>{
      const f=await fixture();try{
        const oldRows=await f.b.candles({symbol:'ACEUSDT',interval:'5m'});let release;
        f.b.candles=()=>new Promise(r=>release=r);const hydrate=f.m.hydrate('ACEUSDT',['5m']);
        const openTime=f.m.books.get('ACEUSDT')['5m'].at(-1).openTime;
        f.sockets[0].callback({startTime:openTime,open:1,high:3,low:1,close:3,volume:11,eventTime:Date.now()+1});
        const accepted=f.m.last.get('ACEUSDT'),updated=f.m.frameUpdated.get('ACEUSDT')['5m'];
        release(oldRows);await hydrate;
        assert.equal(f.m.books.get('ACEUSDT')['5m'].at(-1).close,3);assert.equal(f.m.last.get('ACEUSDT'),accepted);
        assert.equal(f.m.frameUpdated.get('ACEUSDT')['5m'],updated);assert.equal(f.sockets.length,4);
      }finally{f.m.stop();}
    });
    test('a minority is PARTIAL; loss of strict healthy majority and entire source fail closed without closing healthy sockets',async()=>{
      const f=await fixture(['ACEUSDT','BTCUSDT','ETHUSDT','POSUSDT','SOLUSDT']);try{
        f.stale('ACEUSDT');f.stale('BTCUSDT');await f.m.check();assert.equal(f.m.snapshot().health,'PARTIAL_MARKET_STALE');assert.equal(f.m.snapshot().globalFresh,true);
        f.stale('ETHUSDT');await f.m.check();assert.equal(f.m.snapshot().globalFresh,false);assert.ok(f.events.some(([s])=>s==='GLOBAL_MARKET_STALE'));
        f.stale('POSUSDT');f.stale('SOLUSDT');await f.m.check();assert.equal(f.m.snapshot().health,'GLOBAL_MARKET_STALE');
        assert.ok(f.sockets.every(s=>!s.closed));assert.equal(f.calls.length,0);
      }finally{f.m.stop();}
    });
    test('an exact healthy quorum tie blocks, and real global transport loss recovers failed sockets once each',async()=>{
      const f=await fixture();try{
        f.stale('ACEUSDT');f.stale('BTCUSDT');await f.m.check();assert.equal(f.m.snapshot().globalFresh,false);
        for(const s of f.sockets){s.closed=true;s.error(Object.assign(Error('source lost'),{code:'ECONNRESET'}));}
        await f.m.check();assert.equal(f.m.selectiveReconnects,4);assert.equal(f.m.streams.size,4);assert.equal(f.m.subscriptions.size,4);
        for(const s of f.sockets.slice(4))s.callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:10,eventTime:Date.now()+1});
        assert.equal(f.m.snapshot().globalFresh,true);assert.equal(f.sockets.filter(s=>!s.closed).length,4);
        assert.ok(f.events.some(([state,,,data])=>state==='CONNECTED'&&data.startedAt&&data.recoveredAt&&data.durationMs>=0));
      }finally{f.m.stop();}
    });
    test('symbol stale invalidates its own certificates/opportunities; global stale invalidates all and requests degradation',async()=>{
      const f=await fixture(),invalidations=[],rejections=[];
      const e=Object.create(Engine.prototype);Object.assign(e,{market:f.m,opportunities:new Map([['ace',{id:'ace',symbol:'ACEUSDT'}],['btc',{id:'btc',symbol:'BTCUSDT'}]]),
        strategies:{invalidate:s=>invalidations.push(s)},observePendingReset:()=>{},rejectOpportunity:async op=>rejections.push(op.id),events:{add:async()=>{}},
        marketDegradePromise:Promise.resolve(),entryAdmissionEpoch:0,degrade:async()=>invalidations.push('DEGRADED')});
      try{
        f.stale('ACEUSDT');e.onMarketStatus('SYMBOL_STALE','ACEUSDT',null,f.m.diagnose('ACEUSDT'));await tick();
        assert.deepEqual(invalidations,['ACEUSDT']);assert.deepEqual(rejections,['ace']);assert.ok(e.opportunities.has('btc'));assert.equal(e.marketRecoveryPending,undefined);
        const valid=e.validateOpportunity({localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION},symbol:'ACEUSDT',validUntil:Date.now()+60000},require('./helpers').currentPolicy());assert.equal(valid.status,'REJECTED_STALE');
        f.stale('BTCUSDT');e.onMarketStatus('GLOBAL_MARKET_STALE','PARTIAL_MARKET_STALE');await e.marketDegradePromise;
        assert.ok(invalidations.includes(undefined));assert.ok(invalidations.includes('DEGRADED'));assert.equal(e.marketRecoveryPending,true);
      }finally{f.m.stop();}
    });
    test('union retains the open position stream/protections and fresh ExitManager management during another symbol incident',async()=>{
      const f=await fixture(),prices=[],p=row({symbol:'POSUSDT',status:'OPEN_PROTECTED',exchangeSnapshot:{slOrderId:'sl',tpOrderId:'tp'}});
      const e=Object.create(Engine.prototype);Object.assign(e,{market:f.m,pendingTicks:new Map(),tickBusy:new Set(),analysisBusy:new Set(),
        execution:{},universe:{get:()=>({})},exits:{onPrice:async symbol=>prices.push(symbol)},config:async()=>({state:'DEGRADED'})});
      try{
        await f.m.watch(['ACEUSDT','BTCUSDT','ETHUSDT',p.symbol]);clearInterval(f.m.watchdog);f.m.watchdog=null;
        f.stale('ACEUSDT');await f.m.check();await e.onTick('POSUSDT',{close:2});await e.onTick('ACEUSDT',{close:2});
        assert.deepEqual(prices,['POSUSDT']);assert.equal(f.sockets.find(s=>s.symbol==='POSUSDT').closed,false);
        assert.deepEqual(p.exchangeSnapshot,{slOrderId:'sl',tpOrderId:'tp'});assert.equal(p.status,'OPEN_PROTECTED');
        f.stale('POSUSDT');await e.onTick('POSUSDT',{close:2});assert.deepEqual(prices,['POSUSDT'],'no exits based on stale own prices');
      }finally{f.m.stop();}
    });
    test('failed selective REST recovery applies backoff and cannot duplicate or resurrect a removed/ stopped subscription',async()=>{
      const f=await fixture();try{
        f.b.candles=async()=>{throw Error('REST unavailable');};f.sockets[0].error(Object.assign(Error('lost'),{code:'WS_CLOSED'}));
        await f.m.check();assert.equal(f.m.streams.size,3);assert.ok(f.m.retries.get('ACEUSDT').nextAt>Date.now());
        await f.m.check();assert.equal(f.sockets.length,4);
        let release;const waiting=new Promise(r=>release=r);f.b.candles=()=>waiting;f.m.retries.delete('ACEUSDT');
        const work=f.m.recoverSymbol('ACEUSDT','TRANSPORT');await tick();f.m.stop();release([]);
        await work;
        assert.equal(f.m.streams.size,0);
      }finally{f.m.stop();}
    });
    test('concurrent Watch and selective recovery retain one subscription and stop discards late REST completions',async()=>{
      const f=await fixture();try{
        let release;const pending=new Promise(r=>release=r),original=f.b.candles;f.b.candles=()=>pending;
        f.sockets[0].error(Object.assign(Error('lost'),{code:'WS_CLOSED'}));const recovery=f.m.check();await tick();
        await f.m.watch(['ACEUSDT','BTCUSDT','ETHUSDT','POSUSDT']);clearInterval(f.m.watchdog);f.m.watchdog=null;
        assert.equal(f.m.lock,false);assert.equal(f.sockets.length,4);assert.equal(f.m.diagnose('BTCUSDT').fresh,true);
        release(await original({symbol:'ACEUSDT',interval:'4h'}));await recovery;
        assert.equal(f.sockets.filter(s=>s.symbol==='ACEUSDT'&&!s.closed).length,1);assert.equal(f.m.subscriptions.size,4);
      }finally{f.m.stop();}
    });
    test('clock discontinuity fails closed globally until all streams deliver new valid events without rebuilding sockets',async()=>{
      const f=await fixture();try{
        f.m.checkedWall=Date.now()-30000;f.m.checkedMono=require('node:perf_hooks').performance.now();await f.m.check();
        assert.equal(f.m.snapshot().globalFresh,false);assert.equal(f.m.snapshot().health,'GLOBAL_MARKET_STALE');assert.equal(f.sockets.length,4);
        assert.ok(f.events.some(([state,,,data])=>state==='GLOBAL_MARKET_STALE'&&data.cause==='CLOCK_UNCERTAIN'));
        for(const s of f.sockets)s.callback({startTime:Date.now()-300000,open:1,high:2,low:1,close:2,volume:11,eventTime:Date.now()+1});
        await f.m.check();assert.equal(f.m.snapshot().globalFresh,true);assert.equal(f.m.reconnects,0);
      }finally{f.m.stop();}
    });
    test('real ping/pong proves transport liveness without advancing accepted market data; missed pong is TRANSPORT',()=>{
      const stream=service('candle-stream');let socket;
      class Socket extends EventEmitter {constructor(){super();socket=this;this.readyState=1;this.pings=0;}ping(_,__,cb){this.pings++;cb();}terminate(){this.readyState=3;this.emit('close',1006);}}
      const errors=[],candles=[],close=stream('ACEUSDT','5m',c=>candles.push(c),e=>errors.push(e),{WebSocketClass:Socket});
      socket.emit('open');const opened=close.diagnostics().openedAt;
      close.probe(opened+60001,60000);assert.equal(socket.pings,1);socket.emit('pong');
      assert.equal(close.diagnostics().state,'OPEN');assert.equal(close.diagnostics().lastMessageAt,null);assert.equal(candles.length,0);
      close.probe(opened+120002,60000);close.probe(opened+180003,60000);
      assert.equal(errors.length,1);assert.equal(errors[0].code,'WS_HEARTBEAT_TIMEOUT');assert.equal(close.diagnostics().state,'CLOSED');close();
    });
  },
  "engine-recovery": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row } = require('./helpers');
    const Engine = service('engine');
    const db = require('../src/models');
    const cfg = require('../src/config');
    const Activity=service('engine-activity');

    test('configuration reads preserve persisted LIVE policy and never create defaults when it is missing',async()=>{
      const engine=Object.create(Engine.prototype), policy=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).mergePolicy({allocatedCapital:97.83,riskProfile:'AGGRESSIVE',maxRiskPerTradePct:1});
      let bot=row({mode:'LIVE',settlementAsset:'USDT',state:'STOPPED',policy});
      resetModels({Configuration:{findOne:async()=>bot}});
      assert.equal((await engine.config()).policy,policy);
      const stored=structuredClone(policy);
      bot=null;await assert.rejects(engine.config(),{code:'CONFIGURATION_UNVERIFIED'});
      bot=row({mode:'LIVE',settlementAsset:'USDT',policy:{riskProfile:'AGGRESSIVE'}});
      await assert.rejects(engine.config(),{code:'CONFIGURATION_UNVERIFIED'});
      assert.deepEqual(policy,stored);
    });

    test('financial read failure keeps its exact code without inventing an execution incident',async()=>{
      const engine=new Engine({}, {add:async()=>{throw Error('Unexpected event write');}}, {}, {});
      const bot=row({policy:require('./helpers').currentPolicy(),mode:'LIVE',settlementAsset:'USDT',state:'STOPPED',policy:({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).mergePolicy({allocatedCapital:97.83,riskProfile:'AGGRESSIVE',maxRiskPerTradePct:1})});
      resetModels({Event:{findAll:async()=>[]},ExchangeCredential:{count:async()=>0},Opportunity:{findAll:async()=>[]}});
      engine.accounting.presentationInput=async()=>({bot,positions:[],history:[],fills:[],orders:[],now:new Date()});
      engine.accounting.presentation=async()=>({});engine.hasUnresolvedLiveOrders=async()=>false;
      engine.learning.report=async()=>({});engine.learningStatistics=async()=>({stats:{},at:Date.now()});
      engine.learning.status=()=>({state:'NO_DATA'});
      engine.financial=async()=>{throw Object.assign(Error('Configure primero las credenciales Binance.'),{code:'BINANCE_CREDENTIALS_REQUIRED'});};
      const failed=await engine.snapshot();
      assert.equal(failed.lastError.code,'BINANCE_CREDENTIALS_REQUIRED');
      assert.equal(failed.lastError.message,'Configure primero las credenciales Binance.');
      assert.equal(failed.accountingState,'UNCONFIRMED');assert.equal(failed.activeIncident.component,'ACCOUNTING');
      assert.equal(failed.configured,true);assert.equal(failed.policy.allocatedCapital,97.83);
      assert.equal(failed.reconciliation.state,'NOT_REQUIRED');assert.deepEqual(failed.reconciliation.blockers,[]);
      engine.lastError='Configure primero las credenciales Binance.';
      const legacyFailure=await engine.snapshot();assert.equal(legacyFailure.lastError.code,'BINANCE_CREDENTIALS_REQUIRED');
      engine.financialError=null;engine.reconciliationHealth().fail({code:'-2015'});
      assert.equal(engine.recoveryStatus(bot).lastError.code,'-2015','startup reconciliation code survives without a degradation object');
      engine.reconciliationHealth().finish();
      await engine.snapshot();
      engine.financial=async()=>({});engine.portfolio.state=async()=>({state:'NORMAL'});
      const confirmed=await engine.snapshot();
      assert.equal(confirmed.lastError,null);assert.equal(confirmed.activeIncident,null);assert.equal(confirmed.accountingState,'CONFIRMED');
    });

    function incidentFixture() {
      const engine=Object.create(Engine.prototype);
      engine.lastRunningAt='2026-10-06T15:51:00.211Z';
      const bot={mode:'LIVE',state:'RUNNING'}, at='2026-10-06T16:44:21.490Z';
      const event={id:115,type:'ENGINE_ERROR',createdAt:'2026-10-06T16:44:21Z',message:'Fill LIVE fuera de límites: INVALID_TARGET_OR_RR.',
        metadata:{code:'REJECTED_POST_FILL_RISK',component:'EXECUTION',positionIds:[4]}};
      const position={id:4,status:'CLOSED',remainingQuantity:0,thesis:{
        executionFailure:{code:'REJECTED_POST_FILL_RISK',at},commissionAccounting:{status:'VALUED'},
        executionState:{exchangeFlatConfirmed:true,orderResolutionState:'CLOSE_CONFIRMED',resolvedAt:'2026-10-06T16:44:36.772Z'}}};
      const recovery={lastError:{code:null,message:'ENGINE_ERROR'},degradedReason:null,executionState:'CONFIRMED',
        marketFresh:true,currentSafety:{state:'CONFIRMED'},accountingWarnings:[]};
      return {engine,bot,event,position,recovery,read:(health='HEALTHY')=>engine.incidentStatus(bot,health,[event],[position],recovery)};
    }
    test('post-fill safety close projects a recovered incident with its exact code/time, without mutating evidence',()=>{
      const f=incidentFixture(),before=JSON.stringify(f);
      const status=f.read();assert.equal(status.lastError,null);assert.equal(status.activeIncident,null);
      assert.equal(status.lastRecoveredIncident.code,'REJECTED_POST_FILL_RISK');
      assert.equal(status.lastRecoveredIncident.occurredAt,f.position.thesis.executionFailure.at);
      assert.equal(status.lastRecoveredIncident.recoveredAt,f.position.thesis.executionState.resolvedAt);
      assert.equal(status.lastRecoveredIncident.resolution,'SAFETY_CLOSE_CONFIRMED');
      assert.equal(JSON.stringify(f),before);
    });
    test('healthy flags alone cannot resolve missing exposure, accounting or chronological evidence',()=>{
      const changes=[f=>f.position.status='OPEN_UNPROTECTED',f=>f.position.remainingQuantity=1,
        f=>f.position.thesis.executionState.exchangeFlatConfirmed=false,
        f=>f.position.thesis.executionState.orderResolutionState='AWAITING_RECONCILIATION',
        f=>f.position.thesis.commissionAccounting.status='PENDING',
        f=>f.position.thesis.executionState.resolvedAt='2026-10-06T16:44:20Z',
        f=>f.event.metadata.positionIds=[999],f=>{delete f.position.thesis.executionFailure;delete f.event.createdAt;}];
      for(const change of changes){const f=incidentFixture();change(f);const status=f.read();
        assert.equal(status.lastRecoveredIncident,null);assert.equal(status.activeIncident.state,'ACTIVE');
        assert.equal(status.lastError.code,'REJECTED_POST_FILL_RISK');}
    });
    test('a new current execution blocker outranks an older confirmed safety close',()=>{
      const f=incidentFixture();Object.assign(f.recovery,{degradedReason:'EXECUTION_STATE_UNKNOWN',degradedComponent:'EXECUTION',
        lastError:{code:'ORDER_UNCERTAIN',message:'EXECUTION_STATE_UNKNOWN'}});
      const status=f.read('UNSAFE');assert.deepEqual(status.lastError,f.recovery.lastError);
      assert.equal(status.activeIncident.code,'ORDER_UNCERTAIN');assert.equal(status.lastRecoveredIncident.eventId,115);
    });
    test('an unresolved event preserves its code even when the current unsafe projection has no lastError',()=>{
      const f=incidentFixture();f.recovery.lastError=null;f.position.thesis.commissionAccounting.status='PENDING';
      const status=f.read('UNSAFE');assert.equal(status.lastError.code,'REJECTED_POST_FILL_RISK');
      assert.equal(status.activeIncident.eventId,115);assert.equal(status.lastRecoveredIncident,null);
    });
    test('other engine errors need a later safe resumption; stale or unconfirmed LIVE cannot hide them',()=>{
      const f=incidentFixture();Object.assign(f.event,{metadata:{code:'MARKET_WS_STALE',component:'MARKET'}});
      assert.equal(f.read().activeIncident.code,'MARKET_WS_STALE');
      f.engine.lastRecoveryAt='2026-10-06T16:45:00Z';assert.equal(f.read().lastRecoveredIncident.resolution,'SAFE_RESUMPTION');
      f.recovery.currentSafety.state='VERIFYING';assert.equal(f.read().lastRecoveredIncident,null);
      f.recovery.currentSafety.state='CONFIRMED';f.recovery.accountingWarnings=[{positionId:5}];assert.equal(f.read().lastRecoveredIncident,null);
      f.recovery.accountingWarnings=[];f.recovery.marketFresh=false;assert.equal(f.read().lastRecoveredIncident,null);
    });
    test('restart STOPPED preserves a pre-entry liquidity rejection as history, not an active PLAY error',()=>{
      const f=incidentFixture();f.bot.mode='PAPER';f.bot.state='STOPPED';f.engine.lastRunningAt=null;
      Object.assign(f.event,{id:1529,message:'Contrato inválido.',createdAt:'2026-10-10T06:57:21Z',
        metadata:{code:'REJECTED_EXECUTION_LIQUIDITY',component:'EXECUTION',positionIds:[]}});
      f.recovery.lastError=null;const before=JSON.stringify(f.event),status=f.read();
      assert.equal(status.activeIncident,null);assert.equal(status.lastError,null);
      assert.equal(status.lastHistoricalIncident.eventId,1529);assert.equal(status.lastHistoricalIncident.state,'HISTORICAL');
      assert.equal(JSON.stringify(f.event),before,'no historical evidence is removed');
      f.recovery.lastError={code:'REJECTED_EXECUTION_LIQUIDITY',message:f.event.message};
      assert.equal(f.read().activeIncident.eventId,1529,'a current failure is never suppressed');
      f.recovery.lastError=null;f.event.metadata.positionIds=[999];
      assert.equal(f.read().activeIncident.eventId,1529,'possible exposure remains an active incident');
      f.event.metadata.positionIds=[];f.recovery.executionState='RECONCILIATION_REQUIRED';
      assert.equal(f.read().activeIncident.eventId,1529,'unconfirmed execution is not hidden');
    });

    function activityFixture(){
     const now=Date.UTC(2026,8,30,10),bot={state:'RUNNING',mode:'PAPER',settlementAsset:'USDT'},policy={maxOpenPositions:4};
     const engine={market:{active:true,fresh:()=>true},watchRows:Array.from({length:8},()=>({})),analysisBusy:new Set(),scanTimer:1,nextScanAt:now+120000};
     const market={state:'CONNECTED'},risk={state:'NORMAL'},projection=new Activity();
     cfg.databaseLeaseReady=true;
     return {now,bot,policy,engine,market,risk,read:(positions=[],at=now)=>projection.read(engine,bot,policy,positions,market,risk,at)};
    }
    const activityPosition=id=>({id,symbol:'TESTUSDT',mode:'PAPER',settlementAsset:'USDT',managedByBot:true,status:'OPEN_PROTECTED'});

    test('engine activity reports real scan stages, consolidated analysis and scheduled waiting',()=>{
     const f=activityFixture();f.engine.scanPromise=Promise.resolve();
     assert.equal(f.read().type,'SCANNING');assert.equal(f.read().message,'Actualizando mercados elegibles');
     f.engine.scanActivity='ACTIVE_WATCH';assert.equal(f.read().message,'Actualizando Active Watch · 8 mercados');
     f.engine.scanPromise=null;f.engine.analysisBusy.add('NEARUSDT');const analyzing=f.read();
     assert.equal(analyzing.type,'ANALYZING');assert.equal(analyzing.symbol,null);assert.match(analyzing.message,/8 mercados/);
     f.engine.analysisBusy.clear();const waiting=f.read();assert.equal(waiting.type,'WAITING_NEXT_SCAN');assert.match(waiting.detail,/~2 min/);
     assert.equal(waiting.nextActionAt,new Date(f.engine.nextScanAt).toISOString());assert.equal(Date.parse(waiting.validUntil)-f.now,15000);
     f.engine.scanTimer=null;assert.equal(f.read().nextActionAt,null);assert.equal(f.read().detail,null);
    });
    test('rapid opportunity symbols are debounced for three seconds, then only the actual stable symbol is shown',()=>{
     const f=activityFixture();f.engine.decisionBusy=true;
     for(const [index,symbol] of ['BTCUSDT','ETHUSDT','NEARUSDT','PUMPUSDT'].entries()){
      f.engine.evaluatingOpportunity={symbol,since:f.now+index*100};const value=f.read([],f.now+index*100+50);
      assert.equal(value.type,'EVALUATING_OPPORTUNITY');assert.equal(value.symbol,null);assert.equal(value.message,'Evaluando oportunidades');
     }
     const stable=f.read([],f.now+3300);assert.equal(stable.symbol,'PUMPUSDT');assert.equal(stable.message,'Evaluando oportunidad en PUMPUSDT');
     f.engine.decisionBusy=false;assert.equal(f.read([],f.now+3301).type,'WAITING_NEXT_SCAN'); // Ended work is never kept as current.
    });
    test('position limit immediately overrides scans and evaluations, counting only own active context',()=>{
     const f=activityFixture(),positions=[1,2,3,4].map(activityPosition);f.engine.decisionBusy=true;f.engine.evaluatingOpportunity={symbol:'BTCUSDT',since:f.now-5000};
     assert.equal(f.read([],f.now).type,'EVALUATING_OPPORTUNITY');
     const capped=f.read(positions,f.now+1);assert.equal(capped.type,'POSITION_LIMIT_REACHED');assert.match(capped.detail,/Gestionando 4 posiciones/);assert.doesNotMatch(capped.message,/Evaluando|Analizando/);
     f.engine.scanPromise=Promise.resolve();assert.equal(f.read(positions,f.now+2).type,'POSITION_LIMIT_REACHED');
     const foreign=[{...positions[0],managedByBot:false},{...positions[0],mode:'LIVE'},{...positions[0],settlementAsset:'USDC'},{...positions[0],strategy:'IMPORTED'}];
     assert.equal(f.read(foreign).type,'EVALUATING_OPPORTUNITY');
    });
    test('PAUSED and STOPPED override current work immediately and management claims require real fresh protected streams',()=>{
     const f=activityFixture(),positions=[activityPosition(1)];f.engine.scanPromise=Promise.resolve();assert.equal(f.read().type,'SCANNING');
     f.bot.state='PAUSED';assert.equal(f.read(positions,f.now+1).type,'PAUSED');assert.match(f.read(positions).detail,/continúan gestionándose/);
     f.engine.market.fresh=()=>false;assert.doesNotMatch(f.read(positions).detail,/continúan gestionándose/);
     f.bot.state='STOPPED';const stopped=f.read([],f.now+2);assert.equal(stopped.type,'STOPPED');assert.match(stopped.detail,/Market Data conectado/);assert.equal(stopped.nextActionAt,null);
     f.market.state='DISCONNECTED';assert.equal(f.read().detail,null);
    });
    test('DEGRADED, lease loss and reconciliation take immediate priority over normal activity and capacity',()=>{
     const f=activityFixture(),positions=[1,2,3,4].map(activityPosition);f.engine.scanPromise=Promise.resolve();assert.equal(f.read().type,'SCANNING');
     f.bot.state='DEGRADED';assert.equal(f.read(positions,f.now+1).type,'DEGRADED');
     f.bot.state='RECONCILING';assert.equal(f.read(positions,f.now+2).type,'RECONCILING');
     f.bot.state='RUNNING';f.engine.liveReconciliationPromise=Promise.resolve();assert.equal(f.read(positions,f.now+3).type,'RECONCILING');
     f.engine.liveReconciliationPromise=null;f.market.state='STALE';assert.equal(f.read(positions,f.now+4).type,'DEGRADED');
     f.market.state='CONNECTED';cfg.databaseLeaseReady=false;
     try{assert.equal(f.read(positions,f.now+5).type,'DEGRADED');}finally{cfg.databaseLeaseReady=true;}
    });
    test('blocked risk never presents normal entry analysis, and protected management is projected separately',()=>{
     const f=activityFixture();f.engine.scanPromise=Promise.resolve();f.risk.state='RISK_LOCKED';f.risk.reason='Límite diario alcanzado';
     const locked=f.read();assert.equal(locked.type,'RISK_LOCKED');assert.equal(locked.detail,'Límite diario alcanzado');
     f.risk.state='NORMAL';f.engine.scanPromise=null;assert.equal(f.read([activityPosition(1)]).type,'MANAGING_POSITIONS');
    });

    function fixture() {
      cfg.databaseLeaseReady = true;
      const bot=row({policy:require('./helpers').currentPolicy(), state: 'RUNNING', mode: 'PAPER', settlementAsset: 'USDT', policy:{...require('./helpers').currentPolicy(),allocatedCapital:100 } });
      const records = [];
      const engine = Object.create(Engine.prototype);
      Object.assign(engine, {
        config: async () => bot, events: { add: async (...args) => records.push(args) },
        market: { snapshot: () => ({ state: 'CONNECTED', watched: ['TESTUSDT'], retryAfterMs: 0 }), fresh: () => true, features: () => ({ '5m': {} }) },
        scanTimer: 1, reconcileTimer: 1, lastScan: new Date(), watchRows: [{ symbol: 'TESTUSDT' }],
        execution: { lock: false, closing: new Set() },
        policy: () => ({ scanMinutes: 5 }), validatePolicy: () => {},
        financial: async () => ({ initialEquity: 100 }), portfolio: { state: async () => ({ state: 'NORMAL' }) },
        stateEpoch: 0, degradation: null, marketDegradePromise: Promise.resolve(),
        recoveryBusy: false, marketRecoveryBusy: false,
      });
      resetModels({ sequelize: { authenticate: async () => {} }, Position: { findAll: async () => [] }, Event: { findOne: async () => null } });
      return { engine, bot, records };
    }

    test('WS stale recovers automatically, with deduplicated transitions and no stale callback regression', async () => {
      const { engine, bot, records } = fixture();
      const sessionStarted = new Date(Date.now()-60000);
      engine.runningSince = sessionStarted;
      let state = 'STALE';
      engine.market.snapshot = () => ({ state, watched: ['TESTUSDT'], retryAfterMs: 0 });
      engine.strategies = { invalidate: () => {} };
      engine.onMarketStatus('STALE', 'TESTUSDT');
      await engine.marketDegradePromise;
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.recoveryStatus(bot).degradedReason, 'MARKET_WS_STALE');
      state = 'CONNECTED';
      await engine.recoverMarket();
      assert.equal(bot.state, 'RUNNING');
      assert.equal(engine.recoveryStatus(bot).degradedReason, null);
      assert.equal(engine.runningSince,sessionStarted,'auto recovery preserves the running session timestamp');
      engine.onMarketStatus('RECONNECTING', 'old callback');
      await engine.marketDegradePromise;
      assert.equal(bot.state, 'RUNNING');
      assert.equal(records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 2);
    });

    test('DB failure requires durable verification; unknown engine failure waits for manual START', async () => {
      const { engine, bot } = fixture();
      await engine.fail(Object.assign(Error('Deadlock found when trying to get lock; try restarting transaction'), { code: 'ER_LOCK_DEADLOCK' }));
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.degradation.autoRecoverable, false);
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.recoveryStatus(bot).infrastructureRecovered, false);
      const other = fixture();
      await other.engine.fail(Object.assign(Error('uncertain execution'), { code: 'UNCERTAIN_ORDER' }));
      await other.engine.recoverDegraded();
      assert.equal(other.bot.state, 'DEGRADED');
      assert.equal(other.engine.recoveryStatus(other.bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
    });

    test('lease loss blocks recovery after reacquisition and reports the manual policy', async () => {
      const { engine, bot, records } = fixture();
      cfg.databaseLeaseReady = false;
      await engine.onLeaseChange(false, 'ECONNRESET');
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.recoveryStatus(bot).leaseStatus, 'LOST');
      cfg.databaseLeaseReady = true;
      await engine.onLeaseChange(true, 'DATABASE_LEASE_ACQUIRED');
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.recoveryStatus(bot).manualStartReason, 'LEASE_LOST');
      assert.equal(engine.recoveryStatus(bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
      assert.equal(records.filter(([type]) => type === 'ENGINE_RECOVERED_WAITING_FOR_MANUAL_START').length, 1);
    });

    test('lease loss overrides an existing auto-recoverable degradation', async () => {
      const { engine, bot } = fixture();
      await engine.degrade('MARKET_WS_STALE', 'MARKET_WS', null, true);
      cfg.databaseLeaseReady = false;
      await engine.onLeaseChange(false, 'ECONNRESET');
      cfg.databaseLeaseReady = true;
      await engine.onLeaseChange(true, 'DATABASE_LEASE_ACQUIRED');
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      assert.equal(engine.recoveryStatus(bot).manualStartReason, 'LEASE_LOST');
    });

    test('queued old recovery cannot undo an explicit STOP', async () => {
      const { engine, bot } = fixture();
      await engine.degrade('MARKET_WS_STALE', 'MARKET_WS', null, true);
      const old = engine.degradation;
      engine.runningSince = new Date(Date.now()-60000);
      await engine.setState('STOPPED', 'operator stop');
      assert.equal(engine.runningSince,null);
      await engine.setState('RUNNING', 'old callback', { expectedFrom: 'DEGRADED', expectedIncident: old });
      assert.equal(bot.state, 'STOPPED');
    });

    test('uncertain position and stale scanner prevent automatic recovery', async () => {
      const { engine, bot } = fixture();
      await engine.degrade('TRANSIENT_DATABASE_ERROR', 'DATABASE', 'ER_LOCK_DEADLOCK', true);
      db.Position.findAll = async () => [{ managedByBot: true, status: 'RECONCILING' }];
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      db.Position.findAll = async () => [];
      engine.lastScan = new Date(0);
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
    });

    test('DEGRADED ticks manage open positions but do not evaluate entries', async () => {
      const { engine, bot } = fixture();
      bot.state = 'DEGRADED';
      let exits = 0;
      Object.assign(engine, {
        pendingTicks: new Map(), tickBusy: new Set(), exits: { onPrice: async () => { exits++; } },
        universe: { get: () => null },
      });
      engine.market.timeframeFresh = () => false;
      engine.market.books = new Map();
      await engine.onTick('TESTUSDT', { close: 100 });
      assert.equal(exits, 1);
      assert.equal(engine.tickBusy.size, 0);
    });

    test('temporary public REST scanner failure waits for a successful new scan', async () => {
      const { engine, bot } = fixture();
      await engine.fail(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' }), 'SCANNER');
      assert.equal(engine.degradation.reason, 'PUBLIC_REST_UNAVAILABLE');
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      engine.lastScan = new Date(Date.now() + 1);
      await engine.recoverDegraded();
      assert.equal(bot.state, 'RUNNING');
    });

    test('temporary DB failure remains degraded while lease or market is unavailable', async () => {
      const { engine, bot } = fixture();
      await engine.fail(Object.assign(Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }));
      cfg.databaseLeaseReady = false;
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
      cfg.databaseLeaseReady = true;
      engine.market.snapshot = () => ({ state: 'STALE', watched: ['TESTUSDT'], retryAfterMs: 10 });
      await engine.recoverDegraded();
      assert.equal(bot.state, 'DEGRADED');
    });

    test('manual START after lease recovery reaches RUNNING without duplicate scan timer', async () => {
      const { engine, bot, records } = fixture();
      await engine.degrade('LEASE_LOST', 'DATABASE_LEASE', 'ECONNRESET', false);
      engine.degradation.infrastructureRecovered = true;
      let scans = 0, watches = 0;
      Object.assign(engine, {
        scan: async () => { scans++; }, watchRows: [{ symbol: 'TESTUSDT' }],
        market: { connected: true, snapshot:()=>({state:'CONNECTED',globalFresh:true}),fresh: () => true, features: () => ({ '5m': {} }), watch: async () => { watches++; } },
        telegram: { send: async () => {} }, universe: { rows: [] },
        snapshot: async () => ({ state: bot.state }),
      });
      engine.scanTimer = setInterval(() => {}, 100000);
      const oldTimer = engine.scanTimer;
      try {
        const result = await engine.start();
        assert.equal(result.state, 'RUNNING');
        assert.equal(bot.state, 'RUNNING');
        assert.equal(scans, 1);
        assert.equal(watches, 1);
        assert.notEqual(engine.scanTimer, oldTimer);
        assert.equal(records.filter(([type]) => type === 'ENGINE_STATE_CHANGED').length, 3);
      } finally { clearInterval(oldTimer); clearInterval(engine.scanTimer); }
    });
    function metadataStartFixture(){
      const f=fixture(),Binance=service('binance'),symbol='币安人生USDT';
      f.bot.state='STOPPED';f.bot.paperGeneration=1;
      f.engine.binance=new Binance({},{});
      const metadata={symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',
        filters:[{filterType:'PRICE_FILTER',tickSize:'.0001'},{filterType:'LOT_SIZE',stepSize:'1',minQty:'1',maxQty:'100000'}]};
      f.engine.binance.publicClient={futuresExchangeInfo:async()=>({symbols:[metadata]})};
      Object.assign(f.engine,{scan:async()=>{assert.equal(f.engine.binance.snapshot().exchangeInfoReady,true);},
        watchRows:[{symbol}],universe:{rows:[]},restoreCooldowns:async()=>{},
        market:{snapshot:()=>({state:'CONNECTED',globalFresh:true}),fresh:()=>true,features:()=>({'5m':{}}),
          watch:async symbols=>{for(const name of symbols)f.engine.binance.assertKnownSymbol(name);},stop(){}},
        snapshot:async()=>({state:f.bot.state}),exits:{restorePaper(){},trackPosition(p){f.engine.binance.assertKnownSymbol(p.symbol);}}});
      return {...f,symbol,metadata};
    }
    test('Unicode metadata -> recovered PAPER STOPPED -> PLAY RUNNING preserves positions and old rejected Opportunity',async()=>{
      const {engine,bot,records,symbol}=metadataStartFixture();
      const positions=[{id:12,symbol,mode:'PAPER',status:'OPEN_PROTECTED',quantity:100,remainingQuantity:67,
        stopPrice:.55,targetPrice:.62,exitState:{partialTaken:true,stopUpdates:[{reason:'BREAK_EVEN',price:.57}]}}];
      const opportunity={id:181,symbol,status:'REJECTED_EXECUTION_LIQUIDITY',positionId:null};
      const historical={id:1529,type:'ENGINE_ERROR',message:'Contrato inválido.',createdAt:'2026-10-10T06:57:21Z',
        metadata:{code:'REJECTED_EXECUTION_LIQUIDITY',component:'EXECUTION',positionIds:[]}};
      const before=JSON.stringify({positions,opportunity}),reads=[];
      db.Position.findAll=async()=>positions;
      // START may restore active subscription owners, but must never rewrite
      // or rearm the historical terminal Opportunity.
      db.Opportunity={findAll:async({where})=>{
        assert.deepEqual(where.status,['DETECTED','WATCHING','READY']);
        assert.equal(where.mode,'PAPER');assert.equal(where.settlementAsset,bot.settlementAsset);
        return where.status.includes(opportunity.status)?[opportunity]:[];
      }};
      engine.snapshot=async()=>({state:bot.state,...engine.incidentStatus(bot,'HEALTHY',[historical],positions,
        {lastError:null,executionState:'CONFIRMED',marketFresh:true,accountingWarnings:[]})});
      const load=engine.binance.publicClient.futuresExchangeInfo;
      engine.binance.publicClient.futuresExchangeInfo=async()=>{reads.push('metadata');return load();};
      try{
        await engine.initialize();assert.equal(bot.state,'STOPPED');assert.equal(engine.binance.snapshot().exchangeInfoReady,true);
        assert.equal((await engine.snapshot()).activeIncident,null);
        const result=await engine.start();assert.equal(result.state,'RUNNING');assert.equal(result.activeIncident,null);
        assert.equal(result.lastRecoveredIncident.eventId,1529);assert.deepEqual(reads,['metadata']);
        assert.equal(bot.paperGeneration,1);assert.equal(JSON.stringify({positions,opportunity}),before);
        assert.equal(records.filter(([type])=>type==='PAPER_RECOVERED').length,1);
        assert.equal(records.filter(([type])=>type==='ENGINE_START_PREFLIGHT_CONFIRMED').length,1);
      }finally{clearInterval(engine.reconcileTimer);clearInterval(engine.scanTimer);}
    });
    test('PLAY waits for cold official metadata before scanning or opening subscriptions',async()=>{
      const {engine,bot,metadata}=metadataStartFixture();let release,scans=0,watches=0;
      engine.binance.publicClient.futuresExchangeInfo=()=>new Promise(resolve=>{release=()=>resolve({symbols:[metadata]});});
      engine.scan=async()=>{scans++;assert.equal(engine.binance.snapshot().exchangeInfoReady,true);};
      engine.market.watch=async()=>{watches++;assert.equal(engine.binance.snapshot().exchangeInfoReady,true);};
      try{
        const start=engine.start();await new Promise(resolve=>setImmediate(resolve));
        assert.equal(bot.state,'STARTING');assert.equal(engine.startAttempt.phase,'EXCHANGE_METADATA');
        assert.equal(scans,0);assert.equal(watches,0);assert.equal(engine.binance.snapshot().exchangeInfoReady,false);
        release();assert.equal((await start).state,'RUNNING');assert.equal(scans,1);assert.equal(watches,1);
      }finally{clearInterval(engine.scanTimer);}
    });
    test('unavailable metadata rejects PLAY with its technical cause and keeps STOPPED, not a liquidity rejection',async()=>{
      const {engine,bot,records}=metadataStartFixture();let scans=0;
      engine.binance.publicClient.futuresExchangeInfo=async()=>{throw Error('fixture metadata unavailable');};
      engine.scan=async()=>{scans++;};db.Position.count=async()=>0;
      await assert.rejects(engine.start(),error=>error.code==='EXCHANGE_METADATA_NOT_READY' && error.status===503 && error.cause.code==='BINANCE_READ_ERROR');
      assert.equal(bot.state,'STOPPED');assert.equal(scans,0);assert.equal(engine.binance.snapshot().exchangeInfoReady,false);
      assert.equal(engine.startAttempt.lastError.code,'EXCHANGE_METADATA_NOT_READY');
      assert.equal(records.some(([type])=>type==='ENGINE_START_PREFLIGHT_CONFIRMED'),false);
    });
    test('failed metadata recovery stops before any recovered subscription and preserves position state',async()=>{
      const {engine,bot,records,symbol}=metadataStartFixture(),position={id:12,symbol,quantity:100,remainingQuantity:67};
      db.Position.findAll=async()=>[position];const before=JSON.stringify(position);let subscriptions=0;
      engine.binance.publicClient.futuresExchangeInfo=async()=>{throw Error('fixture metadata unavailable');};
      engine.exits.trackPosition=()=>{subscriptions++;};engine.market.watch=async()=>{subscriptions++;};
      try{
        await engine.initialize();assert.equal(bot.state,'STOPPED');assert.equal(subscriptions,0);
        assert.equal(JSON.stringify(position),before);assert.equal(engine.binance.snapshot().exchangeInfoReady,false);
        assert.equal(records.filter(([type])=>type==='PAPER_RECOVERY_ERROR').length,1);
        assert.equal(records.some(([type])=>type==='PAPER_RECOVERED'),false);
      }finally{clearInterval(engine.reconcileTimer);}
    });

    test('MarketService watch keeps one socket and one watchdog for the same symbols', async () => {
      const Market = service('market');
      let sockets = 0;
      const market = new Market({ candlesWs: () => { sockets++; return () => {}; } }, () => {}, () => {});
      market.hydrate = async symbol => { market.books.set(symbol, {}); market.frameUpdated.set(symbol, {}); };
      try {
        await market.watch(['TESTUSDT']);
        const watchdog = market.watchdog;
        await market.watch(['TESTUSDT']);
        assert.equal(sockets, 2);
        assert.equal(market.streams.size, 1);
        assert.equal(market.micro.sockets.size,1);
        assert.equal(market.watchdog, watchdog);
      } finally { market.stop(); }
    });

    test('watchdog degrades when a required HTF is stale despite fresh 5m ticks', async () => {
      const Market = service('market');
      const statuses = [];
      const market = new Market({}, () => {}, (state, reason) => statuses.push([state, reason]));
      market.active = true;
      market.streams.set('TESTUSDT', () => {});
      market.last.set('TESTUSDT', Date.now());
      market.frameUpdated.set('TESTUSDT', { '5m': Date.now(), '15m': 0, '1h': Date.now(), '4h': Date.now() });
      market.desiredSymbols.add('TESTUSDT');
      market.hydrate = async (symbol, frames) => {
        assert.deepEqual(frames, ['15m']);
        market.frameUpdated.set(symbol, {...market.frameUpdated.get(symbol),'15m':Date.now()});
      };
      await market.check();
      assert.ok(statuses.some(([state])=>state==='GLOBAL_MARKET_STALE'));
      assert.ok(statuses.some(([state])=>state==='SYMBOL_RECOVERED'));
      assert.equal(market.contextRefreshes,1);
      assert.equal(market.reconnects,0);
    });

    test('restart restores each persisted open PAPER position once and keeps one maintenance timer', async () => {
      const { engine, bot, records } = fixture();
      bot.state = 'DEGRADED';
      const positions = [1, 2, 3].map(id => ({ id, symbol: `P${id}USDT` }));
      db.Position.findAll = async () => positions;
      let watched = [], metadataReady = false, tracked = [];
      engine.restoreCooldowns = async () => {};
      engine.exits = { restorePaper() {}, trackPosition(position) { assert.equal(metadataReady,true,'official metadata precedes recovered mark subscriptions');tracked.push(position.symbol); } };
      engine.binance = { exchange: async () => { metadataReady=true;return {}; } };
      engine.market.watch = async symbols => { watched = symbols; };
      try {
        await engine.initialize();
        const firstTimer = engine.reconcileTimer;
        await engine.initialize();
        assert.deepEqual(watched, ['P1USDT', 'P2USDT', 'P3USDT']);
        assert.equal(bot.state, 'STOPPED');
        assert.notEqual(engine.reconcileTimer, firstTimer);
        assert.equal(records.filter(([type]) => type === 'PAPER_RECOVERED').length, 2);
        assert.deepEqual(tracked, [...watched,...watched]);
      } finally { clearInterval(engine.reconcileTimer); }
    });

  },
  "decision-persistence-incident": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row } = require('./helpers');
    const Engine = service('engine'), lifecycle = service('opportunity-lifecycle');
    const Monitor = service('decision-persistence-health');
    const { Op } = require('sequelize');

    function fixture() {
      const records = [], decisions = [], logs = [], reads = [], bot = { mode: 'PAPER', settlementAsset: 'USDT', paperGeneration: 3 };
      const matches = (record, where) => Object.entries(where).every(([key, value]) => Array.isArray(value) ? value.includes(record[key]) : value === record[key]) &&
        (where[Op.and] || []).every(condition => Number(record.decisionHistory?.accountingPeriod?.generation || 1) === condition.logic);
      let inserts = 0, updates = 0;
      const model = {
        max: async (field, options) => { reads.push({ kind: 'max', field, options }); const rows = records.filter(item => matches(item, options.where)); return rows.length ? Math.max(...rows.map(item => item[field])) : null; },
        findOne: async options => { reads.push({ kind: 'findOne', options }); return [...records].reverse().find(item => matches(item, options.where)) || null; },
        findAll: async ({ where }) => records.filter(item => matches(item, where)),
        findByPk: async id => { reads.push({ kind: 'findByPk', id }); return records.find(item => item.id === id) || null; },
        findOrCreate: async ({ where, defaults }) => {
          const existing = records.find(item => item.opportunityKey === where.opportunityKey);
          if (existing) return [existing, false];
          const result = row({ id: records.length + 1, ...defaults,
            async update(values) { updates++; Object.assign(this, values); return this; }, async reload() { return this; } });
          records.push(result); inserts++; return [result, true];
        },
      };
      resetModels({ Opportunity: model, Decision: { max:async()=>decisions.length?decisions.length:null,findByPk:async()=>decisions.at(-1), findOne: async () => decisions.at(-1), create: async values => { decisions.push(values); return values; } } });
      const logger = Object.fromEntries(['error', 'warn', 'info'].map(level => [level, data => logs.push({ level, ...data })]));
      const engine = () => {
        const result = Object.create(Engine.prototype);
        Object.assign(result, { config: async () => bot, policy: () => ({ minScore: 60, opportunityTtlMinutes: 5 }),
          cycleId: 'scan-1', opportunities: new Map(), events: { add: async () => {} }, logger,
          strategies: { alphaPending: new Map(), contexts: new Map(), pullbackTrace: { states: new Map() } } });
        return result;
      };
      const e = engine(), now = Date.now();
      const signal = (id, score = undefined, extra = {}) => ({ id, symbol: 'PONSUSDT', strategy: 'BREAKOUT', direction: 'SHORT', regime: 'TREND_DOWN', score,
        timestamp: now, createdAt: new Date(now).toISOString(), validUntil: now + 300000, invalidationPrice: .415,
        breakoutEvidence: { level: .4121, rangeLow: .4121, rangeHigh: .4285 }, regimeTransition: { at: now - 1000, from: null },
        featuresSnapshot: { exchangeFilters: [{ filterType: 'PRICE_FILTER', tickSize: '0.0001' }], '5m': { close: .412, atr: .002 }, '15m': { rangeLow: .4121, rangeHigh: .4285 } }, ...extra });
      const observe = async (previous, price = .4121, extraFeatures = {}, reason = 'Ruptura perdida o extensión excesiva', observedAt = now + 1000) => {
        const result = await e.observeDetection({ pending: new Map(previous ? [['PONSUSDT:BREAKOUT', previous]] : []), candidate: null },
          { outcomes: [{ strategy: 'BREAKOUT', eligible: true, direction: 'SHORT', status: 'NO_SETUP', reason }], opportunities: [] },
          'PONSUSDT', { '5m': { close: price, atr: .002 }, '15m': { rangeLow: .4121, rangeHigh: .4285 }, ...extraFeatures }, { strategyPolicies: { BREAKOUT: { maxExtensionAtr: 1.8 } } }, observedAt, bot);
        await Promise.all([...e.observationJobs || []]); return result;
      };
      return { e, engine, signal, observe, model, records, decisions, logs, reads, bot, now, counts: () => ({ inserts, updates }) };
    }

    test('sort-memory regression: newest active id wins over newer terminals and unrelated identities without ordering JSON', async () => {
      const f = fixture(), first = await f.e.persistOpportunity(f.signal('first'), 'WATCHING');
      const copy = (id, extra = {}) => row({ ...first, id, opportunityKey: 'fixture-' + id, decisionHistory: structuredClone(first.decisionHistory), ...extra });
      const active = copy(4), terminal = copy(9, { status: 'EXPIRED' });
      active.decisionHistory.largeEvidence = 'x'.repeat(350000);
      const foreign = [
        copy(10, { mode: 'LIVE' }), copy(11, { settlementAsset: 'USDC' }),
        copy(12, { symbol: 'OTHERUSDT' }), copy(13, { strategy: 'TREND_PULLBACK' }),
        copy(14, { direction: 'LONG' }),
        copy(15, { decisionHistory: { ...structuredClone(first.decisionHistory), accountingPeriod: { generation: 99 } } }),
      ];
      f.records.splice(0, f.records.length, active, terminal, ...foreign, first);
      const terminalBefore = JSON.stringify(terminal), countBefore = f.records.length;
      f.reads.length = 0;
      const signal = f.signal('rearmed', 65), record = await f.e.persistOpportunity(signal, 'WATCHING');
      assert.equal(record.id, 4); assert.equal(signal.dbId, 4);
      assert.equal(f.records.length, countBefore); assert.equal(f.counts().inserts, 1);
      assert.equal(JSON.stringify(terminal), terminalBefore);
      assert.deepEqual(f.reads.map(read => read.kind), ['max', 'findByPk']);
      assert.equal(f.reads[0].field, 'id'); assert.equal(f.reads[0].options.order, undefined);
      assert.equal(f.reads[0].options.group, undefined); assert.equal(f.reads[0].options.limit, undefined);
      assert.deepEqual(f.reads[0].options.where.status, ['DETECTED', 'WATCHING', 'READY']);
      assert.equal(f.reads[0].options.where[Op.and][0].logic, 3);
      assert.equal(f.reads[1].id, 4);
    });

    test('empty active aggregate falls back to the same latest terminal without reviving or duplicating it', async () => {
      const f = fixture(), signal = f.signal('first'), record = await f.e.persistOpportunity(signal, 'WATCHING');
      await f.e.finalizeOpportunity(signal, 'EXPIRED', {}, null, 'TTL');
      const before = JSON.stringify(record); f.reads.length = 0;
      const duplicate = f.signal('duplicate'); await f.e.persistOpportunity(duplicate, 'WATCHING');
      assert.equal(duplicate.dbId, record.id); assert.equal(duplicate.lifecycleTerminal, true);
      assert.equal(f.records.length, 1); assert.equal(JSON.stringify(record), before);
      assert.deepEqual(f.reads.map(read => read.kind), ['max', 'max', 'findByPk']);
      assert.equal(f.reads[1].options.attributes, undefined);
      assert.equal(f.reads[1].options.order, undefined);
      assert.equal(f.reads[1].options.where.status, undefined);
    });

    test('failed active lookup remains a persistence failure, never an empty result authorizing a duplicate', async () => {
      const f = fixture(), max = f.model.max;
      const cause = Object.assign(new Error('Out of sort memory'), { name: 'SequelizeDatabaseError', original: { code: 'ER_OUT_OF_SORTMEMORY', sqlState: 'HY001' } });
      f.model.max = async () => { throw cause; };
      await assert.rejects(f.e.persistOpportunity(f.signal('first'), 'WATCHING'), error => error === cause);
      assert.equal(f.records.length, 0); assert.equal(f.counts().inserts, 0); assert.equal(f.reads.length, 0);
      assert.equal(f.e.persistenceHealth().snapshot().state, 'DEGRADED');
      assert.equal(f.logs[0].dbCode, 'ER_OUT_OF_SORTMEMORY'); assert.equal(f.logs[0].sqlState, 'HY001');
      f.model.max = max;
      await f.e.persistOpportunity(f.signal('recovered'), 'WATCHING');
      assert.equal(f.records.length, 1); assert.equal(f.e.persistenceHealth().snapshot().state, 'CONFIRMED');
    });

    test('real MySQL dialect compiles active MAX without ORDER BY, joins or payload projection; fallback stays bounded', async () => {
      const f = fixture(); await f.e.persistOpportunity(f.signal('sql-contract'), 'WATCHING');
      const fs = require('node:fs'), vm = require('node:vm'), Sequelize = require('sequelize'), module = { exports: {} };
      vm.runInNewContext(fs.readFileSync(require.resolve('../src/models'), 'utf8'), { module,
        require: name => name === 'sequelize' ? Sequelize : name === '../config'
          ? { db: { database: 'unit_test_only', username: 'none', password: 'none', host: '127.0.0.1', port: 1 } }
          : name === '../services/database-options' ? service('database-options')
          : name === '../services/technical-metrics' ? service('technical-metrics')
          : name === '../services/record-persistence' ? service('record-persistence')
          : assert.fail('unexpected dependency ' + name) });
      const isolated = module.exports, queries = [];
      isolated.sequelize.connectionManager.getConnection = async () => assert.fail('database access forbidden');
      isolated.sequelize.query = async sql => { queries.push(sql); return { max: 1, id: 1 }; };
      try {
        const aggregate = f.reads.find(read => read.kind === 'max');
        assert.equal(await isolated.Opportunity.max(aggregate.field, aggregate.options), 1);
        await isolated.Opportunity.max('id',f.reads.filter(read => read.kind === 'max')[1].options);
        await isolated.Opportunity.findByPk(1);
        assert.match(queries[0], /^SELECT max\(`id`\) AS `max` FROM `Opportunities`/i);
        assert.doesNotMatch(queries[0], /ORDER BY|GROUP BY|LIMIT|JOIN|CAST\(/i);
        assert.match(queries[0], /COALESCE\(json_unquote\(json_extract\(`decisionHistory`/i);
        for (const [field, value] of Object.entries({ mode: 'PAPER', settlementAsset: 'USDT', symbol: 'PONSUSDT', strategy: 'BREAKOUT', direction: 'SHORT' }))
          assert.ok(queries[0].includes('`' + field + "` = '" + value + "'"), field + ' filter preserved');
        assert.ok(queries[0].includes("`status` IN ('DETECTED', 'WATCHING', 'READY')"));
        assert.doesNotMatch(queries[0].split(' FROM ')[0], /decisionHistory|features/);
        assert.match(queries[1], /^SELECT max\(`id`\) AS `max` FROM/i);
        assert.doesNotMatch(queries[1], /ORDER BY|LIMIT|GROUP BY|JOIN/i);
        assert.match(queries[2], /WHERE `Opportunity`\.`id` = 1;/);
        assert.doesNotMatch(queries[2], /ORDER BY|JOIN/);
      } finally { await isolated.sequelize.close(); }
    });

    test('A/B/D/I: same breakout loses confirmation, rearms with new UUID/cycle and scores without a new row or renewed TTL', async () => {
      const f = fixture(), a = f.signal('A', 61); a.confirmation = { conditionValidSince: f.now, requiredMs: 15000 };
      const record = await f.e.persistOpportunity(a, 'WATCHING'), detected = record.detectedAt, expiry = record.validUntil;
      await f.observe(a);
      assert.equal(record.status, 'DETECTED'); assert.equal(record.finalizedAt, undefined);
      assert.equal(record.decisionHistory.episode.resetComplete, undefined);
      for (const [i, score] of [64, 62, 65].entries()) {
        const b = f.signal('B' + i, score, { timestamp: f.now + 20000, createdAt: new Date(f.now + 20000).toISOString(), validUntil: f.now + 320000 });
        b.setupQuality = score; b.scoreSnapshot = service('score-snapshot').capture(b, {}, score, {});
        f.e.cycleId = 'scan-' + (i + 2); await f.e.persistOpportunity(b, 'WATCHING');
        assert.equal(b.dbId, a.dbId); assert.equal(b.validUntil, f.now + 300000);
      }
      assert.equal(f.records.length, 1); assert.equal(record.detectedAt, detected); assert.equal(record.validUntil, expiry);
      assert.equal(record.cycleId, 'scan-1'); assert.equal(record.score, 65);
      assert.equal(record.decisionHistory.lifecycle.filter(item => item.type === 'OPPORTUNITY_CREATED').length, 1);
      assert.ok(record.decisionHistory.lifecycle.filter(item => item.type === 'SCORE_RECALCULATED').length >= 3);
    });

    test('C: 100 concurrent callbacks for the same structure serialize to one persisted Opportunity', async () => {
      const f = fixture();
      await Promise.all(Array.from({ length: 100 }, (_, i) => f.e.persistOpportunity(f.signal('uuid-' + i, 61 + i % 4), 'WATCHING')));
      assert.equal(f.counts().inserts, 1); assert.equal(f.records.length, 1); assert.equal(f.e.opportunityPersistence.size, 0);
    });

    test('SHIB regression: a batch certificate loss after an intrabar reset is nonterminal and repeated rearms retain one episode', async () => {
      const f = fixture(), reason = 'La confirmación vigente desapareció o se reinició.';
      let signal = f.signal('A', 61.99);
      signal.confirmation = { conditionValidSince: f.now, requiredMs: 10000, confirmationAt: f.now + 10000 };
      const record = await f.e.persistOpportunity(signal, 'READY'), detected = record.detectedAt, expiry = record.validUntil;
      for (let i = 0; i < 3; i++) {
        await f.observe(signal);
        // Reproduce the already-approved batch finishing its READY write after
        // the tick reset, then refusing to execute the obsolete certificate.
        await f.e.updateOpportunityRecord(record, () => ({ status: 'READY' }));
        await f.e.rejectOpportunity(signal, 'REJECTED_SETUP_NO_LONGER_VALID', reason);
        assert.equal(record.status, 'DETECTED');
        assert.equal(record.finalizedAt, undefined);
        assert.equal(record.decisionHistory.terminal ?? null, null);
        assert.equal(record.decisionHistory.episode.resetComplete, undefined);
        signal = f.signal('rearm-' + i, 62 + i, { timestamp: f.now + 20000 + i * 1000, validUntil: f.now + 320000 + i * 1000 });
        await f.e.persistOpportunity(signal, 'WATCHING');
        assert.equal(signal.dbId, record.id);
        assert.equal(signal.validUntil, f.now + 300000);
      }
      assert.equal(f.records.length, 1);
      assert.equal(record.detectedAt, detected); assert.equal(record.validUntil, expiry);
      assert.equal(record.score, 64);
      assert.equal(f.decisions.length, 0, 'confirmation oscillations do not add terminal rejection decisions');
      assert.equal(record.decisionHistory.lifecycle.filter(e => e.type === 'OPPORTUNITY_CREATED').length, 1);
      assert.equal(record.decisionHistory.lifecycle.filter(e => e.type === 'SIGNAL_REARMED').length, 3);
      assert.equal(record.decisionHistory.lifecycle.some(e => e.type === 'OPPORTUNITY_REJECTED'), false);
    });

    test('SHIB return to broken level retains the episode and TTL for retest/reclaim', async () => {
      const f = fixture(), a = f.signal('A', 61.99), record = await f.e.persistOpportunity(a, 'READY');
      const closedAt = f.now + 15000, features = { '5mClosed': { openTime: closedAt - 300000, close: .4121 } };
      await f.observe(a, .4121, features, undefined, closedAt - 1);
      assert.equal(record.status, 'DETECTED');
      const b = f.signal('B', 62); await f.e.persistOpportunity(b, 'DETECTED');
      assert.equal(b.dbId, a.dbId); assert.equal(f.records.length, 1);
      await f.observe(b, .4121, features, undefined, closedAt);
      assert.equal(record.status, 'DETECTED');
      assert.equal(record.decisionHistory.episode.resetComplete, undefined);
      const next = f.signal('C', 63, { timestamp: closedAt + 911, createdAt: new Date(closedAt + 911).toISOString(), validUntil: closedAt + 300000 });
      await f.e.persistOpportunity(next, 'DETECTED');
      assert.equal(next.dbId, record.id); assert.equal(f.records.length, 1);
      assert.equal(record.validUntil.getTime(), f.now + 300000);
      assert.equal(next.validUntil, f.now + 300000);
    });

    test('lost certificate cannot revive an expired, structurally invalidated or executed episode', async () => {
      for (const status of ['EXPIRED', 'INVALIDATED', 'EXECUTED']) {
        const f = fixture(), a = f.signal('A', 64), record = await f.e.persistOpportunity(a, 'READY');
        await f.e.finalizeOpportunity(a, status, {}, status === 'EXECUTED' ? 42 : null, status);
        const terminal = structuredClone(record.decisionHistory.terminal);
        await f.e.rejectOpportunity(a, 'REJECTED_SETUP_NO_LONGER_VALID', 'La confirmación vigente desapareció o se reinició.');
        const duplicate = f.signal('B', 65); await f.e.persistOpportunity(duplicate, 'WATCHING');
        assert.equal(record.status, status); assert.deepEqual(record.decisionHistory.terminal, terminal);
        assert.equal(record.positionId, status === 'EXECUTED' ? 42 : null);
        assert.equal(duplicate.lifecycleTerminal, true); assert.equal(f.records.length, 1);
      }
    });

    test('old batch rejection racing a concurrent rearm cannot erase the current instance or execution ownership', async () => {
      const f = fixture(), a = f.signal('A', 64), record = await f.e.persistOpportunity(a, 'READY'), b = f.signal('B', 65);
      await Promise.all([f.e.rejectOpportunity(a, 'REJECTED_SETUP_NO_LONGER_VALID', 'La confirmación vigente desapareció o se reinició.'), f.e.persistOpportunity(b, 'WATCHING')]);
      assert.equal(f.records.length, 1); assert.equal(record.decisionHistory.activeInstance, 'B');
      assert.equal(record.status, 'WATCHING'); assert.equal(record.finalizedAt, undefined);
      f.e.opportunityHandoffs = new Set(['B']);
      const c = f.signal('C', 66); await f.e.persistOpportunity(c, 'WATCHING');
      assert.equal(c.lifecycleTerminal, true); assert.equal(record.decisionHistory.activeInstance, 'B');
      await f.e.finalizeOpportunity(b, 'EXECUTED', {}, 42, 'Entrada ejecutada');
      await f.e.rejectOpportunity(a, 'REJECTED_SETUP_NO_LONGER_VALID', 'La confirmación vigente desapareció o se reinició.');
      assert.equal(record.status, 'EXECUTED'); assert.equal(record.positionId, 42); assert.equal(f.records.length, 1);
    });

    test('real Breakout detector confirmation loss and rearm preserve DB identity and original runtime TTL', async () => {
      const f = fixture(), e = f.e, p = ({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).mergePolicy({ strategyPolicies: { TREND_PULLBACK: { enabled: false }, MEAN_REVERSION: { enabled: false } } });
      e.strategies = new (service('strategies').StrategyEngine)(); e.policy = () => p;
      const regime = { name: 'TREND_UP', confidence: 85, regimeQuality: 80, volatility: 'NORMAL' };
      const context = { close: 101.4, open: 100, high: 102, low: 99, ema20: 101.1, ema50: 99, ema20Slope: .3, atr: 2, atrPct: 1, atrPercentile: 50, relativeAtrPercentile: 50, emaSeparationAtr: 1.05, directionalEfficiency: .8, rsi: 55, roc5: .3, volumeRatio: 1, volumeRatioRaw: 1, openTime: f.now - 60000, rangeHigh: 101, rangeLow: 95, recentLow: 99, recentHigh: 103, higherLow: true, lowerHigh: false, compression: .6, atrExpansionRatio: 1.3, currentAtr: 2, referenceAtr: 2 / 1.3, bodyToRange: .8, closeLocation: .9, returns: [] };
      const features=require('../test-support/scalping-fixture').frames('BREAKOUT','LONG',f.now);
      const acceptedClose=Math.floor(f.now/60000)*60000;
      features.microCandles=[{openTime:acceptedClose-60000,closeTime:acceptedClose,eventTime:acceptedClose,receivedAt:acceptedClose,closed:true,open:99.9,close:100.6,high:100.65,low:99.6,volume:30}];
      const market = { settlementAsset: 'USDT', quoteVolume: 1e9, liquidityProxy: 1e9, spreadPct: .01, funding: 0, filters: [{ filterType: 'PRICE_FILTER', tickSize: '.01' }] };
      const evaluate = async at => {
        const before = service('decision-observability').capture(e.strategies, 'TESTUSDT');
        const result = e.strategies.detectDetailed('TESTUSDT', regime, features, market, p, at);
        assert.equal(await e.observeDetection(before, result, 'TESTUSDT', features, p, at, f.bot), true);
        for (const detected of result.detected || []) await e.persistOpportunity(detected, 'DETECTED');
        for (const raw of result.opportunities) await e.persistOpportunity(service('scoring').score(raw), 'WATCHING');
        await Promise.all([...e.observationJobs || []]); return result;
      };
      const a = (await evaluate(f.now)).detected[0]; assert.ok(a);
      await evaluate(f.now + 15000); assert.equal(f.records[0].status, 'DETECTED');
      const acceptedAt=Math.ceil(f.now/60000)*60000+60001;require('./micro-fixture').micro(features,f.now,acceptedAt);
      await evaluate(acceptedAt);assert.equal(f.records[0].status,'WATCHING');
      features['5m'].close = 100.1;features['5m'].lastUpdated=acceptedAt+5000;await evaluate(acceptedAt + 5000);
      assert.equal(f.records[0].status, 'DETECTED');
      features['5m'].close = 100.4;features['5m'].lastUpdated=acceptedAt+10000;const b = (await evaluate(acceptedAt + 10000)).detected[0];
      assert.equal(b.id, a.id); assert.equal(b.dbId, a.dbId);
      features['5m'].volumeRatioRaw = 1.1; require('./micro-fixture').micro(features,acceptedAt+5000,acceptedAt+75000,'LONG',100.39);await evaluate(acceptedAt + 75000);
      assert.equal(f.records.length, 1); assert.equal(b.validUntil, f.now + 480000);
      assert.equal(e.strategies.alphaPending.get('TESTUSDT:BREAKOUT').raw.validUntil, f.now + 480000);
      assert.ok(f.records[0].decisionHistory.lifecycle.some(event => event.type === 'WAITING_RECLAIM'));
    });

    test('E: cooldown is one terminal admission result; 100 new UUIDs do not create repeated Opportunities or Decisions', async () => {
      const f = fixture(), a = f.signal('A', 64);
      await f.e.persistOpportunity(a, 'WATCHING'); await f.e.rejectOpportunity(a, 'COOLDOWN', 'Contrato en espera 30 min tras el cierre.');
      await f.observe(null);
      for (let i = 0; i < 100; i++) { const op = f.signal('retry-' + i, 63); await f.e.persistOpportunity(op, 'WATCHING'); assert.equal(op.lifecycleTerminal, true); }
      assert.equal(f.records.length, 1); assert.equal(f.records[0].status, 'COOLDOWN'); assert.equal(f.decisions.length, 1);
    });

    test('F: extension loss, intrabar return, momentum and volume loss remain transient; stop breach is structural', () => {
      const f = fixture(), op = f.signal('A');
      assert.equal(lifecycle.transientReset({ code: 'BREAKOUT_RETURNED_INSIDE_RANGE' }), true);
      assert.equal(lifecycle.transientRejection('Ruptura perdida o extensión excesiva; Volumen de ruptura insuficiente', op), true);
      assert.equal(lifecycle.transientRejection('Invalidación atravesada', op), false);
      assert.equal(lifecycle.episodeResetReason(op, f.e.strategies, { outcomes: [{ strategy: 'BREAKOUT' }] }, { '5m': { close: .4122 }, '15m': { rangeLow: .4121, rangeHigh: .4285 } }), null);
    });

    test('G: a stop breach invalidates the existing episode and records a genuine structural reset', async () => {
      const f = fixture(), a = f.signal('A'); a.confirmation = { conditionValidSince: f.now, requiredMs: 15000 };
      const record = await f.e.persistOpportunity(a, 'DETECTED');
      await f.observe(a, .416, {}, 'Invalidación atravesada');
      assert.equal(record.status, 'INVALIDATED'); assert.equal(record.decisionHistory.episode.resetCode, 'STRUCTURE_INVALIDATED');
    });

    test('H: a new range/level creates a new episode, whereas same tick floats and a process timestamp do not', async () => {
      const f = fixture(), a = f.signal('A'); await f.e.persistOpportunity(a, 'DETECTED');
      const b = f.signal('B', 64, { breakoutEvidence: { level: .41210000000000004, rangeLow: .41210000000000004, rangeHigh: .42850000000000005 }, regimeTransition: { at: f.now + 10000, from: null } });
      await f.e.persistOpportunity(b, 'WATCHING'); assert.equal(f.records.length, 1);
      const c = f.signal('C', 65, { breakoutEvidence: { level: .4119, rangeLow: .4119, rangeHigh: .4285 } });
      await f.e.persistOpportunity(c, 'DETECTED'); assert.equal(f.records.length, 2); assert.equal(f.records[0].status, 'INVALIDATED');
    });

    test('J: expiry does not revive, and an old intrabar reset marker never authorizes another same-structure row', async () => {
      const f = fixture(), a = f.signal('A'); const record = await f.e.persistOpportunity(a, 'DETECTED');
      await f.e.finalizeOpportunity(a, 'EXPIRED', {}, null, 'TTL');
      record.decisionHistory.episode = { ...record.decisionHistory.episode, resetComplete: true, resetCode: 'BREAKOUT_RETURNED_INSIDE_RANGE', resetAt: new Date().toISOString() };
      const b = f.signal('B', 65); await f.e.persistOpportunity(b, 'WATCHING');
      assert.equal(b.lifecycleTerminal, true); assert.equal(f.records.length, 1); assert.equal(record.status, 'EXPIRED');
    });

    test('5m inside the range permits retest; a changed prior range invalidates the episode', async () => {
      const f = fixture(), a = f.signal('A'); const record = await f.e.persistOpportunity(a, 'DETECTED');
      const old = { '5mClosed': { openTime: f.now - 600000, close: .4122 } };
      await f.observe(null, .4122, old); assert.equal(record.status, 'DETECTED');
      await f.observe(null, .4122, { '5mClosed': { openTime: f.now - 200000, close: .4122 } });
      assert.equal(record.status, 'DETECTED'); // A future close is not evidence.
      await f.observe(null, .4122, { '5mClosed': { openTime: f.now - 200000, close: .4122 } }, undefined, f.now + 100001);
      assert.equal(record.status, 'DETECTED');assert.equal(record.decisionHistory.episode.resetComplete,undefined);
      await f.observe(null,.4122,{'15m':{rangeLow:.41,rangeHigh:.4285}});
      assert.equal(record.status,'INVALIDATED');assert.equal(record.decisionHistory.episode.resetCode,'BREAKOUT_LEVEL_CHANGED');
      const b=f.signal('B',undefined,{breakoutEvidence:{level:.41,rangeLow:.41,rangeHigh:.4285}});await f.e.persistOpportunity(b,'DETECTED');assert.equal(f.records.length,2);
    });

    test('K: a fresh engine reuses the same persisted episode after restart despite a new regime initialization timestamp', async () => {
      const f = fixture(), a = f.signal('A'); await f.e.persistOpportunity(a, 'WATCHING');
      const restarted = f.engine(), b = f.signal('B', 65, { regimeTransition: { at: f.now + 10000, from: null } });
      await restarted.persistOpportunity(b, 'WATCHING'); assert.equal(b.dbId, a.dbId); assert.equal(f.records.length, 1);
    });

    test('L: failed commit acknowledgement retains root error and deterministic key, then recovery finds the committed row', async () => {
      const f = fixture(), create = f.model.findOrCreate; let first = true;
      const cause = Object.assign(new Error('Connection lost after commit'), { name: 'SequelizeConnectionError', original: { code: 'ECONNRESET', sqlState: '08S01' } });
      f.model.findOrCreate = async args => { const result = await create(args); if (first) { first = false; throw cause; } return result; };
      await assert.rejects(f.e.persistOpportunity(f.signal('A'), 'DETECTED'), error => error === cause);
      assert.equal(f.e.persistenceHealth().snapshot().state, 'DEGRADED');
      assert.equal(f.logs[0].error.name, 'SequelizeConnectionError'); assert.equal(f.logs[0].dbCode, 'ECONNRESET'); assert.ok(f.logs[0].error.stack);
      const b = f.signal('B'); await f.e.persistOpportunity(b, 'DETECTED'); assert.equal(f.records.length, 1); assert.equal(b.dbId, 1);
      assert.equal(f.e.persistenceHealth().snapshot().state, 'CONFIRMED'); assert.ok(f.logs.some(log => log.type === 'DECISION_PERSISTENCE_RECOVERED'));
    });

    test('M: two concurrent creators use the same DB-unique key even without sharing a process queue', async () => {
      const f = fixture(), other = f.engine();
      await Promise.all([f.e.persistOpportunity(f.signal('A'), 'DETECTED'), other.persistOpportunity(f.signal('B'), 'DETECTED')]);
      assert.equal(f.counts().inserts, 1); assert.equal(f.records.length, 1);
      assert.equal(lifecycle.episodeKey(f.bot, f.signal('uuid-A', 61)), lifecycle.episodeKey(f.bot, f.signal('uuid-B', 65)));
      const noFilters = f.signal('uuid-C', 62); noFilters.featuresSnapshot.exchangeFilters = [];
      assert.equal(lifecycle.episodeKey(f.bot, f.signal('uuid-A')), lifecycle.episodeKey(f.bot, noFilters), 'numeric/string serialization and optional filters do not change an identical structural price');
    });

    test('stale deleted-generation cache is evicted before reload: zero writes, no artificial persistence incident', async () => {
      const f = fixture(), stale = row({ ...f.signal('old'), id: 3, mode: 'PAPER', settlementAsset: 'USDT', status: 'EXPIRED', decisionHistory: { episode: { structure: {} } },
        reload: async () => { throw Object.assign(new Error('Instance could not be reloaded because it does not exist anymore (find call returned null)'), { name: 'SequelizeInstanceError' }); } });
      f.e.opportunityEpisodeRecords = new Map([['old-generation', stale]]);
      assert.equal(await f.observe(null), true); assert.equal(f.e.opportunityEpisodeRecords.size, 0);
      assert.equal(f.counts().updates, 0); assert.equal(f.logs.length, 0);
    });

    test('unavailable lifecycle read blocks that observation and preserves cache/root diagnostics until that operation recovers', async () => {
      const f = fixture(), select = f.model.findAll;
      f.model.findAll = async () => { throw Object.assign(new Error('Deadlock found when trying to get lock'), { name: 'SequelizeDatabaseError', original: { code: 'ER_LOCK_DEADLOCK' } }); };
      assert.equal(await f.observe(null), false); assert.equal(f.e.persistenceHealth().snapshot().state, 'DEGRADED');
      assert.equal(f.logs[0].dbCode, 'ER_LOCK_DEADLOCK'); assert.equal(f.logs[0].retryable, true);
      assert.equal(f.records.length, 0); f.model.findAll = select; assert.equal(await f.observe(null), true);
      assert.equal(f.e.persistenceHealth().snapshot().state, 'CONFIRMED');
    });

    test('context cleanup drains persistence queues and clears deleted-generation episode and Decision caches', async () => {
      const f = fixture(), e = f.e;
      Object.assign(e, { market: { stop() {}, books: new Map(), frameUpdated: new Map() }, pendingTicks: new Map(), tickBusy: new Set(),
        execution: { closing: new Set() }, exits: { flushAll: async () => {} }, universe: { clear() {} }, watchResidence: new Map(),
        features: new Map(), regimes: new Map(), diagnosticSlots: new Map(), journalSlots: new Map() });
      e.strategies.reset = () => {};
      for (const name of ['opportunityEpisodeRecords', 'proDecisionSignatures', 'proDecisionCounts']) e[name] = new Map([['old', {}]]);
      let drained = false; e.opportunityWrites = new Map([['old', new Promise(resolve => setTimeout(() => { drained = true; resolve(); }, 10))]]);
      await e.clearContext(); assert.equal(drained, true);
      for (const name of ['opportunityEpisodeRecords', 'opportunityWrites', 'proDecisionSignatures', 'proDecisionCounts']) assert.equal(e[name].size, 0);
    });

    test('logging counts equivalent failures without repeated stacks; isolated optional error warns, recurring error degrades, recovery clears only its scope', async () => {
      let now = 1000; const logs = [], monitor = new Monitor(Object.fromEntries(['error', 'warn', 'info'].map(level => [level, data => logs.push(data)])), () => now);
      const context = { mode: 'PAPER', symbol: 'ETHUSDT', operation: 'APPEND_LIFECYCLE' }, error = new Error('Telemetry write failed');
      monitor.failure(error, context, false); assert.equal(monitor.snapshot().state, 'WARNING');
      for (let i = 0; i < 100; i++) monitor.failure(error, context, false);
      assert.equal(monitor.snapshot().state, 'DEGRADED'); assert.equal(logs.filter(log => log.error?.stack).length, 1); assert.equal(logs.length, 2);
      monitor.success({ ...context, symbol: 'BTCUSDT' }); assert.equal(monitor.snapshot().state, 'DEGRADED');
      now += 30000; monitor.failure(error, context, false); assert.equal(logs.at(-1).failures, 102);
      monitor.success(context); assert.equal(monitor.snapshot().state, 'CONFIRMED'); assert.equal(logs.at(-1).failures, 102);
    });

  },
  "live-operational-recovery": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const Engine=service('engine'),Execution=service('execution'),Binance=service('binance');
    const ledger=service('live-execution-state'),cfg=require('../src/config');

    function fixture(){
      cfg.liveEnabled=true;cfg.databaseLeaseReady=true;
      const bot=row({policy:require('./helpers').currentPolicy(),mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:require('./helpers').currentPolicy()}),orders=[],positions=[],records=[];
      const engine=Object.create(Engine.prototype);
      resetModels({sequelize:{authenticate:async()=>{}},Order:{findAll:async()=>orders},Position:{findAll:async()=>positions}});
      Object.assign(engine,{config:async()=>bot,events:{add:async(...args)=>records.push(args)},stateEpoch:0,execution:{lock:false,closing:new Set(),revision:1},
        market:{snapshot:()=>({state:'CONNECTED',watched:['TESTUSDT'],retryAfterMs:0}),fresh:()=>true,features:()=>({'5m':{}})},
        scanTimer:1,reconcileTimer:1,lastScan:new Date(),watchRows:[{symbol:'TESTUSDT'}],policy:()=>({scanMinutes:5}),validatePolicy:()=>{},
        financial:async()=>({initialEquity:100}),portfolio:{state:async()=>({state:'NORMAL'})},executionIncidents:[],accountingWarnings:[],
        reconcileLive:async()=>{engine.lastReconciliation=new Date();engine.liveAccount={updatedAt:engine.lastReconciliation};engine.reconciliationHealth().finish();return engine.liveAccount;},
        liveReadiness:async()=>{await engine.reconcileLive();return {checks:[{code:'ACCOUNT_TRADING',ok:true},{code:'RISK_UNLOCKED',ok:true}]};},
      });
      const protectedPosition=()=>row({id:2,symbol:'TESTUSDT',status:'OPEN_PROTECTED',managedByBot:true,remainingQuantity:1,
        thesis:{executionState:{exposure:'PROTECTED',protectionsConfirmed:true,fillConfirmed:true},commissionAccounting:{status:'VALUED'}},
        exchangeSnapshot:{protectionSource:'BINANCE',slOrderId:'sl',tpOrderId:'tp',lastSync:Date.now()+1000}});
      return {engine,bot,orders,positions,records,protectedPosition};
    }

    function startFixture(){
      const f=fixture();f.bot.state='STOPPED';f.bot.policy.allocatedCapital=100;
      Object.assign(f.engine,{policy:()=>({scanMinutes:5,marginMode:'ISOLATED',watchN:1,settlementAsset:'USDT'}),
        scan:async()=>{},snapshot:async()=>f.bot.toJSON(),binance:Object.create(Binance.prototype)});
      f.engine.binance.publicClient={futuresExchangeInfo:async()=>({symbols:[{symbol:'TESTUSDT',status:'TRADING',
        contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',filters:[
          {filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'LOT_SIZE',stepSize:'.001',minQty:'.001',maxQty:'100000'}]}]})};
      f.engine.binance.exchangeWithBrackets=async()=>({});
      f.engine.market.watch=async()=>{};f.engine.market.connected=true;f.engine.market.stop=()=>{};
      require('../src/models').Position.count=async()=>0;
      return f;
    }
    test('START waits for usable multi-timeframe context after transport connects; later readiness continues once with ZERO ENTRY POST',async()=>{
      const f=startFixture();let ready=false,validations=0,posts=0;
      f.engine.startMarketTimeoutMs=1000;
      f.engine.market.features=()=>ready?{'5m':{}}:null;
      const validate=f.engine.liveReadiness;
      f.engine.liveReadiness=async policy=>{validations++;return validate(policy);};
      f.engine.execution.open=async()=>{posts++;};
      const starting=f.engine.start(true);
      try {
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(f.bot.state,'STARTING');assert.equal(f.engine.startAttempt.phase,'MARKET');assert.equal(validations,0);assert.equal(posts,0);
        await assert.rejects(f.engine.start(true),{code:'ENGINE_BUSY'});
        ready=true;await starting;
        assert.equal(f.bot.state,'RUNNING');assert.ok(validations>0);assert.equal(posts,0);
        assert.equal(f.records.filter(([type])=>type==='ENGINE_START_REQUESTED').length,1);
      }finally{clearInterval(f.engine.scanTimer);}
    });
    test('START uses runtime strict majority; one stale symbol does not reject the other two, a tie blocks',async()=>{
      const f=startFixture();f.engine.watchRows=['ACEUSDT','BTCUSDT','ETHUSDT'].map(symbol=>({symbol}));
      f.engine.market.snapshot=()=>({state:'PARTIAL',globalFresh:true});
      f.engine.market.fresh=symbol=>symbol!=='ACEUSDT';
      try{await f.engine.start(true);assert.equal(f.bot.state,'RUNNING');
        assert.equal(f.engine.market.fresh('ACEUSDT'),false);assert.equal(f.engine.startMarketReady(['ACEUSDT','BTCUSDT']),false);
      }finally{clearInterval(f.engine.scanTimer);}
    });
    test('real market preparation timeout fails once, restores STOPPED, preserves baseline and performs ZERO POST',async()=>{
      const f=startFixture();f.engine.startMarketTimeoutMs=5;f.engine.market.features=()=>null;
      let validations=0;f.engine.liveReadiness=async()=>{validations++;};
      await assert.rejects(f.engine.start(true),{code:'MARKET_NOT_READY'});
      assert.equal(f.bot.state,'STOPPED');assert.equal(validations,0);assert.equal(f.bot.policy.allocatedCapital,100);
      assert.equal(f.engine.startPromise,null);assert.equal(f.engine.startAttempt.state,'FAILED');
    });
    test('START awaits the pending private validation, shares its read and reaches RUNNING without orders',async()=>{
      const f=startFixture();let release,reads=0;
      const waiting=new Promise(resolve=>{release=resolve;});
      f.engine.binance.performPrivateDiagnostic=async()=>{reads++;if(reads===1)await waiting;return {ok:true};};
      const originalReadiness=f.engine.liveReadiness;
      f.engine.liveReadiness=async policy=>{await f.engine.binance.privateDiagnostic(policy.settlementAsset);return originalReadiness(policy);};
      const existing=f.engine.binance.privateDiagnostic('USDT');
      const starting=f.engine.start(true);
      try{
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(f.bot.state,'STARTING');assert.equal(reads,1);
        assert.equal(f.engine.binance.privateValidation.state,'VALIDATING');
        await assert.rejects(f.engine.start(true),{code:'ENGINE_BUSY'});
        release();await existing;await starting;
        assert.equal(f.bot.state,'RUNNING');assert.equal(f.engine.binance.privateValidation.state,'CONFIRMED');
        assert.equal(f.records.filter(([type])=>type==='ENGINE_START_REQUESTED').length,1);
      }finally{release();clearInterval(f.engine.scanTimer);}
    });
    test('a real private validation failure keeps STOPPED and returns its Binance error',async()=>{
      const f=startFixture();
      f.engine.liveReadiness=Engine.prototype.liveReadiness;
      f.engine.binance.performPrivateDiagnostic=async()=>{throw Object.assign(Error('Invalid API credentials'),{code:'-2015'});};
      await assert.rejects(f.engine.start(true),{code:'-2015'});
      assert.equal(f.bot.state,'STOPPED');assert.equal(f.engine.binance.privateValidation.state,'FAILED');
      assert.equal(f.engine.startAttempt.lastError.code,'-2015');
      assert.equal(f.engine.startPromise,null);
    });
    test('private validation wait is bounded and a timed-out retry reuses the ongoing read',async()=>{
      const b=Object.create(Binance.prototype);let release,reads=0;
      b.performPrivateDiagnostic=()=>{reads++;return new Promise(resolve=>{release=resolve;});};
      await assert.rejects(b.privateDiagnostic('USDT',5),{code:'ETIMEDOUT'});
      await assert.rejects(b.privateDiagnostic('USDT',5),{code:'ETIMEDOUT'});
      assert.equal(reads,1);assert.equal(b.privateValidation.state,'VALIDATING');
      const final=b.privateDiagnostic('USDT',1000);release({ok:true});await final;
      assert.equal(b.privateValidation.state,'CONFIRMED');assert.equal(b.privateDiagnostics.size,0);
    });
    test('disabled server LIVE authorization is distinct from confirmed private validation',async()=>{
      const f=startFixture();cfg.liveEnabled=false;f.engine.binance.privateValidation={state:'CONFIRMED'};
      try{await assert.rejects(f.engine.start(true),{code:'LIVE_TRADING_GUARD'});assert.equal(f.bot.state,'STOPPED');}
      finally{cfg.liveEnabled=true;}
    });
    test('concurrent START is refused even while the first configuration read is pending',async()=>{
      const f=startFixture();let release;
      f.engine.config=()=>new Promise(resolve=>{release=()=>resolve(f.bot);});
      const first=f.engine.start(true);
      await assert.rejects(f.engine.start(true),{code:'ENGINE_BUSY'});
      await new Promise(resolve=>setImmediate(resolve));
      f.engine.config=async()=>f.bot;cfg.liveEnabled=false;release();
      try{await assert.rejects(first,{code:'LIVE_TRADING_GUARD'});assert.equal(f.bot.state,'STOPPED');}
      finally{cfg.liveEnabled=true;}
    });
    test('F/L: fully verified transient LIVE execution resumes once and clears stale health/error',async()=>{
      const f=fixture();f.positions.push(f.protectedPosition());
      await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2],clientOrderId:'BOTV3_2_ENTRY'}));
      assert.equal(f.bot.state,'DEGRADED');assert.equal(f.engine.degradation.autoRecoverable,true);
      await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');
      const health=f.engine.recoveryStatus(f.bot);assert.equal(health.degradedReason,null);assert.equal(health.executionState,'CONFIRMED');assert.equal(health.lastError,null);
      const count=f.records.length;await f.engine.recoverDegraded();assert.equal(f.records.length,count);
    });

    test('G/M: one unresolved intent blocks recovery despite flat Binance and empty position incidents',async()=>{
      const f=fixture();f.orders.push(row({positionId:2,kind:'SL_REPLACE',status:'SUBMITTING',symbol:'TESTUSDT',clientOrderId:'BOTV3_2_SL_REPLACE'}));
      await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));
      await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');assert.equal(f.engine.degradation.recoveryBlocker,'ORDER_UNCERTAIN');
      const health=f.engine.recoveryStatus(f.bot);assert.equal(health.executionState,'RECONCILIATION_REQUIRED');assert.equal(health.executionIncidents.length,1);
      f.orders[0].status='REJECTED';await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');
    });

    test('M: every unresolved financial/account/lease/market invariant refuses automatic LIVE recovery',async()=>{
      const changes=[f=>{f.positions.push({...f.protectedPosition(),status:'RECONCILING'});},f=>{f.positions.push({...f.protectedPosition(),status:'OPEN_UNPROTECTED'});},
        f=>{const p=f.protectedPosition();p.thesis.executionState.fillConfirmed=false;f.positions.push(p);},
        f=>{const p=f.protectedPosition();p.exchangeSnapshot.tpOrderId=null;f.positions.push(p);},
        f=>{const p=f.protectedPosition();p.thesis.commissionAccounting.status='FILL_UNKNOWN';f.positions.push(p);},
        f=>{const p=f.protectedPosition();p.thesis.stopReplacement={state:'MANUAL_REVIEW_REQUIRED'};f.positions.push(p);},
        f=>{cfg.databaseLeaseReady=false;},f=>{f.engine.market.fresh=()=>false;},
        f=>{f.engine.liveReadiness=async()=>({checks:[{code:'ACCOUNT_TRADING',ok:false}]});},
        f=>{f.engine.portfolio.state=async()=>({state:'RISK_LOCKED'});},
        f=>{f.orders.push({kind:'ENTRY',status:'PARTIALLY_FILLED',positionId:2});}];
      for(const change of changes){const f=fixture();await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));change(f);await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');}
    });

    test('verified legacy execution requires manual START and reports resolved reason',async()=>{
      const f=fixture();await f.engine.degrade('EXECUTION_STATE_UNKNOWN','ENGINE','ORDER_UNCERTAIN',false);
      await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');const health=f.engine.recoveryStatus(f.bot);
      assert.equal(health.degradedReason,'EXECUTION_RECONCILED');assert.equal(health.requiresManualStart,true);assert.equal(health.lastError,null);
      assert.equal(health.recoveryState,'RECOVERED_WAITING_FOR_MANUAL_START');
    });

    test('H: delayed error or recovery callback cannot regress a verified execution or override STOP',async()=>{
      const f=fixture(),error=Object.assign(Error('old timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2],clientOrderId:'BOTV3_2_ENTRY',executionRevision:1});
      await f.engine.fail(error);const old=f.engine.degradation;await f.engine.recoverDegraded();await f.engine.fail(error);assert.equal(f.bot.state,'RUNNING');
      await f.engine.setState('STOPPED','operator stop');await f.engine.setState('RUNNING','old recovery',{reason:'AUTO_RECOVERY',expectedFrom:'DEGRADED',expectedIncident:old});assert.equal(f.bot.state,'STOPPED');
    });

    test('I: reconciliation holds execution gate through asynchronous snapshots and shares one pass',async()=>{
      const f=fixture();f.engine.execution=new Execution(noNetwork);let release,calls=0;
      const gate=new Promise(resolve=>{release=resolve;});f.engine.reconcileLive=Engine.prototype.reconcileLive;
      f.engine.reconcileLiveOnce=async()=>{calls++;await gate;return 'verified';};
      const first=f.engine.reconcileLive(),second=f.engine.reconcileLive();assert.equal(f.engine.execution.reconciling,true);
      await assert.rejects(f.engine.execution.exclusive(()=>assert.fail('must not mutate old snapshot')),{code:'EXECUTION_LOCKED'});
      release();assert.deepEqual(await Promise.all([first,second]),['verified','verified']);assert.equal(calls,1);assert.equal(f.engine.execution.reconciling,false);
    });

    test('recovery rejects a mutation completed during financial validation',async()=>{
      const f=fixture();await f.engine.fail(Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN',positionIds:[2]}));
      f.engine.financial=async()=>{f.engine.execution.revision++;return {};};await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');
    });

    test('manual START uses the same durable order blocker as recovery',async()=>{
      const f=fixture();f.orders.push({kind:'ENTRY',status:'SUBMITTING',positionId:2});
      await assert.rejects(f.engine.livePreflight(true,{marginMode:'ISOLATED'}),{code:'ORDER_UNCERTAIN'});
    });

    test('session replay: -4130 is an explicit rejection, never a timeout and never cancels the old STOP',async()=>{
      const records=[],b=new Binance({}, {add:async(...args)=>records.push(args)});let posts=0,reads=0;
      resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};
      b.orderByClientId=async()=>{reads++;return null;};b.get=async()=>({futuresOrder:async()=>{posts++;throw Object.assign(Error('duplicate close-position'),{code:-4130});}});
      await assert.rejects(b.submit({symbol:'PONSUSDT',newClientOrderId:'BOTV3_2_SL_REPLACE',type:'STOP_MARKET',closePosition:true},{id:2,symbol:'PONSUSDT'},'SL'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-4130});
      assert.equal(posts,1);assert.equal(reads,1);assert.equal(records.at(-1)[3].responseStatus,'REJECTED');
    });

    test('session replay/J: unresolved persisted replacement blocks new ticks and restart',async()=>{
      const p=row({id:2,mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED',symbol:'PONSUSDT',side:'SHORT',quantity:32,remainingQuantity:22,currentStop:.43,thesis:{orderNamespace:'session'},exitState:{}});
      const intents=[row({kind:'SL_REPLACE',status:'SUBMITTING'})];
      resetModels({Position:{findByPk:async()=>p},Order:{findAll:async()=>intents}});
      const b={qPrice:async()=>{throw Error('No new execution permitted');}};
      const e=new Execution(b,{add:async()=>{}});
      for(let i=0;i<10;i++)assert.equal(await e.replaceLiveStop(p,.4231,'BREAK_EVEN'),false);
      assert.equal(await new Execution(b).replaceLiveStop(p,.4231),false);assert.equal(p.currentStop,.43);
    });

    for(const kind of ['SL','TP'])test(`D/E/J: uncertain ${kind} creation survives restart without another POST`,async()=>{
      let posts=0,known=false;const local=row({id:1,kind,status:'SUBMITTING',clientOrderId:`BOTV3_2_${kind}`});
      resetModels({Order:{findOrCreate:async()=>[local,posts===0]}});
      const remote={orderId:'original',status:'NEW',executedQty:0,clientOrderId:local.clientOrderId};
      const b={orderByClientId:async()=>known?remote:null,submit:async()=>{posts++;throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});},poll:async()=>remote};
      const p={id:2,symbol:'TESTUSDT',quantity:1},params={type:kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',closePosition:true};
      await assert.rejects(new Execution(b).order(p,kind,params),{code:'ORDER_UNCERTAIN'});await assert.rejects(new Execution(b).order(p,kind,params),{code:'ORDER_UNCERTAIN'});
      known=true;await new Execution(b).order(p,kind,params);assert.equal(posts,1);assert.equal(local.exchangeOrderId,'original');
    });

    test('ledger includes unresolved intents on CLOSED positions and recognizes conditional terminal states',()=>{
      assert.equal(ledger.unresolved({status:'SUBMITTING',kind:'SL_REPLACE'}),true);
      for(const status of ['FINISHED','EXPIRED','REJECTED','NOT_SENT'])assert.equal(ledger.unresolved({status,kind:'SL'}),false);
      assert.equal(ledger.unresolved({status:'PARTIALLY_FILLED',kind:'ENTRY'}),true);
    });

    test('K: own LIVE partial and STOP management still run during DEGRADED, without evaluating entries',async()=>{
      const f=fixture(),Exit=service('exit'),policy=require('../test-support/historical-position-snapshot.cjs')({strategyPolicies:{MEAN_REVERSION:{trailingAtR:0,timeStopHours:0}}});
      f.bot.state='DEGRADED';const p=row({id:2,mode:'LIVE',symbol:'TESTUSDT',managedByBot:true,status:'OPEN_PROTECTED',strategy:'MEAN_REVERSION',side:'LONG',entryPrice:100,quantity:10,remainingQuantity:10,stopPrice:98,currentStop:98,targetPrice:110,highestPrice:100,lowestPrice:100,initialRiskUsd:20,policySnapshot:policy,thesis:{},exitState:{},openedAt:new Date()});
      let partials=0,stops=0;resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>f.bot},Position:{findAll:async()=>[p],findByPk:async()=>p}});
      Object.assign(f.engine,{pendingTicks:new Map(),tickBusy:new Set(),universe:{get:()=>null},exits:new Exit({closeLiveFraction:async()=>{partials++;await p.update({partialTaken:true,remainingQuantity:5});},replaceLiveStop:async()=>{stops++;await p.update({exitState:{...p.exitState,breakEven:{...p.exitState.breakEven,applied:true}}});}},f.engine.events)});
      f.engine.market.timeframeFresh=()=>false;f.engine.market.books=new Map();
      await f.engine.onTick('TESTUSDT',{close:103});assert.equal(partials,1);
      p.thesis.commissionAccounting={status:'VALUED'};p.entryFee=0.04;p.policySnapshot.liveFeeEstimatePct=.04;
      await f.engine.onTick('TESTUSDT',{close:103});assert.equal(stops,1);assert.equal(f.bot.state,'DEGRADED');
    });

    test('new ENTRY, PARTIAL and another STOP are refused while a legacy financial intent is unresolved',async()=>{
      const p=row({id:2,mode:'LIVE',symbol:'PONSUSDT',managedByBot:true,status:'OPEN_PROTECTED',thesis:{},remainingQuantity:22});
      resetModels({Order:{findAll:async()=>[{kind:'SL_REPLACE',status:'SUBMITTING'}]},Position:{findByPk:async()=>p}});
      const e=new Execution(noNetwork);
      await assert.rejects(e.open({localSetup:{model:require('../src/services/scalping').MODEL,entryPlanVersion:require('../src/services/entry-window').VERSION}}, {}, require('./helpers').currentPolicy(),'LIVE',{}),{code:'REJECTED_ENTRY_GUARD'});
      assert.equal(await e.replaceLiveStop(p,.42),false);assert.equal(await e.closeLiveFraction(p,.33),false);
    });

    test('another CLOSE is refused after an uncertain prior close, including after restart',async()=>{
      resetModels({Position:{findByPk:async()=>({id:2,managedByBot:true})},Order:{findOne:async()=>({kind:'CLOSE',status:'SUBMITTING'})}});
      assert.equal(await new Execution(noNetwork).closeLive({id:2,managedByBot:true}),false);
    });

    async function requireReconciliation(f, reason = 'RECONCILIATION_REQUIRED', code) {
      await f.engine.setState('RECONCILING', 'fixture mismatch', {
        reason, code, component: 'LIVE_RECONCILIATION', autoRecoverable: true, expectedFrom: 'RUNNING', positionIds: [2],
      });
    }

    test('incident regression: flat Binance and consistent DB leave RECONCILING automatically exactly once', async () => {
      const f = fixture(); await requireReconciliation(f);
      assert.equal(f.bot.state, 'RECONCILING'); assert.equal(f.engine.degradation.autoRecoverable, true);
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
      assert.equal(f.records.filter(([type]) => type === 'LIVE_RECONCILIATION_RECOVERED').length, 1);
      await f.engine.recoverDegraded();
      assert.equal(f.records.filter(([type]) => type === 'LIVE_RECONCILIATION_RECOVERED').length, 1);
    });

    test('maintenance actually schedules recovery for RECONCILING after the next verified pass', async () => {
      const f = fixture(); await requireReconciliation(f);
      const db = require('../src/models'); db.ExchangeCredential = { count: async () => 1 };
      let subscriptions=0;
      f.engine.market.watch=async symbols=>{assert.deepEqual(symbols,f.engine.watchRows.map(row=>row.symbol));subscriptions++;f.engine.market.active=true;};
      f.engine.expireOpportunities = async () => {}; f.engine.pruneDiagnostics = async () => {};
      await f.engine.performMaintenance(); assert.equal(f.bot.state, 'RUNNING');assert.equal(subscriptions,1);
    });

    test('manual PLAY and automatic recovery accept the same reconciled financial evidence', async () => {
      const auto = fixture(); await requireReconciliation(auto); await auto.engine.recoverDegraded();
      assert.equal(auto.bot.state, 'RUNNING');
      const manual = fixture(); await requireReconciliation(manual);
      // Legacy incident retained explicit START policy, as in the historical process.
      manual.engine.degradation.autoRecoverable = false; manual.engine.degradation.requiresManualStart = true;
      manual.bot.policy.allocatedCapital = 100;
      require('../src/models').Position.count = async () => 0;
      Object.assign(manual.engine, { binance: { exchangeWithBrackets: async () => ({}) },
        scan: async () => {}, snapshot: async () => manual.bot.toJSON() });
      manual.engine.policy = () => ({ scanMinutes: 5, marginMode: 'ISOLATED', watchN: 1 });
      manual.engine.market.watch = async () => {}; manual.engine.market.connected = true;
      try { await manual.engine.start(true); assert.equal(manual.bot.state, 'RUNNING'); }
      finally { clearInterval(manual.engine.scanTimer); }
    });

    for (const condition of ['orphan', 'fill', 'intent', 'external']) test(`RECONCILING refuses both PLAY and auto recovery with unresolved ${condition}`, async () => {
      const f = fixture(); await requireReconciliation(f);
      if (condition === 'intent' || condition === 'orphan') f.orders.push(row({ positionId: 2,
        kind: condition === 'intent' ? 'ENTRY' : 'SL_REPLACE', status: 'SUBMITTING', clientOrderId: 'BOTV3_2_PENDING' }));
      if (condition === 'fill') f.engine.accountingWarnings = [{ positionId: 2, valuationStatus: 'FILL_UNKNOWN' }];
      if (condition === 'external') f.engine.liveReadiness = async () => ({ checks: [{ code: 'EXTERNAL_POSITIONS', ok: false }] });
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RECONCILING');
      assert.ok(f.engine.degradation.recoveryBlocker);
      f.engine.policy = () => ({ scanMinutes: 5, marginMode: 'ISOLATED' });
      await assert.rejects(f.engine.livePreflight(true, f.engine.policy()));
      f.orders.length = 0; f.engine.accountingWarnings = [];
      f.engine.liveReadiness = async () => { await f.engine.reconcileLive(); return { checks: [{ code: 'ACCOUNT_TRADING', ok: true }] }; };
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
    });

    test('manual review escalates RECONCILING to DEGRADED and keeps explicit START policy', async () => {
      const f = fixture(); await requireReconciliation(f);
      f.positions.push({ ...f.protectedPosition(), status: 'MANUAL_REVIEW_REQUIRED' });
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
      assert.equal(f.engine.degradation.reason, 'MANUAL_REVIEW_REQUIRED');
      f.positions.length = 0; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
      assert.equal(f.engine.recoveryStatus(f.bot).requiresManualStart, true);
    });

    test('transient read failure is retryable; financial corruption is never auto authorized', async () => {
      const f = fixture(); await requireReconciliation(f, 'RECONCILIATION_FAILED', 'ETIMEDOUT');
      assert.equal(f.engine.degradation.autoRecoverable, true);
      let failed = true;
      f.engine.reconcileLive = async () => {
        if (failed) throw Object.assign(Error('timeout'), { code: 'ETIMEDOUT' });
        f.engine.lastReconciliation = new Date(); f.engine.liveAccount = { updatedAt: f.engine.lastReconciliation };
        return f.engine.liveAccount;
      };
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RECONCILING');
      assert.equal(f.engine.degradation.recoveryBlocker, 'ETIMEDOUT');
      failed = false; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
      const corrupt = fixture(); await requireReconciliation(corrupt, 'RECONCILIATION_FAILED', 'LIVE_ACCOUNTING_INVALID');
      assert.equal(corrupt.engine.degradation.requiresManualStart, true);
      await corrupt.engine.recoverDegraded(); assert.equal(corrupt.bot.state, 'DEGRADED');
      assert.equal(corrupt.engine.recoveryStatus(corrupt.bot).recoveryState, 'RECOVERED_WAITING_FOR_MANUAL_START');
    });

    test('restart during reconciliation preserves explicit START requirement and never restores RUNNING', async () => {
      const f = fixture(); f.bot.state = 'RECONCILING';
      require('../src/models').ExchangeCredential = { count: async () => 1 };
      f.engine.restoreCooldowns = async () => {}; f.engine.exits = { restorePaper: () => {} };
      try {
        await f.engine.initialize(); assert.equal(f.bot.state, 'STOPPED');
        await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'STOPPED');
        assert.ok(f.records.some(([type, message]) => type === 'ENGINE_STATE_CHANGED' && message === 'RECONCILING -> STOPPED'));
      } finally { clearInterval(f.engine.reconcileTimer); }
    });

    test('STOP, lost lease, changed revision and stale market cannot be overridden from RECONCILING', async () => {
      for (const change of [async f => f.engine.setState('STOPPED', 'manual stop'),
        async () => { cfg.databaseLeaseReady = false; }, async f => { f.engine.market.fresh = () => false; },
        async f => { f.engine.financial = async () => { f.engine.execution.revision++; return {}; }; }]) {
        const f = fixture(); await requireReconciliation(f); await change(f);
        await f.engine.recoverDegraded(); assert.notEqual(f.bot.state, 'RUNNING');
      }
    });

    test('RECONCILING health distinguishes financial confirmation from scanner/recovery gates', async () => {
      const f = fixture(); await requireReconciliation(f); f.engine.reconciliationHealth().finish(); f.engine.lastScan = new Date(0);
      await f.engine.recoverDegraded(); const health = f.engine.recoveryStatus(f.bot);
      assert.equal(health.recoveryBlocker, 'SCAN_STALE');
      assert.equal(health.reconciliation.blocker, null);
      assert.equal(health.reconciliation.state, 'CONFIRMED');
    });

    test('persistent reconciliation becomes explicit DEGRADED and still recovers when its intent resolves', async () => {
      const f = fixture(); await requireReconciliation(f);
      const incident = f.engine.degradation; incident.since = new Date(Date.now()-180000);
      f.orders.push(row({ positionId: 2, kind: 'ENTRY', status: 'SUBMITTING' }));
      await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
      assert.equal(f.engine.degradation, incident); assert.equal(incident.autoRecoverable, true);
      assert.equal(incident.recoveryBlocker, 'ORDER_UNCERTAIN');
      f.orders[0].status = 'REJECTED'; await f.engine.recoverDegraded(); assert.equal(f.bot.state, 'RUNNING');
    });

    for(const [code,source] of [['ER_LOCK_DEADLOCK','DATABASE'],['ETIMEDOUT','SCANNER'],['ENETUNREACH','MAINTENANCE'],['BINANCE_RATE_LIMIT','SCANNER']])
    test(`safe ${source}/${code} recovery runs full validation and resumes an authorized session`,async()=>{
      const f=fixture();await f.engine.fail(Object.assign(Error('transient'),{code}),source);
      assert.equal(f.engine.degradation.autoRecoverable,true);f.engine.lastScan=new Date(Date.now()+1);
      await f.engine.recoverDegraded();assert.equal(f.bot.state,'RUNNING');assert.equal(f.engine.degradation,null);
    });

    test('transient fault does not resume when accounting/preflight cannot prove safety',async()=>{
      const f=fixture();await f.engine.fail(Object.assign(Error('deadlock'),{code:'ER_LOCK_DEADLOCK'}),'DATABASE');
      f.engine.liveReadiness=async()=>({checks:[{code:'ACCOUNT_TRADING',ok:false}]});await f.engine.recoverDegraded();assert.equal(f.bot.state,'DEGRADED');
    });

    test('auth failure never becomes automatic LIVE recovery',async()=>{
      const f=fixture();await f.engine.fail(Object.assign(Error('key revoked'),{code:'-2015'}),'MAINTENANCE');
      assert.equal(f.engine.degradation.autoRecoverable,false);await f.engine.recoverDegraded();assert.notEqual(f.bot.state,'RUNNING');
    });

    test('documented transient POST rejection resumes only after full financial validation; auth rejection stays manual',async()=>{
      for(const binanceCode of [-1008,'HTTP_503_SERVICE_UNAVAILABLE',-2015]){
        const f=fixture();await f.engine.fail(Object.assign(Error('rejected'),{code:'BINANCE_ORDER_REJECTED',binanceCode,positionIds:[2]}),'EXECUTION');
        assert.equal(f.engine.degradation.autoRecoverable,binanceCode!==-2015);f.engine.lastScan=new Date(Date.now()+1);
        await f.engine.recoverDegraded();assert.equal(f.bot.state==='RUNNING',binanceCode!==-2015);
      }
    });

  },
  "paper-crash-recovery": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const Exit = service('exit'), Execution = service('execution'), Engine = service('engine');

    function fixture(saved = {}) {
      const now = Date.now(), events = [], fills = [], orders = [], bot = row({ mode: 'PAPER', state: 'RUNNING', settlementAsset: 'USDT', paperBalance: 1000, policy:require('./helpers').currentPolicy() });
      const position = row({ id: 1, mode: 'PAPER', settlementAsset:'USDT', symbol: 'TESTUSDT', managedByBot: true, status: 'OPEN_PROTECTED', side: 'LONG', strategy: 'TREND_PULLBACK', entryPrice: 100, quantity: 10, remainingQuantity: 5,
        exchangeSnapshot:{tick:'0.01',step:'0.001'},partialTaken: true, stopPrice: 95, currentStop: 101, targetPrice: 115, margin: 250, notional: 500, highestPrice: 108, lowestPrice: 99, mfe: 80, mae: 10, fees: 0, grossPnl: 0, netPnl: 0,
        policySnapshot: { paperFeePct: 0, paperSlippagePct: 0, paperAdaptiveSlippageMaxPct: 0, strategyPolicies: { TREND_PULLBACK: { timeStopHours: 36 } } },
        openedAt: new Date(now - 3600000), updatedAt: new Date(now - 600000), thesis: {}, exitState: { lastObservedAt:new Date(now-600000).toISOString(),lastObservedPrice:105,partialTaken: true, stopUpdates: [{ reason: 'ATR_TRAILING', price: 101 }], excursion: { maxMfeR: 1.6, maxMaeR: .2, reachedR: {}, timings: {}, source: 'OBSERVED_PRICES' } },
        fundingState: { nextFundingTime: now - 600000, intervalHours: 4, rate: .001 }, ...saved });
      resetModels({ sequelize: { transaction: work => work({ LOCK: { UPDATE: 'UPDATE' } }) }, Configuration: { findOne: async () => bot },
        Position: { findAll: async () => position.status === 'OPEN_PROTECTED' ? [position] : [], findByPk: async () => position },
        Order: { update: async () => {}, create: async v => { const order = { id: orders.length + 1, ...v }; orders.push(order); return order; } },
        Fill: { create: async v => fills.push(v) }, Event:{findOne:async()=>null,create:async v=>events.push(v)} });
      const readCandles=async({startTime,endTime})=>Array.from({length:(endTime+1-startTime)/60000},(_,i)=>({openTime:startTime+i*60000,closeTime:startTime+(i+1)*60000-1,low:102,high:106}));
      const eventService = { add: async (...args) => events.push(args) }, execution = new Execution(noNetwork, eventService, noNetwork), exits = new Exit(execution, eventService,()=>{},{readCandles});
      const candle=(price,time)=>({openTime:Math.floor(time/300000)*300000,low:Math.min(price,105),high:Math.max(price,105),close:price});
      const tick=(price,time=now,manager=exits)=>{manager.marks.set(position.symbol,{price,eventTime:time,receivedAt:time});manager.trackPosition(position,time-1);return manager.onPrice(position.symbol,price,time,null,null,candle(price,time));};
      return { now, bot, position, events, execution, exits, fills, orders, tick, candle };
    }

    test('engine restart restores persisted PAPER positions and subscriptions before fresh prices', async () => {
      const f = fixture(); const watched = [];
      const engine = Object.create(Engine.prototype);
      Object.assign(engine, { config: async () => f.bot, setState: async state => f.bot.update({ state }), restoreCooldowns: async () => {}, exits: f.exits,
        binance: {}, events: { add: async (...args) => f.events.push(args) }, market: { watch: async symbols => watched.push(...symbols) } });
      try { await engine.initialize(); assert.equal(f.bot.state, 'STOPPED'); assert.deepEqual(watched, ['TESTUSDT']); assert.ok(f.exits.recovered.has(1));
        assert.equal(f.position.currentStop, 101); assert.equal(f.position.remainingQuantity, 5); assert.equal(f.position.partialTaken, true);
        assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
      } finally { clearInterval(engine.reconcileTimer); }
    });

    test('first fresh price is only a baseline; missed funding/fills/accounting are not inferred', async () => {
      const f = fixture(); f.exits.restorePaper([f.position]);
      await f.tick(105);
      assert.equal(f.position.exitState.recovery.status, 'RESUMED'); assert.ok(f.position.fundingState.nextFundingTime > f.now);
      assert.equal(f.position.currentStop, 101); assert.equal(f.position.partialTaken, true); assert.equal(f.fills.length, 0); assert.equal(f.bot.paperBalance, 1000);
      await f.tick(106,f.now+1000);
      assert.equal(f.position.exitState.lastObservedPrice, 106); assert.equal(f.fills.length, 0); assert.equal(f.position.highestPrice, 108);
      const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await f.tick(106,f.now+2000,again);
      assert.equal(f.bot.paperBalance, 1000); assert.equal(f.fills.length, 0);
    });

    for (const price of [99, 116]) test(`restart beyond a persisted level (${price}) preserves exposure for review`, async () => {
      const f = fixture(); f.exits.restorePaper([f.position]);
      await f.tick(price); await f.tick(price,f.now+1000);
      assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.position.status, 'OPEN_PROTECTED');
      assert.equal(f.position.remainingQuantity, 5); assert.equal(f.fills.length, 0); assert.equal(f.orders.length, 0); assert.equal(f.bot.paperBalance, 1000);
      const again = new Exit(f.execution, { add: async () => {} }); again.restorePaper([f.position]); await f.tick(105,f.now+2000,again);
      assert.equal(f.position.exitState.recovery.status, 'MANUAL_REVIEW_REQUIRED'); assert.equal(f.fills.length, 0);
    });

    test('a newly observed stop crossing after recovery produces one current fill and one accounting debit', async () => {
      const f = fixture(); f.exits.restorePaper([f.position]); await f.tick(105);
      await f.tick(100,f.now+1000); const balance = f.bot.paperBalance;
      await f.tick(100,f.now+2000);
      assert.equal(f.position.status, 'CLOSED'); assert.equal(f.fills.length, 1); assert.equal(f.orders.length, 1); assert.equal(f.bot.paperBalance, balance);
    });

    test('a historical stop touch followed by a safe first price remains in review',async()=>{
      const f=fixture();f.exits.paperRecovery.readCandles=async({startTime,endTime})=>Array.from({length:(endTime+1-startTime)/60000},(_,i)=>({openTime:startTime+i*60000,closeTime:startTime+(i+1)*60000-1,low:100,high:106}));
      f.exits.restorePaper([f.position]);await f.tick(105);
      assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.ok(f.position.exitState.recovery.evidence.triggers.some(t=>t.kind==='SL'));assert.equal(f.fills.length,0);
    });
    test('missing history cannot resume and repeated ticks do not amplify writes',async()=>{
      const f=fixture();let reads=0,writes=0;f.exits.paperRecovery.readCandles=async()=>{reads++;throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'})};
      const update=f.position.update;f.position.update=async function(values){writes++;return update.call(this,values)};
      f.exits.restorePaper([f.position]);await f.tick(105);for(let i=1;i<=100;i++)await f.tick(105,f.now+i);
      assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.equal(reads,1);assert.equal(writes,1);assert.equal(f.fills.length,0);
    });
    test('a review caused by unavailable history resolves automatically once a complete safe bound exists',async()=>{
      const f=fixture(),read=f.exits.paperRecovery.readCandles;f.exits.paperRecovery.readCandles=async()=>{throw Error('offline')};
      f.exits.restorePaper([f.position]);await f.tick(105);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');
      f.exits.paperRecovery.readCandles=read;await f.tick(105,f.now+60001);
      assert.equal(f.position.exitState.recovery.status,'RESUMED');assert.equal(f.fills.length,0);assert.equal(f.bot.paperBalance,1000);
    });
    test('a known first-price crossing cannot be erased by later safe endpoints or conflicting OHLC',async()=>{
      const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);await f.tick(105,f.now+60001);
      assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.ok(f.position.exitState.recovery.evidence.triggers.some(t=>t.kind==='TP'));assert.equal(f.fills.length,0);
    });
    test('a WS observation gap is checked even without a process restart',async()=>{
      const f=fixture();await f.tick(116);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');assert.equal(f.fills.length,0);
    });
    test('manual continue preserves quantities and protections and waits for the next fresh tick',async()=>{
      const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);
      const before=JSON.stringify([f.position.quantity,f.position.remainingQuantity,f.position.currentStop,f.position.targetPrice,f.position.policySnapshot,f.bot.paperBalance]);
      const at=f.position.exitState.recovery.at;
      await f.exits.resolvePaperReview(1,'CONTINUE',at,7,()=>({price:105,at:Date.now()}));
      assert.equal(JSON.stringify([f.position.quantity,f.position.remainingQuantity,f.position.currentStop,f.position.targetPrice,f.position.policySnapshot,f.bot.paperBalance]),before);
      assert.equal(f.position.exitState.recovery.status,'RESUMED');assert.equal(f.fills.length,0);
      const resume=new Date(f.position.exitState.recovery.resumeAfter).getTime();await f.tick(100,resume);assert.equal(f.fills.length,0);
      await f.tick(100,resume+1);assert.equal(f.fills.length,1);
    });
    test('manual PAPER recovery close is idempotent with exactly one current fill and accounting credit',async()=>{
      const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
      const results=await Promise.allSettled([f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()})),f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}))]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
      assert.equal(f.fills.length,1);assert.equal(f.orders.length,1);assert.equal(f.bot.paperBalance,1080);assert.equal(f.position.netPnl,80);assert.equal(f.position.closeReason,'PAPER_RECOVERY_MANUAL');assert.equal(f.position.exitState.recovery.status,'CLOSED');
    });
    test('manual resolution rejects stale prices, stale review identities and LIVE context',async()=>{
      const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
      await assert.rejects(f.exits.resolvePaperReview(1,'CONTINUE',at,7,()=>({price:105,at:Date.now()-120000})),{code:'MARKET_STALE'});
      await assert.rejects(f.exits.resolvePaperReview(1,'CONTINUE','old',7,()=>({price:105,at:Date.now()})),{code:'PAPER_REVIEW_CONFLICT'});
      f.bot.mode='LIVE';await assert.rejects(f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:105,at:Date.now()})),{code:'PAPER_REVIEW_NOT_AVAILABLE'});assert.equal(f.fills.length,0);
    });
    test('manual recovery close uses entry cost policy and charges exit fees once',async()=>{
      const f=fixture();f.position.policySnapshot.paperFeePct=.05;f.position.policySnapshot.paperSlippagePct=.1;
      f.position.fees=2;f.position.funding=-1;f.position.netPnl=-3;
      f.exits.restorePaper([f.position]);await f.tick(116);const at=f.position.exitState.recovery.at;
      await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
      const fill=116*.999,gross=(fill-100)*5,fee=fill*5*.0005;
      assert.ok(Math.abs(f.fills[0].price-fill)<1e-10);assert.ok(Math.abs(f.fills[0].realizedPnl-gross)<1e-10);
      assert.ok(Math.abs(f.fills[0].commission-fee)<1e-10);assert.ok(Math.abs(f.position.netPnl-(-3+gross-fee))<1e-10);
      assert.ok(Math.abs(f.bot.paperBalance-(1000+gross-fee))<1e-10);assert.ok(Math.abs(f.position.fees-(2+fee))<1e-10);
      const balance=f.bot.paperBalance;await f.exits.resolvePaperReview(1,'CLOSE',at,7,()=>({price:116,at:Date.now()}));
      assert.equal(f.bot.paperBalance,balance);assert.equal(f.fills.length,1);assert.equal(f.events.filter(e=>e.type==='PAPER_REVIEW_RESOLVED').length,1);
    });
    test('one position in review does not suspend management of another symbol',async()=>{
      const f=fixture();f.exits.restorePaper([f.position]);await f.tick(116);
      const healthy=row({...f.position.toJSON(),id:2,symbol:'OTHERUSDT',exitState:{lastObservedAt:new Date(f.now).toISOString(),lastObservedPrice:105},fundingState:{},status:'OPEN_PROTECTED'});
      resetModels({Configuration:{findOne:async()=>f.bot},Position:{findAll:async({where})=>where.symbol==='OTHERUSDT'?[healthy]:[f.position],findByPk:async id=>id===2?healthy:f.position},sequelize:{transaction:work=>work({LOCK:{UPDATE:'UPDATE'}})}});
      await f.exits.onPrice('OTHERUSDT',106,f.now+1000);
      assert.equal(healthy.exitState.lastObservedPrice,106);assert.equal(f.position.exitState.recovery.status,'MANUAL_REVIEW_REQUIRED');
    });

  },
  "paper-recovery-evidence": () => {
    const {test}=require('node:test');const assert=require('node:assert/strict');
    const {service}=require('./helpers');const {PaperRecovery,evaluateRange,recoveryLevels}=service('paper-recovery');
    const from=Date.parse('2026-10-04T09:05:45Z'),until=Date.parse('2026-10-04T09:09:10Z');
    const position={side:'LONG',strategy:'TREND_PULLBACK',symbol:'TESTUSDT',entryPrice:100,stopPrice:95,currentStop:95,targetPrice:115,openedAt:new Date(from-3600000),partialTaken:false,exitState:{lastObservedAt:new Date(from).toISOString(),lastObservedPrice:101},policySnapshot:{strategyPolicies:{TREND_PULLBACK:{partialAtR:1.5,breakEvenAtR:1.5,trailingAtR:2,timeStopHours:36}}}};
    for(const [kind,low,high]of [['SL',94,105],['TP',100,116],['PARTIAL',100,108],['BREAK_EVEN',100,108],['TRAILING',100,111]])test(`OHLC with possible ${kind} never infers an execution`,()=>{
      const proof=evaluateRange(position,[{from,until,low,high}],from,until);
      assert.equal(proof.safe,false);assert.ok(proof.triggers.some(t=>t.kind===kind));
    });
    test('a complete OHLC bound with no possible action is the only automatic resolution',()=>{
      assert.equal(evaluateRange(position,[{from,until,low:99,high:106}],from,until).safe,true);
      assert.equal(evaluateRange(position,[{from,until,low:94,high:116}],from,until).safe,false);
      assert.equal(evaluateRange(position,[{from:from+1,until,low:99,high:106}],from,until).reason,'HISTORY_INCOMPLETE');
    });
    test('short levels use the opposite range endpoints and persisted BE is excluded',()=>{
      const short={...position,side:'SHORT',stopPrice:105,currentStop:105,targetPrice:85};
      assert.equal(evaluateRange(short,[{from,until,low:99,high:104}],from,until).safe,true);
      assert.ok(evaluateRange(short,[{from,until,low:91,high:104}],from,until).triggers.some(t=>t.kind==='PARTIAL'));
      assert.equal(recoveryLevels({...position,exitState:{breakEven:{applied:true}}}).some(t=>t.kind==='BREAK_EVEN'),false);
    });
    test('expired time stop cannot be excluded by safe price endpoints alone',()=>{
      const expired={...position,openedAt:new Date(from-40*3600000)};
      assert.ok(evaluateRange(expired,[{from,until,low:99,high:101}],from,until).triggers.some(t=>t.kind==='TIME_STOP'));
    });
    test('closed public bars plus a fresh WS edge prove full coverage without fabricated ordering',async()=>{
      let calls=0;const recovery=new PaperRecovery(async args=>{calls++;assert.equal(args.interval,'1m');return []});
      const candle={openTime:Date.parse('2026-10-04T09:05:00Z'),low:99,high:106};
      const result=await recovery.assess(position,102,until,candle);assert.equal(result.safe,true);assert.equal(calls,0);
      const late=Date.parse('2026-10-04T09:11:00Z');assert.equal((await recovery.assess(position,102,late,{openTime:late-60000,low:100,high:103})).reason,'HISTORY_INCOMPLETE');
    });
    test('BNBUSDT incident is correctly held for both partial and BE at the recovered price',()=>{
      const bnb={...position,entryPrice:788.537833248529,stopPrice:786.754345783373,currentStop:786.754345783373,targetPrice:791.956439276578};
      const proof=evaluateRange(bnb,[{from,until,low:790.13,high:791.60}],from,until);
      assert.equal(proof.safe,false);assert.deepEqual(proof.triggers.map(t=>t.kind),['PARTIAL','BREAK_EVEN']);
    });

  },
  "shutdown-lifecycle": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
    const {service,resetModels}=require('./helpers'),Engine=service('engine'),Market=service('market'),Lease=service('database-lease'),Events=service('events');
    const turn=()=>new Promise(r=>setImmediate(r));
    const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
    test('engine shutdown stops all producers and waits reconciliation, market jobs, audit, persistence and checkpoints once',async()=>{
      const engine=Object.create(Engine.prototype),jobs=Array.from({length:7},deferred),order=[];let timerCalls=0,closedSockets=0;
      const market=new Market({},()=>{throw Error('late tick');},(...args)=>engine.onMarketStatus(...args));
      Object.assign(engine,{market,pendingTicks:new Map([['TESTUSDT',{}]]),tickBusy:new Set(),manualPositionActions:0,
        execution:{closing:new Set(),paperAccountingQueue:jobs[5].promise},exits:{flushAll:async()=>order.push('checkpoint')},
        config:async()=>{throw Error('shutdown reached DB');},
        events:{add:()=>jobs[6].promise},liveReconciliationPromise:jobs[0].promise,stateTransitionQueue:jobs[1].promise});
      engine.scanTimer=setInterval(()=>timerCalls++,2);engine.reconcileTimer=setInterval(()=>timerCalls++,2);
      engine.marketRecoveryTimers=new Set([setTimeout(()=>timerCalls++,10),setTimeout(()=>timerCalls++,15)]);
      engine.liveReconciliationHealth={timer:setTimeout(()=>timerCalls++,10)};
      market.watchdog=setInterval(()=>timerCalls++,2);market.recycle=setInterval(()=>timerCalls++,2);
      market.active=true;market.streams.set('TESTUSDT',()=>closedSockets++);market.jobs.set('TESTUSDT',jobs[2].promise);
      engine.observationJobs=new Set();const observation=jobs[3].promise.finally(()=>engine.observationJobs.delete(observation));engine.observationJobs.add(observation);
      engine.opportunityWrites=new Map();const write=jobs[4].promise.finally(()=>engine.opportunityWrites.delete('test'));engine.opportunityWrites.set('test',write);
      engine.onMarketStatus('SYMBOL_RECOVERED','TESTUSDT',null,{});
      let done=false;const pending=engine.shutdown().then(()=>{done=true;});
      assert.equal(engine.shutdownPromise,engine.shutdown());
      try {
        assert.equal(engine.shuttingDown,true);assert.equal(engine.pendingTicks.size,0);assert.equal(closedSockets,1);
        assert.equal(engine.scanTimer,null);assert.equal(engine.reconcileTimer,null);assert.equal(market.watchdog,null);assert.equal(market.recycle,null);
        await engine.scan();await engine.maintenance();await engine.decide();await engine.onTick('TESTUSDT',{});
        const reconciling=engine.reconcileLive();engine.onMarketStatus('CONNECTED');await market.watch(['TESTUSDT']);
        assert.equal(market.active,false);assert.equal(closedSockets,1);
        await new Promise(r=>setTimeout(r,20));assert.equal(timerCalls,0);assert.equal(done,false);
        for(const job of jobs.slice(0,5)){job.resolve();await turn();assert.equal(done,false);}
        jobs[6].resolve();await turn();assert.equal(done,false,'accounting persistence must drain before checkpoint');
        jobs[5].resolve();await pending;await reconciling;assert.deepEqual(order,['checkpoint']);
        await engine.shutdown();assert.deepEqual(order,['checkpoint']);
      } finally {for(const job of jobs)job.resolve();await pending;}
    });
    test('audit events drain their async DB chain and reject late writes after DB closure',async()=>{
      const gate=deferred();let closed=false,reads=0,writes=0;
      resetModels({Configuration:{findOne:async()=>{assert.equal(closed,false);reads++;await gate.promise;return {mode:'LIVE'};}},
        Event:{create:async values=>{assert.equal(closed,false);writes++;return values;}}});
      const events=new Events(),write=events.add('SHUTDOWN_AUDIT'),pending=events.shutdown();
      assert.equal(pending,events.shutdown());await turn();assert.equal(writes,0);assert.equal(events.closed,undefined);
      gate.resolve();await write;await pending;assert.equal(writes,1);closed=true;
      assert.equal(await events.add('LATE_CALLBACK'),null);assert.equal(reads,1);assert.equal(writes,1);
    });
    test('shutdown also drains the recovery handler of a failed timer job',async()=>{
      const engine=Object.create(Engine.prototype),entered=deferred(),recovery=deferred();let checkpoint=false;
      Object.assign(engine,{market:{stop(){},lock:false},pendingTicks:new Map(),tickBusy:new Set(),
        execution:{closing:new Set()},exits:{flushAll:async()=>{checkpoint=true;}}});
      const job=engine.runBackgroundTask(()=>{throw Error('timer failed');},async()=>{entered.resolve();await recovery.promise;});
      await entered.promise;const pending=engine.shutdown();await turn();assert.equal(checkpoint,false);
      assert.equal(engine.runBackgroundTask(()=>{throw Error('late timer ran');},()=>{}),undefined);
      recovery.resolve();await job;await pending;assert.equal(checkpoint,true);
    });
    test('lease release waits an in-flight heartbeat and does not reschedule or publish loss after stop',async()=>{
      const gate=deferred(),changes=[];let ended=0;
      const connection=new EventEmitter();connection.destroy=()=>{};connection.end=async()=>ended++;
      connection.query=async({sql})=>sql.includes('GET_LOCK')?[[{ok:1,id:7,idleTimeout:28800}]]:gate.promise;
      const lease=new Lease({host:'unused'},'test',(ready,code)=>changes.push([ready,code]),async()=>connection);
      await lease.start();const timer=lease.timer;
      try {
        const tick=lease.tick(),stopped=lease.stop();assert.equal(stopped,lease.stop());await turn();assert.equal(ended,0);
        gate.resolve([[{owner:99}]]);await tick;await stopped;
        assert.equal(ended,1);assert.equal(lease.closed,true);assert.equal(lease.ready,false);assert.equal(timer._destroyed,true);
        assert.deepEqual(changes,[[true,'DATABASE_LEASE_ACQUIRED']]);await lease.tick();assert.equal(ended,1);
      } finally {gate.resolve([[{owner:7}]]);await lease.stop();}
    });
  },
  "process-crash": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { EventEmitter } = require('node:events');
    const net = require('node:net');
    const { spawnSync } = require('node:child_process');
    const { safeException, installProcessHandlers, taskBoundary, journal } = require('../src/services/runtime-safety');
    const stream = require('../src/services/candle-stream');
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const turn = () => new Promise(resolve => setImmediate(resolve));

    test('installed legacy WS handshake timeout reproduces an uncaught socket error in a child', () => {
      const source = `const net=require('net'),open=require(${JSON.stringify(path.join(path.dirname(require.resolve('binance-api-node')), 'open-websocket.js'))}).default;
        const sockets=new Set(),server=net.createServer(s=>sockets.add(s));let ws;
        process.on('uncaughtException',e=>{console.log(e.stack);ws.close();for(const s of sockets)s.destroy();server.close();process.exit(1);});
        server.listen(0,'127.0.0.1',()=>{ws=open('ws://127.0.0.1:'+server.address().port,{connectionTimeout:30,minReconnectionDelay:4000});});
        setTimeout(()=>process.exit(9),1500).unref();`;
      const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout, /WebSocket was closed before the connection was established/);
      assert.match(result.stdout, /ReconnectingWebSocket\._disconnect/);
      assert.match(result.stdout, /_handleTimeout/);
    });

    test('new candle transport survives handshake timeout and closing a connecting socket', async () => {
      const sockets = new Set(), server = net.createServer(socket => sockets.add(socket));
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const errors = [];
      const WS = require('ws');
      class FastTimeoutSocket extends WS { constructor(url) { super(url, { handshakeTimeout: 25 }); } }
      let close;
      try {
        close = stream('TESTUSDT', '5m', () => assert.fail('No handshake completed'), error => errors.push(error), { WebSocketClass: FastTimeoutSocket, url: `ws://127.0.0.1:${server.address().port}` });
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(errors.length, 1); assert.match(errors[0].message, /timed out/);
        close();
        const cancel = stream('TESTUSDT', '5m', () => {}, error => errors.push(error), { url: `ws://127.0.0.1:${server.address().port}` });
        await turn(); cancel(); await turn();
        assert.equal(errors.length, 1, 'intentional close does not report a stale socket error');
      } finally { close?.(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
    });

    test('malformed WS data is recoverable and valid current candles reach the callback', async () => {
      let socket;
      class FakeSocket extends EventEmitter { constructor() { super(); socket = this; } close() {} }
      const errors = [], candles = [];
      const close = stream('TESTUSDT', '5m', candle => candles.push(candle), e => errors.push(e), { WebSocketClass: FakeSocket });
      socket.emit('message', Buffer.from('{'));
      socket.emit('message', Buffer.from(JSON.stringify({ e: 'kline', E:Date.now(), s: 'TESTUSDT', k: { i: '5m', t: 1, o: '100', h: '102', l: '99', c: '101', v: '5' } })));
      await turn(); assert.equal(errors.length, 1); assert.equal(candles.length, 1); assert.equal(candles[0].close, '101');
      close(); socket.emit('error', Error('late callback')); assert.equal(errors.length, 1);
    });

    for (const reason of ['uncaughtException', 'unhandledRejection']) test(`${reason} persists full sanitized stack/context and shuts down once`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v3-crash-'));
      const target = new EventEmitter(), logs = [], calls = [], file = journal(dir);
      const remove = installProcessHandlers({ target, logger: { fatal: (...args) => logs.push(args) }, record: file.record,
        context: () => ({ component: 'POSITION_MANAGER', symbol: 'TESTUSDT', positionId: 7, walletBalance: 1000 }), shutdown: async r => calls.push(r) });
      try {
        const error = Object.assign(Error('invariant broken; token=secret-value'), { code: 'INVARIANT_BROKEN' });
        target.emit(reason, error, 'uncaughtException'); target.emit(reason, error); await turn();
        assert.equal(calls.length, 1); assert.equal(target.exitCode, 1); assert.equal(logs.length, 2);
        const incident = file.last(); assert.equal(incident.reason, reason); assert.equal(incident.context.positionId, 7);
        assert.match(incident.error.stack, /engine-recovery.test.js/); assert.match(incident.error.message, /invariant broken/);
        assert.doesNotMatch(JSON.stringify(incident), /secret-value/);
      } finally { remove(); fs.rmSync(dir, { recursive: true, force: true }); }
    });

    test('async timer boundary handles recoverable failure and escalates a failed recovery', async () => {
      const recovered = [], fatal = [];
      const job = taskBoundary(async () => { throw Object.assign(Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }); }, e => recovered.push(e.code), e => fatal.push(e));
      await new Promise(resolve => setTimeout(() => { void job().then(resolve); }, 1));
      assert.deepEqual(recovered, ['ER_LOCK_DEADLOCK']); assert.equal(fatal.length, 0);
      await taskBoundary(() => { throw Error('task'); }, () => { throw Error('recovery failed'); }, e => fatal.push(e))();
      assert.equal(fatal[0].message, 'recovery failed');
      assert.equal(fatal[0].cause.message, 'task');
      assert.equal(safeException('string rejection').message, 'string rejection');
    });

    for(const signal of ['SIGINT','SIGTERM'])test(`real Node ${signal} closes admission synchronously and exits cleanly after one shutdown`,()=>{
      const runtime=require.resolve('../src/services/runtime-safety');
      const source=`const {installProcessHandlers}=require(${JSON.stringify(runtime)});let shuttingDown=false,calls=0;
        setInterval(()=>{},1000);
        installProcessHandlers({exitOnComplete:true,logger:{fatal:()=>{throw Error('unexpected fatal');}},shutdown:reason=>{
          shuttingDown=true;calls++;console.log('shutdown started '+reason);
          return new Promise(resolve=>setTimeout(()=>{if(calls!==1)throw Error('double cleanup');console.log('shutdown complete');resolve();},5));
        }});
        process.emit(${JSON.stringify(signal)});if(!shuttingDown)throw Error('late admission gate');process.emit(${JSON.stringify(signal)});`;
      const result=spawnSync(process.execPath,['-e',source],{encoding:'utf8',timeout:3000,windowsHide:true});
      assert.equal(result.status,0,result.stderr);assert.equal(result.error,undefined);
      assert.equal((result.stdout.match(/shutdown started/g)||[]).length,1);assert.match(result.stdout,/shutdown complete/);assert.equal(result.stderr,'');
    });
    for (const trigger of ['throw', 'reject']) test(`real Node ${trigger} exits with failure after ordered shutdown`, () => {
      const runtime = require.resolve('../src/services/runtime-safety');
      const source = `const {installProcessHandlers}=require(${JSON.stringify(runtime)});
        installProcessHandlers({logger:{fatal:(details)=>console.log(JSON.stringify(details))},record:()=>{},context:()=>({component:'QA',positionId:7}),shutdown:async reason=>{console.log('shutdown started '+reason);await new Promise(r=>setTimeout(r,5));console.log('shutdown complete');}});
        setTimeout(()=>{${trigger === 'throw' ? "throw Object.assign(Error('fatal QA invariant'),{code:'QA_INVARIANT'});" : "void Promise.reject(Error('QA rejection'));"}},1);`;
      const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout, /shutdown started/); assert.match(result.stdout, /shutdown complete/);
      assert.match(result.stdout, /"stack":/); assert.match(result.stdout, /"positionId":7/);
    });

  },
  "resilience-chaos": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers');
    const {FaultInjector,kinds}=require('../test-support/fault-injection');
    const {fixture}=require('../test-support/live-resilience-fixture');
    const {assertLiveInvariants}=require('../test-support/live-invariants');
    const Execution=service('execution');
    const Engine=service('engine');
    const {executionFixture}=require('../test-support/execution-fixture');

    for(const purpose of ['ENTRY','SL','TP','PARTIAL','CLOSE','SL_REPLACE'])test(`timeout after accept ${purpose}: original client ID survives restart, exactly one POST`,async()=>{
      const faults=new FaultInjector().inject('ORDER_TIMEOUT_AFTER_ACCEPT','afterAccept'),f=executionFixture(faults);
      const protective=purpose.startsWith('SL')||purpose==='TP';if(purpose!=='ENTRY')f.venue.quantity=100;
      const params=protective?{type:purpose==='TP'?'TAKE_PROFIT_MARKET':'STOP_MARKET',side:'SELL',closePosition:true,stopPrice:90,workingType:'MARK_PRICE',positionSide:'BOTH'}:
        {type:'MARKET',side:purpose==='ENTRY'?'BUY':'SELL',quantity:purpose==='PARTIAL'?'37':'100',...(purpose==='ENTRY'?{}:{reduceOnly:true})};
      await f.e.order(f.p,purpose,params);assert.equal(f.venue.posts,1);
      const restarted=new Execution(f.b,{add:async()=>{}},{send:async()=>{}});await restarted.order(f.p,purpose,params);
      assert.equal(f.venue.posts,1);assert.equal(f.orders.length,1);assertLiveInvariants({orders:f.orders});
    });

    test('DB ACK write loss after accepted ENTRY: restart links original order instead of repeating POST',async()=>{
      const f=executionFixture(new FaultInjector().inject('DB_DOWN','ackWrite'));
      await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ECONNREFUSED'});
      assert.equal(f.orders[0].status,'SUBMITTING');assert.equal(f.venue.posts,1);
      await new Execution(f.b,{add:async()=>{}},{send:async()=>{}}).order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'});
      assert.equal(f.orders[0].status,'FILLED');assert.equal(f.venue.posts,1);
    });
    for(const kind of ['DB_DOWN','DB_DEADLOCK'])test(`${kind} before durable intent: zero POST`,async()=>{
      const f=executionFixture(new FaultInjector().inject(kind,'intent'));await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}));assert.equal(f.venue.posts,0);
    });
    test('durable intent before POST and missing lookup stays uncertain across restart',async()=>{
      const f=executionFixture(new FaultInjector().inject('NETWORK_DOWN','beforePost'));await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}));
      await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ORDER_UNCERTAIN'});assert.equal(f.venue.posts,0);
    });
    for(const purpose of ['ENTRY','PARTIAL','CLOSE'])test(`progressive ${purpose} fills 37 + 42 + 21 retain one order and unique fills, regardless of delivery order`,async()=>{
      const f=executionFixture(new FaultInjector().inject('PARTIAL_FILL','fill',{quantity:37}));
      if(purpose!=='ENTRY')f.venue.quantity=100;
      const params={type:'MARKET',side:purpose==='ENTRY'?'BUY':'SELL',quantity:'100',...(purpose==='ENTRY'?{}:{reduceOnly:true})};
      await f.e.order(f.p,purpose,params);const id=f.orders[0].clientOrderId;
      assert.equal(f.orders[0].status,'PARTIALLY_FILLED');f.venue.advance(id,42);f.venue.advance(id,21);
      const trades=await f.venue.trades(),unique=service('live-trades').uniqueTrades([...trades.slice().reverse(),trades[0]]);
      assert.equal(unique.reduce((s,t)=>s+Number(t.qty),0),100);assert.equal(unique.length,3);assert.equal(f.venue.posts,1);
      await f.e.order(f.p,purpose,params);assert.equal(f.orders[0].status,'FILLED');assert.equal(f.venue.quantity,purpose==='ENTRY'?100:0);assertLiveInvariants({orders:f.orders,fills:unique});
    });

    test('duplicate and out-of-order fills run through real LIVE accounting without duplicating fees, PnL or quantity',async()=>{
      const f=fixture();try{f.trades.push({...f.trades[0]});f.trades.reverse();await f.e.reconcileLive();
        assert.equal(f.p.thesis.commissionAccounting.convertedTotal,0.006785+0.00226873);assert.equal(f.p.grossPnl,0.08651);
        assert.equal(f.p.remainingQuantity,8.4);assert.equal(f.p.thesis.executionState.reconciliationPending,false);
        assertLiveInvariants({positions:[f.p],orders:f.orders,fills:service('live-trades').uniqueTrades(f.trades),financial:{botEquity:98+f.p.netPnl}});
      }finally{f.cleanup();}
    });
    test('contradictory duplicate trade aborts accounting, preserves confirmed native protection',async()=>{
      const f=fixture();try{f.trades.push({...f.trades[0],qty:'999'});await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});
        assert.equal(f.p.status,'OPEN_PROTECTED');assert.equal(f.protective.length,2);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
      }finally{f.cleanup();}
    });
    for(const fault of ['NETWORK_DOWN','REST_TIMEOUT','AUTH_FAIL','RATE_LIMIT'])test(`${fault} during reconciliation: no entries; a later pass proves native protections and fills`,async()=>{
      const f=fixture(),injector=new FaultInjector().inject(fault,'positions');f.bot.state='RUNNING';const positions=f.e.binance.positions;
      f.e.binance.positions=async()=>{injector.check('positions');return positions();};
      try{await assert.rejects(f.e.reconcileLive());assert.equal(f.e.reconciliationStatus(f.bot).state,'RETRY_WAIT');
        assert.equal(f.protective.length,2);await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        assert.equal(f.p.thesis.executionState.reconciliationPending,false);
      }finally{f.cleanup();}
    });
    test('every documented injector is deterministic and records its injection point',()=>{
      for(const kind of kinds){const a=new FaultInjector(47),b=new FaultInjector(47);assert.equal(a.random(),b.random());a.inject(kind,'point');assert.equal(a.take('other'),null);assert.equal(a.take('point').kind,kind);assert.equal(a.trace.length,1);}
    });
    module.exports={executionFixture};

    test('restart after ENTRY fill before SL: confirmed owned naked exposure requests exactly one safety close',async()=>{
      const f=fixture();let closes=0;try{
        f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
        f.e.execution.flattenUnprotected=async p=>{closes++;assert.equal(p.remainingQuantity,8.4);assert.equal(p.exchangeSnapshot.slOrderId,null);
          f.orders.push(row({id:99,kind:'CLOSE',status:'SUBMITTING',positionId:15,mode:'LIVE',symbol:p.symbol,clientOrderId:'BOTV3_15_CLOSE_pending'}));};
        await f.e.reconcileLive();assert.equal(closes,1);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        await f.e.reconcileLive();assert.equal(closes,1);assert.equal(f.p.status,'OPEN_UNPROTECTED');
      }finally{f.cleanup();}
    });
    test('restart naked exposure with missing fill or foreign trade cannot authorize a guessed close',async()=>{
      for(const missing of [true,false]){const f=fixture();try{f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
        if(missing)f.trades.shift();else f.trades.push({...f.trades[0],id:999,orderId:888,qty:'1'});
        f.e.execution.flattenUnprotected=()=>assert.fail('ownership not proven');await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
      }finally{f.cleanup();}}
    });
    test('an ambiguous existing safety CLOSE blocks creating another emergency MARKET',async()=>{
      const f=executionFixture();f.orders.push(row({kind:'CLOSE',status:'SUBMITTING',positionId:1,mode:'LIVE',clientOrderId:'original'}));
      const models=require('../src/models');models.Order.findOne=async()=>f.orders[0];
      await assert.rejects(f.e.flattenUnprotected(f.p),{code:'ORDER_UNCERTAIN'});assert.equal(f.venue.posts,0);
    });

    test('Binance funding replay is idempotent; shortened REST history cannot erase proved payments',async()=>{
      const f=fixture();try{const payment={tranId:7,incomeType:'FUNDING_FEE',symbol:f.p.symbol,time:Date.now()-100000,income:'-.15',asset:'USDT'};
        f.p.funding=null;f.p.fundingState={accountingStatus:'UNKNOWN'};
        f.e.binance.income=async()=>[payment];await f.e.reconcileLive();assert.equal(f.p.funding,-.15);const net=f.p.netPnl;
        assert.equal(f.p.fundingState.accountingStatus,'KNOWN');assert.equal(service('accounting').fundingResult(f.p).fundingKnown,true);
        await f.e.reconcileLive();assert.equal(f.p.fundingState.events.length,1);assert.equal(f.p.netPnl,net);
        f.e.binance.income=async()=>[];await f.e.reconcileLive();assert.equal(f.p.funding,-.15);assert.equal(f.p.netPnl,net);
        f.e.binance.income=async()=>[{...payment,income:'10'}];await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});assert.equal(f.p.funding,-.15);
      }finally{f.cleanup();}
    });

    test('restart after partial fill before local flag: native fills restore partialTaken and prevent a second partial',async()=>{
      const f=fixture();try{f.p.partialTaken=false;f.orders[1].status='EXPIRED';const remote=f.remotes.get(f.orders[1].clientOrderId);remote.status='EXPIRED';
        await f.e.reconcileLive();assert.equal(f.p.partialTaken,true);assert.equal(f.p.remainingQuantity,8.4);
        const execution=new Execution({},f.e.events);execution.exclusive=task=>task();require('../src/models').Position.findByPk=async()=>f.p;
        assert.equal(await execution.closeLiveFraction(f.p,.5),false);assert.equal(f.protective.length,2);
      }finally{f.cleanup();}
    });

    test('manual Binance leverage/margin change remains a real blocker across passes, preserving native protections',async()=>{
      const f=fixture();try{const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,marginType:'cross',leverage:'5'}));
        await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_POSITION_CONFIGURATION_CHANGED');
        assert.equal(f.p.thesis.liveConfiguration.leverage,1);assert.equal(f.p.leverage,5);assert.equal(f.protective.length,2);
        await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_POSITION_CONFIGURATION_CHANGED');
        f.e.binance.positions=async()=>(await positions()).map(p=>({...p,marginType:'isolated'}));await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
      }finally{f.cleanup();}
    });

    test('unknown SL intent without a confirmed hard stop cannot prevent safety close of proved owned exposure',async()=>{
      const f=fixture();let closes=0;try{f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
        f.orders.push(row({id:999,kind:'SL',status:'SUBMITTING',mode:'LIVE',positionId:15,symbol:f.p.symbol,clientOrderId:'BOTV3_15_SL_pending',createdAt:new Date()}));
        f.e.execution.flattenUnprotected=async()=>{closes++;};await f.e.reconcileLive();assert.equal(closes,1);assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        assert.equal(f.orders.at(-1).status,'SUBMITTING');assert.equal(f.orders.at(-1).clientOrderId,'BOTV3_15_SL_pending');
      }finally{f.cleanup();}
    });

    test('read-only LIVE preflight cannot initiate stop recovery or emergency close; maintenance retains safety authority',async()=>{
      const f=fixture();let closes=0,replacements=0;
      try{
        f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
        f.e.execution.flattenUnprotected=async()=>{closes++;};
        f.e.execution.recoverStopReplacements=async()=>{replacements++;return [];};
        f.e.binance.privateDiagnostic=async()=>({canTrade:true,positionMode:'ONE_WAY',multiAssetsMargin:false,
          assets:[{asset:'USDT'}],exchangeSample:{tick:.0001,step:.1,brackets:1}});
        f.e.financial=async()=>({});f.e.portfolio={state:async()=>({externalExposure:{compatible:true,count:0},
          usedMargin:0,accountAvailable:200,accountEquity:200,state:'NORMAL'})};
        const result=await Engine.prototype.liveReadiness.call(f.e,f.e.policy(f.bot));
        assert.equal(result.readOnly,true);assert.equal(result.ready,false);
        assert.equal(closes,0);assert.equal(replacements,0);assert.equal(f.p.status,'OPEN_UNPROTECTED');
        await f.e.reconcileLive();assert.equal(closes,1);assert.equal(replacements,1);
      }finally{f.cleanup();}
    });

    test('read-only reconciliation leaves owned orphan protections untouched and reports the blocker',async()=>{
      const f=fixture();try{
        f.e.binance.positions=async()=>[];f.trades[1].qty='12.5';f.orders[1].filledQuantity=12.5;
        f.remotes.get(f.orders[1].clientOrderId).executedQty=12.5;
        f.e.binance.cancel=()=>assert.fail('diagnostic cannot cancel');
        await f.e.reconcileLive({safetyActions:false});
        assert.equal(f.protective.length,2);assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_ORPHAN_PROTECTION_PENDING');
      }finally{f.cleanup();}
    });

    test('disabled LIVE reconciliation cannot initiate emergency close or stop replacement',async()=>{
      const f=fixture(),cfg=require('../src/config');try{
        cfg.liveEnabled=false;f.protective.length=0;f.orders.splice(2);f.p.thesis.stopReplacement=null;
        f.e.execution.flattenUnprotected=()=>assert.fail('disabled LIVE cannot close');
        f.e.execution.recoverStopReplacements=()=>assert.fail('disabled LIVE cannot replace');
        await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
      }finally{cfg.liveEnabled=true;f.cleanup();}
    });

    test('one native quantity step without owned fills is an actual blocker, even with historically confirmed protection',async()=>{
      const f=fixture();try{
        const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,positionAmt:'8.5'}));
        await f.e.reconcileLive();assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        assert.equal(f.p.thesis.executionState.reconciliationPending,true);assert.equal(f.protective.length,2);
      }finally{f.cleanup();}
    });

    test('large exposure cannot turn a whole executable lot into relative quantity tolerance',async()=>{
      const f=fixture();try{
        f.p.quantity=10000000;f.p.remainingQuantity=9999995.9;f.trades[0].qty='10000000';
        f.orders[0].filledQuantity=10000000;f.remotes.get(f.orders[0].clientOrderId).executedQty=10000000;
        const positions=f.e.binance.positions;f.e.binance.positions=async()=>(await positions()).map(p=>({...p,positionAmt:'9999995.9001'}));
        f.e.binance.exchange=async()=>({marginAsset:'USDT',step:'.0001',tick:'.0001'});
        await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).blocker,'LIVE_EXPOSURE_EVIDENCE_MISMATCH');
        assert.equal(f.p.remainingQuantity,9999995.9);assert.equal(f.protective.length,2);
      }finally{f.cleanup();}
    });

    test('restart after partial ENTRY uses owned fills before treating increased native quantity as external exposure',async()=>{
      const f=fixture();try{
        f.p.quantity=8;f.p.remainingQuantity=3.9;f.p.thesis.executionState.reconciliationPending=true;
        f.orders[0].status='PARTIALLY_FILLED';f.orders[0].filledQuantity=8;
        await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        assert.equal(f.orders[0].status,'FILLED');assert.equal(f.p.quantity,12.5);assert.equal(f.p.remainingQuantity,8.4);
        assert.equal(f.p.thesis.executionState.reconciliationPending,false);assert.equal(f.protective.length,2);
      }finally{f.cleanup();}
    });

    test('terminal partially filled ENTRY preserves EXPIRED status while confirming owned exposure and protection',async()=>{
      const f=fixture();try{
        f.orders[0].status='EXPIRED';f.remotes.get(f.orders[0].clientOrderId).status='EXPIRED';
        f.p.thesis.executionState.reconciliationPending=true;f.p.thesis.executionState.orderStatus='PARTIALLY_FILLED';
        await f.e.reconcileLive();assert.equal(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
        assert.equal(f.orders[0].status,'EXPIRED');assert.equal(f.p.thesis.executionState.orderStatus,'EXPIRED');
        assert.equal(f.p.thesis.executionState.fillConfirmed,true);assert.equal(f.p.thesis.executionState.reconciliationPending,false);
        assert.equal(f.p.remainingQuantity,8.4);assert.equal(f.protective.length,2);
      }finally{f.cleanup();}
    });

    test('restart between confirmed SL and absent TP follows existing both-protections policy without canceling the hard stop first',async()=>{
      const f=fixture();let closes=0;try{
        f.protective.splice(1);f.orders.splice(3);f.p.thesis.stopReplacement=null;
        f.e.execution.flattenUnprotected=async()=>{closes++;assert.equal(f.protective[0].type,'STOP_MARKET');};
        await f.e.reconcileLive();assert.equal(closes,1);assert.equal(f.protective.length,1);
        assert.notEqual(f.e.reconciliationStatus(f.bot).state,'CONFIRMED');
      }finally{f.cleanup();}
    });

    for(const error of [Object.assign(Error('Service Unavailable.'),{status:503}),
      Object.assign(Error('Internal error; unable to process your request. Please try again.'),{status:503}),
      Object.assign(Error('overload'),{code:-1008}),Object.assign(Error('auth'),{code:-2015})])
    test(`documented rejection ${error.code||error.message} records no acceptance and never repeats POST`,async()=>{
      const f=executionFixture();let posts=0;f.b.get=async()=>({futuresOrder:async()=>{posts++;throw error;}});
      await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'BINANCE_ORDER_REJECTED'});
      assert.equal(posts,1);assert.equal(f.orders[0].status,'REJECTED');assert.equal(f.orders[0].filledQuantity,0);
      const resolver=service('order-resolution'),history=[];Object.defineProperty(history,'evidenceComplete',{value:true});
      const resolved=resolver.resolveEntry({remote:null,localStatus:'REJECTED',binanceCode:resolver.rejectionCode(error),
        allOrders:history,allTrades:[],openOwnedOrders:[],flat:true,ageMs:60000,attempts:2});
      assert.equal(resolved.state,'NO_FILL_CONFIRMED');
    });

    test('503 unknown-result variant stays uncertain; complete paginated history does not become an artificial blocker',async()=>{
      const f=executionFixture();let posts=0;f.b.get=async()=>({futuresOrder:async()=>{posts++;throw Object.assign(Error('Unknown error, please check your request or try again later.'),{status:503});}});
      await assert.rejects(f.e.order(f.p,'ENTRY',{type:'MARKET',side:'BUY',quantity:'100'}),{code:'ORDER_UNCERTAIN'});
      assert.equal(posts,1);assert.equal(f.orders[0].status,'SUBMITTING');
      assert.equal(service('live-execution-state').unresolved(f.orders[0]),true);
      const history=Array.from({length:1200},()=>({}));Object.defineProperty(history,'evidenceComplete',{value:true});
      const result=service('order-resolution').resolveEntry({remote:null,localStatus:'REJECTED',binanceCode:-1111,
        allOrders:history,allTrades:[],openOwnedOrders:[],flat:true,ageMs:60000,attempts:2});assert.equal(result.state,'NO_FILL_CONFIRMED');
    });

  },
  "resilience-crash": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const probe=path.resolve(__dirname,'../test-support/crash-order-probe.js');
    for(const purpose of ['ENTRY','SL','TP','PARTIAL','CLOSE','SL_REPLACE'])for(const phase of ['BEFORE_POST','AFTER_ACCEPT','AFTER_ACK'])
    test(`abrupt Node exit ${phase}/${purpose}: durable identity prevents repeated POST on restart`,()=>{
      const directory=fs.mkdtempSync(path.join(os.tmpdir(),'trading-v3-crash-ledger-')),filename=path.join(directory,'state.json');
      try {
      const run=phase=>spawnSync(process.execPath,[probe,filename,phase,purpose],{encoding:'utf8',timeout:5000,windowsHide:true});
      const crash=run(phase);assert.equal(crash.status,41,crash.stderr);
      const restart=run('RECOVER');assert.equal(restart.status,0,restart.stderr);
      const result=JSON.parse(restart.stdout.trim());assert.equal(result.posts,phase==='BEFORE_POST'?0:1);assert.equal(result.orders,1);
      if(phase==='BEFORE_POST')assert.equal(result.code,'ORDER_UNCERTAIN');else assert.equal(result.state,['SL','TP','SL_REPLACE'].includes(purpose)?'NEW':'FILLED');
      } finally {
        assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));
        fs.rmSync(directory,{recursive:true,force:true});
      }
    });

  },
  "resilience-infrastructure": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
    const {service,resetModels}=require('./helpers');
    const Binance=service('binance'),Market=service('market'),Lease=service('database-lease'),cfg=require('../src/config');
    const {resilientDestination,resilientLogger}=service('operational-logging');
    const {installProcessHandlers}=service('runtime-safety');
    function binance(){const b=new Binance({},{});b.readWait=async()=>{};b.lookupWait=async()=>{};return b;}

    for(const code of [500,502,503,504,'ENOTFOUND','ETIMEDOUT','ECONNRESET'])test(`${code}: GET retry is bounded; reads never become a financial POST`,async()=>{
      const b=binance();let calls=0;b.get=async()=>({futuresPositionRisk:async()=>{calls++;throw typeof code==='number'?Object.assign(Error('offline'),{status:code}):Object.assign(Error('offline'),{code});}});
      await assert.rejects(b.positions());assert.equal(calls,3);
    });
    for(const status of [429,418])test(`${status}: shared cooldown respects Retry-After and stops REST storms`,async()=>{
      const b=binance();let calls=0;b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error('limited'),{response:{status,headers:{'retry-after':'1200'}}});}});
      await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.ok(b.snapshot().retryAfterMs>1199000);
      await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});await assert.rejects(b.safetyRead('futuresPositionRisk'),{code:'BINANCE_RATE_LIMIT'});assert.equal(calls,1);
    });
    for(const code of [-2014,-2015])test(`${code}: auth failure is specific and never retried blindly`,async()=>{
      const b=binance();let calls=0;b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error('auth'),{code});}});
      await assert.rejects(b.account(),{code:String(code)});assert.equal(calls,1);assert.equal(b.snapshot().lastFailure.code,String(code));
    });

    test('SDK-shaped JSON ban error without HTTP headers still preserves the explicit ban deadline',async()=>{
      const b=binance(),until=Date.now()+7200000;let calls=0;
      b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error(`IP banned until ${until}.`),{code:-1003});}});
      await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.ok(b.snapshot().retryAfterMs>7199000);
      await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.equal(calls,1);
    });
    test('timestamp rejection synchronizes server time with bounded retries',async()=>{
      const b=binance();let calls=0,syncs=0;b.syncTime=async()=>syncs++;
      b.get=async()=>({futuresAccountInfo:async()=>{if(++calls<3)throw Object.assign(Error('clock'),{code:-1021});return {};}});
      await b.account();assert.equal(calls,3);assert.equal(syncs,2);
    });
    test('clock jumps +5s, +30s and -30s resynchronize signed timestamps',async()=>{
      const b=binance(),original=Date.now;let wall=original(),syncs=0;Date.now=()=>wall;
      b.syncTime=async()=>{syncs++;b.timeSyncedAt=wall;b.timeOffset=0;};
      try{await b.signedTime();for(const jump of [5000,30000,-30000]){wall+=jump;assert.equal(await b.signedTime(),wall-250);}assert.equal(syncs,4);}finally{Date.now=original;}
    });
    test('history spanning 21 days uses complete windows shorter than 7 days',async()=>{
      const b=binance(),calls=[];b.read=async(method,args)=>{calls.push(args);assert.ok(args.endTime-args.startTime<7*86400000);return [{id:String(calls.length),symbol:'TESTUSDT'}];};
      const rows=await b.trades('TESTUSDT',{startTime:0,endTime:21*86400000});assert.equal(rows.length,4);assert.equal(rows.evidenceComplete,true);
    });
    test('full historical page is subdivided; 1000 in one millisecond fails closed',async()=>{
      const b=binance();let calls=0;b.read=async(_,a)=>{calls++;return a.endTime-a.startTime>1?Array.from({length:1000},(_,i)=>({id:i})):[];};
      const rows=await b.trades('TESTUSDT',{startTime:1,endTime:4});assert.equal(rows.evidenceComplete,true);assert.equal(calls,3);
      b.read=async()=>Array.from({length:1000},(_,id)=>({id}));await assert.rejects(b.trades('TESTUSDT',{startTime:1,endTime:1}),{code:'LIVE_HISTORY_INCOMPLETE'});
    });

    test('historical page deduplication cannot hide contradictory evidence for the same fill',async()=>{
      const b=binance(),fill={id:42,symbol:'TESTUSDT',orderId:7,side:'BUY',qty:'1',price:'100',
        commission:'.05',commissionAsset:'USDT',realizedPnl:'0',time:1};
      b.read=async()=>[fill,{...fill}];assert.equal((await b.trades('TESTUSDT',{startTime:0,endTime:2})).length,1);
      b.read=async()=>[fill,{...fill,qty:'2'}];await assert.rejects(b.trades('TESTUSDT',{startTime:0,endTime:2}),{code:'LIVE_ACCOUNTING_INVALID'});
    });
    test('income identity includes incomeType; duplicate funding counts once; conflicting evidence blocks',async()=>{
      const b=binance(),funding={tranId:42,incomeType:'FUNDING_FEE',income:'-.2',asset:'USDT',time:1,symbol:'TESTUSDT'};
      b.read=async()=>[{...funding,incomeType:'REALIZED_PNL',income:'1'},funding,{...funding}];
      const rows=await b.income({startTime:0});assert.equal(rows.length,2);assert.equal(rows.filter(r=>r.incomeType==='FUNDING_FEE').length,1);
      b.read=async()=>[funding,{...funding,income:'9'}];await assert.rejects(b.income(),{code:'LIVE_ACCOUNTING_INVALID'});
    });
    test('income pagination uses fixed snapshot/page, preserving records sharing the same millisecond',async()=>{
      const b=binance(),seen=[];b.read=async(_,a)=>{seen.push(a);return a.page===1?Array.from({length:1000},(_,i)=>({tranId:i,incomeType:'FUNDING_FEE',income:'1',time:1})):[];};
      assert.equal((await b.income({startTime:0,endTime:2})).length,1000);assert.equal(seen[1].startTime,0);assert.equal(seen[1].endTime,2);assert.equal(seen[1].page,2);
    });
    test('cached HALT contract rejects new orders and exchange-filter rejection invalidates cache',async()=>{
      const b=binance();b.filters.set('TESTUSDT',{status:'HALT'});b.filtersUpdatedAt=Date.now();await assert.rejects(b.exchange('TESTUSDT'),{code:'INVALID_SYMBOL'});
      b.responseFailure({code:-4014});assert.equal(b.filtersUpdatedAt,0);
    });
    test('non-TRADING metadata remains readable for reconciliation and owned reduce-only close, entry stays blocked',async()=>{
      const b=binance(),metadata={status:'HALT',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',step:'.1'};
      b.filters.set('TESTUSDT',metadata);b.filtersUpdatedAt=Date.now();
      assert.equal(await b.exchange('TESTUSDT',{requireTrading:false}),metadata);
      assert.equal(await b.qQty('TESTUSDT',1,{requireTrading:false}),'1.0');await assert.rejects(b.qQty('TESTUSDT',1),{code:'INVALID_SYMBOL'});
    });
    function leaseFixture(){let owner=1,seq=0;const connect=async()=>{const id=++seq,connection=new EventEmitter();connection.destroy=()=>{};connection.end=async()=>{};connection.query=async({sql})=>[[sql.includes('GET_LOCK')?{ok:owner===id?1:0,id,idleTimeout:28800}:{owner}]];return connection;};return {connect,setOwner:n=>owner=n};}
    test('only one instance acquires named lease; old process cannot write after owner changes',async()=>{
      const f=leaseFixture(),a=new Lease({},'test',()=>{},f.connect),b=new Lease({},'test',()=>{},f.connect);
      await a.acquire();await assert.rejects(b.acquire(),{code:'DATABASE_LEASE_CONFLICT'});assert.equal(await a.verify(),true);f.setOwner(2);assert.equal(await a.verify(),false);assert.equal(a.ready,false);await a.stop();
    });
    test('lease query timeout loses authority instead of trusting cached HELD',async()=>{
      const f=leaseFixture(),a=new Lease({},'test',()=>{},f.connect);await a.acquire();a.connection.query=async()=>{throw Object.assign(Error('frozen'),{code:'PROTOCOL_SEQUENCE_TIMEOUT'});};assert.equal(await a.verify(),false);assert.equal(a.ready,false);await a.stop();
    });
    test('lease lost during async preparation prevents financial POST',async()=>{
      const b=binance();let posts=0;cfg.liveEnabled=true;cfg.databaseLeaseReady=true;cfg.verifyDatabaseLease=async()=>false;
      resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};b.orderByClientId=async()=>null;b.qQty=async()=>1;b.get=async()=>({futuresOrder:async()=>posts++});
      try{await assert.rejects(b.submit({symbol:'TESTUSDT',newClientOrderId:'BOTV3_1_ENTRY_x',type:'MARKET',quantity:1},{id:1,symbol:'TESTUSDT'}),{code:'DATABASE_LEASE_LOST'});assert.equal(posts,0);}finally{delete cfg.verifyDatabaseLease;}
    });
    test('disk full/logger throw cannot prevent fatal shutdown; shutdown remains single',async()=>{
      const io={mkdirSync(){},appendFileSync(){throw Object.assign(Error('full'),{code:'ENOSPC'});}},sink=resilientDestination('test.jsonl',io);
      sink.stream.write('evidence');assert.equal(sink.status.state,'DEGRADED');assert.equal(sink.status.lastErrorCode,'ENOSPC');
      const logger=resilientLogger({fatal(){throw Error('logger unavailable');}},sink.failed),target=new EventEmitter();let shutdowns=0;
      const remove=installProcessHandlers({target,logger,record(){throw Error('disk');},context(){throw Error('snapshot');},shutdown:async()=>shutdowns++});
      target.emit('unhandledRejection',Error('execution unknown'));target.emit('uncaughtException',Error('another'));
      await new Promise(r=>setImmediate(r));assert.equal(shutdowns,1);assert.equal(target.exitCode,1);remove();sink.stream.end();
    });
    test('WS duplicate/out-of-order frames cannot overwrite price or refresh freshness',async()=>{
      const m=new Market({},()=>{}),now=Date.now(),candle={startTime:now-300000,open:1,high:2,low:1,close:2,volume:1,eventTime:now-100};
      m.books.set('TESTUSDT',{'5m':[]});m.update('TESTUSDT',candle);const fresh=m.last.get('TESTUSDT');
      m.update('TESTUSDT',{...candle,close:999});m.update('TESTUSDT',{...candle,eventTime:now-200,close:999});assert.equal(m.books.get('TESTUSDT')['5m'][0].close,2);assert.equal(m.last.get('TESTUSDT'),fresh);
      m.last.set('TESTUSDT',now+30000);assert.equal(m.fresh('TESTUSDT'),false);m.stop();
    });
    test('rotating subscriptions release symbol caches and stop releases timers',async()=>{
      const m=new Market({candles:async()=>Array.from({length:120},(_,i)=>({openTime:Date.now()-(120-i)*14400000,open:1,high:2,low:1,close:2,volume:1})),candlesWs:()=>()=>{}},()=>{});
      for(let i=0;i<40;i++)await m.watch(['SYM'+i]);assert.equal(m.books.size,1);assert.equal(m.frameUpdated.size,1);assert.equal(m.streams.size,1);
      m.stop();assert.equal(m.books.size,0);assert.equal(m.frameUpdated.size,0);assert.equal(m.watchdog,null);assert.equal(m.recycle,null);
    });
    test('authentication alert is safe, throttled and never causes a financial retry',async()=>{
      const b=binance(),events=[];b.events={add:async(...args)=>events.push(args)};
      for(let i=0;i<10;i++)b.responseFailure({code:-2015,message:'apiKey=not-to-be-exposed'});await new Promise(r=>setImmediate(r));
      assert.equal(events.length,1);assert.equal(events[0][0],'BINANCE_AUTH_FAILURE');assert.doesNotMatch(JSON.stringify(events),/not-to-be-exposed/);
    });
    test('lease/auth/stuck reconciliation generate specific critical notifications even without another engine transition',async()=>{
      const Notifications=service('operational-notifications'),sent=[],bot={mode:'LIVE',settlementAsset:'USDT',state:'DEGRADED'};
      resetModels({Position:{findAll:async()=>[]}});const n=new Notifications({config:async()=>bot,reconcileTimer:1},{});n.deliver=async(...args)=>sent.push(args);n.incident=async(key,data,options)=>n.deliver(key,options.type,data);
      for(const type of ['LEASE_LOST','BINANCE_AUTH_FAILURE','LIVE_RECONCILIATION_TIMEOUT'])await n.onEvent({id:type,type,mode:'LIVE',metadata:{},createdAt:new Date()});
      assert.equal(sent.length,3);assert.deepEqual(sent.map(s=>s[2].reason),['LEASE_LOST','BINANCE_AUTH_FAILURE','RECONCILIATION_TIMEOUT']);assert.ok(sent.every(s=>s[1]==='CRITICAL'));
    });

  },
});
