const db=require('../src/models');
(async()=>{await db.sequelize.authenticate();console.log(JSON.stringify(await require('../src/services/fx/migration').migrate(db,{dryRun:process.argv.includes('--dry-run')}),null,2));})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>db.sequelize.close());
