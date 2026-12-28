'use strict';

const { toIstDate } = require('../../utils/dates');
const { toNum, round2, anyDate } = require('../expenses/expense.common');
const { inMis, scopeLabel } = require('../../config/mis-scope');

/**
 * Cost reports (Super Admin / Admin only – see roles.js, reports:read).
 *
 * Vehicle cost summary, per vehicle in the vehicle master, for a period:
 *   KM            = sum of trip distance (Closing KM − Start KM)
 *   Passengers    = sum of employees travelled
 *   Fuel          = fuel fills (all products); fuel litres = diesel + petrol + LPG only
 *   Maintenance   = bill totals (by entry date)
 *   FASTag        = tolls + toll corrections + tag fees (recharges and transfers are not costs)
 *   Food          = food allowance linked to the vehicle
 *   Cost per KM   = total ÷ KM;  Cost per employee = total ÷ passengers;  KM per litre = KM ÷ fuel litres
 *
 * Control flags:
 *   lowMileage    – KM per litre below 70% of the average for the same vehicle type
 *   tollNoTrip    – days with a toll for the vehicle but no trip entered that day
 *   overFill      – fills above the vehicle's tank size, when the master has one (Tank_Capacity)
 */
const FUELS = new Set(['DIESEL', 'PETROL', 'LPG']);
const TOLL_COSTS = new Set(['Toll', 'Toll correction', 'Tag fee']);
const LOW_MILEAGE = 0.7;

function createReportsService({ db, services, clock = () => new Date() }) {
  const inRange = (d, from, to) => Boolean(d) && (!from || d >= from) && (!to || d <= to);

  async function vehicleCosts(query = {}) {
    const from = anyDate(query.from) || '';
    const to = anyDate(query.to) || toIstDate(clock());
    const [vehicles, trips, fuel, maint, tags, food] = await Promise.all(
      ['vehicles', 'trips', 'fuel', 'maintenance', 'fastag', 'food'].map((e) => db.repo(e).findAll()),
    );
    // 28 Dec 2026: only vehicles counted in Reports (Vehicle_Master › Include_In_MIS).
    const rows = new Map(vehicles.filter(inMis).map((v) => [v.Vehicle_ID, {
      Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '', tank: toNum(v.Tank_Capacity),
      trips: 0, km: 0, passengers: 0, fuel: 0, fuelLitres: 0, maintenance: 0, fastag: 0, food: 0,
      tripDays: new Set(), tollDays: new Set(), overFill: 0,
    }]));
    const get = (id) => rows.get(String(id || '').trim().toUpperCase());
    let latestDate = ''; // newest date with any data (so the screen can open on a month that has data)
    const seen = (d) => { if (d && d <= to && d > latestDate) latestDate = d; };

    for (const t of trips) {
      const g = get(t.Vehicle_ID); const d = anyDate(t.Trip_Date);
      if (g) seen(d);
      if (!g || !inRange(d, from, to)) continue;
      g.trips += 1;
      const km = toNum(t.Total_KM) ?? ((toNum(t.Closing_KM) ?? 0) - (toNum(t.Start_KM) ?? 0));
      if (km > 0) g.km += km;
      g.passengers += toNum(t.Employees_Travelled) || 0;
      g.tripDays.add(d);
    }
    for (const f of fuel) {
      const g = get(f.Vehicle_ID); const d = anyDate(f.Transaction_Date);
      if (g) seen(d);
      if (!g || !inRange(d, from, to)) continue;
      g.fuel += toNum(f.Total_Amount) || 0;
      const q = toNum(f.Quantity) || 0;
      if (FUELS.has(String(f.Product_Type || 'DIESEL').toUpperCase())) {
        g.fuelLitres += q;
        if (g.tank && q > g.tank) g.overFill += 1;
      }
    }
    for (const m of maint) {
      const g = get(m.Vehicle_ID); const d = anyDate(m.Maintenance_Date);
      if (g && inRange(d, from, to)) g.maintenance += toNum(m.Total_Amount) || 0;
    }
    for (const x of tags) {
      const g = get(x.Vehicle_ID); const d = String(x.Transaction_Date || '').slice(0, 10);
      if (!g || !inRange(d, from, to) || !TOLL_COSTS.has(x.Transaction_Status)) continue;
      g.fastag += toNum(x.Toll_Amount) || 0;
      if (x.Transaction_Status === 'Toll') g.tollDays.add(d);
    }
    for (const f of food) {
      const g = get(f.Vehicle_ID); const d = anyDate(f.Allowance_Date);
      if (g && inRange(d, from, to)) g.food += toNum(f.Allowance_Amount) || 0;
    }

    const list = [...rows.values()].map((g) => {
      const total = g.fuel + g.maintenance + g.fastag + g.food;
      return {
        Vehicle_ID: g.Vehicle_ID, Vehicle_No: g.Vehicle_No, Vehicle_Type: g.Vehicle_Type,
        trips: g.trips, km: round2(g.km), passengers: g.passengers,
        fuel: round2(g.fuel), fuelLitres: round2(g.fuelLitres), maintenance: round2(g.maintenance), fastag: round2(g.fastag), food: round2(g.food),
        total: round2(total),
        costPerKm: g.km > 0 ? round2(total / g.km) : null,
        costPerEmployee: g.passengers > 0 ? round2(total / g.passengers) : null,
        kmPerLitre: g.km > 0 && g.fuelLitres > 0 ? round2(g.km / g.fuelLitres) : null,
        tollNoTrip: [...g.tollDays].filter((d) => !g.tripDays.has(d)).length,
        overFill: g.overFill,
      };
    }).filter((v) => v.total > 0 || v.trips > 0);

    // Low mileage: below 70% of the average KM per litre of the same vehicle type.
    const byType = new Map();
    for (const v of list) {
      if (v.kmPerLitre === null) continue;
      const t = byType.get(v.Vehicle_Type) || { km: 0, l: 0 };
      t.km += v.km; t.l += v.fuelLitres; byType.set(v.Vehicle_Type, t);
    }
    for (const v of list) {
      const t = byType.get(v.Vehicle_Type);
      const avg = t && t.l > 0 ? t.km / t.l : null;
      v.typeKmPerLitre = avg ? round2(avg) : null;
      v.lowMileage = Boolean(avg && v.kmPerLitre !== null && v.kmPerLitre < avg * LOW_MILEAGE);
    }
    list.sort((a, b) => b.total - a.total);

    const sum = (k) => round2(list.reduce((s, v) => s + (v[k] || 0), 0));
    const totals = {
      vehicles: list.length, trips: sum('trips'), km: sum('km'), passengers: sum('passengers'),
      fuel: sum('fuel'), fuelLitres: sum('fuelLitres'), maintenance: sum('maintenance'), fastag: sum('fastag'), food: sum('food'), total: sum('total'),
    };
    totals.costPerKm = totals.km > 0 ? round2(totals.total / totals.km) : null;
    totals.costPerEmployee = totals.passengers > 0 ? round2(totals.total / totals.passengers) : null;
    // Mileage only over vehicles that have both trips and fuel in the period.
    const both = list.filter((v) => v.kmPerLitre !== null);
    const bKm = both.reduce((x, v) => x + v.km, 0); const bL = both.reduce((x, v) => x + v.fuelLitres, 0);
    totals.kmPerLitre = bL > 0 ? round2(bKm / bL) : null;
    totals.lowMileage = list.filter((v) => v.lowMileage).length;
    totals.tollNoTrip = sum('tollNoTrip');
    totals.overFill = sum('overFill');
    return { from, to, rows: list, totals, latestDate, scope: scopeLabel(vehicles) };
  }

  /** The cost tables of one module (the same figures its list gives, without the entries). */
  async function moduleTotals(module, query = {}) {
    const svc = services[module];
    // Cost reports count MIS vehicles only; the food allowance report is a payment sheet, so it keeps every vehicle.
    const out = await svc.list({ ...query, ...(module === 'food' ? {} : { misOnly: '1' }), page: 1, pageSize: 1 });
    const scope = scopeLabel(await db.repo('vehicles').findAll());
    const { data, page, pageSize, pages, ...rest } = out;
    return module === 'food' ? rest : { ...rest, scope };
  }

  return { vehicleCosts, moduleTotals };
}

module.exports = { createReportsService };
