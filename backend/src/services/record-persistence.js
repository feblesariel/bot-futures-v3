// Persistence only: no batching of financial transitions and no DB configuration changes.
const { isDeepStrictEqual } = require('node:util');
const { QueryTypes } = require('sequelize');
const installed = new WeakSet(), interfaces = new WeakSet();
const PATCH_SLOTS = 16;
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
// A bounded family of templates: one scalar template and two per JSON column.
// Neither field subsets, JSON paths, array indices nor values enter SQL text.
// Padded slots repeat an actual operation (idempotent); no sentinel JSON keys.
function statements(instance, table, values, identifier, options = {}) {
  const model = instance.constructor, generator = model.sequelize.getQueryInterface().queryGenerator;
  const quote = name => generator.quoteIdentifier(name), target = generator.quoteTable(table);
  const attributes = Object.entries(model.rawAttributes).filter(([, a]) => a.type.key !== 'VIRTUAL');
  const byField = Object.fromEntries(attributes.map(([key, a]) => [a.field || key, { key, attribute: a }]));
  for (const key of Object.keys(values)) if (!byField[key]) throw Error('Unknown persistence field: ' + key);
  const result = [];
  const statement = (work, patch) => {
    const bind = [], param = generator.bindParam(bind);
    const join = patch === undefined ? '' : ` JOIN (SELECT CAST(${param(JSON.stringify(patch))} AS JSON) AS ${quote('document')}) AS ${quote('_persistence_patch')} ON TRUE`;
    const assignments = work(param);
    const where = generator.whereQuery(identifier, { ...options, bindParam: param });
    result.push({ query: `UPDATE ${target}${join} SET ${assignments} ${where}`.trim(), bind });
  };
  const scalars = attributes.filter(([, a]) => a.type.key !== 'JSON' && !a.primaryKey);
  if (scalars.some(([key, a]) => Object.hasOwn(values, a.field || key))) statement(param => scalars.map(([key, a]) => {
    const field = a.field || key, changed = Object.hasOwn(values, field);
    return `${quote(field)}=IF(${param(changed)},${generator.format(changed ? values[field] : null, a, { context: 'UPDATE' }, param)},${quote(field)})`;
  }).join(','));
  for (const [key, a] of attributes) {
    const field = a.field || key;
    if (a.primaryKey && Object.hasOwn(values, field)) throw Error('Primary key updates are not supported');
    if (a.type.key !== 'JSON' || !Object.hasOwn(values, field)) continue;
    const before = copy(instance._previousDataValues[key]), after = copy(values[field]);
    // An explicitly dirty in-place object has no reliable previous snapshot.
    const delta = plain(before) && plain(after) && !equal(before, after) ? jsonDelta(before, after) : null;
    if (!delta) {
      statement(param => `${quote(field)}=CAST(${param(after === null ? null : JSON.stringify(after))} AS JSON)`);
      continue;
    }
    for (let offset = 0; offset < Math.max(delta.set.length, delta.remove.length); offset += PATCH_SLOTS) {
      const sets = delta.set.slice(offset, offset + PATCH_SLOTS), removes = delta.remove.slice(offset, offset + PATCH_SLOTS);
      statement(() => {
        // Bind the patch once. The derived one-row input avoids transmitting a
        // large appended object again for every padded SQL argument.
        const document = `${quote('_persistence_patch')}.${quote('document')}`;
        const extract = path => `JSON_EXTRACT(${document},'${path}')`;
        const pathAt = (kind, index) => `COALESCE(JSON_UNQUOTE(${extract(`$.${kind}[${index}]${kind === 'set' ? '[0]' : ''}`)}),JSON_UNQUOTE(${extract(`$.${kind}[0]${kind === 'set' ? '[0]' : ''}`)}),'$.__unused')`;
        const removeEnabled = `JSON_LENGTH(${document},'$.remove')>0`;
        const removePaths = Array.from({ length: PATCH_SLOTS }, (_, i) => pathAt('remove', i));
        const base = `IF(${removeEnabled},JSON_REMOVE(${quote(field)},${removePaths.join(',')}),${quote(field)})`;
        const setEnabled = `JSON_LENGTH(${document},'$.set')>0`;
        const pairs = Array.from({ length: PATCH_SLOTS }, (_, i) => {
          return `${pathAt('set', i)},COALESCE(${extract(`$.set[${i}][1]`)},${extract('$.set[0][1]')})`;
        });
        return `${quote(field)}=IF(${setEnabled},JSON_SET(${base},${pairs.join(',')}),${base})`;
      }, { set: sets, remove: removes });
    }
  }
  return result;
}
function installInterface(sequelize) {
  const qi = sequelize.getQueryInterface();
  if (interfaces.has(qi)) return;
  interfaces.add(qi);
  const original = qi.update;
  qi.update = async function(instance, table, values, identifier, options = {}) {
    if (!installed.has(instance?.constructor)) return original.call(this, instance, table, values, identifier, options);
    sequelize.persistenceHealth?.assertWrite(options);
    const queries = statements(instance, table, values, identifier, options);
    const run = async transaction => {
      let affected = 0;
      for (const query of queries) {
        const metric = metrics[instance.constructor.name];
        if (metric) metric.statementValueBytes += Buffer.byteLength(JSON.stringify(query.bind));
        const [, rows] = await sequelize.query(query, { ...options, bind: undefined, replacements: undefined,
          type: QueryTypes.UPDATE, instance, transaction });
        affected = Math.max(affected, rows);
      }
      return [instance, affected];
    };
    // Field templates remain one atomic financial transition. Reuse caller locks;
    // without an owner, commit every template before acknowledging the update.
    try { return await (options.transaction ? run(options.transaction) : sequelize.transaction(run)); }
    catch (error) {
      sequelize.persistenceHealth?.failure(error, { entity: instance.constructor.name, positionId: instance.constructor.name === 'Position' ? instance.id : null });
      throw error;
    }
  };
}
function install(model) {
  if (installed.has(model)) return;
  installed.add(model);
  installInterface(model.sequelize);
  const original = model.prototype.update;
  model.prototype.update = async function(values, options = {}) {
    // Respect explicit fields and the caller's transaction/row lock. Never save
    // unrelated attributes made dirty by a presentation or price overlay.
    const requested = options.fields ? Object.fromEntries(Object.entries(values).filter(([key]) => options.fields.includes(key))) : values;
    const next = changes(this, requested), keys = Object.keys(next);
    const count = metrics[model.name] ||= { updates: 0, skipped: 0, suppliedBytes: 0, statementValueBytes: 0 };
    if (!keys.length) { count.skipped++; return this; }
    count.suppliedBytes += Buffer.byteLength(JSON.stringify(next));
    const update = Object.fromEntries(Object.entries(next).map(([key, value]) =>
      [key, model.rawAttributes[key]?.type?.key === 'JSON' ? copy(value) : value]));
    try {
      const result = await original.call(this, update, { ...options, fields: keys });
      count.updates++;
      return result;
    } catch (error) {
      // Keep a failed critical change dirty/retryable, never leave SQL literals
      // in an instance consumed by protection, accounting or reconciliation.
      for (const key of keys) this.changed(key, true);
      throw error;
    }
  };
}
module.exports = { install, changes, jsonDelta, statements, metrics, PATCH_SLOTS };
