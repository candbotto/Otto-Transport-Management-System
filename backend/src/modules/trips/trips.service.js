'use strict';

const { normalizeDate, toIstDate, toIstIso } = require('../../utils/dates');
const { AppError, ValidationError, NotFoundError } = require('../../utils/errors');
const {
  MAX_TRIP_KM, buildIndex, checkClash, checkDateOrder, clashMessage, fmtDate, fmtKm, toNum, vehicleKey,
} = require('./trips.rules');

const TRIP_TYPES = ['Regular Route', 'Other'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const collapse = (v) => String(v).replace(/\s+/g, ' ').trim();
const MAX_PAGE = 500;
const MAX_EXPORT = 20000;

/** Fields a user may send. Everything else (IDs of the record, totals, snapshots) is worked out here. */
const INPUT_FIELDS = new Set([
  'Trip_Date', 'Vehicle_ID', 'Driver_ID', 'Driver_Name', 'Route_ID', 'Route_Name', 'Start_KM', 'Closing_KM',
  'Trip_Type', 'Employees_Travelled', 'Start_Time', 'End_Time', 'Remarks',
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

  function present(r) {
    const out = { ...r };
    const d = normalizeDate(out.Trip_Date);
    out.Trip_Date = d === null ? String(out.Trip_Date) : d;
    for (const k of ['Start_KM', 'Closing_KM', 'Total_KM', 'Employees_Travelled']) {
      const n = toNum(out[k]);
      out[k] = n === null ? '' : n;
    }
    out.Version = Number(out.Version) || null;
    return out;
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

    const type = take('Trip_Type');
    if (type !== undefined) {
      if (!TRIP_TYPES.includes(type)) errors.Trip_Type = `must be one of: ${TRIP_TYPES.join(', ')}`;
      else data.Trip_Type = type;
    } else if (creating) data.Trip_Type = 'Regular Route';

    for (const k of ['Start_Time', 'End_Time']) {
      const v = take(k);
      if (v === undefined) continue;
      const s = collapse(v);
      if (s && !TIME.test(s)) errors[k] = 'must be a time like 07:30';
      else data[k] = s;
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
    for (const [k, entity] of lookups) {
      if (!data[k]) continue;
      const rec = await db.repo(entity).findById(data[k]);
      if (!rec) { errors[k] = 'does not match an existing record'; continue; }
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
    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });

    if (data.Start_KM !== undefined || data.Closing_KM !== undefined || creating) data.Total_KM = close - start;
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
    return rows.filter((r) => {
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
     * Query: from, to (YYYY-MM-DD), vehicle (ID or number), driver, route, q, type, page, pageSize.
     */
    async list(query = {}) {
      const all = (await repo.findAll()).map(present);
      const latestDate = all.reduce((m, r) => (r.Trip_Date > m ? r.Trip_Date : m), '');
      let vehKey = '';
      if (query.vehicle) {
        const id = String(query.vehicle).trim().toUpperCase();
        const v = /^VEH-\d+$/.test(id) ? await db.repo('vehicles').findById(id) : null;
        vehKey = vehicleKey(v || { Vehicle_No: id });
      }
      const rows = filterRows(all, query, vehKey);
      rows.sort((a, b) => (b.Trip_Date.localeCompare(a.Trip_Date))
        || String(a.Vehicle_No).localeCompare(String(b.Vehicle_No))
        || ((toNum(b.Start_KM) || 0) - (toNum(a.Start_KM) || 0)));
      const summary = {
        trips: rows.length,
        km: rows.reduce((s, r) => s + (toNum(r.Total_KM) || 0), 0),
        employees: rows.reduce((s, r) => s + (toNum(r.Employees_Travelled) || 0), 0),
        vehicles: new Set(rows.map(vehicleKey)).size,
      };
      const limit = query.export === '1' ? MAX_EXPORT : MAX_PAGE;
      const pageSize = Math.min(Math.max(Number.parseInt(query.pageSize, 10) || 25, 1), limit);
      const pages = Math.max(1, Math.ceil(rows.length / pageSize));
      const page = Math.min(Math.max(Number.parseInt(query.page, 10) || 1, 1), pages);
      return { data: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, pages, total: rows.length, summary, latestDate };
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Trip not found');
      return present(r);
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
      return best ? present(best) : null;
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
