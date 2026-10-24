const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),stop=service('pullback-stop');
const history=require('../test-support/pullback-pivots-2026-10-24.json');
test('all 26 frozen pivots, including the 13 terminal failures, survive DECIMAL restoration',()=>{
 assert.equal(history.cases.length,26);assert.equal(history.cases.filter(c=>c.wasTerminalEvidenceFailure).length,13);
 let oldFailures=0;
 for(const sample of history.cases){
  const op=JSON.parse(JSON.stringify(sample)),r=op.setupEvidence.stopReference,q=op.direction==='LONG'?1:-1,raw=r.anchor-q*r.buffer;
  if(Math.abs(Number(op.stopPrice)-raw)>Number.EPSILON*Math.max(1,Math.abs(Number(op.stopPrice)))*8)oldFailures++;
  assert.equal(stop.valid(op,history),true,sample.symbol+' #'+sample.id);
  op.stopPrice=Number(stop.canonical(op.stopPrice));assert.equal(stop.valid(op,history),true,'reload #'+sample.id);
  op.stopPrice=Number(op.stopPrice)+r.tick;assert.equal(stop.valid(op,history),false,'different structural level #'+sample.id);
 }
 assert.equal(oldFailures,25);
});
for(const direction of ['LONG','SHORT'])for(const [anchor,tick]of [[.1691,'1e-5'],[.0000073,'1e-8'],[65000.1234567,'.10'],[12345678.1234,'1e1']])test(direction+' canonical roundtrip '+anchor+' tick '+tick,()=>{
 const q=direction==='LONG'?1:-1,buffer=Number(tick)*4+.00000000000041493,raw=anchor-q*buffer,at=1000;
 const e={direction,extreme:anchor-q*Number(tick)*10,knownAt:at,recoveryProof:{retest:{price:anchor,at:900},reclaimedAt:950},
  stopReference:{model:stop.MODEL,basis:'CONFIRMED_RETEST',anchor,anchorAt:900,knownAt:at,buffer,atr:buffer,spread:0,tick:Number(tick)}};
 const op={direction,stopPrice:Number(stop.canonical(raw)),setupEvidence:e,featuresSnapshot:{exchangeFilters:[{filterType:'PRICE_FILTER',tickSize:tick}]}};
 const c={stopAtrBuffer:.45};assert.equal(stop.valid(JSON.parse(JSON.stringify(op)),c),true);
 op.stopPrice=Number(service('binance').quantize(raw,tick,'round'));assert.equal(stop.valid(op,c),true);
 op.stopPrice+=Number(tick);assert.equal(stop.valid(op,c),false);
 delete e.recoveryProof;assert.equal(stop.valid(op,c),false);
});
