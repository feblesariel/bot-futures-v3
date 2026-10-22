const {test}=require('node:test');
const {runPaperFlow}=require('../test-support/stable-paper-flow');
test('scanner -> real detector -> Score >=70 -> final Risk admission -> PAPER fill/protection -> partial -> confirmed BE -> close/accounting -> mocked Telegram',{timeout:15000},async()=>{await runPaperFlow();});
