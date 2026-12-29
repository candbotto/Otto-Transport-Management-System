import { h, mount, formatNumber, formatDate, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { reportButtons } from './report.out.js';
import { money, tiles, pager, toast } from './expense.parts.js';
import { howBox } from '../core/insight.js';

/**
 * Reports › Entry tracking (29 Dec 2026): every transport entry, vehicle by vehicle, with its latest approval status.
 * Super Admin and Admin only (reports:read). Click a vehicle for every entry behind its counts.
 */
const STATUS_PILL = { Approved: 'good', Rejected: 'bad', Pending: 'warn', 'Not in approval': 'muted' };
const pill = (s) => h('span', { class: `pill ${STATUS_PILL[s] || 'muted'}` }, s);
const pct = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(1)}%`);
const ymd = (d) => d.toISOString().slice(0, 10);
const monthName = (iso) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function ranges() {
  const today = todayIst();
  const [y, m] = today.split('-').map(Number);
  return {
    current: [`${today.slice(0, 8)}01`, today],
    previous: [ymd(new Date(Date.UTC(y, m - 2, 1))), ymd(new Date(Date.UTC(y, m - 1, 0)))],
  };
}
/** "December 2026", "November 2026 | December 2026", or "5 Nov 2026 – 20 Dec 2026". */
function periodLabel(from, to) {
  const whole = (a, b) => a.slice(8) === '01' && (b === todayIst() || b === ymd(new Date(Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)), 0))));
  if (!whole(from, to)) return `${formatDate(from)} – ${formatDate(to)}`;
  const months = [];
  for (let d = new Date(`${from.slice(0, 7)}-01T00:00:00Z`); ymd(d) <= to; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(monthName(ymd(d)));
  return months.length <= 3 ? months.join(' | ') : `${months[0]} – ${months[months.length - 1]}`;
}

/** Approved / rejected / pending as one thin bar. */
function statusBar(r) {
  if (!r.inApproval) return h('span', { class: 's' }, 'No approval step');
  const w = (n) => `${(n / r.inApproval) * 100}%`;
  return h('span', { class: 'track-bar', title: `Approved ${pct(r.approvedPct)} · Rejected ${pct(r.rejectedPct)} · Pending ${pct(r.pendingPct)}` },
    h('i', { class: 'ok', style: { width: w(r.Approved) } }), h('i', { class: 'no', style: { width: w(r.Rejected) } }), h('i', { class: 'wait', style: { width: w(r.Pending) } }));
}

export async function renderTracking(outlet) {
  const R = ranges();
  const state = { pick: 'current', from: R.current[0], to: R.current[1], search: '', vehicle: null, module: '', status: '', day: '', page: 1 };
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const body = h('div');
  const label = h('div', { class: 'track-period' });

  // Period: Current month | Previous month | Custom date range (3 choices → buttons).
  const fromIn = h('input', { type: 'date', value: state.from, max: todayIst(), onchange: (e) => { state.from = e.target.value; load(); } });
  const toIn = h('input', { type: 'date', value: state.to, max: todayIst(), onchange: (e) => { state.to = e.target.value; load(); } });
  const dates = h('div', { class: 'f-dates', hidden: true }, h('label', {}, h('b', {}, 'From '), fromIn), h('label', {}, h('b', {}, 'To '), toIn));
  const btns = [['current', 'Current month'], ['previous', 'Previous month'], ['custom', 'Custom date range']].map(([k, t]) => h('button', {
    type: 'button', class: 'seg-btn', 'data-k': k,
    onclick: () => {
      state.pick = k;
      if (R[k]) [state.from, state.to] = R[k];
      fromIn.value = state.from; toIn.value = state.to;
      load();
    },
  }, t));
  const search = h('input', { type: 'search', placeholder: 'Search vehicle number', 'aria-label': 'Search vehicle number',
    oninput: (e) => { state.search = e.target.value.trim().toUpperCase().replace(/\s+/g, ''); if (!state.vehicle) draw(); } });

  let data = null; // last summary
  let detail = null; // last vehicle detail
  let seq = 0;
  async function load() {
    btns.forEach((b) => b.classList.toggle('on', b.dataset.k === state.pick));
    dates.hidden = state.pick !== 'custom';
    if (state.from > state.to) { toast('From date is after To date', 'warn'); return; }
    label.textContent = periodLabel(state.from, state.to);
    const mine = ++seq;
    busy.hidden = false;
    try {
      const q = new URLSearchParams({ from: state.from, to: state.to });
      if (state.vehicle) {
        q.set('vehicle', state.vehicle);
        const res = await api.get(`/api/v1/reports/entry-tracking/vehicle?${q}`);
        if (mine !== seq) return;
        detail = res;
      } else {
        const res = await api.get(`/api/v1/reports/entry-tracking?${q}`);
        if (mine !== seq) return;
        data = res;
      }
      draw();
    } catch (err) { if (mine === seq) { mount(body, h('div', { class: 'status error' }, err.message)); toast(err.message, 'bad'); } } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw() { mount(body, state.vehicle ? vehicleView() : summaryView()); }

  function summaryView() {
    const t = data.totals;
    const list = data.vehicles.filter((v) => !state.search || v.vehicleNo.toUpperCase().replace(/\s+/g, '').includes(state.search));
    const box = h('div', { class: 'tiles' });
    tiles(box, [
      ['Vehicles with entries', formatNumber(data.vehicles.length), `${formatNumber(t.total)} entries in all`],
      ['Approved', pct(t.approvedPct), `${formatNumber(t.Approved)} of ${formatNumber(t.inApproval)} in approval`],
      ['Rejected', pct(t.rejectedPct), `${formatNumber(t.Rejected)} entries`],
      ['Pending', pct(t.pendingPct), `${formatNumber(t.Pending)} entries`],
      ['Not in approval', formatNumber(t['Not in approval']), 'trips, fuel, FASTag … – no approval step'],
    ]);
    const mods = data.modules;
    const head = h('tr', {}, h('th', {}, 'Vehicle'), h('th', {}, 'Type'), h('th', { class: 'num' }, 'Entries'), mods.map((m) => h('th', { class: 'num' }, m.label)),
      h('th', { class: 'num' }, 'Approved'), h('th', { class: 'num' }, 'Rejected'), h('th', { class: 'num' }, 'Pending'), h('th', { class: 'num' }, 'Not in approval'),
      h('th', { class: 'num' }, 'Approved %'), h('th', { class: 'num' }, 'Rejected %'), h('th', { class: 'num' }, 'Pending %'), h('th', {}, 'Status'));
    const n = (v, cls) => h('td', { class: 'num' }, v ? h('span', { class: cls || '' }, formatNumber(v)) : h('span', { class: 's' }, '0'));
    const rows = list.map((v) => h('tr', {},
      h('td', {}, h('button', { class: 'link', title: 'Every entry of this vehicle', onclick: () => { state.vehicle = v.vehicleId || v.vehicleNo; state.module = ''; state.status = ''; state.day = ''; state.page = 1; load(); } }, h('b', {}, v.vehicleNo)),
        v.inMaster ? null : h('span', { class: 's' }, ' not in master')),
      h('td', {}, v.vehicleType || h('span', { class: 's' }, '—')),
      h('td', { class: 'num' }, h('b', {}, formatNumber(v.total))),
      mods.map((m) => n(v.modules[m.key])),
      n(v.Approved, 'ok-text'), n(v.Rejected, 'bad-text'), n(v.Pending, 'warn-text'), n(v['Not in approval']),
      h('td', { class: 'num' }, pct(v.approvedPct)), h('td', { class: 'num' }, pct(v.rejectedPct)), h('td', { class: 'num' }, pct(v.pendingPct)),
      h('td', {}, statusBar(v))));
    const foot = list.length ? h('tr', { class: 'total' }, h('td', {}, 'Total'), h('td', {}), h('td', { class: 'num' }, formatNumber(list.reduce((a, v) => a + v.total, 0))),
      mods.map((m) => h('td', { class: 'num' }, formatNumber(list.reduce((a, v) => a + v.modules[m.key], 0)))),
      ['Approved', 'Rejected', 'Pending', 'Not in approval'].map((s) => h('td', { class: 'num' }, formatNumber(list.reduce((a, v) => a + v[s], 0)))),
      h('td', { colspan: 4 })) : null;
    return [box,
      h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Vehicle-wise entries and approval status', h('small', {}, ' pending and rejected first · click a vehicle for its entries')), search),
      h('div', { class: 'tbl-wrap scroll' }, h('table', { class: 'track-table' }, h('thead', {}, head),
        h('tbody', {}, list.length ? rows : h('tr', {}, h('td', { colspan: 12 + mods.length, class: 'empty' }, state.search ? 'No vehicle matches the search.' : 'No vehicle has entries in this period.')), foot))),
      data.noVehicle ? h('p', { class: 'note' }, `${formatNumber(data.noVehicle)} entr${data.noVehicle === 1 ? 'y has' : 'ies have'} no vehicle and ${data.noVehicle === 1 ? 'is' : 'are'} not shown.`) : null,
      howBox([['Status', 'latest status of each entry, counted once'], ['Maintenance, Overtime', 'job card / OT approval first; once approved, the monthly bill'], ['Food, Cleaning', 'the monthly bill of that month'],
        ['Monthly bill', 'Approved → Approved · Sent back → Rejected · waiting or not sent → Pending'], ['Up to Nov 2026', 'Approved – paid before approvals started in OTMS'], ['Not in approval', 'Trips, Fuel, FASTag, tyres, other expenses, accidents, breakdowns (no approval step)'],
        ['Approved %', 'approved ÷ (approved + rejected + pending)'], 'Battery / tyre = Tyre register + maintenance bills for tyres or batteries (not counted twice).'])];
  }

  function vehicleView() {
    const d = detail;
    const back = h('button', { class: 'btn', type: 'button', onclick: () => { state.vehicle = null; state.page = 1; load(); } }, '← All vehicles');
    const mods = [...new Set(d.rows.map((r) => r.moduleName))].sort();
    const modSel = h('select', { 'aria-label': 'Module', onchange: (e) => { state.module = e.target.value; state.page = 1; draw(); } },
      h('option', { value: '' }, 'All modules'), mods.map((m) => h('option', { value: m, selected: state.module === m }, m)));
    const stSel = h('select', { 'aria-label': 'Approval status', onchange: (e) => { state.status = e.target.value; state.page = 1; draw(); } },
      h('option', { value: '' }, 'All statuses'), ['Approved', 'Rejected', 'Pending', 'Not in approval'].map((s) => h('option', { value: s, selected: state.status === s }, s)));
    const dayIn = h('input', { type: 'date', 'aria-label': 'Date', value: state.day, min: d.from, max: d.to, onchange: (e) => { state.day = e.target.value; state.page = 1; draw(); } });
    const list = d.rows.filter((r) => (!state.module || r.moduleName === state.module) && (!state.status || r.status === state.status) && (!state.day || r.date === state.day));
    const per = 10; const pages = Math.max(1, Math.ceil(list.length / per));
    if (state.page > pages) state.page = pages;
    const show = list.slice((state.page - 1) * per, state.page * per);
    const t = d.totals;
    const box = h('div', { class: 'tiles' });
    tiles(box, [
      ['Entries', formatNumber(t.total), `${formatNumber(t.inApproval)} in approval`],
      ['Approved', pct(t.approvedPct), `${formatNumber(t.Approved)} entries`],
      ['Rejected', pct(t.rejectedPct), `${formatNumber(t.Rejected)} entries`],
      ['Pending', pct(t.pendingPct), `${formatNumber(t.Pending)} entries`],
    ]);
    const cols = ['Entry date', 'Module', 'Reference ID', 'Entered by', 'Amount', 'Approval status', 'Approved / rejected by', 'Approval date', 'Rejection reason'];
    const pagerEl = h('div', { class: 'pager' });
    pager(pagerEl, { page: state.page, pages, total: list.length, noun: 'entries', go: (p) => { state.page = p; draw(); } });
    // The printed / Excel copy carries every filtered entry, not only this page.
    const tableOf = (items) => h('div', { class: 'tbl-wrap scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, cols.map((c, i) => h('th', { class: i === 4 ? 'num' : null }, c)))),
      h('tbody', {}, items.length ? items.map((r) => h('tr', {},
        h('td', { class: 'nowrap' }, formatDate(r.date)),
        h('td', {}, r.moduleName, r.source !== r.moduleName ? h('div', { class: 's' }, r.source) : null),
        h('td', { class: 'nowrap' }, r.id || '—'),
        h('td', {}, r.enteredBy || '—'),
        h('td', { class: 'num' }, r.amount === null ? '—' : money(r.amount)),
        h('td', {}, pill(r.status), r.note ? h('div', { class: 's' }, r.note) : null),
        h('td', {}, r.by || '—'),
        h('td', { class: 'nowrap' }, r.at ? formatDate(r.at) : '—'),
        h('td', {}, r.reason || '—'))) : h('tr', {}, h('td', { colspan: cols.length, class: 'empty' }, 'No entries match these filters.')))));
    const printable = h('div', { hidden: true, 'data-print': 'all' }, tableOf(list));
    return [
      h('div', { class: 'tbl-tools' }, back, h('h2', { class: 'sec-title grow' }, d.vehicleNo, h('small', {}, ` ${d.vehicleType || ''} · every entry in the period`))),
      box,
      h('div', { class: 'filters track-filters' }, h('label', {}, h('b', {}, 'Module '), modSel), h('label', {}, h('b', {}, 'Status '), stSel), h('label', {}, h('b', {}, 'Date '), dayIn),
        state.module || state.status || state.day ? h('button', { class: 'btn', type: 'button', onclick: () => { state.module = ''; state.status = ''; state.day = ''; state.page = 1; draw(); } }, 'Clear') : null),
      h('div', { class: 'screen-only' }, tableOf(show), pagerEl),
      printable,
    ];
  }

  // Excel and PDF of what is on screen (the detail exports every filtered entry, not one page).
  const exportRoot = () => {
    const copy = body.cloneNode(true);
    copy.querySelectorAll('.screen-only, .pager, .tbl-tools button, input, select, details').forEach((el) => el.remove());
    copy.querySelectorAll('[data-print]').forEach((el) => { el.hidden = false; });
    return copy;
  };
  const buttons = reportButtons(exportRoot, () => ({
    title: state.vehicle && detail ? `Entry tracking – ${detail.vehicleNo}` : 'Entry tracking',
    period: periodLabel(state.from, state.to),
    file: `Entry tracking ${state.vehicle && detail ? `${detail.vehicleNo} ` : ''}${state.from} to ${state.to}`,
  })).filter((b) => ['Download Excel', 'PDF'].includes(b.textContent));

  mount(outlet,
    h('header', { class: 'filter-bar' }, h('div', { class: 'fbar' }, h('div', { class: 'seg', role: 'group', 'aria-label': 'Report period' }, btns), dates)),
    label,
    h('div', { class: 'tbl-tools report-out' }, h('span', { class: 'grow' }), ...buttons),
    busy, body);
  return load();
}
