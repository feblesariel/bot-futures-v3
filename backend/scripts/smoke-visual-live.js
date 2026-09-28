const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs');
const { spawn } = require('node:child_process');
const { loadBrowserTooling, browserLaunchOptions } = require('../../scripts/qa-helpers');
const { chromium } = loadBrowserTooling();

(async () => {
  if (process.env.ISOLATED_SMOKE !== '1' || process.env.SMOKE_EXTERNAL_CASE !== 'observed') throw Error('Disposable LIVE fixture required');
  const base = process.env.SMOKE_BASE_URL;
  const dir = path.resolve(__dirname, '../../reports/visual', `external-live-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const server = spawn(process.execPath, ['backend/scripts/product-test-server.js'], { cwd: path.resolve(__dirname, '../..'), env: process.env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  let log = '', browser;
  server.stdout.on('data', x => { log += x; }); server.stderr.on('data', x => { log += x; });
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) { if (await fetch(base + '/health').then(r=>r.ok).catch(()=>false)) { ready = true; break; } await new Promise(r=>setTimeout(r,500)); }
    assert.ok(ready, 'Fixture server starts');
    browser = await chromium.launch(browserLaunchOptions());
    const page = await browser.newPage(), errors = [], checks = [];
    page.on('pageerror', e=>errors.push(e.message));
    let firstDashboardPending = true, bootstrapRequests = 0;
    await page.route('**/api/dashboard*', async route => {
      if (!firstDashboardPending) return route.continue();
      bootstrapRequests++;
      try {
        // Longer than the 4s polling interval: bootstrap must remain single-flight.
        await new Promise(resolve=>setTimeout(resolve,5500));
        await route.fulfill({ response: await route.fetch() });
      } finally { firstDashboardPending = false; }
    });
    await page.goto(base);
    await page.getByLabel('Usuario o email').fill(process.env.SMOKE_ADMIN_EMAIL);
    await page.getByLabel('Contraseña', { exact:true }).fill(process.env.SMOKE_ADMIN_PASSWORD);
    await page.getByRole('button', { name:'Ingresar', exact:true }).click();
    await page.getByRole('heading', { name:'Centro de mando', exact:true }).waitFor();
    assert.equal(bootstrapRequests,1,'Slow LIVE bootstrap shares a single dashboard request with polling');
    await page.unroute('**/api/dashboard*');
    const auth = await fetch(base+'/api/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ username:process.env.SMOKE_ADMIN_EMAIL, password:process.env.SMOKE_ADMIN_PASSWORD }) }).then(r=>r.json());
    const get = endpoint => fetch(base+'/api'+endpoint, { headers:{Authorization:`Bearer ${auth.token}`} }).then(r=>r.json());
    const d = await get('/dashboard');
    assert.equal(d.mode,'LIVE'); assert.equal(d.capital.accountEquity,1198.79); assert.equal(d.capital.accountAvailable,7.22);
    assert.equal(d.capital.allocatedCapital,7); assert.equal(d.capital.openRisk,0); assert.equal(d.capital.netPnl,0); assert.equal(d.capital.unrealizedPnl,0);
    assert.equal(d.capital.riskLockReason,'EXTERNAL_EXPOSURE'); assert.equal(d.capital.externalExposure.estimatedRisk,99.9);
    assert.equal(d.positions.filter(p=>!p.external).length,0); assert.equal(d.positions[0].currentR,null);
    const imported = d.positions[0];
    assert.ok(Math.abs(imported.unrealizedPnl - (imported.currentPrice - imported.entryPrice) * imported.remainingQuantity) < 1e-8, 'External fixture mark/entry/PnL are financially consistent');
    const capture = async name => {
      await page.waitForTimeout(200);
      const dimensions = await page.evaluate(()=>({ width:innerWidth, scroll:document.documentElement.scrollWidth, tableOverflow:[...document.querySelectorAll('.table-wrap')].filter(e=>e.scrollWidth>e.clientWidth+1).length }));
      assert.ok(dimensions.scroll<=dimensions.width+1,name+' page overflow'); assert.equal(dimensions.tableOverflow,0,name+' table overflow');
      await page.screenshot({path:path.join(dir,name+'.png'),fullPage:true}); checks.push({name,...dimensions});
    };
    for (const [width,height] of [[1920,1080],[1440,900],[900,1200],[390,844]]) {
      await page.setViewportSize({width,height});
      for (const name of ['Centro de mando','Configuración','Cartera']) {
        await page.locator('.sidebar nav').getByRole('button',{name,exact:true}).click(); await page.getByRole('heading',{name,level:1,exact:true}).waitFor();
        if (name==='Centro de mando') {
          const metric = label => page.locator('.capital-metrics .metric').filter({has:page.locator('span',{hasText:label})}).locator('strong');
          await metric('Patrimonio Binance').waitFor();
          assert.match(await metric('Patrimonio Binance').innerText(),/1\.198,79 USDC/);
          assert.match(await metric('Disponible Binance').innerText(),/7,22 USDC/);
          assert.match(await metric('Riesgo V3').innerText(),/0,00 USDC/);
          assert.match(await metric('PnL V3').innerText(),/0,00 USDC/);
          assert.equal(await page.getByText('Capital PAPER',{exact:true}).count(),0);
        }
        if (name==='Configuración') {
          await page.getByRole('button',{name:'Comprobar preparación LIVE',exact:true}).click();
          await page.locator('.preflight-summary').waitFor();
          await page.getByRole('button',{name:'Comprobar preparación LIVE',exact:true}).waitFor();
          const externalRow = page.locator('.preflight-row').filter({hasText:'Posiciones externas evaluadas'});
          assert.match(await externalRow.innerText(),/bloqueado/i);
          const capitalRow = page.locator('.preflight-row').filter({hasText:'Capital disponible'});
          assert.match(await capitalRow.innerText(),/correcto/i); assert.match(await capitalRow.innerText(),/7,22 USDC/);
        }
        assert.equal(await page.getByText(/El servidor tardó demasiado en recuperar el estado inicial|No se pudo actualizar el estado a tiempo/).count(),0,'No stale polling timeout in the recovered UI');
        await capture(`${width}-external-${name.replaceAll(' ','-')}`);
        if (name==='Cartera') {
          await page.getByRole('button',{name:'Detalle',exact:true}).click(); await page.getByRole('dialog').waitFor();
          assert.match(await page.getByRole('dialog').innerText(),/R propio V3 no aplica/);
          await capture(`${width}-external-detail`);
          await page.getByRole('dialog').getByRole('button',{name:'Cerrar',exact:true}).click();
        }
      }
    }
    const preflight = await get('/live/preflight');
    assert.equal(preflight.checks.find(c=>c.code==='EXTERNAL_POSITIONS').ok,false);
    assert.equal(preflight.checks.find(c=>c.code==='ALLOCATED_CAPITAL').ok,true);
    assert.deepEqual(errors,[]);
    const result = { result:'PASS', screenshots:checks.length, checks, renderErrors:errors, source:'OBSERVED_EQUIVALENT_FIXTURE_ONLY', slowBootstrapRequests:bootstrapRequests, v3Risk:0, v3Pnl:0, externalRisk:99.9, reason:d.capital.riskLockReason, realOrders:0 };
    fs.writeFileSync(path.join(dir,'qa.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify({...result,checks:undefined,directory:path.relative(path.resolve(__dirname,'../..'),dir)},null,2));
  } finally {
    await browser?.close();
    if (server.exitCode===null) { const exited=new Promise(r=>server.once('exit',r)); server.kill(); await exited; }
    fs.writeFileSync(path.join(dir,'server.log'),log);
  }
})().catch(e=>{ console.error(e.stack); process.exitCode=1; });
