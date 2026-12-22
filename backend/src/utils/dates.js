'use strict';

/**
 * Date helpers. All business dates and audit timestamps are in India Standard
 * Time (UTC+05:30, no daylight saving), regardless of the server's own timezone.
 */
const IST_OFFSET_MINUTES = 330;

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** ISO-8601 timestamp in IST, e.g. "2026-12-21T21:05:09+05:30". */
function toIstIso(date = new Date()) {
  const d = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`;
}

/** Calendar date in IST, e.g. "2026-12-21". */
function toIstDate(date = new Date()) {
  return toIstIso(date).slice(0, 10);
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Two-digit years (19-May-16): 00–(this year) → 2000s, otherwise 1900s. */
function fullYear(y) {
  if (y.length === 4) return Number(y);
  const yy = Number(y);
  return yy <= new Date().getUTCFullYear() % 100 ? 2000 + yy : 1900 + yy;
}

function validYmd(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Turns a business date as it may appear in the sheet into "YYYY-MM-DD".
 * Understands 2026-12-21, 21-Dec-2026, 21-Dec-26, 21 Dec 2026, 21/12/2026 and 21-12-2026
 * (day first, as used in India). Returns '' for blank and null if unreadable.
 */
function normalizeDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const s = String(value).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/.exec(s);
  let y; let mo; let d;
  if (m) { [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]; } else {
    m = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{4}|\d{2})$/.exec(s);
    if (m && MONTHS[m[2].toLowerCase()]) { [y, mo, d] = [fullYear(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])]; } else {
      m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
      if (!m) return null;
      [y, mo, d] = [Number(m[3]), Number(m[2]), Number(m[1])];
    }
  }
  if (!validYmd(y, mo, d)) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

module.exports = { toIstIso, toIstDate, normalizeDate, IST_OFFSET_MINUTES };
