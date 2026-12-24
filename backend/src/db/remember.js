'use strict';

const { toIstDate } = require('../utils/dates');

/**
 * Keeps calculated results (lists with their totals, the dashboard, reports) until the data behind them changes,
 * so opening a screen again, going back to page 1, or another user opening the same screen does not redo the
 * work over every row. A result is reused only while:
 *   - no tab has been read again or changed since (cache.version), and
 *   - it is still the same day in India (some figures depend on "today"), and
 *   - it is not older than the kept data itself (same time limit), and Refresh clears it.
 * The answer is exactly what the function returns; results are frozen so nobody can change a shared one.
 * CSV downloads (export=1) are not kept: they are rare and large.
 */
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const v of Array.isArray(value) ? value : Object.values(value)) deepFreeze(v);
  return value;
}

function stableKey(args) {
  return JSON.stringify(args, (k, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.keys(v).sort().reduce((o, key) => { o[key] = v[key]; return o; }, {}) : v));
}

function remember({ cache, results, clock = () => new Date() }, name, fn) {
  return async function kept(...args) {
    const q = args[args.length - 1];
    if (!results || (q && typeof q === 'object' && String(q.export) === '1')) return fn.apply(this, args);
    const today = toIstDate(clock());
    const key = `${name}|${today}|${stableKey(args)}`;
    const hit = results.get(key);
    if (hit && hit.version === cache.version) return hit.value;
    const writesBefore = cache.writes;
    const value = deepFreeze(await fn.apply(this, args));
    // A save during the calculation may not be in it: then don't keep it.
    if (cache.writes === writesBefore) results.set(key, { version: cache.version, value });
    return value;
  };
}

/**
 * Rows prepared for display (one pass over a whole tab), kept until any data changes. Used by the lists so that
 * turning a page or changing a filter only filters and slices, instead of preparing all rows again.
 * Without a results store (unit tests that build a bare db) it simply computes.
 */
async function keepRows(db, name, compute) {
  const { cache, results } = db || {};
  if (!results || !cache || cache.version === undefined) return compute();
  const key = `rows|${name}`;
  const hit = results.get(key);
  if (hit && hit.version === cache.version) return hit.value.slice();
  const writesBefore = cache.writes;
  const value = await compute();
  value.forEach(deepFreeze);
  if (cache.writes === writesBefore) results.set(key, { version: cache.version, value });
  return value.slice();
}

/** Wraps the named methods of a service (in place) with remember(). */
function rememberMethods(ctx, service, prefix, methods) {
  for (const m of methods) if (typeof service[m] === 'function') service[m] = remember(ctx, `${prefix}.${m}`, service[m]);
  return service;
}

module.exports = { remember, rememberMethods, deepFreeze, keepRows };
