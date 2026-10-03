const {Op}=require('sequelize');
const terminal=['FILLED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH','FINISHED','NOT_SENT'];
const protective=kind=>typeof kind==='string'&&(kind.startsWith('SL')||kind.startsWith('TP'));
const unresolved=order=>!terminal.includes(order.status)&&!(protective(order.kind)&&['NEW','WORKING'].includes(order.status));
const pendingWhere={mode:'LIVE',[Op.or]:[{status:{[Op.notIn]:terminal}},{status:null}]};
const incident=order=>({positionId:order.positionId,symbol:order.symbol,operation:order.kind,clientOrderId:order.clientOrderId,orderStatus:order.status,reconciliationPending:true});
module.exports={terminal,protective,unresolved,pendingWhere,incident};
