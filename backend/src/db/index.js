'use strict';

// 28 Dec 2026: Trips, Fuel and FASTag are no longer in bills, so a bill never locks them (Month lock still does).
const BILL_MODULES = new Set(['maintenance', 'food', 'cleaning', 'overtime', 'duties']);
const BILL_LOCKING = new Set(['L1', 'L2', 'L3', 'Approved']);

const { Repository } = require('./repository');
const { IdGenerator } = require('./idGenerator');
const { KeyedLock } = require('./lock');
const { TtlCache } = require('./cache');
const { createAuditService } = require('../services/audit.service');
const { getTab } = require('../config/sheets.map');
const { ConfigError } = require('../utils/errors');
const { monthKey } = require('../utils/month');

/**
 * Wires the data layer together. One shared lock, cache and ID generator per
 * process, so every repository sees the same queue and the same counters.
 *
 *   const db = createDb({ client });
 *   const vehicles = db.repo('vehicles');
 */
function createDb({ client, authClient, cacheTtlMs = 30000, clock, fastWrites = false } = {}) {
  const lock = new KeyedLock();
  const cache = new TtlCache({ ttlMs: cacheTtlMs });
  // Calculated results (lists, dashboard, reports) kept until the data changes – see db/remember.js.
  const results = new TtlCache({ ttlMs: cacheTtlMs });
  const clearData = cache.clear.bind(cache);
  cache.clear = () => { clearData(); results.clear(); };
  // fastWrites (Cloudflare, 27 Dec 2026): counters kept in memory and history lines written after the reply.
  const idGenerator = new IdGenerator({ client, lock, clock, remember: fastWrites });
  const audit = createAuditService({ client, clock, background: fastWrites });
  const repos = new Map();
  // Month lock: months with Status Locked in Month_Locks. A sheet without that tab has no locks.
  let noLockTabUntil = 0; // a missing tab is remembered for 10 minutes (no extra read on every save)
  const monthLocked = async (ym) => {
    if (Date.now() < noLockTabUntil) return false;
    let rows;
    try { rows = await api.repo('monthLocks').findAll(); } catch (err) {
      if (/missing from the spreadsheet/.test(err.message)) { noLockTabUntil = Date.now() + 600000; return false; }
      throw err;
    }
    return rows.some((r) => monthKey(r.Month) === ym && String(r.Status || 'Locked').trim().toLowerCase() !== 'open');
  };
  // Monthly bills (27 Dec 2026): a bill that is sent (waiting at any level) or approved locks its module-month.
  let noBillTabUntil = 0;
  // The weekly duty plan is keyed by its Monday (27 Dec 2026).
  const mondayOf = (iso) => { const t = Date.parse(`${iso}T00:00:00Z`); const d = new Date(t).getUTCDay(); return new Date(t - ((d + 6) % 7) * 86400000).toISOString().slice(0, 10); };
  const billLocked = async (ym, entity, iso = '') => {
    if (!BILL_MODULES.has(entity) || Date.now() < noBillTabUntil) return null;
    let rows;
    try { rows = await api.repo('bills').findAll(); } catch (err) {
      if (/missing from the spreadsheet/.test(err.message)) { noBillTabUntil = Date.now() + 600000; return null; }
      throw err;
    }
    const period = entity === 'duties' ? (iso ? mondayOf(iso) : '') : ym;
    if (!period) return null;
    return rows.find((r) => r.Module === entity && r.Month === period && BILL_LOCKING.has(String(r.Stage || '').trim())) || null;
  };

  const clientFor = (entity) => {
    if (getTab(entity).store !== 'auth') return client;
    if (!authClient) throw new ConfigError('The auth spreadsheet is not configured');
    return authClient;
  };

  const api = {
    client,
    authClient,
    cache,
    results,
    audit,
    fastWrites,
    /** Waits for background writes (history lines, counters, session updates) – tests and shutdown. */
    async flush() {
      await idGenerator.flush();
      for (const r of repos.values()) await r.flush();
      await audit.flush();
    },
    repo(entity) {
      if (!repos.has(entity)) {
        repos.set(entity, new Repository({
          entity, client: clientFor(entity), cache, lock, idGenerator, audit, clock, monthLocked, billLocked,
        }));
      }
      return repos.get(entity);
    },
  };
  return api;
}

module.exports = { createDb };
