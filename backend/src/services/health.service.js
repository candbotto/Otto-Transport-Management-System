'use strict';

const { toIstIso, toIstDate } = require('../utils/dates');

/**
 * System health (27 Dec 2026): what went wrong and how fast the server answers, for C&B (Storage page).
 *   - every error, and warnings that matter (Google limits, failed background writes), with time and details
 *   - per hour for the last 24 hours: requests, errors, Google limit hits, slow answers (> 1.5 s), timings
 *   - a daily check ("all OK" or the problems), kept with the rest in the server's storage (survives restarts)
 */
const HOUR = 3600000;
const SLOW_MS = 1500;
const KEEP_ERRORS = 100;
// Warnings worth showing (others, like a wrong password, are normal use).
const WARN_SHOWN = /^(sheets\.retry|sheets\.failed|refresh\.failed|warmup\.failed|background\.write_failed|counter\.write_failed|backup\.failed|archive\.|sync\.)/;
const EXPECTED = /^request\.rejected$/; // 4xx answers (wrong password, validation): normal use, not a problem

function createHealth({ store = null, clock = () => new Date() } = {}) {
  const state = { since: toIstIso(clock()), hours: {}, errors: [], daily: null, routes: {} };
  let dirty = false; let saving = null;
  const hourKey = (t = clock()) => new Date(Math.floor(t.getTime() / HOUR) * HOUR).toISOString();
  const bucket = () => {
    const k = hourKey();
    if (!state.hours[k]) {
      state.hours[k] = { requests: 0, errors: 0, limits: 0, slow: 0, ms: [] };
      const cutoff = new Date(clock().getTime() - 25 * HOUR).toISOString();
      for (const h of Object.keys(state.hours)) if (h < cutoff) delete state.hours[h];
    }
    return state.hours[k];
  };
  const save = () => {
    dirty = true;
    if (!store || saving) return;
    saving = new Promise((r) => { const t = setTimeout(r, 30000); if (t && t.unref) t.unref(); }).then(async () => {
      if (dirty) { dirty = false; try { await store.put('health', state); } catch { /* next time */ } }
    }).finally(() => { saving = null; });
  };
  const ready = store ? store.get('health').then((old) => {
    if (old && old.routes) state.routes = { ...old.routes, ...state.routes };
    if (old && old.hours) { Object.assign(state.hours, old.hours); state.errors = [...(old.errors || []), ...state.errors].slice(-KEEP_ERRORS); state.daily = old.daily || null; }
  }).catch(() => {}) : Promise.resolve();

  function record(level, msg, meta = {}) {
    if (EXPECTED.test(msg)) return;
    const limit = Number(meta.status) === 429 || Number(meta.code) === 429 || /quota/i.test(String(meta.message || ''));
    if (level === 'warn' && !WARN_SHOWN.test(msg) && !limit) return;
    const b = bucket();
    if (limit) b.limits += 1;
    if (level === 'error') b.errors += 1;
    if (level === 'error' || (level === 'warn' && msg !== 'sheets.retry')) {
      const err = meta.error || {};
      state.errors.push({ at: toIstIso(clock()), level, what: msg, path: meta.path || '', method: meta.method || '', status: meta.status || err.status || '',
        detail: String(err.message || meta.message || '').slice(0, 240) });
      if (state.errors.length > KEEP_ERRORS) state.errors.splice(0, state.errors.length - KEEP_ERRORS);
    }
    save();
  }

  // 30 Dec 2026 (audit Phase 6): time per screen – "GET /api/v1/reports/:module" style, IDs, dates and months replaced,
  // the newest 60 answers kept per route for 24 hours. Shows which screens are slow, not only the overall figure.
  const routeKey = (method, path) => `${method} ${String(path || '').split('?')[0]
    .replace(/\/\d{4}-\d{2}(-\d{2})?(?=\/|$)/g, '/:date').replace(/\/[A-Z]{2,5}-\d+(?=\/|$)/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n')}`;
  function routeTime(method, path, ms) {
    if (!path || !String(path).startsWith('/api/')) return;
    const k = routeKey(method, path);
    const r = state.routes[k] || (state.routes[k] = { t: [] });
    r.t.push([clock().getTime(), Math.round(ms)]);
    if (r.t.length > 60) r.t.splice(0, r.t.length - 60);
    const keys = Object.keys(state.routes);
    if (keys.length > 120) { // forget the least-used routes
      keys.sort((a, b) => state.routes[a].t.length - state.routes[b].t.length).slice(0, keys.length - 120).forEach((x) => delete state.routes[x]);
    }
  }
  function routeSummary() {
    const cutoff = clock().getTime() - 24 * HOUR;
    return Object.entries(state.routes).map(([route, r]) => {
      const ms = r.t.filter(([at]) => at >= cutoff).map(([, v]) => v).sort((a, b) => a - b);
      if (!ms.length) return null;
      const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
      return { route, count: ms.length, p50: q(0.5), p95: q(0.95), max: ms[ms.length - 1] };
    }).filter(Boolean).sort((a, b) => b.p95 - a.p95).slice(0, 25);
  }

  function request(ms, status, method, path) {
    routeTime(method, path, ms);
    const b = bucket();
    b.requests += 1;
    if (ms > SLOW_MS) b.slow += 1;
    if (b.ms.length < 400) b.ms.push(Math.round(ms));
    else b.ms[Math.floor(Math.random() * 400)] = Math.round(ms);
    if (status >= 500) { /* counted by the error log */ }
    save();
  }

  function last24() {
    const cutoff = new Date(clock().getTime() - 24 * HOUR).toISOString();
    const hs = Object.entries(state.hours).filter(([k]) => k >= cutoff).map(([, v]) => v);
    const ms = hs.flatMap((h) => h.ms).sort((a, b) => a - b);
    const q = (p) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] : null);
    return { requests: hs.reduce((n, h) => n + h.requests, 0), errors: hs.reduce((n, h) => n + h.errors, 0), limits: hs.reduce((n, h) => n + h.limits, 0),
      slow: hs.reduce((n, h) => n + h.slow, 0), p50: q(0.5), p95: q(0.95) };
  }

  return {
    ready,
    record,
    request,
    /** Summary for the Storage page. extra: { backup, archive, sync } added by the caller. */
    async summary() {
      await ready;
      const l = last24();
      const cutoff = toIstIso(new Date(clock().getTime() - 24 * HOUR));
      return { since: state.since, last24: l, recent: state.errors.filter((e) => e.at >= cutoff).slice(-30).reverse(), daily: state.daily, routes: routeSummary() };
    },
    /** Daily check: returns { date, ok, issues[] } and keeps it. */
    async check({ lastBackupAt = null } = {}) {
      await ready;
      const l = last24();
      const issues = [];
      if (l.errors) issues.push(`${l.errors} server error${l.errors === 1 ? '' : 's'} in the last 24 hours`);
      if (l.limits) issues.push(`Google Sheets limit reached ${l.limits} time${l.limits === 1 ? '' : 's'}`);
      if (l.p95 !== null && l.p95 > SLOW_MS) issues.push(`Slow answers: 95% within ${(l.p95 / 1000).toFixed(1)} s`);
      if (store && (!lastBackupAt || clock().getTime() - Date.parse(lastBackupAt) > 26 * HOUR)) issues.push('No backup in the last 26 hours');
      state.daily = { date: toIstDate(clock()), at: toIstIso(clock()), ok: !issues.length, issues };
      save();
      return state.daily;
    },
    async flush() { if (store) { dirty = false; await store.put('health', state).catch(() => {}); } },
    _state: state,
  };
}

module.exports = { createHealth, SLOW_MS };
