import { docsBox } from './entry.docs.js';
import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { wireVehicleDriver } from '../core/vehicle-driver.js';
import { viewButton } from './entry.view.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, pager, downloadCsv, toast, autoLatestMonth, filterBar,
} from './expense.parts.js';

const OTHER = '__other__';

/** Food allowance: expense per vehicle (vehicle master), driver-wise table, entries with add/edit. */
export async function render(outlet) {
  const can = {
    create: auth.can('food:create'), update: auth.can('food:update'), delete: auth.can('food:delete'), manage: auth.can('food:manage'),
  };
  const [vehicles, drivers] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []), api.get('/api/v1/drivers?active=1').catch(() => []),
  ]);
  const activeVehicles = vehicles.filter((v) => v.Status !== 'Inactive');
  const state = { from: monthStart(), to: todayIst(), vehicle: '', scope: 'all', driver: '', driverKey: '', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  const typed = (key) => { let t; return (e) => { clearTimeout(t); t = setTimeout(() => change(key)(e), 400); }; };
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Entries', onchange: change('scope') },
      h('option', { value: 'all' }, 'All entries'), h('option', { value: 'master' }, 'Linked to a master vehicle'), h('option', { value: 'outside' }, 'Not linked to a vehicle')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('input', { type: 'search', placeholder: 'Search driver, emp no, purpose, remarks…', 'aria-label': 'Search', oninput: typed('q') }));

  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

  // Kept before filterBar() moves the date boxes; the screen may not be on the page yet when the first load jumps to the latest month.
  const fromBox = filters.querySelector('#f-from'); const toBox = filters.querySelector('#f-to');
  function setRange(from, to) {
    state.from = from; state.to = to; state.page = 1;
    fromBox.value = from; toBox.value = to;
    load();
  }
  let first = true;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/food?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, 'No food allowance entries match these filters.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Food_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Allowance_Date)),
        h('td', {}, h('b', {}, r.Driver_Name)),
        h('td', {}, r.Employee_No || h('span', { class: 's' }, '—')),
        h('td', { class: 'nowrap' }, r.Vehicle_No || h('span', { class: 'pill muted' }, 'No vehicle')),
        h('td', {}, r.Purpose_Of_Work, r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        h('td', { class: 'num' }, money(r.Allowance_Amount)),
        h('td', { class: 'actions' }, viewButton('food', r),
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null)));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'entries', go: (p) => { state.page = p; load(); } });
  }

  function openForm(record, prefill) {
    const editing = Boolean(record);
    const src = record || { Allowance_Date: todayIst(), ...(prefill || {}) };
    let again = false;
    const errs = {};
    const field = (key, label, el, req, hint) => {
      errs[key] = h('div', { class: 'field-error', role: 'alert' });
      return h('div', { class: 'field' }, h('label', { for: el.id }, label, req ? h('span', { class: 'req' }, ' *') : null), el, hint || null, errs[key]);
    };
    const date = h('input', { id: 'f-date', type: 'date', max: todayIst(), value: src.Allowance_Date || '' });
    const drv = h('select', { id: 'f-drv' }, h('option', { value: '' }, '— Choose —'),
      drivers.map((d) => h('option', { value: d.Driver_ID, selected: src.Driver_ID === d.Driver_ID }, d.Driver_Name)),
      h('option', { value: OTHER, selected: !src.Driver_ID && Boolean(src.Driver_Name) }, 'Other – type the name'));
    const drvName = h('input', { id: 'f-drv-name', class: 'upper', maxlength: 80, placeholder: 'Type the name', value: src.Driver_ID ? '' : (src.Driver_Name || '') });
    const syncDrv = () => { drvName.hidden = drv.value !== OTHER; };
    drv.addEventListener('change', syncDrv); syncDrv();
    const emp = h('input', { id: 'f-emp', maxlength: 20, value: src.Employee_No || '', placeholder: 'e.g. 18445' });
    const veh = h('select', { id: 'f-veh' }, h('option', { value: '' }, '— No vehicle —'),
      activeVehicles.map((v) => h('option', { value: v.Vehicle_ID, selected: src.Vehicle_ID === v.Vehicle_ID }, v.Vehicle_No)));
    if (src.Vehicle_ID && !activeVehicles.some((v) => v.Vehicle_ID === src.Vehicle_ID)) veh.appendChild(h('option', { value: src.Vehicle_ID, selected: true }, `${src.Vehicle_No} (inactive)`));
    const purpose = h('input', { id: 'f-purpose', maxlength: 120, value: src.Purpose_Of_Work || '', placeholder: 'Route or work, e.g. Avadi route, Kanchipuram OT' });
    // Allowance type: buttons Food · Petrol · Sunday Halt · Others (new entries start on Food). "Others" opens a box for what it
    // was; left blank it is saved as "Others". An older typed type (e.g. "Breakfast") opens as Others with its text.
    const TYPES = ['Food', 'Petrol', 'Sunday Halt', 'Others'];
    const startType = src.Allocation_Type === undefined || src.Allocation_Type === null || src.Allocation_Type === ''
      ? (editing ? '' : 'Food') : String(src.Allocation_Type);
    let chosen = TYPES.find((t) => t.toLowerCase() === startType.toLowerCase()) || (startType ? 'Others' : '');
    const otherText = h('input', { id: 'f-type-other', maxlength: 40, placeholder: 'What was it? (optional)', value: chosen === 'Others' && startType.toLowerCase() !== 'others' ? startType : '' });
    const typeBtns = TYPES.map((t) => h('button', { type: 'button', class: 'seg-btn', 'aria-pressed': 'false', onclick: () => { chosen = t; syncType(); if (t === 'Others') otherText.focus(); } }, t));
    function syncType() {
      typeBtns.forEach((b, i) => { const on = TYPES[i] === chosen; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      otherText.hidden = chosen !== 'Others';
    }
    const type = h('div', { id: 'f-type', class: 'seg-wrap' }, h('div', { class: 'seg', role: 'group', 'aria-label': 'Allowance type' }, typeBtns), otherText);
    Object.defineProperty(type, 'value', { get() { return chosen === 'Others' ? (otherText.value.trim() || 'Others') : chosen; } });
    syncType();
    const amount = h('input', { id: 'f-amt', type: 'number', min: 1, step: '0.01', inputmode: 'decimal', value: src.Allowance_Amount ?? '' });
    const remarks = h('textarea', { id: 'f-rem', rows: 2, maxlength: 500 }, src.Remarks || '');
    // Fill from what is already entered: driver → emp no; driver + date → vehicle and route from that day's trip; last amount.
    const hintLine = h('div', { class: 's' });
    async function fillHints() {
      if (editing) return;
      const q = new URLSearchParams({ date: date.value, driver: drv.value === OTHER ? '' : drv.value, name: drv.value === OTHER ? drvName.value : '' });
      if (!q.get('driver') && !q.get('name')) return;
      const x = await api.get(`/api/v1/food/hints?${q}`).catch(() => null);
      if (!x) return;
      const done = [];
      if (!emp.value && x.Employee_No) { emp.value = x.Employee_No; done.push('emp no'); }
      if (!veh.value && x.Vehicle_ID) { veh.value = x.Vehicle_ID; done.push(`vehicle (trip ${x.tripId})`); }
      if (!purpose.value && (x.Route_Name || x.Purpose_Of_Work)) { purpose.value = x.Route_Name || x.Purpose_Of_Work; done.push('route'); }
      if (!amount.value && x.Allowance_Amount) { amount.value = String(x.Allowance_Amount); done.push('amount (last entry)'); }
      hintLine.textContent = done.length ? `Filled: ${done.join(', ')}.` : '';
    }
    // Employee no comes from the Driver master for a master driver (filled and locked); typed only for "Other".
    const syncEmp = () => {
      const d = drivers.find((x) => x.Driver_ID === drv.value);
      if (d && d.Employee_ID) { emp.value = String(d.Employee_ID); emp.readOnly = true; emp.title = 'From the Driver master'; } else { emp.readOnly = false; emp.title = ''; }
    };
    drv.addEventListener('change', syncEmp);
    syncEmp();
    drv.addEventListener('change', fillHints);
    date.addEventListener('change', fillHints);
    drvName.addEventListener('change', fillHints);
    // Vehicle first → driver and emp no from the trips (that day's driver, else the usual one).
    const vdHint = h('div', { class: 'vd-box' });
    wireVehicleDriver({ vehicle: veh, date, driver: drv, emp, hint: vdHint, editing });

    const docs = docsBox('food', { entryId: editing ? record.Food_ID : null, title: 'Documents – gate entry register (bus GPS if available)' });
    const dlg = dialog(editing ? `Edit ${record.Food_ID}` : 'Add food allowance', h('div', { class: 'form-grid' },
      field('Allowance_Date', 'Date', date, true),
      field('Allowance_Amount', 'Amount (₹)', amount, true),
      field('Vehicle_ID', 'Vehicle', veh, false, h('div', { class: 's' }, 'Pick it first – the driver and emp no fill in. Needed for the vehicle-wise report.')),
      field('Driver_ID', 'Driver', h('div', { class: 'stack' }, drv, drvName), true, vdHint),
      field('Employee_No', 'Employee no', emp, false, h('div', { class: 's' }, 'Filled from the Driver master when you pick a driver; type it only for "Other".')),
      field('Purpose_Of_Work', 'Purpose / route', purpose),
      field('Allocation_Type', 'Allowance type', type, true),
      h('div', { class: 'wide' }, field('Remarks', 'Remarks', remarks)),
      h('div', { class: 'wide' }, hintLine),
      docs.el,
      h('p', { class: 'note wide' }, 'No duplicates: the same driver, date, purpose and amount cannot be entered twice.')),
    async (setError) => {
      Object.values(errs).forEach((e) => { e.textContent = ''; });
      const v = {
        Allowance_Date: date.value, Allowance_Amount: amount.value === '' ? '' : Number(amount.value),
        Driver_ID: drv.value === OTHER ? '' : drv.value, Driver_Name: drv.value === OTHER ? drvName.value.trim() : undefined,
        Employee_No: emp.value.trim(), Vehicle_ID: veh.value, Purpose_Of_Work: purpose.value.trim(), Allocation_Type: type.value.trim(), Remarks: remarks.value.trim(),
      };
      if (drv.value === OTHER && !v.Driver_Name) { errs.Driver_ID.textContent = 'type the driver name'; return false; }
      const payload = {};
      for (const [k, val] of Object.entries(v)) {
        if (val === undefined) continue;
        if (editing ? String(val) === String(record[k] ?? '') : val === '') continue;
        payload[k] = val;
      }
      if (editing && payload.Driver_Name !== undefined && record.Driver_ID) payload.Driver_ID = '';
      if (docs.busy()) { setError('Wait – a file is still uploading.'); return false; }
      if (!editing) {
        const miss = docs.missing();
        if (miss.length) { setError(`Attach first: ${miss.join(', ')}`); return false; }
        payload.documents = docs.documents();
      }
      try {
        if (editing && !Object.keys(payload).length) {
          if (docs.documents().length) { await docs.linkTo(record.Food_ID); toast('Documents added'); load(); }
          return true;
        }
        const saved = editing
          ? await api.patch(`/api/v1/food/${encodeURIComponent(record.Food_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/food', payload);
        if (editing && docs.documents().length) await docs.linkTo(record.Food_ID);
        toast(editing ? `${saved.Food_ID} updated` : `Added ${saved.Food_ID} · ${money(saved.Allowance_Amount)}`);
        load();
        if (again && !editing) setTimeout(() => openForm(null, { Allowance_Date: date.value, Allocation_Type: type.value.trim() }), 0);
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        again = false;
        if (err.code === 'CONFLICT') { load(); setError('Someone else changed this entry. Reload and try again.'); } else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    });
    dlg.classList.add('wide-modal');
    if (!editing) {
      const form = dlg.querySelector('form'); const saveBtn = form.querySelector('button[type=submit]');
      saveBtn.before(h('button', { class: 'btn', type: 'button', title: 'Save and start the next entry with the same date', onclick: () => { again = true; form.requestSubmit(saveBtn); } }, 'Save & next'));
      if (src.Driver_ID || src.Driver_Name) fillHints();
    }
  }

  async function remove(r) {
    if (!await confirmDialog('Delete entry?', `${r.Food_ID} – ${r.Driver_Name}, ${formatDate(r.Allowance_Date)}, ${money(r.Allowance_Amount)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/food/${encodeURIComponent(r.Food_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Food_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/food?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-food-${state.from}-to-${state.to}.csv`, ['Food_ID', 'Allowance_Date', 'Driver_ID', 'Driver_Name', 'Employee_No', 'Vehicle_ID', 'Vehicle_No',
        'Allocation_Type', 'Purpose_Of_Work', 'Allowance_Amount', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Entries ', h('small', {}, ' latest entered first')),
      exportBtn,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Driver', 'Emp no', 'Vehicle', 'Purpose'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'), h('th', {}, ''))),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'Vehicle-wise and driver-wise totals are in Reports. Saved in the Food_Allowance sheet; deleted entries stay there marked as deleted.'));
  await load();
}
