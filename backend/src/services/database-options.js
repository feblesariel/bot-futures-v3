// Per-client bounds only; no MySQL server/global configuration changes.
module.exports = {
  pool: { max: 8, min: 0, acquire: 20000, idle: 10000 },
  dialectOptions: { connectTimeout: 5000, enableKeepAlive: true, keepAliveInitialDelay: 1000, maxPreparedStatements: 256 },
};
