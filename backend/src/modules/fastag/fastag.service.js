'use strict';

const { limitRows } = require('../../config/mis-scope');

const { createHash } = require('node:crypto');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const {
  collapse, toNum, round2, dateTimeIso, vehicleLookup, paginate, byVehicle,
  enteredFirst,
} = require('../expenses/expense.common');
const { toIstDate } = require('../../utils/dates');
const { buildEntry, DuplicateEntryError, fieldError } = require('../expenses/expense.entry');
const { keepRows } = require('../../db/remember');

/**
 * Add entry / Edit. The amount is typed as a positive number; money received
 * (Toll correction, Recharge) is stored as negative, like the statements.
 */
const ENTRY_TYPES = { Toll: 1, 'Tag fee': 1, 'Toll correction': -1, Recharge: -1 };
const ENTRY_FIELDS = {
  Transaction_Date: { type: 'date', required: true },
  Transaction_Time: { type: 'text', max: 5 },
  Vehicle_ID: { type: 'ref', entity: 'vehicles', required: true, snapshot: { Vehicle_No_Snapshot: 'Vehicle_No' } },
  FASTag_Card_ID: { type: 'text', max: 40, upper: true },
  Transaction_Status: { type: 'enum', options: Object.keys(ENTRY_TYPES), required: true },
  Plaza_Name: { type: 'text', max: 120, upper: true },
  Plaza_Location: { type: 'text', max: 120 },
  Lane_ID: { type: 'text', max: 20, upper: true },
  Amount: { type: 'number', min: 0, minExclusive: true, max: 100000, required: true },
  Transaction_Reference: { type: 'text', max: 60 },
  Remarks: { type: 'text', max: 500 },
};

/**
 * FASTag transactions, taken from the bank's FASTag account statements
 * (the monthly "xls" download, which is really an HTML table).
 *
 * Statement column            → FASTag_Transactions column
 *   Transaction Date Time     → Transaction_Date (YYYY-MM-DDTHH:MM:SS)
 *   Licence Plate No          → Vehicle_No_Snapshot (+ Vehicle_ID when the vehicle is in the vehicle master)
 *   Tag Account No.           → FASTag_Card_ID
 *   "Plaza Name:X- Lane ID:Y" → Plaza_Name = X, Lane_ID = Y
 *   Amount(DR) − Amount(CR)   → Toll_Amount (money spent is positive, money received negative)
 *   Unique Transaction ID     → Transaction_Reference (used to never import a row twice)
 *   Activity / description    → Transaction_Status: Toll, Toll correction, Tag fee, Recharge, Balance transfer
 *   Processed time, plaza code, group, other text → Remarks
 *
 * Expenses = Toll + Toll correction + Tag fee. Recharges and transfers between
 * vehicles move money around and are not expenses.
 */
const STATUSES = ['Toll', 'Toll correction', 'Tag fee', 'Recharge', 'Balance transfer'];
const EXPENSE = new Set(['Toll', 'Toll correction', 'Tag fee']);

function classify(activity, description) {
  const a = collapse(activity).toUpperCase();
  const d = collapse(description).toLowerCase();
  if (a.startsWith('TRIP')) return 'Toll';
  if (a === 'PAYMENT' || d.startsWith('transfer from cug account')) return 'Recharge';
  if (/chargeback|adjustment (credit|debit) for (the )?standard toll|toll charge/.test(d)) return 'Toll correction';
  if (/issuance fee|goods and services tax|tag replacement|tag fee/.test(d)) return 'Tag fee';
  return 'Balance transfer';
}

const pick = (raw, ...names) => {
  for (const n of names) if (raw[n] !== undefined && raw[n] !== null) return raw[n];
  return '';
};

/** One statement row → a FASTag_Transactions record, or { skip }. */
function mapStatementRow(raw, findVehicle) {
  const when = dateTimeIso(pick(raw, 'Transaction Date Time', 'Transaction Date'));
  const desc = collapse(pick(raw, 'Transaction Description'));
  if (!when) return { skip: collapse(Object.values(raw).join(' ')).includes('Total') ? 'total' : 'no-date' };
  const plate = collapse(pick(raw, 'Licence Plate No', 'License Plate No', 'Vehicle No')).toUpperCase();
  const cr = toNum(pick(raw, 'Amount(CR)', 'Amount (CR)', 'Credit')) || 0;
  const dr = toNum(pick(raw, 'Amount(DR)', 'Amount (DR)', 'Debit')) || 0;
  const activity = collapse(pick(raw, 'Activity'));
  const status = classify(activity, desc);
  const plaza = /Plaza Name:\s*(.*?)\s*-\s*Lane ID:\s*(.*)$/i.exec(desc);
  const vehicle = plate ? findVehicle(plate) : null;
  const uid = collapse(pick(raw, 'Unique Transaction ID'));
  const account = collapse(pick(raw, 'Tag Account No.', 'Tag Account No'));
  const ref = uid || `NOREF-${createHash('sha256').update([when, plate, account, desc, cr, dr].join('|')).digest('hex').slice(0, 16)}`;
  const notes = [
    collapse(pick(raw, 'Processed Date Time')) && `Processed ${collapse(pick(raw, 'Processed Date Time'))}`,
    collapse(pick(raw, 'Plaza Code')) && `Plaza code ${collapse(pick(raw, 'Plaza Code'))}`,
    collapse(pick(raw, 'Group')) && `Group ${collapse(pick(raw, 'Group'))}`,
    activity && !activity.toUpperCase().startsWith('TRIP') && activity,
    !plaza && desc,
  ].filter(Boolean);
  return {
    record: {
      Transaction_Date: when,
      Vehicle_ID: vehicle ? vehicle.Vehicle_ID : '',
      Vehicle_No_Snapshot: vehicle ? vehicle.Vehicle_No : plate,
      FASTag_Card_ID: account,
      Plaza_Name: plaza ? plaza[1] : '',
      Plaza_Location: '',
      Lane_ID: plaza ? plaza[2] : '',
      Toll_Amount: round2(dr - cr),
      Transaction_Reference: ref,
      Transaction_Status: status,
      Entered_By_User_ID: 'IMPORT',
      Remarks: notes.join(' · ').slice(0, 500),
    },
  };
}

function createFastagService({ db, clock = () => new Date() }) {
  const repo = db.repo('fastag');

  async function entry(input, { creating, current }) {
    const cur = current ? {
      ...current,
      Transaction_Time: String(current.Transaction_Date || '').slice(11, 16),
      Transaction_Date: String(current.Transaction_Date || '').slice(0, 10),
      Amount: Math.abs(toNum(current.Toll_Amount) || 0),
    } : null;
    const res = await buildEntry(input, ENTRY_FIELDS, { db, today: toIstDate(clock()), creating, current: cur });
    const m = res.merged;
    const time = collapse(m.Transaction_Time);
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw fieldError('Transaction_Time', 'must look like 14:30');
    if (m.Transaction_Status === 'Toll' && !collapse(m.Plaza_Name)) throw fieldError('Plaza_Name', 'is required for a toll');
    const data = { ...res.data };
    delete data.Transaction_Time; delete data.Amount;
    data.Transaction_Date = `${m.Transaction_Date}T${time || '00:00'}:00`;
    data.Toll_Amount = round2(ENTRY_TYPES[m.Transaction_Status] * toNum(m.Amount));
    const ref = collapse(m.Transaction_Reference);
    data.Transaction_Reference = ref || (current && String(current.Transaction_Reference || '').startsWith('MANUAL-') ? current.Transaction_Reference
      : `MANUAL-${createHash('sha256').update([data.Transaction_Date, m.Vehicle_ID, data.Toll_Amount, m.Plaza_Name, m.Transaction_Status].join('|')).digest('hex').slice(0, 16)}`);
    return { data, merged: { ...(current || {}), ...data } };
  }
  const sameTrip = (a, b) => a.Transaction_Date === b.Transaction_Date && a.Vehicle_ID === b.Vehicle_ID
    && round2(toNum(a.Toll_Amount)) === round2(toNum(b.Toll_Amount)) && a.Transaction_Status === b.Transaction_Status
    && collapse(a.Plaza_Name).toUpperCase() === collapse(b.Plaza_Name).toUpperCase();
  const guardFor = (merged) => async (others) => {
    const other = others.find((r) => collapse(r.Transaction_Reference) === merged.Transaction_Reference || sameTrip(r, merged));
    if (other) throw new DuplicateEntryError(`This transaction is already entered as ${other.FASTag_Transaction_ID}.`, other.FASTag_Transaction_ID);
  };

  const present = (r) => ({
    ...r,
    Toll_Amount: toNum(r.Toll_Amount) ?? 0,
    Date: String(r.Transaction_Date || '').slice(0, 10),
    Vehicle_No: r.Vehicle_No_Snapshot,
    Version: Number(r.Version) || null,
  });

  return {
    STATUSES,

    /**
     * Query: from, to, vehicle (ID), status, scope ('master' default | 'all' | 'outside'), q, page, pageSize.
     * Totals and the vehicle-wise table cover the whole filtered set.
     */
    async list(query = {}) {
      const from = String(query.from || '');
      const to = String(query.to || '');
      const scope = query.scope || 'master';
      const text = collapse(query.q).toUpperCase();
      const all = await limitRows(db, query, await keepRows(db, 'fastag', async () => (await repo.findAll()).map(present))); // Reports: MIS vehicles only
      const latestDate = all.reduce((m, r) => (r.Date > m ? r.Date : m), '');
      const rows = all.filter((r) => {
        if (from && r.Date < from) return false;
        if (to && r.Date > to) return false;
        if (scope === 'master' && !r.Vehicle_ID) return false;
        if (scope === 'outside' && r.Vehicle_ID) return false;
        if (query.vehicle && r.Vehicle_ID !== query.vehicle) return false;
        if (query.status && r.Transaction_Status !== query.status) return false;
        if (text && ![r.Vehicle_No, r.Plaza_Name, r.Transaction_Reference, r.Remarks].some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      });
      if (query.sort === 'entered') rows.sort(enteredFirst('FASTag_Transaction_ID'));
      else rows.sort((a, b) => String(b.Transaction_Date).localeCompare(String(a.Transaction_Date)));
      const spend = (r) => (EXPENSE.has(r.Transaction_Status) ? r.Toll_Amount : 0);
      const summary = {
        expense: round2(rows.reduce((s, r) => s + spend(r), 0)),
        tolls: round2(rows.filter((r) => r.Transaction_Status === 'Toll').reduce((s, r) => s + r.Toll_Amount, 0)),
        crossings: rows.filter((r) => r.Transaction_Status === 'Toll').length,
        recharged: round2(-rows.filter((r) => r.Transaction_Status === 'Recharge').reduce((s, r) => s + r.Toll_Amount, 0)),
        vehicles: new Set(rows.filter((r) => r.Vehicle_ID).map((r) => r.Vehicle_ID)).size,
      };
      const vehicles = byVehicle(rows, spend, (r) => (r.Transaction_Status === 'Toll' ? 1 : 0));
      return { ...paginate(rows, query), summary, byVehicle: vehicles.list, outside: vehicles.outside, latestDate };
    },

    /**
     * Imports rows read from statement files: [{ "Transaction Date Time": "...", ... }, ...].
     * Rows already imported (same Transaction_Reference) are skipped. dryRun = preview only.
     */
    async importStatement(rows, { dryRun = true, file = '', ...ctx } = {}) {
      if (!Array.isArray(rows) || !rows.length) throw new ValidationError('No rows found in the file');
      if (rows.length > 50000) throw new ValidationError('Send at most 50,000 rows at a time');
      const findVehicle = await vehicleLookup(db);
      const counts = { rows: rows.length, toImport: 0, alreadyIn: 0, enteredDaily: 0, repeatedInFile: 0, totals: 0, unreadable: 0, outsideMaster: 0, expense: 0, firstDate: '', lastDate: '' };
      const daily = []; // statement rows that were already typed in by data entry (shown in the preview)
      const result = await repo.bulkInsert(async (existing) => {
        const seen = new Set(existing.map((r) => collapse(r.Transaction_Reference)));
        // Daily entries typed by data entry have no bank transaction ID (MANUAL-…). A statement row with the same
        // vehicle, date, type and amount is that entry: skipped and listed, so the toll is not counted twice.
        // Each daily entry matches at most one statement row (two equal tolls on a day need two daily entries).
        const dailyKey = (r) => [r.Vehicle_ID || collapse(r.Vehicle_No_Snapshot).replace(/[^A-Z0-9]/gi, '').toUpperCase(),
          String(r.Transaction_Date || '').slice(0, 10), r.Transaction_Status, round2(toNum(r.Toll_Amount) || 0)].join('|');
        const manual = new Map();
        for (const r of existing) {
          if (!String(r.Transaction_Reference || '').startsWith('MANUAL-')) continue;
          const k = dailyKey(r);
          if (!manual.has(k)) manual.set(k, []);
          manual.get(k).push(r);
        }
        const fresh = new Set();
        const records = [];
        for (const raw of rows) {
          if (!raw || typeof raw !== 'object') { counts.unreadable += 1; continue; }
          const m = mapStatementRow(raw, findVehicle);
          if (m.skip === 'total') { counts.totals += 1; continue; }
          if (m.skip) { counts.unreadable += 1; continue; }
          const ref = m.record.Transaction_Reference;
          if (seen.has(ref)) { counts.alreadyIn += 1; continue; }
          if (fresh.has(ref)) { counts.repeatedInFile += 1; continue; }
          fresh.add(ref);
          const twins = manual.get(dailyKey(m.record));
          if (twins && twins.length) {
            const twin = twins.shift();
            counts.enteredDaily += 1;
            if (daily.length < 500) {
              daily.push({
                date: m.record.Transaction_Date, vehicle: m.record.Vehicle_No_Snapshot, status: m.record.Transaction_Status,
                amount: m.record.Toll_Amount, plaza: m.record.Plaza_Name, reference: ref, dailyId: twin.FASTag_Transaction_ID,
              });
            }
            continue;
          }
          records.push(m.record);
          if (!m.record.Vehicle_ID) counts.outsideMaster += 1;
          if (EXPENSE.has(m.record.Transaction_Status) && m.record.Vehicle_ID) counts.expense += m.record.Toll_Amount;
        }
        records.sort((a, b) => a.Transaction_Date.localeCompare(b.Transaction_Date));
        counts.toImport = records.length;
        if (records.length) { counts.firstDate = records[0].Transaction_Date.slice(0, 10); counts.lastDate = records[records.length - 1].Transaction_Date.slice(0, 10); }
        counts.expense = round2(counts.expense);
        return { records };
      }, { ...ctx, dryRun, auditNote: { source: file || 'FASTag statement' } });
      return { ...counts, imported: result.inserted.length, dryRun, daily };
    },

    ENTRY_TYPES: Object.keys(ENTRY_TYPES),

    async create(input, ctx = {}) {
      const { data, merged } = await entry(input, { creating: true });
      data.Entered_By_User_ID = ctx.userId || '';
      return present(await repo.insert(data, { ...ctx, guard: guardFor(merged) }));
    },

    async update(id, input, ctx = {}) {
      const { expectedVersion, ...body } = input || {};
      const current = await repo.findById(id, { fresh: true });
      if (!current) throw new NotFoundError('FASTag transaction not found');
      if (!ENTRY_TYPES[current.Transaction_Status]) throw new ValidationError(`A ${current.Transaction_Status || 'statement'} row cannot be edited here`);
      const { data, merged } = await entry(body, { creating: false, current });
      return present(await repo.update(id, data, { ...ctx, expectedVersion, guard: guardFor(merged) }));
    },

    async remove(id, { expectedVersion, ...ctx }) {
      const r = await repo.findById(id);
      if (!r) throw new NotFoundError('FASTag transaction not found');
      return present(await repo.softDelete(id, { ...ctx, expectedVersion }));
    },
  };
}

module.exports = { createFastagService, mapStatementRow, classify, STATUSES };
