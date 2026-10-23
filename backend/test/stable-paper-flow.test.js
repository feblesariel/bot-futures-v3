const {test}=require('node:test');
const {runPaperFlow}=require('../test-support/stable-paper-flow');
test('scanner -> real detector -> Score >=70 -> final Risk admission -> PAPER fill/protection -> partial -> confirmed BE -> close/accounting -> mocked Telegram',{timeout:15000},async()=>{await runPaperFlow();});

for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const side of ['LONG','SHORT']){if(strategy==='TREND_PULLBACK'&&side==='LONG')continue;test(strategy+' '+side+': full PAPER admission, partial, BE, mark target, quantities and accounting',async()=>{await require('../test-support/stable-paper-flow').runPaperFlow({strategy,side});});}
