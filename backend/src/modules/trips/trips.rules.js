'use strict';

const { normalizeDate } = require('../../utils/dates');

/**
 * Trip rules shared by data entry and the import.
 *
 * NO DUPLICATE TRIPS. A vehicle's odometer only moves forward, so two trips of
 * the same vehicle can never cover the same KM. A trip whose Start KM → Closing KM
 * overlaps another trip of that vehicle is refused:
 *   - same date and same KM            → "already entered" (a true duplicate)
 *   - any other overlap                → "KM overlaps" (a re-entry with a wrong
 *                                        date, or a typing mistake in the KM)
 * Trips that touch end-to-start (morning closes at 1,250, evening starts at 1,250)
 * are fine.
 */

const MAX_TRIP_KM = 3000;

/** Vehicles are matched on Vehicle_ID, or the number with spaces/case ignored (old rows). */
const vehicleKey = (r) => {
  const no = String(r.Vehicle_No || '').toUpperCase().replace(/[\s.\-_/]+/g, '');
  return no ? `NO:${no}` : `ID:${String(r.Vehicle_ID || '').trim()}`;
};

const toNum = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

/** Plain shape used for comparisons. */
function kmOf(r) {
  return {
    id: r.Trip_ID, date: normalizeDate(r.Trip_Date) || '', start: toNum(r.Start_KM), close: toNum(r.Closing_KM),
  };
}

/** Index of active trips per vehicle, each list sorted by Start KM. */
function buildIndex(rows) {
  const index = new Map();
  for (const r of rows) {
    const t = kmOf(r);
    if (t.start === null || t.close === null) continue;
    const k = vehicleKey(r);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(t);
  }
  for (const list of index.values()) list.sort((a, b) => a.start - b.start || a.close - b.close);
  return index;
}

function addToIndex(index, r) {
  const t = kmOf(r);
  const k = vehicleKey(r);
  if (!index.has(k)) index.set(k, []);
  const list = index.get(k);
  let i = list.length;
  while (i > 0 && list[i - 1].start > t.start) i -= 1;
  list.splice(i, 0, t);
}

/** First trip in `list` whose KM range overlaps [start, close], or null. */
function findOverlap(list, start, close) {
  if (!list) return null;
  for (const t of list) {
    if (t.start >= close) break; // sorted by start: nothing further can overlap
    if (start < t.close && t.start < close) return t;
  }
  return null;
}

/**
 * Checks a trip against the other active trips.
 * Returns null when fine, or { kind: 'duplicate'|'overlap', clash } when refused.
 */
function checkClash(index, trip) {
  const t = kmOf(trip);
  const clash = findOverlap(index.get(vehicleKey(trip)), t.start, t.close);
  if (!clash) return null;
  const same = clash.date === t.date && clash.start === t.start && clash.close === t.close;
  return { kind: same ? 'duplicate' : 'overlap', clash };
}

/**
 * Odometer and date must move together: a trip with lower KM cannot be on a
 * later date, and one with higher KM cannot be on an earlier date. Returns the
 * neighbouring trip that disagrees, or null.
 */
function checkDateOrder(index, trip) {
  const t = kmOf(trip);
  const list = index.get(vehicleKey(trip)) || [];
  let before = null;
  let after = null;
  for (const o of list) {
    if (o.close <= t.start && (!before || o.close > before.close)) before = o;
    if (o.start >= t.close && (!after || o.start < after.start)) after = o;
  }
  if (before && before.date && before.date > t.date) return { side: 'before', other: before };
  if (after && after.date && after.date < t.date) return { side: 'after', other: after };
  return null;
}

const fmtKm = (n) => Number(n).toLocaleString('en-IN');
const fmtDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
  if (!m) return ymd || '';
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return `${m[3]}-${mon}-${m[1]}`;
};

function clashMessage({ kind, clash }) {
  const where = `${clash.id || 'another trip'} (${fmtDate(clash.date)}, KM ${fmtKm(clash.start)} → ${fmtKm(clash.close)})`;
  return kind === 'duplicate'
    ? `This trip is already entered as ${where}.`
    : `These KM overlap ${where}. A vehicle cannot run the same KM twice — check the Start and Closing KM.`;
}

module.exports = {
  MAX_TRIP_KM, vehicleKey, toNum, kmOf, buildIndex, addToIndex, findOverlap, checkClash, checkDateOrder,
  clashMessage, fmtDate, fmtKm,
};
