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
  // 30 Dec 2026: Google answers "Unable to parse range" when the archive has no such tab yet (OT_Transactions until the
  // first overtime rows are archived). That is "no archive rows", and the tab is remembered as absent so reports do not
  // ask Google again on every load (each failed read used up the per-minute read limit). Forgotten after an archive run.
  const missing = (err) => /missing from the spreadsheet|cannot open|no "|unable to parse range/i.test(String(err && err.message));
  const absent = new Set();
  const cache = {
    get version() { return `${main.cache.version}:${archive.cache.version}`; },
    get writes() { return main.cache.writes + archive.cache.writes; },
  };
  return {
    client: main.client,
    audit: main.audit,
    cache,
    results: new TtlCache({ ttlMs: cacheTtlMs }),
    /** Archive tabs found missing (for the health screen and tests). */
    absentTabs: () => [...absent],
    forgetMissing() { absent.clear(); },
    repo(entity) {
      if (!archived.includes(entity)) return main.repo(entity);
      if (!repos.has(entity)) {
        const m = main.repo(entity);
        const a = archive.repo(entity);
        const idCol = getTab(entity).idColumn;
        const view = Object.create(m);
        view.findAll = async (opts) => {
          const readOld = absent.has(entity) ? Promise.resolve([])
            : a.findAll(opts).catch((err) => { if (!missing(err)) return Promise.reject(err); absent.add(entity); return []; });
          const [here, old] = await Promise.all([m.findAll(opts), readOld]);
          if (!old.length) return here;
          const ids = new Set(here.map((r) => String(r[idCol] || '').trim()));
          return here.concat(old.filter((r) => !ids.has(String(r[idCol] || '').trim())));
        };
        view.findById = async (id) => (await m.findById(id)) || (absent.has(entity) ? null : a.findById(id).catch(() => null));
        repos.set(entity, view);
      }
      return repos.get(entity);
    },
  };
}

module.exports = { createCombinedDb };
