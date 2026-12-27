'use strict';

const { ValidationError } = require('../../utils/errors');
const { collapse, toNum, paginate, enteredFirst } = require('../expenses/expense.common');
const { toIstIso } = require('../../utils/dates');
const { hasPermission, normalizeRole } = require('../../config/roles');
const { jobStatus } = require('../bills/bills.service');

/**
 * Approvals: entries that wait for an approver before they count (today: overtime).
 *
 * The decision is stored on the entry itself (Approval_Status, Approved_By, Approved_At, Approval_Comment)
 * and every decision is also appended to the Approvals tab as history.
 *
 *   Pending  → Approved   (approve)
 *   Pending  → Rejected   (reject – a reason is required; the operator can fix and save, which makes it Pending again)
 *   Approved / Rejected → Pending   (reopen)
 *
 * Nobody approves their own entry, except a Super Admin.
 * Approvers need `<entity>:approve` and approvals:approve (Super Admin, Admin, Manager, Supervisor).
 */
const ENTITIES = {
  overtime: {
    label: 'Overtime',
    repo: 'overtime',
    idCol: 'OT_ID',
    date: (r) => r.OT_Date,
    summary(r) {
      const qty = toNum(r.Quantity);
      const bits = [
        qty && qty !== 1 ? `× ${qty}` : '',
        toNum(r.Trip_KM) !== null && collapse(r.Trip_KM) !== '' ? `${toNum(r.Trip_KM)} KM` : '',
        collapse(r.Start_Time) ? `start ${collapse(r.Start_Time)}` : '',
        collapse(r.Back_Time) ? `back ${collapse(r.Back_Time)}` : '',
        collapse(r.From_Location) || collapse(r.To_Location) ? `${collapse(r.From_Location)} → ${collapse(r.To_Location)}` : '',
      ].filter(Boolean);
      return {
        who: r.Driver_Name, vehicle: r.Vehicle_No, title: `${r.Applied_Slab_ID} · ${r.OT_Category}`,
        detail: bits.join(' · '), remarks: r.Remarks, amount: toNum(r.Calculated_OT_Amount) ?? 0,
      };
    },
  },
  // 27 Dec 2026: maintenance job cards – a manager approves the work / bill before it goes into the monthly bill.
  maintenance: {
    label: 'Maintenance job card',
    repo: 'maintenance',
    idCol: 'Maintenance_ID',
    date: (r) => r.Maintenance_Date,
    status: (r) => jobStatus(r),
    summary(r) {
      const amount = toNum(r.Total_Amount) ?? ((toNum(r.Spare_Amount) || 0) + (toNum(r.Labour_Amount) || 0) + (toNum(r.Other_Amount) || 0));
      return {
        who: r.Vendor_Name, vehicle: r.Vehicle_No, title: [collapse(r.Work_Category), collapse(r.Service_Type)].filter(Boolean).join(' · ') || 'Maintenance',
        detail: [collapse(r.Work_Description), collapse(r.Bill_No) ? `bill ${collapse(r.Bill_No)}` : 'no bill no', toNum(r.Odometer_KM) ? `${toNum(r.Odometer_KM)} KM` : ''].filter(Boolean).join(' · '),
        remarks: r.Remarks, amount,
      };
    },
  },
};
const DECISIONS = { approve: 'Approved', reject: 'Rejected', reopen: 'Pending' };
const PLAIN = (r) => (['Pending', 'Approved', 'Rejected'].includes(collapse(r.Approval_Status)) ? collapse(r.Approval_Status) : 'Pending');
const statusFn = (e) => e.status || PLAIN;

function createApprovalsService({ db, clock = () => new Date(), logger }) {
  const history = db.repo('approvals');

  const entityOf = (name) => {
    const e = ENTITIES[name || 'overtime'];
    if (!e) throw new ValidationError('Unknown approval type');
    return e;
  };
  async function userNames() {
    const users = await db.repo('users').findAll().catch(() => []);
    return new Map(users.map((u) => [u.User_ID, u.Display_Name || u.Username || u.User_ID]));
  }

  return {
    ENTITIES: Object.keys(ENTITIES),

    /** Query: entity, status (Pending default | Approved | Rejected | all), from, to, q, page, pageSize. */
    async list(query = {}, { userId, role } = {}) {
      const name = query.entity || 'overtime';
      const e = entityOf(name);
      const status = query.status || 'Pending';
      const names = await userNames();
      const STATUS = statusFn(e);
      const all = await db.repo(e.repo).findAll();
      const counts = { Pending: 0, Approved: 0, Rejected: 0 };
      all.forEach((r) => { counts[STATUS(r)] += 1; });
      const text = collapse(query.q).toUpperCase();
      const superAdmin = normalizeRole(role) === 'SUPER_ADMIN';
      const canDecide = hasPermission(role, `${name}:approve`) && hasPermission(role, 'approvals:approve');
      const rows = all.filter((r) => {
        if (status !== 'all' && STATUS(r) !== status) return false;
        const d = e.date(r);
        if (query.from && d < query.from) return false;
        if (query.to && d > query.to) return false;
        if (text && !Object.values(e.summary(r)).concat(r[e.idCol]).some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      }).sort((a, b) => String(e.date(a)).localeCompare(String(e.date(b))) || enteredFirst(e.idCol)(b, a));
      if (status !== 'Pending') rows.reverse();
      const page = paginate(rows, { pageSize: 50, ...query });
      return {
        ...page,
        counts,
        data: page.data.map((r) => {
          const own = r.Entered_By_User_ID && r.Entered_By_User_ID === userId;
          return {
            entity: name, id: r[e.idCol], version: Number(r.Version) || null, date: e.date(r), status: STATUS(r),
            ...e.summary(r),
            enteredBy: names.get(r.Entered_By_User_ID) || r.Entered_By_User_ID || '', enteredAt: r.Created_At,
            decidedBy: names.get(r.Approved_By) || r.Approved_By || '', decidedAt: r.Approved_At, comment: r.Approval_Comment,
            ownEntry: Boolean(own), canDecide: canDecide && (!own || superAdmin),
          };
        }),
      };
    },

    /** How many entries wait, per type (for the menu badge and the dashboard). */
    async pendingCounts() {
      const out = {};
      for (const [name, e] of Object.entries(ENTITIES)) out[name] = (await db.repo(e.repo).findAll().catch(() => [])).filter((r) => statusFn(e)(r) === 'Pending').length;
      return out;
    },

    /**
     * body = { entity, action: approve | reject | reopen, items: [{ id, version }], comment }.
     * Runs under the entity's lock; entries that changed since they were shown, are in the wrong state
     * or are the approver's own are reported in `failed` and left as they are.
     */
    async decide(body = {}, ctx = {}) {
      const name = body.entity || 'overtime';
      const e = entityOf(name);
      const status = DECISIONS[body.action];
      if (!status) throw new ValidationError('action must be approve, reject or reopen');
      if (!hasPermission(ctx.role, `${name}:approve`)) throw new ValidationError(`Your role cannot approve ${e.label.toLowerCase()}`);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) throw new ValidationError('Pick at least one entry');
      if (items.length > 200) throw new ValidationError('Decide at most 200 entries at a time');
      const comment = collapse(body.comment).slice(0, 500);
      if (body.action === 'reject' && !comment) throw new ValidationError('Please give a reason for rejecting', { fields: { comment: 'is required' } });
      const superAdmin = normalizeRole(ctx.role) === 'SUPER_ADMIN';
      const STATUS = statusFn(e);
      const now = toIstIso(clock());
      const done = [];
      const failed = [];
      await db.repo(e.repo).bulkPatch(async (active) => {
        const byId = new Map(active.map((r) => [collapse(r[e.idCol]), r]));
        const patches = new Map();
        for (const it of items) {
          const id = collapse(it && it.id);
          const r = byId.get(id);
          const fail = (message) => failed.push({ id, message });
          if (!r) { fail('not found (deleted?)'); continue; }
          if (patches.has(id)) continue;
          if (Number(r.Version) !== Number(it.version)) { fail('was changed after you opened this list – reload'); continue; }
          const from = STATUS(r);
          if (body.action === 'reopen' ? from === 'Pending' : from !== 'Pending') { fail(`is already ${from.toLowerCase()}`); continue; }
          if (r.Entered_By_User_ID && r.Entered_By_User_ID === ctx.userId && !superAdmin) { fail('is your own entry – another approver must decide it'); continue; }
          patches.set(id, {
            Approval_Status: status,
            Approved_By: status === 'Pending' ? '' : ctx.userId || '',
            Approved_At: status === 'Pending' ? '' : now,
            Approval_Comment: comment,
          });
          done.push(r);
        }
        return patches;
      }, { ...ctx, auditNote: { approval: status, ids: done.map((r) => r[e.idCol]).join(', ').slice(0, 2000), comment } });
      let historySaved = true;
      if (done.length) {
        try {
          await history.bulkInsert(async () => ({
            records: done.map((r) => ({
              Entity: name, Record_ID: r[e.idCol], Requested_By: r.Entered_By_User_ID || '', Requested_At: r.Created_At || '',
              Status: body.action === 'reopen' ? 'Reopened' : status, Decided_By: ctx.userId || '', Decided_At: now, Comment: comment,
            })),
          }), ctx);
        } catch (err) {
          historySaved = false;
          if (logger) logger.error('approvals.history_failed', { entity: name, error: err });
        }
      }
      return { status, done: done.map((r) => r[e.idCol]), failed, historySaved };
    },

    /** Decision history: entity + record, or everything in a date range (newest first). */
    async history(query = {}) {
      const names = await userNames();
      const rows = (await history.findAll()).filter((r) => {
        if (query.entity && r.Entity !== query.entity) return false;
        if (query.record && r.Record_ID !== query.record) return false;
        const d = String(r.Decided_At || '').slice(0, 10);
        if (query.from && d < query.from) return false;
        if (query.to && d > query.to) return false;
        return true;
      }).sort((a, b) => String(b.Decided_At).localeCompare(String(a.Decided_At)) || enteredFirst('Approval_ID')(a, b));
      const page = paginate(rows, query);
      return {
        ...page,
        data: page.data.map((r) => ({
          ...r, Decided_By_Name: names.get(r.Decided_By) || r.Decided_By, Requested_By_Name: names.get(r.Requested_By) || r.Requested_By,
        })),
      };
    },
  };
}

module.exports = { createApprovalsService, ENTITIES, DECISIONS };
