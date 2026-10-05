// An empty current position is evidence about *now*, not about earlier fills.
// A missing client-ID lookup alone is never proof that a POST was not accepted.
const terminal=new Set(['REJECTED','CANCELED','EXPIRED']);
const definitiveRejections=new Set([-1111,-4130,-1008,-1021,-2014,-2015,-2021,-2022,
  'HTTP_503_SERVICE_UNAVAILABLE','HTTP_503_INTERNAL_REJECTED']);
function rejectionCode(error) {
  const code=Number(error.code);
  if(definitiveRejections.has(code))return code;
  if(Number(error.response?.status||error.status)!==503)return null;
  const message=String(error.response?.data?.msg||error.msg||error.message||'').trim();
  if(message==='Service Unavailable.')return 'HTTP_503_SERVICE_UNAVAILABLE';
  if(message==='Internal error; unable to process your request. Please try again.')return 'HTTP_503_INTERNAL_REJECTED';
  return null;
}
const transientRejection=code=>[-1008,'HTTP_503_SERVICE_UNAVAILABLE','HTTP_503_INTERNAL_REJECTED'].includes(code);
function resolveEntry({remote,localStatus,binanceCode,allOrders,allTrades,openOwnedOrders,flat,ageMs,attempts,minWaitMs=60000,manualReviewMs=600000}) {
  if(!flat)return {state:'EXPOSURE_PRESENT',historicalFillState:'UNKNOWN'};
  if(remote) {
    if(Number(remote.executedQty)>0)return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'FILL_REQUIRES_TRADES',historicalFillState:'CONFIRMED'};
    if(terminal.has(remote.status) && Number(remote.executedQty)===0 && !openOwnedOrders.length && !allTrades.length)return {state:'NO_FILL_CONFIRMED',historicalFillState:'NO_FILL'};
    return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'ORDER_ACTIVE_OR_UNKNOWN',historicalFillState:'UNKNOWN'};
  }
  if(allOrders==null || allOrders.length>=1000&&!allOrders.evidenceComplete || openOwnedOrders.length || allTrades.length)
    return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'HISTORY_INCOMPLETE',historicalFillState:'UNKNOWN'};
  if(localStatus==='REJECTED' && definitiveRejections.has(binanceCode) && ageMs>=minWaitMs && attempts>=2)
    return {state:'NO_FILL_CONFIRMED',historicalFillState:'NO_FILL'};
  return {state:ageMs>=manualReviewMs?'MANUAL_REVIEW_REQUIRED':'ORDER_NOT_FOUND_PENDING',historicalFillState:'UNKNOWN'};
}
module.exports={resolveEntry,rejectionCode,transientRejection};
