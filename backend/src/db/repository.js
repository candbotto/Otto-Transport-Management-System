'use strict';

const { logger: backgroundLogger } = require('../utils/logger');

const { randomUUID } = require('node:crypto');
const { quoteTab, rowRange, firstRowOf, columnLetter } = require('./a1');
const { sanitizeCell, readBack } = require('./sanitize');
const { maxExistingNumber, formatId } = require('./idGenerator');
const { getTab, SYSTEM_COLUMNS } = require('../config/sheets.map');
const { ConfigError, ConflictError, NotFoundError, ValidationError } = require('../utils/errors');
const { toIstIso } = require('../utils/dates');

const WRITABLE_KINDS = new Set(['master', 'transaction', 'system']);
const isTrue = (v) => v === true || String(v).trim().toUpperCase() === 'TRUE';
const clean = (v) => (typeof v === 'string' ? v.trim() : v);

/**
 * Generic data access for one tab. The only code in the backend that reads or
 * writes business data in Google Sheets.
 *
 * Reads:   findAll(), findById()       – work on any tab, cached briefly.
 * Writes:  insert(), update(), softDelete()
 *          – need the tab to have the six system columns
 *            (Created_At … Version) in row 1,
 *          – run under a per-tab lock,
 *          – use optimistic concurrency: update/delete must send the Version
 *            they last saw; if someone saved in between, a 409 is returned,
 *          – never delete rows (soft delete sets Is_Deleted = TRUE),
 *          – write an Audit_Log entry.
 *          – accept ctx.guard(activeRecords): a check that runs INSIDE the lock
 *            on freshly read rows (used for rules like "no overlapping trips"),
 *            so two people saving at once cannot both get past it.
 * Bulk:    bulkInsert(prepare, ctx) – imports; one lock, one audit entry.
 *
 * Fields are mapped by HEADER NAME, so the column order in the sheet can change.
 */
class Repository {
  constructor({ entity, client, cache, lock, idGenerator, audit, clock = () => new Date(), monthLocked = null, billLocked = null }) {
    this.pending = Promise.resolve(); // background writes of this tab, in order
    this.entity = entity;
    this.def = getTab(entity);
    // Month lock (Admin › Month lock): async (YYYY-MM) → true when that month accepts no changes.
    this.monthLocked = this.def.dateColumn ? monthLocked : null;
    this.billLocked = this.def.dateColumn ? billLocked : null;
    this.client = client;
    this.cache = cache;
    this.lock = lock;
    this.idGenerator = idGenerator;
    this.audit = audit;
    this.clock = clock;
    this.idStrategy = this.def.idStrategy || 'counter';
    this.allowedFields = new Set(this.def.columns.filter((c) => c !== this.def.idColumn));
    // With 'provided' IDs (e.g. Credentials keyed by User_ID) the caller supplies the ID on insert.
    this.insertFields = this.idStrategy === 'provided'
      ? new Set(this.def.columns) : this.allowedFields;
  }

  // ---------------------------------------------------------------- reads

  /**
   * All rows as read-only records (frozen). They are shared with the kept copy instead of being copied on every
   * request (copying 26,000 trips took most of the time of a list); callers build new objects to change anything.
   */
  async findAll({ includeDeleted = false } = {}) {
    const table = await this._load();
    if (includeDeleted) return table.rows.map((r) => r.record);
    if (!table.active) table.active = table.rows.filter((r) => !isTrue(r.record.Is_Deleted)).map((r) => r.record);
    return table.active.slice();
  }

  async findById(id, { fresh = false } = {}) {
    const key = clean(id);
    if (!key || !this.def.idColumn) return null;
    const table = await this._load({ fresh });
    const hit = table.rows.find((r) => clean(r.record[this.def.idColumn]) === key);
    if (!hit || isTrue(hit.record.Is_Deleted)) return null;
    return { ...hit.record };
  }

  /** For the archive: header and rows with their sheet row numbers (read-only records). */
  async rowsWithPositions({ fresh = false } = {}) {
    const table = await this._load({ fresh });
    return { header: table.header.slice(), rows: table.rows.slice() };
  }

  /** Runs `fn` while holding this tab's lock (no app save can run on the tab meanwhile). */
  locked(fn) {
    return this.lock.run(this.def.tab, fn);
  }

  /** Drops the kept copy (after rows were removed outside the normal saves). */
  drop() {
    this._drop();
  }

  // --------------------------------------------------------------- writes

  async insert(data, ctx = {}) {
    this._assertWritable();
    this._checkFields(data, this.insertFields);
    await this._assertOpen(data[this.def.dateColumn]);
    return this.lock.run(this.def.tab, async () => {
      // The kept copy is enough here: the Sheets "append" call finds the real end of the table itself, and new
      // IDs come from the Counters tab, so a row typed straight into the sheet can never be overwritten.
      const table = await this._load();
      this._assertSystemColumns(table.header);
      this._assertHeaderHas(table.header, Object.keys(data));
      if (ctx.guard) await ctx.guard(this._active(table));

      const ids = table.rows.map((r) => r.record[this.def.idColumn]);
      const id = await this._newId(data, ids);

      const now = toIstIso(this.clock());
      const record = this._project(table.header, {
        ...data,
        [this.def.idColumn]: id,
        Created_At: now, Created_By: ctx.userId || '',
        Updated_At: now, Updated_By: ctx.userId || '',
        Is_Deleted: false, Version: 1,
      });

      const res = await this.client.appendRow(this.def.tab, table.header.map((h) => sanitizeCell(record[h])));
      const row = firstRowOf(res && res.updatedRange);
      if (row !== undefined && row < 2) throw new ConfigError(`Append to ${this.def.tab} landed on the header row`);
      // Keep the copy current (no full re-read for the list that reloads next).
      if (row !== undefined) this._keep(table, row, record); else this._drop();

      await this._audit('CREATE', id, null, record, ctx);
      return record;
    });
  }

  async update(id, patch, ctx = {}) {
    this._assertWritable();
    this._checkFields(patch);
    const expectedVersion = this._expectedVersion(ctx);
    if (ctx.background) return this._updateInBackground(id, patch, expectedVersion, ctx);
    return this.lock.run(this.def.tab, async () => {
      await this.pending; // background writes of this tab land first
      const { table, hit } = await this._loadForWrite(id);
      this._assertHeaderHas(table.header, Object.keys(patch));
      if (Number(hit.record.Version) !== expectedVersion) throw new ConflictError();
      if (this.monthLocked) await this._assertOpen(hit.record[this.def.dateColumn], patch[this.def.dateColumn]);
      if (ctx.guard) {
        const selfId = clean(hit.record[this.def.idColumn]);
        await ctx.guard(this._active(table).filter((r) => clean(r[this.def.idColumn]) !== selfId), { ...hit.record });
      }

      const before = { ...hit.record };
      const after = this._project(table.header, {
        ...before, ...patch,
        Updated_At: toIstIso(this.clock()), Updated_By: ctx.userId || '',
        Version: expectedVersion + 1,
      });
      await this._writeRow(table, hit, after);
      await this._audit('UPDATE', hit.record[this.def.idColumn], before, after, ctx);
      return after;
    });
  }

  async softDelete(id, ctx = {}) {
    this._assertWritable();
    const expectedVersion = this._expectedVersion(ctx);
    return this.lock.run(this.def.tab, async () => {
      await this.pending;
      const { table, hit } = await this._loadForWrite(id);
      if (Number(hit.record.Version) !== expectedVersion) throw new ConflictError();
      if (this.monthLocked) await this._assertOpen(hit.record[this.def.dateColumn]);

      const before = { ...hit.record };
      const after = this._project(table.header, {
        ...before, Is_Deleted: true,
        Updated_At: toIstIso(this.clock()), Updated_By: ctx.userId || '',
        Version: expectedVersion + 1,
      });
      await this._writeRow(table, hit, after);
      await this._audit('DELETE', hit.record[this.def.idColumn], before, after, ctx);
      return after;
    });
  }

  /**
   * Bulk insert for imports. Under the tab lock, with freshly read rows:
   *   const result = await prepare(activeRecords)  -> { records: [...], ...anything }
   * Each record gets the next ID in order and the system columns, then all are
   * appended in chunks. One Audit_Log entry (IMPORT) summarises the batch.
   * With ctx.dryRun nothing is written. Returns prepare's result plus `inserted`.
   */
  async bulkInsert(prepare, ctx = {}) {
    this._assertWritable();
    return this.lock.run(this.def.tab, async () => {
      const table = await this._load({ fresh: true });
      this._assertSystemColumns(table.header);
      const result = await prepare(this._active(table));
      const list = result.records || [];
      list.forEach((r) => this._checkFields(r));
      if (ctx.dryRun || !list.length) return { ...result, inserted: [] };

      const ids = table.rows.map((r) => r.record[this.def.idColumn]);
      const first = await this.idGenerator.reserve(this.entity, {
        prefix: this.def.idPrefix, pad: this.def.idPad,
        existingMax: maxExistingNumber(ids, this.def.idPrefix), count: list.length,
      });
      const now = toIstIso(this.clock());
      const inserted = list.map((data, i) => this._project(table.header, {
        ...data,
        [this.def.idColumn]: formatId(this.def.idPrefix, first + i, this.def.idPad),
        Created_At: now, Created_By: ctx.userId || '',
        Updated_At: now, Updated_By: ctx.userId || '',
        Is_Deleted: false, Version: 1,
      }));
      const chunk = ctx.chunkSize || 4000;
      try {
        for (let i = 0; i < inserted.length; i += chunk) {
          const rows = inserted.slice(i, i + chunk).map((rec) => table.header.map((h) => sanitizeCell(rec[h])));
          await this.client.appendRows(this.def.tab, rows);
          if (ctx.onProgress) ctx.onProgress(Math.min(i + chunk, inserted.length), inserted.length);
        }
      } finally {
        this._drop();
      }
      if (this.audit && this.def.audit !== false) {
        await this.audit.record({
          action: 'IMPORT', entity: this.entity,
          recordId: `${inserted[0][this.def.idColumn]}..${inserted[inserted.length - 1][this.def.idColumn]}`,
          before: null, after: { count: inserted.length, ...((typeof ctx.auditNote === 'function' ? ctx.auditNote() : ctx.auditNote) || {}) },
          userId: ctx.userId, requestId: ctx.requestId,
        });
      }
      return { ...result, inserted };
    });
  }

  /**
   * Bulk correction of existing rows (e.g. linking vendors after the vendor master grew).
   * Under the tab lock, with fresh rows: `decide(activeRecords)` returns a Map id → patch.
   * Each changed row gets Version + 1 and Updated_At/By; the touched columns are written
   * back in one request per column. One Audit_Log entry (UPDATE_MANY) summarises it.
   */
  async bulkPatch(decide, ctx = {}) {
    this._assertWritable();
    return this.lock.run(this.def.tab, async () => {
      const table = await this._load({ fresh: true });
      this._assertSystemColumns(table.header);
      const patches = await decide(this._active(table));
      if (!patches.size || ctx.dryRun) return { changed: patches.size };
      const now = toIstIso(this.clock());
      const touched = new Set(['Updated_At', 'Updated_By', 'Version']);
      for (const p of patches.values()) Object.keys(p).forEach((k) => touched.add(k));
      this._assertHeaderHas(table.header, [...touched]);
      for (const r of table.rows) {
        const id = clean(r.record[this.def.idColumn]);
        if (!patches.has(id)) continue;
        r.record = { ...r.record, ...patches.get(id), Updated_At: now, Updated_By: ctx.userId || '', Version: (Number(r.record.Version) || 1) + 1 };
      }
      const last = Math.max(...table.rows.map((r) => r.rowNumber));
      try {
        for (const col of touched) {
          const c = table.header.indexOf(col);
          // Every row is written back as loaded (through sanitizeCell, like any other write);
          // only the patched rows carry new values.
          const column = Array.from({ length: last - 1 }, () => ['']);
          for (const r of table.rows) column[r.rowNumber - 2] = [sanitizeCell(r.record[col])];
          await this.client.updateRange(`${quoteTab(this.def.tab)}!${columnLetter(c + 1)}2:${columnLetter(c + 1)}${last}`, column);
        }
      } finally {
        this._drop();
      }
      if (this.audit && this.def.audit !== false) {
        await this.audit.record({
          action: 'UPDATE_MANY', entity: this.entity, recordId: `${patches.size} rows`, before: null,
          after: { count: patches.size, ...((typeof ctx.auditNote === 'function' ? ctx.auditNote() : ctx.auditNote) || {}) },
          userId: ctx.userId, requestId: ctx.requestId,
        });
      }
      return { changed: patches.size };
    });
  }

  /** Reads the whole tab again from the sheet (used to refresh the kept copy before it expires). */
  async reload() {
    return this.lock.run(this.def.tab, async () => { await this._load({ fresh: true }); });
  }

  /** Waits for this tab's background writes. */
  async flush() { await this.pending; }

  // ------------------------------------------------------------- internals

  /**
   * Background update (27 Dec 2026, sign-in sessions only): the kept copy is changed at once and the row is written
   * to the sheet right after, in order. Used where the server is the only writer (the locked auth sheet), so the copy
   * is the truth; a failed write is logged and the copy dropped, so the next read takes the sheet as it is.
   */
  async _updateInBackground(id, patch, expectedVersion, ctx) {
    return this.lock.run(this.def.tab, async () => {
      const table = await this._load();
      this._assertSystemColumns(table.header);
      this._assertHeaderHas(table.header, Object.keys(patch));
      const key = clean(id);
      const hits = table.rows.filter((r) => clean(r.record[this.def.idColumn]) === key && !isTrue(r.record.Is_Deleted));
      if (hits.length !== 1) throw new NotFoundError();
      const hit = hits[0];
      if (Number(hit.record.Version || 1) !== expectedVersion) throw new ConflictError();
      const before = { ...hit.record };
      const after = this._project(table.header, { ...before, ...patch, Updated_At: toIstIso(this.clock()), Updated_By: ctx.userId || '', Version: expectedVersion + 1 });
      this._keep(table, hit.rowNumber, after);
      const range = rowRange(this.def.tab, hit.rowNumber, table.header.length);
      const row = table.header.map((h) => sanitizeCell(after[h]));
      this.pending = this.pending.then(() => this.client.updateRange(range, [row]))
        .catch((err) => { backgroundLogger.error('background.write_failed', { tab: this.def.tab, id: key, error: err }); this._drop(); });
      this._audit('UPDATE', hit.record[this.def.idColumn], before, after, ctx).catch(() => {});
      return after;
    });
  }

  _active(table) {
    return table.rows.filter((r) => !isTrue(r.record.Is_Deleted)).map((r) => ({ ...r.record }));
  }

  async _newId(data, existingIds) {
    if (this.idStrategy === 'uuid') return randomUUID();
    if (this.idStrategy === 'provided') {
      const id = clean(data[this.def.idColumn]);
      if (!id) throw new ValidationError(`${this.def.idColumn} is required`);
      if (existingIds.some((x) => clean(x) === id)) throw new ConflictError(`${this.def.idColumn} ${id} already exists`);
      return id;
    }
    return this.idGenerator.next(this.entity, {
      prefix: this.def.idPrefix, pad: this.def.idPad,
      existingMax: maxExistingNumber(existingIds, this.def.idPrefix),
    });
  }

  async _load({ fresh = false } = {}) {
    if (!fresh) {
      const cached = this.cache.get(this.def.tab);
      if (cached) return cached;
    }
    let values;
    try {
      values = await this.client.getValues(`${quoteTab(this.def.tab)}!A:ZZ`);
    } catch (err) {
      if (err && (err.status === 400 || err.code === 400)) {
        throw new ConfigError(`The "${this.def.tab}" tab is missing from the spreadsheet`);
      }
      throw err;
    }
    const header = (values[0] || []).map((h) => String(h).trim());
    this._assertHeader(header);

    const rows = [];
    // Repeated short texts (dates, vehicle numbers, names, TRUE/FALSE…) are stored once instead of once per row,
    // which roughly halves the memory a big tab needs. The values themselves are unchanged.
    const seen = new Map();
    const keep = (v) => {
      if (typeof v !== 'string' || v.length > 64) return v;
      const hit = seen.get(v);
      if (hit !== undefined) return hit;
      seen.set(v, v);
      return v;
    };
    for (let i = 1; i < values.length; i += 1) {
      const cells = values[i] || [];
      if (!cells.some((c) => c !== '' && c !== null && c !== undefined)) continue;
      const record = {};
      header.forEach((h, c) => { if (h) record[h] = cells[c] === undefined ? '' : keep(cells[c]); });
      if (record.Version === '') record.Version = 1; // a row typed straight into the sheet counts as version 1
      rows.push({ rowNumber: i + 1, record: Object.freeze(record) });
    }
    values = null;
    this._bump(false);
    return this.cache.set(this.def.tab, { header, rows });
  }

  /** Tells kept calculated results that this tab's data moved on (auth tabs don't affect them). */
  _bump(write) {
    if (this.def.store !== 'auth' && this.cache.bump) this.cache.bump(write);
  }

  _drop() {
    this.cache.invalidate(this.def.tab);
    this._bump(true);
  }

  /**
   * The row to change, with its values read fresh from the sheet. The kept copy is used only to find where
   * the row is; the row itself is always re-read, so the version check and the "before" values are current.
   * If the row has moved (rows inserted or sorted in Google Sheets), the whole tab is re-read once.
   */
  async _loadForWrite(id) {
    const key = clean(id);
    if (!key) throw new ValidationError('An ID is required');
    for (const fresh of [false, true]) {
      const table = await this._load({ fresh });
      this._assertSystemColumns(table.header);
      const hits = table.rows.filter((r) => clean(r.record[this.def.idColumn]) === key);
      if (hits.length > 1) throw new ConfigError(`Duplicate ID ${key} found in ${this.def.tab}`);
      if (hits.length === 0) { if (fresh) throw new NotFoundError(); continue; }
      const live = await this._readRow(table, hits[0].rowNumber);
      if (clean(live[this.def.idColumn]) !== key) { if (fresh) throw new ConflictError('The sheet was rearranged while saving. Reload and try again.'); continue; }
      if (isTrue(live.Is_Deleted)) throw new NotFoundError();
      return { table, hit: { rowNumber: hits[0].rowNumber, record: live } };
    }
    throw new NotFoundError();
  }

  async _readRow(table, rowNumber) {
    const cells = (await this.client.getValues(rowRange(this.def.tab, rowNumber, table.header.length)))[0] || [];
    const record = {};
    table.header.forEach((h, c) => { if (h) record[h] = cells[c] === undefined ? '' : cells[c]; });
    if (record.Version === '') record.Version = 1;
    return record;
  }

  async _writeRow(table, hit, record) {
    const range = rowRange(this.def.tab, hit.rowNumber, table.header.length);
    await this.client.updateRange(range, [table.header.map((h) => sanitizeCell(record[h]))]);
    this._keep(table, hit.rowNumber, record);
  }

  /** Puts a just-written row into the kept copy (as the sheet will read it back), instead of dropping the copy. */
  _keep(table, rowNumber, record) {
    const cached = this.cache.get(this.def.tab);
    if (!cached || cached !== table) { this._drop(); return; }
    const stored = {};
    table.header.forEach((h) => { if (h) stored[h] = readBack(record[h]); });
    Object.freeze(stored);
    const at = table.rows.findIndex((r) => r.rowNumber === rowNumber);
    if (at >= 0) table.rows[at] = { rowNumber, record: stored };
    else table.rows.push({ rowNumber, record: stored });
    table.active = null;
    this._bump(true);
  }

  _project(header, source) {
    const out = {};
    for (const h of header) if (h) out[h] = source[h] === undefined ? '' : source[h];
    return out;
  }

  _expectedVersion(ctx) {
    const v = Number(ctx.expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw new ValidationError('expectedVersion is required');
    return v;
  }

  _checkFields(data, allowed = this.allowedFields) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('A record object is required');
    }
    const unknown = Object.keys(data).filter((k) => !allowed.has(k));
    if (unknown.length) throw new ValidationError('Unknown or read-only fields', { fields: unknown });
  }

  /**
   * 30 Dec 2026: why an entry dated `date` cannot be added now (locked month or a bill in approval), or null.
   * Used by the file imports, which skip such rows instead of stopping.
   */
  async closedReason(date) {
    try { await this._assertOpen(date); return null; } catch (err) { if (err instanceof ValidationError) return err.message; throw err; }
  }

  /** Refuses a change to a record dated in a locked month (Admin › Month lock). */
  async _assertOpen(...dates) {
    if (!this.monthLocked) return;
    for (const d of dates) {
      const v = String(d ?? '').trim();
      let ym = '';
      const iso = /^(\d{4})-(\d{2})/.exec(v);
      const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(v);
      let full = '';
      if (iso) { ym = `${iso[1]}-${iso[2]}`; full = /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : ''; } else if (dmy) { ym = `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}`; full = `${ym}-${String(dmy[1]).padStart(2, '0')}`; }
      if (!ym) continue;
      const bill = this.billLocked ? await this.billLocked(ym, this.entity, full) : null;
      if (bill) {
        const [y, m] = ym.split('-').map(Number);
        const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        const where = bill.Stage === 'Approved' ? 'is approved' : 'has been sent for approval';
        if (this.entity === 'duties') {
          throw new ValidationError(`The duty plan for the week of ${bill.Month} ${where} – it cannot be changed. Ask an approver to send it back (or an Admin to reopen it) first.`,
            { fields: { [this.def.dateColumn]: 'this week\'s plan is in approval' } });
        }
        throw new ValidationError(`The ${name} bill for this module ${where} – its entries cannot be added, changed or deleted. Ask an approver to send it back (or an Admin to reopen it) first.`,
          { fields: { [this.def.dateColumn]: 'this month\'s bill is in approval' } });
      }
      if (await this.monthLocked(ym)) {
        const [y, m] = ym.split('-').map(Number);
        const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        throw new ValidationError(`${name} is locked – entries of a locked month cannot be added, changed or deleted. An Admin can open it in Admin › Month lock.`,
          { fields: { [this.def.dateColumn]: 'this month is locked' } });
      }
    }
  }

  _assertWritable() {
    if (!WRITABLE_KINDS.has(this.def.kind)) throw new ConfigError(`${this.def.tab} is read-only`);
  }

  _assertHeader(header) {
    const named = header.filter(Boolean);
    const dupes = named.filter((h, i) => named.indexOf(h) !== i);
    if (dupes.length) throw new ConfigError(`Duplicate column names in ${this.def.tab}: ${[...new Set(dupes)].join(', ')}`);
    if (this.def.idColumn && !header.includes(this.def.idColumn)) {
      throw new ConfigError(`${this.def.tab} row 1 has no "${this.def.idColumn}" column`);
    }
  }

  _assertSystemColumns(header) {
    const missing = SYSTEM_COLUMNS.filter((c) => !header.includes(c));
    if (missing.length) {
      throw new ConfigError(`${this.def.tab} is missing system columns: ${missing.join(', ')}`);
    }
  }

  _assertHeaderHas(header, fields) {
    const missing = fields.filter((f) => !header.includes(f));
    if (missing.length) throw new ConfigError(`${this.def.tab} row 1 is missing: ${missing.join(', ')}`);
  }

  async _audit(action, recordId, before, after, ctx) {
    if (!this.audit || this.def.audit === false) return;
    await this.audit.record({
      action, entity: this.entity, recordId, before, after,
      userId: ctx.userId, requestId: ctx.requestId,
    });
  }
}

module.exports = { Repository };
