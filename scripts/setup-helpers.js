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

function runNpm(args,{cwd=root,env=process.env}={}){
  const cli=process.env.npm_execpath;
  const command=cli&&fs.existsSync(cli)?process.execPath:process.platform==='win32'?'npm.cmd':'npm';
  const commandArgs=command===process.execPath?[cli,...args]:args;
  const result=spawnSync(command,commandArgs,{cwd,stdio:'inherit',shell:command==='npm.cmd',env});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`npm ${args.join(' ')} failed (exit ${result.status}).`);
}

function ensureDependencies(dir){
  const packageJson=require(path.join(dir,'package.json'));
  const needed=Object.keys({...packageJson.dependencies,...packageJson.devDependencies});
  const missing=needed.filter(name=>{const file=path.join(dir,'node_modules',name,'package.json');if(!fs.existsSync(file))return true;const wanted=packageJson.dependencies?.[name]||packageJson.devDependencies?.[name];return /^\d+\.\d+\.\d+$/.test(wanted)&&JSON.parse(fs.readFileSync(file,'utf8')).version!==wanted;});
  if(missing.length===0){console.log(`${path.basename(dir)} dependencies already present - OK`);return;}
  console.log(`Installing ${path.basename(dir)} dependencies...`);
  runNpm([fs.existsSync(path.join(dir,'package-lock.json'))?'ci':'install'],{cwd:dir});
}

function mysql(){const modulePath=path.join(backend,'node_modules','mysql2','promise');return require(modulePath);}
function mysqlError(error){
  if(['ECONNREFUSED','ENOTFOUND','EHOSTUNREACH','ETIMEDOUT'].includes(error.code))return 'MySQL 8+ is required and must be running. Check host, port and service status.';
  if(error.code==='ER_ACCESS_DENIED_ERROR')return 'MySQL rejected the supplied username/password or account host.';
  if(error.code==='ER_BAD_DB_ERROR')return 'The application database does not exist yet.';
  return error.code?`MySQL error ${error.code}.`:'MySQL connection failed.';
}

module.exports={root,backend,frontend,envPath,examplePath,readEnv,upsertEnv,secureRandom,validName,validPort,nodeOk,runNpm,ensureDependencies,mysql,mysqlError};
