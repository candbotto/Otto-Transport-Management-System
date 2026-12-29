'use strict';

const { toIstDate } = require('../../utils/dates');
const { toNum, round2, anyDate } = require('../expenses/expense.common');

/**
 * Entry tracking (29 Dec 2026) – every transport entry, vehicle by vehicle, with its latest approval status.
 * Super Admin and Admin only (reports:read). Reads the real tabs; each entry is counted once (by module and ID).
 *
 * Latest status of an entry:
 *   Trips, Fuel, FASTag, Other expenses, Accidents, Tyres, Breakdowns – no approval step (owner, 28 Dec 2026):
 *     "Not in approval" – counted in the entries, left out of the approval percentages.
 *   Maintenance, Overtime – the entry is approved first (job card / OT approval):
 *     Rejected or Pending there = that status. Approved there = the status of that module's monthly bill.
 *   Food, Cleaning – the status of that module's monthly bill.
 *   Monthly bill: Approved → Approved · Rejected (sent back) → Rejected · sent (L1–L3) or not sent yet → Pending.
 *   Months before BILLS_FROM (up to Nov 2026) with no bill → Approved (paid before approvals in OTMS; owner, 29 Dec 2026).
 * Approval % = approved ÷ (approved + rejected + pending); entries not in approval are not in the base.
 */
const BILLS_FROM = '2026-12'; // 29 Dec 2026 (owner): entries up to Nov 2026 were paid before approvals in OTMS → Approved
const JOB_CARDS_FROM = '2026-12-27'; // maintenance entries before job cards count as approved (same rule as Monthly Bills)
const LEVEL = { L1: 'Manager – Fleet', L2: 'Sr. Manager – Admin', L3: 'Head – Factory & WH' };
const STATUSES = ['Approved', 'Rejected', 'Pending', 'Not in approval'];

const key = (v) => String(v === undefined || v === null ? '' : v).trim().toUpperCase();
const txt = (v) => String(v === undefined || v === null ? '' : v).trim();
const sumAmt = (...xs) => { const n = xs.map(toNum).filter((x) => x !== null); return n.length ? round2(n.reduce((a, b) => a + b, 0)) : null; };

/** Module → tab, date, ID, vehicle, amount and how it is approved. */
const MODULES = [
  { key: 'trips', label: 'Trip sheet', repo: 'trips', date: 'Trip_Date', id: 'Trip_ID', amount: () => null, approval: 'none' },
  { key: 'fuel', label: 'Fuel', repo: 'fuel', date: 'Transaction_Date', id: 'Fuel_ID', amount: (r) => toNum(r.Total_Amount), approval: 'none' },
  { key: 'maintenance', label: 'Maintenance', repo: 'maintenance', date: 'Maintenance_Date', id: 'Maintenance_ID',
    amount: (r) => toNum(r.Total_Amount) ?? sumAmt(r.Spare_Amount, r.Labour_Amount, r.Other_Amount), approval: 'entry+bill', bill: 'maintenance' },
  { key: 'fastag', label: 'FASTag', repo: 'fastag', date: 'Transaction_Date', id: 'FASTag_Transaction_ID', vehicleNo: 'Vehicle_No_Snapshot', amount: (r) => toNum(r.Toll_Amount), approval: 'none' },
  { key: 'food', label: 'Driver halt / food', repo: 'food', date: 'Allowance_Date', id: 'Food_ID', amount: (r) => toNum(r.Allowance_Amount), approval: 'bill', bill: 'food' },
  { key: 'overtime', label: 'Overtime', repo: 'overtime', date: 'OT_Date', id: 'OT_ID', amount: (r) => toNum(r.Calculated_OT_Amount), approval: 'entry+bill', bill: 'overtime' },
  { key: 'cleaning', label: 'Cleaning check', repo: 'cleaning', date: 'Cleaning_Date', id: 'Cleaning_ID', amount: () => null, approval: 'bill', bill: 'cleaning' },
  { key: 'tyres', label: 'Battery / tyre', repo: 'tyres', date: 'Fitted_Date', id: 'Tyre_ID', amount: (r) => sumAmt(r.Tyre_Cost, r.Retread_Cost), approval: 'none', source: 'Tyre register' },
  { key: 'other', label: 'Other expense', repo: 'otherExpenses', date: 'Expense_Date', id: 'Expense_ID', amount: (r) => toNum(r.Amount), approval: 'none' },
  { key: 'accidents', label: 'Accident', repo: 'accidents', date: 'Accident_Date', id: 'Accident_ID', amount: (r) => sumAmt(r.Repair_Cost, r.Third_Party_Cost), approval: 'none' },
  { key: 'breakdowns', label: 'Breakdown', repo: 'breakdowns', date: 'Event_Date', id: 'Event_ID', amount: () => null, approval: 'none' },
];
/** Maintenance bills for tyres or batteries are shown under "Battery / tyre", not twice. */
const BATTERY_TYRE = new Set(['TYRES', 'TYRE', 'BATTERY']);

function createTrackingService({ db, clock = () => new Date() }) {
  async function rowsOf(entity) {
    try { return await db.repo(entity).findAll(); } catch (err) { if (/missing from the spreadsheet|Unknown entity/i.test(err.message)) return []; throw err; }
  }

  function period(query = {}) {
    const today = toIstDate(clock());
    const to = anyDate(query.to) || today;
    const from = anyDate(query.from) || `${to.slice(0, 7)}-01`;
    return from <= to ? { from, to } : { from: to, to: from };
  }

  /** Every entry in the period with its latest status (one record per module + ID). */
  async function entries(query) {
    const { from, to } = period(query);
    const [vehicles, users, bills, ...tabs] = await Promise.all([rowsOf('vehicles'), rowsOf('users'), rowsOf('bills'), ...MODULES.map((m) => rowsOf(m.repo))]);
    const who = new Map(users.map((u) => [txt(u.User_ID), txt(u.Display_Name) || txt(u.Username)]));
    const name = (id) => (id ? who.get(txt(id)) || txt(id) : '');
    const byId = new Map(vehicles.map((v) => [key(v.Vehicle_ID), v]));
    const byNo = new Map(vehicles.map((v) => [key(v.Vehicle_No).replace(/\s+/g, ''), v]));
    const billOf = new Map(bills.map((b) => [`${txt(b.Module)}|${txt(b.Month)}`, b]));

    function billStatus(module, month) {
      const b = billOf.get(`${module}|${month}`);
      if (!b || !txt(b.Stage) || txt(b.Stage) === 'None') {
        return month < BILLS_FROM ? { status: 'Approved', note: 'Up to Nov 2026 – paid before approvals in OTMS' } : { status: 'Pending', note: 'Monthly bill not sent yet' };
      }
      const stage = txt(b.Stage);
      if (stage === 'Approved') {
        const lvl = ['L3', 'L2', 'L1'].find((l) => txt(b[`${l}_By`]));
        return { status: 'Approved', by: lvl ? name(b[`${lvl}_By`]) : '', at: lvl ? anyDate(b[`${lvl}_At`]) || '' : '', note: `Monthly bill ${b.Bill_ID}` };
      }
      if (stage === 'Rejected') return { status: 'Rejected', by: name(b.Rejected_By), at: anyDate(b.Rejected_At) || '', reason: txt(b.Reject_Reason), note: `Monthly bill ${b.Bill_ID} sent back` };
      return { status: 'Pending', note: `Monthly bill ${b.Bill_ID} waiting for ${LEVEL[stage] || stage}` };
    }
    function statusOf(m, r, d) {
      if (m.approval === 'none') return { status: 'Not in approval', note: 'No approval step' };
      if (m.approval === 'entry+bill') {
        let s = txt(r.Approval_Status);
        if (!['Pending', 'Approved', 'Rejected'].includes(s)) {
          s = m.key === 'maintenance' && txt(r.Created_At).slice(0, 10) && txt(r.Created_At).slice(0, 10) < JOB_CARDS_FROM ? 'Approved' : 'Pending';
        }
        const what = m.key === 'maintenance' ? 'Job card' : 'Overtime entry';
        if (s === 'Rejected') return { status: 'Rejected', by: name(r.Approved_By), at: anyDate(r.Approved_At) || '', reason: txt(r.Approval_Comment), note: `${what} rejected` };
        if (s === 'Pending') return { status: 'Pending', note: `${what} waiting for approval` };
      }
      return billStatus(m.bill, d.slice(0, 7));
    }

    const seen = new Set();
    const out = [];
    let noVehicle = 0;
    MODULES.forEach((m, i) => {
      for (const r of tabs[i]) {
        const d = anyDate(r[m.date]);
        if (!d || d < from || d > to) continue;
        const id = txt(r[m.id]);
        const uniq = `${m.key}|${id || JSON.stringify([d, r.Vehicle_ID, r.Created_At])}`;
        if (seen.has(uniq)) continue;
        seen.add(uniq);
        const v = byId.get(key(r.Vehicle_ID)) || byNo.get(key(r[m.vehicleNo || 'Vehicle_No']).replace(/\s+/g, ''));
        const vehicleNo = v ? txt(v.Vehicle_No) : txt(r[m.vehicleNo || 'Vehicle_No']);
        if (!vehicleNo) { noVehicle += 1; continue; }
        const mod = m.key === 'maintenance' && BATTERY_TYRE.has(key(r.Work_Category)) ? { key: 'tyres', label: 'Battery / tyre', source: `Maintenance · ${txt(r.Work_Category)}` } : m;
        const st = statusOf(m, r, d);
        out.push({
          vehicleId: v ? txt(v.Vehicle_ID) : '', vehicleNo, vehicleType: v ? txt(v.Vehicle_Type) : '', inMaster: Boolean(v),
          date: d, module: mod.key, moduleName: mod.label, source: mod.source || m.label, id,
          enteredBy: name(r.Entered_By_User_ID || r.Created_By), amount: m.amount(r),
          status: st.status, by: st.by || '', at: st.at || '', reason: st.reason || '', note: st.note || '',
        });
      }
    });
    out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.module.localeCompare(b.module)));
    return { from, to, rows: out, noVehicle };
  }

  const pct = (n, base) => (base ? round2((n / base) * 100) : null);
  function counts(rows) {
    const c = { total: rows.length, Approved: 0, Rejected: 0, Pending: 0, 'Not in approval': 0 };
    for (const r of rows) c[r.status] += 1;
    const base = c.Approved + c.Rejected + c.Pending;
    return { ...c, inApproval: base, approvedPct: pct(c.Approved, base), rejectedPct: pct(c.Rejected, base), pendingPct: pct(c.Pending, base) };
  }

  /** Vehicle-wise summary: entries per module and approval counts / %. */
  async function summary(query = {}) {
    const { from, to, rows, noVehicle } = await entries(query);
    const byVeh = new Map();
    for (const r of rows) {
      const k = r.vehicleId || key(r.vehicleNo);
      if (!byVeh.has(k)) byVeh.set(k, { vehicleId: r.vehicleId, vehicleNo: r.vehicleNo, vehicleType: r.vehicleType, inMaster: r.inMaster, list: [] });
      byVeh.get(k).list.push(r);
    }
    const modules = MODULES.map((m) => ({ key: m.key, label: m.key === 'tyres' ? 'Battery / tyre' : m.label }))
      .filter((m) => rows.some((r) => r.module === m.key)); // only modules with entries in the period
    const vehicles = [...byVeh.values()].map((g) => {
      const perModule = {};
      for (const m of modules) perModule[m.key] = g.list.filter((r) => r.module === m.key).length;
      const { list, ...rest } = g;
      return { ...rest, modules: perModule, ...counts(list) };
    }).sort((a, b) => b.Pending - a.Pending || b.Rejected - a.Rejected || b.total - a.total || a.vehicleNo.localeCompare(b.vehicleNo));
    return { from, to, modules, vehicles, totals: counts(rows), noVehicle, statuses: STATUSES, billsFrom: BILLS_FROM };
  }

  /** Every entry of one vehicle in the period (filters for module, status and date are on the screen). */
  async function vehicle(query = {}) {
    const { from, to, rows } = await entries(query);
    const k = key(query.vehicle);
    const list = rows.filter((r) => key(r.vehicleId) === k || key(r.vehicleNo) === k);
    return { from, to, vehicleNo: list.length ? list[0].vehicleNo : txt(query.vehicle), vehicleType: list.length ? list[0].vehicleType : '', rows: list, totals: counts(list) };
  }

  /** ₹ by latest status for the modules that go through approval (Fleet MIS basis line). */
  async function amounts(query = {}) {
    const { rows } = await entries(query);
    const out = { Approved: 0, Rejected: 0, Pending: 0, byModule: {} };
    for (const r of rows) {
      if (r.status === 'Not in approval' || !r.amount) continue;
      out[r.status] = round2(out[r.status] + r.amount);
      const m = out.byModule[r.moduleName] || (out.byModule[r.moduleName] = { Approved: 0, Rejected: 0, Pending: 0 });
      m[r.status] = round2(m[r.status] + r.amount);
    }
    return out;
  }

  /**
   * 30 Dec 2026 (audit priority 3): is each module fully entered for the period? Same rule as the Fleet MIS:
   *   missing – nothing dated in the period, but entries before it (so the module is in use);
   *   partial – the last entry in the period is more than 7 days before the period's end (or before today, when the
   *             period runs to today or later).
   * A module never used gives nothing. Reports show a warning instead of treating the gap as ₹0.
   */
  async function entryStatus(query = {}) {
    const { from, to } = period(query);
    const today = toIstDate(clock());
    const end = to < today ? to : today;
    const want = String(query.modules || '').split(',').map((x) => x.trim()).filter(Boolean);
    const list = MODULES.filter((m) => !want.length || want.includes(m.key));
    const addD = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const out = [];
    for (const m of list) {
      const dates = (await rowsOf(m.repo)).map((r) => anyDate(r[m.date])).filter(Boolean); // eslint-disable-line no-await-in-loop
      if (!dates.length) continue;
      const inside = dates.filter((d) => d >= from && d <= to);
      const lastAll = dates.filter((d) => d <= to).reduce((a, d) => (d > a ? d : a), '');
      if (!inside.length) {
        if (lastAll) out.push({ module: m.key, label: m.label, status: 'missing', last: lastAll });
        continue;
      }
      const last = inside.reduce((a, d) => (d > a ? d : a), '');
      if (last < addD(end, -7)) out.push({ module: m.key, label: m.label, status: 'partial', last });
    }
    return { from, to, gaps: out };
  }

  return { summary, vehicle, amounts, entryStatus };
}

module.exports = { createTrackingService, MODULES, BILLS_FROM };
