'use strict';

const { inMis, misVehicleIds, scopeLabel } = require('../../config/mis-scope');

/** Vehicle types that are always filled to the top (fill to fill). */
const FILL_TO_FILL = new Set(['bus', 'gv', 'tanker']);

const { toIstDate } = require('../../utils/dates');
const { anyDate } = require('../expenses/expense.common');
const { FIXED_CATEGORIES } = require('../masters/masters.config');
const F = require('./mis.formulas');
const ALL_BUSES = /^ALL\s*BUS(ES)?$/i;
const { buildExecutive } = require('./mis.executive');
const { createTrackingService } = require('./tracking.service');
const { monthKey } = require('../../utils/month');

/**
 * Fleet MIS (Super Admin / Admin only – reports:read). Built only from data in the sheets; figures whose inputs are
 * still empty show as N/A and are listed in `inputs` so the screen can say what to fill.
 *
 *   Operating cost  = fuel (all products incl. AdBlue) + maintenance + tyres (fitted in the period) + tolls (FASTag)
 *                     + food allowance + overtime (approved, after the daily cap) + accidents (repair + third party − settled claim)
 *                     + other variable expenses (parking, fines, cash tolls, allowances…)
 *   Fixed cost      = vehicle EMI / lease / hire + (insurance + road tax + permit) ÷ 12 + driver salary + benefits
 *                     + fixed other expenses (insurance, tax, permit, EMI… spread over their Spread_Months)
 *   Overall cost    = fixed + operating
 *   Employee cost   = salary + benefits + overtime + food + driver allowance / salary / bonus expenses (a view of the
 *                     overall cost, never added twice)
 *   KM per litre    = KM between fuel fills by the odometer on the bills ÷ their litres (28 Dec 2026), because trips are
 *                     often entered late or not at all; trip KM ÷ litres only for a vehicle without odometer readings
 *   Per KM figures  = cost ÷ trip KM (Closing − Start);  fleet = sum ÷ sum
 * Monthly amounts count part months by days. Filters (branch, type, ownership, vehicle) keep only those vehicles;
 * costs not linked to a vehicle (salaries, unlinked food / OT / expenses) are then left out and `filtered` says so.
 */
const FUELS = new Set(['DIESEL', 'PETROL', 'LPG']);
const TOLL_COSTS = new Set(['Toll', 'Toll correction', 'Tag fee']);
const MIN_KM_FOR_RANK = 100;
const DOC_FIELDS = [['Insurance_Expiry', 'Insurance'], ['FC_Expiry', 'FC (fitness)'], ['Permit_Expiry', 'Permit'], ['PUC_Expiry', 'PUC'], ['Road_Tax_Expiry', 'Road tax']];
const NEVER = '2099';
const EMPLOYEE_EXPENSES = new Set(['Driver allowance', 'Driver salary', 'Bonus / benefits']);
const EMI_EXPENSES = new Set(['EMI / lease / hire']);
const SALARY_EXPENSES = new Set(['Driver salary', 'Bonus / benefits']);

const DEFAULT_LIMITS = Object.freeze({
  kmplBelowPct: 10, costAbovePct: 10, idleDays: 3, deadKmPct: 20, docDays: 30, repeatRepairDays: 30, odometerGapKm: 50, serviceDueDays: 7,
});
/** Budget categories (Reports › Budgets) in the order shown; `Overall` compares the overall cost. */
const CATEGORIES = ['Fuel', 'AdBlue', 'Maintenance', 'Tyres', 'Tolls', 'Food allowance', 'Overtime', 'Accidents',
  'Other variable', 'EMI / lease / hire', 'Insurance, tax, permit', 'Driver salary + benefits'];
const FIXED_CATS = new Set(['EMI / lease / hire', 'Insurance, tax, permit', 'Driver salary + benefits']);

const ymOf = (d) => d.slice(0, 7);
const monthBounds = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return [`${ym}-01`, `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`];
};
const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
const prevMonth = (ym, n = 1) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7); };
const r2 = F.round2;
const key = (v) => String(v || '').trim().toUpperCase();
const dmy = (iso) => iso.split('-').reverse().join('/');
const nameKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Years and months between two ISO dates ("13 yrs 8 mths"). */
function experienceText(from, to) {
  if (!from || from > to) return '';
  let m = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
  if (Number(to.slice(8, 10)) < Number(from.slice(8, 10))) m -= 1;
  const y = Math.floor(m / 12); const r = m % 12;
  return [y ? `${y} yr${y === 1 ? '' : 's'}` : '', r ? `${r} mth${r === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ') || 'Under 1 month';
}
/** Ownership as listed (Own / Leased / Hired) whatever the capitals typed in the sheet. */
const ownershipOf = (v) => ['Own', 'Leased', 'Hired'].find((x) => x.toLowerCase() === String(v || '').trim().toLowerCase()) || String(v || '').trim();

const formatKm = (n) => Math.round(n).toLocaleString('en-IN');

function createMisService({ db, overtime, clock = () => new Date() }) {
  /** All rows of a tab, or [] when the tab is not in this spreadsheet yet (e.g. the live sheet before migration). */
  async function rowsOf(entity) {
    try { return await db.repo(entity).findAll(); } catch (err) { if (/missing from the spreadsheet/.test(err.message)) return []; throw err; }
  }

  /** Reads every tab once and turns rows into plain records with ISO dates and numbers. */
  async function load() {
    const names = ['vehicles', 'drivers', 'trips', 'fuel', 'maintenance', 'fastag', 'food', 'otherExpenses', 'tyres', 'accidents', 'budgets', 'settings', 'cleaning', 'cleaningMonths', 'driverSalary'];
    const [allVehicles, drivers, trips, fuel, maint, tags, food, other, tyres, accidents, budgets, settings, cleaning, cleaningMonths, salaryRows] = await Promise.all(names.map(rowsOf));
    // 29 Dec 2026: driver salary by month from the salary registers (Driver_Salary). byMonth: month → driver → figures.
    const salary = { byMonth: new Map(), latestFixed: new Map(), first: '', last: '' };
    for (const s of salaryRows) {
      const mt = String(s.Salary_Month || '').trim().match(/^(\d{4})-(\d{1,2})/);
      const drv = key(s.Driver_ID);
      if (!mt || !drv) continue;
      const ym = `${mt[1]}-${mt[2].padStart(2, '0')}`;
      const fixed = F.num(s.Fixed_Gross) || 0; const earned = F.num(s.Earned_Gross) || 0;
      if (!salary.byMonth.has(ym)) salary.byMonth.set(ym, new Map());
      const book = salary.byMonth.get(ym); const prev = book.get(drv);
      book.set(drv, { fixed: (prev ? prev.fixed : 0) + fixed, earned: (prev ? prev.earned : 0) + earned });
      const lf = salary.latestFixed.get(drv);
      if (fixed > 0 && (!lf || ym > lf.month)) salary.latestFixed.set(drv, { month: ym, fixed });
      if (earned > 0 || fixed > 0) { if (!salary.first || ym < salary.first) salary.first = ym; if (ym > salary.last) salary.last = ym; }
    }
    // 28 Dec 2026: Reports count only vehicles with Include_In_MIS = Yes (Bus, Gv, Tanker by default) – see config/mis-scope.js.
    const vehicles = allVehicles.filter(inMis);
    const misIds = misVehicleIds(allVehicles);
    const mine = (keepBlank) => (r) => (r.v ? misIds.has(r.v) : keepBlank);
    // 28 Dec 2026: buses, GVs and tankers are always filled to the top, so their fills count as full tank unless a
    // fill is marked Full_Tank = No. Other vehicles count only when marked Yes. (The Fuel sheet is not changed.)
    const typeOf = new Map(allVehicles.map((v) => [key(v.Vehicle_ID), String(v.Vehicle_Type || '').trim().toLowerCase()]));
    const fullTank = (f) => {
      const x = String(f.Full_Tank || '').trim().toLowerCase();
      if (x === 'yes') return true;
      if (x === 'no') return false;
      return FILL_TO_FILL.has(typeOf.get(key(f.Vehicle_ID)));
    };
    const T = trips.map((t) => {
      const km = F.num(t.Total_KM) ?? ((F.num(t.Closing_KM) ?? 0) - (F.num(t.Start_KM) ?? 0));
      return {
        d: anyDate(t.Trip_Date), v: key(t.Vehicle_ID), driver: key(t.Driver_ID), driverName: String(t.Driver_Name || '').trim(),
        km: km > 0 ? km : 0, start: F.num(t.Start_KM), close: F.num(t.Closing_KM), pax: F.num(t.Employees_Travelled) || 0, empty: F.num(t.Empty_KM),
        arrival: String(t.Arrival_Status || ''), id: t.Trip_ID,
      };
    }).filter((t) => t.d);
    const Fu = fuel.map((f) => ({
      d: anyDate(f.Transaction_Date), v: key(f.Vehicle_ID), product: String(f.Product_Type || 'DIESEL').toUpperCase(),
      litres: F.num(f.Quantity) || 0, amount: F.num(f.Total_Amount) || 0, km: F.num(f.Odometer_KM), full: fullTank(f), id: f.Fuel_ID, bill: f.Invoice_Receipt_No || '',
    })).filter((f) => f.d);
    const M = maint.map((m) => ({
      d: anyDate(m.Maintenance_Date), v: key(m.Vehicle_ID), amount: F.num(m.Total_Amount) || 0, id: m.Maintenance_ID, km: F.num(m.Odometer_KM),
      cat: String(m.Work_Category || '').trim(), type: String(m.Service_Type || '').trim(), desc: String(m.Work_Description || '').trim(),
      in: anyDate(m.Workshop_In), out: anyDate(m.Workshop_Out), vendor: m.Vendor_Name || '',
    })).filter((m) => m.d);
    // 29 Dec 2026: bills entered for "ALL BUSES" (no single bus) are shared over the counted buses of that month by
    // their trip KM (equally when no bus has KM). The sheet is not changed – each bus gets its share in the reports.
    const busIds = new Set(vehicles.filter((v) => String(v.Vehicle_Type || '').trim().toLowerCase() === 'bus').map((v) => key(v.Vehicle_ID)));
    const activeBus = vehicles.filter((v) => busIds.has(key(v.Vehicle_ID)) && v.Status !== 'Inactive').map((v) => key(v.Vehicle_ID));
    const kmByMonth = new Map();
    for (const t of T) {
      if (!busIds.has(t.v) || !t.km) continue;
      const m = kmByMonth.get(t.d.slice(0, 7)) || new Map();
      m.set(t.v, (m.get(t.v) || 0) + t.km);
      kmByMonth.set(t.d.slice(0, 7), m);
    }
    for (const raw of maint) {
      if (key(raw.Vehicle_ID) || !ALL_BUSES.test(String(raw.Vehicle_No || '').trim())) continue;
      const base = M.find((m) => m.id === raw.Maintenance_ID);
      if (!base || !base.amount) continue;
      const km = kmByMonth.get(base.d.slice(0, 7));
      const parts = km && km.size ? [...km] : activeBus.map((v) => [v, 1]);
      const whole = parts.reduce((t, [, w]) => t + w, 0);
      if (!whole) continue;
      let left = base.amount;
      parts.forEach(([v, w], i) => {
        const share = i === parts.length - 1 ? Math.round(left * 100) / 100 : Math.round((base.amount * w / whole) * 100) / 100;
        left -= share;
        M.push({ ...base, v, amount: share, shared: true, sharedTotal: base.amount, desc: `${base.desc} – share of ALL BUSES bill ₹${base.amount} (${km && km.size ? 'by trip KM' : 'equal'})` });
      });
    }
    const G = tags.filter((x) => TOLL_COSTS.has(x.Transaction_Status))
      .map((x) => ({ d: String(x.Transaction_Date || '').slice(0, 10), v: key(x.Vehicle_ID), amount: F.num(x.Toll_Amount) || 0, plaza: x.Plaza_Name || '', status: x.Transaction_Status || '' })).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.d));
    const Fo = food.map((f) => ({ d: anyDate(f.Allowance_Date), v: key(f.Vehicle_ID), driver: key(f.Driver_ID), driverName: String(f.Driver_Name || ''), amount: F.num(f.Allowance_Amount) || 0, purpose: String(f.Purpose_Of_Work || '').trim(), id: f.Food_ID })).filter((f) => f.d);
    const O = other.map((x) => {
      const cat = String(x.Category || '').trim();
      const fixed = (x.Cost_Type || (FIXED_CATEGORIES.has(cat) ? 'Fixed' : 'Variable')) === 'Fixed';
      return { d: anyDate(x.Expense_Date), v: key(x.Vehicle_ID), cat, fixed, amount: F.num(x.Amount) || 0, months: F.num(x.Spread_Months) || 1, id: x.Expense_ID, bill: x.Bill_No || '' };
    }).filter((x) => x.d);
    const Ty = tyres.map((t) => ({ ...t, v: key(t.Vehicle_ID), fitted: anyDate(t.Fitted_Date), removed: anyDate(t.Removed_Date) }));
    const A = accidents.map((a) => ({
      d: anyDate(a.Accident_Date), v: key(a.Vehicle_ID), driver: key(a.Driver_ID), driverName: String(a.Driver_Name || ''), id: a.Accident_ID,
      cost: (F.num(a.Repair_Cost) || 0) + (F.num(a.Third_Party_Cost) || 0) - (a.Claim_Status === 'Settled' ? (F.num(a.Claim_Amount) || 0) : 0),
      status: a.Claim_Status || '', desc: a.Description || '',
    })).filter((a) => a.d);
    const C = cleaning.map((c) => ({ d: anyDate(c.Cleaning_Date), driver: key(c.Driver_ID), driverName: String(c.Driver_Name || ''), clean: c.Cleaning_Status === 'OK', alcohol: c.Alcohol_Check === 'OK', uniform: c.Uniform_Check === 'OK' })).filter((c) => c.d);
    const working = new Map(cleaningMonths.map((m) => [monthKey(m.Month), F.num(m.Working_Days)]));
    const limits = {};
    for (const s of settings) { const n = F.num(s.Setting_Value); if (s.Setting_Key && n !== null) limits[s.Setting_Key] = n; }
    return {
      vehicles, drivers, T: T.filter(mine(false)), Fu: Fu.filter(mine(false)), M: M.filter(mine(false)), G: G.filter(mine(false)),
      Fo: Fo.filter(mine(true)), O: O.filter(mine(true)), Ty: Ty.filter(mine(false)), A: A.filter(mine(false)), C, budgets, working, limits, salary,
      misIds, scope: scopeLabel(allVehicles),
    };
  }

  /** Overtime payable (approved, after the daily cap) for a period, the approved amounts by vehicle and by driver. */
  async function overtimeFor(from, to, misIds = null) {
    const rows = (await rowsOf('overtime')).filter((r) => !misIds || !key(r.Vehicle_ID) || misIds.has(key(r.Vehicle_ID)));
    const byVehicle = new Map(); const byDriver = new Map(); let gross = 0;
    for (const r of rows) {
      const d = anyDate(r.OT_Date);
      if (!d || d < from || d > to || r.Approval_Status !== 'Approved') continue;
      const a = F.num(r.Calculated_OT_Amount) || 0; gross += a;
      const v = key(r.Vehicle_ID); if (v) byVehicle.set(v, (byVehicle.get(v) || 0) + a);
      const dr = key(r.Driver_ID) || nameKey(r.Driver_Name); if (dr) byDriver.set(dr, (byDriver.get(dr) || 0) + a);
    }
    let payable = gross;
    if (overtime && gross > 0) { try { payable = (await overtime.report({ from, to, ...(misIds ? { misOnly: '1' } : {}) })).totals.payable; } catch { payable = gross; } }
    const factor = gross > 0 ? payable / gross : 1; // spread the daily-cap cut over vehicles and drivers
    for (const m of [byVehicle, byDriver]) for (const [k, a] of m) m.set(k, a * factor);
    return { payable, byVehicle, byDriver };
  }

  const matches = (v, f) => (!f.branch || String(v.Branch || '') === f.branch) && (!f.vtype || String(v.Vehicle_Type || '') === f.vtype)
    && (!f.ownership || (ownershipOf(v.Ownership) || 'Not set') === f.ownership) && (!f.vehicle || key(v.Vehicle_ID) === key(f.vehicle));

  /** Every figure for one period. */
  async function compute(data, from, to, filters = {}) {
    const { vehicles, drivers, T, Fu, M, G, Fo, O, Ty, A } = data;
    const filtered = Boolean(filters.branch || filters.vtype || filters.ownership || filters.vehicle);
    const inP = (d) => d >= from && d <= to;
    const days = F.daysBetween(from, to);
    const months = F.monthsCovered(from, to);
    const ot = await overtimeFor(from, to, data.misIds);
    const rows = new Map();
    for (const v of vehicles) {
      if (!matches(v, filters)) continue;
      const id = key(v.Vehicle_ID);
      rows.set(id, {
        Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '', Ownership: ownershipOf(v.Ownership), Branch: v.Branch || '',
        active: v.Status !== 'Inactive', tank: F.num(v.Tank_Capacity), benchmark: F.num(v.Benchmark_KMPL), targetKm: F.num(v.Monthly_Target_KM),
        emiMonthly: F.num(v.EMI_Lease_Monthly) || 0, yearlyMonthly: ((F.num(v.Insurance_Annual_Cost) || 0) + (F.num(v.Road_Tax_Annual_Cost) || 0) + (F.num(v.Permit_Annual_Cost) || 0)) / 12,
        trips: 0, km: 0, pax: 0, emptyKm: 0, kmWithEmpty: 0, runDays: new Set(),
        fuel: 0, fuelLitres: 0, fuelAmount: 0, adblue: 0, maintenance: 0, tyres: 0, tolls: 0, food: 0, overtime: ot.byVehicle.get(id) || 0,
        accidents: 0, otherVar: 0, otherFixed: 0, otherEmi: 0, otherSalary: 0, otherEmployee: 0,
        fills: [], bills: [], overFill: 0,
      });
    }
    const g = (id) => rows.get(id);
    for (const t of T) {
      if (!inP(t.d)) continue; const r = g(t.v); if (!r) continue;
      r.trips += 1; r.km += t.km; r.pax += t.pax; r.runDays.add(t.d);
      if (t.empty !== null) { r.emptyKm += t.empty; r.kmWithEmpty += t.km; }
    }
    for (const f of Fu) {
      const r = g(f.v); if (!r) continue;
      if (FUELS.has(f.product)) r.fills.push(f); // all dates: a full-to-full window may start before the period
      if (!inP(f.d)) continue;
      r.fuel += f.amount;
      if (f.product === 'ADBLUE') r.adblue += f.amount;
      if (FUELS.has(f.product)) { r.fuelLitres += f.litres; r.fuelAmount += f.amount; if (r.tank && f.litres > r.tank) r.overFill += 1; }
    }
    for (const m of M) { const r = g(m.v); if (!r) continue; r.bills.push(m); if (inP(m.d)) r.maintenance += m.amount; }
    for (const x of G) { const r = g(x.v); if (r && inP(x.d)) r.tolls += x.amount; }
    for (const t of Ty) { const r = g(t.v); if (r && t.fitted && inP(t.fitted)) r.tyres += (F.num(t.Tyre_Cost) || 0) + (F.num(t.Retread_Cost) || 0); }
    for (const a of A) { const r = g(a.v); if (r && inP(a.d)) r.accidents += a.cost; }
    let foodAll = 0;
    for (const f of Fo) {
      if (!inP(f.d)) continue;
      const r = g(f.v);
      if (r) r.food += f.amount;
      if (!filtered || r) foodAll += f.amount;
    }

    // Other expenses: fixed ones spread over their months; split into EMI / insurance-tax-permit / salary / variable.
    const off = { var: 0, fixed: 0, emi: 0, salary: 0, employee: 0 };
    for (const x of O) {
      const amt = x.fixed ? F.spreadAmount(x.amount, x.d, x.months, from, to) : (inP(x.d) ? x.amount : 0);
      if (!amt) continue;
      const r = x.v ? g(x.v) : null;
      if (x.v && !r) continue; // another vehicle (filtered out, or not in the master)
      if (!x.v && filtered) continue;
      const put = (k, kk) => { if (r) r[k] += amt; else off[kk] += amt; };
      if (EMPLOYEE_EXPENSES.has(x.cat)) put('otherEmployee', 'employee');
      if (EMI_EXPENSES.has(x.cat)) put('otherEmi', 'emi');
      else if (SALARY_EXPENSES.has(x.cat)) put('otherSalary', 'salary');
      else if (x.fixed) put('otherFixed', 'fixed');
      else put('otherVar', 'var');
    }

    // Employee fixed cost (29 Dec 2026), month by month, not linked to a vehicle:
    //   a month with a salary register in Driver_Salary → every driver's Earned Gross that month (what was really paid);
    //   a month after the last register (not uploaded yet) → each active driver's latest Fixed Gross, as an estimate;
    //   otherwise → Monthly salary + benefits from the driver master (the old way).
    // Part months by days. Earned Gross has no OT or food – those are counted on their own.
    let salaries = 0;
    const salaryBasis = { earned: [], estimated: [], master: [] };
    if (!filtered) {
      const book = data.salary || { byMonth: new Map(), latestFixed: new Map(), last: '' };
      // Reports count buses, Gvs and tankers only, so a driver whose type is only Car (or another non-MIS type) is left out.
      // A blank type or one that includes Bus / Gv / Tanker counts; a paid driver not in the master counts.
      const typeOfDriver = new Map(drivers.map((d) => [key(d.Driver_ID), String(d.Driver_Type || '').toLowerCase()]));
      const countsInMis = (id) => { const t = typeOfDriver.get(id); return t === undefined || !t.trim() || /bus|gv|tanker/.test(t); };
      for (const part of F.monthParts(from, to)) {
        const paid = book.byMonth.get(part.month);
        if (paid && [...paid.values()].some((x) => x.earned > 0)) {
          let tot = 0; for (const [id, x] of paid) if (countsInMis(id)) tot += x.earned;
          salaries += tot * part.share; salaryBasis.earned.push(part.month); continue;
        }
        const estimate = Boolean(book.last && part.month > book.last);
        let tot = 0;
        for (const d of drivers) {
          if (d.Status === 'Inactive' || !countsInMis(key(d.Driver_ID))) continue;
          const j = anyDate(d.Joining_Date); if (j && j > part.end) continue;
          const lf = estimate ? book.latestFixed.get(key(d.Driver_ID)) : null;
          tot += lf ? lf.fixed : F.driverMonthly(d);
        }
        salaries += tot * part.share;
        if (tot > 0) (estimate ? salaryBasis.estimated : salaryBasis.master).push(part.month);
      }
    }

    const list = [];
    for (const r of rows.values()) {
      const emi = (r.active ? r.emiMonthly * months : 0) + r.otherEmi;
      const ins = (r.active ? r.yearlyMonthly * months : 0) + r.otherFixed;
      const fixed = emi + ins + r.otherSalary;
      const operating = r.fuel + r.maintenance + r.tyres + r.tolls + r.food + r.overtime + r.accidents + r.otherVar;
      const ftWindow = F.fullTankKmpl(r.fills, from, to);
      const odo = F.odometerKmpl(r.fills, from, to);
      const mileKm = odo.windows ? odo.km : (r.fuelLitres > 0 ? r.km : 0);
      const mileLitres = mileKm > 0 ? (odo.windows ? odo.litres : r.fuelLitres) : 0;
      const kmpl = F.ratio(mileKm || null, mileLitres);
      const avgRate = F.ratio(r.fuelAmount, r.fuelLitres);
      const expected = r.benchmark && mileKm > 0 ? F.expectedLitres(mileKm, r.benchmark) : null;
      const repair = F.repairDays(r.bills.map((b) => ({ in: b.in, out: b.out })), from, to);
      const hasWorkshop = r.bills.some((b) => b.in);
      const available = days - repair;
      if (!(operating > 0 || r.trips > 0 || fixed > 0)) continue;
      list.push({
        Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No, Vehicle_Type: r.Vehicle_Type, Ownership: r.Ownership, Branch: r.Branch,
        trips: r.trips, km: r2(r.km), passengers: r.pax, daysRun: r.runDays.size,
        fuel: r2(r.fuel), adblue: r2(r.adblue), fuelLitres: r2(r.fuelLitres), maintenance: r2(r.maintenance), tyres: r2(r.tyres), tolls: r2(r.tolls),
        food: r2(r.food), overtime: r2(r.overtime), accidents: r2(r.accidents), otherVariable: r2(r.otherVar), emi: r2(emi), insuranceTaxPermit: r2(ins), salaryExpenses: r2(r.otherSalary),
        operating: r2(operating), fixed: r2(fixed), overall: r2(operating + fixed),
        costPerKm: r2(F.ratio(operating + fixed, r.km)), operatingPerKm: r2(F.ratio(operating, r.km)), costPerTrip: r2(F.ratio(operating + fixed, r.trips)),
        kmpl: r2(kmpl), fullTankKmpl: r2(ftWindow.kmpl), benchmark: r.benchmark,
        expectedLitres: r2(expected), excessLitres: expected === null ? null : r2(mileLitres - expected), excessCost: expected === null ? null : r2(F.excessFuelCost(mileLitres, expected, avgRate)),
        mileageKm: r2(mileKm), mileageLitres: r2(mileLitres), mileageFrom: kmpl === null ? '' : odo.windows ? 'odometer' : 'trips',
        dayUtilization: r2(F.percent(r.runDays.size, available)), kmUtilization: r.targetKm ? r2(F.percent(r.km, r.targetKm * months)) : null,
        deadKmPct: r.kmWithEmpty > 0 ? r2(F.percent(r.emptyKm, r.kmWithEmpty)) : null,
        repairDays: repair, availability: hasWorkshop ? r2(F.availability(days, repair)) : null, overFill: r.overFill,
        _expected: expected || 0, _benchKm: expected !== null ? mileKm : 0, _emptyKm: r.emptyKm, _kmWithEmpty: r.kmWithEmpty,
        _target: r.targetKm ? r.targetKm * months : 0, _targetKm: r.targetKm ? r.km : 0, _available: r.active ? available : 0,
        _hasWorkshop: hasWorkshop, _active: r.active, _employee: r.otherEmployee,
      });
    }

    const sum = (k, rowsIn = list) => rowsIn.reduce((s, v) => s + (v[k] || 0), 0);
    const km = sum('km');
    const otTotal = filtered ? sum('overtime') : Math.max(ot.payable, sum('overtime'));
    const cat = {
      Fuel: sum('fuel') - sum('adblue'), AdBlue: sum('adblue'), Maintenance: sum('maintenance'), Tyres: sum('tyres'), Tolls: sum('tolls'),
      'Food allowance': foodAll, Overtime: otTotal, Accidents: sum('accidents'), 'Other variable': sum('otherVariable') + off.var,
      'EMI / lease / hire': sum('emi') + off.emi, 'Insurance, tax, permit': sum('insuranceTaxPermit') + off.fixed,
      'Driver salary + benefits': salaries + sum('salaryExpenses') + off.salary,
    };
    const fixed = CATEGORIES.filter((c) => FIXED_CATS.has(c)).reduce((s, c) => s + cat[c], 0);
    const operating = CATEGORIES.filter((c) => !FIXED_CATS.has(c)).reduce((s, c) => s + cat[c], 0);
    const overall = operating + fixed;
    const employee = salaries + otTotal + foodAll + sum('_employee') + off.employee;
    const trips = sum('trips'); const passengers = sum('passengers');
    const litres = sum('fuelLitres'); 
    const active = list.filter((v) => v._active);
    const withWorkshop = active.filter((v) => v._hasWorkshop);
    const repair = sum('repairDays', active);
    const bench = list.filter((v) => v.excessCost !== null);

    const kpis = {
      overallCost: r2(overall), operatingCost: r2(operating), fixedCost: r2(fixed), employeeCost: r2(employee),
      totalKm: r2(km), trips, passengers,
      overallCostPerKm: r2(F.ratio(overall, km)), operatingCostPerKm: r2(F.ratio(operating, km)), employeeCostPerKm: r2(F.ratio(employee, km)),
      costPerTrip: r2(F.ratio(overall, trips)), costPerEmployeeCarried: r2(F.ratio(overall, passengers)),
      kmpl: r2(F.ratio(sum('mileageKm') || null, sum('mileageLitres'))), fuelLitres: r2(litres),
      benchmarkKmpl: sum('_expected') > 0 ? r2(F.ratio(sum('_benchKm'), sum('_expected'))) : null,
      excessFuelCost: bench.length ? r2(sum('excessCost', bench)) : null,
      dayUtilization: r2(F.percent(sum('daysRun', active), sum('_available'))),
      kmUtilization: sum('_target') > 0 ? r2(F.percent(sum('_targetKm'), sum('_target'))) : null,
      targetKm: sum('_target') > 0 ? r2(sum('_target')) : null,
      deadKmPct: sum('_kmWithEmpty') > 0 ? r2(F.percent(sum('_emptyKm'), sum('_kmWithEmpty'))) : null,
      availability: withWorkshop.length ? r2(F.availability(days * active.length, repair)) : null,
      downtimeDays: withWorkshop.length ? repair : null,
      vehicles: list.length, activeVehicles: active.filter((v) => v.trips > 0).length,
    };
    const categories = CATEGORIES.map((name) => ({ name, amount: r2(cat[name]), fixed: FIXED_CATS.has(name), share: r2(F.percent(cat[name], overall)) }));
    const rowsOut = list.map((v) => Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')))).sort((a, b) => b.overall - a.overall);
    kpis.driverSalary = r2(salaries);
    return { kpis, categories, cat, vehicles: rowsOut, filtered, salaryBasis };
  }

  /** What is still empty in the sheets, so the screen can say which inputs would complete the figures. */
  function inputs(data) {
    const v = data.vehicles.filter((x) => x.Status !== 'Inactive');
    const d = data.drivers.filter((x) => x.Status !== 'Inactive');
    const has = (rows, f) => rows.filter((r) => String(r[f] ?? '').trim() !== '').length;
    return [
      { field: 'Driver salary', where: 'Driver_Salary sheet (salary registers)', filled: data.salary && data.salary.last ? d.filter((x) => [...data.salary.byMonth.values()].some((b) => b.has(key(x.Driver_ID)))).length : Math.max(has(d, 'Monthly_Salary'), has(d, 'Monthly_Benefits')), of: d.length, needed: 'Employee cost per KM, fixed cost' },
      { field: 'EMI, insurance, road tax, permit cost', where: 'Masters › Vehicles (or Daily Entry › Other expenses)', filled: Math.max(...['EMI_Lease_Monthly', 'Insurance_Annual_Cost', 'Road_Tax_Annual_Cost', 'Permit_Annual_Cost'].map((f) => has(v, f))), of: v.length, needed: 'Fixed and overall cost' },
      { field: 'Benchmark KM per litre', where: 'Masters › Vehicles', filled: has(v, 'Benchmark_KMPL'), of: v.length, needed: 'Expected litres, excess fuel cost, mileage alerts' },
      { field: 'Monthly target KM', where: 'Masters › Vehicles', filled: has(v, 'Monthly_Target_KM'), of: v.length, needed: 'KM utilization %' },
      { field: 'Branch', where: 'Masters › Vehicles', filled: has(v, 'Branch'), of: v.length, needed: 'Branch filter, budgets by branch' },
      { field: 'Service interval (KM or days)', where: 'Masters › Vehicles', filled: Math.max(has(v, 'Service_Interval_KM'), has(v, 'Service_Interval_Days')), of: v.length, needed: 'Preventive service due alerts' },
      { field: 'Full tank fills (Bus, GV, Tanker count as full unless marked No)', where: 'Daily Entry › Fuel', filled: data.Fu.filter((f) => f.full).length, of: data.Fu.length, needed: 'Exact full-to-full KM per litre' },
      { field: 'Workshop in / out dates', where: 'Daily Entry › Maintenance', filled: data.M.filter((m) => !m.shared && m.in).length, of: data.M.filter((m) => !m.shared).length, needed: 'Downtime, availability %' },
      { field: 'Empty KM on trips', where: 'Daily Entry › Trips', filled: data.T.filter((t) => t.empty !== null).length, of: data.T.length, needed: 'Dead KM %' },
      { field: 'Monthly budgets', where: 'Reports › Budgets', filled: data.budgets.length, of: null, needed: 'Budget vs actual, targets on the cards' },
    ];
  }

  function periodOf(query) {
    const today = toIstDate(clock());
    const to = anyDate(query.to) || today;
    const from = anyDate(query.from) || `${to.slice(0, 7)}-01`;
    let pFrom; let pTo;
    const [mS, mE] = monthBounds(ymOf(from));
    if (from === mS && ymOf(to) === ymOf(from)) {
      [pFrom, pTo] = monthBounds(prevMonth(ymOf(from)));
      if (to !== mE) { pTo = addDays(pFrom, F.daysBetween(from, to) - 1); if (pTo > monthBounds(ymOf(pFrom))[1]) pTo = monthBounds(ymOf(pFrom))[1]; }
    } else {
      const n = F.daysBetween(from, to); pTo = addDays(from, -1); pFrom = addDays(from, -n);
    }
    return { from, to, pFrom, pTo, today };
  }
  const filtersOf = (q) => ({ branch: q.branch || '', vtype: q.vtype || '', ownership: q.ownership || '', vehicle: q.vehicle || '' });

  /** Budget vs actual for each month of the period (budgets for the chosen branch, or all branches). */
  async function budgetRows(data, from, to, filters) {
    if (!data.budgets.length) return [];
    const out = [];
    for (let ym = ymOf(from); ym <= ymOf(to); ym = prevMonth(ym, -1)) {
      const [a, b] = monthBounds(ym);
      const s = a > from ? a : from; const e = b < to ? b : to;
      const bud = data.budgets.filter((x) => monthKey(x.Month) === ym && (!filters.branch || String(x.Branch || '') === filters.branch));
      if (!bud.length) continue;
      const m = await compute(data, s, e, filters);
      const share = F.daysBetween(s, e) / F.daysBetween(a, b); // part month → the same part of the budget
      for (const c of [...CATEGORIES, 'Overall']) {
        const budget = bud.filter((x) => x.Category === c).reduce((t, x) => t + (F.num(x.Budget_Amount) || 0), 0) * share;
        const actual = c === 'Overall' ? m.kpis.overallCost : m.cat[c];
        if (!budget && !actual) continue;
        out.push({ month: ym, category: c, budget: budget ? r2(budget) : null, actual: r2(actual), variance: budget ? r2(actual - budget) : null, variancePct: r2(F.change(actual, budget)) });
      }
    }
    return out;
  }

  /** Daily fleet status: running (a trip that day), under repair (workshop), idle (the rest of the active vehicles). */
  /**
   * Odometer to check (28 Dec 2026): fuel fills in the period whose odometer cannot be used for KM per litre –
   * no reading, lower than the fill before, or a jump above 1,500 KM (a fill may be missing). These fills are left out
   * of the mileage; correcting them in Daily Entry › Fuel brings them back.
   */
  function odometerChecks(data, from, to, filters = {}) {
    const vNo = new Map(data.vehicles.map((v) => [key(v.Vehicle_ID), v.Vehicle_No]));
    const ok = new Set(data.vehicles.filter((v) => matches(v, filters)).map((v) => key(v.Vehicle_ID)));
    const byV = new Map();
    for (const f of data.Fu) {
      if (!FUELS.has(f.product) || !(f.litres > 0) || !ok.has(f.v) || f.d > to) continue;
      if (!byV.has(f.v)) byV.set(f.v, []);
      byV.get(f.v).push(f);
    }
    const out = [];
    for (const [v, list] of byV) {
      list.sort((a, b) => a.d.localeCompare(b.d) || (a.km || 0) - (b.km || 0));
      let prev = null;
      for (const f of list) {
        const inP = f.d >= from;
        if (f.km === null || !f.km) {
          if (inP) out.push({ Vehicle_No: vNo.get(v) || v, date: f.d, id: f.id, bill: f.bill, litres: f.litres, previous: prev ? prev.km : null, previousDate: prev ? prev.d : null, reading: null, finding: 'No odometer on the bill' });
          continue;
        }
        if (prev && inP) {
          const run = f.km - prev.km;
          if (run < 0) out.push({ Vehicle_No: vNo.get(v) || v, date: f.d, id: f.id, bill: f.bill, litres: f.litres, previous: prev.km, previousDate: prev.d, reading: f.km, finding: 'Lower than the fill before' });
          else if (run > F.MAX_FILL_GAP_KM) out.push({ Vehicle_No: vNo.get(v) || v, date: f.d, id: f.id, bill: f.bill, litres: f.litres, previous: prev.km, previousDate: prev.d, reading: f.km, finding: `Jump of ${formatKm(run)} KM – a fill may be missing` });
        }
        prev = f;
      }
    }
    return out.sort((a, b) => String(a.Vehicle_No).localeCompare(String(b.Vehicle_No)) || a.date.localeCompare(b.date));
  }

  function dailyStatus(data, from, to, filters) {
    const today = toIstDate(clock());
    const end = to < today ? to : today;
    const veh = data.vehicles.filter((v) => v.Status !== 'Inactive' && matches(v, filters)).map((v) => key(v.Vehicle_ID));
    const set = new Set(veh);
    const ran = new Map();
    for (const t of data.T) if (set.has(t.v) && t.d >= from && t.d <= end) { const s = ran.get(t.d) || new Set(); s.add(t.v); ran.set(t.d, s); }
    const shop = new Map();
    for (const m of data.M) {
      if (!set.has(m.v) || !m.in) continue;
      const z = m.out && m.out >= m.in ? m.out : m.in;
      for (let d = m.in > from ? m.in : from; d <= (z < end ? z : end); d = addDays(d, 1)) { const s = shop.get(d) || new Set(); s.add(m.v); shop.set(d, s); }
    }
    const out = [];
    if (F.daysBetween(from, end) > 62) return out; // daily bars only for up to two months
    for (let d = from; d <= end; d = addDays(d, 1)) {
      const r = ran.get(d) || new Set(); const s = [...(shop.get(d) || [])].filter((v) => !r.has(v));
      out.push({ date: d, running: r.size, repair: s.length, idle: Math.max(0, veh.length - r.size - s.length) });
    }
    return out;
  }

  async function summary(query = {}) {
    const { from, to, pFrom, pTo } = periodOf(query);
    const filters = filtersOf(query);
    const data = await load();
    const cur = await compute(data, from, to, filters);
    const prev = await compute(data, pFrom, pTo, filters);
    const kpis = {};
    for (const [k, v] of Object.entries(cur.kpis)) kpis[k] = { value: v, previous: prev.kpis[k], change: r2(F.change(v, prev.kpis[k])) };

    // Cost per KM trend: every month with data, up to 12, ending with the period's last month.
    const firstData = [data.T, data.Fu, data.M].flat().reduce((m, x) => (x.d < m ? x.d : m), to);
    const trend = [];
    for (let i = 11; i >= 0; i -= 1) {
      const ym = prevMonth(ymOf(to), i); const [a, b] = monthBounds(ym);
      if (b < firstData) continue;
      const m = await compute(data, a, b > to ? to : b, filters);
      trend.push({ month: ym, km: m.kpis.totalKm, operating: m.kpis.operatingCost, fixed: m.kpis.fixedCost, overall: m.kpis.overallCost,
        costPerKm: m.kpis.overallCostPerKm, operatingPerKm: m.kpis.operatingCostPerKm, kmpl: m.kpis.kmpl });
    }

    const ranked = cur.vehicles.filter((v) => v.km >= MIN_KM_FOR_RANK && v.costPerKm !== null);
    const top10 = ranked.slice().sort((a, b) => b.costPerKm - a.costPerKm).slice(0, 10);
    const kmplVsBenchmark = cur.vehicles.filter((v) => v.kmpl !== null).map((v) => ({ Vehicle_No: v.Vehicle_No, kmpl: v.kmpl, benchmark: v.benchmark, fullTankKmpl: v.fullTankKmpl }))
      .sort((a, b) => (a.benchmark ? a.kmpl / a.benchmark : 9) - (b.benchmark ? b.kmpl / b.benchmark : 9) || a.kmpl - b.kmpl).slice(0, 15);
    const byOwnership = new Map();
    for (const v of cur.vehicles) {
      const o = v.Ownership || 'Not set';
      const x = byOwnership.get(o) || { ownership: o, vehicles: 0, km: 0, cost: 0, operating: 0, fixed: 0 };
      x.vehicles += 1; x.km += v.km; x.cost += v.overall; x.operating += v.operating; x.fixed += v.fixed; byOwnership.set(o, x);
    }
    const ownership = [...byOwnership.values()].map((x) => ({ ...x, km: r2(x.km), cost: r2(x.cost), operating: r2(x.operating), fixed: r2(x.fixed), costPerKm: r2(F.ratio(x.cost, x.km)) }));
    const budget = await budgetRows(data, from, to, filters);
    const sumBud = (pick) => budget.filter(pick).reduce((s, b) => s + (b.budget || 0), 0);
    const overallBudget = sumBud((b) => b.category === 'Overall') || sumBud((b) => b.category !== 'Overall');
    const operatingBudget = sumBud((b) => b.category !== 'Overall' && !FIXED_CATS.has(b.category));
    const targets = {
      overallCost: overallBudget || null, operatingCost: operatingBudget || null, totalKm: cur.kpis.targetKm, kmpl: cur.kpis.benchmarkKmpl,
      overallCostPerKm: overallBudget && cur.kpis.targetKm ? r2(overallBudget / cur.kpis.targetKm) : null,
    };
    const latestDate = [data.T, data.Fu, data.M].flat().reduce((m, x) => (x.d <= to && x.d > m ? x.d : m), '');
    const executive = await executiveOf(data, cur, prev, { from, to, pFrom, pTo }, filters);
    const uniq = (f) => [...new Set(data.vehicles.map(f).filter(Boolean))].sort();
    return {
      from, to, previous: { from: pFrom, to: pTo }, filters, filtered: cur.filtered,
      options: { branches: uniq((v) => v.Branch), types: uniq((v) => v.Vehicle_Type), ownerships: ['Own', 'Leased', 'Hired', 'Not set'],
        vehicles: data.vehicles.filter((v) => v.Status !== 'Inactive').map((v) => ({ id: v.Vehicle_ID, no: v.Vehicle_No })) },
      kpis, targets, categories: cur.categories, vehicles: cur.vehicles, top10, kmplVsBenchmark, trend, ownership, budget,
      daily: dailyStatus(data, from, to, filters), inputs: inputs(data), minKmForRank: MIN_KM_FOR_RANK, latestDate, scope: data.scope,
      odometerChecks: odometerChecks(data, from, to, filters),
      executive, // 29 Dec 2026: MD / CFO view – current vs previous, expense analysis, cost drivers, leakage table
      salaryBasis: cur.salaryBasis, // 29 Dec 2026: which months used earned gross, an estimate from fixed gross, or the driver master
    };
  }

  /** Executive view of the period (see mis.executive.js). */
  const tracking = createTrackingService({ db, clock });
  async function executiveOf(data, cur, prev, { from, to, pFrom, pTo }, filters = {}) {
    const [emp, brk] = await Promise.all([rowsOf('transportEmployees'), rowsOf('breakdowns')]);
    const strength = emp.filter((e) => String(e.Status || 'Active').trim() !== 'Inactive').length || null;
    const [mS, mE] = monthBounds(ymOf(from));
    const partial = from === mS && ymOf(to) === ymOf(from) && to !== mE ? F.daysBetween(from, to) : 0;
    let al = [];
    try { al = (await alerts({ from, to })).alerts; } catch { al = []; }
    let basis = null;
    try {
      const a = await tracking.amounts({ from, to });
      basis = { text: 'Amounts entered in OTMS (submitted); overtime approved only, after the daily cap.', pending: a.Pending, rejected: a.Rejected, approved: a.Approved, byModule: a.byModule };
    } catch { basis = { text: 'Amounts entered in OTMS (submitted); overtime approved only, after the daily cap.' }; }
    const breakdowns = brk.map((b) => ({ d: anyDate(b.Event_Date), v: key(b.Vehicle_ID) })).filter((b) => b.d);
    return buildExecutive({
      cur, prev, curRange: { from, to }, prevRange: { from: pFrom, to: pTo }, partial, strength,
      records: { ...data, breakdowns }, alerts: filters.vehicle || filters.vtype || filters.branch || filters.ownership ? [] : al, basis,
    });
  }

  /** Every entry behind one vehicle's figures for the period (click on a vehicle in Fleet MIS). */
  async function vehicleEntries(query = {}) {
    const { from, to } = periodOf(query);
    const data = await load();
    const id = key(query.vehicle);
    const v = data.vehicles.find((x) => key(x.Vehicle_ID) === id);
    const inP = (d) => Boolean(d) && d >= from && d <= to;
    const mine = (x) => x.v === id;
    const otherIn = (x) => (x.fixed ? F.spreadAmount(x.amount, x.d, x.months, from, to) : (inP(x.d) ? x.amount : 0));
    return {
      from, to, vehicle: v ? { Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '' } : null,
      trips: data.T.filter((t) => mine(t) && inP(t.d)).map((t) => ({ id: t.id, date: t.d, km: t.km, passengers: t.pax, driver: t.driverName })),
      fuel: data.Fu.filter((f) => mine(f) && inP(f.d)).map((f) => ({ id: f.id, date: f.d, product: f.product, litres: f.litres, amount: f.amount, odometer: f.km, full: f.full, bill: f.bill })),
      maintenance: data.M.filter((m) => mine(m) && inP(m.d)).map((m) => ({ id: m.id, date: m.d, work: m.desc, category: m.cat, type: m.type, vendor: m.vendor, amount: m.amount })),
      tolls: data.G.filter((x) => mine(x) && inP(x.d)).map((x) => ({ date: x.d, plaza: x.plaza, amount: x.amount })),
      food: data.Fo.filter((f) => mine(f) && inP(f.d)).map((f) => ({ date: f.d, driver: f.driverName, amount: f.amount })),
      other: data.O.filter((x) => mine(x) && otherIn(x)).map((x) => ({ id: x.id, date: x.d, category: x.cat, amount: x.amount, months: x.months, inPeriod: r2(otherIn(x)) })),
      accidents: data.A.filter((a) => mine(a) && inP(a.d)).map((a) => ({ id: a.id, date: a.d, description: a.desc, cost: r2(a.cost), claim: a.status })),
      tyres: data.Ty.filter((t) => mine(t) && inP(t.fitted)).map((t) => ({ id: t.Tyre_ID, serial: t.Serial_No, date: t.fitted, cost: (F.num(t.Tyre_Cost) || 0) + (F.num(t.Retread_Cost) || 0) })),
    };
  }

  /** Driver performance scorecard for the period. */
  async function drivers(query = {}) {
    const { from, to } = periodOf(query);
    const data = await load();
    const ot = await overtimeFor(from, to, data.misIds);
    const inP = (d) => d >= from && d <= to;
    // Rostered days: the month's working days set on the Cleaning screen, else every day except Sundays.
    let rostered = 0;
    for (let ym = ymOf(from); ym <= ymOf(to); ym = prevMonth(ym, -1)) {
      const [a, b] = monthBounds(ym); const s = a > from ? a : from; const e = b < to ? b : to;
      const set = data.working.get(ym);
      if (set) rostered += set * (F.daysBetween(s, e) / F.daysBetween(a, b));
      else for (let d = s; d <= e; d = addDays(d, 1)) if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) rostered += 1;
    }
    const byKey = new Map();
    const master = new Map();
    for (const d of data.drivers) { master.set(key(d.Driver_ID), d); master.set(nameKey(d.Driver_Name), d); }
    const slot = (idKey, name) => {
      const m = (idKey && master.get(idKey)) || master.get(nameKey(name));
      const k = m ? key(m.Driver_ID) : nameKey(name);
      if (!k) return null;
      if (!byKey.has(k)) byKey.set(k, { Driver_ID: m ? m.Driver_ID : '', Employee_ID: m ? m.Employee_ID || '' : '', Driver_Name: m ? m.Driver_Name : name, joiningDate: m ? anyDate(m.Joining_Date) || '' : '', inMaster: Boolean(m), days: new Set(), trips: 0, km: 0, passengers: 0, onTime: 0, late: 0, food: 0, overtime: 0, checks: 0, cleanOk: 0, alcoholFail: 0, uniformOk: 0, accidents: 0, accidentCost: 0 });
      return byKey.get(k);
    };
    for (const t of data.T) { if (!inP(t.d)) continue; const s = slot(t.driver, t.driverName); if (!s) continue; s.days.add(t.d); s.trips += 1; s.km += t.km; s.passengers += t.pax; if (t.arrival === 'On time') s.onTime += 1; if (t.arrival === 'Late') s.late += 1; }
    for (const f of data.Fo) { if (!inP(f.d)) continue; const s = slot(f.driver, f.driverName); if (s) s.food += f.amount; }
    for (const c of data.C) { if (!inP(c.d)) continue; const s = slot(c.driver, c.driverName); if (!s) continue; s.checks += 1; if (c.clean) s.cleanOk += 1; if (!c.alcohol) s.alcoholFail += 1; if (c.uniform) s.uniformOk += 1; }
    for (const a of data.A) { if (!inP(a.d)) continue; const s = slot(a.driver, a.driverName); if (s) { s.accidents += 1; s.accidentCost += a.cost; } }
    for (const [k, amt] of ot.byDriver) { const s = byKey.get(k) || slot(k, k); if (s) s.overtime += amt; }
    const rows = [...byKey.values()].filter((s) => s.trips || s.checks || s.food || s.overtime || s.accidents).map((s) => {
      const util = F.percent(s.days.size, rostered);
      const onTimePct = F.percent(s.onTime, s.onTime + s.late);
      const cleanPct = F.percent(s.cleanOk, s.checks);
      // Score out of 100: on time 35 · days driven 30 · cleaning OK 20 · no accident 10 · alcohol check passed 5 (missing parts left out).
      const parts = [[onTimePct, 35], [util === null ? null : Math.min(100, util), 30], [cleanPct, 20], [s.accidents ? 0 : 100, 10], [s.checks ? (s.alcoholFail ? 0 : 100) : null, 5]];
      const have = parts.filter(([v]) => v !== null);
      const weight = have.reduce((t, [, w]) => t + w, 0);
      const score = weight ? have.reduce((t, [v, w]) => t + v * w, 0) / weight : null;
      return {
        Driver_ID: s.Driver_ID, Employee_ID: s.Employee_ID, Driver_Name: s.Driver_Name, joiningDate: s.joiningDate, experience: experienceText(s.joiningDate, toIstDate(clock())), inMaster: s.inMaster,
        daysDriven: s.days.size, trips: s.trips, km: r2(s.km), passengers: s.passengers, utilization: r2(util), onTime: s.onTime, late: s.late, onTimePct: r2(onTimePct),
        checks: s.checks, cleanPct: r2(cleanPct), alcoholFail: s.alcoholFail, uniformPct: r2(F.percent(s.uniformOk, s.checks)),
        accidents: s.accidents, accidentCost: r2(s.accidentCost), overtime: r2(s.overtime), food: r2(s.food), score: score === null ? null : Math.round(score),
      };
    }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.km - a.km);
    return { from, to, rosteredDays: r2(rostered), rows };
  }

  /** Tyres: KM run and cost per KM for each tyre; fleet tyre cost per KM = all tyre cost ÷ all tyre KM. */
  async function tyres() {
    const data = await load();
    const latest = new Map();
    for (const t of data.T) if (t.close !== null && t.close > (latest.get(t.v) || 0)) latest.set(t.v, t.close);
    for (const f of data.Fu) if (f.km !== null && f.km > (latest.get(f.v) || 0)) latest.set(f.v, f.km);
    const round3 = (n) => Math.round(n * 1000) / 1000;
    const rows = data.Ty.map((t) => {
      const c = F.tyreCostPerKm(t, F.num(t.Removed_KM) !== null ? null : latest.get(t.v));
      return { Tyre_ID: t.Tyre_ID, Serial_No: t.Serial_No, Brand: t.Brand || '', Vehicle_No: t.Vehicle_No || '', Position: t.Position || '', Status: t.Status || '',
        fitted: t.fitted || '', fittedKm: F.num(t.Fitted_KM), removed: t.removed || '', endKm: F.num(t.Removed_KM) ?? latest.get(t.v) ?? null, retreads: F.num(t.Retread_Count) || 0,
        km: c.km, cost: r2(c.cost), costPerKm: c.costPerKm === null ? null : round3(c.costPerKm) };
    });
    const withKm = rows.filter((r) => r.km);
    const totals = { tyres: rows.length, inUse: rows.filter((r) => r.Status === 'In use' || !r.Status).length, cost: r2(rows.reduce((s, r) => s + r.cost, 0)),
      costPerKm: withKm.length ? round3(withKm.reduce((s, r) => s + r.cost, 0) / withKm.reduce((s, r) => s + r.km, 0)) : null };
    const byBrand = new Map();
    for (const r of withKm) { const b = r.Brand || 'Not set'; const x = byBrand.get(b) || { brand: b, tyres: 0, km: 0, cost: 0 }; x.tyres += 1; x.km += r.km; x.cost += r.cost; byBrand.set(b, x); }
    return { rows, totals, brands: [...byBrand.values()].map((x) => ({ ...x, costPerKm: round3(x.cost / x.km) })).sort((a, b) => a.costPerKm - b.costPerKm) };
  }

  /** Document expiry and compliance: every active vehicle's documents and every active driver's licence. */
  async function compliance(query = {}) {
    const today = toIstDate(clock());
    const data = await load();
    const within = F.num(query.days) ?? 30;
    const state = (iso) => {
      if (!iso) return { state: 'missing', days: null };
      if (iso.startsWith(NEVER)) return { state: 'na', days: null };
      const left = F.daysBetween(today, iso) - 1;
      return { state: left < 0 ? 'expired' : left <= within ? 'soon' : 'valid', days: left };
    };
    const vehicles = data.vehicles.filter((v) => v.Status !== 'Inactive').map((v) => {
      const docs = {}; for (const [f, label] of DOC_FIELDS) { const iso = anyDate(v[f]); docs[label] = { date: iso || '', ...state(iso) }; }
      return { Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '', docs };
    });
    const driversOut = data.drivers.filter((d) => d.Status !== 'Inactive').map((d) => { const iso = anyDate(d.License_Expiry); return { Driver_ID: d.Driver_ID, Driver_Name: d.Driver_Name, License_No: d.License_No || '', date: iso || '', ...state(iso) }; });
    const count = (st) => vehicles.reduce((n, v) => n + Object.values(v.docs).filter((x) => x.state === st).length, 0) + driversOut.filter((d) => d.state === st).length;
    return { today, within, documents: DOC_FIELDS.map(([, l]) => l), vehicles, drivers: driversOut, counts: { expired: count('expired'), soon: count('soon'), valid: count('valid'), missing: count('missing') } };
  }

  /**
   * Alerts with a plain-language insight: the problem, the rupee impact (when it can be worked out) and an action.
   * Limits: App_Settings (Admin › Alert settings), overridden by the query for a one-off look.
   */
  async function alerts(query = {}) {
    const { from, to, today } = periodOf(query);
    const data = await load();
    const L = { ...DEFAULT_LIMITS, ...data.limits };
    for (const k of Object.keys(DEFAULT_LIMITS)) { const n = F.num(query[k]); if (n !== null && n >= 0 && n <= 100000) L[k] = n; }
    const cur = await compute(data, from, to);
    const out = [];
    const add = (a) => out.push({ impact: null, due: '', ...a });

    // 1. Mileage below benchmark (or below the vehicle-type average when no benchmark is set).
    const typeAvg = new Map();
    for (const v of cur.vehicles) if (v.kmpl !== null) { const t = typeAvg.get(v.Vehicle_Type) || { km: 0, l: 0 }; t.km += v.mileageKm; t.l += v.mileageLitres; typeAvg.set(v.Vehicle_Type, t); }
    for (const v of cur.vehicles) {
      if (v.kmpl === null) continue;
      const t = typeAvg.get(v.Vehicle_Type);
      const base = v.benchmark || (t && t.l > 0 ? t.km / t.l : null);
      if (!base || v.kmpl >= base * (1 - L.kmplBelowPct / 100)) continue;
      const rate = F.ratio(v.fuel - v.adblue, v.fuelLitres) || 0;
      add({
        type: 'Low mileage', severity: v.kmpl < base * 0.8 ? 'high' : 'medium', vehicle: v.Vehicle_No, impact: r2((v.mileageLitres - v.mileageKm / base) * rate),
        problem: `${v.Vehicle_No} gave ${v.kmpl} KM per litre, ${Math.round((1 - v.kmpl / base) * 100)}% below ${v.benchmark ? 'its benchmark' : `the ${v.Vehicle_Type || 'same-type'} average`} of ${r2(base)}.`,
        action: 'Check for fuel leakage or pilferage, tyre pressure, idling and driving style; compare the bunk bills with the odometer.',
      });
    }
    // 2. Cost per KM above the vehicle's own average of the 3 months before.
    const [p3From] = monthBounds(prevMonth(ymOf(from), 3)); const p3To = addDays(from, -1);
    const past = await compute(data, p3From, p3To);
    const pastBy = new Map(past.vehicles.map((v) => [v.Vehicle_ID, v]));
    for (const v of cur.vehicles) {
      const p = pastBy.get(v.Vehicle_ID);
      if (!p || v.km < MIN_KM_FOR_RANK || p.km < MIN_KM_FOR_RANK || v.costPerKm === null || p.costPerKm === null) continue;
      if (v.costPerKm <= p.costPerKm * (1 + L.costAbovePct / 100)) continue;
      add({
        type: 'Cost per KM up', severity: v.costPerKm > p.costPerKm * 1.3 ? 'high' : 'medium', vehicle: v.Vehicle_No, impact: r2((v.costPerKm - p.costPerKm) * v.km),
        problem: `${v.Vehicle_No} cost ₹${v.costPerKm}/KM against its 3-month average of ₹${p.costPerKm}/KM (+${Math.round((v.costPerKm / p.costPerKm - 1) * 100)}%).`,
        action: 'Open the vehicle in Fleet MIS (click its number) and look for unusual bills or low KM.',
      });
    }
    // 3. Idle: active vehicles with no trip for more than N days.
    const lastTrip = new Map();
    for (const t of data.T) if (t.d <= today && (!lastTrip.has(t.v) || t.d > lastTrip.get(t.v))) lastTrip.set(t.v, t.d);
    for (const v of data.vehicles) {
      if (v.Status === 'Inactive') continue;
      const last = lastTrip.get(key(v.Vehicle_ID));
      if (!last) continue;
      const idle = F.daysBetween(last, today) - 1;
      if (idle <= L.idleDays || idle > 60) continue;
      const daily = F.vehicleMonthlyFixed(v) / 30;
      add({
        type: 'Idle vehicle', severity: idle > 7 ? 'high' : 'low', vehicle: v.Vehicle_No, impact: daily > 0 ? r2(daily * idle) : null,
        problem: `${v.Vehicle_No} has no trip for ${idle} days (last trip ${dmy(last)}).`,
        action: daily > 0 ? 'Use it on a route, release it if hired, or record why it is standing.' : 'Use it on a route or record why it is standing (repair, no driver).',
      });
    }
    // 4. Dead KM above the limit (only where empty KM is entered).
    for (const v of cur.vehicles) {
      if (v.deadKmPct === null || v.deadKmPct <= L.deadKmPct) continue;
      add({
        type: 'High dead KM', severity: 'medium', vehicle: v.Vehicle_No, impact: v.costPerKm ? r2((v.deadKmPct / 100) * v.km * v.costPerKm) : null,
        problem: `${v.Vehicle_No} ran ${v.deadKmPct}% of its KM without passengers.`,
        action: 'Review the route and parking point; combine pick-ups or park nearer the first stop.',
      });
    }
    // 5. Documents and licences expiring within N days (or already expired) – 30, 15 and 7 day levels.
    const soon = addDays(today, L.docDays);
    const doc = (name, what, date) => {
      if (!date || date.startsWith(NEVER) || date > soon) return;
      const left = F.daysBetween(today, date) - 1;
      add({
        type: 'Document expiry', severity: left <= 7 ? 'high' : left <= 15 ? 'medium' : 'low', vehicle: name, due: date,
        problem: left < 0 ? `${what} of ${name} expired on ${dmy(date)}.` : `${what} of ${name} expires on ${dmy(date)} (${left} day${left === 1 ? '' : 's'} left).`,
        action: left < 0 ? 'Renew now – the vehicle should not run without it.' : 'Start the renewal and update the date in the Otto Reminder Sheet.',
      });
    };
    for (const v of data.vehicles) if (v.Status !== 'Inactive') for (const [f, label] of DOC_FIELDS) doc(v.Vehicle_No, label, anyDate(v[f]));
    for (const d of data.drivers) if (d.Status !== 'Inactive') doc(d.Driver_Name, 'Driving licence', anyDate(d.License_Expiry));
    // 6. Repeat repair: the same vehicle, the same work category (or two breakdowns) within N days.
    const byVeh = new Map();
    for (const m of data.M) if (m.v && !m.shared && m.d <= to) { const a = byVeh.get(m.v) || []; a.push(m); byVeh.set(m.v, a); }
    const vNo = new Map(data.vehicles.map((v) => [key(v.Vehicle_ID), v.Vehicle_No]));
    for (const [v, bills] of byVeh) {
      bills.sort((a, b) => a.d.localeCompare(b.d));
      for (let i = 1; i < bills.length; i += 1) {
        const b = bills[i]; if (b.d < from) continue;
        const cat = (x) => (x.cat && !/^service$/i.test(x.cat) ? x.cat.toLowerCase() : '');
        const same = (a) => (cat(b) && cat(a) === cat(b)) || (a.type === 'Breakdown' && b.type === 'Breakdown');
        if (!cat(b) && b.type !== 'Breakdown') continue;
        const prior = bills.slice(0, i).reverse().find((a) => same(a) && F.daysBetween(a.d, b.d) - 1 <= L.repeatRepairDays);
        if (!prior) continue;
        const k = cat(b) && cat(prior) === cat(b) ? b.cat : 'Breakdown';
        add({
          type: 'Repeat repair', severity: 'medium', vehicle: vNo.get(v) || v, impact: r2(b.amount),
          problem: `${vNo.get(v) || v}: ${k.toLowerCase()} again on ${dmy(b.d)}, ${F.daysBetween(prior.d, b.d) - 1} days after the last one (${prior.id}).`,
          action: 'Ask the workshop for the root cause and check whether the first job is under warranty.',
        });
      }
    }
    // 7. Fuel filled above the tank size.
    for (const v of cur.vehicles) {
      if (!v.overFill) continue;
      add({
        type: 'Over-fill', severity: 'high', vehicle: v.Vehicle_No,
        problem: `${v.Vehicle_No} has ${v.overFill} fill${v.overFill > 1 ? 's' : ''} above its tank size in this period.`,
        action: 'Check the bills with the bunk – a fill larger than the tank is not possible.',
      });
    }
    // 8. Odometer gap: a trip starts more than N KM after the previous trip of the same vehicle closed.
    const tripsBy = new Map();
    for (const t of data.T) if (t.v && t.start !== null && t.close !== null) { const a = tripsBy.get(t.v) || []; a.push(t); tripsBy.set(t.v, a); }
    for (const [v, list] of tripsBy) {
      list.sort((a, b) => a.start - b.start || a.d.localeCompare(b.d));
      let gaps = 0; let gapKm = 0; let example = null;
      for (let i = 1; i < list.length; i += 1) {
        const t = list[i]; if (t.d < from || t.d > to) continue;
        const gap = t.start - list[i - 1].close;
        if (gap > L.odometerGapKm) { gaps += 1; gapKm += gap; if (!example) example = { t, gap }; }
      }
      if (!gaps) continue;
      add({
        type: 'Odometer gap', severity: gapKm > 500 ? 'medium' : 'low', vehicle: vNo.get(v) || v,
        problem: `${vNo.get(v) || v}: ${gaps} gap${gaps > 1 ? 's' : ''} in the odometer (${Math.round(gapKm)} KM not covered by trips), e.g. ${Math.round(example.gap)} KM before ${example.t.id} on ${dmy(example.t.d)}.`,
        action: 'Find the missing trip(s) or note the reason (workshop run, outstation, personal use).',
      });
    }
    // 9. Preventive service due: by KM or by date since the last Preventive maintenance bill.
    const latestKm = new Map();
    for (const t of data.T) if (t.close !== null && t.close > (latestKm.get(t.v) || 0)) latestKm.set(t.v, t.close);
    for (const v of data.vehicles) {
      if (v.Status === 'Inactive') continue;
      const everyKm = F.num(v.Service_Interval_KM); const everyDays = F.num(v.Service_Interval_Days);
      if (!everyKm && !everyDays) continue;
      const id = key(v.Vehicle_ID);
      const last = (byVeh.get(id) || []).filter((m) => m.type === 'Preventive').sort((a, b) => b.d.localeCompare(a.d))[0];
      if (!last) {
        add({ type: 'Service due', severity: 'low', vehicle: v.Vehicle_No, problem: `${v.Vehicle_No} has a service interval but no Preventive maintenance bill yet.`, action: 'Enter the last service as a maintenance bill with Service type = Preventive.' });
        continue;
      }
      const kmNow = latestKm.get(id);
      const kmLeft = everyKm && last.km !== null && kmNow ? everyKm - (kmNow - last.km) : null;
      const dueDate = everyDays ? addDays(last.d, everyDays) : null;
      const daysLeft = dueDate ? F.daysBetween(today, dueDate) - 1 : null;
      const kmSoon = kmLeft !== null && kmLeft <= Math.max(500, everyKm * 0.05);
      const dateSoon = daysLeft !== null && daysLeft <= L.serviceDueDays;
      if (!kmSoon && !dateSoon) continue;
      const overdue = (kmLeft !== null && kmLeft < 0) || (daysLeft !== null && daysLeft < 0);
      add({
        type: 'Service due', severity: overdue ? 'high' : 'medium', vehicle: v.Vehicle_No, due: dueDate || '',
        problem: `${v.Vehicle_No}: preventive service ${overdue ? 'overdue' : 'due soon'} – ${[kmLeft !== null ? `${Math.round(kmLeft)} KM left` : '', daysLeft !== null ? `${daysLeft} days left (${dmy(dueDate)})` : ''].filter(Boolean).join(', ')}; last service ${dmy(last.d)}.`,
        action: 'Book the workshop; a missed service leads to breakdowns and higher fuel use.',
      });
    }
    // 10. Budget overrun for the period (categories with a budget).
    for (const b of await budgetRows(data, from, to, {})) {
      if (!b.budget || b.actual <= b.budget) continue;
      add({
        type: 'Over budget', severity: b.variancePct > 10 ? 'high' : 'medium', vehicle: '', impact: r2(b.actual - b.budget),
        problem: `${b.category} for ${b.month}: ₹${Math.round(b.actual).toLocaleString('en-IN')} spent against a budget of ₹${Math.round(b.budget).toLocaleString('en-IN')} (+${b.variancePct}%).`,
        action: 'Open Fleet MIS for this month and see which vehicles drove the extra cost.',
      });
    }
    const order = { high: 0, medium: 1, low: 2 };
    out.sort((a, b) => order[a.severity] - order[b.severity] || (b.impact || 0) - (a.impact || 0));
    const counts = out.reduce((c, a) => { c[a.severity] += 1; return c; }, { high: 0, medium: 0, low: 0 });
    const impact = r2(out.reduce((s, a) => s + (a.impact > 0 && a.type !== 'Document expiry' ? a.impact : 0), 0));
    return { from, to, today, limits: L, alerts: out, counts, impact };
  }

  /**
   * Monthly MIS pack for the 3-page PDF (26 Dec 2026). `month` = YYYY-MM (default: this month).
   *   page 1–2: the month's figures, a 3-month comparison and the quarter (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar) vs the
   *             quarter before
   *   page 3:   gaps found, possible cost leakages (with ₹), and recommendations written as a process audit.
   * Text marks key words with **…** for bold.
   */
  async function pack(query = {}) {
    const today = toIstDate(clock());
    // A chosen period (from / to, as on the Fleet MIS screen) or a whole month (default: this month).
    const pFrom = anyDate(query.from); const pTo = anyDate(query.to);
    const usePeriod = pFrom && pTo && pFrom <= pTo;
    const month = usePeriod ? pTo.slice(0, 7) : (/^\d{4}-\d{2}$/.test(String(query.month || '')) ? query.month : today.slice(0, 7));
    const [monthFrom, mEnd] = monthBounds(month);
    const mFrom = usePeriod ? pFrom : monthFrom;
    const mTo = usePeriod ? (pTo > today ? today : pTo) : (mEnd > today ? today : mEnd);
    const data = await load();
    const figures = async (a, b) => { const c = await compute(data, a, b); return { from: a, to: b, kpis: c.kpis, cat: c.cat, vehicles: c.vehicles }; };
    const cur = await figures(mFrom, mTo);
    const months = [];
    // last 6 months, month by month
    for (let i = 5; i >= 0; i -= 1) { const ym = prevMonth(month, i); const [a, b] = monthBounds(ym); months.push({ month: ym, ...(await figures(a, b > today ? today : b)) }); }
    const qStartMonth = (ym) => { const m = Number(ym.slice(5, 7)); const y = Number(ym.slice(0, 4)); const sm = [4, 7, 10, 1][Math.floor(((m + 8) % 12) / 3)]; return `${sm > m ? y - 1 : y}-${String(sm).padStart(2, '0')}`; };
    const qName = (ym) => { const m = Number(ym.slice(5, 7)); const y = Number(ym.slice(0, 4)); const fy = m >= 4 ? y : y - 1; return `Q${Math.floor(((m + 8) % 12) / 3) + 1} FY ${fy}-${String(fy + 1).slice(2)}`; };
    const q0 = qStartMonth(month); const q0From = `${q0}-01`; const q0To = (() => { const e = monthBounds(prevMonth(q0, -2))[1]; return e > today ? today : e; })();
    const qp = prevMonth(q0, 3); const qpFrom = `${qp}-01`; const qpTo = monthBounds(prevMonth(qp, -2))[1];
    const quarter = { current: { name: qName(q0), ...(await figures(q0From, q0To)) }, previous: { name: qName(qp), ...(await figures(qpFrom, qpTo)) } };
    const al = await alerts({ from: mFrom, to: mTo });
    const fill = inputs(data).filter((i) => i.of !== null && i.of > 0);

    const n = (c, one, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;
    // ---- Gaps found
    const gaps = [];
    const lowFill = fill.filter((i) => i.filled / i.of < 0.5);
    for (const i of lowFill) gaps.push({ area: 'Data', gap: `**${i.field}** filled for only ${i.filled} of ${i.of}`, effect: `${i.needed} cannot be measured – costs here are **not controlled**.` });
    const k = cur.kpis;
    if (k.trips && !k.fuelLitres) gaps.push({ area: 'Fuel', gap: '**No fuel fills** recorded against trips this month', effect: 'Fuel cost per KM cannot be checked – **high leakage risk**.' });
    const noFuel = cur.vehicles.filter((v) => v.km > 300 && !v.fuelLitres);
    if (noFuel.length) gaps.push({ area: 'Fuel', gap: `**${n(noFuel.length, 'vehicle')}** ran over 300 KM with **no fuel bill** (${noFuel.slice(0, 5).map((v) => v.Vehicle_No).join(', ')}${noFuel.length > 5 ? '…' : ''})`, effect: 'Fuel is being bought without bills, or bills are not entered – **unverified spend**.' });
    const noTrips = cur.vehicles.filter((v) => !v.km && v.fuelLitres > 0);
    if (noTrips.length) gaps.push({ area: 'Trips', gap: `**${n(noTrips.length, 'vehicle')}** have **fuel but no trips** (${noTrips.slice(0, 5).map((v) => v.Vehicle_No).join(', ')}${noTrips.length > 5 ? '…' : ''})`, effect: 'Fuel without KM is a **classic pilferage pattern**.' });
    const byType = (t) => al.alerts.filter((a) => a.type === t);
    if (byType('Odometer gap').length) gaps.push({ area: 'Trips', gap: `**Odometer gaps** on ${byType('Odometer gap').length} vehicles`, effect: 'KM run without a trip entry – **unrecorded running**.' });
    if (byType('Document expiry').some((a) => a.severity === 'high')) gaps.push({ area: 'Compliance', gap: `**${n(byType('Document expiry').filter((a) => a.severity === 'high').length, 'document')}** expired or expiring within 7 days`, effect: '**Penalty and insurance risk**; a claim can be rejected.' });

    // ---- Possible cost leakages (₹)
    const sumImpact = (t) => byType(t).reduce((s2, a) => s2 + (a.impact > 0 ? a.impact : 0), 0);
    const leaks = [
      ['Excess fuel vs benchmark / type average', 'Low mileage', 'Fuel'],
      ['Cost per KM above the 3-month average', 'Cost per KM up', 'Running cost'],
      ['Repeat repairs within 30 days', 'Repeat repair', 'Maintenance'],
      ['Fixed cost of idle vehicles', 'Idle vehicle', 'Fleet use'],
      ['Running without passengers (dead KM)', 'High dead KM', 'Routes'],
      ['Spend above budget', 'Over budget', 'Budget'],
    ].map(([label, type, area]) => ({ area, leak: label, cases: byType(type).length, amount: r2(sumImpact(type)) })).filter((x) => x.cases);
    if (byType('Over-fill').length) leaks.push({ area: 'Fuel', leak: 'Fills larger than the tank', cases: byType('Over-fill').length, amount: null });
    const leakTotal = r2(leaks.reduce((s2, x) => s2 + (x.amount || 0), 0));

    // ---- Recommendations (process audit view)
    const rec = [];
    const add = (area, finding, action, owner, saving = null) => rec.push({ area, finding, action, owner, saving });
    if (byType('Low mileage').length) add('Fuel control', `**${n(byType('Low mileage').length, 'vehicle')}** below mileage norm`, 'Mark every fill **Full tank Yes/No**, set a **benchmark KM/L** per vehicle, and audit the bunk bill against the **odometer** weekly.', 'Manager – Fleet', r2(sumImpact('Low mileage')));
    if (noFuel.length || noTrips.length) add('Fuel control', '**Fuel and trips do not match** for some vehicles', 'No fuel without a **trip entry**; no trip over 300 KM without a **fuel bill** – check daily in Daily Entry › Fuel.', 'Data entry + Manager – Fleet');
    if (byType('Repeat repair').length) add('Maintenance', `**${n(byType('Repeat repair').length, 'repeat repair')}** in 30 days`, 'Ask for **root cause** and **warranty** on the first job; use **2 quotations** for bills above ₹10,000.', 'Sr. Manager – Admin', r2(sumImpact('Repeat repair')));
    if (byType('Idle vehicle').length) add('Fleet use', `**${n(byType('Idle vehicle').length, 'vehicle')} idle** over ${al.limits.idleDays} days`, 'Re-assign idle buses through **Bus allocation**; review whether the fleet size is right.', 'Manager – Fleet', r2(sumImpact('Idle vehicle')));
    if (k.deadKmPct !== null && k.deadKmPct > 20) add('Routes', `**Dead KM ${k.deadKmPct}%**`, 'Re-plan routes and **parking points** to cut empty running.', 'Manager – Fleet');
    if (byType('Over budget').length) add('Budget', `**${n(byType('Over budget').length, 'category', 'categories')} over budget**`, 'Monthly **budget review**; approval needed before spend beyond budget.', 'Head – Factory & WH', r2(sumImpact('Over budget')));
    if (lowFill.length) add('Data discipline', `**${n(lowFill.length, 'key input')}** mostly empty`, `Fill **${lowFill.slice(0, 3).map((i) => i.field).join(', ')}** – without them cost per KM and leakages cannot be measured.`, 'Admin');
    add('Controls', '**Month-end close**', 'Lock each month after approval in **Admin › Month lock** so figures cannot change after sign-off.', 'Admin');
    add('Controls', '**Segregation of duties**', '**Entry** by data entry, **approval** by Manager – Fleet / Sr. Manager – Admin, **final authorization** by Head – Factory & WH – on every payment sheet.', 'All');
    if (byType('Document expiry').length) add('Compliance', `**${n(byType('Document expiry').length, 'document')}** due within ${al.limits.docDays} days`, 'Renew **before expiry**; keep the Otto Reminder Sheet up to date.', 'Sr. Manager – Admin');

    // ---- Case list: every finding with its date, vehicle, the driver who operated it and the entry ID to check.
    const vById = new Map(data.vehicles.map((v) => [key(v.Vehicle_ID), v]));
    const vNoOf = (id) => (vById.get(id) || {}).Vehicle_No || id;
    const tripsOf = new Map();
    for (const t of data.T) { const a = tripsOf.get(t.v) || []; a.push(t); tripsOf.set(t.v, a); }
    for (const a of tripsOf.values()) a.sort((x, y) => x.d.localeCompare(y.d));
    const uniq = (a) => [...new Set(a.filter(Boolean))];
    /** Who drove vehicle v on date d; when nobody did, the last driver before that day. */
    const driverOn = (v, d) => {
      const list = tripsOf.get(v) || [];
      const same = uniq(list.filter((t) => t.d === d).map((t) => t.driverName));
      if (same.length) return same.join(', ');
      const last = [...list].reverse().find((t) => t.d < d && t.driverName);
      return last ? `${last.driverName} (last trip ${dmy(last.d)})` : '—';
    };
    const driversIn = (v, a, b) => uniq((tripsOf.get(v) || []).filter((t) => t.d >= a && t.d <= b).map((t) => t.driverName)).join(', ') || '—';
    const inMonth = (d) => d >= mFrom && d <= mTo;
    const cases = [];
    const addCase = (c) => cases.push({ date: '', vehicle: '', driver: '', entry: '', finding: '', detail: '', amount: null, ...c });
    const lowSet = new Set(byType('Low mileage').map((a) => a.vehicle));
    for (const f of data.Fu) {
      if (!inMonth(f.d) || !f.v) continue;
      const v = vById.get(f.v) || {}; const tank = F.num(v.Tank_Capacity);
      if (tank && f.litres > tank) addCase({ date: f.d, vehicle: vNoOf(f.v), driver: driverOn(f.v, f.d), entry: f.id, finding: 'Fill larger than the tank', detail: `${f.litres} L filled, tank ${tank} L${f.bill ? ` · bill ${f.bill}` : ''}`, amount: f.amount });
      else if (lowSet.has(vNoOf(f.v))) addCase({ date: f.d, vehicle: vNoOf(f.v), driver: driverOn(f.v, f.d), entry: f.id, finding: 'Low mileage – fill to check', detail: `${f.litres} L${f.km !== null ? ` at ${formatKm(f.km)} KM` : ''}${f.full ? ' · full tank' : ''}${f.bill ? ` · bill ${f.bill}` : ''}`, amount: f.amount });
    }
    const noTripSet = new Set(noTrips.map((v) => key(v.Vehicle_ID)));
    for (const f of data.Fu) if (inMonth(f.d) && noTripSet.has(f.v)) addCase({ date: f.d, vehicle: vNoOf(f.v), driver: driverOn(f.v, f.d), entry: f.id, finding: 'Fuel but no trips', detail: `${f.litres} L${f.bill ? ` · bill ${f.bill}` : ''}`, amount: f.amount });
    for (const v of noFuel) {
      const list = (tripsOf.get(key(v.Vehicle_ID)) || []).filter((t) => inMonth(t.d));
      addCase({ date: list.length ? `${list[0].d}|${list[list.length - 1].d}` : mFrom, vehicle: v.Vehicle_No, driver: driversIn(key(v.Vehicle_ID), mFrom, mTo), entry: `${list.length} trips`, finding: 'Ran without a fuel bill', detail: `${formatKm(v.km)} KM run, no fuel entered this month` });
    }
    for (const m of data.M) {
      if (!inMonth(m.d) || !m.v || m.shared) continue;
      const a = byType('Repeat repair').find((x) => x.vehicle === vNoOf(m.v) && x.problem.includes(dmy(m.d)));
      if (a) { const prior = (a.problem.match(/\(([^)]+)\)\.?$/) || [])[1] || ''; addCase({ date: m.d, vehicle: vNoOf(m.v), driver: driverOn(m.v, m.d), entry: m.id, finding: 'Repeat repair', detail: `${m.cat || m.type}${m.desc ? ` – ${m.desc}` : ''}${prior ? ` · earlier bill ${prior}` : ''}`, amount: m.amount }); }
    }
    for (const [v, list] of tripsOf) {
      const sorted = list.filter((t) => t.start !== null && t.close !== null).sort((x, y) => x.start - y.start || x.d.localeCompare(y.d));
      for (let i = 1; i < sorted.length; i += 1) {
        const t = sorted[i]; if (!inMonth(t.d)) continue;
        const gap = t.start - sorted[i - 1].close;
        if (gap > al.limits.odometerGapKm) addCase({ date: t.d, vehicle: vNoOf(v), driver: t.driverName || '—', entry: t.id, finding: 'Odometer gap', detail: `${formatKm(gap)} KM not covered – trip starts ${formatKm(t.start)}, earlier trip ${sorted[i - 1].id} closed ${formatKm(sorted[i - 1].close)}` });
      }
    }
    for (const a of byType('Idle vehicle')) {
      const id = [...vById.keys()].find((k) => vNoOf(k) === a.vehicle); const last = [...(tripsOf.get(id) || [])].reverse()[0];
      addCase({ date: last ? last.d : '', vehicle: a.vehicle, driver: last ? last.driverName || '—' : '—', entry: last ? last.id : '', finding: 'Idle vehicle', detail: a.problem.replace(`${a.vehicle} `, ''), amount: a.impact });
    }
    for (const a of byType('Cost per KM up')) { const id = [...vById.keys()].find((k) => vNoOf(k) === a.vehicle); addCase({ date: `${mFrom}|${mTo}`, vehicle: a.vehicle, driver: driversIn(id, mFrom, mTo), finding: 'Cost per KM up', detail: a.problem.replace(`${a.vehicle} `, ''), amount: a.impact }); }
    for (const a of byType('High dead KM')) { const id = [...vById.keys()].find((k) => vNoOf(k) === a.vehicle); addCase({ date: `${mFrom}|${mTo}`, vehicle: a.vehicle, driver: driversIn(id, mFrom, mTo), finding: 'High dead KM', detail: a.problem.replace(`${a.vehicle} `, ''), amount: a.impact }); }
    for (const a of byType('Document expiry')) addCase({ date: a.due, vehicle: vById.size && [...vById.values()].some((v) => v.Vehicle_No === a.vehicle) ? a.vehicle : '', driver: [...vById.values()].some((v) => v.Vehicle_No === a.vehicle) ? '' : a.vehicle, finding: 'Document expiry', detail: a.problem });
    const firstDate = (c) => String(c.date).split('|')[0] || '9999';
    cases.sort((x, y) => x.finding.localeCompare(y.finding) || firstDate(x).localeCompare(firstDate(y)) || x.vehicle.localeCompare(y.vehicle));

    const pickKpis = (f) => ({ overall: f.kpis.overallCost, operating: f.kpis.operatingCost, fixed: f.kpis.fixedCost, employee: f.kpis.employeeCost, km: f.kpis.totalKm, trips: f.kpis.trips, costPerKm: f.kpis.overallCostPerKm, operatingPerKm: f.kpis.operatingCostPerKm, kmpl: f.kpis.kmpl, utilization: f.kpis.dayUtilization, cat: f.cat });
    // ---- Slide 3: one line per leakage – what was found, ₹ for the period and a year, C&B recommendation, owner.
    const periodDays = Math.max(1, F.daysBetween(mFrom, mTo));
    const yearOf = (x) => (x ? r2((x * 365) / periodDays) : null);
    const topVeh = (list) => { const v = [...new Map(list.filter((a) => a.vehicle).sort((a, b) => (b.impact || 0) - (a.impact || 0)).map((a) => [a.vehicle, a])).keys()]; return v.length ? `${v.slice(0, 3).join(', ')}${v.length > 3 ? ` +${v.length - 3} more` : ''}` : ''; };
    const deckLeaks = [];
    const leakLine = (type, area, what, rec2, owner) => {
      const list = byType(type); if (!list.length) return;
      const amount = r2(list.reduce((t, a) => t + (a.impact > 0 ? a.impact : 0), 0));
      deckLeaks.push({ area, leak: what(list), found: topVeh(list), cases: list.length, amount: amount || null, annual: yearOf(amount), recommendation: rec2, owner });
    };
    leakLine('Low mileage', 'Fuel', (l) => `**${n(l.length, 'vehicle')}** below mileage benchmark`, '**Full-tank** fills only, weekly **bunk bill vs odometer** check, set **benchmark KM/L** per vehicle', 'Manager – Fleet');
    leakLine('Over-fill', 'Fuel', (l) => `**${n(l.length, 'vehicle')}** with fills larger than the tank`, 'Verify bills with the bunk; **fuel card / credit bill** only, no cash fills', 'Manager – Fleet');
    if (noTrips.length) deckLeaks.push({ area: 'Fuel', leak: `**${n(noTrips.length, 'vehicle')}** got fuel with **no trips**`, found: noTrips.slice(0, 3).map((v) => v.Vehicle_No).join(', '), cases: noTrips.length, amount: r2(noTrips.reduce((t, v) => t + (v.fuel || 0), 0)) || null, annual: yearOf(r2(noTrips.reduce((t, v) => t + (v.fuel || 0), 0))), recommendation: '**No trip entry, no fuel** – daily match of fuel and trip sheets', owner: 'Data entry + Manager – Fleet' });
    if (noFuel.length) deckLeaks.push({ area: 'Fuel', leak: `**${n(noFuel.length, 'vehicle')}** ran 300+ KM with **no fuel bill**`, found: noFuel.slice(0, 3).map((v) => v.Vehicle_No).join(', '), cases: noFuel.length, amount: null, annual: null, recommendation: 'Enter every fill the **same day**; unbilled fuel = **unverified spend**', owner: 'Data entry' });
    leakLine('Repeat repair', 'Maintenance', (l) => `**${n(l.length, 'repeat repair')}** within ${al.limits.repeatRepairDays} days`, '**Root cause + warranty** on first job; **2 quotations** above ₹10,000', 'Sr. Manager – Admin');
    leakLine('Cost per KM up', 'Running cost', (l) => `**${n(l.length, 'vehicle')}** cost per KM above their 3-month average`, 'Monthly **vehicle cost review**; question bills on these vehicles first', 'Manager – Fleet');
    leakLine('Idle vehicle', 'Fleet use', (l) => `**${n(l.length, 'vehicle')}** idle over ${al.limits.idleDays} days (fixed cost still paid)`, 'Put on a route through **Bus allocation**, or review **fleet size**', 'Manager – Fleet');
    leakLine('High dead KM', 'Routes', (l) => `**${n(l.length, 'vehicle')}** running empty above ${al.limits.deadKmPct}% of KM`, '**Re-plan routes** and parking points to cut empty running', 'Manager – Fleet');
    leakLine('Odometer gap', 'Trips', (l) => `**${n(l.length, 'vehicle')}** with **KM not covered by trips**`, 'Find the missing trips; **no personal use** – gate log check', 'Manager – Fleet');
    leakLine('Over budget', 'Budget', (l) => `**${n(l.length, 'category', 'categories')}** over budget`, '**Approval before spend** beyond budget; monthly budget review', 'Head – Factory & WH');
    const deckLeakTotal = r2(deckLeaks.reduce((t, x) => t + (x.amount || 0), 0));

    return {
      period: { from: mFrom, to: mTo, days: periodDays }, scope: data.scope, deckLeaks, deckLeakTotal, deckLeakAnnual: yearOf(deckLeakTotal),
      month, from: mFrom, to: mTo, current: { ...pickKpis(cur), top: cur.vehicles.filter((v) => v.km >= MIN_KM_FOR_RANK && v.costPerKm !== null).sort((a, b) => b.costPerKm - a.costPerKm).slice(0, 8).map((v) => ({ Vehicle_No: v.Vehicle_No, km: v.km, overall: v.overall, costPerKm: v.costPerKm, kmpl: v.kmpl })) },
      months: months.map((m) => ({ month: m.month, ...pickKpis(m) })),
      quarter: { current: { name: quarter.current.name, from: quarter.current.from, to: quarter.current.to, ...pickKpis(quarter.current) }, previous: { name: quarter.previous.name, from: quarter.previous.from, to: quarter.previous.to, ...pickKpis(quarter.previous) } },
      categories: CATEGORIES, gaps, leaks, leakTotal, recommendations: rec, alertCounts: al.counts, cases,
    };
  }

  return { summary, alerts, vehicleEntries, drivers, tyres, compliance, pack };
}

module.exports = { createMisService, DEFAULT_LIMITS, CATEGORIES };
