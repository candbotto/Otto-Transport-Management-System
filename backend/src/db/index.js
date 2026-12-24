'use strict';

const { Repository } = require('./repository');
const { IdGenerator } = require('./idGenerator');
const { KeyedLock } = require('./lock');
const { TtlCache } = require('./cache');
const { createAuditService } = require('../services/audit.service');
const { getTab } = require('../config/sheets.map');
const { ConfigError } = require('../utils/errors');

/**
 * Wires the data layer together. One shared lock, cache and ID generator per
 * process, so every repository sees the same queue and the same counters.
 *
 *   const db = createDb({ client });
 *   const vehicles = db.repo('vehicles');
 */
function createDb({ client, authClient, cacheTtlMs = 30000, clock } = {}) {
  const lock = new KeyedLock();
  const cache = new TtlCache({ ttlMs: cacheTtlMs });
  // Calculated results (lists, dashboard, reports) kept until the data changes – see db/remember.js.
  const results = new TtlCache({ ttlMs: cacheTtlMs });
  const clearData = cache.clear.bind(cache);
  cache.clear = () => { clearData(); results.clear(); };
  const idGenerator = new IdGenerator({ client, lock, clock });
  const audit = createAuditService({ client, clock });
  const repos = new Map();

  const clientFor = (entity) => {
    if (getTab(entity).store !== 'auth') return client;
    if (!authClient) throw new ConfigError('The auth spreadsheet is not configured');
    return authClient;
  };

  return {
    client,
    authClient,
    cache,
    results,
    audit,
    repo(entity) {
      if (!repos.has(entity)) {
        repos.set(entity, new Repository({
          entity, client: clientFor(entity), cache, lock, idGenerator, audit, clock,
        }));
      }
      return repos.get(entity);
    },
  };
}

module.exports = { createDb };
