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

/**
 * Trips of one vehicle whose KM range starts inside an earlier trip's range (touching end-to-start is fine), for the
 * Data clean-up list. kind: 'repeat' = same date, KM, driver, route and shift (entered twice);
 * 'same-km' = same KM on another day or shift (one of them has copied KM); 'partly' = the ranges partly overlap
 * (a typing slip). Newest first.
 */
function kmOverlapPairs(rows) {
  const byVehicle = new Map();
  for (const r of rows) {
    const t = kmOf(r);
    if (t.start === null || t.close === null || t.close <= t.start) continue;
    const k = vehicleKey(r);
    if (!byVehicle.has(k)) byVehicle.set(k, []);
    byVehicle.get(k).push({ ...t, r });
  }
  const pick = (x) => ({
    id: x.id, date: x.date, start: x.start, close: x.close, km: x.close - x.start, driver: String(x.r.Driver_Name || '').trim(),
    route: String(x.r.Route_Name || '').trim(), shift: String(x.r.Shift || '').trim(),
  });
  const same = (a, b, f) => String(a.r[f] || '').trim().toUpperCase() === String(b.r[f] || '').trim().toUpperCase();
  const out = [];
  for (const list of byVehicle.values()) {
    list.sort((a, b) => a.start - b.start || a.close - b.close);
    // One line per trip that starts inside an earlier trip's KM (compared with the earlier trip reaching furthest),
    // so one badly typed trip does not fill the list with every trip it covers.
    let far = null;
    for (const b of list) {
      if (far && b.start < far.close) {
        const a = far;
        const sameKm = a.start === b.start && a.close === b.close;
        const repeat = sameKm && a.date === b.date && same(a, b, 'Driver_Name') && same(a, b, 'Route_Name') && same(a, b, 'Shift');
        const [x, y] = a.id <= b.id ? [a, b] : [b, a];
        out.push({
          vehicle: String(a.r.Vehicle_No || a.r.Vehicle_ID || '').trim(),
          kind: repeat ? 'repeat' : sameKm ? 'same-km' : 'partly',
          overlapKm: Math.min(a.close, b.close) - Math.max(a.start, b.start),
          a: pick(x), b: pick(y),
        });
      }
      if (!far || b.close > far.close) far = b;
    }
  }
  return out.sort((p, q) => (q.b.date > p.b.date ? 1 : q.b.date < p.b.date ? -1 : 0) || p.vehicle.localeCompare(q.vehicle));
}

module.exports = {
  kmOverlapPairs,
  MAX_TRIP_KM, vehicleKey, toNum, kmOf, buildIndex, addToIndex, findOverlap, checkClash, checkDateOrder,
  clashMessage, fmtDate, fmtKm,
};
