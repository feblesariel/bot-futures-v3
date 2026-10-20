// Persistence only: no batching of financial transitions and no DB configuration changes.
const { isDeepStrictEqual } = require('node:util');
const { literal } = require('sequelize');
const metrics = {};
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function decimal(value) {
  const text = String(value), match = text.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return text;
  const whole = match[2].replace(/^0+(?=\d)/, ''), fraction = (match[3] || '').replace(/0+$/, '');
  return (whole === '0' && !fraction ? '' : match[1]) + whole + (fraction ? '.' + fraction : '');
}
function equal(a, b) { return isDeepStrictEqual(a, b); }
function changes(record, values) {
  const previous = record._previousDataValues || record;
  const attributes = record.constructor?.rawAttributes || {};
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => {
    if (value === undefined) return false;
    const old = previous[key], type = attributes[key]?.type?.key;
    if (type === 'DECIMAL' && old != null && value != null && decimal(old) === decimal(value)) return false;
    if (type === 'JSON') return old === value && record.changed?.(key) === true || !equal(copy(old), copy(value));
    return !equal(old, value);
  }));
}
function jsonDelta(before, after, prefix = '$', set = [], remove = []) {
  if (equal(before, after)) return { set, remove };
  if (plain(before) && plain(after)) {
    for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) remove.push(prefix + '.' + JSON.stringify(key));
    for (const [key, value] of Object.entries(after)) jsonDelta(before[key], value, prefix + '.' + JSON.stringify(key), set, remove);
  } else if (Array.isArray(before) && Array.isArray(after) && after.length >= before.length && before.every((value, i) => equal(value, after[i]))) {
    for (let i = before.length; i < after.length; i++) set.push([prefix + '[' + i + ']', after[i]]);
  } else set.push([prefix, after]);
  return { set, remove };
}
function jsonExpression(sequelize, column, before, after) {
  const delta = jsonDelta(before, after), escape = value => sequelize.escape(value);
  let sql = sequelize.getQueryInterface().queryGenerator.quoteIdentifier(column);
  if (delta.remove.length) sql = 'JSON_REMOVE(' + sql + ',' + delta.remove.map(escape).join(',') + ')';
  if (delta.set.length) sql = 'JSON_SET(' + sql + ',' + delta.set.map(([key, value]) => escape(key) + ',CAST(' + escape(JSON.stringify(value)) + ' AS JSON)').join(',') + ')';
  return literal(sql);
}
function install(model) {
  const original = model.prototype.update;
  model.prototype.update = async function(values, options = {}) {
    // Respect explicit fields and the caller's transaction/row lock. Never save
    // unrelated attributes made dirty by a presentation or price overlay.
    const requested = options.fields ? Object.fromEntries(Object.entries(values).filter(([key]) => options.fields.includes(key))) : values;
    const next = changes(this, requested), keys = Object.keys(next);
    const count = metrics[model.name] ||= { updates: 0, skipped: 0, suppliedBytes: 0, statementValueBytes: 0 };
    if (!keys.length) { count.skipped++; return this; }
    const update = { ...next }, restored = {};
    for (const key of keys) {
      if (model.rawAttributes[key]?.type?.key !== 'JSON') continue;
      const after = copy(next[key]), before = copy(this._previousDataValues[key]);
      // SQL NULL and root scalar replacements retain normal Sequelize semantics.
      if (plain(before) && plain(after) && !equal(before, after)) {
        update[key] = jsonExpression(model.sequelize, model.rawAttributes[key].field || key, before, after);
        restored[key] = after;
      } else update[key] = after;
    }
    count.suppliedBytes += Buffer.byteLength(JSON.stringify(next));
    count.statementValueBytes += Buffer.byteLength(JSON.stringify(update));
    try {
      const result = await original.call(this, update, { ...options, fields: keys });
      count.updates++;
      for (const [key, value] of Object.entries(restored)) {
        this.setDataValue(key, value); this._previousDataValues[key] = copy(value); this.changed(key, false);
      }
      return result;
    } catch (error) {
      // Keep a failed critical change dirty/retryable, never leave SQL literals
      // in an instance consumed by protection, accounting or reconciliation.
      for (const [key, value] of Object.entries(restored)) { this.setDataValue(key, value); this.changed(key, true); }
      throw error;
    }
  };
}
module.exports = { install, changes, jsonDelta, jsonExpression, metrics };
