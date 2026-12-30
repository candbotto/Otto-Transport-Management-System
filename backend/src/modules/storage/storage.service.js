'use strict';

const { getTab, TABS } = require('../../config/sheets.map');
const { columnLetter, quoteTab } = require('../../db/a1');
const { anyDate } = require('../expenses/expense.common');
const { ARCHIVED } = require('./archive.service');

/**
 * Storage: how full the main and archive spreadsheets are. Google counts every cell of every tab's grid
 * (rows × columns, empty or not) against the limit per spreadsheet: 20 million since September 2026
 * (10 million before), so both are shown.
 */
const LIMIT = 20000000;
const OLD_LIMIT = 10000000;
const TAB_ENTITY = Object.fromEntries(Object.entries(TABS).map(([k, v]) => [v.tab, k]));

function sizes(info) {
  const tabs = info.sheets.map((s) => ({ tab: s.title, rows: s.rows, cols: s.cols, cells: s.rows * s.cols }))
    .sort((a, b) => b.cells - a.cells);
  const cells = tabs.reduce((n, t) => n + t.cells, 0);
  return { title: info.title, cells, limit: LIMIT, pct: Math.round((cells / LIMIT) * 1000) / 10, pctOld: Math.round((cells / OLD_LIMIT) * 1000) / 10, tabs };
}

function createStorageService({ db, archiveClient, archive }) {
  /** Rows with data and the date range of a main-sheet tab (from the kept copy). */
  async function mainDetail(tab) {
    const entity = TAB_ENTITY[tab];
    if (!entity) return {};
    try {
      const rows = await db.repo(entity).findAll({ includeDeleted: true });
      const col = ARCHIVED[entity];
      if (!col) return { dataRows: rows.length };
      let oldest = null; let newest = null;
      for (const r of rows) {
        const d = anyDate(r[col]);
        if (!d) continue;
        if (!oldest || d < oldest) oldest = d;
        if (!newest || d > newest) newest = d;
      }
      return { dataRows: rows.length, oldest, newest };
    } catch (err) {
      return {};
    }
  }

  /**
   * Rows with data and the date range of every archive tab (archive tabs are not kept in memory).
   * 30 Dec 2026: two batch reads for all tabs (headers, then the ID and date columns) instead of up to three
   * reads per tab one after another – the Storage screen took about 11.6 s, mostly waiting on these reads.
   */
  async function archiveDetails(tabs) {
    const wanted = tabs.filter((tab) => TAB_ENTITY[tab] && ARCHIVED[TAB_ENTITY[tab]]);
    const out = {};
    if (!wanted.length) return out;
    try {
      const headers = await archiveClient.batchGetValues(wanted.map((tab) => `${quoteTab(tab)}!A1:ZZ1`));
      const ranges = []; const plan = [];
      wanted.forEach((tab, i) => {
        const entity = TAB_ENTITY[tab];
        const header = ((headers[i] || [])[0] || []).map((h) => String(h).trim());
        const c = header.indexOf(getTab(entity).idColumn);
        const d = header.indexOf(ARCHIVED[entity]);
        if (c < 0) { out[tab] = {}; return; }
        const item = { tab, id: ranges.length, date: -1 };
        ranges.push(`${quoteTab(tab)}!${columnLetter(c + 1)}2:${columnLetter(c + 1)}`);
        if (d >= 0) { item.date = ranges.length; ranges.push(`${quoteTab(tab)}!${columnLetter(d + 1)}2:${columnLetter(d + 1)}`); }
        plan.push(item);
      });
      const cols = ranges.length ? await archiveClient.batchGetValues(ranges) : [];
      for (const item of plan) {
        const ids = cols[item.id] || [];
        const o = { dataRows: ids.filter((r) => r && String(r[0] ?? '').trim()).length };
        if (item.date >= 0) {
          const dates = (cols[item.date] || []).map((r) => anyDate((r || [])[0])).filter(Boolean).sort();
          o.oldest = dates[0] || null; o.newest = dates[dates.length - 1] || null;
        }
        out[item.tab] = o;
      }
    } catch (err) {
      // Same as before: a failed read leaves the row and date columns empty on screen.
    }
    return out;
  }

  return {
    async summary() {
      const main = sizes(await db.client.getSheetInfo());
      const mains = await Promise.all(main.tabs.map((t) => mainDetail(t.tab)));
      main.tabs.forEach((t, i) => Object.assign(t, mains[i]));
      let arch = null;
      if (archiveClient) {
        try {
          arch = sizes(await archiveClient.getSheetInfo());
          const details = await archiveDetails(arch.tabs.map((t) => t.tab));
          for (const t of arch.tabs) Object.assign(t, details[t.tab] || {});
        } catch (err) {
          arch = { error: err.message };
        }
      }
      return { main, archive: arch, plan: await archive.plan(), status: archive.status() };
    },
  };
}

module.exports = { createStorageService, LIMIT, OLD_LIMIT };
