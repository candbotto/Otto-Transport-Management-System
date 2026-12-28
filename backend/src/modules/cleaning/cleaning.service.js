'use strict';

const { createDriverMatcher, signature } = require('../../utils/driverMatch');

const { toIstDate, toIstIso } = require('../../utils/dates');
const { quoteTab } = require('../../db/a1');
const { sanitizeCell } = require('../../db/sanitize');
const { AppError, ValidationError, NotFoundError } = require('../../utils/errors');
const { collapse, letters, toNum, anyDate, paginate, enteredFirst } = require('../expenses/expense.common');
const { keepRows } = require('../../db/remember');

/**
 * Daily cleaning check of each vehicle and its driver.
 *
 *   Date · Vehicle No · Driver Name · Route · Cleaning status · Alcohol check · Uniform   (each "OK" / "Not OK")
 *
 * A day is ELIGIBLE only when all three checks are OK.
 * One check per driver per day (no duplicates).
 *
 * Monthly cleaning amount, per driver:
 *   Daily rate     = Fixed amount (₹2,500 unless changed for the month) ÷ Working days entered for the month
 *   Payable amount = Daily rate × Eligible days (eligible days above the working days are not paid extra),
 *                    rounded to the nearest rupee.
 * Working days and the fixed amount for each month are kept in Cleaning_Working_Days.
 */
const STATUS = ['OK', 'Not OK'];
const CHECKS = ['Cleaning_Status', 'Alcohol_Check', 'Uniform_Check'];
const DEFAULT_FIXED_AMOUNT = 2500;
const SUMMARY_TAB = 'Cleaning_Monthly_Summary';
const SUMMARY_COLUMNS = ['Month', 'Driver_ID', 'Employee_ID', 'Driver_Name', 'Days_Checked', 'Cleaning_OK_Days', 'Alcohol_OK_Days',
  'Uniform_OK_Days', 'Eligible_Days', 'Working_Days', 'Monthly_Fixed_Amount', 'Daily_Rate', 'Payable_Amount', 'Generated_At'];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "ok", "Ok", "yes", "pass" → "OK"; "not ok", "no", "fail" → "Not OK"; anything else → null. */
function statusOf(v) {
  const s = collapse(v).toUpperCase().replace(/[^A-Z]/g, '');
  if (['OK', 'YES', 'Y', 'PASS', 'PASSED', 'GOOD', 'TRUE'].includes(s)) return 'OK';
  if (['NOTOK', 'NO', 'N', 'FAIL', 'FAILED', 'NOK', 'BAD', 'FALSE'].includes(s)) return 'Not OK';
  return null;
}
const isOk = (v) => statusOf(v) === 'OK';
const eligibleOf = (r) => CHECKS.every((c) => isOk(r[c]));
/** The driver a check belongs to: the master ID when known, else the name without spaces, dots or case. */
const driverKey = (r) => collapse(r.Driver_ID).toUpperCase() || `NAME:${signature(r.Driver_Name)}`;
const dupKey = (r) => `${anyDate(r.Cleaning_Date) || ''}|${driverKey(r)}`;
const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/** Days in the month that are not Sundays (only a suggestion; the working days entered are what count). */
function suggestedWorkingDays(month) {
  let n = 0;
  for (let d = 1; d <= daysInMonth(month); d += 1) {
    if (new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, d)).getUTCDay() !== 0) n += 1;
  }
  return n;
}

class DuplicateCleaningError extends AppError {
  constructor(other) {
    super(`This driver's check for ${other.Cleaning_Date} is already entered as ${other.Cleaning_ID}.`, {
      status: 409, code: 'DUPLICATE_ENTRY', details: { other: { Cleaning_ID: other.Cleaning_ID } },
    });
  }
}

/** Works out one month's payout from the checks of that month. */
function monthlySummary(month, checks, { workingDays, fixedAmount, drivers = [] }) {
  // Checks saved with a name only still get their Emp Id and bank account: strict name match to the Driver Master.
  const match = createDriverMatcher(drivers);
  const fixed = Number.isFinite(fixedAmount) ? fixedAmount : DEFAULT_FIXED_AMOUNT;
  const rate = workingDays > 0 ? fixed / workingDays : 0;
  const groups = new Map();
  for (const r of checks) {
    const k = driverKey(r);
    if (!groups.has(k)) groups.set(k, { r, names: new Map(), days: new Map() });
    const g = groups.get(k);
    g.names.set(r.Driver_Name, (g.names.get(r.Driver_Name) || 0) + 1);
    g.days.set(anyDate(r.Cleaning_Date), r); // one check a day (the rules already stop repeats)
  }
  const rows = [...groups.values()].map((g) => {
    const days = [...g.days.values()];
    const m = match(g.r.Driver_ID, [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0]);
    const id = m ? collapse(m.Driver_ID).toUpperCase() : collapse(g.r.Driver_ID).toUpperCase();
    const eligibleDays = days.filter(eligibleOf).length;
    const paidDays = workingDays > 0 ? Math.min(eligibleDays, workingDays) : 0;
    const failed = days.filter((d) => !eligibleOf(d)).map((d) => anyDate(d.Cleaning_Date)).sort();
    return {
      Month: month,
      Driver_ID: id,
      Employee_ID: m ? collapse(m.Employee_ID) : '',
      Bank_Acc_No: m ? collapse(m.Bank_Acc_No) : '',
      In_Master: Boolean(m),
      Driver_Name: m ? m.Driver_Name : [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0],
      Days_Checked: days.length,
      Cleaning_OK_Days: days.filter((d) => isOk(d.Cleaning_Status)).length,
      Alcohol_OK_Days: days.filter((d) => isOk(d.Alcohol_Check)).length,
      Uniform_OK_Days: days.filter((d) => isOk(d.Uniform_Check)).length,
      Eligible_Days: eligibleDays,
      Not_Eligible_Days: days.length - eligibleDays,
      Not_Eligible_Dates: failed,
      Working_Days: workingDays || '',
      Monthly_Fixed_Amount: fixed,
      Daily_Rate: Math.round(rate * 100) / 100,
      Payable_Amount: Math.round(rate * paidDays),
      Extra_Days_Not_Paid: Math.max(0, eligibleDays - paidDays),
    };
  }).sort((a, b) => b.Payable_Amount - a.Payable_Amount || String(a.Driver_Name).localeCompare(String(b.Driver_Name)));
  return {
    rows,
    totals: {
      drivers: rows.length,
      eligibleDrivers: rows.filter((r) => r.Eligible_Days > 0).length,
      fullDrivers: workingDays > 0 ? rows.filter((r) => r.Eligible_Days >= workingDays).length : 0,
      checks: rows.reduce((s, r) => s + r.Days_Checked, 0),
      eligibleDays: rows.reduce((s, r) => s + r.Eligible_Days, 0),
      payable: rows.reduce((s, r) => s + r.Payable_Amount, 0),
    },
  };
}

function createCleaningService({ db, clock = () => new Date() }) {
  const repo = db.repo('cleaning');
  const months = db.repo('cleaningMonths');
  const today = () => toIstDate(clock());

  const present = (r) => {
    const out = {
      ...r,
      Cleaning_Date: anyDate(r.Cleaning_Date) || String(r.Cleaning_Date || ''),
      Version: Number(r.Version) || null,
    };
    CHECKS.forEach((c) => { out[c] = statusOf(r[c]) || collapse(r[c]); });
    out.Eligible = eligibleOf(r) ? 'Yes' : 'No';
    return out;
  };

  async function build(input, { creating, current }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('A check object is required');
    const allowed = ['Cleaning_Date', 'Vehicle_ID', 'Driver_ID', 'Driver_Name', 'Route_ID', ...CHECKS, 'Remarks'];
    const errors = {};
    Object.keys(input).filter((k) => !allowed.includes(k)).forEach((k) => { errors[k] = 'is not allowed'; });
    const data = {};
    const has = (k) => input[k] !== undefined;

    if (has('Cleaning_Date')) {
      const d = anyDate(input.Cleaning_Date);
      if (!d) errors.Cleaning_Date = 'must be a valid date';
      else if (d > today()) errors.Cleaning_Date = 'cannot be in the future';
      else data.Cleaning_Date = d;
    } else if (creating) errors.Cleaning_Date = 'is required';

    for (const c of CHECKS) {
      if (has(c)) {
        const s = statusOf(input[c]);
        if (!s) errors[c] = 'choose OK or Not OK';
        else data[c] = s;
      } else if (creating) errors[c] = 'choose OK or Not OK';
    }
    for (const [k, max] of [['Driver_Name', 80], ['Remarks', 500]]) {
      if (!has(k)) continue;
      const s = collapse(input[k]);
      if (s.length > max) errors[k] = `must be at most ${max} characters`;
      else data[k] = k === 'Driver_Name' ? s.toUpperCase() : s;
    }
    for (const [k, entity] of [['Vehicle_ID', 'vehicles'], ['Driver_ID', 'drivers'], ['Route_ID', 'routes']]) {
      if (!has(k)) continue;
      const id = collapse(input[k]).toUpperCase();
      data[k] = id;
      if (!id) {
        if (k === 'Vehicle_ID') data.Vehicle_No = '';
        if (k === 'Route_ID') data.Route_Name = '';
        continue;
      }
      const rec = await db.repo(entity).findById(id);
      if (!rec) { errors[k] = 'does not match an existing record'; continue; }
      if (k === 'Vehicle_ID') data.Vehicle_No = rec.Vehicle_No;
      if (k === 'Driver_ID') data.Driver_Name = rec.Driver_Name;
      if (k === 'Route_ID') data.Route_Name = rec.Route_Name;
    }
    const m = { ...(current || {}), ...data };
    if (!collapse(m.Vehicle_ID) && !errors.Vehicle_ID) errors.Vehicle_ID = 'is required';
    if (!collapse(m.Driver_ID) && !collapse(m.Driver_Name) && !errors.Driver_ID) errors.Driver_ID = 'pick a driver';
    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
    data.Eligible = eligibleOf(m) ? 'Yes' : 'No';
    return { data, merged: m };
  }

  const guardFor = (merged) => async (others) => {
    const key = dupKey(merged);
    const other = others.find((r) => dupKey(r) === key);
    if (other) throw new DuplicateCleaningError(present(other));
  };

  async function monthSetting(month) {
    const rec = await months.findById(month);
    const wd = rec ? toNum(rec.Working_Days) : null;
    const fa = rec ? toNum(rec.Fixed_Amount) : null;
    return {
      month,
      workingDays: wd && wd > 0 ? wd : null,
      fixedAmount: fa !== null && fa >= 0 ? fa : DEFAULT_FIXED_AMOUNT,
      notes: rec ? collapse(rec.Notes) : '',
      saved: Boolean(rec && wd > 0),
      version: rec ? Number(rec.Version) || null : null,
      suggestedWorkingDays: suggestedWorkingDays(month),
      daysInMonth: daysInMonth(month),
    };
  }

  const checkMonth = (month) => {
    if (!MONTH_RE.test(String(month || ''))) throw new ValidationError('month must look like 2026-12', { fields: { month: 'must look like 2026-12' } });
    return String(month);
  };

  return {
    async list(query = {}) {
      let from = String(query.from || '');
      let to = String(query.to || '');
      if (query.month && MONTH_RE.test(query.month)) { from = `${query.month}-01`; to = `${query.month}-${String(daysInMonth(query.month)).padStart(2, '0')}`; }
      const text = collapse(query.q).toUpperCase();
      const all = await keepRows(db, 'cleaning', async () => (await repo.findAll()).map(present));
      const latestDate = all.reduce((m, r) => (r.Cleaning_Date > m ? r.Cleaning_Date : m), '');
      const rows = all.filter((r) => {
        if (from && r.Cleaning_Date < from) return false;
        if (to && r.Cleaning_Date > to) return false;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
        if (query.driverKey && driverKey(r) !== query.driverKey) return false;
        if (query.result === 'eligible' && r.Eligible !== 'Yes') return false;
        if (query.result === 'not-eligible' && r.Eligible === 'Yes') return false;
        if (query.failed && CHECKS.includes(query.failed) && isOk(r[query.failed])) return false;
        if (text && ![r.Cleaning_ID, r.Driver_Name, r.Vehicle_No, r.Route_Name, r.Remarks].some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      });
      if (query.sort === 'entered') rows.sort(enteredFirst('Cleaning_ID'));
      else rows.sort((a, b) => b.Cleaning_Date.localeCompare(a.Cleaning_Date) || String(b.Cleaning_ID).localeCompare(String(a.Cleaning_ID)));
      const summary = {
        checks: rows.length,
        eligible: rows.filter((r) => r.Eligible === 'Yes').length,
        cleaningNotOk: rows.filter((r) => !isOk(r.Cleaning_Status)).length,
        alcoholNotOk: rows.filter((r) => !isOk(r.Alcohol_Check)).length,
        uniformNotOk: rows.filter((r) => !isOk(r.Uniform_Check)).length,
        drivers: new Set(rows.map(driverKey)).size,
        vehicles: new Set(rows.map((r) => r.Vehicle_ID).filter(Boolean)).size,
      };
      return { ...paginate(rows.map((r) => ({ ...r, Driver_Key: driverKey(r) })), query), summary, latestDate };
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Check not found');
      return present(r);
    },

    async create(input, ctx = {}) {
      const { data, merged } = await build(input, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('Check not found');
      const { data, merged } = await build(body, { creating: false, current });
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },

    /**
     * Daily sheet: that day's trips (vehicle, driver, route), one line per driver, with any check already entered.
     */
    async day(date) {
      const d = anyDate(date);
      if (!d) throw new ValidationError('date must be a valid date', { fields: { date: 'must be a valid date' } });
      const done = new Map((await repo.findAll()).filter((r) => anyDate(r.Cleaning_Date) === d).map((r) => [driverKey(r), present(r)]));
      const lines = new Map();
      for (const t of await db.repo('trips').findAll()) {
        if (anyDate(t.Trip_Date) !== d || !t.Vehicle_ID) continue;
        const line = { Vehicle_ID: t.Vehicle_ID, Vehicle_No: t.Vehicle_No, Driver_ID: collapse(t.Driver_ID).toUpperCase(), Driver_Name: collapse(t.Driver_Name).toUpperCase(), Route_ID: collapse(t.Route_ID).toUpperCase(), Route_Name: t.Route_Name || '' };
        const k = driverKey(line);
        if (!letters(line.Driver_Name) && !line.Driver_ID) continue;
        if (!lines.has(k)) lines.set(k, line);
      }
      for (const [k, c] of done) if (!lines.has(k)) lines.set(k, { Vehicle_ID: c.Vehicle_ID, Vehicle_No: c.Vehicle_No, Driver_ID: c.Driver_ID, Driver_Name: c.Driver_Name, Route_ID: c.Route_ID, Route_Name: c.Route_Name });
      const list = [...lines.entries()].map(([k, l]) => ({ ...l, Driver_Key: k, check: done.get(k) || null }))
        .sort((a, b) => String(a.Vehicle_No).localeCompare(String(b.Vehicle_No)));
      return { date: d, lines: list, entered: done.size };
    },

    /** Saves several checks of one day at once (the daily sheet). Lines already entered are skipped. */
    async saveDay({ date, entries } = {}, ctx = {}) {
      const d = anyDate(date);
      if (!d) throw new ValidationError('date must be a valid date', { fields: { date: 'must be a valid date' } });
      if (d > today()) throw new ValidationError('date cannot be in the future', { fields: { date: 'cannot be in the future' } });
      if (!Array.isArray(entries) || !entries.length) throw new ValidationError('Mark at least one driver');
      if (entries.length > 500) throw new ValidationError('At most 500 lines at a time');
      const built = [];
      const problems = [];
      for (const [i, e] of entries.entries()) {
        try {
          const { data } = await build({ ...e, Cleaning_Date: d }, { creating: true });
          data.Entered_By_User_ID = ctx.userId || '';
          built.push(data);
        } catch (err) {
          problems.push({ line: i + 1, message: err.message, fields: err.details && err.details.fields });
        }
      }
      if (problems.length) throw new ValidationError(`${problems.length} line(s) need fixing`, { lines: problems });
      let skipped = 0;
      const result = await repo.bulkInsert(async (active) => {
        const seen = new Set(active.map(dupKey));
        const records = [];
        for (const r of built) {
          const k = dupKey(r);
          if (seen.has(k)) { skipped += 1; continue; }
          seen.add(k);
          records.push(r);
        }
        return { records };
      }, { ...ctx, auditNote: { source: `Cleaning daily sheet ${d}` } });
      return { date: d, saved: result.inserted.length, skipped, ids: result.inserted.map((r) => r.Cleaning_ID) };
    },

    /** Trip of that vehicle on that date (to fill driver and route on the form). */
    async suggest({ date, vehicle } = {}) {
      const d = anyDate(date);
      if (!d || !vehicle) return null;
      const trips = (await db.repo('trips').findAll()).filter((t) => anyDate(t.Trip_Date) === d && t.Vehicle_ID === vehicle);
      if (!trips.length) return null;
      const t = trips[0];
      return { Driver_ID: collapse(t.Driver_ID).toUpperCase(), Driver_Name: collapse(t.Driver_Name).toUpperCase(), Route_ID: collapse(t.Route_ID).toUpperCase(), Route_Name: t.Route_Name || '' };
    },

    async monthSetting(month) { return monthSetting(checkMonth(month)); },

    async listMonths() {
      return (await months.findAll()).map((r) => ({
        month: r.Month, workingDays: toNum(r.Working_Days), fixedAmount: toNum(r.Fixed_Amount) ?? DEFAULT_FIXED_AMOUNT, notes: collapse(r.Notes), version: Number(r.Version) || null,
      })).sort((a, b) => String(b.month).localeCompare(String(a.month)));
    },

    /** Sets the working days (and fixed amount) of a month. */
    async setMonth(month, input = {}, ctx = {}) {
      checkMonth(month);
      const errors = {};
      const wd = toNum(input.Working_Days);
      if (wd === null || !Number.isInteger(wd) || wd < 1 || wd > daysInMonth(month)) errors.Working_Days = `must be a whole number from 1 to ${daysInMonth(month)}`;
      const fa = input.Fixed_Amount === undefined || input.Fixed_Amount === '' ? DEFAULT_FIXED_AMOUNT : toNum(input.Fixed_Amount);
      if (fa === null || fa < 0 || fa > 100000) errors.Fixed_Amount = 'must be an amount from 0 to 1,00,000';
      const notes = collapse(input.Notes);
      if (notes.length > 200) errors.Notes = 'must be at most 200 characters';
      if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
      const data = { Working_Days: wd, Fixed_Amount: fa, Notes: notes };
      const current = await months.findById(month, { fresh: true });
      if (current) await months.update(month, data, { ...ctx, expectedVersion: Number(current.Version) });
      else await months.insert({ Month: month, ...data }, ctx);
      return monthSetting(month);
    },

    /** The monthly cleaning amount report for one month. */
    async summary(month) {
      checkMonth(month);
      const setting = await monthSetting(month);
      const checks = (await repo.findAll()).map(present).filter((r) => r.Cleaning_Date.startsWith(month));
      const drivers = await db.repo('drivers').findAll();
      const res = monthlySummary(month, checks, { workingDays: setting.workingDays, fixedAmount: setting.fixedAmount, drivers });
      return { ...setting, dailyRate: setting.workingDays ? Math.round((setting.fixedAmount / setting.workingDays) * 100) / 100 : null, ...res };
    },

    /** Every month that has checks: drivers, eligible days and amount payable. */
    async months() {
      const all = (await repo.findAll()).map(present);
      const byMonth = new Map();
      for (const r of all) {
        const m = r.Cleaning_Date.slice(0, 7);
        if (!MONTH_RE.test(m)) continue;
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(r);
      }
      const drivers = await db.repo('drivers').findAll();
      const settings = new Map((await this.listMonths()).map((s) => [s.month, s]));
      const out = [];
      for (const [m, checks] of byMonth) {
        const s = settings.get(m);
        const wd = s && s.workingDays > 0 ? s.workingDays : null;
        const fa = s ? s.fixedAmount : DEFAULT_FIXED_AMOUNT;
        const { totals } = monthlySummary(m, checks, { workingDays: wd, fixedAmount: fa, drivers });
        out.push({ month: m, workingDays: wd, fixedAmount: fa, ...totals, payable: wd ? totals.payable : null });
      }
      return out.sort((a, b) => b.month.localeCompare(a.month));
    },

    /** Writes a month's report into Cleaning_Monthly_Summary (that month's old rows are replaced). */
    async saveSummary(month, ctx = {}) {
      const rep = await this.summary(month);
      if (!rep.workingDays) throw new ValidationError(`Enter the working days for ${month} first`);
      const values = await db.client.getValues(`${quoteTab(SUMMARY_TAB)}!A:N`);
      const header = (values[0] || []).map(collapse);
      if (SUMMARY_COLUMNS.some((c, i) => header[i] !== c)) throw new ValidationError(`${SUMMARY_TAB} does not have the expected header row`);
      const keep = values.slice(1).filter((r) => collapse(String(r[0] || '').replace(/^'/, '')) !== month);
      const now = toIstIso(clock());
      const fresh = rep.rows.map((r) => SUMMARY_COLUMNS.map((c) => (c === 'Generated_At' ? now : r[c])));
      const out = [...keep, ...fresh].map((row) => SUMMARY_COLUMNS.map((_, i) => sanitizeCell(row[i] ?? '')));
      await db.client.clearRange(`${quoteTab(SUMMARY_TAB)}!A2:N`);
      if (out.length) await db.client.updateRange(`${quoteTab(SUMMARY_TAB)}!A2:N${out.length + 1}`, out);
      if (db.audit) {
        await db.audit.record({
          action: 'REPORT', entity: 'cleaningSummary', recordId: month, before: null,
          after: { drivers: rep.rows.length, payable: rep.totals.payable }, userId: ctx.userId, requestId: ctx.requestId,
        });
      }
      return { month, rows: fresh.length, payable: rep.totals.payable };
    },
  };
}

module.exports = { createCleaningService, monthlySummary, statusOf, suggestedWorkingDays, DEFAULT_FIXED_AMOUNT };
