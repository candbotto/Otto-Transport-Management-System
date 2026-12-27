import { h, mount, formatNumber, formatDate, formatDateTime, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { toast } from './expense.parts.js';
import { printTable } from './report.out.js';

/**
 * Daily entry › Duty plan (26 Dec 2026). The week's special duties for Bus drivers, worked out from the trip
 * entries: Scrap loadman lunch (1 a day), Friday Namaz (4 on Friday), evening warehouse pickup GRT WH (3) and IW WH (2).
 * Priority 1 = least bus KM this month; priority 2 = back after 3+ days off, or no bus the day before.
 *
 * Changes by hand (26 Dec 2026, evening):
 *   Change – another driver or bus for one duty          Swap – two duties exchange driver and bus
 *   Driver on leave – that driver's days are re-planned   Drivers needed – a different number for one duty on one day
 *   Re-plan from latest trips – keeps the hand changes    A saved week opens as saved, with its changes.
 * The Tamil message, the print and the Duty_Allocations sheet follow the plan on screen.
 */
const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
const dow = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const mondayOf = (iso) => addDays(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
const PRI = { 1: ['good', 'P1 · low KM'], 2: ['warn', 'P2 · rested'], 3: ['muted', 'Rotation'] };
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export async function render(outlet) {
  const today = todayIst();
  const canSave = auth.can ? auth.can('duties:create') : true;
  const state = { week: mondayOf(addDays(today, 7)), p: null, counts: {}, dirty: false, swapFrom: null, bill: null };
  const canSend = auth.can ? auth.can('bills:create') : false;
  // Sent for approval (any level) or approved: the week cannot be changed (27 Dec 2026).
  const locked = () => Boolean(state.bill && ['L1', 'L2', 'L3', 'Approved'].includes(state.bill.stage));
  let buses = [];
  api.get('/api/v1/vehicles').then((v) => { buses = v.filter((x) => String(x.Vehicle_Type || '').toLowerCase() === 'bus' && x.Status !== 'Inactive'); }).catch(() => {});
  const weekInput = h('input', { type: 'date', value: state.week, 'aria-label': 'Week (any day of it)' });
  const body = h('div', {});
  const busy = () => mount(body, h('div', { class: 'progress' }, h('div', { class: 'bar' })));

  const leaves = () => (state.p ? state.p.leaves : []);
  const manualRows = () => state.p.rows.filter((r) => r.manual);
  const defaultCount = (date, dutyKey) => { const d = state.p.duties.find((x) => x.key === dutyKey); return d && d.days.includes(dow(date)) ? d.drivers : 0; };
  /** Drivers-needed changes already in a saved plan (number of rows differs from the usual). */
  const countsFrom = (p) => {
    const c = {};
    for (let i = 0; i < 6; i += 1) {
      const date = addDays(p.week, i);
      for (const d of p.duties) {
        if (!d.days.includes(dow(date))) continue;
        const n = p.rows.filter((r) => r.date === date && r.duty === d.key).length;
        if (n !== d.drivers) c[`${date}|${d.key}`] = n;
      }
    }
    return c;
  };

  async function load() {
    busy();
    state.swapFrom = null;
    try {
      const saved = await api.get(`/api/v1/duty-plan/saved?week=${state.week}`);
      state.p = saved || await api.get(`/api/v1/duty-plan?week=${state.week}`);
      state.counts = saved ? countsFrom(saved) : {};
      state.dirty = false;
      state.bill = auth.can && auth.can('bills:read') ? await api.get(`/api/v1/bills/duties/${state.week}`).catch(() => null) : null;
      draw();
    } catch (err) { mount(body, h('div', { class: 'status error' }, err.message)); toast(err.message, 'bad'); }
  }
  /** Re-plans around the hand changes, leave and drivers-needed numbers. */
  async function replan(msg) {
    const saved = state.p.saved;
    busy();
    try {
      state.p = { ...(await api.post('/api/v1/duty-plan/replan', { week: state.week, locked: manualRows(), leaves: leaves(), counts: state.counts })), saved };
      state.dirty = true; state.swapFrom = null;
      draw(); if (msg) toast(msg);
    } catch (err) { toast(err.message, 'bad'); draw(); }
  }
  /** Rows as they are after a change or swap: fresh summary and Tamil message. */
  async function rerender(rows, msg) {
    try {
      state.p = { ...(await api.post('/api/v1/duty-plan/render', { week: state.week, rows, leaves: leaves() })), saved: state.p.saved };
      state.dirty = true; state.swapFrom = null;
      draw(); if (msg) toast(msg);
    } catch (err) { toast(err.message, 'bad'); }
  }

  // ---------- 1. change driver / bus for one duty
  function openChange(row) {
    const sameDay = state.p.rows.filter((r) => r.date === row.date && r !== row);
    const offToday = new Set(leaves().filter((l) => l.date === row.date).map((l) => String(l.Driver_ID).toUpperCase()));
    const tagOf = (d) => {
      const has = sameDay.filter((r) => r.Driver_ID === d.Driver_ID).map((r) => r.dutyName);
      return offToday.has(String(d.Driver_ID).toUpperCase()) ? 'on leave' : has.length ? `has ${has.join(', ')}` : 'free';
    };
    const label = (d) => `${d.Driver_Name}${d.Employee_ID ? ` (${d.Employee_ID})` : ''} · ${formatNumber(d.monthKm)} KM · ${tagOf(d)}`;
    const drv = h('select', { id: 'dp-drv' }, state.p.drivers.map((d) => h('option', { value: d.Driver_ID, selected: d.Driver_ID === row.Driver_ID }, label(d))));
    const lastOf = new Set(state.p.drivers.map((d) => d.lastVehicle).filter(Boolean));
    const bus = h('select', { id: 'dp-bus' }, h('option', { value: '' }, '— No bus —'),
      [...new Set([row.Vehicle_No, ...buses.map((b) => b.Vehicle_No), ...lastOf].filter(Boolean))].map((no) => h('option', { value: no, selected: no === row.Vehicle_No }, no)));
    const warn = h('div', { class: 's' });
    const check = () => { const d = state.p.drivers.find((x) => x.Driver_ID === drv.value); const t = d ? tagOf(d) : 'free'; warn.textContent = t !== 'free' && d.Driver_ID !== row.Driver_ID ? `Note: ${d.Driver_Name} ${t} that day.` : ''; };
    drv.addEventListener('change', () => {
      check();
      // the new driver's own bus that day, if they already have one
      const other = state.p.rows.find((r) => r.date === row.date && r.Driver_ID === drv.value && r.Vehicle_No);
      if (other) bus.value = other.Vehicle_No;
      // else the driver's last vehicle (from trips, fuel, cleaning or food allowance entries)
      else { const d = state.p.drivers.find((x) => x.Driver_ID === drv.value); if (d && d.lastVehicle) bus.value = d.lastVehicle; }
    });
    check();
    dialog(`Change – ${row.dutyName}, ${DAY[dow(row.date)]} ${formatDate(row.date)}`, h('div', { class: 'form-grid' },
      h('div', { class: 'field wide' }, h('label', { for: 'dp-drv' }, 'Driver'), drv, warn),
      h('div', { class: 'field' }, h('label', { for: 'dp-bus' }, 'Bus'), bus)), async () => {
      const d = state.p.drivers.find((x) => x.Driver_ID === drv.value);
      const rows = state.p.rows.map((r) => (r === row ? { ...r, Driver_ID: d.Driver_ID, Driver_Name: d.Driver_Name, Employee_ID: d.Employee_ID, Vehicle_No: bus.value, manual: true } : r));
      await rerender(rows, `${d.Driver_Name} on ${row.dutyName}, ${formatDate(row.date)} – remember to save`);
      return true;
    }, 'Change');
  }

  // ---------- 3. swap two duties
  function pickSwap(row) {
    if (!state.swapFrom) { state.swapFrom = row; draw(); return; }
    const a = state.swapFrom; const b = row;
    if (a === b) { state.swapFrom = null; draw(); return; }
    const rows = state.p.rows.map((r) => {
      if (r === a) return { ...r, Driver_ID: b.Driver_ID, Driver_Name: b.Driver_Name, Employee_ID: b.Employee_ID, Vehicle_No: b.Vehicle_No, manual: true };
      if (r === b) return { ...r, Driver_ID: a.Driver_ID, Driver_Name: a.Driver_Name, Employee_ID: a.Employee_ID, Vehicle_No: a.Vehicle_No, manual: true };
      return r;
    });
    rerender(rows, `Swapped ${a.Driver_Name} and ${b.Driver_Name} – remember to save`);
  }

  // ---------- 2. driver on leave
  function groupLeaves() {
    const by = new Map();
    for (const l of leaves()) { const g = by.get(l.Driver_ID) || []; g.push(l.date); by.set(l.Driver_ID, g); }
    return [...by].map(([id, dates]) => ({ id, name: (state.p.drivers.find((d) => d.Driver_ID.toUpperCase() === String(id).toUpperCase()) || {}).Driver_Name || id,
      days: dates.sort().map((d) => DAY[dow(d)].slice(0, 3)).join(', ') }));
  }
  async function removeLeave(id) {
    state.p.leaves = leaves().filter((l) => l.Driver_ID !== id);
    await replan('Leave removed; plan updated – remember to save');
  }
  function openLeave() {
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(state.week, i));
    const drv = h('select', { id: 'lv-drv' }, h('option', { value: '' }, '— Choose —'), state.p.drivers.map((d) => h('option', { value: d.Driver_ID }, `${d.Driver_Name}${d.Employee_ID ? ` (${d.Employee_ID})` : ''}`)));
    const from = h('input', { id: 'lv-from', type: 'date', min: days[0], max: days[5], value: days[0] });
    const to = h('input', { id: 'lv-to', type: 'date', min: days[0], max: days[5], value: days[0] });
    from.addEventListener('change', () => { if (to.value < from.value) to.value = from.value; });
    const current = leaves().length ? h('div', { class: 'field wide' }, h('label', {}, 'On leave this week'),
      h('div', {}, groupLeaves().map((g) => h('span', { class: 'chip' }, `${g.name}: ${g.days}`,
        h('button', { type: 'button', class: 'link', title: 'Remove this leave', 'aria-label': `Remove leave of ${g.name}`, onclick: (e) => { e.target.closest('dialog').close(); removeLeave(g.id); } }, ' ×'))))) : null;
    dialog('Driver on leave', h('div', { class: 'form-grid' },
      h('div', { class: 'field wide' }, h('label', { for: 'lv-drv' }, 'Driver'), drv, h('div', { class: 's' }, 'Their duties on these days go to the next driver in priority order. Your other hand changes stay.')),
      h('div', { class: 'field' }, h('label', { for: 'lv-from' }, 'From'), from),
      h('div', { class: 'field' }, h('label', { for: 'lv-to' }, 'To'), to), current), async (fail) => {
      if (!drv.value) { fail('Choose the driver'); return false; }
      if (!from.value || to.value < from.value) { fail('Check the dates'); return false; }
      const add = days.filter((d) => d >= from.value && d <= to.value).map((date) => ({ Driver_ID: drv.value, date }));
      state.p.leaves = [...leaves().filter((l) => !add.some((x) => x.date === l.date && x.Driver_ID === l.Driver_ID)), ...add];
      const d = state.p.drivers.find((x) => x.Driver_ID === drv.value);
      await replan(`${d.Driver_Name} on leave ${formatDate(from.value)}${to.value !== from.value ? ` – ${formatDate(to.value)}` : ''}; plan updated – remember to save`);
      return true;
    }, 'Mark leave');
  }

  // ---------- 4. drivers needed for one duty on one day
  function openCounts() {
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(state.week, i));
    const day = h('select', { id: 'ct-day' }, days.map((d) => h('option', { value: d }, `${DAY[dow(d)]} ${formatDate(d)}`)));
    const duty = h('select', { id: 'ct-duty' });
    const n = h('input', { id: 'ct-n', type: 'number', min: 0, max: 20, step: 1, inputmode: 'numeric' });
    const syncN = () => { const k = `${day.value}|${duty.value}`; n.value = String(state.counts[k] ?? defaultCount(day.value, duty.value)); };
    const sync = () => {
      const list = state.p.duties.filter((x) => x.days.includes(dow(day.value)));
      const keep = duty.value;
      mount(duty, list.map((x) => h('option', { value: x.key }, x.name)));
      if (list.some((x) => x.key === keep)) duty.value = keep;
      syncN();
    };
    day.addEventListener('change', sync); duty.addEventListener('change', syncN);
    const fri = days.find((d) => dow(d) === 5); if (fri) day.value = fri;
    sync();
    if (fri) { duty.value = 'FRIDAY_NAMAZ'; syncN(); }
    dialog('Drivers needed', h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', { for: 'ct-day' }, 'Day'), day),
      h('div', { class: 'field' }, h('label', { for: 'ct-duty' }, 'Duty'), duty),
      h('div', { class: 'field' }, h('label', { for: 'ct-n' }, 'Drivers'), n, h('div', { class: 's' }, 'For this day only. 0 = no drivers for this duty that day.'))), async (fail) => {
      const v = Number(n.value);
      if (!Number.isInteger(v) || v < 0 || v > 20) { fail('Type a number from 0 to 20'); return false; }
      const k = `${day.value}|${duty.value}`;
      if (v === defaultCount(day.value, duty.value)) delete state.counts[k]; else state.counts[k] = v;
      await replan(`${v} driver${v === 1 ? '' : 's'} for ${duty.selectedOptions[0].textContent} on ${formatDate(day.value)} – remember to save`);
      return true;
    }, 'Apply');
  }

  /**
   * Bus column (27 Dec 2026): a dropdown for whoever can save the plan (data entry included) – the duty's bus, the
   * driver's last vehicle (trips / fuel / cleaning / food), then every active bus. Picking one marks the row as
   * changed by hand; Save changes keeps it.
   */
  function busCell(r) {
    if (!canSave || state.swapFrom || locked()) return r.Vehicle_No || '—';
    const d = state.p.drivers.find((x) => x.Driver_ID === r.Driver_ID);
    const last = d && d.lastVehicle ? d.lastVehicle : '';
    const list = [...new Set([r.Vehicle_No, last, ...buses.map((b) => b.Vehicle_No).sort()].filter(Boolean))];
    return h('select', { class: 'dp-bus-sel', 'data-no-seg': '', 'aria-label': `Bus for ${r.Driver_Name}, ${r.dutyName}, ${formatDate(r.date)}`,
      onchange: (e) => {
        const no = e.target.value;
        const rows = state.p.rows.map((x) => (x === r ? { ...x, Vehicle_No: no, manual: true } : x));
        rerender(rows, `${no || 'No bus'} for ${r.Driver_Name} on ${r.dutyName}, ${formatDate(r.date)} – remember to save`);
      } },
    h('option', { value: '', selected: !r.Vehicle_No }, '— No bus —'),
    list.map((no) => h('option', { value: no, selected: no === r.Vehicle_No }, no === last && no !== r.Vehicle_No ? `${no} (last vehicle)` : no)));
  }

  function draw() {
    const p = state.p;
    const days = [...new Set(p.rows.map((r) => r.date))];
    const swapping = state.swapFrom;
    const actions = (r) => h('td', { class: 'nowrap' }, locked() ? '' :
      swapping ? h('button', { class: `btn small${swapping === r ? ' primary' : ''}`, type: 'button', onclick: () => pickSwap(r) }, swapping === r ? 'Cancel swap' : 'Swap here')
        : [h('button', { class: 'btn small', type: 'button', onclick: () => openChange(r) }, 'Change'), ' ',
          h('button', { class: 'btn small', type: 'button', title: 'Then pick the other duty', onclick: () => pickSwap(r) }, 'Swap')]);
    const tbl = h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Day', 'Duty', 'Driver', 'Emp no', 'Bus', 'Priority', 'Why', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, days.flatMap((d) => p.rows.filter((r) => r.date === d).map((r, i, all) => h('tr', { class: `${r.manual ? 'dp-manual' : ''}${swapping === r ? ' dp-swap' : ''}` },
        i === 0 ? h('td', { rowspan: all.length }, h('b', {}, `${r.day}`), h('div', { class: 's' }, `${r.dayTa} · ${formatDate(d)}`)) : null,
        h('td', {}, r.dutyName, h('div', { class: 's' }, r.dutyTa)), h('td', {}, h('b', {}, r.Driver_Name)), h('td', {}, r.Employee_ID || '—'),
        h('td', {}, busCell(r)), h('td', {}, h('span', { class: `pill ${PRI[r.priority][0]}` }, PRI[r.priority][1])),
        h('td', { class: 's' }, r.manual ? h('span', { class: 'pill warn' }, 'Changed by hand') : r.reason),
        actions(r))))));
    const sum = h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Driver', 'Emp no', 'Bus KM this month', 'Priority', 'Duties this week'].map((x, i) => h('th', { class: i >= 2 && i !== 3 ? 'num' : '' }, x)))),
      h('tbody', {}, p.summary.map((x) => h('tr', {}, h('td', {}, h('b', {}, x.Driver_Name)), h('td', {}, x.Employee_ID || '—'), h('td', { class: 'num' }, formatNumber(x.monthKm)),
        h('td', {}, h('span', { class: `pill ${PRI[x.priority][0]}` }, PRI[x.priority][1])), h('td', { class: 'num' }, formatNumber(x.duties))))));
    const text = h('textarea', { rows: 14, readonly: true, class: 'tamil-text', 'aria-label': 'Tamil message' }, p.tamil);
    const copy = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(p.tamil); toast('Copied – paste it in the WhatsApp group'); } catch { text.select(); document.execCommand('copy'); toast('Copied'); }
    } }, 'Copy for WhatsApp (Tamil)');
    const wa = h('a', { class: 'btn', href: `https://wa.me/?text=${encodeURIComponent(p.tamil)}`, target: '_blank', rel: 'noopener' }, 'Open in WhatsApp');
    const b = state.bill;
    const sendBtn = canSend && b && b.canSend && !locked()
      ? h('button', { class: 'btn primary', type: 'button', disabled: state.dirty || !p.saved, title: state.dirty || !p.saved ? 'Save the plan first' : 'Sends this week\'s plan to Manager – Fleet → Sr. Manager – Admin → Factory Head', onclick: sendPlan }, b.stage === 'Rejected' ? 'Send again to approve' : 'Send to approve')
      : null;
    const tools = h('div', { class: 'tbl-tools dp-tools' },
      locked() ? null : h('button', { class: 'btn', type: 'button', onclick: openLeave }, 'Driver on leave'),
      locked() ? null : h('button', { class: 'btn', type: 'button', onclick: openCounts }, 'Drivers needed'),
      locked() ? null : h('button', { class: 'btn', type: 'button', title: 'Works the plan out again from the latest trips; your hand changes, leave and drivers-needed numbers stay', onclick: async () => {
        const m = manualRows().length;
        if (await confirmDialog('Re-plan from latest trips?', `Duties not changed by hand are worked out again from the trips${m ? `; your ${m} hand change${m === 1 ? '' : 's'} stay` : ''}${leaves().length ? ', leave stays' : ''}.`, 'Re-plan')) replan('Re-planned – remember to save');
      } }, 'Re-plan from latest trips'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', type: 'button', onclick: () => printPlan(p) }, 'Print / Save as PDF'),
      canSave && !locked() ? h('button', { class: `btn${state.dirty || !p.saved ? ' primary' : ''}`, type: 'button', onclick: savePlan }, state.dirty ? 'Save changes' : p.saved ? 'Saved' : 'Save plan') : null,
      sendBtn);
    const approvalLine = b && b.stage !== 'None'
      ? h('div', { class: `status${b.stage === 'Rejected' ? ' error' : ''}`, role: 'status' },
        h('b', {}, 'Approval: '), b.stageText,
        b.steps.filter((x) => x.state === 'approved').map((x) => ` · ✓ ${x.by} (${formatDateTime(x.at)})`).join(''),
        b.stage === 'Rejected' && b.rejected ? ` – sent back by ${b.rejected.by}: ${b.rejected.reason}. Change the plan, save, then send again.` : '',
        locked() ? (b.stage === 'Approved' ? ' – approved; the plan is locked (an Admin can reopen it).' : ' – locked while it is with the approvers.') : '')
      : null;
    const groups = groupLeaves();
    mount(body,
      h('p', { class: 's' }, `Week ${formatDate(p.week)} – ${formatDate(p.end)} (Monday – Saturday) · trips up to ${formatDate(p.asOf)}.`),
      approvalLine,
      p.saved && !state.dirty && !locked() ? h('p', { class: 'status' }, `This is the saved plan${p.changedBy && p.changedBy.length ? ` (by ${p.changedBy.join(', ')})` : ''}. Change it below, or re-plan from the latest trips.`) : null,
      state.dirty ? h('p', { class: 'status warn-note' }, 'Changes not saved yet – press "Save changes".') : null,
      swapping ? h('p', { class: 'status' }, `Swap: ${swapping.Driver_Name} (${swapping.dutyName}, ${formatDate(swapping.date)}) – now press "Swap here" on the other duty.`) : null,
      groups.length ? h('p', { class: 's' }, h('b', {}, 'On leave: '), groups.map((g) => `${g.name} (${g.days})`).join(' · ')) : null,
      h('h2', { class: 'sec-title' }, 'Duty plan', h('small', {}, ' scrap lunch 1 · Friday Namaz 4 · evening GRT WH 3 · IW WH 2')),
      tools,
      h('div', { class: 'tbl-wrap' }, tbl),
      h('div', { class: 'two-cards' },
        h('div', { class: 'card' }, h('h2', {}, 'Message for the group', h('small', {}, ' Tamil')), text, h('div', { class: 'tbl-tools' }, copy, wa)),
        h('div', { class: 'card' }, h('h2', {}, 'Drivers on duty this week'), h('div', { class: 'tbl-wrap' }, sum))),
      h('p', { class: 'note' }, 'Only drivers with Driver type = Bus in Masters › Drivers are planned. Priority 1 = the least bus KM this month (lowest third of drivers). Priority 2 = back after 3 or more days without trips, or no bus the day before. Within a priority, fewer duties this week first, then lower KM. One duty a day per driver unless there are not enough drivers. Buses: the day\'s bus allocation, else the bus the driver used most in the last 30 days. Change, Swap, leave and drivers-needed changes are kept when you re-plan, and saved with the plan.'));
  }

  async function savePlan() {
    const p = state.p;
    const manual = manualRows().length;
    if (!await confirmDialog(p.saved ? 'Save the changes?' : 'Save this week\'s plan?',
      `Saves ${formatNumber(p.rows.length)} duties${manual ? ` (${manual} changed by hand)` : ''}${leaves().length ? ' and the leave days' : ''} for ${formatDate(p.week)} – ${formatDate(p.end)} to the Duty_Allocations sheet.${p.saved ? ' The plan saved earlier for this week is replaced.' : ''}`, 'Save')) return;
    try { const r = await api.post('/api/v1/duty-plan/save', { week: p.week, rows: p.rows, leaves: leaves() }); toast(`Saved ${formatNumber(r.saved)} duties`); load(); } catch (err) { toast(err.message, 'bad'); }
  }

  async function sendPlan() {
    if (!await confirmDialog('Send this week\'s plan to approve?', `The plan for ${formatDate(state.p.week)} – ${formatDate(state.p.end)} goes to Manager – Fleet, then Sr. Manager – Admin, then the Factory Head. It cannot be changed while it is with them.`, 'Send')) return;
    try {
      const out = await api.post('/api/v1/bills/send', { module: 'duties', month: state.week });
      toast(`Sent to ${out.waitingFor}`);
      window.dispatchEvent(new Event('otms:approvals-changed'));
      load();
    } catch (err) { toast(err.message, 'bad'); }
  }

  /**
   * Printed plan (27 Dec 2026: compact, so the week and the sign-off fit on one sheet): one row per day and duty,
   * with that duty's drivers – name, Emp Id and bus – in one cell; day and date shown once per day.
   */
  async function printPlan(p) {
    const groups = groupLeaves();
    const lines = [];
    for (const r of p.rows) {
      const last = lines[lines.length - 1];
      if (last && last.date === r.date && last.duty === r.dutyTa) last.list.push(r);
      else lines.push({ date: r.date, day: `${r.dayTa} (${r.day})`, duty: r.dutyTa, list: [r] });
    }
    const who = (r) => h('span', { class: 'dp-who' }, h('b', {}, r.manual ? `${r.Driver_Name} *` : r.Driver_Name), r.Employee_ID ? ` ${r.Employee_ID}` : '', r.Vehicle_No ? ` · ${r.Vehicle_No}` : '');
    const sep = () => h('span', { class: 'dp-sep' }, ' | ');
    await printTable({
      title: 'வாராந்திர சிறப்பு பணி ஒதுக்கீடு – Weekly Special Duty Allocation', landscape: true, file: `OTMS Duty Plan ${p.week}`, bill: { module: 'duties', month: p.week },
      info: [['வாரம் / Week', `${formatDate(p.week)} – ${formatDate(p.end)}`], ['பணிகள் / Duties', formatNumber(p.rows.length)], ...(groups.length ? [['விடுப்பு / Leave', groups.map((g) => `${g.name} (${g.days})`).join(', ')]] : [])],
      head: [['நாள் / Day'], ['தேதி / Date'], ['பணி / Duty'], ['எண் / No.', true], ['ஓட்டுநர் · Emp Id · பேருந்து / Driver · Emp Id · Bus']],
      rows: lines.map((l, i) => {
        const first = i === 0 || lines[i - 1].date !== l.date;
        return [first ? l.day : '', first ? formatDate(l.date) : '', l.duty, formatNumber(l.list.length), l.list.flatMap((r, j) => (j ? [sep(), who(r)] : [who(r)]))];
      }),
      notes: ['Priority: least bus KM this month first, then drivers back after 3+ days off or without a bus the day before.', ...(p.rows.some((r) => r.manual) ? ['* changed by hand'] : [])],
    });
  }


  const setWeek = async (w) => {
    if (state.dirty && !await confirmDialog('Leave without saving?', 'The changes to this week are not saved yet.', 'Leave')) { weekInput.value = state.week; return; }
    state.week = w; weekInput.value = w; load();
  };
  weekInput.addEventListener('change', () => { if (weekInput.value) setWeek(mondayOf(weekInput.value)); });
  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'fbar' }, h('label', {}, h('b', {}, 'Week of '), weekInput),
      h('button', { class: 'btn small', type: 'button', onclick: () => setWeek(mondayOf(today)) }, 'This week'),
      h('button', { class: 'btn small', type: 'button', onclick: () => setWeek(mondayOf(addDays(today, 7))) }, 'Next week'))),
    body);
  await load();
}
