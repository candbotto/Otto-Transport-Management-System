'use strict';

const { limitRows, wantsMisOnly, scopeLabel } = require('../../config/mis-scope');

const { ValidationError, NotFoundError } = require('../../utils/errors');
const { collapse, toNum, round2, paginate, enteredFirst } = require('../expenses/expense.common');
const { buildEntry, DuplicateEntryError } = require('../expenses/expense.entry');
const { toIstDate } = require('../../utils/dates');
const { slabInfo, priceEntry, dailyPayable, isTime } = require('./overtime.rules');
const { toTime24 } = require('../trips/trips.insights');
const { keepRows } = require('../../db/remember');

/**
 * Overtime entries (OT_Transactions), priced from OT_Slab_Master.
 *
 * The operator picks the rule (slab) and types what it needs: KM, start time, back-at-factory time,
 * number of trips / loads / meals, or the day salary. The server checks the rule's conditions and
 * works out Applied_Rate and Calculated_OT_Amount; nobody types an amount.
 *
 * Every new or edited entry is "Pending" until an approver approves it (Approvals screen).
 * Approved entries are locked. Only approved entries count in Reports › Overtime, where the
 * daily cap (₹400 or one day salary, whichever is higher) is applied per driver per day.
 */
const ENTRY_FIELDS = {
  OT_Date: { type: 'date', required: true },
  Driver_ID: { type: 'ref', entity: 'drivers', required: true, snapshot: { Driver_Name: 'Driver_Name' } },
  Vehicle_ID: { type: 'ref', entity: 'vehicles', required: true, snapshot: { Vehicle_No: 'Vehicle_No' } },
  Applied_Slab_ID: { type: 'text', required: true, upper: true, max: 20, requiredMessage: 'is required – pick the OT rule' },
  Quantity: { type: 'number', min: 1, max: 40 },
  Trip_KM: { type: 'number', min: 0, max: 3000 },
  // Odometer at the start and end of the OT duty (23 Dec 2026, in place of From / To place on the form).
  // When both are given, Trip_KM = End_KM − Start_KM.
  Start_KM: { type: 'number', min: 0, max: 9999999 },
  End_KM: { type: 'number', min: 0, max: 9999999 },
  Start_Time: { type: 'text', max: 5 },
  Back_Time: { type: 'text', max: 5 },
  Day_Salary: { type: 'number', min: 0, max: 20000 },
  Purpose_Conference_Name: { type: 'text', max: 120 },
  From_Location: { type: 'text', max: 120 },
  To_Location: { type: 'text', max: 120 },
  Remarks: { type: 'text', max: 500 },
};

const STATUSES = ['Pending', 'Approved', 'Rejected'];
const statusOf = (r) => (STATUSES.includes(collapse(r.Approval_Status)) ? collapse(r.Approval_Status) : 'Pending');

function createOvertimeService({ db, clock = () => new Date() }) {
  const repo = db.repo('overtime');

  async function loadSlabs() {
    const list = (await db.repo('otSlabs').findAll()).map(slabInfo).filter((s) => s.id);
    const map = new Map(list.map((s) => [s.id, s]));
    const capSlab = list.find((s) => s.isCap && s.status.toLowerCase() === 'active');
    return { list, map, cap: capSlab ? capSlab.rate || 0 : 0 };
  }

  const present = (r) => ({
    ...r,
    Quantity: toNum(r.Quantity),
    Trip_KM: toNum(r.Trip_KM),
    Start_KM: toNum(r.Start_KM),
    End_KM: toNum(r.End_KM),
    Start_Time: toTime24(r.Start_Time) || collapse(r.Start_Time),
    Back_Time: toTime24(r.Back_Time) || collapse(r.Back_Time),
    Day_Salary: toNum(r.Day_Salary),
    Applied_Rate: toNum(r.Applied_Rate),
    Calculated_OT_Amount: toNum(r.Calculated_OT_Amount) ?? 0,
    Approval_Status: statusOf(r),
    Version: Number(r.Version) || null,
  });

  async function entry(input, { creating, current }) {
    const res = await buildEntry(input, ENTRY_FIELDS, { db, today: toIstDate(clock()), creating, current: current ? present(current) : null });
    const errors = {};
    for (const k of ['Start_Time', 'Back_Time']) {
      if (!collapse(res.data[k])) continue;
      const t = toTime24(res.data[k]);
      if (!t || !isTime(t)) errors[k] = 'must look like 21:30 (24-hour)';
      else res.data[k] = t;
    }
    const m = { ...res.merged, ...res.data };
    const sKm = toNum(m.Start_KM);
    const eKm = toNum(m.End_KM);
    if (sKm !== null && eKm !== null && collapse(m.Start_KM) !== '' && collapse(m.End_KM) !== '') {
      if (eKm < sKm) errors.End_KM = 'cannot be less than the start KM';
      else if (eKm - sKm > 3000) errors.End_KM = 'is more than 3,000 KM after the start KM – please check';
      else { m.Trip_KM = round2(eKm - sKm); res.data.Trip_KM = m.Trip_KM; }
    }
    const { map } = await loadSlabs();
    const slab = map.get(collapse(m.Applied_Slab_ID).toUpperCase());
    if (!slab) errors.Applied_Slab_ID = 'does not match a rule in OT_Slab_Master';
    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
    const priced = priceEntry(slab, {
      date: m.OT_Date,
      km: toNum(m.Trip_KM),
      start: collapse(m.Start_Time),
      back: collapse(m.Back_Time),
      quantity: toNum(m.Quantity),
      salary: toNum(m.Day_Salary),
    });
    if (priced.errors) throw new ValidationError('Please check the highlighted fields', { fields: priced.errors });
    const data = {
      ...res.data,
      Applied_Slab_ID: slab.id,
      OT_Category: slab.category,
      Quantity: priced.quantity,
      Applied_Rate: priced.rate,
      Calculated_OT_Amount: priced.amount,
      Approval_Status: 'Pending', Approved_By: '', Approved_At: '', Approval_Comment: '',
    };
    return { data, merged: { ...(current || {}), ...data } };
  }

  const sameOt = (a, b) => a.OT_Date === b.OT_Date && a.Driver_ID === b.Driver_ID && a.Vehicle_ID === b.Vehicle_ID
    && collapse(a.Applied_Slab_ID) === collapse(b.Applied_Slab_ID) && collapse(a.Start_Time) === collapse(b.Start_Time);
  const guardFor = (merged) => async (others, current) => {
    if (current && statusOf(current) === 'Approved') throw new ValidationError('This overtime is approved and locked. Ask an approver to reopen it first.');
    const other = others.find((r) => statusOf(r) !== 'Rejected' && sameOt(r, merged));
    if (other) {
      throw new DuplicateEntryError(`This overtime is already entered as ${other.OT_ID} (same driver, vehicle, rule${collapse(merged.Start_Time) ? ' and start time' : ''} that day). Edit that entry to change the quantity.`, other.OT_ID);
    }
  };

  function filterRows(all, query) {
    const from = String(query.from || '');
    const to = String(query.to || '');
    const text = collapse(query.q).toUpperCase();
    return all.filter((r) => {
      if (from && r.OT_Date < from) return false;
      if (to && r.OT_Date > to) return false;
      if (query.driver && r.Driver_ID !== query.driver) return false;
      if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
      if (query.status && r.Approval_Status !== query.status) return false;
      if (query.slab && r.Applied_Slab_ID !== query.slab) return false;
      if (text && ![r.OT_ID, r.Driver_Name, r.Vehicle_No, r.OT_Category, r.From_Location, r.To_Location, r.Purpose_Conference_Name, r.Remarks]
        .some((v) => String(v || '').toUpperCase().includes(text))) return false;
      return true;
    });
  }

  return {
    STATUSES,
    statusOf,

    /** Rules for the entry form (active, not the cap). */
    async rules() {
      const { list, cap } = await loadSlabs();
      return {
        cap,
        rules: list.filter((s) => !s.isCap && s.status.toLowerCase() === 'active').map((s) => ({
          id: s.id, category: s.category, rateType: s.rateType, rate: s.rate, unit: s.unit, salary: s.salary, capped: s.capped,
          kmMax: s.kmMax, kmAbove: s.kmAbove, beyond: s.beyond, from: s.from, backAfter: s.backAfter, remarks: s.remarks,
          effectiveFrom: s.effectiveFrom, effectiveTo: s.effectiveTo,
        })),
      };
    },

    /** Query: from, to, driver, vehicle, status, slab, q, page, pageSize, sort=entered. Counts only – no money totals. */
    async list(query = {}) {
      const all = await limitRows(db, query, await keepRows(db, 'overtime', async () => (await repo.findAll()).map(present)), { keepBlank: true }); // Reports: MIS vehicles only
      const latestDate = all.reduce((m, r) => (r.OT_Date > m ? r.OT_Date : m), '');
      const rows = filterRows(all, query);
      if (query.sort === 'entered') rows.sort(enteredFirst('OT_ID'));
      else rows.sort((a, b) => String(b.OT_Date).localeCompare(String(a.OT_Date)) || enteredFirst('OT_ID')(a, b));
      const counts = { Pending: 0, Approved: 0, Rejected: 0 };
      rows.forEach((r) => { counts[r.Approval_Status] += 1; });
      // Emp Id comes from the Driver master (not stored on the OT row).
      const empOf = new Map((await db.repo('drivers').findAll()).map((d) => [d.Driver_ID, d.Employee_ID || '']));
      const page = paginate(rows, query);
      page.data = page.data.map((r) => ({ ...r, Employee_ID: empOf.get(r.Driver_ID) || '' }));
      return { ...page, counts, latestDate };
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Overtime entry not found');
      return present(r);
    },

    /** For the form: the driver's last vehicle and rule, and the last day salary typed for them. */
    async hints({ driver } = {}) {
      if (!driver) return {};
      const mine = (await repo.findAll()).filter((r) => r.Driver_ID === driver).sort(enteredFirst('OT_ID'));
      const last = mine[0];
      const salary = mine.find((r) => toNum(r.Day_Salary) > 0);
      return {
        Vehicle_ID: last ? last.Vehicle_ID : '',
        Applied_Slab_ID: last ? last.Applied_Slab_ID : '',
        Day_Salary: salary ? toNum(salary.Day_Salary) : null,
      };
    },

    async create(input, ctx = {}) {
      const { data, merged } = await entry(input, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('Overtime entry not found');
      if (statusOf(current) === 'Approved') throw new ValidationError('This overtime is approved and locked. Ask an approver to reopen it first.');
      const { data, merged } = await entry(body, { creating: false, current });
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      const r = await repo.findById(id, { fresh: true });
      if (!r) throw new NotFoundError('Overtime entry not found');
      if (statusOf(r) === 'Approved') throw new ValidationError('This overtime is approved and locked. Ask an approver to reopen it first.');
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },

    /**
     * Reports › Overtime (cost figures – Super Admin / Admin). month = YYYY-MM, or from/to.
     * Per driver: approved gross, cut by the daily cap, payable; pending and rejected shown separately.
     */
    /**
     * Overtime payment sheet for Daily entry › Overtime (26 Dec 2026): approved OT per driver after the daily cap,
     * with Emp ID and bank account. Pending entries are not paid and are counted separately.
     */
    async payment(query = {}) {
      const rep = await this.report(query);
      const drivers = await db.repo('drivers').findAll();
      const bank = new Map(drivers.map((d) => [d.Driver_ID, d.Bank_Acc_No || '']));
      const rows = rep.drivers.filter((g) => g.payable > 0).map((g) => ({ Employee_ID: g.Employee_ID, Driver_Name: g.Driver_Name, Bank_Acc_No: bank.get(g.Driver_ID) || '', days: g.days, entries: g.entries, gross: g.gross, capCut: g.capCut, payable: g.payable }))
        .sort((a, b) => String(a.Driver_Name).localeCompare(String(b.Driver_Name)));
      return { from: rep.from, to: rep.to, rows, total: rep.totals.payable, pendingCount: rep.totals.pendingCount, pendingAmount: rep.totals.pendingAmount };
    },

    async report(query = {}) {
      let { from, to } = query;
      if (query.month) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(query.month)) throw new ValidationError('month must look like 2026-12');
        const [y, mo] = query.month.split('-').map(Number);
        from = `${query.month}-01`;
        to = `${query.month}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
      }
      // Reports › Overtime asks for MIS vehicles only (?misOnly=1); the payment sheet keeps every vehicle.
      const all = await limitRows(db, query, (await repo.findAll()).map(present), { keepBlank: true });
      const latestDate = all.reduce((m, r) => (r.OT_Date > m ? r.OT_Date : m), '');
      const rows = filterRows(all, { from, to, driver: query.driver });
      const { map, cap } = await loadSlabs();
      const approved = rows.filter((r) => r.Approval_Status === 'Approved');
      const days = dailyPayable(approved, map, cap).sort((a, b) => a.OT_Date.localeCompare(b.OT_Date) || String(a.Driver_Name).localeCompare(String(b.Driver_Name)));
      const drivers = await db.repo('drivers').findAll();
      const empOf = new Map(drivers.map((d) => [d.Driver_ID, d.Employee_ID || '']));
      const byDriver = new Map();
      const slot = (r) => {
        const key = r.Driver_ID || r.Driver_Name;
        if (!byDriver.has(key)) {
          byDriver.set(key, {
            Driver_ID: r.Driver_ID, Driver_Name: r.Driver_Name, Employee_ID: empOf.get(r.Driver_ID) || '',
            days: 0, entries: 0, gross: 0, capCut: 0, payable: 0, pendingCount: 0, pendingAmount: 0, rejectedCount: 0,
          });
        }
        return byDriver.get(key);
      };
      for (const d of days) {
        const g = slot(d);
        g.days += 1; g.entries += d.entries; g.gross += d.gross; g.capCut += d.capCut; g.payable += d.payable;
      }
      for (const r of rows) {
        if (r.Approval_Status === 'Pending') { const g = slot(r); g.pendingCount += 1; g.pendingAmount += r.Calculated_OT_Amount; }
        if (r.Approval_Status === 'Rejected') slot(r).rejectedCount += 1;
      }
      const list = [...byDriver.values()].map((g) => ({
        ...g, gross: round2(g.gross), capCut: round2(g.capCut), payable: round2(g.payable), pendingAmount: round2(g.pendingAmount),
      })).sort((a, b) => b.payable - a.payable || String(a.Driver_Name).localeCompare(String(b.Driver_Name)));
      const sum = (k) => round2(list.reduce((s, g) => s + g[k], 0));
      const byRule = new Map();
      for (const r of approved) {
        if (!byRule.has(r.Applied_Slab_ID)) byRule.set(r.Applied_Slab_ID, { Slab_ID: r.Applied_Slab_ID, OT_Category: r.OT_Category, entries: 0, quantity: 0, amount: 0 });
        const g = byRule.get(r.Applied_Slab_ID);
        g.entries += 1; g.quantity += r.Quantity || 0; g.amount += r.Calculated_OT_Amount;
      }
      return {
        from: from || '', to: to || '', latestDate, cap,
        ...(wantsMisOnly(query) ? { scope: scopeLabel(await db.repo('vehicles').findAll()) } : {}),
        totals: {
          drivers: list.filter((g) => g.days).length, gross: sum('gross'), capCut: sum('capCut'), payable: sum('payable'),
          pendingCount: list.reduce((s, g) => s + g.pendingCount, 0), pendingAmount: sum('pendingAmount'),
        },
        drivers: list,
        days,
        byRule: [...byRule.values()].map((g) => ({ ...g, amount: round2(g.amount) })).sort((a, b) => b.amount - a.amount),
      };
    },
  };
}

module.exports = { createOvertimeService, ENTRY_FIELDS, STATUSES };
