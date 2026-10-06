// Isolated deterministic suite; the child cannot load production models/config.
const {spawn}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const repo=path.resolve(__dirname,'..'),directory=fs.mkdtempSync(path.join(os.tmpdir(),'trading-v3-chaos-'));
const files=['resilience-chaos','resilience-infrastructure','resilience-crash','manual-binance-intervention','live-operational-recovery','live-start-order-safety','stop-replacement','stop-idempotency','accounting-invariants','paper-recovery-evidence','process-crash'];
const child=spawn(process.execPath,['--test',...files.map(f=>path.join(repo,'backend/test',f+'.test.js'))],{cwd:repo,windowsHide:true,stdio:['ignore','pipe','pipe']});
const output=fs.createWriteStream(path.join(directory,'tests.tap'));let tail='';
for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output.write(chunk);tail=(tail+chunk).slice(-12000);});
child.on('error',error=>{console.error(error.code);process.exitCode=1;});
child.on('close',code=>{output.end();const number=name=>Number(tail.match(new RegExp('# '+name+' (\\d+)'))?.[1]||0);
  const summary={mode:'ISOLATED_MOCK_BINANCE',productionTouched:false,privateEndpoints:false,exitCode:code,tests:number('tests'),pass:number('pass'),fail:number('fail'),result:code===0?'PASS':'FAIL',faults:[...require('../backend/test-support/fault-injection').kinds],
    limitations:['No real MySQL fault injection','No host reboot/sleep','No real exchange writes','Injector availability is not evidence of every possible timing interleaving']};
  fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({directory,...summary},null,2));process.exitCode=code||0;
});
