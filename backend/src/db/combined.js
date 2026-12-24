'use strict';

const { getTab } = require('../config/sheets.map');
const { TtlCache } = require('./cache');

/**
 * Main sheet + archive sheet as one, for Reports only (any year / financial year). For the archived tabs,
 * findAll() gives the main rows plus the archive rows whose ID is not in the main sheet (a row is never counted
 * twice, also halfway through an archive run). Everything else – masters, saves – is the main sheet.
 * The archive is read only when such a report is opened, and kept like the main sheet (memory guard applies).
 */
function createCombinedDb({ main, archive, archived, cacheTtlMs }) {
  const repos = new Map();
  const missing = (err) => /missing from the spreadsheet|cannot open|no "/i.test(String(err && err.message));
  const cache = {
    get version() { return `${main.cache.version}:${archive.cache.version}`; },
    get writes() { return main.cache.writes + archive.cache.writes; },
  };
  return {
    client: main.client,
    audit: main.audit,
    cache,
    results: new TtlCache({ ttlMs: cacheTtlMs }),
    repo(entity) {
      if (!archived.includes(entity)) return main.repo(entity);
      if (!repos.has(entity)) {
        const m = main.repo(entity);
        const a = archive.repo(entity);
        const idCol = getTab(entity).idColumn;
        const view = Object.create(m);
        view.findAll = async (opts) => {
          const [here, old] = await Promise.all([m.findAll(opts), a.findAll(opts).catch((err) => (missing(err) ? [] : Promise.reject(err)))]);
          if (!old.length) return here;
          const ids = new Set(here.map((r) => String(r[idCol] || '').trim()));
          return here.concat(old.filter((r) => !ids.has(String(r[idCol] || '').trim())));
        };
        view.findById = async (id) => (await m.findById(id)) || a.findById(id).catch(() => null);
        repos.set(entity, view);
      }
      return repos.get(entity);
    },
  };
}

module.exports = { createCombinedDb };
