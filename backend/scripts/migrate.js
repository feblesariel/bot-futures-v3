const db = require("../src/models");
(async () => {
  await db.sequelize.authenticate();
  console.log(
    JSON.stringify(await require("../src/services/schema").initialize(db)),
  );
})()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
