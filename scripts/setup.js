const fs=require('fs');
const crypto=require('crypto');
const readline=require('readline/promises');
const h=require('./setup-helpers');

const nonInteractive=process.argv.includes('--non-interactive')||process.env.SETUP_NON_INTERACTIVE==='1'||process.env.npm_config_non_interactive==='true';
let step='initialization';
let prompt;

async function ask(label,defaultValue='',hidden=false){
  if(nonInteractive)throw Error(`Missing a non-interactive value for ${label}.`);
  if(!process.stdin.isTTY)throw Error(`Interactive input is required for ${label}. Run this command in PowerShell, CMD, or a terminal.`);
  if(!hidden){
    if(!prompt)prompt=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});
    const value=(await prompt.question(`${label}${defaultValue?` [${defaultValue}]`:''}: `)).trim();
    return value||defaultValue;
  }
  prompt?.close();prompt=null;
  process.stdout.write(`${label}: `);
  const wasRaw=process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve,reject)=>{
    let value='';
    const finish=(error)=>{
      process.stdin.removeListener('data',onData);
      process.stdin.setRawMode(Boolean(wasRaw));
      process.stdout.write('\n');
      if(error)reject(error);else resolve(value.trim());
    };
    const onData=chunk=>{
      for(const char of chunk.toString('utf8')){
        if(char==='\r'||char==='\n'){finish();return;}
        if(char==='\u0003'){finish(Error('Setup interrupted.'));return;}
        if(char==='\u007f'||char==='\b'){value=value.slice(0,-1);continue;}
        if(char>=' '&&char!=='\u007f')value+=char;
      }
    };
    process.stdin.on('data',onData);
  });
}

function section(number,title){step=title;}
function configured(value){return Boolean(value)&&!['change_me','base64_32_byte_key_here','replace_with_long_random_secret'].includes(value);}

async function appConnection(config){
  const connection=await h.mysql().createConnection({host:config.DB_HOST,port:h.validPort(config.DB_PORT),user:config.DB_USER,password:config.DB_PASSWORD,database:config.DB_NAME,connectTimeout:5000});
  try{await connection.query('SELECT 1');return connection;}catch(error){await connection.end();throw error;}
}

async function verifyStoredSecrets(config){
  const connection=await appConnection(config);
  try{
    const [tables]=await connection.query('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',[config.DB_NAME]);
    const actual=new Map(tables.map(row=>[String(row.TABLE_NAME).toLowerCase(),row.TABLE_NAME]));
    const key=Buffer.from(config.APP_MASTER_KEY,'base64');
    for(const [table,column,ivColumn,tagColumn] of [
      ['exchangecredentials','apiKeyCiphertext','apiKeyIv','apiKeyTag'],
      ['telegramconfigurations','tokenCiphertext','tokenIv','tokenTag']
    ]){
      if(!actual.has(table))continue;
      const sql=`SELECT ${[column,ivColumn,tagColumn].map(name=>h.mysql().escapeId(name)).join(', ')} FROM ${h.mysql().escapeId(actual.get(table))} WHERE ${h.mysql().escapeId(column)} IS NOT NULL LIMIT 1`;
      const [rows]=await connection.query(sql);
      if(!rows.length)continue;
      const row=rows[0];
      try{
        const decipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(row[ivColumn],'base64'));
        decipher.setAuthTag(Buffer.from(row[tagColumn],'base64'));
        decipher.update(row[column],'base64');decipher.final();
      }catch{throw Error('APP_MASTER_KEY cannot decrypt existing exchange or Telegram credentials. Restore the original key from backup before continuing.');}
    }
  }finally{await connection.end();}
}

async function prepareMySql(config){
  if(configured(config.DB_PASSWORD)&&config.DB_HOST&&config.DB_PORT&&config.DB_NAME&&config.DB_USER?.toLowerCase()!=='root'){
    try{const connection=await appConnection(config);await connection.end();console.log('Application database connection already works - OK');return config;}
    catch(error){if(['ECONNREFUSED','ENOTFOUND','EHOSTUNREACH','ETIMEDOUT'].includes(error.code))throw Error(h.mysqlError(error));console.log(`Existing application connection needs repair: ${h.mysqlError(error)}`);}
  }
  const host=nonInteractive?(process.env.DB_HOST||config.DB_HOST):await ask('MySQL host',config.DB_HOST||'localhost');
  const port=h.validPort(nonInteractive?(process.env.DB_PORT||config.DB_PORT):await ask('MySQL port',config.DB_PORT||'3306'));
  const database=h.validName(process.env.DB_NAME||config.DB_NAME||'trading_v3','Database name');
  const defaultUser=config.DB_USER?.toLowerCase()==='root'?'trading_v3_user':config.DB_USER||'trading_v3_user';
  let user=h.validName(process.env.SETUP_APP_DB_USER||defaultUser,'Application user');
  if(user.toLowerCase()==='root')throw Error('Use a dedicated application DB user; root is reserved for MySQL administration.');
  const local=['localhost','127.0.0.1','::1'].includes(host);
  const accountHost=local?host:nonInteractive?process.env.SETUP_APP_ACCOUNT_HOST:await ask('MySQL account host (as seen by MySQL)');
  if(!accountHost)throw Error('Set the MySQL account host for remote MySQL (SETUP_APP_ACCOUNT_HOST in non-interactive mode).');
  const next={...config,DB_HOST:host,DB_PORT:String(port),DB_NAME:database,DB_USER:user};

  const adminUser=nonInteractive?(process.env.SETUP_MYSQL_ADMIN_USER||'root'):await ask('MySQL administrator user','root');
  const adminPassword=nonInteractive?process.env.SETUP_MYSQL_ADMIN_PASSWORD:await ask('MySQL administrator password','',true);
  if(adminPassword===undefined)throw Error('SETUP_MYSQL_ADMIN_PASSWORD is required in non-interactive mode (an empty value is allowed for a local test server).');
  let admin;
  try{admin=await h.mysql().createConnection({host,port,user:adminUser,password:adminPassword,connectTimeout:5000});}
  catch(error){throw Error(h.mysqlError(error));}
  try{
    const [existingDb]=await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',[database]);
    if(existingDb.length)console.log('Database already exists - OK');
    else{await admin.query(`CREATE DATABASE ${h.mysql().escapeId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);console.log('Database created');}

    let accountExists=false;
    try{const [rows]=await admin.query('SELECT 1 FROM mysql.user WHERE User = ? AND Host = ? LIMIT 1',[user,accountHost]);accountExists=rows.length>0;}
    catch{console.log('MySQL account lookup unavailable; using CREATE USER IF NOT EXISTS.');}
    const currentAppPassword=config.DB_USER===user&&configured(config.DB_PASSWORD)?config.DB_PASSWORD:null;
    let password=currentAppPassword;
    if(!password){
      password=process.env.DB_PASSWORD;
      if(!password){password=h.secureRandom(36);console.log('Generated a secure application DB password.');}
    }
    await admin.query('CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?',[user,accountHost,password]);
    const [warnings]=await admin.query('SHOW WARNINGS');
    const alreadyExisted=accountExists||warnings.some(row=>/already exists/i.test(row.Message||''));
    if(!alreadyExisted&&!currentAppPassword)h.upsertEnv({DB_HOST:host,DB_PORT:String(port),DB_NAME:database,DB_USER:user,DB_PASSWORD:password});
    if(alreadyExisted){
      try{
        // Authenticate without selecting a database: missing grants can be
        // repaired below without mistaking them for a lost password.
        const connection=await h.mysql().createConnection({host,port,user,password,connectTimeout:5000});
        await connection.end();
      }catch(error){
        if(error.code!=='ER_ACCESS_DENIED_ERROR')throw Error(`Application account check failed: ${h.mysqlError(error)}`);
        // A deleted database can leave its account behind. Do not reset it:
        // it may be shared. Use a new dedicated account instead.
        user=`${user.slice(0,19)}_${crypto.randomBytes(6).toString('hex')}`;
        password=h.secureRandom(36);
        console.log('Previous technical MySQL account cannot be reused. Creating a new dedicated application account automatically.');
        await admin.query('CREATE USER ?@? IDENTIFIED BY ?',[user,accountHost,password]);
        next.DB_USER=user;
        h.upsertEnv({DB_HOST:host,DB_PORT:String(port),DB_NAME:database,DB_USER:user,DB_PASSWORD:password});
      }
    }
    await admin.query(`GRANT ALL PRIVILEGES ON ${h.mysql().escapeId(database)}.* TO ?@?`,[user,accountHost]);
    try{const connection=await appConnection({...next,DB_PASSWORD:password});await connection.end();}
    catch(error){throw Error(`Application DB connection failed: ${h.mysqlError(error)}`);}
    console.log('Application database connection - OK');
    return {...next,DB_PASSWORD:password};
  }catch(error){
    if(['ER_DBACCESS_DENIED_ERROR','ER_SPECIFIC_ACCESS_DENIED_ERROR','ER_ACCESS_DENIED_ERROR','ER_TABLEACCESS_DENIED_ERROR','ER_CANT_CREATE_USER_WITH_GRANT'].includes(error.code)){
      console.error('The MySQL administrator lacks CREATE DATABASE, CREATE USER, or GRANT privileges.');
      console.error('Manual fallback SQL (replace the password placeholder locally):');
      console.error(`CREATE DATABASE IF NOT EXISTS ${h.mysql().escapeId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
      console.error(`CREATE USER IF NOT EXISTS ${h.mysql().escape(user)}@${h.mysql().escape(accountHost)} IDENTIFIED BY '<APP_DB_PASSWORD>';`);
      console.error(`GRANT ALL PRIVILEGES ON ${h.mysql().escapeId(database)}.* TO ${h.mysql().escape(user)}@${h.mysql().escape(accountHost)};`);
    }
    if(error.code)throw Error(`MySQL provisioning failed (${error.code}). Check administrator privileges and account host.`);
    throw error;
  }finally{await admin.end();}
}

async function main(){
  console.log('Trading Bot V3 — Setup');
  section(1,'Node');
  if(!h.nodeOk())throw Error(`Node.js 20+ is required (found ${process.version}).`);
  if(!fs.existsSync(h.examplePath))throw Error('backend/.env.example is missing.');
  h.runNpm(['--version'],{quiet:true});
  console.log(`✓ Node ${process.version} / npm`);

  section(2,'Backend dependencies');
  const rootPackage=require('../package.json');
  if(Object.keys({...rootPackage.dependencies,...rootPackage.devDependencies}).length)h.ensureDependencies(h.root);
  const back=h.ensureDependencies(h.backend);console.log(`✓ Backend dependencies${back.installed?' (installed)':' (current)'}`);
  section(2,'Frontend dependencies');
  const front=h.ensureDependencies(h.frontend);console.log(`✓ Frontend dependencies${front.installed?' (installed)':' (current)'}`);

  section(3,'Environment');
  if(!fs.existsSync(h.envPath)){fs.copyFileSync(h.examplePath,h.envPath);console.log('Created backend/.env from example.');}
  const env=h.readEnv(),secrets={};
  if(!configured(env.APP_MASTER_KEY)){secrets.APP_MASTER_KEY=require('crypto').randomBytes(32).toString('base64');console.log('Generated APP_MASTER_KEY.');}
  else if(Buffer.from(env.APP_MASTER_KEY,'base64').length!==32)throw Error('Existing APP_MASTER_KEY is invalid. It was not replaced; restore the original 32-byte base64 key.');
  if(!configured(env.SESSION_SECRET)){secrets.SESSION_SECRET=h.secureRandom(48);console.log('Generated SESSION_SECRET.');}
  if(Object.keys(secrets).length)h.upsertEnv(secrets);
  console.log('✓ Environment');

  section(4,'MySQL');
  const databaseConfig=await prepareMySql(h.readEnv());
  h.upsertEnv({DB_HOST:databaseConfig.DB_HOST,DB_PORT:databaseConfig.DB_PORT,DB_NAME:databaseConfig.DB_NAME,DB_USER:databaseConfig.DB_USER,DB_PASSWORD:databaseConfig.DB_PASSWORD});
  for(const [key,value] of Object.entries(h.readEnv()))process.env[key]=String(value);
  await verifyStoredSecrets(h.readEnv());
  console.log('✓ MySQL');

  section(5,'Database');
  h.runNpm(['run','db:init'],{quiet:true});

  section(6,'Database owner');
  const db=require('../backend/src/models');
  try{
    await db.sequelize.authenticate();
    const existing=await db.User.findOne();
    if(existing)console.log('Application owner already exists - skipping.');
    else{
      const email=nonInteractive?process.env.SETUP_ADMIN_EMAIL:await ask('Application username/email','admin');
      const password=nonInteractive?process.env.SETUP_ADMIN_PASSWORD:await ask('Application password (12+ characters)','',true);
      const confirmation=nonInteractive?password:await ask('Confirm password','',true);
      if(password!==confirmation)throw Error('Administrator passwords do not match.');
      const {createAdmin}=require('../backend/src/utils/admin');
      await createAdmin(email,password);
      console.log('Administrator created.');
    }
  }finally{await db.sequelize.close();}
  console.log('✓ Database');

  section(7,'Frontend build');
  h.runNpm(['run','build'],{quiet:true,env:{...process.env,NODE_ENV:'production'}});
  console.log('✓ Frontend build');

  section(8,'Doctor');
  h.runNpm(['run','doctor'],{quiet:true});
  console.log('✓ Doctor');
  const port=h.readEnv().PORT||'3003';
  console.log(`\nSetup completado.\n\nPara iniciar:\nnpm start\n\nhttp://localhost:${port}`);
}

if(require.main===module)main().catch(error=>{console.error(`\n✗ ${step}\n${error.message}`);process.exitCode=1;}).finally(()=>prompt?.close());
module.exports={prepareMySql};
