'use strict';

const { collapse, toNum, round2 } = require('../expenses/expense.common');
const { normalizeDate } = require('../../utils/dates');
const { toTime24 } = require('../trips/trips.insights');

/**
 * Overtime rules come from OT_Slab_Master. Nothing is hard-coded per slab: each rule is read from
 * its own words, so a new slab or a changed rate works without a code change.
 *
 *   OT_Rate "₹ 75.00"                    → rate 75
 *   Rate_Type "Per Trip / Per Night Trip / Per Meal (BF/LU/DI)" → amount = rate × quantity
 *   Rate_Type "One Day Salary"           → amount = the driver's day salary (typed on the entry)
 *   Rate_Type "Maximum Cap"              → the cap (₹400), not an entry rule
 *   Category "Up to 50 KM" / "Above 50 KM" → the trip KM must be in that band
 *   Category "… Beyond 8 per Day"        → only loads above 8 are paid (quantity = loads that day)
 *   From_Hours "19:30"                   → the vehicle must start at or after that time
 *   Remarks "Max OT cap"                 → counts towards the daily cap
 *   Remarks "No OT if vehicle reaches factory before 8.30 PM" → back-at-factory time must be 20:30 or later
 *
 * Cap (owner's decision, 23 Dec 2026): per driver per day, all capped rules together are limited to
 * ₹400 or the driver's day salary, whichever is higher.
 */

const MORNING_CUTOFF = 6 * 60; // a time before 06:00 belongs to the night that started the evening before

/** "22:30" → minutes on a night clock (00:30 → 24:30, so after-midnight times sort after the evening). */
function nightMinutes(hhmm) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(collapse(hhmm));
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return mins < MORNING_CUTOFF ? mins + 24 * 60 : mins;
}

const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(collapse(v));

function slabInfo(s) {
  const category = collapse(s.OT_Category);
  const type = collapse(s.Rate_Type);
  const remarks = collapse(s.Remarks);
  const up = /up to (\d+)\s*km/i.exec(category);
  const above = /above (\d+)\s*km/i.exec(category);
  const beyond = /beyond (\d+)/i.exec(category);
  const back = /reaches factory before (\d{1,2})[.:](\d{2})\s*(am|pm)?/i.exec(remarks);
  let backAfter = null;
  if (back) {
    let hh = Number(back[1]);
    if ((back[3] || 'pm').toLowerCase() === 'pm' && hh < 12) hh += 12;
    backAfter = `${String(hh).padStart(2, '0')}:${back[2]}`;
  }
  const isCap = /maximum cap/i.test(type);
  const salary = /one day salary/i.test(type);
  let unit = 'trips';
  if (/meal/i.test(type)) unit = 'meals';
  else if (/night trip/i.test(type)) unit = 'night trips';
  else if (beyond) unit = 'loads';
  return {
    id: collapse(s.Slab_ID),
    category,
    rateType: type,
    rate: toNum(s.OT_Rate),
    remarks,
    salary,
    isCap,
    capped: !isCap && /max(imum)? ot cap/i.test(remarks),
    kmMax: up ? Number(up[1]) : null,
    kmAbove: above ? Number(above[1]) : null,
    beyond: beyond ? Number(beyond[1]) : null,
    from: toTime24(s.From_Hours) || null,
    backAfter,
    unit,
    maxQty: unit === 'meals' ? 3 : unit === 'loads' ? 40 : unit === 'night trips' ? 3 : 10,
    status: collapse(s.Status) || 'Active',
    effectiveFrom: normalizeDate(collapse(s.Effective_From)) || '',
    effectiveTo: normalizeDate(collapse(s.Effective_To)) || '',
  };
}

const inForce = (slab, date) => slab.status.toLowerCase() === 'active'
  && (!slab.effectiveFrom || date >= slab.effectiveFrom) && (!slab.effectiveTo || date <= slab.effectiveTo);

/**
 * Checks one entry against its rule and works out the amount.
 * e = { date, km, start, back, quantity, salary }. Returns { amount, paidQty, quantity } or { errors }.
 */
function priceEntry(slab, e) {
  const errors = {};
  if (slab.isCap) return { errors: { Applied_Slab_ID: 'is the cap, not an overtime rule' } };
  if (!inForce(slab, e.date)) return { errors: { Applied_Slab_ID: 'is not in force on this date' } };
  if (slab.kmMax !== null || slab.kmAbove !== null) {
    if (e.km === null || e.km === undefined) errors.Trip_KM = 'is needed for this rule';
    else if (slab.kmMax !== null && e.km > slab.kmMax) errors.Trip_KM = `must be ${slab.kmMax} KM or less for this rule – pick the "Above ${slab.kmMax} KM" rule`;
    else if (slab.kmAbove !== null && e.km <= slab.kmAbove) errors.Trip_KM = `must be above ${slab.kmAbove} KM for this rule – pick the "Up to ${slab.kmAbove} KM" rule`;
  }
  if (slab.from) {
    if (!e.start) errors.Start_Time = `(in time) is needed – this rule is for duty starting at ${slab.from} or later`;
    else if (nightMinutes(e.start) < nightMinutes(slab.from)) errors.Start_Time = `In time must be ${slab.from} or later for this rule`;
  }
  if (slab.backAfter) {
    if (!e.back) errors.Back_Time = '(out time) is needed for this rule – the time the vehicle reached the factory';
    else if (nightMinutes(e.back) < nightMinutes(slab.backAfter)) errors.Back_Time = `No OT: out time is before ${slab.backAfter} (vehicle reached the factory too early)`;
  }
  let quantity = e.quantity === null || e.quantity === undefined ? 1 : e.quantity;
  if (slab.salary) quantity = 1;
  if (!Number.isInteger(quantity) || quantity < 1) errors.Quantity = 'must be a whole number, 1 or more';
  else if (quantity > slab.maxQty) errors.Quantity = `must be at most ${slab.maxQty}`;
  let paidQty = quantity;
  if (slab.beyond !== null && !errors.Quantity) {
    paidQty = quantity - slab.beyond;
    if (paidQty < 1) errors.Quantity = `OT is only for loads beyond ${slab.beyond} – type the total loads that day`;
  }
  if (slab.salary && !(e.salary > 0)) errors.Day_Salary = 'is needed – this rule pays one day salary';
  if (!slab.salary && !(slab.rate > 0)) errors.Applied_Slab_ID = 'has no rate in OT_Slab_Master';
  if (Object.keys(errors).length) return { errors };
  const rate = slab.salary ? e.salary : slab.rate;
  return { quantity, paidQty, rate, amount: round2(rate * paidQty) };
}

/**
 * Payable per driver per day (approved entries only): capped rules together are limited to
 * max(cap, highest day salary typed that day); other rules (outstation night OT, food) are added in full.
 * rows: OT entries with Calculated_OT_Amount, Applied_Slab_ID, Day_Salary. slabs: Map id → slabInfo.
 */
function dailyPayable(rows, slabs, capAmount) {
  const days = new Map();
  for (const r of rows) {
    const key = `${r.Driver_ID || r.Driver_Name}|${r.OT_Date}`;
    if (!days.has(key)) days.set(key, { Driver_ID: r.Driver_ID, Driver_Name: r.Driver_Name, OT_Date: r.OT_Date, capped: 0, other: 0, salary: 0, entries: 0 });
    const d = days.get(key);
    const slab = slabs.get(r.Applied_Slab_ID);
    const amt = toNum(r.Calculated_OT_Amount) || 0;
    if (slab && slab.capped) d.capped += amt; else d.other += amt;
    d.salary = Math.max(d.salary, toNum(r.Day_Salary) || 0);
    d.entries += 1;
  }
  return [...days.values()].map((d) => {
    const cap = Math.max(capAmount || 0, d.salary);
    const allowed = cap > 0 ? Math.min(d.capped, cap) : d.capped;
    return {
      ...d,
      capped: round2(d.capped),
      other: round2(d.other),
      gross: round2(d.capped + d.other),
      cap: round2(cap),
      capCut: round2(d.capped - allowed),
      payable: round2(allowed + d.other),
    };
  });
}

module.exports = { slabInfo, priceEntry, dailyPayable, nightMinutes, inForce, isTime };
