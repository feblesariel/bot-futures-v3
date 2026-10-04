const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Op}=require('sequelize');
const {service,resetModels,row}=require('./helpers');
const {historyPage,historyWhere}=service('history');
const bot={mode:'PAPER',settlementAsset:'USDT',paperGeneration:7};

test('history filters remain scoped and date ranges include the full final UTC day',()=>{
  const {base,filtered}=historyWhere(bot,{symbol:' bnb ',strategy:'TREND_PULLBACK',direction:'SHORT',closeReason:'BREAK_EVEN',period:'custom',from:'2026-10-01',to:'2026-10-04'});
  assert.deepEqual(base,{mode:'PAPER',settlementAsset:'USDT',managedByBot:true,status:'CLOSED',paperGeneration:7});
  assert.equal(filtered.symbol[Op.like],'%BNB%');assert.equal(filtered.side,'SHORT');assert.equal(filtered.strategy,'TREND_PULLBACK');
  assert.equal(filtered.closedAt[Op.gte].toISOString(),'2026-10-01T00:00:00.000Z');assert.equal(filtered.closedAt[Op.lt].toISOString(),'2026-10-05T00:00:00.000Z');
  assert.ok(filtered[Op.and][0].attribute.val.includes('TRAILING_STOP'));assert.equal(filtered[Op.and][0].logic,'BREAK_EVEN');
  assert.equal(historyWhere({...bot,mode:'LIVE'},{}).base.paperGeneration,undefined);
});
test('history period presets are UTC calendar days and invalid input never reaches SQL',()=>{
  const now=Date.parse('2026-10-04T01:00:00Z');
  for(const [period,from]of [['today','2026-10-04'],['7d','2026-09-28'],['30d','2026-09-05']]){
    const {filtered}=historyWhere(bot,{period},now);assert.equal(filtered.closedAt[Op.gte].toISOString().slice(0,10),from);assert.equal(filtered.closedAt[Op.lt].toISOString().slice(0,10),'2026-10-05');
  }
  for(const query of [{from:'2026-02-30'},{from:'2026-10-05',to:'2026-10-04'},{symbol:"%' OR 1=1"},{direction:'BOTH'},{strategy:'DROP TABLE'},{closeReason:"'"},{period:'unknown'}])assert.throws(()=>historyWhere(bot,query),{code:'INVALID_HISTORY_FILTER',status:400});
});
test('history reads a bounded page in one snapshot and offers context scoped filter options',async()=>{
  const calls=[],transaction={readOnly:true},records=[row({id:21,symbol:'BNBUSDT'}),row({id:22,symbol:'BTCUSDT'})];
  resetModels({sequelize:{transaction:async(options,work)=>{assert.equal(options.readOnly,true);assert.equal(options.isolationLevel,'REPEATABLE READ');return work(transaction);}},Position:{
    count:async options=>{assert.equal(options.where.symbol[Op.like],'%BNB%');return 45;},
    findAll:async options=>{calls.push(options);assert.equal(options.transaction,transaction);
      if(options.attributes?.[0]==='id')return[{id:22},{id:21}];
      if(options.group)return options.attributes[0]==='strategy'?[{strategy:'TREND_PULLBACK'}]:[{reason:'BREAK_EVEN'}];
      return records;
    }
  }});
  const result=await historyPage(bot,{page:'2',pageSize:'20',symbol:'BNB',includeFilters:'1'});
  assert.deepEqual(result.rows.map(p=>p.id),[22,21]);assert.equal(result.total,45);assert.equal(result.pages,3);assert.equal(result.page,2);
  assert.equal(calls[0].limit,20);assert.equal(calls[0].offset,20);assert.deepEqual(calls[0].order,[['closedAt','DESC'],['id','DESC']]);
  assert.ok(calls[1].attributes.exclude.includes('policySnapshot'));assert.equal(calls[2].where.symbol,undefined);assert.deepEqual(result.filterOptions,{strategies:['TREND_PULLBACK'],closeReasons:['BREAK_EVEN']});assert.ok(result.asOf);
});
test('history handles empty results and clamps an obsolete page after closures or filters change',async()=>{
  let count=0,calls=[];
  resetModels({sequelize:{transaction:async(options,work)=>work({})},Position:{count:async()=>count,findAll:async options=>{calls.push(options);return[];}}});
  let result=await historyPage(bot,{page:'99',pageSize:'20'});assert.equal(result.total,0);assert.equal(result.page,1);assert.equal(result.pages,1);assert.deepEqual(result.rows,[]);
  count=21;calls=[];result=await historyPage(bot,{page:'99',pageSize:'20'});assert.equal(result.page,2);assert.equal(calls[0].offset,20);
});
