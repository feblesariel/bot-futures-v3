const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const {spawnSync}=require('child_process');

const root=path.resolve(__dirname,'..');
const backend=path.join(root,'backend');
const frontend=path.join(root,'frontend');
const envPath=process.env.DOTENV_CONFIG_PATH?path.resolve(process.env.DOTENV_CONFIG_PATH):path.join(backend,'.env');
const examplePath=path.join(backend,'.env.example');

function parseEnv(content){
  const result={};
  for(const line of content.split(/\r?\n/)){
    const match=line.match(/^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*)$/);
    if(!match)continue;
    let value=match[2].trim();
    if(value.startsWith('"')&&value.endsWith('"')){
      try{value=JSON.parse(value);}catch{value=value.slice(1,-1);}
    }else if(value.startsWith("'")&&value.endsWith("'"))value=value.slice(1,-1);
    else value=value.replace(/\s+#.*$/,'').trim();
    result[match[1]]=value;
  }
  return result;
}

function readEnv(){return fs.existsSync(envPath)?parseEnv(fs.readFileSync(envPath,'utf8')):{};}

function upsertEnv(values){
  const original=fs.existsSync(envPath)?fs.readFileSync(envPath,'utf8'):fs.readFileSync(examplePath,'utf8');
  const lines=original.split(/\r?\n/),seen=new Set();
  const output=[];
  for(const line of lines){
    const match=line.match(/^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=/);
    if(match&&Object.prototype.hasOwnProperty.call(values,match[1])){
      if(!seen.has(match[1]))output.push(`${match[1]}=${JSON.stringify(String(values[match[1]]))}`);
      seen.add(match[1]);
    }else output.push(line);
  }
  for(const [key,value] of Object.entries(values))if(!seen.has(key))output.push(`${key}=${JSON.stringify(String(value))}`);
  fs.writeFileSync(envPath,output.join('\n').replace(/\n*$/,'\n'),{mode:0o600});
  try{fs.chmodSync(envPath,0o600);}catch{}
}

function secureRandom(bytes){return crypto.randomBytes(bytes).toString('base64url');}
function validName(name,label){if(!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name||''))throw Error(`${label} must start with a letter and contain only letters, digits or underscores (max 63).`);return name;}
function validPort(value){const p=Number(value);if(!Number.isInteger(p)||p<1||p>65535)throw Error('Port must be an integer from 1 to 65535.');return p;}
function nodeOk(){return Number(process.versions.node.split('.')[0])>=20;}

function runNpm(args,{cwd=root,env=process.env,quiet=false}={}){
  const cli=process.env.npm_execpath;
  const command=cli&&fs.existsSync(cli)?process.execPath:process.platform==='win32'?'npm.cmd':'npm';
  const commandArgs=command===process.execPath?[cli,...args]:args;
  const result=spawnSync(command,commandArgs,{cwd,stdio:quiet?'pipe':'inherit',encoding:'utf8',shell:command==='npm.cmd',env});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`npm ${args.join(' ')} failed (exit ${result.status}).${quiet?'\n'+(result.stderr||result.stdout||'').trim():''}`);
  return result.stdout;
}

function ensureDependencies(dir,{run=runNpm}={}){
  const manifest=path.join(dir,'package.json'),lock=path.join(dir,'package-lock.json'),stamp=path.join(dir,'node_modules','.v3-install-state');
  const packageJson=JSON.parse(fs.readFileSync(manifest,'utf8'));
  if(!Object.keys({...packageJson.dependencies,...packageJson.devDependencies}).length)return {installed:false,empty:true};
  const installedLock=path.join(dir,'node_modules','.package-lock.json');
  const fingerprint=()=>crypto.createHash('sha256').update(fs.readFileSync(manifest)).update(fs.existsSync(lock)?fs.readFileSync(lock):'NO_LOCK').update(fs.existsSync(installedLock)?fs.readFileSync(installedLock):'NO_INSTALLED_LOCK').update(`${process.versions.node.split('.')[0]}:${process.platform}:${process.arch}`).digest('hex');
  let ready=fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8')===fingerprint();
  if(ready)for(const name of Object.keys({...packageJson.dependencies,...packageJson.devDependencies})){
    try{
      const location=path.join(dir,'node_modules',name),info=JSON.parse(fs.readFileSync(path.join(location,'package.json'),'utf8'));
      if(info.main||info.exports)require.resolve(name,{paths:[dir]});
      for(const [bin,file] of Object.entries(typeof info.bin==='string'?{[name.split('/').at(-1)]:info.bin}:info.bin||{})){
        if(!fs.existsSync(path.join(location,file))||!fs.existsSync(path.join(dir,'node_modules','.bin',bin+(process.platform==='win32'?'.cmd':''))))ready=false;
      }
    }catch{ready=false;}
  }
  if(ready){try{run(['ls','--all','--json'],{cwd:dir,quiet:true});}catch{ready=false;}}
  if(ready)return {installed:false};
  run([fs.existsSync(lock)?'ci':'install','--include=dev','--no-audit','--no-fund'],{cwd:dir,quiet:true,env:{...process.env,NODE_ENV:'development'}});
  // Do not record a successful installation if the dependency tree is broken.
  run(['ls','--all','--json'],{cwd:dir,quiet:true});
  fs.writeFileSync(stamp,fingerprint());return {installed:true};
}

function mysql(){const modulePath=path.join(backend,'node_modules','mysql2','promise');return require(modulePath);}
function mysqlError(error){
  if(['ECONNREFUSED','ENOTFOUND','EHOSTUNREACH','ETIMEDOUT'].includes(error.code))return 'MySQL 8+ is required and must be running. Check host, port and service status.';
  if(error.code==='ER_ACCESS_DENIED_ERROR')return 'MySQL rejected the supplied username/password or account host.';
  if(error.code==='ER_BAD_DB_ERROR')return 'The application database does not exist yet.';
  return error.code?`MySQL error ${error.code}.`:'MySQL connection failed.';
}

module.exports={root,backend,frontend,envPath,examplePath,readEnv,upsertEnv,secureRandom,validName,validPort,nodeOk,runNpm,ensureDependencies,mysql,mysqlError};
