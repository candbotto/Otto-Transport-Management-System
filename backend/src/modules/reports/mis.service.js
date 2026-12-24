'use strict';

const { toIstDate } = require('../../utils/dates');
const { anyDate } = require('../expenses/expense.common');
const F = require('./mis.formulas');

/**
 * Fleet MIS (Super Admin / Admin only – reports:read). Built only from data already in the sheets; figures whose
 * inputs are still empty (salary, benchmark KMPL, target KM, full-tank fills, workshop dates, empty KM, fixed costs)
 * show as N/A and are listed in `inputs` so the screen can say what to fill.
 *
 *   Operating cost  = fuel (all products incl. AdBlue) + maintenance + tolls (FASTag) + food allowance + overtime (approved, after the daily cap)
 *   Fixed cost      = vehicle EMI / lease / hire + (insurance + road tax + permit) ÷ 12  +  driver salary + benefits   (per month, part months by days)
 *   Overall cost    = fixed + operating
 *   Employee cost   = salary + benefits + overtime + food allowance   (a view of the overall cost, never added twice)
 *   Per KM figures  = cost ÷ trip KM (Closing − Start);  fleet = sum ÷ sum
 */
const FUELS = new Set(['DIESEL', 'PETROL', 'LPG']);
const TOLL_COSTS = new Set(['Toll', 'Toll correction', 'Tag fee']);
const MIN_KM_FOR_RANK = 100; // a vehicle needs this many KM in the period to be ranked by cost per KM
const DOC_FIELDS = [['Insurance_Expiry', 'Insurance'], ['FC_Expiry', 'FC (fitness)'], ['Permit_Expiry', 'Permit'], ['PUC_Expiry', 'PUC'], ['Road_Tax_Expiry', 'Road tax']];
const NEVER = '2099'; // "22-Jun-2099" in the reminder sheet = not applicable

const DEFAULT_LIMITS = Object.freeze({
  kmplBelowPct: 10, costAbovePct: 10, idleDays: 3, deadKmPct: 20, docDays: 30, repeatRepairDays: 30,
});

const ymOf = (d) => d.slice(0, 7);
const monthBounds = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return [`${ym}-01`, `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`];
};
const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
const prevMonth = (ym, n = 1) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7); };
const r2 = F.round2;
const key = (v) => String(v || '').trim().toUpperCase();

function createMisService({ db, overtime, clock = () => new Date() }) {
  /** Reads every tab once and turns rows into plain records with ISO dates and numbers. */
  async function load() {
    const [vehicles, drivers, trips, fuel, maint, tags, food] = await Promise.all(
      ['vehicles', 'drivers', 'trips', 'fuel', 'maintenance', 'fastag', 'food'].map((e) => db.repo(e).findAll()),
    );
    const T = trips.map((t) => {
      const km = F.num(t.Total_KM) ?? ((F.num(t.Closing_KM) ?? 0) - (F.num(t.Start_KM) ?? 0));
      return { d: anyDate(t.Trip_Date), v: key(t.Vehicle_ID), driver: key(t.Driver_ID) || key(t.Driver_Name), km: km > 0 ? km : 0, pax: F.num(t.Employees_Travelled) || 0, empty: F.num(t.Empty_KM) };
    }).filter((t) => t.d);
    const Fu = fuel.map((f) => ({
      d: anyDate(f.Transaction_Date), v: key(f.Vehicle_ID), product: String(f.Product_Type || 'DIESEL').toUpperCase(),
      litres: F.num(f.Quantity) || 0, amount: F.num(f.Total_Amount) || 0, km: F.num(f.Odometer_KM), full: String(f.Full_Tank).toLowerCase() === 'yes', id: f.Fuel_ID,
    })).filter((f) => f.d);
    const M = maint.map((m) => ({
      d: anyDate(m.Maintenance_Date), v: key(m.Vehicle_ID), amount: F.num(m.Total_Amount) || 0, id: m.Maintenance_ID,
      cat: String(m.Work_Category || '').trim(), type: String(m.Service_Type || '').trim(), desc: String(m.Work_Description || '').trim(),
      in: anyDate(m.Workshop_In), out: anyDate(m.Workshop_Out),
    })).filter((m) => m.d);
    const G = tags.filter((x) => TOLL_COSTS.has(x.Transaction_Status))
      .map((x) => ({ d: String(x.Transaction_Date || '').slice(0, 10), v: key(x.Vehicle_ID), amount: F.num(x.Toll_Amount) || 0 })).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.d));
    const Fo = food.map((f) => ({ d: anyDate(f.Allowance_Date), v: key(f.Vehicle_ID), amount: F.num(f.Allowance_Amount) || 0 })).filter((f) => f.d);
    return { vehicles, drivers, T, Fu, M, G, Fo };
  }

  /** Overtime payable (approved, after the daily cap) for a period, and the approved amounts by vehicle. */
  async function overtimeFor(from, to) {
    const rows = await db.repo('overtime').findAll();
    const byVehicle = new Map(); let gross = 0;
    for (const r of rows) {
      const d = anyDate(r.OT_Date);
      if (!d || d < from || d > to || r.Approval_Status !== 'Approved') continue;
      const a = F.num(r.Calculated_OT_Amount) || 0; gross += a;
      const v = key(r.Vehicle_ID); if (v) byVehicle.set(v, (byVehicle.get(v) || 0) + a);
    }
    let payable = gross;
    if (overtime && gross > 0) { try { payable = (await overtime.report({ from, to })).totals.payable; } catch { payable = gross; } }
    const factor = gross > 0 ? payable / gross : 1; // spread the daily-cap cut over the vehicles
    for (const [v, a] of byVehicle) byVehicle.set(v, a * factor);
    return { payable, byVehicle };
  }

  /** Every figure for one period. */
  async function compute(data, from, to) {
    const { vehicles, drivers, T, Fu, M, G, Fo } = data;
    const inP = (d) => d >= from && d <= to;
    const days = F.daysBetween(from, to);
    const months = F.monthsCovered(from, to);
    const ot = await overtimeFor(from, to);
    const rows = new Map();
    for (const v of vehicles) {
      const id = key(v.Vehicle_ID);
      rows.set(id, {
        Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '', Ownership: v.Ownership || '', Branch: v.Branch || '',
        active: v.Status !== 'Inactive', tank: F.num(v.Tank_Capacity), benchmark: F.num(v.Benchmark_KMPL), targetKm: F.num(v.Monthly_Target_KM),
        monthlyFixed: F.vehicleMonthlyFixed(v),
        trips: 0, km: 0, pax: 0, emptyKm: 0, kmWithEmpty: 0, runDays: new Set(),
        fuel: 0, fuelLitres: 0, fuelAmount: 0, adblue: 0, maintenance: 0, tolls: 0, food: 0, overtime: ot.byVehicle.get(id) || 0,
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
    let foodAll = 0;
    for (const f of Fo) { if (!inP(f.d)) continue; foodAll += f.amount; const r = g(f.v); if (r) r.food += f.amount; }

    // Employee fixed cost: drivers active in the period (joined on or before its end).
    let salaries = 0; let salaryDrivers = 0;
    for (const d of drivers) {
      if (d.Status === 'Inactive') continue;
      const j = anyDate(d.Joining_Date); if (j && j > to) continue;
      const m = F.driverMonthly(d); if (m > 0) { salaries += m * months; salaryDrivers += 1; }
    }

    const list = [];
    for (const r of rows.values()) {
      const operating = r.fuel + r.maintenance + r.tolls + r.food + r.overtime;
      const fixed = r.active ? r.monthlyFixed * months : 0;
      const ftWindow = F.fullTankKmpl(r.fills.filter((f) => f.d <= to));
      const kmpl = r.fuelLitres > 0 && r.km > 0 ? F.ratio(r.km, r.fuelLitres) : null;
      const avgRate = F.ratio(r.fuelAmount, r.fuelLitres);
      const expected = r.benchmark ? F.expectedLitres(r.km, r.benchmark) : null;
      const repair = F.repairDays(r.bills.map((b) => ({ in: b.in, out: b.out })), from, to);
      const hasWorkshop = r.bills.some((b) => b.in);
      const available = days - repair;
      if (!(operating > 0 || r.trips > 0 || fixed > 0)) continue;
      list.push({
        Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No, Vehicle_Type: r.Vehicle_Type, Ownership: r.Ownership, Branch: r.Branch,
        trips: r.trips, km: r2(r.km), passengers: r.pax, daysRun: r.runDays.size,
        fuel: r2(r.fuel), adblue: r2(r.adblue), fuelLitres: r2(r.fuelLitres), maintenance: r2(r.maintenance), tolls: r2(r.tolls), food: r2(r.food), overtime: r2(r.overtime),
        operating: r2(operating), fixed: r2(fixed), overall: r2(operating + fixed),
        costPerKm: r2(F.ratio(operating + fixed, r.km)), operatingPerKm: r2(F.ratio(operating, r.km)), costPerTrip: r2(F.ratio(operating + fixed, r.trips)),
        kmpl: r2(kmpl), fullTankKmpl: r2(ftWindow.kmpl), benchmark: r.benchmark,
        expectedLitres: r2(expected), excessLitres: expected === null ? null : r2(r.fuelLitres - expected), excessCost: expected === null ? null : r2(F.excessFuelCost(r.fuelLitres, expected, avgRate)),
        dayUtilization: r2(F.percent(r.runDays.size, available)), kmUtilization: r.targetKm ? r2(F.percent(r.km, r.targetKm * months)) : null,
        deadKmPct: r.kmWithEmpty > 0 ? r2(F.percent(r.emptyKm, r.kmWithEmpty)) : null,
        repairDays: repair, availability: hasWorkshop ? r2(F.availability(days, repair)) : null, overFill: r.overFill,
        // internal, for the fleet sums
        _litresKm: kmpl !== null ? r.km : 0, _emptyKm: r.emptyKm, _kmWithEmpty: r.kmWithEmpty, _target: r.targetKm ? r.targetKm * months : 0,
        _targetKm: r.targetKm ? r.km : 0, _available: r.active ? available : 0, _hasWorkshop: hasWorkshop, _active: r.active,
      });
    }

    const sum = (k, rowsIn = list) => rowsIn.reduce((s, v) => s + (v[k] || 0), 0);
    const km = sum('km');
    const foodOff = foodAll - sum('food'); // food not linked to a vehicle still counts for the fleet
    const otOff = Math.max(0, ot.payable - sum('overtime'));
    const fuel = sum('fuel'); const adblue = sum('adblue'); const maintenance = sum('maintenance'); const tolls = sum('tolls');
    const foodTotal = sum('food') + foodOff; const otTotal = sum('overtime') + otOff;
    const operating = fuel + maintenance + tolls + foodTotal + otTotal;
    const vehicleFixed = sum('fixed');
    const fixed = vehicleFixed + salaries;
    const overall = operating + fixed;
    const employee = salaries + otTotal + foodTotal;
    const trips = sum('trips'); const passengers = sum('passengers');
    const litres = sum('fuelLitres'); const litresKm = sum('_litresKm');
    const withWorkshop = list.filter((v) => v._hasWorkshop && v._active);
    const repair = sum('repairDays', list.filter((v) => v._active));
    const bench = list.filter((v) => v.excessCost !== null);

    const kpis = {
      overallCost: r2(overall), operatingCost: r2(operating), fixedCost: r2(fixed), employeeCost: r2(employee),
      totalKm: r2(km), trips, passengers,
      overallCostPerKm: r2(F.ratio(overall, km)), operatingCostPerKm: r2(F.ratio(operating, km)), employeeCostPerKm: r2(F.ratio(employee, km)),
      costPerTrip: r2(F.ratio(overall, trips)), costPerEmployeeCarried: r2(F.ratio(overall, passengers)),
      kmpl: r2(F.ratio(litresKm, litres)), fuelLitres: r2(litres),
      excessFuelCost: bench.length ? r2(sum('excessCost', bench)) : null,
      dayUtilization: r2(F.percent(sum('daysRun', list.filter((v) => v._active)), sum('_available'))),
      kmUtilization: sum('_target') > 0 ? r2(F.percent(sum('_targetKm'), sum('_target'))) : null,
      deadKmPct: sum('_kmWithEmpty') > 0 ? r2(F.percent(sum('_emptyKm'), sum('_kmWithEmpty'))) : null,
      availability: withWorkshop.length ? r2(F.availability(days * list.filter((v) => v._active).length, repair)) : null,
      downtimeDays: withWorkshop.length ? repair : null,
      vehicles: list.length, activeVehicles: list.filter((v) => v._active && v.trips > 0).length,
    };
    const categories = [
      ['Fuel', fuel - adblue, false], ['AdBlue', adblue, false], ['Maintenance', maintenance, false], ['Tolls (FASTag)', tolls, false],
      ['Food allowance', foodTotal, false], ['Overtime', otTotal, false],
      ['EMI / lease / hire + insurance, tax, permit', vehicleFixed, true], ['Driver salary + benefits', salaries, true],
    ].map(([name, amount, isFixed]) => ({ name, amount: r2(amount), fixed: isFixed, share: r2(F.percent(amount, overall)) }));
    const rowsOut = list.map(({ _litresKm, _emptyKm, _kmWithEmpty, _target, _targetKm, _available, _hasWorkshop, _active, ...v }) => v)
      .sort((a, b) => b.overall - a.overall);
    return { kpis, categories, vehicles: rowsOut, salaryDrivers };
  }

  /** What is still empty in the sheets, so the screen can say which inputs would complete the figures. */
  function inputs(data) {
    const v = data.vehicles.filter((x) => x.Status !== 'Inactive');
    const d = data.drivers.filter((x) => x.Status !== 'Inactive');
    const has = (rows, f) => rows.filter((r) => String(r[f] ?? '').trim() !== '').length;
    return [
      { field: 'Driver salary / benefits', where: 'Masters › Drivers', filled: Math.max(has(d, 'Monthly_Salary'), has(d, 'Monthly_Benefits')), of: d.length, needed: 'Employee cost per KM, fixed cost' },
      { field: 'EMI / lease, insurance, road tax, permit cost', where: 'Masters › Vehicles', filled: Math.max(...['EMI_Lease_Monthly', 'Insurance_Annual_Cost', 'Road_Tax_Annual_Cost', 'Permit_Annual_Cost'].map((f) => has(v, f))), of: v.length, needed: 'Fixed and overall cost' },
      { field: 'Benchmark KM per litre', where: 'Masters › Vehicles', filled: has(v, 'Benchmark_KMPL'), of: v.length, needed: 'Expected litres, excess fuel cost, mileage alerts' },
      { field: 'Monthly target KM', where: 'Masters › Vehicles', filled: has(v, 'Monthly_Target_KM'), of: v.length, needed: 'KM utilization %' },
      { field: 'Ownership (Own / Leased / Hired)', where: 'Masters › Vehicles', filled: has(v, 'Ownership'), of: v.length, needed: 'Own vs hired comparison' },
      { field: 'Full tank? on fuel fills', where: 'Daily entry › Fuel', filled: data.Fu.filter((f) => f.full).length, of: data.Fu.length, needed: 'Exact full-to-full KM per litre' },
      { field: 'Workshop in / out dates', where: 'Daily entry › Maintenance', filled: data.M.filter((m) => m.in).length, of: data.M.length, needed: 'Downtime, availability %' },
      { field: 'Empty KM on trips', where: 'Daily entry › Trips', filled: data.T.filter((t) => t.empty !== null).length, of: data.T.length, needed: 'Dead KM %' },
    ];
  }

  function periodOf(query) {
    const today = toIstDate(clock());
    const to = anyDate(query.to) || today;
    const from = anyDate(query.from) || `${to.slice(0, 7)}-01`;
    // Previous period: the month before when a whole month is chosen, else the same number of days just before.
    let pFrom; let pTo;
    const [mS, mE] = monthBounds(ymOf(from));
    if (from === mS && ymOf(to) === ymOf(from)) {
      [pFrom, pTo] = monthBounds(prevMonth(ymOf(from)));
      if (to !== mE) pTo = addDays(pFrom, F.daysBetween(from, to) - 1); // month to date → same days last month
      if (pTo > monthBounds(ymOf(pFrom))[1]) pTo = monthBounds(ymOf(pFrom))[1];
    } else {
      const n = F.daysBetween(from, to); pTo = addDays(from, -1); pFrom = addDays(from, -n);
    }
    return { from, to, pFrom, pTo, today };
  }

  async function summary(query = {}) {
    const { from, to, pFrom, pTo } = periodOf(query);
    const data = await load();
    const cur = await compute(data, from, to);
    const prev = await compute(data, pFrom, pTo);
    const kpis = {};
    for (const [k, v] of Object.entries(cur.kpis)) kpis[k] = { value: v, previous: prev.kpis[k], change: r2(F.change(v, prev.kpis[k])) };

    // Cost per KM trend: every month with data, up to 12, ending with the period's last month.
    const firstData = [data.T, data.Fu, data.M].flat().reduce((m, x) => (x.d < m ? x.d : m), to);
    const trend = [];
    for (let i = 11; i >= 0; i -= 1) {
      const ym = prevMonth(ymOf(to), i); const [a, b] = monthBounds(ym);
      if (b < firstData) continue;
      const end = b > to ? to : b;
      const m = await compute(data, a, end);
      trend.push({ month: ym, km: m.kpis.totalKm, operating: m.kpis.operatingCost, fixed: m.kpis.fixedCost, overall: m.kpis.overallCost,
        costPerKm: m.kpis.overallCostPerKm, operatingPerKm: m.kpis.operatingCostPerKm, kmpl: m.kpis.kmpl });
    }

    const ranked = cur.vehicles.filter((v) => v.km >= MIN_KM_FOR_RANK && v.costPerKm !== null);
    const top10 = ranked.slice().sort((a, b) => b.costPerKm - a.costPerKm).slice(0, 10);
    const byOwnership = new Map();
    for (const v of cur.vehicles) {
      const o = v.Ownership || 'Not set';
      const x = byOwnership.get(o) || { ownership: o, vehicles: 0, km: 0, cost: 0 };
      x.vehicles += 1; x.km += v.km; x.cost += v.overall; byOwnership.set(o, x);
    }
    const ownership = [...byOwnership.values()].map((x) => ({ ...x, km: r2(x.km), cost: r2(x.cost), costPerKm: r2(F.ratio(x.cost, x.km)) }));
    const latestDate = [data.T, data.Fu, data.M].flat().reduce((m, x) => (x.d <= to && x.d > m ? x.d : m), '');
    return {
      from, to, previous: { from: pFrom, to: pTo }, kpis, categories: cur.categories, vehicles: cur.vehicles, top10, trend, ownership,
      inputs: inputs(data), minKmForRank: MIN_KM_FOR_RANK, latestDate,
    };
  }

  /**
   * Alerts with a plain-language insight: the problem, the rupee impact (when it can be worked out) and an action.
   * `limits` – thresholds (query: kmplBelowPct, costAbovePct, idleDays, deadKmPct, docDays, repeatRepairDays).
   */
  async function alerts(query = {}) {
    const { from, to, today } = periodOf(query);
    const L = { ...DEFAULT_LIMITS };
    for (const k of Object.keys(L)) { const n = F.num(query[k]); if (n !== null && n >= 0 && n <= 365) L[k] = n; }
    const data = await load();
    const cur = await compute(data, from, to);
    const out = [];
    const add = (a) => out.push({ impact: null, ...a });

    // 1. Mileage below benchmark (or below the vehicle-type average when no benchmark is set).
    const typeAvg = new Map();
    for (const v of cur.vehicles) if (v.kmpl !== null) { const t = typeAvg.get(v.Vehicle_Type) || { km: 0, l: 0 }; t.km += v.km; t.l += v.fuelLitres; typeAvg.set(v.Vehicle_Type, t); }
    for (const v of cur.vehicles) {
      if (v.kmpl === null) continue;
      const t = typeAvg.get(v.Vehicle_Type);
      const base = v.benchmark || (t && t.l > 0 ? t.km / t.l : null);
      if (!base || v.kmpl >= base * (1 - L.kmplBelowPct / 100)) continue;
      const rate = F.ratio(v.fuel - v.adblue, v.fuelLitres) || 0;
      const extra = (v.fuelLitres - v.km / base) * rate;
      add({
        type: 'Low mileage', severity: v.kmpl < base * 0.8 ? 'high' : 'medium', vehicle: v.Vehicle_No, impact: r2(extra),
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
        action: 'Open the vehicle\'s fuel and maintenance entries for this period and look for unusual bills or low KM.',
      });
    }
    // 3. Idle: active vehicles with no trip for more than N days (not counting days in the workshop).
    const lastTrip = new Map();
    for (const t of data.T) if (t.d <= today && (!lastTrip.has(t.v) || t.d > lastTrip.get(t.v))) lastTrip.set(t.v, t.d);
    for (const v of data.vehicles) {
      if (v.Status === 'Inactive') continue;
      const last = lastTrip.get(key(v.Vehicle_ID));
      if (!last) continue; // never run in OTMS – not an idle alert
      const idle = F.daysBetween(last, today) - 1;
      if (idle <= L.idleDays || idle > 60) continue; // longer than 60 days = parked / spare, not a daily alert
      const daily = F.vehicleMonthlyFixed(v) / 30;
      add({
        type: 'Idle vehicle', severity: idle > 7 ? 'high' : 'low', vehicle: v.Vehicle_No, impact: daily > 0 ? r2(daily * idle) : null,
        problem: `${v.Vehicle_No} has no trip for ${idle} days (last trip ${last.split('-').reverse().join('/')}).`,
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
    // 5. Documents and licences expiring within N days (or already expired).
    const soon = addDays(today, L.docDays);
    const doc = (name, what, date) => {
      if (!date || date.startsWith(NEVER) || date > soon) return;
      const left = F.daysBetween(today, date) - 1;
      add({
        type: 'Document expiry', severity: left < 0 ? 'high' : left <= 7 ? 'high' : left <= 15 ? 'medium' : 'low', vehicle: name,
        problem: left < 0 ? `${what} of ${name} expired on ${date.split('-').reverse().join('/')}.` : `${what} of ${name} expires on ${date.split('-').reverse().join('/')} (${left} day${left === 1 ? '' : 's'} left).`,
        action: left < 0 ? 'Renew now – the vehicle should not run without it.' : 'Start the renewal and update the date in the Otto Reminder Sheet.',
        due: date,
      });
    };
    for (const v of data.vehicles) if (v.Status !== 'Inactive') for (const [f, label] of DOC_FIELDS) doc(v.Vehicle_No, label, anyDate(v[f]));
    for (const d of data.drivers) if (d.Status !== 'Inactive') doc(d.Driver_Name, 'Driving licence', anyDate(d.License_Expiry));
    // 6. Repeat repair: the same vehicle, the same work category (or two breakdowns) within N days.
    const byVeh = new Map();
    for (const m of data.M) if (m.v && m.d <= to) { const a = byVeh.get(m.v) || []; a.push(m); byVeh.set(m.v, a); }
    const vNo = new Map(data.vehicles.map((v) => [key(v.Vehicle_ID), v.Vehicle_No]));
    for (const [v, bills] of byVeh) {
      bills.sort((a, b) => a.d.localeCompare(b.d));
      for (let i = 1; i < bills.length; i += 1) {
        const b = bills[i]; if (b.d < from) continue;
        // Same work category (not routine "Service"), or two breakdowns.
        const cat = (x) => (x.cat && !/^service$/i.test(x.cat) ? x.cat.toLowerCase() : '');
        const same = (a) => (cat(b) && cat(a) === cat(b)) || (a.type === 'Breakdown' && b.type === 'Breakdown');
        if (!cat(b) && b.type !== 'Breakdown') continue;
        const prior = bills.slice(0, i).reverse().find((a) => same(a) && F.daysBetween(a.d, b.d) - 1 <= L.repeatRepairDays);
        if (!prior) continue;
        const k = cat(b) && cat(prior) === cat(b) ? b.cat : 'Breakdown';
        add({
          type: 'Repeat repair', severity: 'medium', vehicle: vNo.get(v) || v, impact: r2(b.amount),
          problem: `${vNo.get(v) || v}: ${k.toLowerCase()} again on ${b.d.split('-').reverse().join('/')}, ${F.daysBetween(prior.d, b.d) - 1} days after the last one (${prior.id}).`,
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
    const order = { high: 0, medium: 1, low: 2 };
    out.sort((a, b) => order[a.severity] - order[b.severity] || (b.impact || 0) - (a.impact || 0));
    const counts = out.reduce((c, a) => { c[a.severity] += 1; return c; }, { high: 0, medium: 0, low: 0 });
    const impact = r2(out.reduce((s, a) => s + (a.impact > 0 && a.type !== 'Document expiry' ? a.impact : 0), 0));
    return { from, to, today, limits: L, alerts: out, counts, impact };
  }

  return { summary, alerts };
}

module.exports = { createMisService, DEFAULT_LIMITS };
