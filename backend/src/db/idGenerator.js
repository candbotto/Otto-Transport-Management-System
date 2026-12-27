'use strict';

const { logger: defaultLogger } = require('../utils/logger');

const { quoteTab, rowRange } = require('./a1');
const { getTab } = require('../config/sheets.map');
const { ConfigError } = require('../utils/errors');
const { toIstIso } = require('../utils/dates');

const COUNTERS_LOCK = '__counters__';

function formatId(prefix, number, pad) {
  return `${prefix}-${String(number).padStart(pad, '0')}`;
}

/** Highest number already used for this prefix, e.g. ["VEH-0007","VEH-0012"] -> 12. */
function maxExistingNumber(ids, prefix) {
  const re = new RegExp(`^${prefix.replace(/[^A-Za-z0-9]/g, '')}-(\\d+)$`);
  let max = 0;
  for (const id of ids) {
    const m = re.exec(String(id || '').trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * Issues permanent IDs (VEH-0088, TRP-000001, …) from the "Counters" tab.
 *
 * - Runs under a single lock, so two saves can never get the same number.
 * - If a counter row does not exist yet, it starts after the highest ID
 *   already in the data tab (so existing VEH-0001…VEH-0087 are respected).
 * - If someone adds rows by hand in Google Sheets, the counter jumps past the
 *   highest existing ID instead of creating a duplicate.
 */
class IdGenerator {
  constructor({ client, lock, clock = () => new Date(), remember = false }) {
    this.client = client;
    this.lock = lock;
    this.clock = clock;
    this.def = getTab('counters');
    this.remember = remember;
    this.known = new Map(); // key → { index (row in Counters, 0 = header), next }
    this.pending = Promise.resolve();
  }

  /** Waits for counter writes still running in the background. */
  async flush() { await this.pending; }

  /** Next ID. With `count` > 1, reserves a block and returns the first ID of it. */
  async next(key, opts) {
    return formatId(opts.prefix, await this.reserve(key, { ...opts, count: 1 }), opts.pad);
  }

  /**
   * Reserves `count` consecutive numbers and returns the first one.
   * With `remember` (Cloudflare, 27 Dec 2026) the Counters row is read once; later numbers come from memory and the
   * new value is written in the background (in order). New IDs are also always above the highest ID in the tab
   * (`existingMax`), so a lost counter write can never give a duplicate.
   */
  async reserve(key, { prefix, pad, existingMax = 0, count = 1 }) {
    if (!Number.isInteger(count) || count < 1) throw new ConfigError('count must be a positive whole number');
    if (!prefix || !pad) throw new ConfigError(`No ID format configured for "${key}"`);
    return this.lock.run(COUNTERS_LOCK, async () => {
      const k = this.remember ? this.known.get(key) : null;
      if (k) {
        const number = Math.max(k.next, existingMax + 1);
        k.next = number + count;
        const row = [key, prefix, k.next, pad, toIstIso(this.clock())];
        this.pending = this.pending.then(() => this.client.updateRange(rowRange(this.def.tab, k.index + 1, this.def.columns.length), [row]))
          .catch((err) => { this.known.delete(key); defaultLogger.error('counter.write_failed', { key, error: err }); });
        return number;
      }
      let rows;
      try {
        rows = await this.client.getValues(`${quoteTab(this.def.tab)}!A:E`);
      } catch (err) {
        if (err && (err.status === 400 || err.code === 400)) {
          throw new ConfigError(`The "${this.def.tab}" tab is missing from the spreadsheet`);
        }
        throw err;
      }
      const header = rows[0] || [];
      const expected = this.def.columns;
      if (expected.some((c, i) => header[i] !== c)) {
        throw new ConfigError(`"${this.def.tab}" row 1 must be: ${expected.join(', ')}`);
      }

      const now = toIstIso(this.clock());
      const index = rows.findIndex((r, i) => i > 0 && String(r[0] || '').trim() === key);

      if (index === -1) {
        const number = existingMax + 1;
        await this.client.appendRow(this.def.tab, [key, prefix, number + count, pad, now]);
        if (this.remember) this.known.set(key, { index: rows.length, next: number + count });
        return number;
      }

      const stored = Number(rows[index][2]);
      if (!Number.isInteger(stored) || stored < 1) {
        throw new ConfigError(`Counter "${key}" has an invalid Next_Number`);
      }
      const number = Math.max(stored, existingMax + 1);
      await this.client.updateRange(rowRange(this.def.tab, index + 1, expected.length),
        [[key, prefix, number + count, pad, now]]);
      if (this.remember) this.known.set(key, { index, next: number + count });
      return number;
    });
  }
}

module.exports = { IdGenerator, formatId, maxExistingNumber };
