'use strict';

const { NotFoundError } = require('../../utils/errors');
const { collapse, paginate } = require('../expenses/expense.common');

/**
 * Admin › Audit log: reads the append-only Audit_Log tab (written by every save, import, approval and login).
 * Nothing here writes. audit:read = Super Admin, Admin, Manager.
 */
const LABELS = {
  auth: 'Sign-in', users: 'Users', credentials: 'Passwords', vehicles: 'Vehicles', drivers: 'Drivers', routes: 'Routes',
  vendors: 'Vendors', fuelCards: 'Fuel cards', otSlabs: 'OT rules', trips: 'Trips', fuel: 'Fuel', maintenance: 'Maintenance',
  fastag: 'FASTag', food: 'Food allowance', cleaning: 'Cleaning checks', cleaningMonths: 'Cleaning working days',
  overtime: 'Overtime', approvals: 'Approvals', counters: 'ID counters',
};
const SKIP = new Set(['Updated_At', 'Updated_By', 'Version', 'Created_At', 'Created_By']);

function parse(json) {
  if (!json) return null;
  try { return JSON.parse(String(json).replace(/…\[truncated\]$/, '')); } catch { return { note: 'Too long to show (cut in the sheet)' }; }
}

/** Field-by-field changes between two records (system columns left out). */
function changesOf(action, before, after) {
  if (!after || typeof after !== 'object') return [];
  if (action === 'UPDATE' && before && typeof before === 'object') {
    return Object.keys(after).filter((k) => !SKIP.has(k) && String(before[k] ?? '') !== String(after[k] ?? ''))
      .map((k) => ({ field: k, before: before[k] ?? '', after: after[k] ?? '' }));
  }
  if (action === 'DELETE') return [{ field: 'Is_Deleted', before: 'FALSE', after: 'TRUE' }];
  return Object.entries(after).filter(([k, v]) => !SKIP.has(k) && k !== 'Is_Deleted' && collapse(v) !== '')
    .map(([k, v]) => ({ field: k, before: '', after: v }));
}

function createAuditViewer({ db }) {
  const repo = db.repo('auditLog');

  async function names() {
    const users = await db.repo('users').findAll().catch(() => []);
    return new Map(users.map((u) => [u.User_ID, u.Display_Name || u.Username || u.User_ID]));
  }

  const shape = (r, who) => {
    const before = parse(r.Before_JSON);
    const after = parse(r.After_JSON);
    return {
      Audit_ID: r.Audit_ID, Timestamp: r.Timestamp, User_ID: r.User_ID, User_Name: who.get(r.User_ID) || r.User_ID || 'System',
      Action: r.Action, Entity: r.Entity, Entity_Label: LABELS[r.Entity] || r.Entity, Record_ID: r.Record_ID, Request_ID: r.Request_ID,
      changes: changesOf(r.Action, before, after),
      before, after,
    };
  };

  return {
    LABELS,

    /** Query: from, to (YYYY-MM-DD, IST), entity, user, action, record, q, page, pageSize (default 50). Newest first. */
    async list(query = {}) {
      const who = await names();
      const all = await repo.findAll();
      const text = collapse(query.q).toUpperCase();
      const rows = all.filter((r) => {
        const d = String(r.Timestamp || '').slice(0, 10);
        if (query.from && d < query.from) return false;
        if (query.to && d > query.to) return false;
        if (query.entity && r.Entity !== query.entity) return false;
        if (query.user && r.User_ID !== query.user) return false;
        if (query.action && r.Action !== query.action) return false;
        if (query.record && !String(r.Record_ID || '').toUpperCase().includes(collapse(query.record).toUpperCase())) return false;
        if (text && ![r.Record_ID, r.Action, r.Entity, who.get(r.User_ID), r.Before_JSON, r.After_JSON]
          .some((v) => String(v || '').toUpperCase().includes(text))) return false;
        return true;
      }).sort((a, b) => String(b.Timestamp).localeCompare(String(a.Timestamp)));
      const page = paginate(rows, { pageSize: 50, ...query });
      const options = {
        entities: [...new Set(all.map((r) => r.Entity).filter(Boolean))].sort().map((k) => ({ value: k, label: LABELS[k] || k })),
        actions: [...new Set(all.map((r) => r.Action).filter(Boolean))].sort(),
        users: [...new Set(all.map((r) => r.User_ID).filter(Boolean))].map((id) => ({ value: id, label: who.get(id) || id }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      };
      return {
        ...page,
        options,
        data: page.data.map((r) => {
          const s = shape(r, who);
          // The list carries the changed fields only; the full before/after comes from GET /:id.
          delete s.before; delete s.after;
          // An added record lists its first few values only; a change lists the changed fields.
          const keep = s.Action === 'UPDATE' ? 8 : 3;
          s.more = Math.max(0, s.changes.length - keep);
          s.changes = s.changes.slice(0, keep);
          return s;
        }),
      };
    },

    async get(id) {
      const r = (await repo.findAll()).find((x) => x.Audit_ID === id);
      if (!r) throw new NotFoundError('Audit entry not found');
      return shape(r, await names());
    },
  };
}

module.exports = { createAuditViewer, changesOf };
