'use strict';

const { toIstDate, toIstIso } = require('../../utils/dates');
const { collapse, anyDate } = require('../expenses/expense.common');

/**
 * Keeps vehicle document and driver licence expiry dates in step with the "Otto Reminder Sheet"
 * (the transport team's own sheet). The reminder sheet is the master copy for these dates:
 *
 *   Reminder sheet › Vehicles      VEHICLE NO + FC / INS / PERMIT / PCC / TAX DUE DATE
 *                                  → Vehicle_Master FC_Expiry / Insurance_Expiry / Permit_Expiry / PUC_Expiry / Road_Tax_Expiry
 *   Reminder sheet › DL Renewal    EMP CODE + LIC NO + LIC DUE DATE
 *                                  → Driver_Master (matched on Employee_ID) License_No / License_Expiry
 *
 * Read-only on the reminder sheet. A blank or unreadable cell there never clears a date in OTMS.
 * Only values that differ are written (with Version / Updated_At / Updated_By = DOC-SYNC and an audit entry).
 */
const VEHICLE_COLS = [
  ['FC_Expiry', 'FC DUE DATE'], ['Insurance_Expiry', 'INS DUE DATE'], ['Permit_Expiry', 'PERMIT DUE DATE'],
  ['PUC_Expiry', 'PCC DUE DATE'], ['Road_Tax_Expiry', 'TAX DUE DATE'],
];
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };

/** "18-Aug-2027", "24-SEPT-2025", "7-Oct-30", "1/5/2027" (m/d/yyyy, the form's format) → yyyy-mm-dd. */
function sheetDate(v) {
  const s = collapse(v).toUpperCase();
  if (!s) return null;
  let m = /^(\d{1,2})[-\s]([A-Z]{3,4})[-\s](\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS[m[2]]) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return valid(y, MONTHS[m[2]], Number(m[1]));
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return valid(Number(m[3]), Number(m[1]), Number(m[2]));
  const iso = anyDate(s);
  return iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null;
}
function valid(y, mo, d) {
  if (y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
const plateKey = (s) => {
  const k = collapse(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(k);
  return m ? `${m[1]}${m[2].padStart(2, '0')}${m[3]}${m[4].padStart(4, '0')}` : k;
};

/** Table rows → objects keyed by the header row (headers matched without spaces / case). */
function rowsOf(values) {
  const [head = [], ...rest] = values || [];
  const keys = head.map((h) => collapse(h).toUpperCase().replace(/\s+/g, ' '));
  return { keys, rows: rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? '']))) };
}

function createDocumentSync({ db, source, clock = () => new Date(), logger }) {
  let last = null; // { at, ok, message, vehicles, drivers }

  async function run({ trigger = 'schedule', userId = 'DOC-SYNC', requestId } = {}) {
    if (!source) {
      last = { at: toIstIso(clock()), ok: false, trigger, message: 'REMINDER_SHEET_ID is not set on the server' };
      return last;
    }
    const ctx = { userId: 'DOC-SYNC', requestId, auditNote: { source: 'Otto Reminder Sheet', trigger, by: userId } };
    try {
      const [vehVals, dlVals] = await Promise.all([source.getValues("'Vehicles'!A1:Z2000"), source.getValues("'DL Renewal'!A1:Z2000")]);

      // ---- vehicles
      const vt = rowsOf(vehVals);
      if (!vt.keys.includes('VEHICLE NO')) throw new Error('The reminder sheet\'s Vehicles tab has no "VEHICLE NO" column');
      const fromSheet = new Map();
      let unreadable = 0;
      for (const r of vt.rows) {
        const p = plateKey(r['VEHICLE NO']);
        if (!p) continue;
        const dates = {};
        for (const [col, head] of VEHICLE_COLS) {
          const raw = collapse(r[head]);
          const d = sheetDate(raw);
          if (d) dates[col] = d; else if (raw && !/^(NA|N\/A|-|NIL|DATA NOT PROVIDED.*)$/i.test(raw)) unreadable += 1;
        }
        fromSheet.set(p, dates);
      }
      const vehicles = { inSheet: fromSheet.size, matched: 0, changed: 0, fields: 0, unreadable, notInMaster: [] };
      const masterPlates = new Set();
      await db.repo('vehicles').bulkPatch(async (active) => {
        const patches = new Map();
        for (const v of active) {
          const p = plateKey(v.Vehicle_No);
          masterPlates.add(p);
          const dates = fromSheet.get(p);
          if (!dates) continue;
          vehicles.matched += 1;
          const patch = {};
          for (const [col] of VEHICLE_COLS) if (dates[col] && dates[col] !== anyDate(v[col])) patch[col] = dates[col];
          if (Object.keys(patch).length) { patches.set(v.Vehicle_ID, patch); vehicles.changed += 1; vehicles.fields += Object.keys(patch).length; }
        }
        return patches;
      }, ctx);
      vehicles.notInMaster = [...fromSheet.keys()].filter((p) => !masterPlates.has(p));

      // ---- driver licences
      const dt = rowsOf(dlVals);
      const dl = new Map();
      for (const r of dt.rows) {
        const emp = collapse(r['EMP CODE']).toUpperCase();
        if (!emp) continue;
        dl.set(emp, { expiry: sheetDate(r['LIC DUE DATE']), licence: collapse(r['LIC NO']).toUpperCase() });
      }
      const drivers = { inSheet: dl.size, matched: 0, changed: 0 };
      await db.repo('drivers').bulkPatch(async (active) => {
        const patches = new Map();
        for (const d of active) {
          const x = dl.get(collapse(d.Employee_ID).toUpperCase());
          if (!x) continue;
          drivers.matched += 1;
          const patch = {};
          if (x.expiry && x.expiry !== anyDate(d.License_Expiry)) patch.License_Expiry = x.expiry;
          if (x.licence && /^[A-Z0-9 -]{6,30}$/.test(x.licence) && x.licence !== collapse(d.License_No).toUpperCase()) patch.License_No = x.licence;
          if (Object.keys(patch).length) { patches.set(d.Driver_ID, patch); drivers.changed += 1; }
        }
        return patches;
      }, ctx);

      last = { at: toIstIso(clock()), date: toIstDate(clock()), ok: true, trigger, vehicles, drivers };
      if (logger) logger.info('document_sync.done', { trigger, vehicles: { ...vehicles, notInMaster: vehicles.notInMaster.length }, drivers });
    } catch (err) {
      const denied = err.status === 403 || err.code === 403 || /permission|denied|not found|404/i.test(err.message || '');
      last = {
        at: toIstIso(clock()), date: toIstDate(clock()), ok: false, trigger,
        message: denied ? 'OTMS cannot open the Otto Reminder Sheet. Share it (Viewer) with the OTMS service account.' : (err.message || 'Sync failed'),
      };
      if (logger) logger.warn('document_sync.failed', { trigger, message: err.message });
    }
    return last;
  }

  return {
    run,
    status: () => last,
    /** Daily run: after 6 AM IST, once per day (checked every 30 minutes while the server is awake). */
    startSchedule({ everyMs = 30 * 60 * 1000 } = {}) {
      const tick = () => {
        const now = clock();
        const hour = Number(toIstIso(now).slice(11, 13));
        if (hour >= 6 && (!last || last.date !== toIstDate(now) || !last.ok)) run({ trigger: 'schedule' }).catch(() => {});
      };
      const first = setTimeout(tick, 60 * 1000);
      const timer = setInterval(tick, everyMs);
      if (first.unref) first.unref();
      if (timer.unref) timer.unref();
      return () => { clearTimeout(first); clearInterval(timer); };
    },
  };
}

module.exports = { createDocumentSync, sheetDate, plateKey };
