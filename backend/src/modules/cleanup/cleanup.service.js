'use strict';

const { createDriverMatcher, signature } = require('../../utils/driverMatch');
const { kmOverlapPairs } = require('../trips/trips.rules');
const { ValidationError } = require('../../utils/errors');

/**
 * Data clean-up (27 Dec 2026, extended 28 Dec 2026): map entries to the Driver, Vehicle, Route and Vendor masters.
 *
 *   scan()      – groups the driver / vehicle names that are not linked to a master, with a suggestion:
 *                   sure   = same name (same words / initials in any order) or same vehicle number
 *                   likely = a short form that fits only one master name (ARUL → ARUL K, PELIX → PELIXPRABHU P)
 *                   check  = a close spelling (ILLAYARAJA → ILAYARAJA S) – the Admin must confirm
 *                   none   = not in the master (a driver who left) – can be added to the master as Inactive
 *                 and the gaps the masters can fill (seating capacity, vehicle / route / vendor IDs, employee no,
 *                 master spelling of names already linked, cleaning vehicle from that day's trip).
 *   link()      – writes the master ID (and, by default, the master spelling of the name) on the approved names.
 *   addDriver() – adds a left driver to the Driver Master as Inactive (hidden from new-entry lists).
 *   fill()      – applies one kind of gap fill.
 *
 * Amounts, litres, KM and dates are never changed. Fuel (2024–2026) is touched only when the Admin ticks
 * "Include Fuel", and then only its names and IDs. FASTag and rows in a locked month, or in a bill that is in approval
 * or approved, are never changed ("kept as is").
 */
const TABS = [
  { key: 'trips', label: 'Trips', driver: true, vehicle: true },
  { key: 'fuel', label: 'Fuel', driver: true, vehicle: true, fuel: true },
  { key: 'maintenance', label: 'Maintenance', driver: true, vehicle: true },
  { key: 'food', label: 'Food allowance', driver: true, vehicle: true },
  { key: 'cleaning', label: 'Cleaning', driver: true, vehicle: true },
  { key: 'overtime', label: 'Overtime', driver: true, vehicle: true },
  { key: 'busAllocations', label: 'Bus allocation', driver: true, vehicle: true },
  { key: 'accidents', label: 'Accidents', driver: true, vehicle: true },
  { key: 'otherExpenses', label: 'Other expenses', driver: false, vehicle: true },
];
const FUEL_NOTE = 'Fuel 2024–2026: changed only with "Include Fuel" ticked, and then only names and IDs';

const isDeleted = (r) => ['TRUE', 'YES', '1'].includes(String(r.Is_Deleted || '').trim().toUpperCase());
const plate = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const collapse = (v) => String(v || '').replace(/\s+/g, ' ').trim();
const up = (v) => String(v || '').toUpperCase().replace(/[._,\-/()&]+/g, ' ').replace(/\s+/g, ' ').trim();
const anyDate = (v) => {
  const s = collapse(v);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
};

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

/** Words of a name without initials (ARUL.K → ARUL). */
const mainWords = (n) => up(n).split(' ').filter((w) => w.length > 1);
/** Sound-alike spelling for Tamil names in English letters: PH→P, TH→T, DH→D, SH→S, CH/J→C, double letters once, Y/EE→I. */
const sound = (w) => w.replace(/PH/g, 'P').replace(/TH/g, 'T').replace(/DH/g, 'D').replace(/SH/g, 'S').replace(/CH|J/g, 'C')
  .replace(/EE/g, 'I').replace(/Y/g, 'I').replace(/(.)\1+/g, '$1').replace(/H/g, '');

function createCleanupService({ db }) {
  async function masters() {
    const all = (k) => db.repo(k).findAll().then((r) => r.filter((x) => !isDeleted(x))).catch(() => []);
    const [drivers, vehicles, routes, vendors] = await Promise.all([all('drivers'), all('vehicles'), all('routes'), all('vendors')]);
    return {
      drivers, vehicles, routes, vendors,
      driverById: new Map(drivers.map((d) => [String(d.Driver_ID).trim().toUpperCase(), d])),
      vehicleById: new Map(vehicles.map((v) => [String(v.Vehicle_ID).trim().toUpperCase(), v])),
      byPlate: new Map(vehicles.map((v) => [plate(v.Vehicle_No), v])),
      routeById: new Map(routes.map((r) => [String(r.Route_ID).trim().toUpperCase(), r])),
      routeByName: new Map(routes.map((r) => [up(r.Route_Name), r])),
      vendorById: new Map(vendors.map((v) => [String(v.Vendor_ID).trim().toUpperCase(), v])),
      vendorByName: new Map(vendors.map((v) => [up(v.Vendor_Name), v])),
      exact: createDriverMatcher(drivers),
    };
  }
  const linked = (map, id) => Boolean(id) && map.has(String(id).trim().toUpperCase());

  /** A suggestion for a typed driver name: { d, how: 'sure' | 'likely' | 'check' } or null. */
  function suggestDriver(name, m) {
    const sure = m.exact('', name);
    if (sure) return { d: sure, how: 'sure' };
    const words = mainWords(name);
    if (!words.length) return null;
    const one = (list) => (list.length === 1 ? list[0] : null);
    // likely: same main words, or every main word inside one master name, or a word that starts one master word
    const same = one(m.drivers.filter((d) => mainWords(d.Driver_Name).join(' ') === words.join(' ')));
    if (same) return { d: same, how: 'likely' };
    const inside = one(m.drivers.filter((d) => { const t = mainWords(d.Driver_Name); return words.every((w) => t.includes(w)); }));
    if (inside) return { d: inside, how: 'likely' };
    const sw = words.map(sound);
    const prefix = one(m.drivers.filter((d) => { const t = mainWords(d.Driver_Name).map(sound); return sw.every((w) => w.length >= 4 && t.some((x) => x.startsWith(w))); }));
    if (prefix) return { d: prefix, how: 'likely' };
    // check: a close spelling (sound-alike), only when one master is clearly closest
    const key = sw.join(' ');
    let best = null; let tie = false;
    for (const d of m.drivers) {
      const t = mainWords(d.Driver_Name).map(sound).join(' ');
      if (!t) continue;
      const dist = distance(key, t);
      if (dist <= 2 && dist / Math.max(key.length, t.length) <= 0.25) {
        if (!best || dist < best.dist) { best = { d, dist }; tie = false; } else if (dist === best.dist) tie = true;
      }
    }
    return best && !tie ? { d: best.d, how: 'check' } : null;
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
  async function rowsOf(t) {
    try { return (await db.repo(t.key).findAll()).filter((r) => !isDeleted(r)); } catch { return null; } // tab not in this sheet
  }

  async function collect({ includeFuel = false } = {}) {
    const m = await masters();
    const groups = new Map(); // kind|key → group
    for (const t of TABS) {
      const rows = await rowsOf(t);
      if (!rows) continue;
      const kept = t.fuel && !includeFuel;
      for (const r of rows) {
        if (t.driver && collapse(r.Driver_Name) && !linked(m.driverById, r.Driver_ID)) {
          const key = `driver|${signature(r.Driver_Name)}`;
          if (!groups.has(key)) {
            const s = suggestDriver(r.Driver_Name, m);
            groups.set(key, { key, kind: 'driver', name: collapse(r.Driver_Name), names: new Map(), tabs: {}, rows: 0, kept: 0, first: '', last: '',
              suggestion: s ? { id: s.d.Driver_ID, name: s.d.Driver_Name, how: s.how, sure: s.how === 'sure' } : null });
          }
          const g = groups.get(key);
          const d = anyDate(r[db.repo(t.key).def.dateColumn]);
          g.names.set(collapse(r.Driver_Name), (g.names.get(collapse(r.Driver_Name)) || 0) + 1); g.rows += 1; g.tabs[t.label] = (g.tabs[t.label] || 0) + 1;
          if (d && (!g.first || d < g.first)) g.first = d;
          if (d > g.last) g.last = d;
          if (kept) g.kept += 1;
        }
        const vNo = collapse(r.Vehicle_No || r.Vehicle_No_Snapshot);
        if (t.vehicle && vNo && !linked(m.vehicleById, r.Vehicle_ID)) {
          const key = `vehicle|${plate(vNo)}`;
          if (!groups.has(key)) {
            const v = m.byPlate.get(plate(vNo));
            groups.set(key, { key, kind: 'vehicle', name: vNo, names: new Map(), tabs: {}, rows: 0, kept: 0, first: '', last: '',
              suggestion: v ? { id: v.Vehicle_ID, name: v.Vehicle_No, how: 'sure', sure: true } : null });
          }
          const g = groups.get(key);
          g.names.set(vNo, (g.names.get(vNo) || 0) + 1); g.rows += 1; g.tabs[t.label] = (g.tabs[t.label] || 0) + 1;
          if (kept) g.kept += 1;
        }
      }
    }
    return { m, groups };
  }

  // ---------------------------------------------------------------- gap fills from the masters
  /**
   * Each kind: { key, label, tab, column, plan(rows, m, extra) → Map(id → patch) }. Only empty cells are filled,
   * except "names" (master spelling of a driver whose Driver_ID is already set).
   */
  const FILLS = [
    { key: 'trip-capacity', tab: 'trips', label: 'Trips – seating capacity from the vehicle', patch: (r, m) => {
      if (collapse(r.Seating_Capacity)) return null;
      const v = m.vehicleById.get(String(r.Vehicle_ID || '').trim().toUpperCase()) || m.byPlate.get(plate(r.Vehicle_No));
      return v && collapse(v.Capacity) ? { Seating_Capacity: Number(v.Capacity) || collapse(v.Capacity) } : null;
    } },
    { key: 'driver-names', tab: '*driver', label: 'Driver names – master spelling where the Driver ID is already set', patch: (r, m) => {
      const d = m.driverById.get(String(r.Driver_ID || '').trim().toUpperCase());
      return d && up(r.Driver_Name) !== up(d.Driver_Name) ? { Driver_Name: d.Driver_Name } : null;
    } },
    { key: 'vehicle-no', tab: '*vehicle', label: 'Vehicle number from the Vehicle ID (where empty)', patch: (r, m) => {
      if (!('Vehicle_No' in r) || collapse(r.Vehicle_No)) return null;
      const v = m.vehicleById.get(String(r.Vehicle_ID || '').trim().toUpperCase());
      return v ? { Vehicle_No: v.Vehicle_No } : null;
    } },
    { key: 'route-ids', tab: '*route', label: 'Route ID from the route name / route name from the Route ID', patch: (r, m) => {
      if (!('Route_ID' in r)) return null;
      if (!collapse(r.Route_ID) && collapse(r.Route_Name)) { const x = m.routeByName.get(up(r.Route_Name)); return x ? { Route_ID: x.Route_ID } : null; }
      if ('Route_Name' in r && !collapse(r.Route_Name) && collapse(r.Route_ID)) { const x = m.routeById.get(String(r.Route_ID).trim().toUpperCase()); return x ? { Route_Name: x.Route_Name } : null; }
      return null;
    } },
    { key: 'vendor-ids', tab: 'maintenance', label: 'Maintenance – vendor ID / name from the Vendor master', patch: (r, m) => {
      if (!collapse(r.Vendor_ID) && collapse(r.Vendor_Name)) { const x = m.vendorByName.get(up(r.Vendor_Name)); return x ? { Vendor_ID: x.Vendor_ID } : null; }
      if (!collapse(r.Vendor_Name) && collapse(r.Vendor_ID)) { const x = m.vendorById.get(String(r.Vendor_ID).trim().toUpperCase()); return x ? { Vendor_Name: x.Vendor_Name } : null; }
      return null;
    } },
    { key: 'food-empno', tab: 'food', label: 'Food allowance – employee no from the Driver master', patch: (r, m) => {
      if (collapse(r.Employee_No)) return null;
      const d = m.driverById.get(String(r.Driver_ID || '').trim().toUpperCase());
      return d && collapse(d.Employee_ID) ? { Employee_No: collapse(d.Employee_ID) } : null;
    } },
    { key: 'cleaning-vehicle', tab: 'cleaning', label: 'Cleaning – vehicle and route from the same driver\'s trip that day', patch: (r, m, x) => {
      if (collapse(r.Vehicle_ID) && collapse(r.Vehicle_No)) return null;
      const t = x.tripOf(r.Driver_ID, r.Driver_Name, anyDate(r.Cleaning_Date));
      if (!t) return null;
      const out = {};
      if (!collapse(r.Vehicle_ID) && t.Vehicle_ID) out.Vehicle_ID = t.Vehicle_ID;
      if (!collapse(r.Vehicle_No) && t.Vehicle_No) out.Vehicle_No = t.Vehicle_No;
      if (!collapse(r.Route_ID) && t.Route_ID) out.Route_ID = t.Route_ID;
      if ('Route_Name' in r && !collapse(r.Route_Name) && t.Route_Name) out.Route_Name = t.Route_Name;
      return Object.keys(out).length ? out : null;
    } },
    // 28 Dec 2026 (owner): fuel entries with no driver at all – the driver of that vehicle's trip that day (names & IDs).
    { key: 'fuel-driver', tab: 'fuel', fuelAllowed: true, label: 'Fuel – driver from that vehicle\'s trip that day (only entries with no driver; names & IDs)', patch: (r, m, x) => {
      if (collapse(r.Driver_Name) || collapse(r.Driver_ID)) return null;
      const d = x.driverOfVehicle(r.Vehicle_ID, r.Vehicle_No, anyDate(r.Transaction_Date));
      return d ? { Driver_ID: d.Driver_ID, Driver_Name: d.Driver_Name } : null;
    } },
    // 28 Dec 2026 (owner): old trips with a two-digit year (6/8/22) → 06-08-2022, so reports and the archive read them.
    { key: 'trip-dates', tab: 'trips', dateFix: true, label: 'Trips – old dates with a two-digit year (6/8/22 → 06-08-2022)', patch: (r) => {
      const mm = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(collapse(r.Trip_Date));
      if (!mm) return null;
      const [d, mo, y] = [Number(mm[1]), Number(mm[2]), 2000 + Number(mm[3])];
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
      return { Trip_Date: `${String(d).padStart(2, '0')}-${String(mo).padStart(2, '0')}-${y}` };
    } },
  ];
  const fillTabs = (f) => (f.tab === '*driver' ? TABS.filter((t) => t.driver) : f.tab === '*vehicle' || f.tab === '*route' ? TABS : TABS.filter((t) => t.key === f.tab));

  let masterOf = null; // Driver_ID → driver row, set before each fill / scan
  async function fillExtra() {
    const trips = (await rowsOf(TABS[0])) || [];
    const byId = new Map(); const byName = new Map();
    for (const t of trips) {
      const d = anyDate(t.Trip_Date);
      if (collapse(t.Driver_ID)) byId.set(`${String(t.Driver_ID).trim().toUpperCase()}|${d}`, t);
      if (collapse(t.Driver_Name)) byName.set(`${signature(t.Driver_Name)}|${d}`, t);
    }
    // vehicle + date → the one driver of that vehicle's trips that day (null when none or more than one)
    const byVehicle = new Map();
    for (const t of trips) {
      const d = anyDate(t.Trip_Date);
      const did = String(t.Driver_ID || '').trim().toUpperCase();
      if (!d || !did) continue;
      for (const k of [String(t.Vehicle_ID || '').trim().toUpperCase(), plate(t.Vehicle_No)].filter(Boolean)) {
        const key = `${k}|${d}`;
        if (!byVehicle.has(key)) byVehicle.set(key, new Set());
        byVehicle.get(key).add(did);
      }
    }
    return {
      tripOf: (id, name, d) => (id && byId.get(`${String(id).trim().toUpperCase()}|${d}`)) || (name && byName.get(`${signature(name)}|${d}`)) || null,
      driverOfVehicle: (vid, vno, d, m) => {
        const set = byVehicle.get(`${String(vid || '').trim().toUpperCase()}|${d}`) || byVehicle.get(`${plate(vno)}|${d}`);
        if (!set || set.size !== 1) return null;
        return masterOf ? masterOf.get([...set][0]) || null : null;
      },
    };
  }

  /**
   * Fuel entries with no driver (28 Dec 2026, owner): grouped by vehicle and month, with the driver who has most of
   * that vehicle's named fuel entries in the same month as a Likely suggestion. Nothing is ticked for the Admin.
   */
  async function fuelGroups(m) {
    const rows = (await rowsOf(TABS.find((t) => t.key === 'fuel'))) || [];
    const vkey = (r) => (collapse(r.Vehicle_ID) ? String(r.Vehicle_ID).trim().toUpperCase() : `NO:${plate(r.Vehicle_No)}`);
    const named = new Map(); // vehicle|month → Map(driverId → count)
    const empty = new Map(); // vehicle|month → group
    for (const r of rows) {
      const month = anyDate(r.Transaction_Date).slice(0, 7);
      if (!month || (!collapse(r.Vehicle_ID) && !collapse(r.Vehicle_No))) continue;
      const k = `${vkey(r)}|${month}`;
      const did = String(r.Driver_ID || '').trim().toUpperCase();
      if (did && m.driverById.has(did)) {
        if (!named.has(k)) named.set(k, new Map());
        named.get(k).set(did, (named.get(k).get(did) || 0) + 1);
      } else if (!collapse(r.Driver_Name) && !did) {
        if (!empty.has(k)) empty.set(k, { key: `fuel|${k}`, vehicle: collapse(r.Vehicle_No) || r.Vehicle_ID, vehicleType: collapse(r.Vehicle_Type), month, rows: 0 });
        empty.get(k).rows += 1;
      }
    }
    // Fallback: the vehicle's most frequent driver in any tab and any month (by vehicle number).
    const anyTab = new Map(); // plate → Map(driverId → count)
    for (const t of TABS.filter((x) => x.driver)) {
      for (const r of (await rowsOf(t)) || []) {
        const did = String(r.Driver_ID || '').trim().toUpperCase();
        const p = plate(r.Vehicle_No) || plate((m.vehicleById.get(String(r.Vehicle_ID || '').trim().toUpperCase()) || {}).Vehicle_No);
        if (!did || !p || !m.driverById.has(did)) continue;
        if (!anyTab.has(p)) anyTab.set(p, new Map());
        anyTab.get(p).set(did, (anyTab.get(p).get(did) || 0) + 1);
      }
    }
    const top = (counts) => { let best = null; let total = 0; for (const [id, n] of counts || []) { total += n; if (!best || n > best.n) best = { id, n }; } return best ? { ...best, total } : null; };
    return [...empty.entries()].map(([k, g]) => {
      let b = top(named.get(k)); let where = 'that month';
      if (!b) {
        const v = m.vehicleById.get(k.split('|')[0]);
        b = top(anyTab.get(plate(v ? v.Vehicle_No : g.vehicle)));
        where = 'all tabs, all months';
      }
      const d = b ? m.driverById.get(b.id) : null;
      return { ...g, suggestion: d ? { id: d.Driver_ID, name: d.Driver_Name, how: 'likely', share: `${b.n} of ${b.total} named entries, ${where}` } : null };
    }).sort((a, b) => a.month.localeCompare(b.month) || String(a.vehicle).localeCompare(String(b.vehicle)));
  }

  return {
    TABS,

    /** body = { items: [{ key: 'fuel|<vehicle>|<month>', id }] } – fills the driver on fuel entries that have none. */
    async fuelDrivers(body = {}, ctx = {}) {
      const items = Array.isArray(body.items) ? body.items.slice(0, 1000) : [];
      if (!items.length) throw new ValidationError('Tick at least one line', { fields: { items: 'required' } });
      const m = await masters();
      const want = new Map();
      for (const it of items) {
        const d = m.driverById.get(String(it.id || '').trim().toUpperCase());
        if (!d || !/^fuel\|/.test(String(it.key || ''))) throw new ValidationError(`"${it.key}" – pick a driver from the master`, { fields: { items: 'unknown driver' } });
        want.set(String(it.key).slice(5), d);
      }
      const t = TABS.find((x) => x.key === 'fuel');
      const r = await this._patchTab(t, ctx, (row) => {
        if (collapse(row.Driver_Name) || collapse(row.Driver_ID)) return null;
        const month = anyDate(row.Transaction_Date).slice(0, 7);
        const v = collapse(row.Vehicle_ID) ? String(row.Vehicle_ID).trim().toUpperCase() : `NO:${plate(row.Vehicle_No)}`;
        const d = want.get(`${v}|${month}`);
        return d ? { Driver_ID: d.Driver_ID, Driver_Name: d.Driver_Name } : null;
      }, 'Data clean-up: fuel driver from the vehicle\'s usual driver that month (approved by an Admin)');
      return r || { linked: 0, kept: 0 };
    },

    async scan(query = {}) {
      const includeFuel = ['1', 'true', 'yes'].includes(String(query.fuel || '').toLowerCase());
      const { m, groups } = await collect({ includeFuel });
      const rank = (g) => (!g.suggestion ? 0 : { sure: 4, likely: 3, check: 2 }[g.suggestion.how] || 1);
      const data = [...groups.values()].map((g) => ({ ...g, names: [...g.names.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 6) }))
        .sort((a, b) => a.kind.localeCompare(b.kind) || rank(b) - rank(a) || b.rows - a.rows);
      const count = (f) => data.filter(f).reduce((s, g) => s + g.rows - g.kept, 0);
      // gaps the masters can fill
      masterOf = m.driverById;
      const x = await fillExtra();
      const fills = [];
      for (const f of FILLS) {
        let n = 0; let kept = 0;
        for (const t of fillTabs(f)) {
          const rows = await rowsOf(t);
          if (!rows) continue;
          for (const r of rows) if (f.patch(r, m, x)) { if (t.fuel && !includeFuel && !f.fuelAllowed) kept += 1; else n += 1; }
        }
        if (n || kept) fills.push({ key: f.key, label: f.label, rows: n, kept });
      }
      const fuelNoDriver = await fuelGroups(m);
      return {
        data, fills, includeFuel, fuelNoDriver,
        summary: {
          groups: data.length,
          sure: count((g) => g.suggestion && g.suggestion.how === 'sure'),
          likely: count((g) => g.suggestion && g.suggestion.how === 'likely'),
          check: count((g) => g.suggestion && g.suggestion.how === 'check'),
          none: count((g) => !g.suggestion),
          kept: data.reduce((s, g) => s + g.kept, 0),
        },
        drivers: m.drivers.map((d) => ({ id: d.Driver_ID, name: d.Driver_Name, status: d.Status })).sort((a, b) => a.name.localeCompare(b.name)),
        vehicles: m.vehicles.map((v) => ({ id: v.Vehicle_ID, name: v.Vehicle_No })).sort((a, b) => a.name.localeCompare(b.name)),
        protected: [FUEL_NOTE],
      };
    },

    /** body = { links: [{ key, id }], useMasterName = true, includeFuel = false } – each link approved on screen. */
    async link(body = {}, ctx = {}) {
      const links = Array.isArray(body.links) ? body.links.slice(0, 1000) : [];
      if (!links.length) throw new ValidationError('Choose at least one name to link', { fields: { links: 'required' } });
      const useMasterName = body.useMasterName !== false;
      const includeFuel = body.includeFuel === true;
      const m = await masters();
      const want = new Map();
      for (const l of links) {
        const [kind, sig] = String(l.key || '').split('|');
        const id = String(l.id || '').trim().toUpperCase();
        if (kind === 'driver' && sig && m.driverById.has(id)) want.set(l.key, m.driverById.get(id));
        else if (kind === 'vehicle' && sig && m.vehicleById.has(id)) want.set(l.key, m.vehicleById.get(id));
        else throw new ValidationError(`"${l.key}" cannot be linked to ${l.id || 'nothing'} – pick a driver / vehicle from the master`, { fields: { links: 'unknown master ID' } });
      }
      const result = { linked: 0, kept: 0, tabs: {} };
      for (const t of TABS) {
        if (t.fuel && !includeFuel) continue;
        const r = await this._patchTab(t, ctx, (row) => {
          const patch = {};
          if (t.driver && collapse(row.Driver_Name) && !linked(m.driverById, row.Driver_ID)) {
            const d = want.get(`driver|${signature(row.Driver_Name)}`);
            if (d) { patch.Driver_ID = d.Driver_ID; if (useMasterName && up(row.Driver_Name) !== up(d.Driver_Name)) patch.Driver_Name = d.Driver_Name; }
          }
          const vNo = collapse(row.Vehicle_No || row.Vehicle_No_Snapshot);
          if (t.vehicle && vNo && !linked(m.vehicleById, row.Vehicle_ID)) {
            const v = want.get(`vehicle|${plate(vNo)}`);
            if (v) patch.Vehicle_ID = v.Vehicle_ID;
          }
          return Object.keys(patch).length ? patch : null;
        }, 'Data clean-up: names linked to the masters by an Admin');
        if (r) { result.tabs[t.label] = r; result.linked += r.linked; result.kept += r.kept; }
      }
      return result;
    },

    /** body = { key } – fills one kind of gap from the masters. includeFuel as above. */
    async fill(body = {}, ctx = {}) {
      const f = FILLS.find((x) => x.key === body.key);
      if (!f) throw new ValidationError('Unknown fill', { fields: { key: 'unknown' } });
      const includeFuel = body.includeFuel === true;
      const m = await masters();
      masterOf = m.driverById;
      const x = await fillExtra();
      const result = { linked: 0, kept: 0, tabs: {} };
      for (const t of fillTabs(f)) {
        if (t.fuel && !includeFuel && !f.fuelAllowed) continue;
        const r = await this._patchTab(t, ctx, (row) => f.patch(row, m, x), `Data clean-up: ${f.label}`, { dateFix: f.dateFix });
        if (r) { result.tabs[t.label] = r; result.linked += r.linked; result.kept += r.kept; }
      }
      return result;
    },

    /** body = { name, type } – adds a driver who left to the Driver Master as Inactive. */
    /**
     * Trip KM overlaps (30 Dec 2026, audit: data reliability): pairs of active trips of one vehicle whose
     * Start → Closing KM ranges overlap. New entries are already refused (trips.rules); these are older or
     * sheet-typed rows. Read-only – the list tells the team which trips to correct; nothing is changed here.
     */
    async kmOverlaps() {
      const trips = (await db.repo('trips').findAll()).filter((r) => !isDeleted(r));
      return kmOverlapPairs(trips);
    },

    async addDriver(body = {}, ctx = {}) {
      const name = collapse(body.name).toUpperCase();
      if (!name) throw new ValidationError('Type the driver name', { fields: { name: 'required' } });
      const m = await masters();
      if (m.exact('', name)) throw new ValidationError(`${name} is already in the Driver Master`, { fields: { name: 'exists' } });
      const row = await db.repo('drivers').insert({ Driver_Name: name, Driver_Type: collapse(body.type) || 'Bus', Status: 'Inactive' }, { ...ctx, auditNote: { reason: 'Data clean-up: driver who left, added as Inactive' } });
      return { id: row.Driver_ID, name: row.Driver_Name };
    },

    /** One bulk write per tab; rows in a locked month / bill in approval are skipped and counted. */
    async _patchTab(t, ctx, patchOf, reason, { dateFix = false } = {}) {
      const repo = db.repo(t.key);
      const open = openCheck(repo);
      let kept = 0;
      let done;
      try {
        done = await repo.bulkPatch(async (rows) => {
          const patches = new Map();
          for (const row of rows) {
            const patch = patchOf(row);
            if (!patch) continue;
            // a date fix is checked against the corrected date (the old one cannot be read)
            if (!(await open(dateFix && patch[repo.def.dateColumn] ? patch[repo.def.dateColumn] : row[repo.def.dateColumn]))) { kept += 1; continue; }
            patches.set(String(row[repo.def.idColumn]).trim(), patch);
          }
          return patches;
        }, { ...ctx, auditNote: { reason } });
      } catch (err) {
        if (/missing from the spreadsheet|Unknown entity/i.test(err.message || '')) return null;
        throw err;
      }
      return done.changed || kept ? { linked: done.changed, kept } : null;
    },
  };
}

module.exports = { createCleanupService, distance, sound };
