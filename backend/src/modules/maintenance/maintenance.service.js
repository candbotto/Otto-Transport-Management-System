'use strict';

const { limitRows } = require('../../config/mis-scope');

const { toIstDate, toIstIso } = require('../../utils/dates');
const { ConfigError, NotFoundError } = require('../../utils/errors');
const { quoteTab } = require('../../db/a1');
const { sanitizeCell } = require('../../db/sanitize');
const {
  collapse, letters, toNum, round2, anyDate, vehicleLookup, paginate,
  enteredFirst,
} = require('../expenses/expense.common');
const { createVendorMatcher } = require('./vendorMatch');
const { buildEntry, DuplicateEntryError, fieldError } = require('../expenses/expense.entry');
const { addVendor } = require('../expenses/expense.vendors');
const { keepRows } = require('../../db/remember');

const WORK_CATEGORIES = ['Service', 'Spares', 'Tyres', 'Battery', 'Body work', 'Electrical', 'Hydraulic', 'Engine', 'Brakes', 'AC', 'Other'];
/** Fields of the Add entry / Edit form. Maintenance_Date is the entry date; Bill_Date is the date on the bill. */
const ENTRY_FIELDS = {
  Maintenance_Date: { type: 'date', required: true },
  Bill_Date: { type: 'date' },
  Bill_No: { type: 'text', max: 40, upper: true },
  Vendor_Name: { type: 'text', max: 100, upper: true },
  Vendor_ID: { type: 'ref', entity: 'vendors', snapshot: { Vendor_Name: 'Vendor_Name' } },
  Vehicle_ID: { type: 'ref', entity: 'vehicles', required: true, snapshot: { Vehicle_No: 'Vehicle_No' } },
  Odometer_KM: { type: 'number', min: 0, max: 5000000 },
  Driver_Name: { type: 'text', max: 80, upper: true },
  Driver_ID: { type: 'ref', entity: 'drivers', snapshot: { Driver_Name: 'Driver_Name' } },
  Work_Category: { type: 'text', max: 60 },
  Work_Description: { type: 'text', max: 500, required: true },
  Spare_Amount: { type: 'number', min: 0, max: 10000000 },
  Labour_Amount: { type: 'number', min: 0, max: 10000000 },
  Other_Amount: { type: 'number', min: 0, max: 10000000 },
  Remarks: { type: 'text', max: 500 },
  // Fleet MIS: preventive or breakdown, and the days the vehicle was in the workshop (downtime, availability).
  Service_Type: { type: 'enum', options: ['Preventive', 'Breakdown'] },
  Workshop_In: { type: 'date' },
  Workshop_Out: { type: 'date' },
};

/**
 * Maintenance bills.
 *
 * Old data: the "Maintenance Details" tab of the Vehicle Data Sheet, copied as
 * IMPORT_Maintenance_Transactions. Every row with a usable date is imported:
 *
 *   Date                  → Maintenance_Date (dd/mm/yyyy or dd-mm-yyyy; a typo such as year
 *                           0202 falls back to the Bill Date, noted in Remarks)
 *   Bill Date / Bill No   → Bill_Date / Bill_No ("NILL", "NIL", "NA", "-" → empty)
 *   Vendor Name           → Vendor_ID + Vendor_Name from the vendor master when the name can be
 *                           matched (vendorMatch.js); otherwise the name as typed
 *   Vehicle No            → Vehicle_ID + Vehicle_No from the vehicle master, or as typed
 *   Particulars           → Work_Description
 *   Spares / Labour / Total → Spare_Amount / Labour_Amount / Total_Amount
 *   Own Labour Cost       → Other_Amount
 *   Remarks               → Remarks (plus notes about the import)
 * Driver, odometer, category and attachment are left empty. Exact repeats are skipped.
 * Rows that cannot be read go to Maintenance_Import_Review.
 */
const SOURCE_TAB = 'IMPORT_Maintenance_Transactions';
const REVIEW_TAB = 'Maintenance_Import_Review';
const REVIEW_COLUMNS = ['Source_Row', 'Date', 'Vehicle_No', 'Bill_Date', 'Bill_No', 'Vendor_Name', 'Description', 'Total', 'Problem'];
const NO_BILL = new Set(['NILL', 'NIL', 'NA', 'N/A', '-', 'NULL', 'NO BILL']);

function dmy(v) {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(collapse(v));
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const dupKey = (r) => [
  anyDate(r.Maintenance_Date) || '', letters(r.Vehicle_No) + String(r.Vehicle_No || '').replace(/\D/g, ''),
  collapse(r.Bill_No).toUpperCase(), letters(r._typedVendor || r.Vendor_Name), letters(r.Work_Description), round2(toNum(r.Total_Amount) || 0),
].join('|');
/** Vendor + bill number + vehicle (only when a real bill number is typed). */
const billKey = (r) => {
  const bill = collapse(r.Bill_No).toUpperCase();
  if (!bill || /^(0|-|NA|N\/A|NIL)$/.test(bill)) return '';
  return [letters(r._typedVendor || r.Vendor_Name), bill, letters(r.Vehicle_No) + String(r.Vehicle_No || '').replace(/\D/g, '')].join('|');
};

const JOB_CARD_PENDING = Object.freeze({ Approval_Status: 'Pending', Approved_By: '', Approved_At: '', Approval_Comment: '' });

function createMaintenanceService({ db, clock = () => new Date(), logger }) {
  const repo = db.repo('maintenance');

  /** Add entry / Edit: total = spares + labour + other, and must be above 0. */
  async function entry(input, { creating, current }) {
    const res = await buildEntry(input, ENTRY_FIELDS, { db, today: toIstDate(clock()), creating, current });
    const m = res.merged;
    if (m.Bill_Date && m.Maintenance_Date && m.Bill_Date > m.Maintenance_Date) throw fieldError('Bill_Date', 'cannot be after the entry date');
    const wIn = anyDate(m.Workshop_In); const wOut = anyDate(m.Workshop_Out);
    if (wIn && wOut && wOut < wIn) throw fieldError('Workshop_Out', 'cannot be before the workshop in date');
    const total = round2((toNum(m.Spare_Amount) || 0) + (toNum(m.Labour_Amount) || 0) + (toNum(m.Other_Amount) || 0));
    if (total <= 0) throw fieldError('Spare_Amount', 'enter the spares, labour or other amount');
    res.data.Total_Amount = total;
    res.merged = { ...m, Total_Amount: total };
    return res;
  }
  const guardFor = (merged) => async (others) => {
    const key = dupKey(merged);
    const other = others.find((r) => dupKey(r) === key);
    if (other) throw new DuplicateEntryError(`This bill is already entered as ${other.Maintenance_ID}.`, other.Maintenance_ID);
    // 29 Dec 2026: the same vendor bill number for the same vehicle is a duplicate on any date or amount.
    // (One bill for several vehicles is still allowed – one line per vehicle.)
    const bill = billKey(merged);
    const sameBill = bill && others.find((r) => r.Maintenance_ID !== merged.Maintenance_ID && billKey(r) === bill);
    if (sameBill) throw new DuplicateEntryError(`Bill ${collapse(merged.Bill_No)} of this vendor is already entered for this vehicle as ${sameBill.Maintenance_ID} (${anyDate(sameBill.Maintenance_Date) || ''}).`, sameBill.Maintenance_ID);
  };
  const present = (r) => ({
    ...r,
    Maintenance_Date: anyDate(r.Maintenance_Date) || String(r.Maintenance_Date || ''),
    Bill_Date: anyDate(r.Bill_Date) || String(r.Bill_Date || ''),
    Spare_Amount: toNum(r.Spare_Amount) ?? 0, Labour_Amount: toNum(r.Labour_Amount) ?? 0,
    Other_Amount: toNum(r.Other_Amount) ?? 0, Total_Amount: toNum(r.Total_Amount) ?? 0,
    Version: Number(r.Version) || null,
  });

  async function writeReview(items) {
    const titles = await db.client.getSheetTitles();
    if (!titles.includes(REVIEW_TAB)) throw new ConfigError(`Add a tab named "${REVIEW_TAB}" to the spreadsheet`);
    await db.client.clearRange(`${quoteTab(REVIEW_TAB)}!A:Z`);
    const rows = [REVIEW_COLUMNS, ...items.map((it) => REVIEW_COLUMNS.map((c) => sanitizeCell(it[c] ?? '')))];
    await db.client.updateRange(`${quoteTab(REVIEW_TAB)}!A1:I${rows.length}`, rows);
  }

  return {
    SOURCE_TAB,
    REVIEW_TAB,

    /**
     * Query: from, to, vehicle, vtype, vendor (Vendor_ID, or "none" for names not in the master),
     * scope (all | master | outside), q, page, pageSize.
     */
    async list(query = {}) {
      const from = String(query.from || '');
      const to = String(query.to || '');
      const scope = query.scope || 'all';
      const text = collapse(query.q).toUpperCase();
      const vtype = collapse(query.vtype);
      const masterVehicles = await db.repo('vehicles').findAll();
      const typeOf = new Map(masterVehicles.map((v) => [v.Vehicle_ID, collapse(v.Vehicle_Type)]));
      const vehicleTypes = [...new Set(masterVehicles.map((v) => collapse(v.Vehicle_Type)).filter(Boolean))].sort();
      const all = await limitRows(db, query, await keepRows(db, 'maintenance', async () => (await repo.findAll()).map(present).map((r) => ({ ...r, Vehicle_Type: typeOf.get(r.Vehicle_ID) || '' })))); // Reports: MIS vehicles only
      const latestDate = all.reduce((m, r) => (r.Maintenance_Date > m ? r.Maintenance_Date : m), '');
      const keep = (r, ignoreDates) => {
        if (!ignoreDates && from && r.Maintenance_Date < from) return false;
        if (!ignoreDates && to && r.Maintenance_Date > to) return false;
        if (scope === 'master' && !r.Vehicle_ID) return false;
        if (scope === 'outside' && r.Vehicle_ID) return false;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
        if (vtype && r.Vehicle_Type !== vtype) return false;
        if (query.vendor === 'none' ? r.Vendor_ID : (query.vendor && r.Vendor_ID !== query.vendor)) return false;
        if (text && ![r.Maintenance_ID, r.Vehicle_No, r.Vendor_Name, r.Bill_No, r.Work_Description, r.Remarks].some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      };
      const rows = all.filter((r) => keep(r, false));
      if (query.sort === 'entered') rows.sort(enteredFirst('Maintenance_ID'));
      else rows.sort((a, b) => b.Maintenance_Date.localeCompare(a.Maintenance_Date) || String(b.Maintenance_ID).localeCompare(String(a.Maintenance_ID)));
      const sum = (list, k) => round2(list.reduce((s, r) => s + (r[k] || 0), 0));

      const summary = {
        entries: rows.length, total: sum(rows, 'Total_Amount'), spares: sum(rows, 'Spare_Amount'), labour: sum(rows, 'Labour_Amount'),
        vehicles: new Set(rows.filter((r) => r.Vehicle_ID).map((r) => r.Vehicle_ID)).size,
        vendorLinked: rows.filter((r) => r.Vendor_ID).length, vehicleTypes,
        vendors: [...new Map(all.filter((r) => r.Vendor_ID).map((r) => [r.Vendor_ID, r.Vendor_Name])).entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
      };

      // Vehicle-wise (vehicle master vehicles).
      const vm = new Map();
      for (const r of rows) {
        if (!r.Vehicle_ID) continue;
        if (!vm.has(r.Vehicle_ID)) vm.set(r.Vehicle_ID, { Vehicle_ID: r.Vehicle_ID, Vehicle_No: r.Vehicle_No, Vehicle_Type: r.Vehicle_Type, jobs: 0, spares: 0, labour: 0, total: 0 });
        const g = vm.get(r.Vehicle_ID);
        g.jobs += 1; g.spares += r.Spare_Amount; g.labour += r.Labour_Amount; g.total += r.Total_Amount;
      }
      const vTotal = [...vm.values()].reduce((s, g) => s + g.total, 0);
      const byVehicle = [...vm.values()].map((g) => ({
        ...g, spares: round2(g.spares), labour: round2(g.labour), total: round2(g.total), share: vTotal ? round2((g.total / vTotal) * 100) : 0,
      })).sort((a, b) => b.total - a.total);
      const outside = { rows: rows.filter((r) => !r.Vehicle_ID).length, amount: sum(rows.filter((r) => !r.Vehicle_ID), 'Total_Amount') };

      // Vendor-wise.
      const dm = new Map();
      for (const r of rows) {
        const key = r.Vendor_ID || `#${collapse(r.Vendor_Name).toUpperCase() || '(No vendor name)'}`;
        if (!dm.has(key)) dm.set(key, { Vendor_ID: r.Vendor_ID || '', vendor: r.Vendor_ID ? r.Vendor_Name : (collapse(r.Vendor_Name).toUpperCase() || '(No vendor name)'), jobs: 0, total: 0 });
        const g = dm.get(key);
        g.jobs += 1; g.total += r.Total_Amount;
      }
      const byVendor = [...dm.values()].map((g) => ({ ...g, total: round2(g.total), share: summary.total ? round2((g.total / summary.total) * 100) : 0 }))
        .sort((a, b) => b.total - a.total);

      // Every month – vehicle master vehicles, all dates.
      const mm = new Map();
      for (const r of all) {
        if (!r.Vehicle_ID || !keep(r, true) || !/^\d{4}-\d{2}/.test(r.Maintenance_Date)) continue;
        const m = r.Maintenance_Date.slice(0, 7);
        if (!mm.has(m)) mm.set(m, { month: m, jobs: 0, spares: 0, labour: 0, total: 0, vehicles: new Set() });
        const g = mm.get(m);
        g.jobs += 1; g.spares += r.Spare_Amount; g.labour += r.Labour_Amount; g.total += r.Total_Amount; g.vehicles.add(r.Vehicle_ID);
      }
      const byMonth = [...mm.values()].sort((a, b) => b.month.localeCompare(a.month))
        .map((g) => ({ ...g, spares: round2(g.spares), labour: round2(g.labour), total: round2(g.total), vehicles: g.vehicles.size }));

      return { ...paginate(rows, query), summary, byVehicle, outside, byVendor, byMonth, latestDate };
    },

    WORK_CATEGORIES,

    /** The vehicle's last vendor and odometer, to fill the form. */
    async hints({ vehicle } = {}) {
      if (!vehicle) return {};
      const mine = (await repo.findAll()).map(present).filter((r) => r.Vehicle_ID === vehicle)
        .sort((a, b) => b.Maintenance_Date.localeCompare(a.Maintenance_Date) || String(b.Maintenance_ID).localeCompare(String(a.Maintenance_ID)));
      const v = mine.find((r) => r.Vendor_ID);
      const km = mine.find((r) => toNum(r.Odometer_KM));
      // Highest KM recorded for the vehicle in trips (closing KM) or fuel fills (odometer), shown under the
      // odometer box so an odometer typed lower than that stands out.
      const [trips, fills] = await Promise.all([
        db.repo('trips').findAll().catch(() => []),
        db.repo('fuel').findAll().catch(() => []),
      ]);
      let maxKm = null;
      const consider = (km, date, source) => {
        const n = toNum(km);
        if (n && (!maxKm || n > maxKm.km)) maxKm = { km: n, date: String(date || '').slice(0, 10), source };
      };
      trips.filter((t) => t.Vehicle_ID === vehicle).forEach((t) => consider(t.Closing_KM, t.Trip_Date, 'trip'));
      fills.filter((f) => f.Vehicle_ID === vehicle).forEach((f) => consider(f.Odometer_KM, f.Transaction_Date, 'fuel fill'));
      return {
        Vendor_ID: v ? v.Vendor_ID : '', Vendor_Name: v ? v.Vendor_Name : '', lastKm: km ? toNum(km.Odometer_KM) : null,
        lastDate: mine[0] ? mine[0].Maintenance_Date : null, maxKm,
      };
    },

    /**
     * Adds a vendor typed on the maintenance form to Vendor_Master (category Maintenance, Active) and returns it.
     * A name already in the master (same letters, ignoring case, spaces and dots) returns that vendor instead.
     */
    async addVendor(name, ctx = {}) {
      return addVendor(db, name, { category: 'Maintenance' }, ctx);
    },

    async create(input, ctx = {}) {
      const { data, merged } = await entry(input, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      // 27 Dec 2026: every new maintenance entry is a job card that a manager approves (Approvals › Maintenance job cards).
      Object.assign(data, JOB_CARD_PENDING);
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('Maintenance entry not found');
      const { data, merged } = await entry(body, { creating: false, current: present(current) });
      // A changed job card goes back for approval (as overtime does).
      Object.assign(data, JOB_CARD_PENDING);
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('Maintenance entry not found');
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },

    /**
     * Links bills that have no Vendor_ID to the vendor master as it is now (run after adding vendors).
     * The name as written stays in Remarks when the master spelling differs.
     */
    async relinkVendors({ dryRun = true, ...ctx } = {}) {
      const matchVendor = createVendorMatcher(await db.repo('vendors').findAll());
      const linked = {};
      const result = await repo.bulkPatch(async (rows) => {
        const patches = new Map();
        for (const r of rows) {
          if (collapse(r.Vendor_ID)) continue;
          const typed = collapse(r.Vendor_Name);
          const m = matchVendor(typed);
          if (!m) continue;
          const patch = { Vendor_ID: m.vendor.Vendor_ID, Vendor_Name: m.vendor.Vendor_Name };
          if (m.how !== 'exact' && collapse(m.vendor.Vendor_Name).toUpperCase() !== typed.toUpperCase() && !String(r.Remarks || '').includes('Vendor written as')) {
            patch.Remarks = [collapse(r.Remarks), `Vendor written as "${typed}"`].filter(Boolean).join(' · ').slice(0, 500);
          }
          patches.set(collapse(r.Maintenance_ID), patch);
          linked[m.vendor.Vendor_Name] = (linked[m.vendor.Vendor_Name] || 0) + 1;
        }
        return patches;
      }, { ...ctx, dryRun, auditNote: () => ({ action: 'link vendors', linked }) });
      const summary = { linked: result.changed, byVendor: linked, dryRun };
      if (logger) logger.info('maintenance.relink_vendors', summary);
      return summary;
    },

    /** Imports the IMPORT_Maintenance_Transactions tab. Running it again adds nothing already in OTMS. */
    async importFromTab({ dryRun = true, ...ctx } = {}) {
      const values = await db.client.getValues(`${quoteTab(SOURCE_TAB)}!A:Z`);
      const up = (r) => (r || []).map((c) => collapse(c).toUpperCase());
      const hi = values.findIndex((r) => up(r).includes('DATE') && up(r).includes('VEHICLE NO'));
      if (hi < 0) throw new ConfigError(`"${SOURCE_TAB}" has no header row with Date and Vehicle No`);
      const H = up(values[hi]);
      const col = (name) => H.indexOf(name);
      const C = {
        date: col('DATE'), vehicle: col('VEHICLE NO'), billDate: col('BILL DATE'), billNo: col('BILL NO'), vendor: col('VENDOR NAME'),
        desc: H.findIndex((h) => h.startsWith('PARTICULARS')), spares: col('BILL AMOUNT'), own: col('OWN LABOUR COST'), remarks: col('REMARKS'),
      };
      // The amount block has a second header row: Spares Cost | Labour Cost | Total Amount.
      const sub = up(values[hi + 1]);
      const start = sub[C.spares] === 'SPARES COST' ? hi + 2 : hi + 1;
      C.labour = C.spares + 1;
      C.total = C.spares + 2;
      if (Object.values(C).some((i) => i < 0)) throw new ConfigError(`"${SOURCE_TAB}" is missing one of the expected columns`);

      const findVehicle = await vehicleLookup(db);
      const matchVendor = createVendorMatcher(await db.repo('vendors').findAll());
      const today = toIstDate(clock());
      const counts = {
        sourceRows: 0, toImport: 0, alreadyIn: 0, repeated: 0, unreadable: 0, dateFromBill: 0,
        vendorLinked: 0, vendorNotLinked: 0, outsideMaster: 0, total: 0, firstDate: '', lastDate: '', vendorMatches: {},
      };
      const review = [];
      const result = await db.repo('maintenance').bulkInsert(async (existing) => {
        const seen = new Set(existing.map(dupKey));
        const inRun = new Set();
        const records = [];
        for (let i = start; i < values.length; i += 1) {
          const r = values[i] || [];
          const g = (k) => collapse(r[C[k]] ?? '');
          if (![g('date'), g('vehicle'), g('vendor'), g('desc'), g('total')].some(Boolean)) continue;
          counts.sourceRows += 1;
          const base = { Source_Row: i + 1, Date: g('date'), Vehicle_No: g('vehicle'), Bill_Date: g('billDate'), Bill_No: g('billNo'), Vendor_Name: g('vendor'), Description: g('desc'), Total: g('total') };
          const notes = [];
          const plausible = (d) => d && d >= '2015-01-01' && d <= today;
          let date = dmy(g('date'));
          const billDate = dmy(g('billDate'));
          if (!plausible(date)) {
            if (plausible(billDate)) { notes.push(`Date written as "${g('date')}" – bill date used`); date = billDate; counts.dateFromBill += 1; } else {
              counts.unreadable += 1; review.push({ ...base, Problem: g('date') ? 'Date is not a real date' : 'Date missing' }); continue;
            }
          }
          const total = toNum(g('total'));
          if (total === null && !g('desc')) { counts.unreadable += 1; review.push({ ...base, Problem: 'No amount and no description' }); continue; }
          const vehicle = g('vehicle') ? findVehicle(g('vehicle')) : null;
          const typedVendor = g('vendor');
          const match = matchVendor(typedVendor);
          if (match && match.how !== 'exact' && collapse(match.vendor.Vendor_Name).toUpperCase() !== typedVendor.toUpperCase()) notes.push(`Vendor written as "${typedVendor}"`);
          if (g('remarks')) notes.unshift(g('remarks'));
          const bill = g('billNo');
          const rec = {
            Maintenance_Date: date,
            Bill_No: NO_BILL.has(bill.toUpperCase()) ? '' : bill,
            Bill_Date: billDate || '',
            Vendor_ID: match ? match.vendor.Vendor_ID : '',
            Vendor_Name: match ? match.vendor.Vendor_Name : typedVendor.toUpperCase(),
            Vehicle_ID: vehicle ? vehicle.Vehicle_ID : '',
            Vehicle_No: vehicle ? vehicle.Vehicle_No : g('vehicle').toUpperCase(),
            Odometer_KM: '', Driver_ID: '', Driver_Name: '', Work_Category: '',
            Work_Description: g('desc'),
            Spare_Amount: toNum(g('spares')) ?? 0,
            Labour_Amount: toNum(g('labour')) ?? 0,
            Other_Amount: toNum(g('own')) ?? 0,
            Total_Amount: total ?? 0,
            Attachment_URL: '', Entered_By_User_ID: 'IMPORT',
            Remarks: notes.join(' · ').slice(0, 500),
          };
          const key = dupKey({ ...rec, _typedVendor: typedVendor });
          if (inRun.has(key)) { counts.repeated += 1; review.push({ ...base, Problem: 'Exact repeat of an earlier row – skipped' }); continue; }
          if (seen.has(key) || seen.has(dupKey(rec))) { inRun.add(key); counts.alreadyIn += 1; continue; }
          inRun.add(key);
          records.push(rec);
          if (match) { counts.vendorLinked += 1; counts.vendorMatches[match.vendor.Vendor_Name] = (counts.vendorMatches[match.vendor.Vendor_Name] || 0) + 1; } else counts.vendorNotLinked += 1;
          if (!vehicle) counts.outsideMaster += 1;
          counts.total += rec.Total_Amount;
        }
        records.sort((a, b) => a.Maintenance_Date.localeCompare(b.Maintenance_Date));
        counts.toImport = records.length;
        counts.total = round2(counts.total);
        if (records.length) { counts.firstDate = records[0].Maintenance_Date; counts.lastDate = records[records.length - 1].Maintenance_Date; }
        return { records };
      }, { ...ctx, dryRun, auditNote: () => ({ source: SOURCE_TAB, repeated: counts.repeated, unreadable: counts.unreadable }) });
      await writeReview(review);
      const summary = { ...counts, imported: result.inserted.length, reviewRows: review.length, at: toIstIso(clock()) };
      if (logger) logger.info('maintenance.import', { ...summary, vendorMatches: undefined });
      return summary;
    },
  };
}

module.exports = { createMaintenanceService, SOURCE_TAB, REVIEW_TAB };
