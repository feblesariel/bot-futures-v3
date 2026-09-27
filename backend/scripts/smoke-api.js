const assert=require('node:assert/strict');
const base=process.env.SMOKE_BASE_URL||'http://localhost:3003';
async function call(path,token,options={}){const response=await fetch(base+path,{...options,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})}});const body=await response.json();if(!response.ok)throw Error(`${path}: ${body.code||response.status} ${body.message||''}`);return body;}
async function main(){
  if(!process.env.SMOKE_ADMIN_EMAIL||!process.env.SMOKE_ADMIN_PASSWORD)throw Error('Set SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD for your isolated test account.');
  const health=await call('/health');assert.equal(health.db,'CONNECTED');
  const login=await call('/api/login',null,{method:'POST',body:JSON.stringify({username:process.env.SMOKE_ADMIN_EMAIL,password:process.env.SMOKE_ADMIN_PASSWORD})});
  assert.ok(login.token);
  const before=await call('/api/config',login.token);assert.equal(before.mode,'PAPER');
  const original=before.policy.minScore;
  const changed=original===71?72:71;
  await call('/api/config',login.token,{method:'PUT',body:JSON.stringify({mode:'PAPER',policy:{...before.policy,minScore:changed}})});
  const reloaded=await call('/api/config',login.token);assert.equal(reloaded.policy.minScore,changed);
  await call('/api/config',login.token,{method:'PUT',body:JSON.stringify({mode:'PAPER',policy:{...before.policy,minScore:original}})});
  const restored=await call('/api/config',login.token);assert.equal(restored.policy.minScore,original);
  const dashboard=await call('/api/dashboard',login.token);
  const web=await fetch(base+'/');assert.equal(web.status,200);assert.ok((await web.text()).includes('Trading Bot V3'));
  const route=await fetch(base+'/portfolio');assert.equal(route.status,200);assert.ok((await route.text()).includes('Trading Bot V3'));
  console.log(JSON.stringify({health:health.db,login:'OK',config:{before:original,changed,reloaded:reloaded.policy.minScore,restored:restored.policy.minScore},mode:dashboard.mode,state:dashboard.state,web:web.status,reactRoute:route.status},null,2));
}
main().catch(error=>{console.error('API smoke failed:',error.message);process.exitCode=1;});
