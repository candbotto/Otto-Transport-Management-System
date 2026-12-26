'use strict';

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
    const [drivers, vehicles, trips, allocations] = await Promise.all(['drivers', 'vehicles', 'trips', 'busAllocations']
      .map((e) => db.repo(e).findAll().catch((err) => { if (/missing from the spreadsheet/.test(err.message)) return []; throw err; })));
    const bus = new Set(vehicles.filter((v) => String(v.Vehicle_Type || '').toLowerCase() === 'bus').map((v) => key(v.Vehicle_ID)));
    const vNo = new Map(vehicles.map((v) => [key(v.Vehicle_ID), v.Vehicle_No]));
    // Only drivers whose Driver_Type is exactly "Bus" in the driver master (26 Dec 2026).
    const active = drivers.filter((d) => String(d.Status || 'Active') !== 'Inactive' && String(d.Driver_Type || '').trim().toLowerCase() === 'bus');
    const byId = new Map(active.map((d) => [key(d.Driver_ID), d]));
    const byName = new Map(active.map((d) => [nameKey(d.Driver_Name), d]));
    const T = [];
    for (const t of trips) {
      const d = anyDate(t.Trip_Date); if (!d) continue;
      const v = key(t.Vehicle_ID);
      if (bus.size && !bus.has(v)) continue; // bus trips only
      const m = byId.get(key(t.Driver_ID)) || byName.get(nameKey(t.Driver_Name)); if (!m) continue;
      const km = num(t.Total_KM) || Math.max(0, num(t.Closing_KM) - num(t.Start_KM));
      T.push({ d, driver: key(m.Driver_ID), km, v });
    }
    const A = allocations.map((a) => ({ d: anyDate(a.Allocation_Date), driver: key(a.Driver_ID), v: key(a.Vehicle_ID) })).filter((a) => a.d);
    return { active, T, A, vNo };
  }

  /**
   * The plan for the week starting on the Monday of `week` (default: next Monday). Facts come from the trips up to
   * the day before the week (or today, if earlier).
   */
  async function plan({ week } = {}) {
    const today = toIstDate(clock());
    const start = mondayOf(anyDate(week) || addDays(today, 7 - ((dow(today) + 6) % 7)));
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(start, i)); // Monday – Saturday
    const asOf = addDays(start, -1) < today ? addDays(start, -1) : today;
    const { active, T, A, vNo } = await load();
    if (!active.length) throw new ValidationError('No active drivers with Driver type "Bus" in the driver master');

    // Facts per driver.
    const monthStart = `${asOf.slice(0, 7)}-01`;
    const facts = new Map(active.map((d) => [key(d.Driver_ID), { id: key(d.Driver_ID), Driver_ID: d.Driver_ID, name: d.Driver_Name, empNo: d.Employee_ID || '', monthKm: 0, dates: new Set(), bus: new Map() }]));
    for (const t of T) {
      const f = facts.get(t.driver); if (!f || t.d > asOf) continue;
      if (t.d >= monthStart) f.monthKm += t.km;
      f.dates.add(t.d);
      if (t.d >= addDays(asOf, -30)) f.bus.set(t.v, (f.bus.get(t.v) || 0) + 1);
    }
    const kms = [...facts.values()].map((f) => f.monthKm).sort((a, b) => a - b);
    const p1Limit = kms[Math.max(0, Math.ceil(kms.length / 3) - 1)];
    for (const f of facts.values()) {
      // 3+ days in a row without trips within the last 7 days, after which the driver came back (or is still off).
      let run = 0; let longest = 0;
      for (let i = 7; i >= 1; i -= 1) { const d = addDays(asOf, 1 - i); if (f.dates.has(d)) run = 0; else { run += 1; longest = Math.max(longest, run); } }
      f.leave3 = longest >= 3;
      f.idlePrev = !f.dates.has(asOf);
      f.p1 = f.monthKm <= p1Limit;
      f.homeBus = [...f.bus.entries()].sort((a, b) => b[1] - a[1])[0];
    }
    const priorityOf = (f) => (f.p1 ? 1 : (f.leave3 || f.idlePrev ? 2 : 3));
    const reasonOf = (f) => {
      if (f.p1) return `Low KM this month (${Math.round(f.monthKm)} KM)`;
      if (f.leave3) return 'Back after 3+ days off';
      if (f.idlePrev) return 'Did not drive a bus the day before';
      return `Rotation (${Math.round(f.monthKm)} KM this month)`;
    };

    const weekCount = new Map();
    const out = [];
    for (const day of days) {
      const busOn = new Map(A.filter((a) => a.d === day && a.driver).map((a) => [a.driver, a.v]));
      const usedToday = new Map();
      for (const duty of DUTIES) {
        if (!duty.days.includes(dow(day))) continue;
        const picked = [];
        for (let slot = 1; slot <= duty.drivers; slot += 1) {
          const order = [...facts.values()].sort((a, b) => (usedToday.get(a.id) || 0) - (usedToday.get(b.id) || 0)
            || priorityOf(a) - priorityOf(b) || (weekCount.get(a.id) || 0) - (weekCount.get(b.id) || 0) || a.monthKm - b.monthKm || a.name.localeCompare(b.name));
          const f = order.find((x) => !picked.includes(x.id));
          if (!f) break;
          picked.push(f.id);
          const second = (usedToday.get(f.id) || 0) > 0;
          usedToday.set(f.id, (usedToday.get(f.id) || 0) + 1);
          weekCount.set(f.id, (weekCount.get(f.id) || 0) + 1);
          const v = busOn.get(f.id) || (f.homeBus ? f.homeBus[0] : '');
          out.push({
            date: day, day: EN_DAYS[dow(day)], dayTa: TA_DAYS[dow(day)], duty: duty.key, dutyName: duty.name, dutyTa: duty.ta, slot,
            Driver_ID: f.Driver_ID, Driver_Name: f.name, Employee_ID: f.empNo, Vehicle_No: v ? vNo.get(v) || '' : '',
            priority: priorityOf(f), reason: second ? `${reasonOf(f)} · 2nd duty today (not enough drivers)` : reasonOf(f),
          });
        }
      }
    }
    const summary = [...facts.values()].map((f) => ({ Driver_Name: f.name, Employee_ID: f.empNo, monthKm: Math.round(f.monthKm), priority: priorityOf(f), duties: weekCount.get(f.id) || 0 }))
      .filter((x) => x.duties).sort((a, b) => b.duties - a.duties || a.monthKm - b.monthKm);
    return { week: start, end: days[days.length - 1], asOf, duties: DUTIES.map(({ key: k, name, ta, drivers, days: d }) => ({ key: k, name, ta, drivers, days: d })), rows: out, summary, tamil: tamilText(start, days, out) };
  }

  /** WhatsApp-ready weekly message in Tamil. */
  function tamilText(start, days, rows) {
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
      lines.push('');
    }
    lines.push('குறிப்பு: மாற்றம் தேவைப்பட்டால் போக்குவரத்து அலுவலகத்தை முன்கூட்டியே தொடர்பு கொள்ளவும். 🙏');
    return lines.join('\n');
  }

  /** The saved plan of a week (Duty_Allocations), or null. */
  async function saved({ week } = {}) {
    const start = mondayOf(anyDate(week) || toIstDate(clock()));
    const end = addDays(start, 6);
    const rows = (await db.repo('duties').findAll().catch(() => [])).filter((r) => { const d = anyDate(r.Duty_Date); return d && d >= start && d <= end; });
    return rows.length ? { week: start, rows } : null;
  }

  /** Saves a plan (the rows shown on screen) for its week; the week's old rows are removed first. */
  async function save({ week, rows } = {}, ctx = {}) {
    const start = mondayOf(anyDate(week) || '');
    if (!start || !Array.isArray(rows) || !rows.length) throw new ValidationError('Nothing to save');
    const end = addDays(start, 6);
    const repo = db.repo('duties');
    const old = (await repo.findAll()).filter((r) => { const d = anyDate(r.Duty_Date); return d && d >= start && d <= end; });
    for (const r of old) await repo.softDelete(r.Duty_ID, { ...ctx, expectedVersion: Number(r.Version) || 1 });
    let n = 0;
    for (const r of rows) {
      const d = anyDate(r.date);
      if (!d || d < start || d > end) continue;
      await repo.insert({ Duty_Date: d, Duty: String(r.dutyName || r.duty || '').slice(0, 60), Slot: Number(r.slot) || 1, Driver_ID: r.Driver_ID || '', Driver_Name: String(r.Driver_Name || '').slice(0, 80), Vehicle_No: String(r.Vehicle_No || '').slice(0, 20), Priority: `P${Number(r.priority) || 3}`, Reason: String(r.reason || '').slice(0, 120), Remarks: '' }, ctx);
      n += 1;
    }
    return { week: start, saved: n, replaced: old.length };
  }

  return { plan, saved, save, DUTIES };
}

module.exports = { createDutyService, mondayOf };
