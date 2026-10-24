const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,currentConfiguration,resetModels}=require('./helpers'),shared=service('shared-strategy-policy'),context=service('policy-context');
test('ordinary save requires an exact revision, including after the transaction reload',()=>{
 const bot={revision:7};for(const revision of [undefined,null,6,8,'NaN',7.5])assert.throws(()=>context.assertRevision(bot,revision),{code:'CONFIG_CONTEXT_CHANGED'});
 context.assertRevision(bot,7);bot.revision=8;assert.throws(()=>context.assertRevision(bot,7),{code:'CONFIG_CONTEXT_CHANGED'});
});
test('creation and JSON restoration retain one strategic contract with separate capital and risk',()=>{
 const p=currentPolicy(),bot=currentConfiguration({policy:p,mode:'PAPER',state:'STOPPED',revision:1,settlementAsset:'USDT'});
 assert.equal(shared.readiness(JSON.parse(JSON.stringify(bot))).ready,true);
 assert.equal(bot.environmentPolicies.LIVE.policy.allocatedCapital,0);
 const live=bot.environmentPolicies.LIVE.policy;live.maxRiskPerTradePct=1;live.riskProfile='AGGRESSIVE';
 assert.equal(shared.readiness(bot).ready,true,'risk selection is not a strategic divergence');
 const edited=currentPolicy({strategyPolicies:{BREAKOUT:{minScore:71}}}),next=context.savedEnvironments(bot,edited);
 bot.policy=edited;bot.environmentPolicies=next;assert.equal(shared.readiness(bot).ready,true);
 assert.equal(context.contextPolicy(bot,'LIVE').strategyPolicies.BREAKOUT.minScore,71);assert.equal(next.LIVE.policy.maxRiskPerTradePct,1);
 assert.equal(next.LIVE.policy.allocatedCapital,0);
});
for(const mode of ['PAPER','LIVE'])test(mode+' historical divergence cannot be masked by projection, save or restoration',()=>{
 const bot=currentConfiguration({mode:'PAPER'});bot.environmentPolicies[mode].policy.strategyPolicies.BREAKOUT.minScore=71;
 assert.equal(shared.readiness(bot).ready,false);
 assert.throws(()=>context.contextPolicy(bot,'LIVE'),{code:'SHARED_STRATEGIES_DIVERGED'});
 assert.throws(()=>context.savedEnvironments(bot),{code:'SHARED_STRATEGIES_DIVERGED'});
 assert.equal(shared.readiness(JSON.parse(JSON.stringify(bot))).ready,false);
});
test('legacy config remains untouched and requires explicit stopped adoption',()=>{
 const bot={mode:'PAPER',state:'RUNNING',policy:currentPolicy(),revision:1,environmentPolicies:{PAPER:{policy:currentPolicy()}}},before=JSON.stringify(bot);
 assert.equal(shared.readiness(bot).code,'SHARED_STRATEGIES_ADOPTION_REQUIRED');
 assert.throws(()=>context.savedEnvironments(bot),{code:'SHARED_STRATEGIES_ADOPTION_REQUIRED'});
 const preview=shared.preview(bot);assert.equal(JSON.stringify(bot),before);assert.deepEqual(shared.pick(preview.policy),shared.pick(bot.policy));
});
test('canonical fingerprint rejects forged shared values without rewriting snapshots',()=>{
 const bot=currentConfiguration({mode:'PAPER'}),snapshot=JSON.stringify(bot.policy),sharedValues=bot.environmentPolicies.sharedStrategies;
 sharedValues.values.strategyPolicies.BREAKOUT.minScore=72;
 assert.equal(shared.readiness(bot).ready,false);assert.equal(JSON.stringify(bot.policy),snapshot);
});
test('both policy fingerprints fence synchronization, including LIVE-only concurrent edits',async()=>{
 const bot=currentConfiguration({mode:'PAPER',state:'STOPPED',revision:1}),before=shared.preview(bot);bot.environmentPolicies.LIVE.policy.allocatedCapital=10;
 let writes=0;bot.update=async()=>{writes++;};
 resetModels({Configuration:{findOne:async()=>bot},Position:{count:async()=>0},Order:{findAll:async()=>[]},sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})}});
 await assert.rejects(shared.synchronize({execution:{}},{confirmation:'SYNC SHARED STRATEGIES',mode:'PAPER',revision:1,sourceFingerprint:before.sourceFingerprint,reviewFingerprint:before.reviewFingerprint}),{code:'CONFIG_CONTEXT_CHANGED'});
 assert.equal(writes,0);
});
test('engine startup and LIVE readiness enforce adoption before any exposure or market mutation',async()=>{
 const e=Object.create(service('engine').prototype),bot={mode:'PAPER',state:'STOPPED',policy:currentPolicy()};e.config=async()=>bot;
 await assert.rejects(e.performStart(),{code:'SHARED_STRATEGIES_ADOPTION_REQUIRED'});
 await assert.rejects(e.livePreflight(true,bot.policy),{code:'SHARED_STRATEGIES_ADOPTION_REQUIRED'});
});
