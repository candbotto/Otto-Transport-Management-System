'use strict';

const { ValidationError } = require('./errors');

/**
 * Small request validator. Rejects unknown fields, trims strings, checks
 * required/type/length/enum/pattern, and returns a clean object.
 *
 *   validate(req.body, {
 *     Username: { type: 'string', required: true, max: 50, pattern: /^[a-z0-9._-]+$/i },
 *     expectedVersion: { type: 'integer', required: true, min: 1 },
 *   })
 */
function validate(input, schema) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('Request body must be a JSON object');
  }
  const errors = {};
  const out = {};
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) errors[key] = 'is not allowed';
  }
  for (const [key, rule] of Object.entries(schema)) {
    let v = input[key];
    if (typeof v === 'string' && rule.trim !== false) v = v.trim();
    const empty = v === undefined || v === null || v === '';
    if (empty) {
      if (rule.required) errors[key] = 'is required';
      else if (v === '' && rule.allowEmpty) out[key] = '';
      continue;
    }
    if (rule.type === 'string') {
      if (typeof v !== 'string') { errors[key] = 'must be text'; continue; }
      if (rule.min && v.length < rule.min) { errors[key] = `must be at least ${rule.min} characters`; continue; }
      if (rule.max && v.length > rule.max) { errors[key] = `must be at most ${rule.max} characters`; continue; }
      if (rule.pattern && !rule.pattern.test(v)) { errors[key] = rule.patternMessage || 'has an invalid format'; continue; }
    } else if (rule.type === 'integer') {
      const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
      if (!Number.isInteger(n)) { errors[key] = 'must be a whole number'; continue; }
      if (rule.min !== undefined && n < rule.min) { errors[key] = `must be at least ${rule.min}`; continue; }
      if (rule.max !== undefined && n > rule.max) { errors[key] = `must be at most ${rule.max}`; continue; }
      v = n;
    } else if (rule.type === 'boolean') {
      if (typeof v !== 'boolean') { errors[key] = 'must be true or false'; continue; }
    }
    if (rule.enum && !rule.enum.includes(v)) { errors[key] = `must be one of: ${rule.enum.join(', ')}`; continue; }
    out[key] = rule.transform ? rule.transform(v) : v;
  }
  if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
  return out;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

module.exports = { validate, EMAIL };
