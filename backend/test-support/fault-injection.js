const kinds = new Set(['NETWORK_DOWN','REST_TIMEOUT','WS_DROP','DB_DOWN','DB_DEADLOCK','ORDER_TIMEOUT_AFTER_ACCEPT',
  'PARTIAL_FILL','DUPLICATE_FILL','OUT_OF_ORDER_FILL','PROCESS_CRASH','RESTART','LEASE_LOSS','STALE_MARKET','RATE_LIMIT','AUTH_FAIL']);
class FaultInjector {
  constructor(seed = 1) { this.seed=seed>>>0;this.queue=[];this.trace=[]; }
  random() { this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0;return this.seed/4294967296; }
  inject(kind, point='*', details={}) { if(!kinds.has(kind))throw Error('Unknown fault '+kind);this.queue.push({kind,point,details});return this; }
  take(point) {
    const i=this.queue.findIndex(f=>f.point==='*'||f.point===point);if(i<0)return null;
    const [fault]=this.queue.splice(i,1);this.trace.push({point,kind:fault.kind});return fault;
  }
  check(point) {
    const fault=this.take(point);if(!fault)return;
    const codes={NETWORK_DOWN:'ENETUNREACH',REST_TIMEOUT:'ETIMEDOUT',DB_DOWN:'ECONNREFUSED',DB_DEADLOCK:'ER_LOCK_DEADLOCK',
      ORDER_TIMEOUT_AFTER_ACCEPT:'ETIMEDOUT',PROCESS_CRASH:'SIMULATED_PROCESS_CRASH',LEASE_LOSS:'DATABASE_LEASE_LOST',RATE_LIMIT:'-1003',AUTH_FAIL:'-2015'};
    const error=Object.assign(Error(fault.kind),{code:codes[fault.kind]||fault.kind,...fault.details});throw error;
  }
}
// Stateful venue. No SDK, sockets, keys or external account. Accepted orders
// survive replacing the application process; the exchange is not rolled back.
class FakeVenue {
  constructor(injector=new FaultInjector()) {this.faults=injector;this.orders=new Map();this.fills=[];this.quantity=0;this.posts=0;this.nextId=100;}
  async post(params) {
    this.faults.check('beforePost');this.posts++;
    const id=params.clientAlgoId||params.newClientOrderId, algo=['STOP_MARKET','TAKE_PROFIT_MARKET'].includes(params.type);
    const partial=this.faults.take('fill'),quantity=algo?0:Number(params.quantity),fill=partial?.kind==='PARTIAL_FILL'?Number(partial.details.quantity):quantity;
    if(params.reduceOnly&&fill>Math.abs(this.quantity))throw Object.assign(Error('Over-close rejected'),{code:-2022});
    const remote={symbol:params.symbol,orderId:String(++this.nextId),clientOrderId:id,side:params.side,type:params.type,
      status:algo?'NEW':fill<quantity?'PARTIALLY_FILLED':'FILLED',origQty:String(quantity),executedQty:String(fill),avgPrice:algo?'0':'100',
      stopPrice:params.stopPrice,closePosition:params.closePosition===true,reduceOnly:params.reduceOnly===true,workingType:params.workingType,positionSide:'BOTH'};
    this.orders.set(id,remote);
    if(fill>0){this.quantity+=fill*(params.side==='BUY'?1:-1);this.fills.push({id:++this.nextId,orderId:remote.orderId,symbol:params.symbol,
      qty:String(fill),price:'100',side:params.side,commission:'0.01',commissionAsset:'USDT',realizedPnl:'0',time:Date.now()});}
    this.faults.check('afterAccept');return remote;
  }
  async lookup(id) {this.faults.check('lookup');return this.orders.get(id)||null;}
  async positions(symbol='TESTUSDT') {this.faults.check('positions');return [{symbol,positionSide:'BOTH',positionAmt:String(this.quantity),entryPrice:'100',markPrice:'100',leverage:'1'}];}
  advance(id,quantity){const order=this.orders.get(id);if(!order||quantity<=0||Number(order.executedQty)+quantity>Number(order.origQty))throw Error('Invalid fill advancement');
    if(order.reduceOnly&&quantity>Math.abs(this.quantity))throw Error('Reduce-only fill exceeds current exposure');
    order.executedQty=String(Number(order.executedQty)+quantity);order.status=order.executedQty===order.origQty?'FILLED':'PARTIALLY_FILLED';
    this.quantity+=quantity*(order.side==='BUY'?1:-1);this.fills.push({id:++this.nextId,orderId:order.orderId,symbol:order.symbol,qty:String(quantity),price:'100',side:order.side,commission:'0.01',commissionAsset:'USDT',realizedPnl:'0',time:Date.now()});}
  async trades(){this.faults.check('trades');return this.fills.map(t=>({...t}));}
}
module.exports={FaultInjector,FakeVenue,kinds};
