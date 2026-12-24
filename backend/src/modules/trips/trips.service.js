'use strict';

const { normalizeDate, toIstDate, toIstIso } = require('../../utils/dates');
const { AppError, ValidationError, NotFoundError } = require('../../utils/errors');
const { enteredFirst } = require('../expenses/expense.common');
const { keepRows } = require('../../db/remember');
const {
  MAX_TRIP_KM, buildIndex, checkClash, checkDateOrder, clashMessage, fmtDate, fmtKm, toNum, vehicleKey,
} = require('./trips.rules');
const {
  SHIFTS, DEADLINES, toTime24, seatsOf, shiftFromRoute, reachTimeFor, arrivalStatus, minutesLate, loadStatus,
} = require('./trips.insights');

const TRIP_TYPES = ['Regular Route', 'Other'];
const collapse = (v) => String(v).replace(/\s+/g, ' ').trim();
const MAX_PAGE = 500;
const MAX_EXPORT = 20000;

/** Fields a user may send. Everything else (IDs of the record, totals, snapshots) is worked out here. */
const INPUT_FIELDS = new Set([
  'Trip_Date', 'Vehicle_ID', 'Driver_ID', 'Driver_Name', 'Route_ID', 'Route_Name', 'Start_KM', 'Closing_KM',
  'Trip_Type', 'Employees_Travelled', 'Start_Time', 'End_Time', 'Remarks', 'Shift', 'Factory_Reach_Time',
  'Empty_KM', // Fleet MIS: KM run without passengers (dead KM %), optional
]);

class DuplicateTripError extends AppError {
  constructor(result) {
    super(clashMessage(result), {
      status: 409, code: result.kind === 'duplicate' ? 'DUPLICATE_TRIP' : 'KM_OVERLAP',
      details: {
        fields: { Start_KM: 'overlaps another trip', Closing_KM: 'overlaps another trip' },
        clash: { Trip_ID: result.clash.id, Trip_Date: result.clash.date, Start_KM: result.clash.start, Closing_KM: result.clash.close },
      },
    });
  }
}

class DateOrderError extends AppError {
  constructor({ side, other }) {
    const msg = side === 'before'
      ? `${other.id} has lower KM (closing ${fmtKm(other.close)}) but a later date (${fmtDate(other.date)}). Is the trip date right?`
      : `${other.id} has higher KM (start ${fmtKm(other.start)}) but an earlier date (${fmtDate(other.date)}). Is the trip date right?`;
    super(msg, {
      status: 409, code: 'CONFIRM_DATE_ORDER',
      details: { fields: { Trip_Date: 'does not follow the odometer order' }, other: { Trip_ID: other.id, Trip_Date: other.date } },
    });
  }
}

/**
 * Trips. Each trip belongs to one vehicle and covers Start KM → Closing KM on
 * one date. Driver and route are picked from the masters (names are copied into
 * the trip so the sheet stays readable), or typed when not in a master.
 */
function createTripsService({ db, clock = () => new Date() }) {
  const repo = db.repo('trips');
  const today = () => toIstDate(clock());

  /**
   * Shapes a stored trip for the API. Shift, punctuality and load are worked out
   * again here, so old trips (imported without them) get them too.
   * `seatsByVehicle` maps vehicle key → seats from the vehicle master.
   */
  function present(r, seatsByVehicle) {
    const out = { ...r };
    const d = normalizeDate(out.Trip_Date);
    out.Trip_Date = d === null ? String(out.Trip_Date) : d;
    for (const k of ['Start_KM', 'Closing_KM', 'Total_KM', 'Employees_Travelled', 'Empty_KM']) {
      const n = toNum(out[k]);
      out[k] = n === null ? '' : n;
    }
    if (out.Total_KM === '' && out.Start_KM !== '' && out.Closing_KM !== '') out.Total_KM = out.Closing_KM - out.Start_KM;
    out.Start_Time = toTime24(out.Start_Time) || '';
    out.End_Time = toTime24(out.End_Time) || '';
    const reachStored = toTime24(out.Factory_Reach_Time) || '';
    out.Shift = SHIFTS.includes(out.Shift) ? out.Shift
      : (shiftFromRoute({ name: out.Route_Name }) || (reachStored ? (reachStored < '13:00' ? 'Morning' : 'Evening') : ''));
    out.Factory_Reach_Time = reachStored || reachTimeFor(out.Shift, out.Start_Time, out.End_Time);
    out.Arrival_Status = arrivalStatus(out.Shift, out.Factory_Reach_Time);
    out.Minutes_Late = minutesLate(out.Shift, out.Factory_Reach_Time);
    const seats = seatsByVehicle ? seatsByVehicle.get(vehicleKey(out)) ?? toNum(out.Seating_Capacity) : toNum(out.Seating_Capacity);
    out.Seating_Capacity = seats ?? '';
    out.Load_Status = loadStatus(out.Employees_Travelled, seats);
    out.Excess_Passengers = out.Load_Status === 'Overloaded' ? out.Employees_Travelled - seats : 0;
    out.Version = Number(out.Version) || null;
    return out;
  }

  async function seatsMap() {
    const m = new Map();
    for (const v of await db.repo('vehicles').findAll()) {
      const seats = seatsOf(v.Capacity);
      if (seats) m.set(vehicleKey(v), seats);
    }
    return m;
  }

  function cleanInput(input, errors, creating) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('A trip object is required');
    Object.keys(input).filter((k) => !INPUT_FIELDS.has(k)).forEach((k) => { errors[k] = 'is not allowed'; });
    const data = {};
    const take = (k) => (input[k] === undefined ? undefined : (input[k] === null ? '' : input[k]));

    const date = take('Trip_Date');
    if (date !== undefined) {
      const d = normalizeDate(date);
      if (!d) errors.Trip_Date = 'must be a valid date';
      else if (d > today()) errors.Trip_Date = 'cannot be in the future';
      else data.Trip_Date = d;
    } else if (creating) errors.Trip_Date = 'is required';

    for (const k of ['Start_KM', 'Closing_KM']) {
      const v = take(k);
      if (v === undefined) { if (creating) errors[k] = 'is required'; continue; }
      const n = toNum(v);
      if (v === '' || n === null) errors[k] = 'is required';
      else if (!Number.isInteger(n) || n < 0 || n > 9999999) errors[k] = 'must be a whole number of KM';
      else data[k] = n;
    }

    const emp = take('Employees_Travelled');
    if (emp !== undefined) {
      const n = toNum(emp);
      if (emp === '') data.Employees_Travelled = '';
      else if (n === null || !Number.isInteger(n) || n < 0 || n > 200) errors.Employees_Travelled = 'must be a whole number (0–200)';
      else data.Employees_Travelled = n;
    }

    const empty = take('Empty_KM');
    if (empty !== undefined) {
      const n = toNum(empty);
      if (empty === '') data.Empty_KM = '';
      else if (n === null || n < 0 || n > 3000) errors.Empty_KM = 'must be KM between 0 and 3,000';
      else data.Empty_KM = n;
    }

    const type = take('Trip_Type');
    if (type !== undefined) {
      if (!TRIP_TYPES.includes(type)) errors.Trip_Type = `must be one of: ${TRIP_TYPES.join(', ')}`;
      else data.Trip_Type = type;
    } else if (creating) data.Trip_Type = 'Regular Route';

    for (const k of ['Start_Time', 'End_Time', 'Factory_Reach_Time']) {
      const v = take(k);
      if (v === undefined) continue;
      const t = toTime24(v);
      if (t === null) errors[k] = 'must be a time like 07:30 or 7:30 AM';
      else data[k] = t;
    }

    const shift = take('Shift');
    if (shift !== undefined) {
      if (shift !== '' && !SHIFTS.includes(shift)) errors.Shift = `must be one of: ${SHIFTS.join(', ')}`;
      else data.Shift = shift;
    }

    for (const [k, max] of [['Driver_Name', 80], ['Route_Name', 120], ['Remarks', 500]]) {
      const v = take(k);
      if (v === undefined) continue;
      if (typeof v !== 'string') { errors[k] = 'must be text'; continue; }
      const s = collapse(v);
      if (s.length > max) errors[k] = `must be at most ${max} characters`;
      else data[k] = k === 'Remarks' ? s : s.toUpperCase();
    }

    for (const k of ['Vehicle_ID', 'Driver_ID', 'Route_ID']) {
      const v = take(k);
      if (v === undefined) continue;
      if (typeof v !== 'string') errors[k] = 'must be an ID';
      else data[k] = v.trim().toUpperCase();
    }
    if (creating && !data.Vehicle_ID) errors.Vehicle_ID = 'is required';
    return data;
  }

  /** Validates and completes a trip; `current` is the stored trip when editing. */
  async function build(input, { creating, current }) {
    const errors = {};
    const data = cleanInput(input, errors, creating);

    // Masters: vehicle must exist; driver/route copy their names when picked.
    const lookups = [['Vehicle_ID', 'vehicles'], ['Driver_ID', 'drivers'], ['Route_ID', 'routes']];
    const found = {};
    for (const [k, entity] of lookups) {
      if (!data[k]) continue;
      const rec = await db.repo(entity).findById(data[k]);
      if (!rec) { errors[k] = 'does not match an existing record'; continue; }
      found[k] = rec;
      if (k === 'Vehicle_ID') data.Vehicle_No = rec.Vehicle_No;
      if (k === 'Driver_ID') data.Driver_Name = rec.Driver_Name;
      if (k === 'Route_ID') data.Route_Name = rec.Route_Name;
    }

    const m = { ...(current || {}), ...data };
    const start = toNum(m.Start_KM);
    const close = toNum(m.Closing_KM);
    if (!errors.Start_KM && !errors.Closing_KM && start !== null && close !== null) {
      if (close <= start) errors.Closing_KM = 'must be more than Start KM';
      else if (close - start > MAX_TRIP_KM) errors.Closing_KM = `gives ${close - start} KM for one trip (limit ${MAX_TRIP_KM}). Check the KM`;
    }
    if (!String(m.Driver_ID || '').trim() && !String(m.Driver_Name || '').trim() && !errors.Driver_ID) {
      errors.Driver_ID = 'pick a driver or type the name';
    }
    if (m.Trip_Type === 'Regular Route' && !String(m.Route_ID || '').trim() && !String(m.Route_Name || '').trim() && !errors.Route_ID) {
      errors.Route_ID = 'pick a route or type it';
    }
    const emptyKm = toNum(data.Empty_KM !== undefined ? data.Empty_KM : m.Empty_KM);
    if (emptyKm !== null && emptyKm > 0 && Number.isFinite(close - start) && emptyKm > close - start && !errors.Empty_KM) {
      errors.Empty_KM = 'cannot be more than the trip KM';
    }
    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });

    if (data.Start_KM !== undefined || data.Closing_KM !== undefined || creating) data.Total_KM = close - start;

    // Shift → factory reach time → On time / Late; seats → load. Stored so the sheet reads on its own.
    const route = found.Route_ID || (m.Route_ID ? await db.repo('routes').findById(m.Route_ID) : null);
    const explicitShift = data.Shift !== undefined ? data.Shift : (current && SHIFTS.includes(current.Shift) && !data.Route_ID && !data.Route_Name ? current.Shift : '');
    const explicitReach = data.Factory_Reach_Time !== undefined ? data.Factory_Reach_Time
      : (current && data.Start_Time === undefined && data.End_Time === undefined ? toTime24(current.Factory_Reach_Time) || '' : '');
    let shiftNow = explicitShift
      || shiftFromRoute(route ? { from: route.From_Location, to: route.To_Location, name: route.Route_Name } : { name: m.Route_Name });
    if (!shiftNow && explicitReach) shiftNow = explicitReach < '13:00' ? 'Morning' : 'Evening';
    const reach = explicitReach || reachTimeFor(shiftNow, m.Start_Time, m.End_Time);
    const vehicle = found.Vehicle_ID || (m.Vehicle_ID ? await db.repo('vehicles').findById(m.Vehicle_ID) : null);
    const seats = vehicle ? seatsOf(vehicle.Capacity) : null;
    Object.assign(data, {
      Shift: shiftNow,
      Factory_Reach_Time: reach,
      Arrival_Status: arrivalStatus(shiftNow, reach),
      Seating_Capacity: seats ?? '',
      Load_Status: loadStatus(m.Employees_Travelled, seats),
    });
    return { data, merged: { ...m, Total_KM: close - start } };
  }

  /** Runs inside the trips lock with fresh rows, so two people cannot save the same trip at once. */
  const guardFor = (merged, confirmDateOrder) => async (others) => {
    const index = buildIndex(others);
    const clash = checkClash(index, merged);
    if (clash) throw new DuplicateTripError(clash);
    if (!confirmDateOrder) {
      const order = checkDateOrder(index, merged);
      if (order) throw new DateOrderError(order);
    }
  };

  function filterRows(rows, q, vehKey) {
    const from = normalizeDate(q.from) || '';
    const to = normalizeDate(q.to) || '';
    const veh = String(q.vehicle || '').trim().toUpperCase();
    const driver = String(q.driver || '').trim().toUpperCase();
    const route = String(q.route || '').trim().toUpperCase();
    const text = String(q.q || '').trim().toUpperCase();
    const type = String(q.type || '').trim();
    const shift = String(q.shift || '').trim();
    const arrival = String(q.arrival || '').trim();
    const load = String(q.load || '').trim();
    return rows.filter((r) => {
      if (shift && r.Shift !== shift) return false;
      if (arrival === 'none' ? r.Arrival_Status : (arrival && r.Arrival_Status !== arrival)) return false;
      if (load === 'overloaded' && r.Load_Status !== 'Overloaded') return false;
      if (load === 'unknown' && r.Load_Status) return false;
      if (from && r.Trip_Date < from) return false;
      if (to && r.Trip_Date > to) return false;
      if (veh && r.Vehicle_ID !== veh && vehicleKey(r) !== vehKey) return false;
      if (driver && r.Driver_ID !== driver && !String(r.Driver_Name).toUpperCase().includes(driver)) return false;
      if (route && r.Route_ID !== route && !String(r.Route_Name).toUpperCase().includes(route)) return false;
      if (type && r.Trip_Type !== type) return false;
      if (text && ![r.Trip_ID, r.Vehicle_No, r.Driver_Name, r.Route_Name, r.Remarks]
        .some((v) => String(v || '').toUpperCase().includes(text))) return false;
      return true;
    });
  }

  return {
    TRIP_TYPES,

    /**
     * Filtered, paged list, newest first, with totals for the whole filtered set.
     * Query: from, to (YYYY-MM-DD), vehicle (ID or number), driver, route, q, type,
     *        shift (Morning|Evening), arrival (On time|Late|none), load (overloaded|unknown), page, pageSize.
     * `byVehicle` gives trips, KM, overloaded, on-time and late counts per vehicle for the filtered set.
     */
    async list(query = {}) {
      const all = await keepRows(db, 'trips', async () => { const seats = await seatsMap(); return (await repo.findAll()).map((r) => present(r, seats)); });
      const latestDate = all.reduce((m, r) => (r.Trip_Date > m ? r.Trip_Date : m), '');
      let vehKey = '';
      if (query.vehicle) {
        const id = String(query.vehicle).trim().toUpperCase();
        const v = /^VEH-\d+$/.test(id) ? await db.repo('vehicles').findById(id) : null;
        vehKey = vehicleKey(v || { Vehicle_No: id });
      }
      const rows = filterRows(all, query, vehKey);
      if (query.sort === 'entered') rows.sort(enteredFirst('Trip_ID'));
      else rows.sort((a, b) => (b.Trip_Date.localeCompare(a.Trip_Date))
        || String(a.Vehicle_No).localeCompare(String(b.Vehicle_No))
        || ((toNum(b.Start_KM) || 0) - (toNum(a.Start_KM) || 0)));
      const summary = {
        trips: rows.length,
        km: rows.reduce((s, r) => s + (toNum(r.Total_KM) || 0), 0),
        employees: rows.reduce((s, r) => s + (toNum(r.Employees_Travelled) || 0), 0),
        vehicles: new Set(rows.map(vehicleKey)).size,
        overloaded: rows.filter((r) => r.Load_Status === 'Overloaded').length,
        excessPassengers: rows.reduce((s, r) => s + (r.Excess_Passengers || 0), 0),
        onTime: rows.filter((r) => r.Arrival_Status === 'On time').length,
        late: rows.filter((r) => r.Arrival_Status === 'Late').length,
        deadlines: DEADLINES,
      };
      const byVeh = new Map();
      for (const r of rows) {
        const k = vehicleKey(r);
        if (!byVeh.has(k)) byVeh.set(k, { Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No, seats: r.Seating_Capacity, trips: 0, km: 0, overloaded: 0, maxPassengers: 0, onTime: 0, late: 0 });
        const g = byVeh.get(k);
        g.trips += 1;
        g.km += toNum(r.Total_KM) || 0;
        if (r.Load_Status === 'Overloaded') g.overloaded += 1;
        g.maxPassengers = Math.max(g.maxPassengers, toNum(r.Employees_Travelled) || 0);
        if (r.Arrival_Status === 'On time') g.onTime += 1;
        if (r.Arrival_Status === 'Late') g.late += 1;
      }
      const byVehicle = [...byVeh.values()].sort((a, b) => b.overloaded - a.overloaded || b.late - a.late || b.trips - a.trips);
      const limit = query.export === '1' ? MAX_EXPORT : MAX_PAGE;
      const pageSize = Math.min(Math.max(Number.parseInt(query.pageSize, 10) || 25, 1), limit);
      const pages = Math.max(1, Math.ceil(rows.length / pageSize));
      const page = Math.min(Math.max(Number.parseInt(query.page, 10) || 1, 1), pages);
      return { data: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, pages, total: rows.length, summary, byVehicle, latestDate };
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Trip not found');
      return present(r, await seatsMap());
    },

    /** The latest trip of a vehicle (highest Closing KM), to fill the next Start KM. */
    async lastForVehicle(vehicleId) {
      const v = await db.repo('vehicles').findById(String(vehicleId || '').trim().toUpperCase());
      if (!v) throw new NotFoundError('Vehicle not found');
      const key = vehicleKey(v);
      let best = null;
      for (const r of await repo.findAll()) {
        if (vehicleKey(r) !== key) continue;
        const c = toNum(r.Closing_KM);
        if (c !== null && (!best || c > toNum(best.Closing_KM))) best = r;
      }
      return best ? present(best, await seatsMap()) : null;
    },

    /**
     * Daily trip sheet: every active vehicle for a date and shift (buses, then Gv, then the rest), with
     *   - its usual driver and route for that shift (most frequent in the last 30 days before the date),
     *   - the next Start KM (highest closing KM entered so far),
     *   - the trip already entered for that date and shift, if any.
     */
    async dayPlan({ date, shift } = {}) {
      // Order for data entry: buses first, then goods vehicles (Gv), then every other type (A–Z); not-entered before entered.
      const typeRank = (t) => { const x = String(t || '').trim().toUpperCase(); return x === 'BUS' ? 0 : (x === 'GV' ? 1 : 2); };
      const d = normalizeDate(date);
      if (!d) throw new ValidationError('date must be a valid date', { fields: { date: 'must be a valid date' } });
      if (!SHIFTS.includes(shift)) throw new ValidationError('choose Morning or Evening', { fields: { shift: 'choose Morning or Evening' } });
      const since = new Date(Date.parse(`${d}T00:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
      const [vehicles, seats, all] = await Promise.all([db.repo('vehicles').findAll(), seatsMap(), repo.findAll()]);
      const active = vehicles.filter((v) => String(v.Status || 'Active') !== 'Inactive');
      const keyOf = new Map(active.map((v) => [vehicleKey(v), v]));
      const info = new Map();
      const bump = (m, k, label) => { if (!k) return; const g = m.get(k) || { label, n: 0 }; g.n += 1; m.set(k, g); };
      for (const raw of all) {
        const k = vehicleKey(raw);
        if (!keyOf.has(k)) continue;
        const g = info.get(k) || { drivers: new Map(), routes: new Map(), anyDrivers: new Map(), lastKm: null, entered: null };
        const r = present(raw, seats);
        const c = toNum(r.Closing_KM);
        if (c !== null && (g.lastKm === null || c > g.lastKm)) g.lastKm = c;
        if (r.Trip_Date === d && r.Shift === shift) g.entered = r;
        if (r.Trip_Date >= since && r.Trip_Date < d) {
          const dk = r.Driver_ID || (r.Driver_Name ? `NAME:${String(r.Driver_Name).toUpperCase()}` : '');
          bump(g.anyDrivers, dk, { Driver_ID: r.Driver_ID || '', Driver_Name: r.Driver_Name || '' });
          if (r.Shift === shift) {
            bump(g.drivers, dk, { Driver_ID: r.Driver_ID || '', Driver_Name: r.Driver_Name || '' });
            const rk = r.Route_ID || (r.Route_Name ? `NAME:${String(r.Route_Name).toUpperCase()}` : '');
            bump(g.routes, rk, { Route_ID: r.Route_ID || '', Route_Name: r.Route_Name || '' });
          }
        }
        info.set(k, g);
      }
      const top = (m) => [...m.values()].sort((a, b) => b.n - a.n)[0];
      const lines = active.map((v) => {
        const g = info.get(vehicleKey(v)) || { drivers: new Map(), routes: new Map(), anyDrivers: new Map(), lastKm: null, entered: null };
        const drv = top(g.drivers) || top(g.anyDrivers);
        const rte = top(g.routes);
        return {
          Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Vehicle_Type: v.Vehicle_Type || '', Seats: seatsOf(v.Capacity),
          Driver_ID: drv ? drv.label.Driver_ID : '', Driver_Name: drv ? drv.label.Driver_Name : '',
          Route_ID: rte ? rte.label.Route_ID : '', Route_Name: rte ? rte.label.Route_Name : '',
          Start_KM: g.lastKm, entered: g.entered,
        };
      }).sort((a, b) => typeRank(a.Vehicle_Type) - typeRank(b.Vehicle_Type)
        || String(a.Vehicle_Type).localeCompare(String(b.Vehicle_Type))
        || Number(Boolean(a.entered)) - Number(Boolean(b.entered))
        || String(a.Vehicle_No).localeCompare(String(b.Vehicle_No)));
      return { date: d, shift, lines, entered: lines.filter((l) => l.entered).length };
    },

    /** Saves the daily sheet line by line; a line that fails (duplicate, KM overlap…) is reported, the rest are saved. */
    async saveDay({ date, shift, entries } = {}, ctx = {}) {
      if (!Array.isArray(entries) || !entries.length) throw new ValidationError('Fill at least one vehicle');
      if (entries.length > 300) throw new ValidationError('At most 300 lines at a time');
      const saved = [];
      const failed = [];
      for (const [i, e] of entries.entries()) {
        try {
          const t = await this.create({ ...e, Trip_Date: date, Shift: shift, Trip_Type: e.Trip_Type || 'Regular Route' }, ctx);
          saved.push({ line: i + 1, Trip_ID: t.Trip_ID, Vehicle_No: t.Vehicle_No });
        } catch (err) {
          failed.push({ line: i + 1, Vehicle_ID: e.Vehicle_ID, message: err.message, fields: err.details && err.details.fields });
        }
      }
      return { date, shift, saved, failed };
    },

    async create(input, ctx = {}) {
      const { confirmDateOrder, ...body } = input || {};
      const { data, merged } = await build(body, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      data.Entry_Timestamp = toIstIso(clock());
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged, confirmDateOrder === true) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, confirmDateOrder, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('Trip not found');
      const { data, merged } = await build(body, { creating: false, current });
      if (!Object.keys(data).length) return present(current);
      return present(await repo.update(id, data, {
        ...ctx, expectedVersion, guard: guardFor(merged, confirmDateOrder === true),
      }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },
  };
}

module.exports = { createTripsService, TRIP_TYPES, DuplicateTripError };
