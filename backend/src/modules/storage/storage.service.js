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

  /** Rows with data in an archive tab (its ID column) – archive tabs are not kept in memory. */
  async function archiveDetail(tab) {
    const entity = TAB_ENTITY[tab];
    if (!entity || !ARCHIVED[entity]) return {};
    try {
      const header = ((await archiveClient.getValues(`${quoteTab(tab)}!A1:ZZ1`))[0] || []).map((h) => String(h).trim());
      const c = header.indexOf(getTab(entity).idColumn);
      const d = header.indexOf(ARCHIVED[entity]);
      if (c < 0) return {};
      const out = { dataRows: (await archiveClient.getValues(`${quoteTab(tab)}!${columnLetter(c + 1)}2:${columnLetter(c + 1)}`)).filter((r) => r && String(r[0] ?? '').trim()).length };
      if (d >= 0) {
        const dates = (await archiveClient.getValues(`${quoteTab(tab)}!${columnLetter(d + 1)}2:${columnLetter(d + 1)}`)).map((r) => anyDate((r || [])[0])).filter(Boolean).sort();
        out.oldest = dates[0] || null; out.newest = dates[dates.length - 1] || null;
      }
      return out;
    } catch (err) {
      return {};
    }
  }

  return {
    async summary() {
      const main = sizes(await db.client.getSheetInfo());
      for (const t of main.tabs) Object.assign(t, await mainDetail(t.tab));
      let arch = null;
      if (archiveClient) {
        try {
          arch = sizes(await archiveClient.getSheetInfo());
          for (const t of arch.tabs) Object.assign(t, await archiveDetail(t.tab));
        } catch (err) {
          arch = { error: err.message };
        }
      }
      return { main, archive: arch, plan: await archive.plan(), status: archive.status() };
    },
  };
}

module.exports = { createStorageService, LIMIT, OLD_LIMIT };
