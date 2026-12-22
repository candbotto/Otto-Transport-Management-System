'use strict';

const { toIstDate } = require('../../utils/dates');
const { AppError, ValidationError, NotFoundError } = require('../../utils/errors');
const {
  collapse, letters, toNum, round2, anyDate, vehicleLookup, paginate, byVehicle,
} = require('../expenses/expense.common');

/**
 * Food allowance paid to drivers.
 *
 * No duplicates: the same driver, date, purpose and amount cannot be entered twice.
 * Each entry is linked to a vehicle when possible so that reports can show food
 * expense per vehicle (vehicles in the vehicle master only):
 *   - the vehicle chosen on the form, or the vehicle number written in the old sheet,
 *   - otherwise, for old rows, the vehicle the same driver drove that day (from Trips),
 *     when exactly one vehicle fits. Such links are noted in Remarks.
 *
 * Old sheet column          → Food_Allowance column
 *   Date                    → Allowance_Date
 *   Emp No & Vehicle No     → Vehicle_ID/Vehicle_No when it is a vehicle number;
 *                             Driver_ID when it is a driver's employee number; always noted in Remarks
 *   Driver Name             → Driver_Name
 *   Route                   → Purpose_Of_Work
 *   Amt                     → Allowance_Amount
 */
const MAX_AMOUNT = 5000;

class DuplicateFoodError extends AppError {
  constructor(other) {
    super(`This allowance is already entered as ${other.Food_ID} (same driver, date, purpose and amount).`, {
      status: 409, code: 'DUPLICATE_ENTRY', details: { other: { Food_ID: other.Food_ID } },
    });
  }
}

const dupKey = (r) => [
  anyDate(r.Allowance_Date) || '', letters(r.Driver_Name), letters(r.Purpose_Of_Work), round2(toNum(r.Allowance_Amount) || 0),
].join('|');

function createFoodService({ db, clock = () => new Date() }) {
  const repo = db.repo('food');
  const today = () => toIstDate(clock());

  const present = (r) => ({
    ...r,
    Allowance_Date: anyDate(r.Allowance_Date) || String(r.Allowance_Date || ''),
    Allowance_Amount: toNum(r.Allowance_Amount) ?? '',
    Version: Number(r.Version) || null,
  });

  async function build(input, { creating, current }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('An entry object is required');
    const allowed = ['Allowance_Date', 'Driver_ID', 'Driver_Name', 'Vehicle_ID', 'Allocation_Type', 'Route_ID', 'Purpose_Of_Work', 'Allowance_Amount', 'Remarks'];
    const errors = {};
    Object.keys(input).filter((k) => !allowed.includes(k)).forEach((k) => { errors[k] = 'is not allowed'; });
    const data = {};
    const has = (k) => input[k] !== undefined;

    if (has('Allowance_Date')) {
      const d = anyDate(input.Allowance_Date);
      if (!d) errors.Allowance_Date = 'must be a valid date';
      else if (d > today()) errors.Allowance_Date = 'cannot be in the future';
      else data.Allowance_Date = d;
    } else if (creating) errors.Allowance_Date = 'is required';

    if (has('Allowance_Amount')) {
      const n = toNum(input.Allowance_Amount);
      if (n === null || n <= 0) errors.Allowance_Amount = 'must be more than 0';
      else if (n > MAX_AMOUNT) errors.Allowance_Amount = `must be at most ${MAX_AMOUNT}`;
      else data.Allowance_Amount = round2(n);
    } else if (creating) errors.Allowance_Amount = 'is required';

    for (const [k, max] of [['Driver_Name', 80], ['Allocation_Type', 40], ['Purpose_Of_Work', 120], ['Remarks', 500]]) {
      if (!has(k)) continue;
      const s = collapse(input[k]);
      if (s.length > max) errors[k] = `must be at most ${max} characters`;
      else data[k] = k === 'Driver_Name' ? s.toUpperCase() : s;
    }
    for (const [k, entity] of [['Driver_ID', 'drivers'], ['Vehicle_ID', 'vehicles'], ['Route_ID', 'routes']]) {
      if (!has(k)) continue;
      const id = collapse(input[k]).toUpperCase();
      data[k] = id;
      if (!id) { if (k === 'Vehicle_ID') data.Vehicle_No = ''; continue; }
      const rec = await db.repo(entity).findById(id);
      if (!rec) { errors[k] = 'does not match an existing record'; continue; }
      if (k === 'Driver_ID') data.Driver_Name = rec.Driver_Name;
      if (k === 'Vehicle_ID') data.Vehicle_No = rec.Vehicle_No;
      if (k === 'Route_ID' && !collapse(input.Purpose_Of_Work)) data.Purpose_Of_Work = rec.Route_Name;
    }
    const m = { ...(current || {}), ...data };
    if (!collapse(m.Driver_ID) && !collapse(m.Driver_Name) && !errors.Driver_ID) errors.Driver_ID = 'pick a driver or type the name';
    if (Object.keys(errors).length) throw new ValidationError('Please check the highlighted fields', { fields: errors });
    return { data, merged: m };
  }

  const guardFor = (merged) => async (others) => {
    const key = dupKey(merged);
    const other = others.find((r) => dupKey(r) === key);
    if (other) throw new DuplicateFoodError(other);
  };

  /** Driver + date → vehicles driven that day, from Trips. */
  async function tripVehicleFinder() {
    const byDate = new Map();
    for (const t of await db.repo('trips').findAll()) {
      const d = anyDate(t.Trip_Date);
      if (!d || !t.Vehicle_ID) continue;
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push({ name: letters(t.Driver_Name), t });
    }
    return (date, name) => {
      const n = letters(name);
      const list = byDate.get(date) || [];
      if (!n || !list.length) return null;
      let hits = list.filter((x) => x.name === n);
      if (!hits.length && n.length >= 4) hits = list.filter((x) => x.name.length >= 4 && (x.name.startsWith(n) || n.startsWith(x.name)));
      const ids = new Set(hits.map((x) => x.t.Vehicle_ID));
      return ids.size === 1 ? hits[0].t : null;
    };
  }

  return {
    async list(query = {}) {
      const from = String(query.from || '');
      const to = String(query.to || '');
      const scope = query.scope || 'all';
      const text = collapse(query.q).toUpperCase();
      const all = (await repo.findAll()).map(present);
      const latestDate = all.reduce((m, r) => (r.Allowance_Date > m ? r.Allowance_Date : m), '');
      const rows = all.filter((r) => {
        if (from && r.Allowance_Date < from) return false;
        if (to && r.Allowance_Date > to) return false;
        if (scope === 'master' && !r.Vehicle_ID) return false;
        if (scope === 'outside' && r.Vehicle_ID) return false;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
        if (query.driver && !String(r.Driver_Name).toUpperCase().includes(String(query.driver).toUpperCase())) return false;
        if (text && ![r.Food_ID, r.Driver_Name, r.Purpose_Of_Work, r.Vehicle_No, r.Remarks].some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      });
      rows.sort((a, b) => b.Allowance_Date.localeCompare(a.Allowance_Date) || String(b.Food_ID).localeCompare(String(a.Food_ID)));
      const amount = (r) => toNum(r.Allowance_Amount) || 0;
      const vehicles = byVehicle(rows, amount);
      const linked = rows.filter((r) => r.Vehicle_ID);
      const summary = {
        entries: rows.length,
        amount: round2(rows.reduce((s, r) => s + amount(r), 0)),
        vehicleAmount: round2(linked.reduce((s, r) => s + amount(r), 0)),
        vehicles: new Set(linked.map((r) => r.Vehicle_ID)).size,
        drivers: new Set(rows.map((r) => letters(r.Driver_Name))).size,
      };
      return { ...paginate(rows, query), summary, byVehicle: vehicles.list, outside: vehicles.outside, latestDate };
    },

    async get(id) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Entry not found');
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
      if (!current) throw new NotFoundError('Entry not found');
      const { data, merged } = await build(body, { creating: false, current });
      if (!Object.keys(data).length) return present(current);
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },

    /** Imports rows of the old food sheet. Duplicates (also against what is already in OTMS) are skipped. */
    async importRows(rows, { dryRun = true, file = '', ...ctx } = {}) {
      if (!Array.isArray(rows) || !rows.length) throw new ValidationError('No rows found in the file');
      if (rows.length > 30000) throw new ValidationError('Send at most 30,000 rows at a time');
      const findVehicle = await vehicleLookup(db);
      const tripVehicle = await tripVehicleFinder();
      const drivers = await db.repo('drivers').findAll();
      const byEmp = new Map(drivers.filter((d) => collapse(d.Employee_ID)).map((d) => [collapse(d.Employee_ID).replace(/\.0$/, ''), d]));
      const counts = {
        rows: rows.length, toImport: 0, alreadyIn: 0, repeatedInFile: 0, unreadable: 0,
        vehicleFromSheet: 0, vehicleFromTrips: 0, noVehicle: 0, driverLinked: 0, amount: 0, vehicleAmount: 0, firstDate: '', lastDate: '',
      };
      const g = (raw, ...names) => { for (const n of names) if (raw[n] !== undefined && raw[n] !== null) return raw[n]; return ''; };
      const result = await repo.bulkInsert(async (existing) => {
        const seen = new Set(existing.map(dupKey));
        const inFile = new Set();
        const records = [];
        for (const raw of rows) {
          const date = anyDate(g(raw, 'Date', 'Allowance_Date'));
          const amount = toNum(g(raw, 'Amt', 'Amount', 'Allowance_Amount'));
          const name = collapse(g(raw, 'Driver Name', 'Driver_Name')).toUpperCase();
          if (!date || amount === null || amount <= 0 || !name) { counts.unreadable += 1; continue; }
          const ref = collapse(g(raw, 'Emp No & Vehicle No', 'Emp No', 'Vehicle No')).replace(/\.0$/, '');
          const rec = {
            Allowance_Date: date, Driver_ID: '', Driver_Name: name, Vehicle_ID: '', Vehicle_No: '', Allocation_Type: '',
            Route_ID: '', Purpose_Of_Work: collapse(g(raw, 'Route', 'Purpose_Of_Work')), Allowance_Amount: round2(amount),
            Entered_By_User_ID: 'IMPORT', Remarks: '',
          };
          const notes = [];
          let how = 'none';
          if (/^\d+$/.test(ref)) {
            notes.push(`Emp No ${ref}`);
            const d = byEmp.get(ref);
            if (d) rec.Driver_ID = d.Driver_ID;
          } else if (ref) {
            const v = findVehicle(ref);
            if (v) { rec.Vehicle_ID = v.Vehicle_ID; rec.Vehicle_No = v.Vehicle_No; how = 'sheet'; } else notes.push(`Vehicle written as "${ref}" (not in vehicle master)`);
          }
          if (!rec.Vehicle_ID) {
            const t = tripVehicle(date, name);
            if (t) { rec.Vehicle_ID = t.Vehicle_ID; rec.Vehicle_No = t.Vehicle_No; notes.push(`Vehicle from trip ${t.Trip_ID}`); how = 'trips'; }
          }
          rec.Remarks = notes.join(' · ');
          const key = dupKey(rec);
          if (inFile.has(key)) { counts.repeatedInFile += 1; continue; }
          if (seen.has(key)) { counts.alreadyIn += 1; continue; }
          inFile.add(key);
          records.push(rec);
          if (how === 'sheet') counts.vehicleFromSheet += 1; else if (how === 'trips') counts.vehicleFromTrips += 1; else counts.noVehicle += 1;
          if (rec.Driver_ID) counts.driverLinked += 1;
          counts.amount += rec.Allowance_Amount;
          if (rec.Vehicle_ID) counts.vehicleAmount += rec.Allowance_Amount;
        }
        records.sort((a, b) => a.Allowance_Date.localeCompare(b.Allowance_Date));
        counts.toImport = records.length;
        counts.amount = round2(counts.amount);
        counts.vehicleAmount = round2(counts.vehicleAmount);
        if (records.length) { counts.firstDate = records[0].Allowance_Date; counts.lastDate = records[records.length - 1].Allowance_Date; }
        return { records };
      }, { ...ctx, dryRun, auditNote: { source: file || 'Food allowance sheet' } });
      return { ...counts, imported: result.inserted.length, dryRun };
    },
  };
}

module.exports = { createFoodService, dupKey };
