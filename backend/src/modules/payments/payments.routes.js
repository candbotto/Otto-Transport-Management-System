'use strict';

const express = require('express');
const { authorize } = require('../../middleware/authenticate');
const { anyDate } = require('../expenses/expense.common');
const { toIstDate } = require('../../utils/dates');

/**
 * Payment sheets and sign-offs for printed reports (26 Dec 2026).
 *   GET /api/v1/payments/food?from&to   (food:read)  food allowance per driver: Emp ID, name, bank account, total;
 *        lines = per driver per allowance type: dates, number of days, amount (printed payment sheet, 27 Dec 2026)
 *   GET /api/v1/signatories             (signed in)  names for the acknowledgement block on printed reports:
 *        Approved by Manager – Fleet · Approved by Sr. Manager – Admin · Final authorization by Head – Factory & WH
 *        (active users whose Notes hold that title in User_Master).
 */
const SIGNERS = [
  ['managerFleet', 'FLEET MANAGER', /\bMANAGER\s*-\s*FLEET\b|\bFLEET\s+MANAGER\b/i],
  ['managerAdmin', 'Sr. MANAGER - ADMIN', /\bSR\.?\s*MANAGER\s*-\s*ADMIN\b/i],
  ['headFactory', 'HEAD - FACTORY & WH', /\bHEAD\s*-\s*FACTORY\b/i],
];
const key = (v) => String(v || '').trim().toUpperCase();
const nameKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function paymentsRoutes({ db, clock = () => new Date() }) {
  const r = express.Router();

  r.get('/food', authorize('food:read'), async (req, res) => {
    const today = toIstDate(clock());
    const to = anyDate(req.query.to) || today;
    const from = anyDate(req.query.from) || `${to.slice(0, 7)}-01`;
    const [rows, drivers] = await Promise.all([db.repo('food').findAll(), db.repo('drivers').findAll()]);
    const byId = new Map(drivers.map((d) => [key(d.Driver_ID), d]));
    const byName = new Map(drivers.map((d) => [nameKey(d.Driver_Name), d]));
    const out = new Map();
    const lines = new Map(); // 27 Dec 2026: one line per driver per allowance type (printed payment sheet)
    for (const f of rows) {
      const d = anyDate(f.Allowance_Date);
      if (!d || d < from || d > to) continue;
      const m = byId.get(key(f.Driver_ID)) || byName.get(nameKey(f.Driver_Name));
      const k = m ? key(m.Driver_ID) : nameKey(f.Driver_Name);
      if (!k) continue;
      const x = out.get(k) || { Employee_ID: m ? m.Employee_ID || '' : '', Driver_Name: m ? m.Driver_Name : String(f.Driver_Name || ''), Bank_Acc_No: m ? m.Bank_Acc_No || '' : '', entries: 0, amount: 0 };
      x.entries += 1; x.amount += Number(f.Allowance_Amount) || 0;
      out.set(k, x);
      // Description = allowance type typed by data entry (Food · Petrol · Sunday Halt · Others / own text); old entries without one are Food.
      const type = String(f.Allocation_Type || '').trim().replace(/\s+/g, ' ') || 'Food';
      const lk = `${k}|${type.toUpperCase()}`;
      const l = lines.get(lk) || { Employee_ID: x.Employee_ID, Driver_Name: x.Driver_Name, Bank_Acc_No: x.Bank_Acc_No, In_Master: Boolean(m), type, dates: new Set(), entries: 0, amount: 0 };
      l.dates.add(d); l.entries += 1; l.amount += Number(f.Allowance_Amount) || 0;
      lines.set(lk, l);
    }
    const lineList = [...lines.values()].map((l) => {
      const dates = [...l.dates].sort();
      return { ...l, dates, days: dates.length, amount: Math.round(l.amount * 100) / 100 };
    }).sort((a, b) => a.Driver_Name.localeCompare(b.Driver_Name) || a.type.localeCompare(b.type));
    const list = [...out.values()].map((x) => ({ ...x, amount: Math.round(x.amount * 100) / 100 }))
      .sort((a, b) => a.Driver_Name.localeCompare(b.Driver_Name));
    res.json({ data: { from, to, rows: list, lines: lineList, total: Math.round(list.reduce((s, x) => s + x.amount, 0) * 100) / 100 } });
  });

  return r;
}

/** GET /api/v1/signatories – any signed-in user (the names go on their printouts). */
function signatoriesHandler({ db }) {
  return async (req, res) => {
    const users = await db.repo('users').findAll();
    const active = users.filter((u) => String(u.Status || '').toLowerCase() === 'active');
    const data = {};
    for (const [k, title, re] of SIGNERS) {
      const u = active.find((x) => re.test(String(x.Notes || '')));
      // Client managers are shown as "Mr. NAME" (26 Dec 2026).
      const name = u ? String(u.Display_Name || u.Username).trim() : '';
      data[k] = { title, name: name && !/^(mr|mrs|ms|dr)\.?\s/i.test(name) ? `Mr. ${name}` : name };
    }
    res.json({ data });
  };
}

module.exports = { paymentsRoutes, signatoriesHandler };
