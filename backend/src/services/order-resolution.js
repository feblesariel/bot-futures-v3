// An empty current position is evidence about *now*, not about earlier fills.
// A missing client-ID lookup alone is never proof that a POST was not accepted.
const terminal=new Set(['REJECTED','CANCELED','EXPIRED']);
function resolveEntry({remote,localStatus,binanceCode,allOrders,allTrades,openOwnedOrders,flat,ageMs,attempts,minWaitMs=60000,manualReviewMs=600000}) {
  if(!flat)return {state:'EXPOSURE_PRESENT',historicalFillState:'UNKNOWN'};
  if(remote) {
    if(Number(remote.executedQty)>0)return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'FILL_REQUIRES_TRADES',historicalFillState:'CONFIRMED'};
    if(terminal.has(remote.status) && Number(remote.executedQty)===0 && !openOwnedOrders.length && !allTrades.length)return {state:'NO_FILL_CONFIRMED',historicalFillState:'NO_FILL'};
    return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'ORDER_ACTIVE_OR_UNKNOWN',historicalFillState:'UNKNOWN'};
  }
  if(allOrders==null || allOrders.length>=1000 || openOwnedOrders.length || allTrades.length)
    return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'HISTORY_INCOMPLETE',historicalFillState:'UNKNOWN'};
  if(localStatus==='REJECTED' && binanceCode===-1111 && ageMs>=minWaitMs && attempts>=2)
    return {state:'NO_FILL_CONFIRMED',historicalFillState:'NO_FILL'};
  return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'ORDER_NOT_FOUND_PENDING',historicalFillState:'UNKNOWN'};
}
module.exports={resolveEntry};
