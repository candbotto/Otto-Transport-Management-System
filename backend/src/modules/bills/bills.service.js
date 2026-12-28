'use strict';

const { ValidationError, NotFoundError, AppError } = require('../../utils/errors');
const { collapse, toNum, anyDate } = require('../expenses/expense.common');
const { toIstIso, toIstDate } = require('../../utils/dates');
const { hasPermission, normalizeRole } = require('../../config/roles');

/**
 * Monthly bills – three-level approval (27 Dec 2026).
 *
 * One bill per data entry module per month (trips, fuel, FASTag, maintenance, food, cleaning, overtime).
 *
 *   Not sent ──Send──▶ L1 (Manager – Fleet) ──▶ L2 (Sr. Manager – Admin) ──▶ L3 (Head – Factory & WH) ──▶ Approved
 *                        └────────────── Reject (reason) at any level ──▶ Rejected ──Send again──▶ L1
 *
 * - After L2 approves, the bill moves to the Factory Head by itself.
 * - Who is level 1 / 2 / 3 is set in App_Settings (approvalLevel1User …, value = User_ID).
 * - Super Admin, C&B Admin and Admin can approve or reject at any level (override); it is recorded as such.
 * - From the moment a bill is sent until it is rejected, the entries of that module and month cannot be
 *   added, changed or deleted (db/index.js → monthLocked). An Approved bill stays locked; an Admin can reopen it.
 * - Every decision is also written to the Approvals tab (Entity = bill.<module>).
 */
const LEVELS = [1, 2, 3];
const LEVEL_TITLE = { 1: 'Manager – Fleet', 2: 'Sr. Manager – Admin', 3: 'Head – Factory & WH (final)' };
const LOCKING = new Set(['L1', 'L2', 'L3', 'Approved']);
const OVERRIDE_ROLES = new Set(['SUPER_ADMIN', 'CB_ADMIN', 'ADMIN']);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const sum = (rows, f) => Math.round(rows.reduce((s, r) => s + (toNum(f(r)) || 0), 0) * 100) / 100;
const byKey = (rows, key, amount) => {
  const m = new Map();
  for (const r of rows) {
    const k = collapse(key(r)) || '—';
    const g = m.get(k) || { name: k, entries: 0, amount: 0 };
    g.entries += 1; g.amount += toNum(amount ? amount(r) : 0) || 0;
    m.set(k, g);
  }
  return [...m.values()].map((g) => ({ ...g, amount: Math.round(g.amount * 100) / 100 })).sort((a, b) => b.amount - a.amount || b.entries - a.entries || a.name.localeCompare(b.name));
};
const daysIn = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

/** Odometer readings that go backwards for the same vehicle (date order). */
/** Same vehicle, same date and same amount entered twice. */
function duplicates(rows, key) {
  const seen = new Map(); const out = [];
  for (const r of rows) { const k = key(r); if (!k) continue; if (seen.has(k)) out.push(k); else seen.set(k, true); }
  return [...new Set(out)];
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-11-05 → 5 Nov */
const dm = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${Number(m[3])} ${MON[Number(m[2]) - 1]}` : String(iso || ''); };
const listText = (items, n = 5) => `${items.slice(0, n).join('; ')}${items.length > n ? ` … and ${items.length - n} more` : ''}`;

/**
 * Per module: how to read its month and what to check before it is sent.
 * check(rows, ctx) → [{ level: 'block' | 'warn', text }]  (block = cannot be sent yet)
 */
const MODULES = {
  // 28 Dec 2026 (owner): Trips, Fuel and FASTag are no longer sent for approval.
  maintenance: {
    label: 'Maintenance', repo: 'maintenance', date: (r) => r.Maintenance_Date, group: (r) => r.Vehicle_No,
    docs: [{ type: 'bill', label: 'Maintenance bill copy', required: true }],
    amount: (r) => (toNum(r.Total_Amount) ?? ((toNum(r.Spare_Amount) || 0) + (toNum(r.Labour_Amount) || 0) + (toNum(r.Other_Amount) || 0))),
    check(rows, { jobStatus }) {
      const out = [];
      const pending = rows.filter((r) => jobStatus(r) === 'Pending').length;
      const rejected = rows.filter((r) => jobStatus(r) === 'Rejected').length;
      if (pending) out.push({ level: 'block', text: `${pending} job card${pending === 1 ? '' : 's'} still waiting for approval (Approvals › Maintenance job cards)` });
      if (rejected) out.push({ level: 'block', text: `${rejected} job card${rejected === 1 ? ' was' : 's were'} rejected – fix or delete ${rejected === 1 ? 'it' : 'them'} first` });
      const noBill = rows.filter((r) => !collapse(r.Bill_No)).length;
      if (noBill) out.push({ level: 'warn', text: `${noBill} entr${noBill === 1 ? 'y has' : 'ies have'} no bill number` });
      return out;
    },
  },
  food: {
    label: 'Food allowance', repo: 'food', date: (r) => r.Allowance_Date, amount: (r) => r.Allowance_Amount, group: (r) => r.Driver_Name,
    docs: [{ type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'gps', label: 'Bus GPS data', required: false }],
    check(rows) {
      const dup = duplicates(rows, (r) => (collapse(r.Driver_Name) ? `${collapse(r.Driver_Name)} ${dm(anyDate(r.Allowance_Date))} ${collapse(r.Purpose_Of_Work)}` : ''));
      return dup.length ? [{ level: 'warn', text: `Same driver, date and purpose twice – ${listText(dup)}` }] : [];
    },
  },
  cleaning: {
    label: 'Cleaning', repo: 'cleaning', date: (r) => r.Cleaning_Date, amount: null, group: (r) => r.Driver_Name,
    docs: [{ type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'alcohol-report', label: 'Alcohol check report', required: true }],
    check(rows, { cleaning }) {
      const out = [];
      if (cleaning && !cleaning.workingDays) out.push({ level: 'block', text: 'Working days for this month are not set (Monthly Bills › Cleaning amount)' });
      const missing = cleaning ? cleaning.rows.filter((r) => r.In_Master === false).length : 0;
      if (missing) out.push({ level: 'warn', text: `${missing} driver name${missing === 1 ? ' is' : 's are'} not in the Driver Master – no bank account on the payment sheet` });
      return out;
    },
  },
  // Weekly duty plan (27 Dec 2026): one "bill" per week, keyed by the Monday (YYYY-MM-DD); the same three levels.
  duties: {
    label: 'Weekly duty plan', repo: 'duties', week: true, date: (r) => r.Duty_Date, amount: null, group: (r) => r.Driver_Name,
    keep: (r) => String(r.Duty || '').toUpperCase() !== 'LEAVE',
    check(rows) {
      const noBus = rows.filter((r) => !collapse(r.Vehicle_No)).length;
      return noBus ? [{ level: 'warn', text: `${noBus} dut${noBus === 1 ? 'y has' : 'ies have'} no bus` }] : [];
    },
  },
  overtime: {
    label: 'Overtime', repo: 'overtime', date: (r) => r.OT_Date, group: (r) => r.Driver_Name,
    docs: [{ type: 'entry-pass', label: 'Vehicle entry pass', required: true }, { type: 'gate-register', label: 'Gate entry register', required: true }, { type: 'gps', label: 'GPS data', required: false }],
    amount: (r) => (collapse(r.Approval_Status) === 'Approved' ? r.Calculated_OT_Amount : 0),
    check(rows) {
      const out = [];
      const pending = rows.filter((r) => !['Approved', 'Rejected'].includes(collapse(r.Approval_Status))).length;
      if (pending) out.push({ level: 'block', text: `${pending} overtime entr${pending === 1 ? 'y is' : 'ies are'} still waiting for approval (Approvals › Overtime entries)` });
      return out;
    },
  },
};
const MODULE_KEYS = Object.keys(MODULES);
const MONTHLY_KEYS = MODULE_KEYS.filter((k) => !MODULES[k].week);
const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Maintenance job card status. Entries made before job cards started (27 Dec 2026) count as approved. */
const JOB_CARDS_FROM = '2026-12-27';
function jobStatus(r) {
  const s = collapse(r.Approval_Status);
  if (['Pending', 'Approved', 'Rejected'].includes(s)) return s;
  return String(r.Created_At || '').slice(0, 10) && String(r.Created_At).slice(0, 10) < JOB_CARDS_FROM ? 'Approved' : 'Pending';
}

function stageText(stage, names) {
  if (stage === 'L1' || stage === 'L2' || stage === 'L3') {
    const n = Number(stage.slice(1));
    return `Waiting for ${names[n] || LEVEL_TITLE[n]}`;
  }
  if (stage === 'Approved') return 'Approved';
  if (stage === 'Rejected') return 'Sent back';
  return 'Not sent';
}

function createBillsService({ db, cleaning = null, clock = () => new Date(), logger, drive = null }) {
  const bills = db.repo('bills');
  const history = db.repo('approvals');
  const today = () => toIstDate(clock());

  // ---------------------------------------------------------------- bill documents (28 Dec 2026)
  const MAX_DOC_BYTES = 10 * 1024 * 1024;
  const DOC_MIME = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/i;
  const GPS_MIME = /^(text\/csv|application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)|application\/(vnd\.google-earth\.kml\+xml|gpx\+xml|xml)|text\/xml)$/i;
  let noDocsTabUntil = 0;
  async function docRows(key, month) {
    if (Date.now() < noDocsTabUntil) return [];
    try {
      return (await db.repo('billDocs').findAll()).filter((d) => !['true', 'TRUE'].includes(String(d.Is_Deleted)) && d.Module === key && d.Month === month);
    } catch (err) {
      if (/missing from the spreadsheet/i.test(err.message || '')) { noDocsTabUntil = Date.now() + 600000; return []; }
      throw err;
    }
  }
  /** Each document type of the module with the files attached and whether it is still missing. */
  async function docsOf(key, month) {
    const spec = MODULES[key].docs || [];
    if (!spec.length) return [];
    const rows = await docRows(key, month);
    return spec.map((t) => {
      const files = rows.filter((r) => r.Doc_Type === t.type).map((r) => ({
        id: r.Doc_ID, name: r.File_Name, mimeType: r.Mime_Type, sizeKb: toNum(r.Size_KB), at: r.Created_At, by: r.Created_By,
      }));
      return { ...t, files, missing: t.required && !files.length };
    });
  }

  async function approvers() {
    const [settings, users] = await Promise.all([db.repo('settings').findAll().catch(() => []), db.repo('users').findAll().catch(() => [])]);
    const byId = new Map(users.map((u) => [u.User_ID, u]));
    const out = {};
    for (const n of LEVELS) {
      const s = settings.find((x) => collapse(x.Setting_Key) === `approvalLevel${n}User`);
      const id = s ? collapse(s.Setting_Value) : '';
      const u = byId.get(id);
      out[n] = { level: n, title: LEVEL_TITLE[n], userId: id, name: u ? (u.Display_Name || u.Username) : '' };
    }
    return { levels: out, names: new Map(users.map((u) => [u.User_ID, u.Display_Name || u.Username || u.User_ID])) };
  }

  const moduleOf = (key) => {
    const m = MODULES[key];
    if (!m) throw new ValidationError('Unknown module', { fields: { module: `one of ${MODULE_KEYS.join(', ')}` } });
    return m;
  };
  const checkMonth = (month, key) => {
    if (key && MODULES[key] && MODULES[key].week) {
      if (!WEEK_RE.test(String(month || '')) || new Date(`${month}T00:00:00Z`).getUTCDay() !== 1) throw new ValidationError('week must be its Monday, like 2026-12-28', { fields: { month: 'YYYY-MM-DD (Monday)' } });
      return;
    }
    if (!MONTH_RE.test(String(month || ''))) throw new ValidationError('month must look like 2026-12', { fields: { month: 'YYYY-MM' } });
  };
  const billOf = (all, key, month) => all.find((b) => b.Module === key && b.Month === month && !['true', 'TRUE'].includes(String(b.Is_Deleted)));

  /** Figures, checks and breakdown of one module-month (from the entries as they are now). */
  async function compute(key, month) {
    const m = moduleOf(key);
    const inPeriod = m.week
      ? (r) => { const d = String(anyDate(m.date(r))); return d >= month && d <= addDaysIso(month, 6) && (!m.keep || m.keep(r)); }
      : (r) => String(anyDate(m.date(r))).startsWith(month);
    const rows = (await db.repo(m.repo).findAll().catch(() => [])).filter(inPeriod);
    let clean = null;
    if (key === 'cleaning' && cleaning) clean = await cleaning.summary(month).catch(() => null);
    const amount = key === 'cleaning' ? (clean ? clean.totals.payable : null) : m.amount ? sum(rows, m.amount) : null;
    const breakdown = key === 'cleaning' && clean
      ? clean.rows.map((r) => ({ name: r.Driver_Name, entries: r.Days_Checked, amount: r.Payable_Amount }))
      : byKey(rows, m.group, m.amount);
    const checks = rows.length ? m.check(rows, { month, jobStatus, cleaning: clean }) : [{ level: 'block', text: m.week ? 'This week\'s plan is not saved yet – press Save changes first' : 'No entries in this month' }];
    return { entries: rows.length, amount, figures: m.figures ? m.figures(rows) : {}, breakdown, checks };
  }

  function present(b, ctx, appr, liveFigures = null) {
    const role = normalizeRole(ctx.role);
    const stage = b ? collapse(b.Stage) : '';
    const names = { 1: appr.levels[1].name, 2: appr.levels[2].name, 3: appr.levels[3].name };
    const nm = (id) => appr.names.get(id) || id || '';
    const level = /^L[123]$/.test(stage) ? Number(stage.slice(1)) : null;
    const mine = level && appr.levels[level].userId && appr.levels[level].userId === ctx.userId;
    const override = OVERRIDE_ROLES.has(role);
    const showMoney = hasPermission(ctx.role, 'bills:approve') || hasPermission(ctx.role, 'reports:read');
    return {
      id: b ? b.Bill_ID : null, version: b ? Number(b.Version) || null : null, stage: stage || 'None', stageText: stageText(stage, names),
      waitingLevel: level, waitingFor: level ? (names[level] || LEVEL_TITLE[level]) : '',
      mine: Boolean(mine), canDecide: Boolean(level && (mine || override)), override: Boolean(level && !mine && override),
      canReopen: stage === 'Approved' && override,
      canSend: (!stage || stage === 'Rejected') && hasPermission(ctx.role, 'bills:create'),
      entries: b && LOCKING.has(stage) ? toNum(b.Entries) : liveFigures ? liveFigures.entries : toNum(b && b.Entries),
      amount: showMoney ? (b && LOCKING.has(stage) ? toNum(b.Amount) : liveFigures ? liveFigures.amount : toNum(b && b.Amount)) : undefined,
      submittedBy: b ? nm(b.Submitted_By) : '', submittedAt: b ? b.Submitted_At : '',
      steps: LEVELS.map((n) => ({
        level: n, title: LEVEL_TITLE[n], approver: names[n] || '',
        by: b ? nm(b[`L${n}_By`]) : '', at: b ? b[`L${n}_At`] || '' : '', comment: b ? b[`L${n}_Comment`] || '' : '',
        state: !b || !stage ? 'none' : b[`L${n}_At`] ? 'approved' : level === n ? 'waiting' : stage === 'Rejected' && Number(b.Rejected_Level) === n ? 'rejected' : 'none',
      })),
      rejected: b && b.Rejected_At ? { by: nm(b.Rejected_By), at: b.Rejected_At, level: toNum(b.Rejected_Level), reason: b.Reject_Reason } : null,
    };
  }

  async function writeHistory(b, status, comment, ctx) {
    try {
      await history.insert({
        Entity: `bill.${b.Module}`, Record_ID: `${b.Bill_ID} · ${MODULES[b.Module].label} ${MODULES[b.Module].week ? 'week of ' : ''}${b.Month}`, Requested_By: b.Submitted_By || '', Requested_At: b.Submitted_At || '',
        Status: status, Decided_By: ctx.userId || '', Decided_At: toIstIso(clock()), Comment: comment,
      }, ctx);
    } catch (err) { if (logger) logger.error('bills.history_failed', { bill: b.Bill_ID, error: err }); }
  }

  return {
    MODULES: MODULE_KEYS,
    LOCKING,
    jobStatus,

    /** Approver names per level (for screens and prints). */
    async levels() { return (await approvers()).levels; },

    /**
     * Grid of bills: months × modules. Query: from, to (YYYY-MM, default: last 6 months), view = mine | all.
     * Months with no entries and no bill are left out.
     */
    async list(query = {}, ctx = {}) {
      const appr = await approvers();
      const all = await bills.findAll();
      const now = today().slice(0, 7);
      const to = MONTH_RE.test(query.to || '') ? query.to : now;
      let from = MONTH_RE.test(query.from || '') ? query.from : null;
      if (!from) { const d = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 6, 1)); from = d.toISOString().slice(0, 7); }
      const months = [];
      for (let d = new Date(`${from}-01T00:00:00Z`); d.toISOString().slice(0, 7) <= to; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
      // Entry counts per module-month (one pass per tab).
      const counts = {};
      for (const key of MONTHLY_KEYS) {
        const m = MODULES[key];
        counts[key] = new Map();
        const rows = await db.repo(m.repo).findAll();
        for (const r of rows) {
          const ym = String(anyDate(m.date(r))).slice(0, 7);
          if (!months.includes(ym)) continue;
          const c = counts[key].get(ym) || { entries: 0, amount: 0 };
          c.entries += 1; c.amount += m.amount ? toNum(m.amount(r)) || 0 : 0;
          counts[key].set(ym, c);
        }
      }
      const out = [];
      for (const month of [...months].reverse()) {
        // Weekly duty plans sent in this month (by their Monday), newest first.
        for (const b of all.filter((x) => MODULES[x.Module] && MODULES[x.Module].week && String(x.Month).startsWith(month) && !['true', 'TRUE'].includes(String(x.Is_Deleted)))
          .sort((x, y) => String(y.Month).localeCompare(String(x.Month)))) {
          const p = { module: b.Module, label: MODULES[b.Module].label, month: b.Month, week: true, current: false, ...present(b, ctx, appr, null) };
          if (query.view === 'mine' && !p.canDecide) continue;
          out.push(p);
        }
        for (const key of MONTHLY_KEYS) {
          const b = billOf(all, key, month);
          const c = counts[key].get(month);
          if (!b && !c) continue;
          const live = c ? { entries: c.entries, amount: key === 'cleaning' ? null : MODULES[key].amount ? Math.round(c.amount * 100) / 100 : null } : { entries: 0, amount: null };
          const p = { module: key, label: MODULES[key].label, month, current: month === now, ...present(b, ctx, appr, live) };
          if (query.view === 'mine' && !p.canDecide) continue;
          out.push(p);
        }
      }
      const waiting = out.filter((x) => x.canDecide).length;
      return { from, to, levels: appr.levels, data: out, waitingForMe: out.filter((x) => x.mine).length, canDecideCount: waiting };
    },

    /**
     * The bell (27 Dec 2026): what happened to bills and duty plans in the last 45 days that this user should see.
     *   - waiting for me (my level, or any level for admins who can override)
     *   - sent back / fully approved – to the person who sent it, and to admins
     * Each item has a stable id (bill + stage + time), so the screen can keep read / unread per item.
     */
    async notifications(ctx = {}) {
      const appr = await approvers();
      const role = normalizeRole(ctx.role);
      const admin = OVERRIDE_ROLES.has(role);
      const nm = (id) => appr.names.get(id) || id || '';
      const since = addDaysIso(today(), -45);
      const out = [];
      for (const b of await bills.findAll()) {
        if (['true', 'TRUE'].includes(String(b.Is_Deleted)) || !MODULES[b.Module]) continue;
        const m = MODULES[b.Module];
        const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const mo = (iso) => MON[Number(String(iso).slice(5, 7)) - 1] || '';
        const what = m.week ? `${m.label} – week of ${Number(String(b.Month).slice(8, 10))} ${mo(b.Month)}` : `${m.label} ${mo(b.Month)} ${String(b.Month).slice(0, 4)}`;
        const link = `bills/status?module=${b.Module}&month=${b.Month}`;
        const stage = collapse(b.Stage);
        const p = present(b, ctx, appr, null);
        const mineSent = b.Submitted_By && b.Submitted_By === ctx.userId;
        if (p.canDecide) {
          const lvl = p.waitingLevel;
          const at = (lvl > 1 && b[`L${lvl - 1}_At`]) || b.Submitted_At || '';
          out.push({ id: `${b.Bill_ID}:${stage}:${at}`, kind: 'waiting', at, title: `${what} is waiting for ${p.mine ? 'your approval' : p.waitingFor}`,
            text: lvl > 1 ? `Approved by ${nm(b[`L${lvl - 1}_By`])}` : `Sent by ${nm(b.Submitted_By)}`, link });
        } else if (stage === 'Rejected' && (mineSent || admin) && String(b.Rejected_At || '').slice(0, 10) >= since) {
          out.push({ id: `${b.Bill_ID}:Rejected:${b.Rejected_At}`, kind: 'rejected', at: b.Rejected_At, title: `${what} was sent back`,
            text: `${nm(b.Rejected_By)}${b.Reject_Reason ? `: ${b.Reject_Reason}` : ''}`, link });
        } else if (stage === 'Approved' && (mineSent || admin) && String(b.L3_At || '').slice(0, 10) >= since) {
          out.push({ id: `${b.Bill_ID}:Approved:${b.L3_At}`, kind: 'approved', at: b.L3_At, title: `${what} is fully approved`,
            text: `Final approval by ${nm(b.L3_By)} – entries are locked`, link });
        }
      }
      out.sort((x, y) => String(y.at).localeCompare(String(x.at)));
      return { data: out.slice(0, 50) };
    },

    /** One bill with its figures, checks and breakdown. */
    async get(key, month, ctx = {}) {
      moduleOf(key); checkMonth(month, key);
      const appr = await approvers();
      const b = billOf(await bills.findAll(), key, month);
      const live = await compute(key, month);
      const p = present(b, ctx, appr, live);
      const showMoney = p.amount !== undefined;
      return {
        module: key, label: MODULES[key].label, month, week: Boolean(MODULES[key].week), ...p,
        figures: live.figures, checks: live.checks, blocked: live.checks.some((c) => c.level === 'block'),
        breakdown: live.breakdown.map((g) => ({ name: g.name, entries: g.entries, ...(showMoney && (MODULES[key].amount || key === 'cleaning') ? { amount: g.amount } : {}) })),
        changedSinceSent: Boolean(b && LOCKING.has(p.stage) && (toNum(b.Entries) !== live.entries || (showMoney && live.amount !== null && Math.abs((toNum(b.Amount) || 0) - live.amount) > 0.5))),
        docs: await docsOf(key, month),
        canAttach: hasPermission(ctx.role, 'bills:create') && (!p.stage || p.stage === 'None' || p.stage === 'Rejected' || OVERRIDE_ROLES.has(normalizeRole(ctx.role))),
        canRemoveDocs: OVERRIDE_ROLES.has(normalizeRole(ctx.role)),
      };
    },

    /** body = { type, fileName, mimeType, data (base64) } – attach one file to a bill (before it is sent, or by an Admin). */
    async attach(key, month, body = {}, ctx = {}) {
      moduleOf(key); checkMonth(month, key);
      if (!hasPermission(ctx.role, 'bills:create')) throw new ValidationError('Your role cannot attach documents');
      const t = (MODULES[key].docs || []).find((d) => d.type === body.type);
      if (!t) throw new ValidationError(`${MODULES[key].label} bills take: ${(MODULES[key].docs || []).map((d) => d.label).join(', ') || 'no documents'}`, { fields: { type: 'unknown document type' } });
      const b = billOf(await bills.findAll(), key, month);
      const stage = b ? collapse(b.Stage) : '';
      if (stage && stage !== 'Rejected' && !OVERRIDE_ROLES.has(normalizeRole(ctx.role))) throw new ValidationError('This bill is already sent – documents can be added only before sending or after it is sent back');
      const mime = String(body.mimeType || '').toLowerCase();
      if (!(DOC_MIME.test(mime) || (t.type === 'gps' && GPS_MIME.test(mime)))) throw new ValidationError(`Attach a photo or PDF${t.type === 'gps' ? ', or a GPS file (CSV, Excel, KML, GPX)' : ''}`, { fields: { file: 'type not allowed' } });
      const data = String(body.data || '').replace(/^data:[^,]*,/, '');
      if (!data) throw new ValidationError('Choose a file', { fields: { file: 'required' } });
      const bin = atob(data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      if (bytes.length > MAX_DOC_BYTES) throw new ValidationError('The file is larger than 10 MB – take the photo again at a lower size or save the PDF smaller', { fields: { file: 'too large' } });
      if (!drive || !drive.enabled) throw new AppError('Google Drive for documents is not set up yet', { status: 424, code: 'NOT_SET_UP' });
      const ext = (String(body.fileName || '').match(/\.[a-z0-9]{2,5}$/i) || [''])[0];
      const name = `${MODULES[key].label} ${month} – ${t.label} – ${toIstIso(clock()).slice(0, 16).replace('T', ' ').replace(':', '')}${ext}`.replace(/[\\/:*?"<>|]+/g, ' ');
      const file = await drive.upload({ path: [month, MODULES[key].label], name, mimeType: mime, bytes });
      const row = await db.repo('billDocs').insert({
        Module: key, Month: month, Doc_Type: t.type, File_Name: collapse(body.fileName || name).slice(0, 150) || name,
        Drive_File_ID: file.id, Mime_Type: mime, Size_KB: Math.max(1, Math.round(bytes.length / 1024)), Notes: '',
      }, ctx);
      return { id: row.Doc_ID, docs: await docsOf(key, month) };
    },

    /** The file of one document (for viewing / downloading by anyone who can see bills). */
    async docFile(id) {
      const row = (await db.repo('billDocs').findAll()).find((d) => d.Doc_ID === id && !['true', 'TRUE'].includes(String(d.Is_Deleted)));
      if (!row) throw new NotFoundError('Document not found');
      if (!drive || !drive.enabled) throw new AppError('Google Drive for documents is not set up yet', { status: 424, code: 'NOT_SET_UP' });
      const f = await drive.download(row.Drive_File_ID);
      return { bytes: f.bytes, mimeType: row.Mime_Type || f.mimeType, name: row.File_Name };
    },

    /** Admins only: take a wrong document off the bill (the file stays in Drive). */
    async removeDoc(id, ctx = {}) {
      if (!OVERRIDE_ROLES.has(normalizeRole(ctx.role))) throw new ValidationError('Only an Admin can remove a document');
      const repo = db.repo('billDocs');
      const row = (await repo.findAll()).find((d) => d.Doc_ID === id);
      if (!row) throw new NotFoundError('Document not found');
      await repo.softDelete(id, { ...ctx, expectedVersion: Number(row.Version) });
      return { docs: await docsOf(row.Module, row.Month) };
    },

    /** Send (or send again after it was sent back): goes to level 1. */
    async send({ module: key, month, comment } = {}, ctx = {}) {
      moduleOf(key); checkMonth(month, key);
      if (!hasPermission(ctx.role, 'bills:create')) throw new ValidationError('Your role cannot send bills');
      if (!MODULES[key].week && month > today().slice(0, 7)) throw new ValidationError('That month has not started yet');
      const live = await compute(key, month);
      const block = live.checks.filter((c) => c.level === 'block');
      if (block.length) throw new ValidationError(`Cannot send yet: ${block.map((c) => c.text).join(' · ')}`);
      const missingDocs = (await docsOf(key, month)).filter((d) => d.missing);
      if (missingDocs.length) throw new ValidationError(`Attach first: ${missingDocs.map((d) => d.label).join(', ')}`, { fields: { docs: 'required documents missing' } });
      const now = toIstIso(clock());
      const fresh = {
        Stage: 'L1', Entries: live.entries, Amount: live.amount ?? '', Submitted_By: ctx.userId || '', Submitted_At: now,
        L1_By: '', L1_At: '', L1_Comment: '', L2_By: '', L2_At: '', L2_Comment: '', L3_By: '', L3_At: '', L3_Comment: '',
        Notes: collapse(comment).slice(0, 300),
      };
      const existing = billOf(await bills.findAll(), key, month);
      let saved;
      if (!existing) saved = await bills.insert({ Module: key, Month: month, ...fresh }, ctx);
      else {
        if (existing.Stage !== 'Rejected') throw new ValidationError(`This bill is already ${stageText(existing.Stage, {}).toLowerCase()}`);
        saved = await bills.update(existing.Bill_ID, fresh, { ...ctx, expectedVersion: Number(existing.Version) });
      }
      await writeHistory(saved, existing ? 'Sent again' : 'Sent', fresh.Notes, ctx);
      return this.get(key, month, ctx);
    },

    /** body = { module, month, version, action: approve | reject | reopen, comment }. */
    async decide({ module: key, month, version, action, comment } = {}, ctx = {}) {
      moduleOf(key); checkMonth(month, key);
      const appr = await approvers();
      const b = billOf(await bills.findAll(), key, month);
      if (!b) throw new NotFoundError('This bill has not been sent yet');
      if (Number(b.Version) !== Number(version)) throw new ValidationError('The bill changed after you opened it – reload');
      const role = normalizeRole(ctx.role);
      const override = OVERRIDE_ROLES.has(role);
      const text = collapse(comment).slice(0, 500);
      const now = toIstIso(clock());
      const stage = collapse(b.Stage);
      if (action === 'reopen') {
        if (stage !== 'Approved' || !override) throw new ValidationError('Only an Admin can reopen an approved bill');
        if (!text) throw new ValidationError('Please give a reason for reopening', { fields: { comment: 'is required' } });
        const saved = await bills.update(b.Bill_ID, { Stage: 'Rejected', Rejected_By: ctx.userId || '', Rejected_At: now, Rejected_Level: '', Reject_Reason: `Reopened: ${text}` }, { ...ctx, expectedVersion: Number(b.Version) });
        await writeHistory(saved, 'Reopened', text, ctx);
        return this.get(key, month, ctx);
      }
      if (!/^L[123]$/.test(stage)) throw new ValidationError(`This bill is ${stageText(stage, {}).toLowerCase()} – nothing to decide`);
      const level = Number(stage.slice(1));
      const mine = appr.levels[level].userId && appr.levels[level].userId === ctx.userId;
      if (!mine && !override) {
        throw new ValidationError(`This bill is waiting for ${appr.levels[level].name || LEVEL_TITLE[level]} (level ${level})`);
      }
      const note = !mine ? `${text ? `${text} ` : ''}(override by ${appr.names.get(ctx.userId) || 'Admin'} for level ${level})`.trim() : text;
      let patch;
      if (action === 'approve') {
        const live = await compute(key, month);
        if (live.checks.some((c) => c.level === 'block')) throw new ValidationError(`Cannot approve: ${live.checks.filter((c) => c.level === 'block').map((c) => c.text).join(' · ')}`);
        patch = { [`L${level}_By`]: ctx.userId || '', [`L${level}_At`]: now, [`L${level}_Comment`]: note, Stage: level === 3 ? 'Approved' : `L${level + 1}` };
      } else if (action === 'reject') {
        if (!text) throw new ValidationError('Please give a reason for sending it back', { fields: { comment: 'is required' } });
        patch = { Stage: 'Rejected', Rejected_By: ctx.userId || '', Rejected_At: now, Rejected_Level: level, Reject_Reason: note };
      } else throw new ValidationError('action must be approve, reject or reopen');
      const saved = await bills.update(b.Bill_ID, patch, { ...ctx, expectedVersion: Number(b.Version) });
      await writeHistory(saved, action === 'approve' ? `Approved (level ${level})` : `Sent back (level ${level})`, note, ctx);
      return this.get(key, month, ctx);
    },

    /** Approvals of the bills of one month (for the printed payment sheets). */
    async signoff(key, month) {
      moduleOf(key); checkMonth(month, key);
      const appr = await approvers();
      const b = billOf(await bills.findAll(), key, month);
      if (!b) return null;
      const nm = (id) => appr.names.get(id) || id || '';
      return {
        stage: b.Stage, stageText: stageText(b.Stage, { 1: appr.levels[1].name, 2: appr.levels[2].name, 3: appr.levels[3].name }),
        preparedBy: nm(b.Submitted_By), preparedAt: b.Submitted_At,
        steps: LEVELS.map((n) => ({ level: n, title: LEVEL_TITLE[n], name: nm(b[`L${n}_By`]) || appr.levels[n].name, at: b[`L${n}_At`] || '' })),
      };
    },
  };
}

module.exports = { createBillsService, MODULES, MODULE_KEYS, LOCKING, LEVEL_TITLE, jobStatus, JOB_CARDS_FROM };
