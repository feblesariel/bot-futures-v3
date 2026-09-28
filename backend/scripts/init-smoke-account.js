const db = require('../src/models');
const { initializePaper } = require('../src/services/accounting');
(async () => {
  if (!String(db.sequelize.config.database).startsWith('v3_finance_smoke_')) throw Error('Disposable database required');
  const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
  if (process.env.SMOKE_PRISTINE === '1') {
    await db.User.create({ email: process.env.SMOKE_ADMIN_EMAIL, passwordHash: await require('bcryptjs').hash(process.env.SMOKE_ADMIN_PASSWORD, 10) });
    return;
  }
  await db.sequelize.transaction(t => initializePaper(bot, 5000, t));
  await bot.update({ onboardingCompleted: true });
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => db.sequelize.close());
