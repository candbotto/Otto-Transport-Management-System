'use strict';

const { toIstDate } = require('../../utils/dates');
const { anyDate, letters } = require('../expenses/expense.common');

/**
 * Dashboard for every signed-in user – operational figures only, no costs.
 *   today      – trips entered today (morning / evening) against active vehicles, cleaning checks entered
 *   month      – trips, on-time %, late, overloaded, cleaning not-eligible days, alcohol-check failures
 *   alerts     – vehicle documents (insurance, FC, permit, PUC, road tax) and driver licences expired or due in 30 days
 *   alcohol    – drivers with an alcohol-check failure this month
 */
const DAY = 86400000;
const DOCS = [['Insurance_Expiry', 'Insurance'], ['FC_Expiry', 'FC'], ['Permit_Expiry', 'Permit'], ['PUC_Expiry', 'PUC'], ['Road_Tax_Expiry', 'Road tax']];

function createDashboardService({ db, services, clock = () => new Date() }) {
  return {
    async summary() {
      const today = toIstDate(clock());
      const month = today.slice(0, 7);
      const [vehicles, drivers, cleaning] = await Promise.all(['vehicles', 'drivers', 'cleaning'].map((e) => db.repo(e).findAll()));
      const trips = await services.trips.list({ from: `${month}-01`, to: today, page: 1, pageSize: 1, export: '1' }).catch(() => null);
      const tripsToday = await services.trips.list({ from: today, to: today, page: 1, pageSize: 5000, export: '1' }).catch(() => null);
      const active = vehicles.filter((v) => String(v.Status || 'Active') !== 'Inactive');

      const todayRows = tripsToday ? tripsToday.data : [];
      const vehiclesToday = new Set(todayRows.map((t) => t.Vehicle_ID).filter(Boolean));
      const s = trips ? trips.summary : null;
      const timed = s ? s.onTime + s.late : 0;

      const monthChecks = cleaning.filter((c) => String(anyDate(c.Cleaning_Date) || '').startsWith(month));
      const isOk = (v) => String(v || '').trim().toUpperCase() === 'OK';
      const alcoholFails = monthChecks.filter((c) => !isOk(c.Alcohol_Check));
      const failByDriver = new Map();
      for (const c of alcoholFails) {
        const k = String(c.Driver_ID || '').trim() || `NAME:${letters(c.Driver_Name)}`;
        const g = failByDriver.get(k) || { Driver_Name: c.Driver_Name, Vehicle_No: c.Vehicle_No, count: 0, last: '' };
        g.count += 1;
        const d = anyDate(c.Cleaning_Date) || '';
        if (d > g.last) g.last = d;
        failByDriver.set(k, g);
      }

      const alerts = [];
      const daysTo = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
      for (const v of active) {
        for (const [col, label] of DOCS) {
          const d = anyDate(v[col]);
          if (!d) continue;
          const n = daysTo(d);
          if (n <= 30) alerts.push({ kind: 'vehicle', what: label, name: v.Vehicle_No, date: d, days: n });
        }
      }
      for (const dr of drivers.filter((x) => String(x.Status || 'Active') !== 'Inactive')) {
        const d = anyDate(dr.License_Expiry);
        if (!d) continue;
        const n = daysTo(d);
        if (n <= 30) alerts.push({ kind: 'driver', what: 'Licence', name: dr.Driver_Name, date: d, days: n });
      }
      // Due in the next 30 days first (soonest first), then expired (longest overdue first).
      alerts.sort((a, b) => Number(a.days < 0) - Number(b.days < 0) || a.days - b.days);
      const docsMissing = active.filter((v) => DOCS.every(([col]) => !anyDate(v[col]))).length;

      return {
        today,
        todayStats: {
          activeVehicles: active.length,
          trips: todayRows.length,
          morning: todayRows.filter((t) => t.Shift === 'Morning').length,
          evening: todayRows.filter((t) => t.Shift === 'Evening').length,
          vehiclesWithTrip: vehiclesToday.size,
          cleaningChecks: cleaning.filter((c) => anyDate(c.Cleaning_Date) === today).length,
        },
        month: {
          month,
          trips: s ? s.trips : 0,
          km: s ? s.km : 0,
          passengers: s ? s.employees : 0,
          onTime: s ? s.onTime : 0,
          late: s ? s.late : 0,
          onTimePct: timed ? Math.round((s.onTime / timed) * 1000) / 10 : null,
          overloaded: s ? s.overloaded : 0,
          cleaningChecks: monthChecks.length,
          notEligible: monthChecks.filter((c) => !(isOk(c.Cleaning_Status) && isOk(c.Alcohol_Check) && isOk(c.Uniform_Check))).length,
          alcoholFails: alcoholFails.length,
        },
        alcohol: [...failByDriver.values()].sort((a, b) => b.count - a.count),
        alerts,
        docsMissing,
        latestTripDate: trips ? trips.latestDate : null,
      };
    },
  };
}

module.exports = { createDashboardService };
