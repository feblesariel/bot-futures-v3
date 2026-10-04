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
