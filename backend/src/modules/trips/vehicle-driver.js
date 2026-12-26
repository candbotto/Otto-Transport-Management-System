'use strict';

const { hasPermission } = require('../../config/roles');
const { anyDate, letters, plateKey } = require('../expenses/expense.common');

/**
 * Who drives a vehicle (26 Dec 2026), for the trip, fuel, food allowance and cleaning forms.
 *   GET /api/v1/vehicle-driver?vehicle=VEH-0001&date=2026-12-26
 * Answer: { driver: { Driver_ID, Driver_Name, Employee_ID, how, trips } | null, others: [...] }
 *   how = 'that day'  – a trip of this vehicle on that date names the driver (the most trips that day first)
 *         'usual'     – otherwise the driver with the most trips on this vehicle in the 60 days before the date
 *                       (all earlier trips when there are none in 60 days).
 * Drivers are matched to the Driver master by ID, else by name; inactive drivers are left out.
 * Open to anyone who may read trips, fuel, food allowance or cleaning.
 */
const PERMS = ['trips:read', 'fuel:read', 'food:read', 'cleaning:read'];

function vehicleDriverHandler({ db, clock = () => new Date() }) {
  return async (req, res) => {
    if (!PERMS.some((p) => hasPermission(req.user.role, p))) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' } });
    }
    const vid = String(req.query.vehicle || '').trim().toUpperCase();
    if (!vid) return res.json({ data: { driver: null, others: [] } });
    const today = new Date(clock().getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
    const date = anyDate(req.query.date) || today;
    const [vehicles, drivers, trips] = await Promise.all(['vehicles', 'drivers', 'trips'].map((e) => db.repo(e).findAll()));
    const v = vehicles.find((x) => String(x.Vehicle_ID).toUpperCase() === vid);
    if (!v) return res.json({ data: { driver: null, others: [] } });
    const plate = plateKey(v.Vehicle_No);
    const active = drivers.filter((d) => String(d.Status || 'Active') !== 'Inactive');
    const byId = new Map(active.map((d) => [String(d.Driver_ID).toUpperCase(), d]));
    const byName = new Map(active.map((d) => [letters(d.Driver_Name), d]));
    const since = new Date(Date.parse(`${date}T00:00:00Z`) - 60 * 86400000).toISOString().slice(0, 10);
    const count = (list) => {
      const m = new Map();
      for (const t of list) {
        const d = byId.get(String(t.Driver_ID || '').toUpperCase()) || byName.get(letters(t.Driver_Name));
        if (!d) continue;
        const x = m.get(d.Driver_ID) || { d, trips: 0, last: '' };
        x.trips += 1; if (t.d > x.last) x.last = t.d;
        m.set(d.Driver_ID, x);
      }
      return [...m.values()].sort((a, b) => b.trips - a.trips || b.last.localeCompare(a.last));
    };
    const mine = trips.map((t) => ({ ...t, d: anyDate(t.Trip_Date) }))
      .filter((t) => t.d && (String(t.Vehicle_ID || '').toUpperCase() === vid || (!t.Vehicle_ID && plateKey(t.Vehicle_No) === plate)));
    const sameDay = count(mine.filter((t) => t.d === date));
    let usual = count(mine.filter((t) => t.d < date && t.d >= since));
    if (!usual.length) usual = count(mine.filter((t) => t.d < date));
    const out = (x, how) => ({ Driver_ID: x.d.Driver_ID, Driver_Name: x.d.Driver_Name, Employee_ID: x.d.Employee_ID || '', how, trips: x.trips, last: x.last });
    const first = sameDay[0] ? out(sameDay[0], 'that day') : usual[0] ? out(usual[0], 'usual') : null;
    const others = [...sameDay.slice(1).map((x) => out(x, 'that day')), ...usual.map((x) => out(x, 'usual'))]
      .filter((x, i, a) => (!first || x.Driver_ID !== first.Driver_ID) && a.findIndex((y) => y.Driver_ID === x.Driver_ID) === i).slice(0, 3);
    return res.json({ data: { date, driver: first, others } });
  };
}

module.exports = { vehicleDriverHandler };
