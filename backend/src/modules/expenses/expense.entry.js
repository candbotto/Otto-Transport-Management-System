'use strict';

const { AppError, ValidationError } = require('../../utils/errors');
const { collapse, toNum, anyDate } = require('./expense.common');

/**
 * Checks one hand-entered record (Add entry / Edit) against a field list.
 *
 * Field types:
 *   date    – yyyy-mm-dd (or dd/mm/yyyy); never in the future
 *   number  – with min / max
 *   text    – trimmed, max length, optional upper case
 *   enum    – one of `options`
 *   ref     – an ID in a master (`entity`); `snapshot` copies master columns, e.g. { Vehicle_No: 'Vehicle_No' }.
 *             List a typed-name field BEFORE its ref, so a picked master record wins over the typed name.
 *
 * Returns { data } (only the fields sent, plus snapshots) and { merged } (current record + data).
 */
async function buildEntry(input, fields, { db, today, creating, current }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('An entry object is required');
  const errors = {};
  Object.keys(input).filter((k) => !fields[k]).forEach((k) => { errors[k] = 'is not allowed'; });
  const data = {};
  for (const [k, f] of Object.entries(fields)) {
    const sent = input[k] !== undefined;
    const raw = sent ? input[k] : undefined;
    const blank = !sent || raw === null || collapse(raw) === '';
    if (blank) {
      if (creating && f.required) { errors[k] = f.requiredMessage || 'is required'; continue; }
      if (sent) {
        if (!creating && f.required) { errors[k] = f.requiredMessage || 'is required'; continue; }
        data[k] = '';
        for (const col of Object.keys(f.snapshot || {})) if (input[col] === undefined) data[col] = '';
      }
      continue;
    }
    if (f.type === 'date') {
      const d = anyDate(raw);
      if (!d) errors[k] = 'must be a valid date';
      else if (d > today) errors[k] = 'cannot be in the future';
      else if (d < '2015-01-01') errors[k] = 'is too old';
      else data[k] = d;
    } else if (f.type === 'number') {
      const n = toNum(raw);
      if (n === null) errors[k] = 'must be a number';
      else if (f.min !== undefined && (f.minExclusive ? n <= f.min : n < f.min)) errors[k] = f.minExclusive ? `must be more than ${f.min}` : `must be at least ${f.min}`;
      else if (f.max !== undefined && n > f.max) errors[k] = `must be at most ${f.max}`;
      else data[k] = n;
    } else if (f.type === 'enum') {
      const s = collapse(raw);
      const hit = f.options.find((o) => o.toUpperCase() === s.toUpperCase());
      if (!hit) errors[k] = `must be one of: ${f.options.join(', ')}`;
      else data[k] = hit;
    } else if (f.type === 'ref') {
      const id = collapse(raw).toUpperCase();
      const rec = await db.repo(f.entity).findById(id);
      if (!rec) errors[k] = 'does not match an existing record';
      else {
        data[k] = id;
        for (const [col, from] of Object.entries(f.snapshot || {})) data[col] = rec[from] ?? '';
      }
    } else {
      let s = collapse(raw);
      if (f.upper) s = s.toUpperCase();
      if (s.length > (f.max || 200)) errors[k] = `must be at most ${f.max || 200} characters`;
      else data[k] = s;
    }
  }
  if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
  return { data, merged: { ...(current || {}), ...data } };
}

class DuplicateEntryError extends AppError {
  constructor(message, id) {
    super(message, { status: 409, code: 'DUPLICATE_ENTRY', details: { other: { id } } });
  }
}

const fieldError = (field, message) => new ValidationError('Please check the highlighted fields', { fields: { [field]: message } });

module.exports = { buildEntry, DuplicateEntryError, fieldError };
