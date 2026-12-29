'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeDate, toIstDate, toIstIso } = require('../../utils/dates');
const { ConfigError, ConflictError, NotFoundError, ValidationError } = require('../../utils/errors');
const { quoteTab } = require('../../db/a1');
const { sanitizeCell } = require('../../db/sanitize');
const {
  MAX_TRIP_KM, buildIndex, addToIndex, checkClash, toNum, fmtDate, fmtKm,
} = require('./trips.rules');

const SOURCE_TAB = 'IMPORT_Trip_Transactions';
const REVIEW_TAB = 'Trip_Import_Review';
const REVIEW_COLUMNS = ['Source_Row', 'Trip_Date', 'Vehicle_No', 'Driver_Name', 'Route_Name', 'Start_KM', 'Closing_KM',
  'Total_KM', 'Trip_Type', 'Employees_Travelled', 'Problem', 'Clashes_With', 'Clash_Date', 'Clash_KM'];

const collapse = (v) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
const letters = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
const plateKey = (v) => String(v || '').toUpperCase().replace(/[\s.\-_/]+/g, '');

/**
 * Brings old trips (copied as-is into the IMPORT_Trip_Transactions tab) into
 * Trip_Transactions, applying the same no-duplicate rule as data entry:
 *
 *   - exact duplicates (same vehicle, date, Start KM and Closing KM) are skipped,
 *   - rows whose KM overlap a trip already taken are NOT imported; they are
 *     listed in Trip_Import_Review with the trip they clash with, so they can be
 *     corrected in the IMPORT tab and the import run again,
 *   - rows with missing or impossible KM/dates are listed there too.
 *
 * Earlier rows in the sheet win over later ones. Trips already in OTMS are
 * respected, so running it again only adds new or corrected rows.
 * Vehicles and drivers are linked to their masters by number / name when the
 * match is certain; routes keep the name as typed.
 */
function createTripImporter({ db, clock = () => new Date(), logger }) {
  const jobs = new Map();
  let running = null;

  async function readSource() {
    let values;
    try {
      values = await db.client.getValues(`${quoteTab(SOURCE_TAB)}!A:Z`);
    } catch (err) {
      if (err && (err.status === 400 || err.code === 400)) throw new ConfigError(`The "${SOURCE_TAB}" tab is missing from the spreadsheet`);
      throw err;
    }
    const header = (values[0] || []).map((h) => collapse(h));
    for (const need of ['Trip_Date', 'Vehicle_No', 'Start_KM', 'Closing_KM']) {
      if (!header.includes(need)) throw new ConfigError(`"${SOURCE_TAB}" row 1 has no "${need}" column`);
    }
    const rows = [];
    for (let i = 1; i < values.length; i += 1) {
      const cells = values[i] || [];
      if (!cells.some((c) => collapse(c) !== '')) continue;
      const r = {};
      header.forEach((h, c) => { if (h) r[h] = cells[c] === undefined ? '' : cells[c]; });
      rows.push({ row: i + 1, r });
    }
    return rows;
  }

  async function masterLookups() {
    const vehicles = new Map();
    for (const v of await db.repo('vehicles').findAll()) vehicles.set(plateKey(v.Vehicle_No), v);
    const drivers = (await db.repo('drivers').findAll()).map((d) => ({ d, key: letters(d.Driver_Name) })).filter((x) => x.key);
    const driverCache = new Map();
    const driverFor = (name) => {
      const k = letters(name);
      if (!k) return null;
      if (driverCache.has(k)) return driverCache.get(k);
      let hits = drivers.filter((x) => x.key === k);
      // "MUTHUSELVAM" ↔ "MUTHUSELVAM.E": allow a missing initial or two, if only one driver fits.
      if (!hits.length && k.length >= 5) hits = drivers.filter((x) => x.key.startsWith(k) && x.key.length - k.length <= 3);
      const found = hits.length === 1 ? hits[0].d : null;
      driverCache.set(k, found);
      return found;
    };
    return { vehicles, driverFor };
  }

  /** Turns one source row into a trip, or returns { problem }. */
  function convert({ r }, { vehicles, driverFor }, today, enteredBy = 'IMPORT') {
    const date = normalizeDate(r.Trip_Date);
    const vehicleNo = collapse(r.Vehicle_No).toUpperCase();
    const start = toNum(r.Start_KM);
    const close = toNum(r.Closing_KM);
    if (!date) return { problem: 'Trip date missing or unreadable' };
    if (date > today) return { problem: 'Trip date is in the future' };
    if (!vehicleNo) return { problem: 'Vehicle number missing' };
    if (start === null || close === null) return { problem: 'Start KM or Closing KM missing' };
    if (!Number.isInteger(start) || !Number.isInteger(close) || start < 0) return { problem: 'KM must be whole numbers' };
    if (close <= start) return { problem: close === start ? 'Closing KM equals Start KM (0 KM)' : 'Closing KM is less than Start KM' };
    if (close - start > MAX_TRIP_KM) return { problem: `More than ${fmtKm(MAX_TRIP_KM)} KM in one trip` };

    const vehicle = vehicles.get(plateKey(vehicleNo));
    const driverName = collapse(r.Driver_Name).toUpperCase();
    const driver = driverName ? driverFor(driverName) : null;
    const emp = toNum(r.Employees_Travelled);
    const type = collapse(r.Trip_Type);
    return {
      trip: {
        Trip_Date: date,
        Vehicle_ID: vehicle ? vehicle.Vehicle_ID : '',
        Vehicle_No: vehicle ? vehicle.Vehicle_No : vehicleNo,
        Driver_ID: driver ? driver.Driver_ID : '',
        Driver_Name: driverName,
        Route_ID: '',
        Route_Name: collapse(r.Route_Name).toUpperCase(),
        Start_KM: start,
        Closing_KM: close,
        Total_KM: close - start,
        Trip_Type: type === 'Other' ? 'Other' : 'Regular Route',
        Employees_Travelled: emp !== null && Number.isInteger(emp) && emp >= 0 && emp <= 200 ? emp : '',
        Start_Time: collapse(r.Start_Time),
        End_Time: collapse(r.End_Time),
        Entered_By_User_ID: enteredBy,
        Entry_Timestamp: '',
        Remarks: collapse(r.Remarks),
      },
      linkedVehicle: Boolean(vehicle),
      linkedDriver: Boolean(driver),
    };
  }

  async function writeReview(items) {
    const titles = await db.client.getSheetTitles();
    if (!titles.includes(REVIEW_TAB)) throw new ConfigError(`Add a tab named "${REVIEW_TAB}" to the spreadsheet`);
    await db.client.clearRange(`${quoteTab(REVIEW_TAB)}!A:Z`);
    const rows = [REVIEW_COLUMNS, ...items.map((it) => REVIEW_COLUMNS.map((c) => sanitizeCell(it[c] === undefined ? '' : it[c])))];
    // Write in slices to keep each request small.
    for (let i = 0; i < rows.length; i += 5000) {
      const slice = rows.slice(i, i + 5000);
      await db.client.updateRange(`${quoteTab(REVIEW_TAB)}!A${i + 1}:N${i + slice.length}`, slice);
    }
  }

  /** Rows from an uploaded file (30 Dec 2026): objects keyed by the Trip_Transactions column names. */
  function fileSource(rows) {
    return rows.map((r, i) => ({ row: i + 2, r: r && typeof r === 'object' ? r : {} }))
      .filter(({ r }) => Object.values(r).some((v) => collapse(v) !== ''));
  }

  async function execute(job, ctx) {
    const set = (phase, extra = {}) => Object.assign(job, { phase }, extra);
    set(job.fromFile ? 'Reading the file' : 'Reading the IMPORT tab');
    const source = job.fromFile ? fileSource(job.fromFile) : await readSource();
    // Locked months and months whose bill is in approval are refused, as on the trip form.
    const closed = new Map();
    for (const d of new Set(source.map((s) => normalizeDate(s.r.Trip_Date)).filter(Boolean))) {
      const why = await db.repo('trips').closedReason(d); // eslint-disable-line no-await-in-loop
      if (why) closed.set(d, why);
    }
    set('Reading the masters');
    const lookups = await masterLookups();
    const today = toIstDate(clock());

    set('Checking for duplicates');
    const counts = {
      sourceRows: source.length, toImport: 0, alreadyInOtms: 0, duplicates: 0, overlaps: 0, invalid: 0,
      vehicleNotInMaster: 0, driverLinked: 0, driverNotLinked: 0,
    };
    const review = [];
    const pendingRef = new Map(); // temporary id → source row, for rows being imported in this run

    const result = await db.repo('trips').bulkInsert(async (existing) => {
      const index = buildIndex(existing);
      const accepted = [];
      for (const src of source) {
        const base = {
          Source_Row: src.row, Trip_Date: normalizeDate(src.r.Trip_Date) || collapse(src.r.Trip_Date),
          Vehicle_No: collapse(src.r.Vehicle_No), Driver_Name: collapse(src.r.Driver_Name), Route_Name: collapse(src.r.Route_Name),
          Start_KM: collapse(src.r.Start_KM), Closing_KM: collapse(src.r.Closing_KM), Total_KM: collapse(src.r.Total_KM),
          Trip_Type: collapse(src.r.Trip_Type), Employees_Travelled: collapse(src.r.Employees_Travelled),
        };
        const c = convert(src, lookups, today, job.fromFile ? (ctx.userId || 'IMPORT') : 'IMPORT');
        if (c.problem) { counts.invalid += 1; review.push({ ...base, Problem: c.problem }); continue; }
        if (closed.has(c.trip.Trip_Date)) { counts.invalid += 1; review.push({ ...base, Problem: closed.get(c.trip.Trip_Date) }); continue; }

        const hit = checkClash(index, c.trip);
        if (hit) {
          const fromThisRun = pendingRef.has(hit.clash.id);
          if (hit.kind === 'duplicate' && !fromThisRun) { counts.alreadyInOtms += 1; continue; }
          if (hit.kind === 'duplicate') counts.duplicates += 1; else counts.overlaps += 1;
          review.push({
            ...base,
            Problem: hit.kind === 'duplicate' ? 'Duplicate – same vehicle, date and KM (skipped)' : 'KM overlap with another trip – not imported',
            Clashes_With: hit.clash.id, Clash_Date: hit.clash.date,
            Clash_KM: `${hit.clash.start} → ${hit.clash.close}`,
          });
          continue;
        }
        const ref = `#ROW-${src.row}`;
        pendingRef.set(ref, src.row);
        addToIndex(index, { ...c.trip, Trip_ID: ref });
        accepted.push({ row: src.row, trip: c.trip });
        if (!c.linkedVehicle) counts.vehicleNotInMaster += 1;
        if (c.linkedDriver) counts.driverLinked += 1; else counts.driverNotLinked += 1;
      }
      // IDs follow the trip date (then the order in the sheet).
      accepted.sort((a, b) => a.trip.Trip_Date.localeCompare(b.trip.Trip_Date) || a.row - b.row);
      counts.toImport = accepted.length;
      if (accepted.length) {
        counts.firstDate = accepted[0].trip.Trip_Date;
        counts.lastDate = accepted[accepted.length - 1].trip.Trip_Date;
        counts.totalKm = accepted.reduce((s, a) => s + a.trip.Total_KM, 0);
      }
      set(job.dryRun ? 'Preparing the review list' : `Writing ${accepted.length} trips`);
      job.progress = { done: 0, total: accepted.length };
      return { records: accepted.map((a) => a.trip), rows: accepted.map((a) => a.row) };
    }, {
      ...ctx, dryRun: job.dryRun,
      auditNote: () => ({ source: job.fromFile ? `file ${job.fileName || ''}`.trim() : SOURCE_TAB, skippedDuplicates: counts.duplicates, notImportedOverlaps: counts.overlaps, invalid: counts.invalid }),
      onProgress: (done, total) => { job.progress = { done, total }; },
    });

    // Point review rows at the final Trip IDs (or the source row in a preview).
    const idByRow = new Map(result.inserted.map((rec, i) => [`#ROW-${result.rows[i]}`, rec.Trip_ID]));
    for (const it of review) {
      if (it.Clashes_With && String(it.Clashes_With).startsWith('#ROW-')) {
        it.Clashes_With = idByRow.get(it.Clashes_With) || `${job.fromFile ? 'File' : 'IMPORT'} row ${it.Clashes_With.slice(5)}`;
      }
      if (it.Clash_Date) it.Clash_Date = fmtDate(it.Clash_Date);
    }
    if (job.fromFile) {
      // A file import shows its problems on screen (first 1,000); the review tab is left for the IMPORT-tab import.
      counts.review = review.slice(0, 1000);
      job.fromFile = null; // free the rows
    } else {
      set('Writing the review tab');
      await writeReview(review);
    }
    counts.imported = result.inserted.length;
    counts.reviewRows = review.length;
    counts.firstId = result.inserted.length ? result.inserted[0].Trip_ID : '';
    counts.lastId = result.inserted.length ? result.inserted[result.inserted.length - 1].Trip_ID : '';
    return counts;
  }

  return {
    SOURCE_TAB,
    REVIEW_TAB,

    /** Starts a preview (dryRun) or an import in the background. Returns the job. */
    start({ dryRun = true, rows = null, fileName = '' } = {}, ctx = {}) {
      if (running) throw new ConflictError('An import is already running. Wait for it to finish.');
      if (rows !== null) {
        if (!Array.isArray(rows) || !rows.length) throw new ValidationError('No rows found in the file');
        if (rows.length > 5000) throw new ValidationError('Send at most 5,000 trips at a time');
        const first = rows.find((r) => r && typeof r === 'object') || {};
        const missing = ['Trip_Date', 'Vehicle_No', 'Start_KM', 'Closing_KM'].filter((k) => !(k in first));
        if (missing.length) throw new ValidationError(`The file has no column ${missing.join(', ')} (use the template)`);
      }
      const job = {
        id: randomUUID(), dryRun, state: 'running', phase: 'Starting', progress: null,
        fromFile: rows, fileName: String(fileName || '').slice(0, 120),
        startedAt: toIstIso(clock()), startedBy: ctx.userId || '', summary: null, error: null,
      };
      jobs.set(job.id, job);
      running = job;
      execute(job, ctx)
        .then((summary) => Object.assign(job, { state: 'done', phase: 'Finished', summary }))
        .catch((err) => {
          if (logger) logger.error('trips.import.failed', { message: err.message, code: err.code });
          Object.assign(job, { state: 'failed', phase: 'Stopped', error: { code: err.code || 'INTERNAL_ERROR', message: err.message } });
        })
        .finally(() => { job.finishedAt = toIstIso(clock()); running = null; });
      return job;
    },

    get(id) {
      const job = jobs.get(id);
      if (!job) throw new NotFoundError('Import job not found (the server may have restarted)');
      return job;
    },

    /** For tests: wait until the job finishes. */
    async wait(id) {
      while (this.get(id).state === 'running') await new Promise((r) => setTimeout(r, 5));
      return this.get(id);
    },
  };
}

module.exports = { createTripImporter, SOURCE_TAB, REVIEW_TAB, REVIEW_COLUMNS };
