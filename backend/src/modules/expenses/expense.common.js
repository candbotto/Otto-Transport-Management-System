'use strict';

const { normalizeDate } = require('../../utils/dates');

/** Shared helpers for expense modules (FASTag, food): vehicle matching, dates, paging, vehicle-wise totals. */

const plateKey = (v) => {
  let s = String(v || '').toUpperCase().replace(/[\s.\-_/]+/g, '');
  // "TN9CU2336" → "TN09CU2336" (a dropped zero in the district code)
  s = s.replace(/^([A-Z]{2})(\d)([A-Z])/, '$10$2$3');
  return s;
};
const letters = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
const collapse = (v) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
const toNum = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s₹]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const round2 = (n) => Math.round(n * 100) / 100;

/** Excel serial day numbers (45291) and the usual written dates → YYYY-MM-DD. */
function anyDate(v) {
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v || '').trim())) {
    const n = Number(v);
    if (n > 20000 && n < 80000) return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  return normalizeDate(String(v || '').trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/, ''));
}

/** "26/11/2026 23:59:02" or "28/01/2023 15:10" → "2026-11-26T23:59:02". */
function dateTimeIso(v) {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(collapse(v));
  if (!m) return null;
  const d = normalizeDate(`${m[1]}/${m[2]}/${m[3]}`);
  if (!d) return null;
  if (!m[4]) return d;
  return `${d}T${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}`;
}

async function vehicleLookup(db) {
  const map = new Map();
  for (const v of await db.repo('vehicles').findAll()) map.set(plateKey(v.Vehicle_No), v);
  return (plate) => map.get(plateKey(plate)) || null;
}

function paginate(rows, query, max = 500) {
  const limit = query.export === '1' ? 50000 : max;
  const pageSize = Math.min(Math.max(Number.parseInt(query.pageSize, 10) || 25, 1), limit);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(Number.parseInt(query.page, 10) || 1, 1), pages);
  return { data: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, pages, total: rows.length };
}

/**
 * Vehicle-wise totals, for vehicles in the vehicle master only, highest first.
 * `amountOf(r)` gives the expense of a row (0 for rows that are not an expense).
 * Rows not linked to a master vehicle are summed separately in `outside`.
 */
function byVehicle(rows, amountOf, countOf = () => 1) {
  const map = new Map();
  const outside = { rows: 0, amount: 0 };
  for (const r of rows) {
    const a = amountOf(r);
    if (!r.Vehicle_ID) { outside.rows += 1; outside.amount += a; continue; }
    if (!map.has(r.Vehicle_ID)) map.set(r.Vehicle_ID, { Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No || r.Vehicle_No_Snapshot, count: 0, amount: 0 });
    const g = map.get(r.Vehicle_ID);
    g.count += countOf(r);
    g.amount += a;
  }
  const list = [...map.values()].map((g) => ({ ...g, amount: round2(g.amount) })).sort((a, b) => b.amount - a.amount);
  return { list, outside: { rows: outside.rows, amount: round2(outside.amount) } };
}

/**
 * "Latest entered first": IDs are handed out in entry order (FUL-000123), so a higher number was entered later.
 * Use as rows.sort(enteredFirst('Fuel_ID')).
 */
const idNumber = (v) => Number(String(v || '').replace(/\D/g, '')) || 0;
const enteredFirst = (idCol) => (a, b) => idNumber(b[idCol]) - idNumber(a[idCol]);

module.exports = { enteredFirst, plateKey, letters, collapse, toNum, round2, anyDate, dateTimeIso, vehicleLookup, paginate, byVehicle };
