const db = require("../src/models");
const { DataTypes } = require("sequelize");
const { defaults, mergePolicy } = require("../src/services/policy");
(async () => {
  await db.sequelize.authenticate();
  const qi = db.sequelize.getQueryInterface();
  const tables = new Set(
    (await qi.showAllTables()).map((x) => String(x).toLowerCase()),
  );
  for (const model of Object.values(db).filter(
    (x) => typeof x?.getTableName === "function",
  )) {
    const table = model.getTableName();
    if (!tables.has(String(table).toLowerCase())) {
      await qi.createTable(table, model.getAttributes());
      continue;
    }
    const columns = await qi.describeTable(table);
    for (const [name, attribute] of Object.entries(model.getAttributes())) {
      if (columns[name]) continue;
      await qi.addColumn(table, name, attribute);
      console.log(`Added missing ${table}.${name}`);
    }
    if (
      table !== "Configurations" &&
      columns.policy &&
      !model.getAttributes().policy &&
      columns.policy.allowNull === false
    ) {
      await qi.changeColumn(table, "policy", {
        type: DataTypes.JSON,
        allowNull: true,
      });
      console.log(
        `Made legacy ${table}.policy nullable without deleting its data`,
      );
    }
  }
  const candleIndexes = await qi.showIndex(db.CandleCache.getTableName());
  if (
    !candleIndexes.some((index) => index.name === "candle_symbol_interval_time")
  )
    await qi.addIndex(
      db.CandleCache.getTableName(),
      ["symbol", "interval", "openTime"],
      { name: "candle_symbol_interval_time", unique: true },
    );
  for (const [model, fields, name, unique = false] of [
    [db.Opportunity, ["status", "createdAt"], "opportunity_status_created"],
    [db.Opportunity, ["status", "validUntil"], "opportunity_status_expiry"],
    [db.Decision, ["status", "createdAt"], "decision_status_created"],
    [db.Decision, ["createdAt", "opportunityId"], "decision_time_opportunity"],
    [db.Position, ["mode", "status", "symbol"], "position_mode_status_symbol"],
    [db.Position, ["mode", "status", "closedAt"], "position_mode_status_closed"],
    [db.MarketSnapshot, ["cycleId", "symbol"], "market_cycle_symbol"],
    [db.MarketSnapshot, ["createdAt"], "market_created"],
    [db.Event, ["createdAt"], "event_created"],
    [db.Fill, ["positionId", "executedAt"], "fill_position_time"],
    [
      db.Fill,
      ["mode", "symbol", "exchangeTradeId", "positionId"],
      "fill_live_trade_identity",
      true,
    ],
  ]) {
    const indexes = await qi.showIndex(model.getTableName());
    if (!indexes.some((index) => index.name === name))
      await qi.addIndex(model.getTableName(), fields, { name, unique });
  }
  const had008 = Boolean(
    await db.SchemaMigration.findByPk("008-v3-operational-indexes"),
  );
  const had009 = Boolean(
    await db.SchemaMigration.findByPk("009-v3-settlement-onboarding"),
  );
  await db.SchemaMigration.findOrCreate({
    where: { name: "001-v3-autonomous" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "002-v3-json-columns" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "003-v3-legacy-json-repair" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "004-v3-capital-base" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "005-v3-policy-cooldown" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "006-v3-completeness-hardening" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "007-v3-opportunity-market-context" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "008-v3-operational-indexes" },
  });
  await db.SchemaMigration.findOrCreate({
    where: { name: "009-v3-settlement-onboarding" },
  });
  const [bot, botCreated] = await db.Configuration.findOrCreate({
    where: { singletonKey: 1 },
    defaults: {
      mode: "PAPER",
      state: "STOPPED",
      settlementAsset: "USDT",
      onboardingCompleted: false,
      paperBalance: 0,
      policy: defaults,
    },
  });
  if (!(await db.SchemaMigration.findByPk('015-v3-simple-reinvestment')) && bot.state !== 'STOPPED')
    throw Error('Detenga el motor antes de aplicar la simplificación de reinversión.');
  const policy = mergePolicy(
    bot.policy?.allocatedCapital != null ? bot.policy : defaults,
  );
  const champion = bot.champion?.version
    ? {
        scoringWeights: {},
        strategyPolicies: policy.strategyPolicies,
        ...bot.champion,
      }
    : {
        version: "v3.2",
        minScore: policy.minScore,
        scoringWeights: {},
        strategyPolicies: policy.strategyPolicies,
      };
  if (
    JSON.stringify(policy) !== JSON.stringify(bot.policy) ||
    !bot.champion?.strategyPolicies
  )
    await bot.update({ policy, champion });
  if (!botCreated && had008 && !had009 && !bot.onboardingCompleted)
    await bot.update({ onboardingCompleted: true });
  if (!(await db.SchemaMigration.findByPk('010-v3-financial-accounting'))) {
    const { hasPaperActivity, initializePaper } = require('../src/services/accounting');
    const activity = await hasPaperActivity();
    if (!activity && bot.onboardingCompleted && bot.paperInitialEquity == null) {
      await db.sequelize.transaction(async transaction => initializePaper(bot, Number(policy.allocatedCapital), transaction));
      console.log('Initialized unused PAPER account from onboarding capital.');
    } else if (activity && bot.paperInitialEquity == null) {
      const positions = await db.Position.findAll({ where: { mode: 'PAPER', managedByBot: true } });
      const attributedNet = positions.reduce((sum, p) => sum + Number(p.netPnl || 0), 0);
      await bot.update({ paperInitialEquity: Number(bot.paperBalance) - attributedNet });
      console.log('Preserved active PAPER balance/history; reconstructed initial equity from attributed net PnL.');
    } else if (!activity && !bot.onboardingCompleted) {
      await bot.update({ paperBalance: 0 });
    }
    await db.SchemaMigration.create({ name: '010-v3-financial-accounting' });
  }
  if (!(await db.SchemaMigration.findByPk('011-v3-paper-default-zero'))) {
    // Metadata-only: remove the legacy SQL default without changing balances.
    await db.sequelize.query('ALTER TABLE `Configurations` ALTER COLUMN `paperBalance` SET DEFAULT 0');
    await db.SchemaMigration.create({ name: '011-v3-paper-default-zero' });
  }
  // Historical rows predate the explicit field. The runtime universe never
  // trusts the suffix; this one-time migration only labels already persisted
  // Binance contract names for reporting.
  if (!had009) for (const model of [
    db.Position,
    db.Opportunity,
    db.Decision,
    db.MarketSnapshot,
    db.BacktestRun,
  ])
    await model.update(
      { settlementAsset: "USDC" },
      { where: { symbol: { [require("sequelize").Op.like]: "%USDC" } } },
    );
  if (!(await db.SchemaMigration.findByPk('012-v3-environment-context'))) {
    // Existing installations ran PAPER by default. Recover proven ownership
    // from linked positions/proposals; unlinked old scanner data remains PAPER.
    await db.sequelize.query("UPDATE Decisions d JOIN Positions p ON d.positionId=p.id SET d.mode=p.mode");
    await db.sequelize.query("UPDATE Opportunities o JOIN Positions p ON o.positionId=p.id SET o.mode=p.mode");
    await db.sequelize.query("UPDATE Decisions d JOIN Opportunities o ON d.opportunityId=o.id SET d.mode=o.mode");
    await db.sequelize.query("UPDATE Events SET mode=JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.mode')) WHERE JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.mode')) IN ('PAPER','LIVE')");
    await bot.update({ environmentPolicies: { ...(bot.environmentPolicies || {}), [bot.mode]: { policy: mergePolicy(bot.policy), settlementAsset: bot.settlementAsset, champion: bot.champion, challenger: bot.challenger } } });
    await db.SchemaMigration.create({ name: '012-v3-environment-context' });
  }
  for (const model of [db.Decision, db.Opportunity, db.MarketSnapshot]) {
    const indexes = await qi.showIndex(model.getTableName()), name = model.getTableName().toLowerCase() + '_environment_time';
    if (!indexes.some(index => index.name === name)) await qi.addIndex(model.getTableName(), ['mode', 'settlementAsset', 'createdAt'], { name });
  }
  if (!(await db.SchemaMigration.findByPk('013-v3-paper-capital-budget'))) {
    const {paperCapitalPolicy}=require('../src/services/environment');
    await db.sequelize.transaction(async transaction=>{
      await bot.reload({transaction,lock:transaction.LOCK.UPDATE});
      const initial=Number(bot.paperInitialEquity),previous=Number(bot.policy.allocatedCapital);
      const policies={...(bot.environmentPolicies||{})};
      if(initial>0) {
        if(bot.mode==='PAPER' && bot.state!=='STOPPED') throw Error('Detenga el motor PAPER antes de aplicar la migración de su presupuesto.');
        policies.PAPER={...(policies.PAPER||{}),policy:paperCapitalPolicy(bot,bot.mode==='PAPER'?bot.policy:policies.PAPER?.policy||{}),settlementAsset:policies.PAPER?.settlementAsset||bot.settlementAsset};
        const changes={environmentPolicies:policies,revision:bot.revision+1};
        if(bot.mode==='PAPER')changes.policy=paperCapitalPolicy(bot,bot.policy);
        await bot.update(changes,{transaction});
        if(bot.mode==='PAPER' && previous!==initial)await db.Event.create({mode:'PAPER',type:'CAPITAL_ALLOCATION_CHANGE',level:'INFO',message:'Presupuesto PAPER alineado con su capital inicial. Saldo, historial y rendimiento conservados.',metadata:{previousAllocation:previous,allocatedCapital:initial,changesPerformance:false,reason:'PAPER_CAPITAL_CONSOLIDATION'}},{transaction});
      }
      await db.SchemaMigration.create({name:'013-v3-paper-capital-budget'},{transaction});
    });
  }
  if (!(await db.SchemaMigration.findByPk('014-v3-reinvestment-history'))) {
    // FinancialAccount.manualReinvestedProfit was added by the idempotent
    // additive column loop. EXPLAIN validates the existing history index;
    // no speculative indexes or destructive data conversions are necessary.
    await db.SchemaMigration.create({ name: '014-v3-reinvestment-history' });
  }
  if (!(await db.SchemaMigration.findByPk('015-v3-simple-reinvestment'))) {
    await db.sequelize.transaction(async transaction => {
      await bot.reload({ transaction, lock: transaction.LOCK.UPDATE });
      if (bot.state !== 'STOPPED') throw Error('Detenga el motor antes de aplicar la simplificación de reinversión.');
      const { simplifyReinvestmentPolicy, reinvestmentMode } = require('../src/services/reinvestment');
      const policies = { ...(bot.environmentPolicies || {}) };
      const conversions = [];
      const normalize = (previous, environment, source) => {
        const next = simplifyReinvestmentPolicy(previous);
        if (reinvestmentMode(previous) === 'MANUAL') conversions.push({ environment, source, previousMode: 'MANUAL', newMode: 'OFF' });
        return next;
      };
      const nextPolicy = normalize(bot.policy, bot.mode, 'active');
      for (const [environment, saved] of Object.entries(policies)) {
        if (saved?.policy) policies[environment] = { ...saved, policy: normalize(saved.policy, environment, 'saved') };
      }
      await bot.update({ policy: nextPolicy, environmentPolicies: policies, revision: bot.revision + 1 }, { transaction });
      if (conversions.length) await db.Event.create({ mode: bot.mode, type: 'REINVESTMENT_SIMPLIFIED', level: 'INFO', message: 'Reinversión manual retirada: configuraciones migradas a OFF. Historial y patrimonio conservados.', metadata: { conversions, changesPerformance: false, preservesManualLedger: true } }, { transaction });
      await db.SchemaMigration.create({ name: '015-v3-simple-reinvestment' }, { transaction });
    });
  }
  await require('../src/services/fx/migration').migrate(db);
  console.log("V3 migrations 001-016 applied; existing financial data preserved.");
})()
  .catch((error) => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
