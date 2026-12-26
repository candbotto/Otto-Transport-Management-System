'use strict';

const { MASTERS } = require('./masters.config');
const { normalizeDate, toIstDate } = require('../../utils/dates');
const { ValidationError, NotFoundError } = require('../../utils/errors');

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const uniqueKey = (v) => String(v || '').toUpperCase().replace(/[\s.\-_/]+/g, '');
const collapse = (v) => String(v).replace(/\s+/g, ' ').trim();

/**
 * Generic service for one master (vehicles, drivers, routes, vendors, fuel cards).
 * Validates and normalises input from the config, enforces uniqueness among
 * active records, fills computed fields and snapshots, then saves through the
 * repository (which adds IDs, versions, audit and soft delete).
 */
function createMasterService({ db, key, clock = () => new Date() }) {
  const def = MASTERS[key];
  if (!def) throw new Error(`Unknown master ${key}`);
  const repo = db.repo(def.entity);
  const today = () => toIstDate(clock());

  /** Shape a stored row for the API: dates as YYYY-MM-DD, computed fields fresh. */
  function present(record) {
    const out = { ...record };
    for (const [name, f] of Object.entries(def.fields)) {
      if (f.type === 'date') {
        const n = normalizeDate(out[name]);
        out[name] = n === null ? String(out[name]) : n; // keep unreadable legacy text visible
      }
    }
    for (const [name, fn] of Object.entries(def.computed || {})) out[name] = fn(out, today());
    out.Version = Number(out.Version) || null;
    return out;
  }

  /** Validate one field. Returns the cleaned value or throws via the errors map. */
  function clean(name, f, raw, errors) {
    if (raw === undefined) return undefined;
    let v = raw === null ? '' : raw;
    if (typeof v === 'string') v = collapse(v);
    if (v === '') {
      if (f.required) errors[name] = 'is required';
      return '';
    }
    switch (f.type) {
      case 'text':
      case 'upper': {
        if (typeof v !== 'string') { errors[name] = 'must be text'; return undefined; }
        if (f.type === 'upper') v = v.toUpperCase();
        if (f.max && v.length > f.max) { errors[name] = `must be at most ${f.max} characters`; return undefined; }
        if (f.pattern && !f.pattern.test(v)) { errors[name] = f.patternMessage || 'has an invalid format'; return undefined; }
        return v;
      }
      case 'number':
      case 'int': {
        const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
        if (!Number.isFinite(n) || (f.type === 'int' && !Number.isInteger(n))) { errors[name] = f.type === 'int' ? 'must be a whole number' : 'must be a number'; return undefined; }
        if (f.min !== undefined && n < f.min) { errors[name] = `must be at least ${f.min}`; return undefined; }
        if (f.max !== undefined && n > f.max) { errors[name] = `must be at most ${f.max}`; return undefined; }
        return n;
      }
      case 'date': {
        const d = normalizeDate(v);
        if (!d) { errors[name] = 'must be a valid date (YYYY-MM-DD)'; return undefined; }
        if (f.notFuture && d > today()) { errors[name] = 'cannot be in the future'; return undefined; }
        return d;
      }
      case 'enum': {
        // Capitals do not matter ("OWN" typed in the sheet = "Own"); the listed spelling is stored.
        const hit = f.values.find((x) => x.toLowerCase() === String(v).trim().toLowerCase());
        if (!hit) { errors[name] = `must be one of: ${f.values.join(', ')}`; return undefined; }
        return hit;
      }
      case 'phone': {
        const digits = String(v).replace(/[\s()-]/g, '').replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, '');
        if (!/^[6-9]\d{9}$/.test(digits)) { errors[name] = 'must be a 10-digit Indian mobile number'; return undefined; }
        return digits;
      }
      case 'gstin': {
        const g = String(v).toUpperCase().replace(/\s/g, '');
        if (!GSTIN.test(g)) { errors[name] = 'must be a valid 15-character GSTIN'; return undefined; }
        return g;
      }
      case 'ref':
        if (typeof v !== 'string') { errors[name] = 'must be an ID'; return undefined; }
        return v.toUpperCase();
      default:
        return v;
    }
  }

  async function build(input, { creating, current }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('A record object is required');
    const errors = {};
    const unknown = Object.keys(input).filter((k) => !def.fields[k]);
    unknown.forEach((k) => { errors[k] = 'is not allowed'; });

    const data = {};
    for (const [name, f] of Object.entries(def.fields)) {
      let raw = input[name];
      if (raw === undefined && creating) {
        if (f.default !== undefined) raw = f.default;
        else if (f.required) { errors[name] = 'is required'; continue; }
      }
      const v = clean(name, f, raw, errors);
      if (v !== undefined) data[name] = v;
    }

    // Cross-field rules use the final values (new value, else current value).
    const merged = { ...(current || {}), ...data };
    for (const [name, f] of Object.entries(def.fields)) {
      if (f.notBefore && merged[name] && merged[f.notBefore] && !errors[name] && merged[name] < merged[f.notBefore]) {
        errors[name] = `cannot be before ${f.notBefore.replace(/_/g, ' ')}`;
      }
    }

    // Any other cross-field rule of this master (e.g. tyre removed KM not below fitted KM).
    if (def.check) for (const [name, msg] of Object.entries(def.check(merged))) if (!errors[name]) errors[name] = msg;

    // References must point to an active record.
    for (const [name, f] of Object.entries(def.fields)) {
      if (f.type === 'ref' && data[name]) {
        const target = await db.repo(f.ref).findById(data[name]);
        if (!target) errors[name] = 'does not match an existing record';
        else if (f.where && !f.where(target)) errors[name] = f.whereMessage || 'is not allowed here';
      }
    }

    // Uniqueness among active records (excluding this one).
    const uniques = Object.entries(def.fields).filter(([n, f]) => f.unique && data[n]);
    if (uniques.length) {
      const all = await repo.findAll();
      const selfId = current && current[repo.def.idColumn];
      for (const [name] of uniques) {
        const k = uniqueKey(data[name]);
        if (all.some((r) => r[repo.def.idColumn] !== selfId && uniqueKey(r[name]) === k)) {
          errors[name] = 'is already used by another record';
        }
      }
    }

    // Combinations that must be unique (e.g. route name + From + To).
    for (const group of def.uniqueTogether || []) {
      if (!group.some((n) => data[n] !== undefined) || group.some((n) => errors[n])) continue;
      const all = await repo.findAll();
      const selfId = current && current[repo.def.idColumn];
      const combo = (r) => group.map((n) => uniqueKey(r[n])).join('|');
      const mine = combo(merged);
      if (all.some((r) => r[repo.def.idColumn] !== selfId && combo(r) === mine)) {
        errors[group[0]] = `another record already has the same ${group.map((n) => n.replace(/_/g, ' ')).join(' + ')}`;
      }
    }

    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });

    // Snapshots (e.g. Vehicle_No copied from the chosen Vehicle_ID).
    for (const [name, s] of Object.entries(def.snapshots || {})) {
      if (data[s.from] !== undefined) {
        const target = data[s.from] ? await db.repo(s.ref).findById(data[s.from]) : null;
        data[name] = target ? target[s.field] : '';
      }
    }
    // Computed fields are stored too, so the sheet stays readable on its own.
    for (const [name, fn] of Object.entries(def.computed || {})) {
      if (repo.def.columns.includes(name)) data[name] = fn(merged, today());
    }
    return data;
  }

  return {
    def,

    async list({ includeInactive = true } = {}) {
      const rows = (await repo.findAll()).map(present);
      const filtered = includeInactive ? rows : rows.filter((r) => r.Status !== 'Inactive');
      return filtered.sort((a, b) => String(a[repo.def.idColumn]).localeCompare(String(b[repo.def.idColumn]), 'en', { numeric: true }));
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError(`${def.label} not found`);
      return present(r);
    },

    async create(input, ctx) {
      const data = await build(input, { creating: true });
      return present(await repo.insert(data, ctx));
    },

    async update(id, input, ctx) {
      const { expectedVersion, ...changes } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError(`${def.label} not found`);
      const data = await build(changes, { creating: false, current });
      return present(await repo.update(id, data, { ...ctx, expectedVersion }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },
  };
}

module.exports = { createMasterService, uniqueKey };
