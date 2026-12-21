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

module.exports = { toIstIso, toIstDate, IST_OFFSET_MINUTES };
