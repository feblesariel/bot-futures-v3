const assert=require('node:assert/strict'), path=require('node:path'), fs=require('node:fs'), {spawn}=require('node:child_process');
const {loadBrowserTooling,browserLaunchOptions}=require('../../scripts/qa-helpers');
const {chromium}=loadBrowserTooling();
(async()=>{
  if(process.env.ISOLATED_SMOKE!=='1')throw Error('Isolated visual QA required');
  const base=process.env.SMOKE_BASE_URL,dir=path.resolve(__dirname,'../../reports/visual',String(Date.now()));fs.mkdirSync(dir,{recursive:true});
  const server=spawn(process.execPath,['backend/scripts/product-test-server.js'],{cwd:path.resolve(__dirname,'../..'),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let serverLog='';server.stdout.on('data',x=>{serverLog+=x;});server.stderr.on('data',x=>{serverLog+=x;});
  let browser;
  try{
    let ready=false;for(let i=0;i<120;i++){if(await fetch(base+'/health').then(r=>r.ok).catch(()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,500));}assert.ok(ready,'QA server startup');
    browser=await chromium.launch(browserLaunchOptions());
    const page=await browser.newPage({viewport:{width:1440,height:900}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base);await page.getByLabel('Usuario o email').fill(process.env.SMOKE_ADMIN_EMAIL);await page.getByLabel('Contraseña',{exact:true}).fill(process.env.SMOKE_ADMIN_PASSWORD);await page.getByRole('button',{name:'Ingresar',exact:true}).click();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:process.env.SMOKE_ADMIN_EMAIL,password:process.env.SMOKE_ADMIN_PASSWORD})}).then(r=>r.json()),headers={'Content-Type':'application/json',Authorization:'Bearer '+login.token};
    const api=async(url,method='GET',body)=>{const r=await fetch(base+'/api'+url,{method,headers,body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
    await api('/scanner/refresh','POST');
    const diagnostic=await api('/binance/test','POST');assert.equal(diagnostic.status,200);assert.equal(diagnostic.data.mode,'PAPER');assert.equal(diagnostic.data.readOnly,true);assert.equal('assets' in diagnostic.data,false);assert.equal('positions' in diagnostic.data,false);
    const checks=[];
    const capture=async(name,fullPage=true)=>{
      await page.locator('.section-loading').waitFor({state:'hidden',timeout:30000});
      await page.waitForTimeout(350);
      const layout=await page.evaluate(()=>({viewport:innerWidth,pageWidth:document.documentElement.scrollWidth,mainTop:document.querySelector('.main')?.getBoundingClientRect().top,overflow:[...document.querySelectorAll('.table-wrap')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>({width:e.clientWidth,scroll:e.scrollWidth}))}));
      assert.ok(layout.pageWidth<=layout.viewport+1,name+' page horizontal overflow');assert.equal(layout.overflow.length,0,name+' table horizontal overflow');
      if(layout.mainTop!==undefined && layout.viewport>=1000)assert.ok(layout.mainTop<60,name+' dead top whitespace');
      if(name.includes('Mercados')) {
        const heights = await page.locator('.market-symbol .badge').evaluateAll(items=>items.map(e=>e.getBoundingClientRect().height));
        assert.ok(heights.every(height=>height<=22), 'Active Watch badge stays compact');
      }
      if(name.includes('Configuración') && layout.viewport>=1000) {
        const cards=await page.locator('.connection-card').evaluateAll(items=>items.map(e=>({height:e.getBoundingClientRect().height,heading:e.querySelector('h2').getBoundingClientRect().top,fields:e.querySelector('input').getBoundingClientRect().top,action:e.querySelector('.connection-actions button').getBoundingClientRect().top})));
        assert.equal(cards.length,2);for(const key of ['height','heading','fields','action'])assert.ok(Math.abs(cards[0][key]-cards[1][key])<2,'Binance/Telegram aligned '+key);
      }
      await page.screenshot({path:path.join(dir,name+'.png'),fullPage});checks.push({name,...layout});
    };
    for(const [width,height] of [[1920,1080],[1440,900],[900,1200],[390,844]]){
      await page.setViewportSize({width,height});
      for(const name of ['Centro de mando','Mercados','Oportunidades','Cartera','Decisiones','Aprendizaje','Research','Configuración','Ayuda']){
        await page.locator('.sidebar nav').getByRole('button',{name,exact:true}).click();await page.getByRole('heading',{name,exact:true,level:1}).waitFor();
        if(name==='Mercados')await page.getByText('Universo', {exact:false}).first().waitFor();
        await capture(width+'-paper-'+name.replaceAll(' ','-'));
        const detailButton=name==='Cartera'?'Detalle':['Oportunidades','Decisiones'].includes(name)?'Abrir':name==='Research'?'Ver resultados':null;
        if(detailButton){await page.getByRole('button',{name:detailButton,exact:true}).first().click();await page.getByRole('dialog').waitFor();await capture(width+'-paper-detail-'+name);await page.getByRole('dialog').getByRole('button',{name:'Cerrar',exact:true}).click();}
      }
    }
    await page.setViewportSize({width:1440,height:900});await page.locator('.sidebar nav').getByRole('button',{name:'Configuración',exact:true}).click();
    await page.getByRole('button',{name:'Reiniciar PAPER',exact:true}).click();await page.getByRole('dialog').waitFor();
    for(const [width,height] of [[1920,1080],[1440,900],[900,1200],[390,844]]){await page.setViewportSize({width,height});await capture(width+'-reset-modal');}
    assert.equal(await page.getByRole('button',{name:'Eliminar simulación y reiniciar PAPER'}).isDisabled(),true);
    await page.getByRole('button',{name:'Eliminar simulación y reiniciar PAPER'}).scrollIntoViewIfNeeded();
    const resetButton=await page.getByRole('button',{name:'Eliminar simulación y reiniciar PAPER'}).boundingBox();
    assert.ok(resetButton.y>=0&&resetButton.y+resetButton.height<=844,'Mobile reset confirmation accessible within dialog');
    await capture('390-reset-modal-confirmation',false);
    await page.getByRole('dialog').getByRole('button',{name:'Cerrar',exact:true}).click();
    await page.setViewportSize({width:1440,height:900});
    const blocked=await api('/config','PUT',{mode:'LIVE',confirmLive:true});assert.equal(blocked.status,409);assert.equal(blocked.data.code,'MANAGED_POSITION_OPEN');
    const reset=await api('/paper/reset','POST',{capital:1000,settlementAsset:'USDC',confirmation:'RESET PAPER',discardOpenPositions:true});assert.equal(reset.status,200);assert.equal(reset.data.dashboard.performance.today.trades,0);
    assert.equal((await api('/decisions')).data.total,0);assert.equal((await api('/history')).data.length,0);assert.equal((await api('/opportunities')).data.length,0);
    await page.reload();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();assert.equal(await page.getByText('Cuenta real Binance',{exact:false}).count(),0);assert.equal(await page.locator('.badge').filter({hasText:'LIVE'}).count(),0);
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('.sidebar nav').getByRole('button',{name:'Configuración',exact:true}).click();await page.getByLabel('Modo',{exact:true}).selectOption('LIVE');
    await page.locator('.side-foot').getByText('LIVE',{exact:true}).waitFor();
    assert.equal(await page.getByText('Cuenta PAPER',{exact:true}).count(),0);
    const valid=await api('/config','PUT',{policy:{allocatedCapital:1000}});assert.equal(valid.status,200);
    const invalid=await api('/config','PUT',{policy:{allocatedCapital:1500}});assert.equal(invalid.status,409);assert.equal(invalid.data.code,'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
    await page.reload();await page.getByRole('heading',{name:'Centro de mando',exact:true}).waitFor();assert.equal(await page.getByText('Capital PAPER',{exact:true}).count(),0);assert.equal(await page.locator('.badge').filter({hasText:'PAPER'}).count(),0);
    for(const [width,height] of [[1920,1080],[1440,900],[900,1200],[390,844]]){await page.setViewportSize({width,height});for(const name of ['Centro de mando','Cartera','Configuración']){await page.locator('.sidebar nav').getByRole('button',{name,exact:true}).click();await page.getByRole('heading',{name,exact:true,level:1}).waitFor();if(name==='Configuración'){await page.getByRole('button',{name:'Comprobar preparación LIVE',exact:true}).click();await page.locator('.preflight-summary').waitFor();assert.ok(await page.locator('.preflight-icon').count()>10);}await capture(width+'-live-'+name.replaceAll(' ','-'));if(name==='Cartera'){await page.getByRole('button',{name:'Detalle',exact:true}).first().click();await page.getByRole('dialog').waitFor();await capture(width+'-live-imported-detail');await page.getByRole('dialog').getByRole('button',{name:'Cerrar',exact:true}).click();}}}
    assert.equal((await api('/engine/start','POST',{confirmLive:true})).status,409,'LIVE stays disabled');
    assert.equal((await api('/dashboard')).data.state,'STOPPED','Disabled LIVE must not create a false DEGRADED engine');
    const externalBefore=(await api('/positions')).data.filter(p=>p.managedByBot===false);
    assert.equal((await api('/config','PUT',{mode:'PAPER'})).status,200);
    assert.equal((await api('/config','PUT',{settlementAsset:'USDT'})).status,200,'LIVE positions must not block PAPER context changes');
    const returnLive=await api('/config','PUT',{mode:'LIVE',confirmLive:true});
    assert.equal(returnLive.status,200,'Restoring LIVE currency is not a currency change from PAPER');
    assert.equal(returnLive.data.settlementAsset,'USDC');
    assert.deepEqual((await api('/positions')).data.filter(p=>p.managedByBot===false).map(p=>[p.id,p.symbol,p.quantity]),externalBefore.map(p=>[p.id,p.symbol,p.quantity]));
    const returnPaper=await api('/config','PUT',{mode:'PAPER'});assert.equal(returnPaper.status,200);assert.equal(returnPaper.data.settlementAsset,'USDT');
    assert.deepEqual(errors,[],'No React render errors');
    fs.writeFileSync(path.join(dir,'qa.json'),JSON.stringify({result:'PASS',viewports:[1920,1440,900,390],checks,renderErrors:errors,modeIsolation:true,reset:true,allocation:true,realOrders:0},null,2));
    console.log(JSON.stringify({result:'PASS',screenshots:checks.length,directory:path.relative(path.resolve(__dirname,'../..'),dir),viewports:[1920,1440,900,390],modeIsolation:true,reset:true,allocation:'1000 PASS / 1500 FAIL',renderErrors:0,realOrders:0},null,2));
  }finally{await browser?.close();if(server.exitCode===null){const exited=new Promise(r=>server.once('exit',r));server.kill();await exited;}fs.writeFileSync(path.join(dir,'server.log'),serverLog);}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
