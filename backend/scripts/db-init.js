const mysql = require('mysql2/promise');
const cfg = require('../src/config');
const db = require('../src/models');
async function main() {
  const connection = await mysql.createConnection({host:cfg.db.host,port:cfg.db.port,user:cfg.db.username,password:cfg.db.password});
  try {
    if (!/^[a-zA-Z0-9_]+$/.test(cfg.db.database)) throw Error('Invalid database name');
    await connection.query('CREATE DATABASE IF NOT EXISTS ' + mysql.escapeId(cfg.db.database) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  } finally { await connection.end(); }
  try { console.log(JSON.stringify(await require('../src/services/schema').initialize(db))); }
  finally { await db.sequelize.close(); }
}
main().catch(error=>{console.error('DB init failed:',error.code||error.message);process.exitCode=1;});
