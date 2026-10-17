// MAX over the original predicate, followed by a PK read: a filesort must not
// carry large JSON evidence (including JSON used only by a WHERE predicate).
async function latestRecord(model, where, options = {}) {
  const id = await model.max('id', { where, ...(options.transaction ? { transaction: options.transaction } : {}) });
  return id == null ? null : model.findByPk(id, options);
}
module.exports = latestRecord;
