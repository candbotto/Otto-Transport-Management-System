import { h, mount, formatNumber, formatDate, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import { toast } from './expense.parts.js';
import { printTable } from './report.out.js';

/**
 * Daily entry › Duty plan (26 Dec 2026). The week's special duties for bus drivers, worked out from the trip
 * entries: Scrap loadman lunch (1 a day), Friday Namaz (4 on Friday), evening warehouse pickup GRT WH (3) and IW WH (2).
 * Priority 1 = least bus KM this month; priority 2 = back after 3+ days off, or no bus the day before.
 * The plan can be copied as a Tamil WhatsApp message, printed (Tamil, landscape) and saved to Duty_Allocations.
 */
const addDays = (iso, n) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + n)).toISOString().slice(0, 10);
const dow = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const mondayOf = (iso) => addDays(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
const PRI = { 1: ['good', 'P1 · low KM'], 2: ['warn', 'P2 · rested'], 3: ['muted', 'Rotation'] };

export async function render(outlet) {
  const today = todayIst();
  const state = { week: mondayOf(addDays(today, 7)), plan: null, saved: null };
  const weekInput = h('input', { type: 'date', value: state.week, 'aria-label': 'Week (any day of it)' });
  weekInput.addEventListener('change', () => { if (weekInput.value) { state.week = mondayOf(weekInput.value); weekInput.value = state.week; load(); } });
  const body = h('div', {});
  const canSave = auth.can ? auth.can('duties:create') : true;

  async function load() {
    mount(body, h('div', { class: 'progress' }, h('div', { class: 'bar' })));
    try {
      const [plan, saved] = await Promise.all([api.get(`/api/v1/duty-plan?week=${state.week}`), api.get(`/api/v1/duty-plan/saved?week=${state.week}`)]);
      state.plan = plan; state.saved = saved;
      draw();
    } catch (err) { mount(body, h('div', { class: 'status error' }, err.message)); toast(err.message, 'bad'); }
  }

  function draw() {
    const p = state.plan;
    const days = [...new Set(p.rows.map((r) => r.date))];
    const tbl = h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Day', 'Duty', 'Driver', 'Emp no', 'Bus', 'Priority', 'Why'].map((x) => h('th', {}, x)))),
      h('tbody', {}, days.flatMap((d) => p.rows.filter((r) => r.date === d).map((r, i, all) => h('tr', {},
        i === 0 ? h('td', { rowspan: all.length }, h('b', {}, `${r.day}`), h('div', { class: 's' }, `${r.dayTa} · ${formatDate(d)}`)) : null,
        h('td', {}, r.dutyName, h('div', { class: 's' }, r.dutyTa)), h('td', {}, h('b', {}, r.Driver_Name)), h('td', {}, r.Employee_ID || '—'),
        h('td', {}, r.Vehicle_No || '—'), h('td', {}, h('span', { class: `pill ${PRI[r.priority][0]}` }, PRI[r.priority][1])), h('td', { class: 's' }, r.reason))))));
    const sum = h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, ['Driver', 'Emp no', 'Bus KM this month', 'Priority', 'Duties this week'].map((x, i) => h('th', { class: i >= 2 && i !== 3 ? 'num' : '' }, x)))),
      h('tbody', {}, p.summary.map((x) => h('tr', {}, h('td', {}, h('b', {}, x.Driver_Name)), h('td', {}, x.Employee_ID || '—'), h('td', { class: 'num' }, formatNumber(x.monthKm)),
        h('td', {}, h('span', { class: `pill ${PRI[x.priority][0]}` }, PRI[x.priority][1])), h('td', { class: 'num' }, formatNumber(x.duties))))));
    const text = h('textarea', { rows: 14, readonly: true, class: 'tamil-text', 'aria-label': 'Tamil message' }, p.tamil);
    const copy = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(p.tamil); toast('Copied – paste it in the WhatsApp group'); } catch { text.select(); document.execCommand('copy'); toast('Copied'); }
    } }, 'Copy for WhatsApp (Tamil)');
    const wa = h('a', { class: 'btn', href: `https://wa.me/?text=${encodeURIComponent(p.tamil)}`, target: '_blank', rel: 'noopener' }, 'Open in WhatsApp');
    const print = h('button', { class: 'btn', type: 'button', onclick: () => printPlan(p) }, 'Print / Save as PDF');
    const save = canSave ? h('button', { class: 'btn', type: 'button', onclick: async () => {
      if (!await confirmDialog('Save this week\'s plan?', `Saves ${formatNumber(p.rows.length)} duties for ${formatDate(p.week)} – ${formatDate(p.end)} to the Duty_Allocations sheet.${state.saved ? ' The plan saved earlier for this week is replaced.' : ''}`, 'Save')) return;
      try { const r = await api.post('/api/v1/duty-plan/save', { week: p.week, rows: p.rows }); toast(`Saved ${formatNumber(r.saved)} duties`); load(); } catch (err) { toast(err.message, 'bad'); }
    } }, state.saved ? 'Save again (replace)' : 'Save plan') : null;
    mount(body,
      h('p', { class: 's' }, `Week ${formatDate(p.week)} – ${formatDate(p.end)} (Monday – Saturday) · worked out from bus trips up to ${formatDate(p.asOf)}.`),
      state.saved ? h('p', { class: 'status' }, `A plan for this week was saved (${formatNumber(state.saved.rows.length)} duties). Below is the plan worked out from today's data; save again to replace it.`) : null,
      h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Duty plan', h('small', {}, ' scrap lunch 1 · Friday Namaz 4 · evening GRT WH 3 · IW WH 2')), print, save),
      h('div', { class: 'tbl-wrap' }, tbl),
      h('div', { class: 'two-cards' },
        h('div', { class: 'card' }, h('h2', {}, 'Message for the group', h('small', {}, ' Tamil')), text, h('div', { class: 'tbl-tools' }, copy, wa)),
        h('div', { class: 'card' }, h('h2', {}, 'Drivers on duty this week'), h('div', { class: 'tbl-wrap' }, sum))),
      h('p', { class: 'note' }, 'Only drivers with Driver type = Bus in Masters › Drivers are planned. Priority 1 = the least bus KM this month (lowest third of drivers). Priority 2 = back after 3 or more days without trips, or no bus the day before. Within a priority, fewer duties this week first, then lower KM. One duty a day per driver unless there are not enough drivers. Buses: the day\'s bus allocation, else the bus the driver used most in the last 30 days.'));
  }

  async function printPlan(p) {
    await printTable({
      title: 'வாராந்திர சிறப்பு பணி ஒதுக்கீடு – Weekly Special Duty Allocation', landscape: true, file: `OTMS Duty Plan ${p.week}`,
      info: [['வாரம் / Week', `${formatDate(p.week)} – ${formatDate(p.end)}`]],
      head: [['S.No', true], ['நாள் / Day'], ['தேதி / Date'], ['பணி / Duty'], ['ஓட்டுநர் / Driver'], ['Emp Id'], ['பேருந்து / Bus']],
      rows: p.rows.map((r, i) => [String(i + 1), `${r.dayTa} (${r.day})`, formatDate(r.date), r.dutyTa, r.Driver_Name, r.Employee_ID || '', r.Vehicle_No || '']),
      notes: ['Priority: least bus KM this month first, then drivers back after 3+ days off or without a bus the day before.'],
    });
  }

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'fbar' }, h('label', {}, h('b', {}, 'Week of '), weekInput),
      h('button', { class: 'btn small', type: 'button', onclick: () => { state.week = mondayOf(today); weekInput.value = state.week; load(); } }, 'This week'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { state.week = mondayOf(addDays(today, 7)); weekInput.value = state.week; load(); } }, 'Next week'))),
    body);
  await load();
}
