import { h, mount, clear, toast, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { wireVehicleDriver } from '../core/vehicle-driver.js';
import { viewButton } from './entry.view.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { autoLatestMonth, filterBar, downloadCsv, linkParams } from './expense.parts.js';
import { searchable } from '../core/searchselect.js';

const PAGE = 15;
const OTHER = '__other__';

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const monthStart = () => `${todayIst().slice(0, 8)}01`;
const DEADLINE = { Morning: '09:10', Evening: '17:50' };
/** "17:50" → "5:50 PM" */
const to12 = (t) => { const m = /^(\d{2}):(\d{2})$/.exec(t || ''); if (!m) return ''; const hr = Number(m[1]); return `${hr % 12 || 12}:${m[2]} ${hr < 12 ? 'AM' : 'PM'}`; };
const seatsOf = (cap) => { const m = /^\s*(\d{1,3})/.exec(String(cap ?? '')); return m ? Number(m[1]) : null; };
/**
 * Same rule as the server (corrected 23 Dec 2026): Morning routes END at the factory ("ANAGAPUTHUR TO OTTO FACTORY"),
 * Evening routes START there ("OTTO FACTORY TO ANAGAPUTHUR"). A route that does neither (e.g. "NEW SITE TO BUS SITE")
 * is offered in both shifts.
 */
const FACTORY = /\b(OTTO|FACTORY)\b/i;
function routeShift(r) {
  const parts = String((r && r.Route_Name) || '').toUpperCase().split(/\s+TO\s+/);
  if (parts.length < 2) return '';
  const f = FACTORY.test(parts[0]);
  const t = FACTORY.test(parts[parts.length - 1]);
  if (t && !f) return 'Morning';
  if (f && !t) return 'Evening';
  return '';
}
const inShift = (r, sh) => { const s = routeShift(r); return !s || s === sh; };
/**
 * Type-to-search route box: shows routes whose name starts with, has a word starting with,
 * or contains what is typed (in that order). A name not in the list is kept as typed.
 */
function routeSearch({ id, routeId, routeName }) {
  let list = [];
  let picked = routeId ? { Route_ID: routeId, Route_Name: routeName } : null;
  let active = -1;
  let shown = [];
  const input = h('input', { id, type: 'text', class: 'upper', autocomplete: 'off', placeholder: 'Choose the shift first', value: routeName || '', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': `${id}-list` });
  const box = h('ul', { class: 'combo-list', id: `${id}-list`, role: 'listbox', hidden: true });
  const hint = h('div', { class: 's' });
  const norm = (x) => String(x || '').toUpperCase().replace(/\s+/g, ' ').trim();
  function rank(q) {
    if (!q) return list.slice(0, 50);
    const starts = []; const word = []; const any = [];
    for (const r of list) {
      const n = norm(r.Route_Name);
      if (n.startsWith(q)) starts.push(r);
      else if (n.split(' ').some((w) => w.startsWith(q)) || n.includes(` ${q}`)) word.push(r);
      else if (n.includes(q)) any.push(r);
    }
    return [...starts, ...word, ...any].slice(0, 50);
  }
  function mark(name, q) {
    const n = String(name); const i = q ? norm(n).indexOf(q) : -1;
    return i < 0 ? n : [n.slice(0, i), h('b', {}, n.slice(i, i + q.length)), n.slice(i + q.length)];
  }
  function showHint() {
    const typed = norm(input.value);
    if (input.disabled) hint.textContent = 'Choose the shift first.';
    else if (picked) hint.textContent = '';
    else if (typed) hint.textContent = 'Not in the route master – it will be saved as typed. Pick from the list to link it.';
    else hint.textContent = 'Type part of the route name, e.g. "AVA" for AVADI. Required for Regular Route trips.';
  }
  function open() {
    const q = norm(input.value);
    shown = rank(q);
    clear(box);
    if (!shown.length) box.appendChild(h('li', { class: 'empty' }, q ? 'No matching route – it will be saved as typed' : 'No routes for this shift'));
    shown.forEach((r, i) => box.appendChild(h('li', {
      role: 'option', class: i === active ? 'active' : '', 'aria-selected': String(i === active),
      onmousedown: (e) => { e.preventDefault(); choose(r); },
    }, mark(r.Route_Name, q))));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function close() { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
  function choose(r) { picked = { Route_ID: r.Route_ID, Route_Name: r.Route_Name }; input.value = r.Route_Name; close(); showHint(); input.dispatchEvent(new Event('change')); }
  function exactMatch() {
    const q = norm(input.value);
    const hit = q && list.filter((r) => norm(r.Route_Name) === q);
    if (hit && hit.length) picked = { Route_ID: hit[0].Route_ID, Route_Name: hit[0].Route_Name };
  }
  input.addEventListener('input', () => { picked = null; active = -1; open(); showHint(); });
  input.addEventListener('focus', () => { if (!input.disabled) open(); });
  input.addEventListener('blur', () => { setTimeout(close, 120); if (!picked) exactMatch(); showHint(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (box.hidden) open();
      if (!shown.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      [...box.children].forEach((li, i) => { li.classList.toggle('active', i === active); li.setAttribute('aria-selected', String(i === active)); });
      box.children[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && !box.hidden) {
      if (active >= 0 && shown[active]) { e.preventDefault(); choose(shown[active]); } else if (shown.length === 1) { e.preventDefault(); choose(shown[0]); } else close();
    } else if (e.key === 'Escape' && !box.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
  });
  return {
    el: h('div', { class: 'combo' }, input, box),
    hint,
    input,
    setList(next, shift) {
      list = next;
      input.disabled = !shift;
      input.placeholder = shift ? `Type to search ${shift.toLowerCase()} routes…` : 'Choose the shift first';
      if (picked && !list.some((r) => r.Route_ID === picked.Route_ID)) { picked = null; input.value = ''; }
      showHint();
      if (!box.hidden) open(); // shift changed while the list was open: show the new shift's routes
    },
    value() {
      if (!picked) exactMatch();
      return picked ? { Route_ID: picked.Route_ID, Route_Name: picked.Route_Name } : { Route_ID: '', Route_Name: input.value.trim().toUpperCase() };
    },
  };
}

const loadPill = (r) => {
  if (r.Load_Status === 'Overloaded') return h('span', { class: 'status-red', title: `${r.Employees_Travelled} passengers for ${r.Seating_Capacity} seats` }, `Overloaded +${r.Excess_Passengers}`);
  if (r.Load_Status) return h('span', { class: 'pill good' }, 'Within capacity');
  return h('span', { class: 's', title: r.Seating_Capacity ? 'Passengers not entered' : 'Seats not set in the vehicle master' }, '—');
};
const timeCell = (t) => (t ? [h('b', {}, t), h('div', { class: 's' }, to12(t))] : h('span', { class: 's' }, '—'));
const arrivalPill = (r) => {
  if (r.Arrival_Status === 'Late') {
    return h('span', { class: 'status-red', title: `Reached ${to12(r.Factory_Reach_Time)} – ${r.Minutes_Late} min after ${to12(DEADLINE[r.Shift])}` }, `Late ${r.Minutes_Late} min`);
  }
  if (r.Arrival_Status === 'On time') return h('span', { class: 'pill good' }, 'On time');
  return h('span', { class: 's' }, 'No time');
};
const km = (v) => (v === '' || v === null || v === undefined ? '' : formatNumber(v));

/**
 * Trips: filtered list (server-side, 26k+ rows), totals, add/edit with the
 * no-duplicate rule explained, CSV export, and the one-time import of old trips.
 */
export async function render(outlet) {
  const can = {
    create: auth.can('trips:create'), update: auth.can('trips:update'),
    delete: auth.can('trips:delete'), manage: auth.can('trips:manage'),
  };
  // The first page of trips (this month, no filters) is asked for together with the lists below (27 Dec 2026).
  const firstQuery = new URLSearchParams({ from: monthStart(), to: todayIst(), page: '1', pageSize: String(PAGE), sort: 'entered' }).toString();
  let prefetched = api.get(`/api/v1/trips?${firstQuery}`, { full: true }).catch(() => null);
  const [vehicles, drivers, routes] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []),
    api.get('/api/v1/drivers?active=1').catch(() => []),
    api.get('/api/v1/routes?active=1').catch(() => []),
  ]);
  const activeVehicles = vehicles.filter((v) => v.Status !== 'Inactive');
  const state = { from: monthStart(), to: todayIst(), vehicle: '', driver: '', route: '', type: '', shift: '', arrival: '', load: '', q: '', page: 1, result: null };
  // A link with a vehicle and dates (Ask OTMS) opens on exactly those, without jumping to another month.
  const link = linkParams();
  if (link.from) { state.from = link.from; state.to = link.to; }
  if (link.vehicle) state.vehicle = link.vehicle;
  if (link.q) state.q = link.q; // 30 Dec 2026: a link can open on one trip (Data clean-up › Trip KM overlaps)
  const fromLink = Boolean(link.from || link.vehicle || link.q);
  if (fromLink) prefetched = null;

  // ---------- filters ----------
  const input = (attrs, key, debounce = 0) => {
    let t;
    return h('input', {
      ...attrs, value: state[key],
      [debounce ? 'oninput' : 'onchange']: (e) => {
        clearTimeout(t);
        t = setTimeout(() => { state[key] = e.target.value.trim(); state.page = 1; load(); }, debounce);
      },
    });
  };
  const select = (label, key, options, id) => h('select', {
    id, 'aria-label': label, onchange: (e) => { state[key] = e.target.value; state.page = 1; load(); },
  }, options.map(([v, t]) => h('option', { value: v, selected: state[key] === v }, t)));

  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), input({ type: 'date', id: 'f-from', 'aria-label': 'From date', max: todayIst() }, 'from')),
    h('label', {}, h('b', {}, 'To '), input({ type: 'date', id: 'f-to', 'aria-label': 'To date', max: todayIst() }, 'to')),
    select('Vehicle', 'vehicle', [['', 'Every vehicle'], ...vehicles.map((v) => [v.Vehicle_ID, v.Vehicle_No])], 'f-vehicle'),
    select('Trip type', 'type', [['', 'All types'], ['Regular Route', 'Regular Route'], ['Other', 'Other']]),
    select('Shift', 'shift', [['', 'Morning & evening'], ['Morning', 'Morning'], ['Evening', 'Evening']]),
    select('Arrival', 'arrival', [['', 'All arrivals'], ['On time', 'On time'], ['Late', 'Late'], ['none', 'No time entered']]),
    select('Load', 'load', [['', 'All loads'], ['overloaded', 'Overloaded only'], ['unknown', 'Seats or passengers unknown']]),
    input({ type: 'search', placeholder: 'Search vehicle, driver, route, trip ID, remarks…', 'aria-label': 'Search trips' }, 'q', 400));

  const tbody = h('tbody');
  const pager = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));

  const query = (extra = {}) => {
    const p = new URLSearchParams();
    for (const k of ['from', 'to', 'vehicle', 'driver', 'route', 'type', 'shift', 'arrival', 'load', 'q']) if (state[k]) p.set(k, state[k]);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return p.toString();
  };

  // Kept before filterBar() moves the date boxes; the screen may not be on the page yet when the first load jumps to the latest month.
  const fromBox = filters.querySelector('#f-from'); const toBox = filters.querySelector('#f-to');
  function setRange(from, to) {
    state.from = from; state.to = to; state.page = 1;
    fromBox.value = from; toBox.value = to;
    load();
  }
  let first = !fromLink;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const q = query({ page: state.page, pageSize: PAGE, sort: 'entered' });
      const early = prefetched && q === firstQuery ? await prefetched : null;
      prefetched = null;
      const res = early || await api.get(`/api/v1/trips?${q}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.result = res;
      state.page = res.page;
      draw();
    } catch (err) {
      if (mine === seq) toast(err.message, 'bad');
    } finally {
      if (mine === seq) busy.hidden = true;
    }
  }

  function draw() {
    const { data, total, pages, page } = state.result;
    drawInsights(state.result.byVehicle || []);

    clear(tbody);
    if (!data.length) {
      tbody.appendChild(h('tr', {}, h('td', { colspan: 13, class: 'empty' }, 'No trips match these filters.')));
    }
    for (const r of data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Trip_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Trip_Date)),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Driver_Name),
        h('td', {}, r.Route_Name, h('div', {},
          r.Shift ? h('span', { class: 'pill muted' }, r.Shift) : null, r.Trip_Type === 'Other' ? h('span', { class: 'pill muted' }, 'Other') : null)),
        h('td', { class: 'num nowrap' }, km(r.Start_KM), h('div', { class: 's' }, `→ ${km(r.Closing_KM)}`)),
        h('td', { class: 'num' }, h('b', {}, km(r.Total_KM))),
        h('td', { class: 'num' }, r.Employees_Travelled === '' ? h('span', { class: 's' }, '—') : km(r.Employees_Travelled)),
        h('td', { class: 'num' }, r.Seating_Capacity === '' || r.Seating_Capacity === null ? h('span', { class: 's', title: 'Seats not set in the vehicle master' }, '—') : km(r.Seating_Capacity)),
        h('td', { class: 'nowrap' }, loadPill(r)),
        h('td', { class: 'nowrap' }, timeCell(r.Factory_Reach_Time)),
        h('td', { class: 'nowrap' }, arrivalPill(r)),
        h('td', { class: 'actions' }, viewButton('trips', r),
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null)));
    }
    mount(pager,
      h('span', { class: 'info' }, `${formatNumber(total)} trip${total === 1 ? '' : 's'} · Page ${page} of ${pages}`),
      h('button', { disabled: page === 1, onclick: () => { state.page -= 1; load(); } }, 'Previous'),
      pageButtons(page, pages).map((p) => (p === '…' ? h('span', { class: 'gap' }, '…')
        : h('button', { class: page === p ? 'on' : '', onclick: () => { state.page = p; load(); } }, String(p)))),
      h('button', { disabled: page === pages, onclick: () => { state.page += 1; load(); } }, 'Next'));
  }

  const insights = h('div', { class: 'insights' });
  function drawInsights(list) {
    if (!list.length) { clear(insights); return; }
    mount(insights, h('details', { open: list.some((v) => v.overloaded || v.late) },
      h('summary', {}, h('b', {}, 'By vehicle'), ' – overloads and late arrivals in this period'),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Vehicle'), ['Seats', 'Trips', 'Distance (KM)', 'Overloaded', 'Max passengers', 'On time', 'Late', 'On-time %'].map((t) => h('th', { class: 'num' }, t)))),
        h('tbody', {}, list.map((v) => {
          const timed = v.onTime + v.late;
          return h('tr', {},
            h('td', {}, v.Vehicle_ID ? h('button', { class: 'link', title: 'Show this vehicle only', onclick: () => { state.vehicle = v.Vehicle_ID; filters.querySelector('select[aria-label="Vehicle"]').value = v.Vehicle_ID; state.page = 1; load(); } }, h('b', {}, v.Vehicle_No)) : h('b', {}, v.Vehicle_No)),
            h('td', { class: 'num' }, v.seats || '—'),
            h('td', { class: 'num' }, formatNumber(v.trips)),
            h('td', { class: 'num' }, formatNumber(v.km)),
            h('td', { class: 'num' }, formatNumber(v.overloaded)),
            h('td', { class: 'num' }, v.maxPassengers ? formatNumber(v.maxPassengers) : '—'),
            h('td', { class: 'num' }, formatNumber(v.onTime)),
            h('td', { class: 'num' }, formatNumber(v.late)),
            h('td', { class: 'num' }, timed ? `${((v.onTime / timed) * 100).toFixed(0)}%` : '—'));
        }))))));
  }

  function pageButtons(p, pages) {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const set = new Set([1, pages, p - 1, p, p + 1].filter((x) => x >= 1 && x <= pages));
    const out = [];
    [...set].sort((a, b) => a - b).forEach((x, i, arr) => { if (i && x - arr[i - 1] > 1) out.push('…'); out.push(x); });
    return out;
  }

  // ---------- add / edit ----------
  function openForm(record, prefill = {}) {
    const editing = Boolean(record);
    const src = editing ? record : { Trip_Date: todayIst(), Trip_Type: 'Regular Route', ...prefill };
    const errs = {};
    const field = (key, label, el, { req, hint, wide } = {}) => {
      errs[key] = h('div', { class: 'field-error', role: 'alert' });
      return h('div', { class: `field${wide ? ' wide' : ''}` },
        h('label', { for: el.id }, label, req ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        el, hint || null, errs[key]);
    };

    const date = h('input', { id: 't-date', type: 'date', value: src.Trip_Date || '', max: todayIst() });
    const vehOpts = activeVehicles.slice();
    if (src.Vehicle_ID && !vehOpts.some((v) => v.Vehicle_ID === src.Vehicle_ID)) vehOpts.unshift({ Vehicle_ID: src.Vehicle_ID, Vehicle_No: `${src.Vehicle_No} (inactive)` });
    const vehicle = h('select', { id: 't-vehicle' }, h('option', { value: '' }, '— Choose vehicle —'),
      editing && !src.Vehicle_ID ? h('option', { value: '', selected: true }, `${src.Vehicle_No} (not in vehicle master)`) : null,
      vehOpts.map((v) => h('option', { value: v.Vehicle_ID, selected: src.Vehicle_ID === v.Vehicle_ID }, v.Vehicle_No)));
    const lastHint = h('div', { class: 's' });

    const pickWithOther = (id, list, valueKey, labelOf, current, currentName, otherLabel) => {
      const sel = h('select', { id }, h('option', { value: '' }, '— Choose —'),
        list.map((x) => h('option', { value: x[valueKey], selected: current === x[valueKey] }, labelOf(x))),
        h('option', { value: OTHER, selected: !current && Boolean(currentName) }, otherLabel));
      if (current && !list.some((x) => x[valueKey] === current)) {
        sel.insertBefore(h('option', { value: current, selected: true }, `${currentName} (inactive)`), sel.options[1]);
      }
      const text = h('input', { id: `${id}-name`, value: current ? '' : (currentName || ''), maxlength: 120, class: 'upper', placeholder: 'Type the name', autocomplete: 'off' });
      const sync = () => { text.hidden = sel.value !== OTHER; };
      sel.addEventListener('change', () => { sync(); if (sel.value === OTHER) text.focus(); });
      sync();
      return { sel, text };
    };
    const driver = pickWithOther('t-driver', drivers, 'Driver_ID', (d) => d.Driver_Name, src.Driver_ID, src.Driver_Name, 'Other – type the name');
    const route = routeSearch({ id: 't-route', routeId: src.Route_ID || '', routeName: src.Route_Name || '' });
    const type = h('select', { id: 't-type' }, ['Regular Route', 'Other'].map((t) => h('option', { value: t, selected: src.Trip_Type === t }, t)));

    const num = (id, v, attrs = {}) => h('input', { id, type: 'number', inputmode: 'numeric', min: 0, step: 1, value: v === undefined || v === null ? '' : String(v), ...attrs });
    const start = num('t-start', src.Start_KM);
    const close = num('t-close', src.Closing_KM);
    const total = h('div', { class: 'trip-total', 'aria-live': 'polite' });
    const employees = num('t-emp', src.Employees_Travelled, { max: 200 });
    const emptyKm = num('t-empty', src.Empty_KM, { max: 3000 });
    const shiftSel = h('select', { id: 't-shift' },
      h('option', { value: '' }, '— Choose shift —'), ['Morning', 'Evening'].map((x) => h('option', { value: x, selected: (src.Shift || '') === x }, x === 'Morning' ? 'Morning – reach factory by 9:10 AM' : 'Evening – reach factory by 5:50 PM')));
    const reach = h('input', { id: 't-reach', type: 'time', value: src.Factory_Reach_Time || '' });
    const reachInfo = h('div', { class: 'trip-total', 'aria-live': 'polite' });
    const loadInfo = h('div', { class: 'trip-total', 'aria-live': 'polite' });
    const shiftNow = () => shiftSel.value;
    // Route search follows the shift: Morning → routes ending at OTTO FACTORY; Evening → routes starting there.
    function fillRoutes() {
      const sh = shiftSel.value;
      const list = sh ? routes.filter((r) => inShift(r, sh)) : [];
      if (src.Route_ID && !list.some((r) => r.Route_ID === src.Route_ID) && sh === (src.Shift || '')) {
        list.unshift({ Route_ID: src.Route_ID, Route_Name: `${src.Route_Name}${routes.some((r) => r.Route_ID === src.Route_ID) ? '' : ' (inactive)'}` });
      }
      route.setList(list, sh);
    }
    function showArrival() {
      const sh = shiftNow();
      const t = reach.value;
      if (!sh || !t) { reachInfo.textContent = sh ? `${sh} trip – enter the time the vehicle reached the factory.` : 'Choose the shift to check On time / Late.'; reachInfo.className = 'trip-total muted'; return; }
      const d = DEADLINE[sh];
      const mins = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
      const diff = mins(t) - mins(d);
      reachInfo.textContent = `${sh}: reached ${t} (${to12(t)}) – ${diff <= 0 ? 'On time' : `Late by ${diff} min`} (deadline ${to12(d)})`;
      reachInfo.className = `trip-total${diff > 0 ? ' bad' : ''}`;
    }
    function showLoad() {
      const v = activeVehicles.find((x) => x.Vehicle_ID === vehicle.value);
      const seats = v ? seatsOf(v.Capacity) : null;
      const p = employees.value === '' ? null : Number(employees.value);
      if (!seats) { loadInfo.textContent = v ? 'Seating capacity not set in the vehicle master.' : ''; loadInfo.className = 'trip-total muted'; return; }
      if (p === null) { loadInfo.textContent = `${seats} seats`; loadInfo.className = 'trip-total muted'; return; }
      loadInfo.textContent = p > seats ? `Overloaded: ${p} passengers for ${seats} seats (+${p - seats})` : `Within capacity: ${p} of ${seats} seats`;
      loadInfo.className = `trip-total${p > seats ? ' bad' : ''}`;
    }
    reach.addEventListener('input', showArrival);
    shiftSel.addEventListener('change', () => { fillRoutes(); showArrival(); });
    fillRoutes();
    employees.addEventListener('input', showLoad);
    vehicle.addEventListener('change', showLoad);
    const remarks = h('textarea', { id: 't-rem', rows: 2, maxlength: 500 }, src.Remarks || '');
    const keepOpen = h('input', { type: 'checkbox', id: 't-keep' });

    const showTotal = () => {
      const s = Number(start.value); const c = Number(close.value);
      if (start.value === '' || close.value === '') { total.textContent = ''; total.className = 'trip-total'; return; }
      const t = c - s;
      total.textContent = t > 0 ? `Distance ${formatNumber(t)} KM` : 'Closing KM must be more than Start KM';
      total.className = `trip-total${t > 0 ? '' : ' bad'}`;
    };
    start.addEventListener('input', showTotal);
    close.addEventListener('input', showTotal);
    showTotal();
    setTimeout(() => { showArrival(); showLoad(); }, 0);

    let startTouched = editing || start.value !== '';
    start.addEventListener('input', () => { startTouched = true; });
    async function showLast() {
      lastHint.textContent = '';
      if (!vehicle.value) return;
      try {
        const last = await api.get(`/api/v1/trips/last?vehicleId=${encodeURIComponent(vehicle.value)}`);
        if (!last || (editing && last.Trip_ID === record.Trip_ID)) { lastHint.textContent = last ? '' : 'No earlier trips for this vehicle.'; return; }
        lastHint.textContent = `Last trip ${last.Trip_ID} on ${formatDate(last.Trip_Date)} closed at ${formatNumber(last.Closing_KM)} KM.`;
        if (!startTouched) { start.value = String(last.Closing_KM); showTotal(); }
      } catch { /* hint only */ }
    }
    vehicle.addEventListener('change', () => { startTouched = editing; if (!editing) start.value = ''; showLast(); });
    if (vehicle.value) showLast();
    // Driver from the vehicle: who drove it that day, else who drives it most (26 Dec 2026).
    const vdHint = h('div', { class: 'vd-box' });
    wireVehicleDriver({ vehicle, date, driver: driver.sel, hint: vdHint, editing });

    const body = h('div', { class: 'form-grid' },
      field('Trip_Date', 'Trip date', date, { req: true }),
      field('Shift', 'Shift', shiftSel, { req: true }),
      field('Vehicle_ID', 'Vehicle', vehicle, { req: true, hint: lastHint }),
      field('Driver_ID', 'Driver', h('div', { class: 'stack' }, driver.sel, driver.text), { req: true, hint: vdHint }),
      field('Trip_Type', 'Trip type', type),
      field('Route_ID', 'Route', route.el, { hint: route.hint }),
      field('Start_KM', 'Start KM', start, { req: true }),
      field('Closing_KM', 'Closing KM', close, { req: true, hint: total }),
      field('Employees_Travelled', 'Passengers (employees travelled)', employees, { hint: loadInfo }),
      field('Empty_KM', 'Empty KM (no passengers)', emptyKm, { hint: h('div', { class: 's' }, 'Optional – KM run empty, for dead KM %') }),
      field('Factory_Reach_Time', 'Factory reach time', reach, { hint: reachInfo }),
      field('Remarks', 'Remarks', remarks, { wide: true }),
      h('p', { class: 'note wide' }, 'No duplicates: a trip is refused if its KM overlap another trip of the same vehicle (the same trip entered twice, or a wrong KM). Morning and evening trips that follow on are fine.'),
      editing ? null : h('label', { class: 'check wide', for: 't-keep' }, keepOpen, ' After saving, start the next trip of this vehicle'));

    const title = editing ? `Edit trip ${record.Trip_ID}` : 'Add trip';
    const dlg = dialog(title, body, async (setError) => {
      Object.values(errs).forEach((e) => { e.textContent = ''; });
      const values = {
        Trip_Date: date.value,
        Vehicle_ID: vehicle.value,
        Driver_ID: driver.sel.value === OTHER ? '' : driver.sel.value,
        Driver_Name: driver.sel.value === OTHER ? driver.text.value.trim() : undefined,
        Route_ID: route.value().Route_ID,
        Route_Name: route.value().Route_ID ? undefined : (route.value().Route_Name || undefined),
        Trip_Type: type.value,
        Start_KM: start.value === '' ? '' : Number(start.value),
        Closing_KM: close.value === '' ? '' : Number(close.value),
        Employees_Travelled: employees.value === '' ? '' : Number(employees.value),
        Empty_KM: emptyKm.value === '' ? '' : Number(emptyKm.value),
        Remarks: remarks.value.trim(),
        Shift: shiftSel.value, Factory_Reach_Time: reach.value,
      };
      if (!values.Shift) { errs.Shift.textContent = 'choose Morning or Evening'; return false; }
      if (driver.sel.value === OTHER && !values.Driver_Name) { errs.Driver_ID.textContent = 'type the driver name'; return false; }
      const payload = {};
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined) continue;
        if (editing) {
          if (k === 'Vehicle_ID' && !v && !record.Vehicle_ID) continue; // old trip not linked to a vehicle
          if (String(v) === String(record[k] ?? '')) continue;
        } else if (v === '') continue;
        payload[k] = v;
      }
      if (editing && payload.Driver_Name !== undefined && record.Driver_ID) payload.Driver_ID = '';
      if (editing && payload.Route_Name !== undefined && record.Route_ID) payload.Route_ID = '';

      const send = async (extra = {}) => (editing
        ? api.patch(`/api/v1/trips/${encodeURIComponent(record.Trip_ID)}`, { expectedVersion: record.Version, ...payload, ...extra })
        : api.post('/api/v1/trips', { ...payload, ...extra }));
      try {
        if (editing && !Object.keys(payload).length) return true;
        let saved;
        try {
          saved = await send();
        } catch (err) {
          if (err.code !== 'CONFIRM_DATE_ORDER') throw err;
          const ok = await confirmDialog('Check the trip date', `${err.message} Save it anyway?`, 'Save anyway');
          if (!ok) { errs.Trip_Date.textContent = 'does not follow the odometer order'; return false; }
          saved = await send({ confirmDateOrder: true });
        }
        toast(editing ? `Trip ${saved.Trip_ID} updated` : `Added ${saved.Trip_ID} · ${formatNumber(saved.Total_KM)} KM`);
        load();
        if (!editing && keepOpen.checked) {
          setTimeout(() => openForm(null, {
            Trip_Date: saved.Trip_Date, Vehicle_ID: saved.Vehicle_ID, Vehicle_No: saved.Vehicle_No,
            Driver_ID: saved.Driver_ID, Driver_Name: saved.Driver_Name, Trip_Type: saved.Trip_Type, Start_KM: saved.Closing_KM,
            Shift: saved.Shift === 'Morning' ? 'Evening' : 'Morning',
          }), 0);
        }
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        if (err.code === 'CONFLICT') { load(); setError('Someone else changed this trip. The list has been reloaded; open it again to edit.'); } else if (err.code === 'DUPLICATE_TRIP' || err.code === 'KM_OVERLAP') setError(err.message);
        else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    });
    dlg.classList.add('wide-modal');
    if (!editing && prefill.Start_KM !== undefined) close.focus();
  }

  /** Daily sheet: every vehicle for a date and shift with its usual driver, route and next Start KM filled in. */
  function openDaySheet() {
    const dateIn = h('input', { type: 'date', id: 'ds-date', value: todayIst(), max: todayIst(), 'aria-label': 'Date' });
    const shiftIn = h('select', { id: 'ds-shift', 'aria-label': 'Shift' }, ['Morning', 'Evening'].map((x) => h('option', { value: x, selected: x === (todayIst() && new Date().getHours() >= 13 ? 'Evening' : 'Morning') }, x)));
    const info = h('div', { class: 's' });
    const list = h('div', { class: 'tbl-wrap scroll day-sheet' });
    let lines = [];
    const num = (v, attrs) => h('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: v ?? '', class: 'ds-num', ...attrs });
    async function loadPlan() {
      mount(list, h('p', { class: 's' }, 'Loading…'));
      try {
        const plan = await api.get(`/api/v1/trips/day-plan?date=${dateIn.value}&shift=${shiftIn.value}`);
        const shiftRoutes = routes.filter((r) => inShift(r, shiftIn.value));
        lines = plan.lines.map((l) => {
          const drvSel = h('select', { 'aria-label': `Driver for ${l.Vehicle_No}` }, h('option', { value: '' }, '— Driver —'),
            drivers.map((d) => h('option', { value: d.Driver_ID, selected: d.Driver_ID === l.Driver_ID }, d.Driver_Name)),
            !l.Driver_ID && l.Driver_Name ? h('option', { value: `NAME:${l.Driver_Name}`, selected: true }, `${l.Driver_Name} (typed earlier)`) : null);
          const rteSel = h('select', { 'aria-label': `Route for ${l.Vehicle_No}` }, h('option', { value: '' }, '— Route —'),
            shiftRoutes.map((r) => h('option', { value: r.Route_ID, selected: r.Route_ID === l.Route_ID }, r.Route_Name)),
            !l.Route_ID && l.Route_Name ? h('option', { value: `NAME:${l.Route_Name}`, selected: true }, `${l.Route_Name} (typed earlier)`) : null);
          return { l, drvSel, rteSel, start: num(l.Start_KM, { 'aria-label': 'Start KM' }), close: num('', { 'aria-label': 'Closing KM' }),
            pax: num('', { 'aria-label': 'Passengers', max: 200 }), reach: h('input', { type: 'time', 'aria-label': 'Factory reach time', class: 'ds-time' }), result: h('td', { class: 's' }) };
        });
        info.textContent = `${formatNumber(plan.lines.length)} vehicles · ${formatNumber(plan.entered)} already entered for this ${shiftIn.value.toLowerCase()} (greyed). Driver, route and Start KM are filled from the last 30 days – fill Closing KM for each vehicle that ran.`;
        mount(list, h('table', {},
          h('thead', {}, h('tr', {}, ['Vehicle', 'Driver', 'Route', 'Start KM', 'Closing KM', 'Passengers', 'Seats', 'Reach time', ''].map((x) => h('th', { class: x === 'Seats' ? 'num' : null }, x)))),
          h('tbody', {}, lines.flatMap((x, i) => [
            i === 0 || (lines[i - 1].l.Vehicle_Type || '') !== (x.l.Vehicle_Type || '')
              ? h('tr', { class: 'group' }, h('td', { colspan: 9 }, ((n) => `${x.l.Vehicle_Type || 'No type'} – ${formatNumber(n)} vehicle${n === 1 ? '' : 's'}`)(lines.filter((y) => (y.l.Vehicle_Type || '') === (x.l.Vehicle_Type || '')).length))) : null,
            (x.l.entered
            ? h('tr', { class: 'done' }, h('td', {}, h('b', {}, x.l.Vehicle_No)), h('td', {}, x.l.entered.Driver_Name), h('td', { class: 's' }, x.l.entered.Route_Name),
              h('td', { class: 'num' }, km(x.l.entered.Start_KM)), h('td', { class: 'num' }, km(x.l.entered.Closing_KM)), h('td', { class: 'num' }, x.l.entered.Employees_Travelled ?? ''),
              h('td', { class: 'num' }, x.l.Seats ?? ''),
              h('td', {}, x.l.entered.Factory_Reach_Time || ''), h('td', { class: 's' }, x.l.entered.Trip_ID))
            : h('tr', {}, h('td', { class: 'nowrap' }, h('b', {}, x.l.Vehicle_No)),
              h('td', {}, x.drvSel), h('td', {}, x.rteSel), h('td', {}, x.start), h('td', {}, x.close), h('td', {}, x.pax),
              h('td', { class: 'num' }, x.l.Seats ?? h('span', { class: 's', title: 'Seats not set in the vehicle master' }, '—')), h('td', {}, x.reach), x.result))]))));
        lines.filter((x) => !x.l.entered).forEach((x) => { searchable(x.drvSel, { placeholder: 'Driver' }); searchable(x.rteSel, { placeholder: 'Route' }); });
      } catch (err) { mount(list, h('p', { class: 'status error' }, err.message)); }
    }
    dateIn.addEventListener('change', loadPlan);
    shiftIn.addEventListener('change', loadPlan);
    const dlg = dialog('Daily trip sheet', h('div', {},
      h('div', { class: 'cln-setup' }, h('label', {}, h('b', {}, 'Date '), dateIn), h('label', {}, h('b', {}, 'Shift '), shiftIn), info),
      list),
    async (setError) => {
      const todo = lines.filter((x) => !x.l.entered && x.close.value !== '');
      if (!todo.length) { setError('Enter the Closing KM for at least one vehicle.'); return false; }
      const entries = todo.map((x) => {
        const d = x.drvSel.value; const r = x.rteSel.value;
        return {
          Vehicle_ID: x.l.Vehicle_ID,
          ...(d.startsWith('NAME:') ? { Driver_Name: d.slice(5) } : { Driver_ID: d }),
          ...(r.startsWith('NAME:') ? { Route_Name: r.slice(5) } : (r ? { Route_ID: r } : {})),
          Start_KM: x.start.value === '' ? '' : Number(x.start.value), Closing_KM: Number(x.close.value),
          ...(x.pax.value !== '' ? { Employees_Travelled: Number(x.pax.value) } : {}),
          ...(x.reach.value ? { Factory_Reach_Time: x.reach.value } : {}),
        };
      });
      try {
        const res = await api.post('/api/v1/trips/day', { date: dateIn.value, shift: shiftIn.value, entries });
        res.failed.forEach((f) => { const x = todo[f.line - 1]; x.result.textContent = f.message; x.result.className = 'bad'; });
        res.saved.forEach((sv) => { const x = todo[sv.line - 1]; x.result.textContent = `Saved ${sv.Trip_ID}`; x.result.className = 'good'; });
        toast(`${formatNumber(res.saved.length)} trips saved${res.failed.length ? ` · ${res.failed.length} need fixing (shown in the sheet)` : ''}`, res.failed.length ? 'warn' : undefined);
        load();
        if (res.failed.length) { setError(`${res.failed.length} line(s) were not saved – see the last column, fix them and save again.`); setTimeout(loadPlan, 1500); return false; }
        return true;
      } catch (err) { setError(err.message); return false; }
    }, 'Save trips');
    dlg.classList.add('wide-modal', 'sheet-modal');
    loadPlan();
  }

  async function remove(r) {
    const ok = await confirmDialog('Delete trip?',
      `${r.Trip_ID} – ${r.Vehicle_No}, ${formatDate(r.Trip_Date)}, KM ${km(r.Start_KM)} → ${km(r.Closing_KM)}. It stays in the sheet marked as deleted, and the change is recorded in the audit log.`, 'Delete');
    if (!ok) return;
    try {
      await api.del(`/api/v1/trips/${encodeURIComponent(r.Trip_ID)}?expectedVersion=${r.Version}`);
      toast(`Deleted ${r.Trip_ID}`);
    } catch (err) {
      toast(err.code === 'CONFLICT' ? 'Someone else changed this trip. The list has been reloaded.' : err.message, 'bad');
    }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/trips?${query({ export: '1', pageSize: 20000 })}`, { full: true });
      const cols = ['Trip_ID', 'Trip_Date', 'Vehicle_No', 'Vehicle_ID', 'Driver_Name', 'Driver_ID', 'Route_Name', 'Route_ID',
        'Start_KM', 'Closing_KM', 'Total_KM', 'Trip_Type', 'Employees_Travelled', 'Seating_Capacity', 'Load_Status', 'Excess_Passengers',
        'Shift', 'Factory_Reach_Time', 'Arrival_Status', 'Minutes_Late', 'Remarks'];
      downloadCsv(`otms-trips-${state.from || 'all'}-to-${state.to || todayIst()}.csv`, cols, res.data); // Excel file
      if (res.total > res.data.length) toast(`Exported the first ${formatNumber(res.data.length)} of ${formatNumber(res.total)} trips. Narrow the dates for the rest.`, 'warn');
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  }

  const exportBtn = h('button', { class: 'btn', title: 'Download the filtered trips – Excel or PDF' }, 'Export');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Trips', h('small', {}, ' latest entered first')),
      exportBtn,
      can.create ? h('button', { class: 'btn', onclick: openDaySheet, title: 'All vehicles for one date and shift, with usual driver, route and Start KM filled in' }, 'Daily sheet') : null,
      can.create ? h('button', { class: 'btn', title: 'Add many trips from an Excel or CSV file, with the same checks as Add entry', onclick: () => import('./import-file.view.js').then((m) => m.openFileImport('trips', load)) }, 'Import from Excel') : null,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'trips-table list-cards' },
      h('thead', {}, h('tr', {},
        ['Trip ID', 'Date', 'Vehicle', 'Driver', 'Route'].map((t) => h('th', {}, t)),
        ['Start → Closing KM', 'Distance (KM)', 'Passengers', 'Seats'].map((t) => h('th', { class: 'num' }, t)),
        h('th', {}, 'Load status'), h('th', {}, 'Factory reach'), h('th', {}, 'Arrival status'), h('th', {}, ''))),
      tbody)),
    pager,
    insights,
    h('p', { class: 'note' }, 'The by-vehicle table covers all trips matching the filters. Distance = Closing KM − Start KM. Overloaded = more passengers than the seats in the vehicle master (55+1 counts as 55 seats). On time = reached the factory by 9:10 AM (morning) or 5:50 PM (evening); times are kept in 24-hour form and shown in 12-hour form too. Trips are saved in the Trip_Transactions sheet; deleted trips stay there marked as deleted, and every change is recorded in the audit log.'));
  await load();
}
