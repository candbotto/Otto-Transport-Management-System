'use strict';

const { getTab } = require('../../config/sheets.map');
const { columnLetter, quoteTab } = require('../../db/a1');
const { sanitizeCell } = require('../../db/sanitize');
const { toIstDate, toIstIso } = require('../../utils/dates');
const { ConfigError, ConflictError } = require('../../utils/errors');
const { anyDate } = require('../expenses/expense.common');

/**
 * Archive: the main spreadsheet keeps this month and the 4 months before it; older rows move to the archive
 * spreadsheet (same tab names, same columns). Safe order for every tab, under the tab lock:
 *   1. copy the old rows to the archive (rows already there – same ID – are not copied twice),
 *   2. read the archive back and check every row arrived,
 *   3. check the rows are still where they were in the main sheet,
 *   4. only then remove them from the main sheet.
 * If anything fails nothing is removed, and running again finishes the job. Rows still waiting for approval and
 * rows without a readable date stay in the main sheet. Every run is written to the Archive_Log tab and Audit_Log.
 */
const KEEP_MONTHS = 5;
const ARCHIVED = Object.freeze({
  trips: 'Trip_Date', fuel: 'Transaction_Date', maintenance: 'Maintenance_Date', fastag: 'Transaction_Date',
  food: 'Allowance_Date', cleaning: 'Cleaning_Date', overtime: 'OT_Date',
});
const LOG_TAB = 'Archive_Log';
const LOG_HEADER = ['Run_At', 'Tab', 'Rows_Moved', 'Kept_From', 'Oldest_Moved', 'Newest_Moved', 'Trigger', 'By'];
const CHUNK = 4000;

/** First day kept in the main sheet: the 1st of the month 4 months before this one (India time). */
function cutoffFor(today) {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - (KEEP_MONTHS - 1), 1)).toISOString().slice(0, 10);
}

/** Consecutive row numbers → ranges, so one request removes them all. */
function toRanges(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const out = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n === last.end + 1) last.end = n; else out.push({ start: n, end: n });
  }
  return out;
}

function createArchiveService({ db, archiveClient, clock = () => new Date(), logger, onFinished }) {
  let running = null;
  let lastRun = null;
  const id = (entity, r) => String(r[getTab(entity).idColumn] || '').trim();

  function oldRows(entity, rows, cutoff) {
    const col = ARCHIVED[entity];
    const out = []; let undated = 0;
    for (const r of rows) {
      const rec = r.record;
      const d = anyDate(rec[col]);
      if (!d) { undated += 1; continue; }
      if (d >= cutoff) continue;
      if (String(rec.Approval_Status || '').trim() === 'Pending') continue;
      if (!id(entity, rec)) continue;
      out.push({ ...r, date: d });
    }
    return { pick: out, undated };
  }

  /** What would move now (read-only). */
  async function plan() {
    const today = toIstDate(clock());
    const cutoff = cutoffFor(today);
    const tabs = [];
    for (const entity of Object.keys(ARCHIVED)) {
      try {
        const { rows } = await db.repo(entity).rowsWithPositions();
        const { pick, undated } = oldRows(entity, rows, cutoff);
        const dates = pick.map((p) => p.date).sort();
        tabs.push({ entity, tab: getTab(entity).tab, rows: rows.length, toMove: pick.length, undated, oldest: dates[0] || null, newest: dates[dates.length - 1] || null });
      } catch (err) {
        tabs.push({ entity, tab: getTab(entity).tab, error: err.message });
      }
    }
    return { today, keepFrom: cutoff, keepMonths: KEEP_MONTHS, tabs, total: tabs.reduce((s, t) => s + (t.toMove || 0), 0) };
  }

  async function readColumn(client, tab, header, column) {
    const c = header.indexOf(column);
    if (c < 0) return [];
    const letter = columnLetter(c + 1);
    return (await client.getValues(`${quoteTab(tab)}!${letter}:${letter}`)).map((row) => String((row || [])[0] ?? '').trim());
  }

  async function ensureArchiveTab(info, tab, mainHeader) {
    let sheet = info.sheets.find((s) => s.title === tab);
    if (!sheet) {
      const sheetId = await archiveClient.addSheet(tab, { rows: 1000, cols: Math.max(26, mainHeader.length + 10) });
      sheet = { sheetId, title: tab, rows: 1000, cols: Math.max(26, mainHeader.length + 10) };
      info.sheets.push(sheet);
    }
    const first = (await archiveClient.getValues(`${quoteTab(tab)}!A1:ZZ1`))[0] || [];
    let header = first.map((h) => String(h).trim());
    const missing = mainHeader.filter((h) => h && !header.includes(h));
    if (!header.filter(Boolean).length) header = mainHeader.slice();
    else if (missing.length) header = [...header, ...missing];
    if (header.length > sheet.cols) throw new ConfigError(`The archive tab ${tab} needs ${header.length} columns; add columns to it in Google Sheets`);
    if (missing.length || !first.length) await archiveClient.updateRange(`${quoteTab(tab)}!A1:${columnLetter(header.length)}1`, [header]);
    return header;
  }

  async function writeLog(info, lines) {
    if (!lines.length) return;
    if (!info.sheets.find((s) => s.title === LOG_TAB)) {
      await archiveClient.addSheet(LOG_TAB, { rows: 200, cols: LOG_HEADER.length });
      info.sheets.push({ title: LOG_TAB });
      await archiveClient.updateRange(`${quoteTab(LOG_TAB)}!A1:${columnLetter(LOG_HEADER.length)}1`, [LOG_HEADER]);
    }
    await archiveClient.appendRows(LOG_TAB, lines.map((l) => l.map(sanitizeCell)));
  }

  async function archiveTab(entity, { cutoff, mainInfo, archInfo }) {
    const repo = db.repo(entity);
    const def = getTab(entity);
    return repo.locked(async () => {
      const { header, rows } = await repo.rowsWithPositions({ fresh: true });
      const { pick } = oldRows(entity, rows, cutoff);
      if (!pick.length) return { entity, tab: def.tab, moved: 0 };

      // 1. copy (skipping rows a stopped earlier run already copied)
      const archHeader = await ensureArchiveTab(archInfo, def.tab, header);
      const already = new Set(await readColumn(archiveClient, def.tab, archHeader, def.idColumn));
      const toCopy = pick.filter((p) => !already.has(id(entity, p.record)));
      for (let i = 0; i < toCopy.length; i += CHUNK) {
        const chunk = toCopy.slice(i, i + CHUNK).map((p) => archHeader.map((h) => sanitizeCell(p.record[h] === undefined ? '' : p.record[h])));
        await archiveClient.appendRows(def.tab, chunk);
      }
      // 2. check every row is in the archive
      const inArchive = new Set(await readColumn(archiveClient, def.tab, archHeader, def.idColumn));
      const lost = pick.filter((p) => !inArchive.has(id(entity, p.record)));
      if (lost.length) throw new ConflictError(`${def.tab}: ${lost.length} rows did not reach the archive – nothing was removed`);
      // 3. rows still where they were?
      const nowIds = await readColumn(db.client, def.tab, header, def.idColumn);
      const moved = pick.filter((p) => nowIds[p.rowNumber - 1] !== id(entity, p.record));
      if (moved.length) throw new ConflictError(`${def.tab}: the sheet changed while archiving – nothing was removed; it will be tried again`);
      // 4. remove from the main sheet
      const sheet = mainInfo.sheets.find((s) => s.title === def.tab);
      if (!sheet) throw new ConfigError(`${def.tab} not found in the main spreadsheet`);
      try {
        await db.client.deleteRows(sheet.sheetId, toRanges(pick.map((p) => p.rowNumber)));
      } finally {
        repo.drop();
      }
      const dates = pick.map((p) => p.date).sort();
      return { entity, tab: def.tab, moved: pick.length, copied: toCopy.length, oldest: dates[0], newest: dates[dates.length - 1] };
    });
  }

  /** Moves the old rows of every archived tab. One run at a time. */
  async function run({ trigger = 'manual', userId = '', requestId } = {}) {
    if (!archiveClient) throw new ConfigError('The archive spreadsheet is not set up (ARCHIVE_SPREADSHEET_ID)');
    if (running) return running;
    running = (async () => {
      const startedAt = toIstIso(clock());
      const cutoff = cutoffFor(toIstDate(clock()));
      const results = [];
      const [mainInfo, archInfo] = await Promise.all([db.client.getSheetInfo(), archiveClient.getSheetInfo()]);
      for (const entity of Object.keys(ARCHIVED)) {
        try {
          results.push(await archiveTab(entity, { cutoff, mainInfo, archInfo }));
        } catch (err) {
          results.push({ entity, tab: getTab(entity).tab, moved: 0, error: err.message });
          if (logger) logger.warn('archive.tab_failed', { entity, message: err.message });
        }
      }
      const done = results.filter((r) => r.moved);
      try {
        await writeLog(archInfo, done.map((r) => [startedAt, r.tab, r.moved, cutoff, r.oldest, r.newest, trigger, userId]));
      } catch (err) { if (logger) logger.warn('archive.log_failed', { message: err.message }); }
      if (done.length && db.audit) {
        try {
          await db.audit.record({ action: 'ARCHIVE', entity: 'archive', recordId: cutoff, before: null,
            after: { keptFrom: cutoff, moved: Object.fromEntries(done.map((r) => [r.tab, r.moved])), trigger }, userId, requestId });
        } catch (err) { if (logger) logger.warn('archive.audit_failed', { message: err.message }); }
      }
      lastRun = { at: startedAt, finishedAt: toIstIso(clock()), keptFrom: cutoff, trigger, by: userId, results, moved: done.reduce((s, r) => s + r.moved, 0), ok: results.every((r) => !r.error) };
      if (logger) logger.info('archive.done', { keptFrom: cutoff, moved: lastRun.moved, ok: lastRun.ok, trigger });
      if (onFinished) { try { onFinished(lastRun); } catch (err) { /* keep the run result */ } }
      return lastRun;
    })().finally(() => { running = null; });
    return running;
  }

  /** The automatic monthly run: only when something is older than the kept 5 months. */
  async function autoRun() {
    if (!archiveClient || running) return null;
    const p = await plan();
    if (!p.total) return null;
    return run({ trigger: 'automatic' });
  }

  return {
    plan, run, autoRun, cutoffFor,
    status: () => ({ running: Boolean(running), lastRun, configured: Boolean(archiveClient) }),
    ARCHIVED, KEEP_MONTHS,
  };
}

module.exports = { createArchiveService, cutoffFor, toRanges, ARCHIVED, KEEP_MONTHS };
