const db = require('../src/models');
const Binance = require('../src/services/binance');
const Secrets = require('../src/services/secrets');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const client = new Binance(new Secrets(), { add: async () => {} });
  // Independent runtime guard: even an accidental call cannot send a write.
  for (const method of ['submit', 'cancel', 'configure', 'assertTrading']) client[method] = async () => { throw Error('READ_ONLY_DIAGNOSTIC_WRITE_BLOCKED'); };
  if (!await db.ExchangeCredential.count()) { console.log(JSON.stringify({ status: 'BLOCKED_EXTERNAL', reason: 'No hay credenciales Binance en esta instalación.', ordersSent: 0 })); return; }
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  const result = await client.privateDiagnostic(bot.settlementAsset);
  const samples = await Promise.all(result.symbols.slice(0, 3).map(async symbol => ({ symbol, fillsRead: (await client.trades(symbol, { limit: 20 })).length })));
  const report = { generatedAt: new Date().toISOString(), status: 'PASS', credentials: 'Credenciales válidas', ...result, existingFills: samples, ordersSent: 0, leverageChanges: 0, marginChanges: 0, cancellations: 0 };
  const dir = path.resolve(__dirname, '../../reports'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'live-readonly-validation.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(JSON.stringify({ status: 'PRIVATE_VALIDATION_FAILED', code: error.code || 'ERROR', message: error.message, ordersSent: 0 })); process.exitCode = 1; }).finally(() => db.sequelize.close());
