'use strict';

const { createDriverMatcher } = require('../../utils/driverMatch');

const { toIstDate } = require('../../utils/dates');
const { anyDate } = require('../expenses/expense.common');
const { ValidationError } = require('../../utils/errors');

/**
 * Weekly special-duty plan for bus drivers (Daily entry › Duty plan, 26 Dec 2026).
 *
 * Duties (Monday – Saturday):
 *   Scrap loadman lunch            1 driver every day
 *   Friday Namaz                   4 drivers every Friday
 *   Evening pickup – GRT WH        3 drivers every day
 *   Evening pickup – IW WH         2 drivers every day
 *
 * Who goes first (from the trip entries):
 *   Priority 1 – the drivers with the least bus KM this month (the lowest third of drivers by KM)
 *   Priority 2 – drivers back from 3 or more days in a row without trips (leave), and drivers who did not drive a
 *                bus on the previous day
 *   then everyone else.
 * Inside a priority, the driver with fewer duties this week goes first, then the lower KM. A driver gets one duty a day;
 * a second duty that day only when there are not enough drivers.
 */
const DUTIES = [
  { key: 'SCRAP_LUNCH', name: 'Scrap loadman lunch', ta: 'ஸ்கிராப் லோட்மேன் மதிய உணவு', drivers: 1, days: [1, 2, 3, 4, 5, 6] },
  { key: 'FRIDAY_NAMAZ', name: 'Friday Namaz', ta: 'வெள்ளிக்கிழமை தொழுகை (நமாஸ்)', drivers: 4, days: [5] },
  { key: 'EVENING_GRT', name: 'Evening pickup – GRT WH', ta: 'மாலை கிடங்கு ஊழியர் அழைத்தல் – GRT / WH', drivers: 3, days: [1, 2, 3, 4, 5, 6] },
  { key: 'EVENING_IW', name: 'Evening pickup – IW WH', ta: 'மாலை கிடங்கு ஊழியர் அழைத்தல் – IW / WH', drivers: 2, days: [1, 2, 3, 4, 5, 6] },
];
const TA_DAYS = ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
const dow = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const dmy = (iso) => iso.split('-').reverse().join('/');
const key = (v) => String(v || '').trim().toUpperCase();
const nameKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

/** Monday of the week of `iso`. */
function mondayOf(iso) { const d = dow(iso); return addDays(iso, d === 0 ? -6 : 1 - d); }

function createDutyService({ db, clock = () => new Date() }) {
  async function load() {
    const [drivers, vehicles, trips, allocations, fuel, cleaning, food] = await Promise.all(['drivers', 'vehicles', 'trips', 'busAllocations', 'fuel', 'cleaning', 'food']
      .map((e) => db.repo(e).findAll().catch((err) => { if (/missing from the spreadsheet/.test(err.message)) return []; throw err; })));
    const bus = new Set(vehicles.filter((v) => String(v.Vehicle_Type || '').toLowerCase() === 'bus').map((v) => key(v.Vehicle_ID)));
    const vNo = new Map(vehicles.map((v) => [key(v.Vehicle_ID), v.Vehicle_No]));
    // Trip rows often carry only the vehicle number (no Vehicle_ID): find the vehicle by its number (27 Dec 2026).
    const idByNo = new Map(vehicles.map((v) => [nameKey(v.Vehicle_No), key(v.Vehicle_ID)]));
    const vehicleId = (row) => key(row.Vehicle_ID) || idByNo.get(nameKey(row.Vehicle_No)) || '';
    // Only drivers whose Driver_Type is exactly "Bus" in the driver master (26 Dec 2026).
    const active = drivers.filter((d) => String(d.Status || 'Active') !== 'Inactive' && String(d.Driver_Type || '').trim().toLowerCase() === 'bus');
    // Driver by ID, else by name with the shared rules (initials and word order: "C.BALAJI" = "BALAJI C"), 27 Dec 2026.
    const match = createDriverMatcher(active);
    const driverOf = (row) => match(row.Driver_ID, row.Driver_Name);
    const T = [];
    for (const t of trips) {
      const d = anyDate(t.Trip_Date); if (!d) continue;
      const v = vehicleId(t);
      if (bus.size && !bus.has(v)) continue; // bus trips only
      const m = driverOf(t); if (!m) continue;
      const km = num(t.Total_KM) || Math.max(0, num(t.Closing_KM) - num(t.Start_KM));
      T.push({ d, driver: key(m.Driver_ID), km, v });
    }
    const A = allocations.map((a) => ({ d: anyDate(a.Allocation_Date), driver: key(a.Driver_ID), v: key(a.Vehicle_ID) })).filter((a) => a.d);
    // Last vehicle of each driver (27 Dec 2026): the newest trip, fuel, cleaning or food allowance entry with a vehicle,
    // matched by Driver_ID or by driver name. On the same day a trip counts first, then fuel, cleaning, food.
    const last = new Map();
    const SOURCES = [[trips, 'Trip_Date', 4], [fuel, 'Transaction_Date', 3], [cleaning, 'Cleaning_Date', 2], [food, 'Allowance_Date', 1]];
    for (const [rows, dateCol, rank] of SOURCES) {
      for (const row of rows) {
        const d = anyDate(row[dateCol]); if (!d) continue;
        const m = driverOf(row); if (!m) continue;
        const no = String(row.Vehicle_No || '').trim() || vNo.get(key(row.Vehicle_ID)) || '';
        if (!no) continue;
        const k = key(m.Driver_ID); const cur = last.get(k);
        if (!cur || d > cur.d || (d === cur.d && rank > cur.rank)) last.set(k, { no, d, rank });
      }
    }
    return { active, T, A, vNo, last };
  }

  const MANUAL = 'Changed by hand';
  const dutyOf = (v) => DUTIES.find((d) => d.key === v || d.name === v);
  const weekStart = (week) => { const today = toIstDate(clock()); return mondayOf(anyDate(week) || addDays(today, 7 - ((dow(today) + 6) % 7))); };

  /** Facts per Bus driver up to `asOf` (KM this month, days driven, usual bus) and the priority rules. */
  async function factsFor(start) {
    const today = toIstDate(clock());
    const asOf = addDays(start, -1) < today ? addDays(start, -1) : today;
    const { active, T, A, vNo, last } = await load();
    if (!active.length) throw new ValidationError('No active drivers with Driver type "Bus" in the driver master');
    const monthStart = `${asOf.slice(0, 7)}-01`;
    const facts = new Map(active.map((d) => [key(d.Driver_ID), { id: key(d.Driver_ID), Driver_ID: d.Driver_ID, name: d.Driver_Name, empNo: d.Employee_ID || '', monthKm: 0, dates: new Set(), bus: new Map() }]));
    for (const t of T) {
      const f = facts.get(t.driver); if (!f || t.d > asOf) continue;
      if (t.d >= monthStart) f.monthKm += t.km;
      f.dates.add(t.d);
      if (t.d >= addDays(asOf, -30)) f.bus.set(t.v, (f.bus.get(t.v) || 0) + 1);
    }
    const kms = [...facts.values()].map((f) => f.monthKm).sort((x, y) => x - y);
    const p1Limit = kms[Math.max(0, Math.ceil(kms.length / 3) - 1)];
    for (const f of facts.values()) {
      // 3+ days in a row without trips within the last 7 days, after which the driver came back (or is still off).
      let run = 0; let longest = 0;
      for (let i = 7; i >= 1; i -= 1) { const d = addDays(asOf, 1 - i); if (f.dates.has(d)) run = 0; else { run += 1; longest = Math.max(longest, run); } }
      f.leave3 = longest >= 3;
      f.idlePrev = !f.dates.has(asOf);
      f.p1 = f.monthKm <= p1Limit;
      f.homeBus = [...f.bus.entries()].sort((x, y) => y[1] - x[1])[0];
      f.lastVehicle = (last.get(f.id) || {}).no || '';
    }
    const priorityOf = (f) => (f.p1 ? 1 : (f.leave3 || f.idlePrev ? 2 : 3));
    const reasonOf = (f) => {
      if (f.p1) return `Low KM this month (${Math.round(f.monthKm)} KM)`;
      if (f.leave3) return 'Back after 3+ days off';
      if (f.idlePrev) return 'Did not drive a bus the day before';
      return `Rotation (${Math.round(f.monthKm)} KM this month)`;
    };
    return { asOf, facts, A, vNo, priorityOf, reasonOf };
  }

  const leaveKey = (l) => `${key(l.Driver_ID)}|${l.date}`;
  /** [{Driver_ID, from, to}] or [{Driver_ID, date}] → Set of "DRIVER|date" inside the week. */
  function leaveSet(leaves, days) {
    const set = new Set();
    for (const l of Array.isArray(leaves) ? leaves : []) {
      const from = anyDate(l.from || l.date); const to = anyDate(l.to || l.date) || from;
      if (!l.Driver_ID || !from) continue;
      for (const d of days) if (d >= from && d <= to) set.add(leaveKey({ Driver_ID: l.Driver_ID, date: d }));
    }
    return set;
  }
  const leaveList = (set) => [...set].map((x) => { const [id, date] = x.split('|'); return { Driver_ID: id, date }; });

  /**
   * The plan for the week starting on the Monday of `week` (default: next Monday). Facts come from the trips up to
   * the day before the week (or today, if earlier).
   *   locked – rows changed by hand ({date, duty, slot, Driver_ID, Vehicle_No}); kept as they are
   *   leaves – drivers on leave ({Driver_ID, from, to}); never planned on those days (a locked row on leave is re-planned)
   *   counts – drivers needed for one duty on one day: { "2027-01-01|FRIDAY_NAMAZ": 5 }
   */
  async function plan({ week, locked = [], leaves = [], counts = {} } = {}) {
    const start = weekStart(week);
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(start, i)); // Monday – Saturday
    const { asOf, facts, A, vNo, priorityOf, reasonOf } = await factsFor(start);
    const off = leaveSet(leaves, days);
    const lockAt = new Map();
    for (const r of Array.isArray(locked) ? locked : []) {
      const d = anyDate(r.date); const duty = dutyOf(r.duty);
      if (!d || !duty || !r.Driver_ID || off.has(leaveKey({ Driver_ID: r.Driver_ID, date: d }))) continue;
      lockAt.set(`${d}|${duty.key}|${Number(r.slot) || 1}`, r);
    }
    const need = (day, duty) => { const n = Number((counts || {})[`${day}|${duty.key}`]); return Number.isInteger(n) && n >= 0 && n <= 20 ? n : duty.drivers; };

    const weekCount = new Map();
    const out = [];
    for (const day of days) {
      const busOn = new Map(A.filter((a) => a.d === day && a.driver).map((a) => [a.driver, a.v]));
      const usedToday = new Map();
      const use = (id) => { usedToday.set(id, (usedToday.get(id) || 0) + 1); weekCount.set(id, (weekCount.get(id) || 0) + 1); };
      // Hand-changed rows first, so the automatic picks fill around them.
      for (const r of lockAt.values()) if (anyDate(r.date) === day) use(key(r.Driver_ID));
      for (const duty of DUTIES) {
        if (!duty.days.includes(dow(day))) continue;
        const n = need(day, duty);
        const picked = [];
        for (let slot = 1; slot <= n; slot += 1) {
          const base = { date: day, day: EN_DAYS[dow(day)], dayTa: TA_DAYS[dow(day)], duty: duty.key, dutyName: duty.name, dutyTa: duty.ta, slot };
          const lk = lockAt.get(`${day}|${duty.key}|${slot}`);
          if (lk) {
            const f = facts.get(key(lk.Driver_ID));
            picked.push(key(lk.Driver_ID));
            out.push({ ...base, Driver_ID: lk.Driver_ID, Driver_Name: f ? f.name : String(lk.Driver_Name || ''), Employee_ID: f ? f.empNo : String(lk.Employee_ID || ''),
              Vehicle_No: String(lk.Vehicle_No || ''), priority: f ? priorityOf(f) : 3, reason: MANUAL, manual: true });
            continue;
          }
          const order = [...facts.values()].filter((x) => !off.has(leaveKey({ Driver_ID: x.Driver_ID, date: day })))
            .sort((x, y) => (usedToday.get(x.id) || 0) - (usedToday.get(y.id) || 0)
              || priorityOf(x) - priorityOf(y) || (weekCount.get(x.id) || 0) - (weekCount.get(y.id) || 0) || x.monthKm - y.monthKm || x.name.localeCompare(y.name));
          const f = order.find((x) => !picked.includes(x.id));
          if (!f) break;
          picked.push(f.id);
          const second = (usedToday.get(f.id) || 0) > 0;
          use(f.id);
          // Bus allocated for that day, else the driver's last vehicle (trips / fuel / cleaning / food), else his usual bus.
          const onDay = busOn.get(f.id);
          const vehicle = (onDay && vNo.get(onDay)) || f.lastVehicle || (f.homeBus ? vNo.get(f.homeBus[0]) || '' : '');
          out.push({ ...base, Driver_ID: f.Driver_ID, Driver_Name: f.name, Employee_ID: f.empNo, Vehicle_No: vehicle,
            priority: priorityOf(f), reason: second ? `${reasonOf(f)} · 2nd duty today (not enough drivers)` : reasonOf(f), manual: false });
        }
      }
    }
    return dress({ start, days, asOf, rows: out, facts, priorityOf, off });
  }

  /** Adds the summary, the Tamil message and the driver list (for the change-driver box) to a set of rows. */
  function dress({ start, days, asOf, rows, facts, priorityOf, off }) {
    const count = new Map();
    for (const r of rows) count.set(key(r.Driver_ID), (count.get(key(r.Driver_ID)) || 0) + 1);
    const summary = [...facts.values()].map((f) => ({ Driver_Name: f.name, Employee_ID: f.empNo, monthKm: Math.round(f.monthKm), priority: priorityOf(f), duties: count.get(f.id) || 0 }))
      .filter((x) => x.duties).sort((x, y) => y.duties - x.duties || x.monthKm - y.monthKm);
    const drivers = [...facts.values()].map((f) => ({ Driver_ID: f.Driver_ID, Driver_Name: f.name, Employee_ID: f.empNo, monthKm: Math.round(f.monthKm), priority: priorityOf(f),
      homeBus: f.homeBus ? f.homeBus[0] : '', lastVehicle: f.lastVehicle || '' })).sort((x, y) => x.Driver_Name.localeCompare(y.Driver_Name));
    return { week: start, end: days[days.length - 1], asOf, duties: DUTIES.map(({ key: k, name, ta, drivers: n, days: d }) => ({ key: k, name, ta, drivers: n, days: d })),
      rows, summary, drivers, leaves: leaveList(off), tamil: tamilText(start, days, rows, off, facts) };
  }

  /** The shown rows as they are (after a driver change or swap): fresh summary and Tamil message, nothing re-planned. */
  async function render({ week, rows = [], leaves = [] } = {}) {
    const start = weekStart(week);
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(start, i));
    const { asOf, facts, priorityOf, reasonOf } = await factsFor(start);
    const off = leaveSet(leaves, days);
    const clean = (Array.isArray(rows) ? rows : []).map((r) => {
      const d = anyDate(r.date); const duty = dutyOf(r.duty); if (!d || !duty) return null;
      const f = facts.get(key(r.Driver_ID));
      return { date: d, day: EN_DAYS[dow(d)], dayTa: TA_DAYS[dow(d)], duty: duty.key, dutyName: duty.name, dutyTa: duty.ta, slot: Number(r.slot) || 1,
        Driver_ID: r.Driver_ID || '', Driver_Name: f ? f.name : String(r.Driver_Name || ''), Employee_ID: f ? f.empNo : String(r.Employee_ID || ''), Vehicle_No: String(r.Vehicle_No || '').trim() || (f ? f.lastVehicle : ''),
        priority: f ? priorityOf(f) : 3, reason: r.manual ? MANUAL : (r.reason || (f ? reasonOf(f) : '')), manual: Boolean(r.manual) };
    }).filter(Boolean).sort((x, y) => x.date.localeCompare(y.date) || DUTIES.findIndex((d) => d.key === x.duty) - DUTIES.findIndex((d) => d.key === y.duty) || x.slot - y.slot);
    return dress({ start, days, asOf, rows: clean, facts, priorityOf, off });
  }

  /** WhatsApp-ready weekly message in Tamil. */
  function tamilText(start, days, rows, off = new Set(), facts = new Map()) {
    const lines = ['🚌 *ஓட்டோ போக்குவரத்து – வாராந்திர சிறப்பு பணி ஒதுக்கீடு*', `📅 ${dmy(start)} முதல் ${dmy(days[days.length - 1])} வரை`, ''];
    for (const day of days) {
      const today = rows.filter((r) => r.date === day);
      if (!today.length) continue;
      lines.push(`*${TA_DAYS[dow(day)]} – ${dmy(day)}*`);
      for (const d of DUTIES) {
        const list = today.filter((r) => r.duty === d.key);
        if (!list.length) continue;
        lines.push(`• ${d.ta}: ${list.map((r) => `${r.Driver_Name}${r.Vehicle_No ? ` (${r.Vehicle_No})` : ''}`).join(', ')}`);
      }
      const away = [...off].filter((x) => x.endsWith(`|${day}`)).map((x) => (facts.get(x.split('|')[0]) || {}).name).filter(Boolean);
      if (away.length) lines.push(`• விடுப்பு: ${away.join(', ')}`);
      lines.push('');
    }
    lines.push('குறிப்பு: மாற்றம் தேவைப்பட்டால் போக்குவரத்து அலுவலகத்தை முன்கூட்டியே தொடர்பு கொள்ளவும். 🙏');
    return lines.join('\n');
  }

  /**
   * The saved plan of a week (Duty_Allocations) as the screen shows it – rows with hand changes marked, leave days,
   * summary and Tamil message – or null. Leave is kept as rows with Duty = "LEAVE".
   */
  async function saved({ week } = {}) {
    const start = mondayOf(anyDate(week) || toIstDate(clock()));
    const end = addDays(start, 6);
    const list = (await db.repo('duties').findAll().catch(() => [])).filter((r) => { const d = anyDate(r.Duty_Date); return d && d >= start && d <= end; });
    if (!list.length) return null;
    const leaves = list.filter((r) => String(r.Duty).toUpperCase() === 'LEAVE').map((r) => ({ Driver_ID: r.Driver_ID, date: anyDate(r.Duty_Date) }));
    const rows = list.filter((r) => dutyOf(r.Duty)).map((r) => ({ date: anyDate(r.Duty_Date), duty: dutyOf(r.Duty).key, slot: Number(r.Slot) || 1, Driver_ID: r.Driver_ID, Driver_Name: r.Driver_Name,
      Vehicle_No: r.Vehicle_No, reason: r.Reason, manual: /changed by hand/i.test(String(r.Remarks || '')) }));
    const users = await db.repo('users').findAll().catch(() => []);
    const nameOf = new Map(users.map((u) => [String(u.User_ID), u.Display_Name || u.Username]));
    const changedBy = [...new Set(list.map((r) => r.Updated_By || r.Created_By).filter(Boolean).map((id) => nameOf.get(String(id)) || id))];
    return { ...(await render({ week: start, rows, leaves })), saved: true, savedRows: rows.length, changedBy };
  }

  /** Saves a plan (the rows shown on screen, with hand changes and leave) for its week; the week's old rows are replaced. */
  async function save({ week, rows, leaves = [] } = {}, ctx = {}) {
    // 30 Dec 2026 (security test): a missing or wrong week is a plain "check the form" answer, not a server error.
    const picked = anyDate(week);
    if (!picked) throw new ValidationError('Pick the week to save');
    const start = mondayOf(picked);
    if (!start || !Array.isArray(rows) || !rows.length) throw new ValidationError('Nothing to save');
    const end = addDays(start, 6);
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(start, i));
    const repo = db.repo('duties');
    // A week that is sent for approval (or approved) cannot be changed – same check as a single entry.
    await repo._assertOpen(start);
    // 27 Dec 2026: written in bulk – one write to retire the old rows and one append for the new ones (40 rows one by one
    // went over the Cloudflare and Google Sheets request limits).
    const records = [];
    for (const r of rows) {
      const d = anyDate(r.date); const duty = dutyOf(r.duty || r.dutyName);
      if (!d || d < start || d > end || !duty) continue;
      records.push({ Duty_Date: d, Duty: duty.name, Slot: Number(r.slot) || 1, Driver_ID: r.Driver_ID || '', Driver_Name: String(r.Driver_Name || '').slice(0, 80), Vehicle_No: String(r.Vehicle_No || '').slice(0, 20),
        Priority: `P${Number(r.priority) || 3}`, Reason: String(r.reason || '').slice(0, 120), Remarks: r.manual ? MANUAL : '' });
    }
    if (!records.length) throw new ValidationError('Nothing to save');
    const n = records.length;
    const names = new Map((await db.repo('drivers').findAll()).map((x) => [key(x.Driver_ID), x.Driver_Name]));
    for (const l of leaveList(leaveSet(leaves, days))) {
      records.push({ Duty_Date: l.date, Duty: 'LEAVE', Slot: 0, Driver_ID: l.Driver_ID, Driver_Name: names.get(key(l.Driver_ID)) || '', Vehicle_No: '', Priority: '', Reason: 'Leave', Remarks: MANUAL });
    }
    const inWeek = (r) => { const d = anyDate(r.Duty_Date); return d && d >= start && d <= end; };
    const res = await repo.bulkPatch(async (active) => new Map(active.filter(inWeek).map((r) => [String(r.Duty_ID).trim(), { Is_Deleted: true }])),
      { ...ctx, auditNote: { duty_plan_replaced: start } });
    const old = { length: res.changed || 0 };
    await repo.bulkInsert(async () => ({ records }), { ...ctx, auditNote: { duty_plan_saved: start, duties: n } });
    return { week: start, saved: n, replaced: old.length };
  }

  return { plan, render, saved, save, DUTIES };
}

module.exports = { createDutyService, mondayOf };
