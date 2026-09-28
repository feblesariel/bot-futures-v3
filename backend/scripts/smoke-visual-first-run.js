const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{spawn}=require('node:child_process');
const {loadBrowserTooling,browserLaunchOptions}=require('../../scripts/qa-helpers');
const {chromium}=loadBrowserTooling();
(async()=>{
  if(process.env.ISOLATED_SMOKE!=='1'||process.env.SMOKE_UI_FIRST_RUN!=='1')throw Error('Disposable first-run QA required');
  const base=process.env.SMOKE_BASE_URL,dir=path.resolve(__dirname,'../../reports/visual',`first-run-${Date.now()}`);fs.mkdirSync(dir,{recursive:true});
  const server=spawn(process.execPath,['backend/scripts/product-test-server.js'],{cwd:path.resolve(__dirname,'../..'),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let log='',browser;server.stdout.on('data',x=>{log+=x;});server.stderr.on('data',x=>{log+=x;});
  try{
    let ready=false;for(let i=0;i<100;i++){if(await fetch(base+'/health').then(r=>r.ok).catch(()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,500));}assert.ok(ready);
    browser=await chromium.launch(browserLaunchOptions());
    const page=await browser.newPage(),errors=[],checks=[];page.on('pageerror',e=>errors.push(e.message));
    const capture=async(name)=>{for(const [width,height] of [[1920,1080],[1440,900],[900,1200],[390,844]]){await page.setViewportSize({width,height});await page.waitForTimeout(100);const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert.ok(dimensions.scroll<=width+1,name+' overflow');if(name==='wizard-Entorno-seguro'){const gap=await page.locator('.choice-stack').evaluate(e=>{const a=e.children[0].getBoundingClientRect(),b=e.children[1].getBoundingClientRect();return b.top-a.bottom;});assert.ok(gap>=16,'Independent PAPER/LIVE cards use the common spacing system');}await page.screenshot({path:path.join(dir,`${width}-${name}.png`),fullPage:true});checks.push({name,...dimensions});}};
    await page.goto(base);await page.getByLabel('Usuario o email').waitFor();await capture('login');
    const login=async()=>{await page.getByLabel('Usuario o email').fill(process.env.SMOKE_ADMIN_EMAIL);await page.getByLabel('Contraseña',{exact:true}).fill(process.env.SMOKE_ADMIN_PASSWORD);await page.getByRole('button',{name:'Ingresar',exact:true}).click();};
    await login();
    for(const title of ['Entorno seguro','Moneda de liquidación','Capital PAPER','Perfil de riesgo','Resumen']){
      await page.getByRole('heading',{name:title,exact:true}).waitFor();if(title==='Capital PAPER')await page.locator('.wizard input[type=number]').fill('1500');await capture('wizard-'+title.replaceAll(' ','-'));
      if(title!=='Resumen')await page.getByRole('button',{name:'Continuar',exact:true}).click();
    }
    await page.getByRole('button',{name:'Guardar y comenzar',exact:true}).click();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();await capture('first-dashboard');
    const auth=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:process.env.SMOKE_ADMIN_EMAIL,password:process.env.SMOKE_ADMIN_PASSWORD})}).then(r=>r.json()),headers={Authorization:`Bearer ${auth.token}`};
    const dashboard=await fetch(base+'/api/dashboard',{headers}).then(r=>r.json());
    assert.equal(dashboard.mode,'PAPER');assert.equal(dashboard.settlementAsset,'USDC');assert.equal(dashboard.capital.accountEquity,1500);assert.equal(dashboard.capital.freeCapital,1500);assert.equal(dashboard.capital.state,'NORMAL');assert.equal(dashboard.capital.drawdownPct,0);assert.equal(dashboard.state,'STOPPED');assert.equal(dashboard.systemHealth,'READY');assert.equal(dashboard.positions.length,0);
    assert.equal(await page.getByText('Cuenta real Binance',{exact:false}).count(),0);
    await page.reload();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();
    await page.getByRole('button',{name:'Salir',exact:true}).click();await page.getByLabel('Usuario o email').waitFor();await login();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();
    assert.deepEqual(errors,[]);fs.writeFileSync(path.join(dir,'qa.json'),JSON.stringify({result:'PASS',screenshots:checks.length,checks,renderErrors:errors,firstRunCapital:1500,refresh:true,logoutLogin:true,orders:0},null,2));console.log(JSON.stringify({result:'PASS',screenshots:checks.length,directory:path.relative(path.resolve(__dirname,'../..'),dir),firstRunCapital:1500,refresh:true,logoutLogin:true,orders:0},null,2));
  }finally{await browser?.close();if(server.exitCode===null){const exited=new Promise(r=>server.once('exit',r));server.kill();await exited;}fs.writeFileSync(path.join(dir,'server.log'),log);}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
