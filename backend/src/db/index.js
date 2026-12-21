'use strict';

const { Repository } = require('./repository');
const { IdGenerator } = require('./idGenerator');
const { KeyedLock } = require('./lock');
const { TtlCache } = require('./cache');
const { createAuditService } = require('../services/audit.service');

/**
 * Wires the data layer together. One shared lock, cache and ID generator per
 * process, so every repository sees the same queue and the same counters.
 *
 *   const db = createDb({ client });
 *   const vehicles = db.repo('vehicles');
 */
function createDb({ client, cacheTtlMs = 30000, clock } = {}) {
  const lock = new KeyedLock();
  const cache = new TtlCache({ ttlMs: cacheTtlMs });
  const idGenerator = new IdGenerator({ client, lock, clock });
  const audit = createAuditService({ client, clock });
  const repos = new Map();

  return {
    client,
    cache,
    audit,
    repo(entity) {
      if (!repos.has(entity)) {
        repos.set(entity, new Repository({ entity, client, cache, lock, idGenerator, audit, clock }));
      }
      return repos.get(entity);
    },
  };
}

module.exports = { createDb };
