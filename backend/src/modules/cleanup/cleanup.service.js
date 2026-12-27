'use strict';

const { createDriverMatcher, signature } = require('../../utils/driverMatch');
const { ValidationError } = require('../../utils/errors');

/**
 * Data clean-up (27 Dec 2026): entries whose driver or vehicle is typed as a name but not linked to the master.
 *
 *   scan()   – groups the unlinked names, with a suggested master match:
 *                sure  = same name (same words / initials in any order) or same vehicle number
 *                check = a close spelling, or a bare name that fits only one master – an Admin must confirm
 *   link()   – writes the master ID (Driver_ID / Vehicle_ID) on the rows an Admin approved on screen.
 *
 * Only the ID column is filled; names, amounts and dates are never changed, so every figure stays the same.
 * Never touched: Fuel (2024–2026 fuel data stays as it is), FASTag, and rows in a locked month or in a bill that is
 * in approval / approved. Those rows are counted as "kept as is".
 */
const TABS = [
  { key: 'trips', label: 'Trips', driver: true, vehicle: true },
  { key: 'fuel', label: 'Fuel', driver: true, vehicle: true, protect: 'Fuel data 2024–2026 is kept as it is' },
  { key: 'maintenance', label: 'Maintenance', driver: true, vehicle: true },
  { key: 'food', label: 'Food allowance', driver: true, vehicle: true },
  { key: 'cleaning', label: 'Cleaning', driver: true, vehicle: true },
  { key: 'overtime', label: 'Overtime', driver: true, vehicle: true },
  { key: 'busAllocations', label: 'Bus allocation', driver: true, vehicle: true },
  { key: 'accidents', label: 'Accidents', driver: true, vehicle: true },
  { key: 'otherExpenses', label: 'Other expenses', driver: false, vehicle: true },
];

const isDeleted = (r) => ['TRUE', 'YES', '1'].includes(String(r.Is_Deleted || '').trim().toUpperCase());
const plate = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const collapse = (v) => String(v || '').replace(/\s+/g, ' ').trim();

function distance(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const keep = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = keep;
    }
  }
  return prev[b.length];
}

function createCleanupService({ db }) {
  async function masters() {
    const drivers = (await db.repo('drivers').findAll()).filter((d) => !isDeleted(d));
    const vehicles = (await db.repo('vehicles').findAll()).filter((v) => !isDeleted(v));
    return {
      drivers, vehicles,
      driverIds: new Set(drivers.map((d) => String(d.Driver_ID).trim().toUpperCase())),
      vehicleIds: new Set(vehicles.map((v) => String(v.Vehicle_ID).trim().toUpperCase())),
      byPlate: new Map(vehicles.map((v) => [plate(v.Vehicle_No), v])),
      exact: createDriverMatcher(drivers),
    };
  }

  /** A close guess for a name with no exact match: one spelling slip, or a bare name inside only one master name. */
  function guessDriver(name, m) {
    const sig = signature(name);
    if (!sig) return null;
    let best = null;
    for (const d of m.drivers) {
      const s = signature(d.Driver_Name);
      if (!s) continue;
      const dist = distance(sig, s);
      if (dist <= 2 && dist / Math.max(sig.length, s.length) <= 0.2 && (!best || dist < best.dist)) best = { d, dist };
    }
    if (best) return best.d;
    const words = sig.split(' ').filter((w) => w.length > 2);
    const fits = m.drivers.filter((d) => { const s = ` ${signature(d.Driver_Name)} `; return words.length && words.every((w) => s.includes(` ${w} `)); });
    return fits.length === 1 ? fits[0] : null;
  }

  /** Is this row's month open for changes? (Month locks and bills in approval.) Remembered per tab and date. */
  function openCheck(repo) {
    const seen = new Map();
    return async (date) => {
      const k = String(date || '').slice(0, 10);
      if (!seen.has(k)) seen.set(k, repo._assertOpen(date).then(() => true, () => false));
      return seen.get(k);
    };
  }

  async function collect() {
    const m = await masters();
    const groups = new Map(); // kind|key → group
    for (const t of TABS) {
      let rows;
      try { rows = (await db.repo(t.key).findAll()).filter((r) => !isDeleted(r)); } catch { continue; } // tab not in this sheet
      for (const r of rows) {
        if (t.driver && collapse(r.Driver_Name) && !m.driverIds.has(String(r.Driver_ID || '').trim().toUpperCase())) {
          const key = `driver|${signature(r.Driver_Name)}`;
          if (!groups.has(key)) {
            const sure = m.exact('', r.Driver_Name);
            const guess = sure ? null : guessDriver(r.Driver_Name, m);
            const s = sure || guess;
            groups.set(key, { key, kind: 'driver', name: collapse(r.Driver_Name), names: new Set(), tabs: {}, rows: 0, kept: 0,
              suggestion: s ? { id: s.Driver_ID, name: s.Driver_Name, sure: Boolean(sure) } : null });
          }
          const g = groups.get(key);
          g.names.add(collapse(r.Driver_Name)); g.rows += 1; g.tabs[t.label] = (g.tabs[t.label] || 0) + 1;
          if (t.protect) g.kept += 1;
        }
        if (t.vehicle && collapse(r.Vehicle_No) && !m.vehicleIds.has(String(r.Vehicle_ID || '').trim().toUpperCase())) {
          const key = `vehicle|${plate(r.Vehicle_No)}`;
          if (!groups.has(key)) {
            const v = m.byPlate.get(plate(r.Vehicle_No));
            groups.set(key, { key, kind: 'vehicle', name: collapse(r.Vehicle_No), names: new Set(), tabs: {}, rows: 0, kept: 0,
              suggestion: v ? { id: v.Vehicle_ID, name: v.Vehicle_No, sure: true } : null });
          }
          const g = groups.get(key);
          g.names.add(collapse(r.Vehicle_No)); g.rows += 1; g.tabs[t.label] = (g.tabs[t.label] || 0) + 1;
          if (t.protect) g.kept += 1;
        }
      }
    }
    return { m, groups };
  }

  return {
    TABS,

    async scan() {
      const { m, groups } = await collect();
      const data = [...groups.values()].map((g) => ({ ...g, names: [...g.names].slice(0, 6) }))
        .sort((a, b) => a.kind.localeCompare(b.kind) || (b.suggestion ? (b.suggestion.sure ? 2 : 1) : 0) - (a.suggestion ? (a.suggestion.sure ? 2 : 1) : 0) || b.rows - a.rows);
      const count = (f) => data.filter(f).reduce((s, g) => s + g.rows - g.kept, 0);
      return {
        data,
        summary: {
          groups: data.length,
          sure: count((g) => g.suggestion && g.suggestion.sure),
          check: count((g) => g.suggestion && !g.suggestion.sure),
          none: count((g) => !g.suggestion),
          kept: data.reduce((s, g) => s + g.kept, 0),
        },
        drivers: m.drivers.map((d) => ({ id: d.Driver_ID, name: d.Driver_Name })).sort((a, b) => a.name.localeCompare(b.name)),
        vehicles: m.vehicles.map((v) => ({ id: v.Vehicle_ID, name: v.Vehicle_No })).sort((a, b) => a.name.localeCompare(b.name)),
        protected: TABS.filter((t) => t.protect).map((t) => `${t.label}: ${t.protect}`),
      };
    },

    /** links: [{ key: 'driver|…' | 'vehicle|…', id }] – each one approved on screen by an Admin. */
    async link(body = {}, ctx = {}) {
      const links = Array.isArray(body.links) ? body.links.slice(0, 500) : [];
      if (!links.length) throw new ValidationError('Choose at least one name to link', { fields: { links: 'required' } });
      const m = await masters();
      const want = new Map();
      for (const l of links) {
        const [kind, sig] = String(l.key || '').split('|');
        const id = String(l.id || '').trim().toUpperCase();
        if (kind === 'driver' && sig && m.driverIds.has(id)) want.set(l.key, m.drivers.find((d) => String(d.Driver_ID).trim().toUpperCase() === id).Driver_ID);
        else if (kind === 'vehicle' && sig && m.vehicleIds.has(id)) want.set(l.key, m.vehicles.find((v) => String(v.Vehicle_ID).trim().toUpperCase() === id).Vehicle_ID);
        else throw new ValidationError(`"${l.key}" cannot be linked to ${l.id || 'nothing'} – pick a driver / vehicle from the master`, { fields: { links: 'unknown master ID' } });
      }
      const result = { linked: 0, kept: 0, tabs: {} };
      for (const t of TABS) {
        if (t.protect) continue;
        const repo = db.repo(t.key);
        const open = openCheck(repo);
        let skipped = 0;
        let done;
        try {
          done = await repo.bulkPatch(async (rows) => {
            const patches = new Map();
            for (const r of rows) {
              const patch = {};
              if (t.driver && collapse(r.Driver_Name) && !m.driverIds.has(String(r.Driver_ID || '').trim().toUpperCase())) {
                const id = want.get(`driver|${signature(r.Driver_Name)}`);
                if (id) patch.Driver_ID = id;
              }
              if (t.vehicle && collapse(r.Vehicle_No) && !m.vehicleIds.has(String(r.Vehicle_ID || '').trim().toUpperCase())) {
                const id = want.get(`vehicle|${plate(r.Vehicle_No)}`);
                if (id) patch.Vehicle_ID = id;
              }
              if (!Object.keys(patch).length) continue;
              if (!(await open(r[repo.def.dateColumn]))) { skipped += 1; continue; }
              patches.set(String(r[repo.def.idColumn]).trim(), patch);
            }
            return patches;
          }, { ...ctx, auditNote: { reason: 'Data clean-up: master IDs linked by an Admin' } });
        } catch (err) {
          if (/missing from the spreadsheet/i.test(err.message || '')) continue;
          throw err;
        }
        if (done.changed || skipped) result.tabs[t.label] = { linked: done.changed, kept: skipped };
        result.linked += done.changed; result.kept += skipped;
      }
      return result;
    },
  };
}

module.exports = { createCleanupService, distance };
