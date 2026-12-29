'use strict';

/**
 * Fleet MIS formulas – small pure functions, each unit-tested (tests/mis.formulas.test.js).
 * Every ratio returns null ("N/A" on screen) when its denominator is zero or missing.
 * Fleet figures are always sum ÷ sum, never an average of vehicle ratios.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => {
  if (isNum(v)) return v;
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const round2 = (n) => (isNum(n) ? Math.round(n * 100) / 100 : n);

/** a ÷ b, or null when b is zero / missing (or a is missing). */
function ratio(a, b) {
  const x = num(a); const y = num(b);
  if (x === null || y === null || y === 0) return null;
  return x / y;
}
/** a ÷ b × 100, or null. */
function percent(a, b) {
  const r = ratio(a, b);
  return r === null ? null : r * 100;
}
/** (actual − base) ÷ base × 100 – change from last period, or budget variance. */
function change(actual, base) {
  const a = num(actual); const b = num(base);
  if (a === null || b === null || b === 0) return null;
  return ((a - b) / b) * 100;
}

const dayMs = 86400000;
const toDay = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Days from `from` to `to`, both counted (0 when to is before from). */
function daysBetween(from, to) {
  if (!from || !to || to < from) return 0;
  return Math.round((toDay(to) - toDay(from)) / dayMs) + 1;
}
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * How many months a period covers, part months counted by days: 1 Apr – 15 Apr = 0.5 (of a 30-day month).
 * Monthly costs (EMI, salaries) and yearly costs ÷ 12 (insurance, road tax, permit) are multiplied by this,
 * so a yearly cost is spread evenly across its months.
 */
function monthsCovered(from, to) {
  if (!from || !to || to < from) return 0;
  let total = 0;
  let y = Number(from.slice(0, 4)); let m = Number(from.slice(5, 7));
  for (;;) {
    const mStart = `${y}-${String(m).padStart(2, '0')}-01`;
    const dim = daysInMonth(y, m);
    const mEnd = `${y}-${String(m).padStart(2, '0')}-${String(dim).padStart(2, '0')}`;
    if (mStart > to) break;
    const a = from > mStart ? from : mStart; const b = to < mEnd ? to : mEnd;
    total += daysBetween(a, b) / dim;
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return total;
}

/** The months a period touches, each with the share of it inside the period (by days): [{ month: '2026-11', share: 0.5 }]. */
function monthParts(from, to) {
  const out = [];
  if (!from || !to || to < from) return out;
  let y = Number(from.slice(0, 4)); let m = Number(from.slice(5, 7));
  for (;;) {
    const mm = String(m).padStart(2, '0');
    const dim = daysInMonth(y, m);
    const mStart = `${y}-${mm}-01`; const mEnd = `${y}-${mm}-${String(dim).padStart(2, '0')}`;
    if (mStart > to) break;
    const a = from > mStart ? from : mStart; const b = to < mEnd ? to : mEnd;
    out.push({ month: `${y}-${mm}`, share: daysBetween(a, b) / dim, end: mEnd });
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** Fixed cost of one vehicle per month: EMI / lease / hire + (insurance + road tax + permit) ÷ 12. */
function vehicleMonthlyFixed(v) {
  const emi = num(v.EMI_Lease_Monthly) || 0;
  const yearly = (num(v.Insurance_Annual_Cost) || 0) + (num(v.Road_Tax_Annual_Cost) || 0) + (num(v.Permit_Annual_Cost) || 0);
  return emi + yearly / 12;
}
/** Employee cost of one driver per month: salary + benefits. */
function driverMonthly(d) {
  return (num(d.Monthly_Salary) || 0) + (num(d.Monthly_Benefits) || 0);
}

/**
 * Full-to-full KM per litre: KM between two full-tank fills ÷ every litre added after the first one up to and including
 * the second (top-ups in between count). With from / to, only stretches that end inside the period count; a stretch
 * may start before it. Skipped (28 Dec 2026): a backwards odometer, a run above MAX_FILL_GAP_KM (missed fill) and a
 * full fill without an odometer – each starts a new stretch. A second bill at the same odometer joins its stretch.
 */
function fullTankKmpl(fills, from = '', to = '') {
  const day = (f) => String(f.d || f.date || '');
  const list = fills.filter((f) => num(f.litres) > 0).slice()
    .sort((a, b) => day(a).localeCompare(day(b)) || (num(a.km) || 0) - (num(b.km) || 0));
  let km = 0; let litres = 0; let windows = 0;
  let open = null; let added = 0; let last = null; // last = the stretch just counted (for a second bill at the same fill)
  for (const f of list) {
    const odo = num(f.km);
    if (open !== null && odo !== null && odo === open && last) { litres += num(f.litres); continue; }
    if (open !== null) added += num(f.litres);
    if (!f.full) continue;
    if (odo === null) { open = null; added = 0; last = null; continue; }
    const run = open === null ? null : odo - open;
    const inPeriod = (!from || day(f) >= from) && (!to || day(f) <= to);
    last = null;
    if (run !== null && run > 0 && run <= MAX_FILL_GAP_KM && inPeriod) { km += run; litres += added; windows += 1; last = true; }
    open = odo; added = 0;
  }
  return { km, litres: round2(litres), windows, kmpl: windows ? ratio(km, litres) : null };
}

/** The longest believable run between two fuel fills; more than this is a missed fill or a wrong odometer entry. */
const MAX_FILL_GAP_KM = 1500;
/**
 * KM per litre from the odometer on the fuel bills: for every fill dated in [from, to], KM since the fill before it
 * and the litres added over that run. It does not depend on trips being entered. A backwards odometer or a gap above
 * MAX_FILL_GAP_KM is skipped together with its litres; fills without an odometer add their litres to the next run.
 */
function odometerKmpl(fills, from, to) {
  const list = fills.filter((f) => num(f.litres) > 0).slice()
    .sort((a, b) => String(a.d).localeCompare(String(b.d)) || (num(a.km) || 0) - (num(b.km) || 0));
  let km = 0; let litres = 0; let windows = 0;
  let open = null; let added = 0; let counted = false;
  for (const f of list) {
    added += num(f.litres);
    const odo = num(f.km);
    if (!odo) continue;
    const run = open === null ? null : odo - open;
    if (run === 0) { if (counted) litres += added; } // a second bill at the same fill
    else {
      counted = run !== null && run > 0 && run <= MAX_FILL_GAP_KM && f.d >= from && f.d <= to;
      if (counted) { km += run; litres += added; windows += 1; }
    }
    open = odo; added = 0;
  }
  return { km, litres: round2(litres), windows, kmpl: windows ? ratio(km, litres) : null };
}

/** Expected litres = KM ÷ benchmark KM per litre. */
function expectedLitres(km, benchmark) { return ratio(km, benchmark); }
/** Excess fuel cost = (actual litres − expected litres) × average rate. Negative = saving. */
function excessFuelCost(actualLitres, expected, avgRate) {
  const a = num(actualLitres); const e = num(expected); const r = num(avgRate);
  if (a === null || e === null || r === null) return null;
  return (a - e) * r;
}

/**
 * Days a vehicle was in the workshop inside [from, to], from maintenance bills with Workshop_In / Workshop_Out.
 * A bill with an in date and no out date counts only that day. Overlapping bills are not double-counted.
 */
function repairDays(bills, from, to) {
  const days = new Set();
  for (const b of bills) {
    const a = b.in; if (!a) continue;
    const z = b.out && b.out >= a ? b.out : a;
    const s = a > from ? a : from; const e = z < to ? z : to;
    if (e < s) continue;
    for (let t = toDay(s); t <= toDay(e); t += dayMs) days.add(isoOf(t));
  }
  return days.size;
}

/**
 * The part of an amount that falls in [from, to] when it is spread evenly over `months` months starting with the
 * month of `startDate` (a yearly insurance bill paid in April with months = 12 → 1/12 in each month Apr–Mar).
 * Part months count by days. months ≤ 1 → the whole amount on its date.
 */
function spreadAmount(amount, startDate, months, from, to) {
  const a = num(amount) || 0;
  const n = Math.max(1, Math.round(num(months) || 1));
  if (!a || !startDate) return 0;
  if (n === 1) return startDate >= from && startDate <= to ? a : 0;
  let y = Number(startDate.slice(0, 4)); let m = Number(startDate.slice(5, 7));
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const ms = `${y}-${String(m).padStart(2, '0')}-01`;
    const me = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
    total += (a / n) * monthsCovered(from > ms ? from : ms, to < me ? to : me);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return total;
}

/** Tyre cost per KM = (tyre cost + retread cost) ÷ KM run by the tyre (removed KM, or the vehicle's latest KM, − fitted KM). */
function tyreCostPerKm(t, latestKm) {
  const fitted = num(t.Fitted_KM);
  const end = num(t.Removed_KM) ?? num(latestKm);
  const km = fitted !== null && end !== null && end > fitted ? end - fitted : null;
  const cost = (num(t.Tyre_Cost) || 0) + (num(t.Retread_Cost) || 0);
  return { km, cost, costPerKm: km ? cost / km : null };
}

/** Availability % = (total days − repair days) ÷ total days × 100. */
function availability(totalDays, repair) { return percent((num(totalDays) || 0) - (num(repair) || 0), totalDays); }

module.exports = {
  num, round2, ratio, percent, change, daysBetween, monthsCovered,
  MAX_FILL_GAP_KM, vehicleMonthlyFixed, driverMonthly, fullTankKmpl, odometerKmpl, expectedLitres, excessFuelCost, repairDays, availability, spreadAmount, tyreCostPerKm,
  monthParts,
};
