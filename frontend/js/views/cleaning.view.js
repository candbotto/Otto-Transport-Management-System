import { docsBox } from './entry.docs.js';
import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { wireVehicleDriver, driverFor } from '../core/vehicle-driver.js';
import { viewButton } from './entry.view.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { pager, downloadCsv, toast, filterBar } from './expense.parts.js';

/**
 * Cleaning: daily check of each vehicle's driver – cleaning, alcohol, uniform (OK / Not OK).
 * A day counts for the cleaning amount only when all three are OK; the amount itself is in
 * Reports › Cleaning amount (Super Admin / Admin).
 */
const CHECKS = [['Cleaning_Status', 'Cleaning'], ['Alcohol_Check', 'Alcohol check'], ['Uniform_Check', 'Uniform']];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const statusPill = (v) => (v === 'OK' ? h('span', { class: 'pill good' }, 'OK') : h('span', { class: 'status-red' }, v || 'Not OK'));

export async function render(outlet) {
  const can = { create: auth.can('cleaning:create'), update: auth.can('cleaning:update'), delete: auth.can('cleaning:delete') };
  const [vehicles, drivers, routes] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []), api.get('/api/v1/drivers?active=1').catch(() => []), api.get('/api/v1/routes').catch(() => []),
  ]);
  const activeVehicles = vehicles.filter((v) => v.Status !== 'Inactive');
  const state = { month: todayIst().slice(0, 7), vehicle: '', result: '', driverKey: '', q: '', page: 1 };

  // ---------------- filters
  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; loadAll(); };
  const typed = (key) => { let t; return (e) => { clearTimeout(t); t = setTimeout(() => change(key)(e), 400); }; };
  const monthInput = h('input', { type: 'month', id: 'f-month', value: state.month, max: todayIst().slice(0, 7), 'aria-label': 'Month', onchange: change('month') });
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'Month '), monthInput),
    h('select', { 'aria-label': 'Vehicle', id: 'f-vehicle', onchange: change('vehicle') }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('select', { 'aria-label': 'Result', onchange: (e) => { const v = e.target.value; state.result = ['eligible', 'not-eligible'].includes(v) ? v : ''; state.failed = v.startsWith('fail:') ? v.slice(5) : ''; state.page = 1; load(); } },
      h('option', { value: '' }, 'All checks'), h('option', { value: 'eligible' }, 'Eligible (all three OK)'), h('option', { value: 'not-eligible' }, 'Not eligible'),
      CHECKS.map(([k, l]) => h('option', { value: `fail:${k}` }, `${l} – Not OK`))),
    h('input', { type: 'search', placeholder: 'Search driver, vehicle, route…', 'aria-label': 'Search', oninput: typed('q') }));
  const setMonth = (m) => { state.month = m; monthInput.value = m; state.page = 1; state.driverKey = ''; loadAll(); };

  const driverChip = h('span');
  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/cleaning?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      state.page = res.page;
      drawChecks(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }
  let firstLoad = true;
  async function loadAll() {
    if (firstLoad) {
      firstLoad = false;
      // Nothing this month yet but older checks exist → open the latest month with checks.
      // Nothing this month yet → open the latest month that has checks.
      const latest = await api.get('/api/v1/cleaning?pageSize=1', { full: true }).then((r) => r.latestDate).catch(() => '');
      if (latest && latest.slice(0, 7) !== state.month) { state.month = latest.slice(0, 7); monthInput.value = state.month; }
    }
    await load();
  }

  // ---------------- drawing
  function drawChecks(res) {
    const s = res.summary;
    mount(driverChip, null);
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 10, class: 'empty' }, `No checks match these filters in ${monthName(state.month)}.`)));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Cleaning_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Cleaning_Date)),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Driver_Name),
        h('td', {}, r.Route_Name || h('span', { class: 's' }, '—'), r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        CHECKS.map(([k]) => h('td', {}, statusPill(r[k]))),
        h('td', {}, r.Eligible === 'Yes' ? h('span', { class: 'pill good' }, 'Eligible') : h('span', { class: 'pill muted' }, 'Not eligible')),
        h('td', { class: 'actions' }, viewButton('cleaning', r),
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null)));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'checks', go: (p) => { state.page = p; load(); } });
  }

  const keyOf = (r) => r.Driver_ID || `NAME:${String(r.Driver_Name || '').toUpperCase().replace(/[^A-Z]/g, '')}`;

  // ---------------- entry
  // A tick box per check: ticked = OK, not ticked = Not OK. `.value` reads like the old select did.
  const okTick = (id, value) => {
    const box = h('input', { id, type: 'checkbox', class: 'ok-tick', checked: value === 'OK' });
    Object.defineProperty(box, 'value', { get() { return box.checked ? 'OK' : 'Not OK'; } });
    return box;
  };

  function openForm(record) {
    const editing = Boolean(record);
    const src = record || { Cleaning_Date: todayIst(), Cleaning_Status: '', Alcohol_Check: '', Uniform_Check: '' };
    const errs = {};
    const field = (key, label, el, req, hint) => {
      errs[key] = h('div', { class: 'field-error', role: 'alert' });
      return h('div', { class: 'field' }, h('label', { for: el.id }, label, req ? h('span', { class: 'req' }, ' *') : null), el, hint || null, errs[key]);
    };
    const date = h('input', { id: 'c-date', type: 'date', max: todayIst(), value: src.Cleaning_Date || '' });
    const veh = h('select', { id: 'c-veh' }, h('option', { value: '' }, '— Choose —'),
      activeVehicles.map((v) => h('option', { value: v.Vehicle_ID, selected: src.Vehicle_ID === v.Vehicle_ID }, v.Vehicle_No)));
    if (src.Vehicle_ID && !activeVehicles.some((v) => v.Vehicle_ID === src.Vehicle_ID)) veh.appendChild(h('option', { value: src.Vehicle_ID, selected: true }, `${src.Vehicle_No} (inactive)`));
    const OTHER = '__other__';
    const drv = h('select', { id: 'c-drv' }, h('option', { value: '' }, '— Choose —'),
      drivers.map((d) => h('option', { value: d.Driver_ID, selected: src.Driver_ID === d.Driver_ID }, d.Driver_Name)),
      h('option', { value: OTHER, selected: !src.Driver_ID && Boolean(src.Driver_Name) }, 'Other – type the name'));
    const drvName = h('input', { id: 'c-drv-name', class: 'upper', maxlength: 80, placeholder: 'Type the name', value: src.Driver_ID ? '' : (src.Driver_Name || '') });
    const syncDrv = () => { drvName.hidden = drv.value !== OTHER; };
    drv.addEventListener('change', syncDrv); syncDrv();
    const rte = h('select', { id: 'c-rte' }, h('option', { value: '' }, '— No route —'),
      routes.filter((r) => r.Status !== 'Inactive' || r.Route_ID === src.Route_ID).map((r) => h('option', { value: r.Route_ID, selected: src.Route_ID === r.Route_ID }, r.Route_Name)));
    const selects = Object.fromEntries(CHECKS.map(([k]) => [k, okTick(`c-${k}`, src[k])]));
    const result = h('div', { class: 'cln-result', role: 'status' });
    const showResult = () => {
      const vals = CHECKS.map(([k]) => selects[k].value);
      mount(result, (vals.every((v) => v === 'OK')
        ? h('span', { class: 'pill good' }, 'Eligible for the cleaning amount today')
        : h('span', { class: 'status-red' }, 'Not eligible today')));
    };
    Object.values(selects).forEach((s) => s.addEventListener('change', showResult)); showResult();
    const hint = h('div', { class: 's' });
    async function fillFromTrip() {
      if (editing || !date.value || !veh.value) return;
      try {
        const t = await api.get(`/api/v1/cleaning/suggest?date=${date.value}&vehicle=${encodeURIComponent(veh.value)}`);
        if (!t) { hint.textContent = ''; return; }
        if (t.Driver_ID && drivers.some((d) => d.Driver_ID === t.Driver_ID)) drv.value = t.Driver_ID;
        else if (t.Driver_Name) { drv.value = OTHER; drvName.value = t.Driver_Name; }
        if (t.Route_ID && routes.some((x) => x.Route_ID === t.Route_ID)) rte.value = t.Route_ID;
        syncDrv();
        hint.textContent = `Driver and route filled from that day's trip${t.Route_Name && !t.Route_ID ? ` (${t.Route_Name})` : ''}.`;
      } catch { /* optional help only */ }
    }
    date.addEventListener('change', fillFromTrip); veh.addEventListener('change', fillFromTrip);
    // No trip that day → the vehicle's usual driver (26 Dec 2026).
    const vdHint = h('div', { class: 'vd-box' });
    wireVehicleDriver({ vehicle: veh, date, driver: drv, hint: vdHint, editing });
    const remarks = h('textarea', { id: 'c-rem', rows: 2, maxlength: 500 }, src.Remarks || '');

    const docs = docsBox('cleaning', { entryId: editing ? record.Cleaning_ID : null, title: 'Documents – gate entry register and alcohol check report' });
    dialog(editing ? `Edit ${record.Cleaning_ID}` : 'Add cleaning check', h('div', { class: 'form-grid' },
      field('Cleaning_Date', 'Date', date, true),
      field('Vehicle_ID', 'Vehicle no', veh, true, hint),
      field('Driver_ID', 'Driver name', h('div', { class: 'stack' }, drv, drvName), true, vdHint),
      field('Route_ID', 'Route', rte),
      // The three checks on one line, each with its tick box below the name.
      h('div', { class: 'wide tick-row' }, CHECKS.map(([k, l]) => {
        errs[k] = h('div', { class: 'field-error', role: 'alert' });
        return h('div', { class: 'tick-cell' }, h('label', { for: `c-${k}` }, l === 'Cleaning' ? 'Cleaning status' : l, h('span', { class: 'req' }, ' *')),
          h('label', { class: 'tick-box' }, selects[k], h('span', {}, 'OK')), errs[k]);
      })),
      h('p', { class: 's wide' }, 'Tick = OK · not ticked = Not OK.'),
      h('div', { class: 'wide' }, result),
      h('div', { class: 'wide' }, field('Remarks', 'Remarks', remarks)),
      docs.el,
      h('p', { class: 'note wide' }, 'One check per driver per day. Eligible only when all three are OK.')),
    async (setError) => {
      Object.values(errs).forEach((e) => { e.textContent = ''; });
      const v = {
        Cleaning_Date: date.value, Vehicle_ID: veh.value, Route_ID: rte.value,
        Driver_ID: drv.value === OTHER ? '' : drv.value, Driver_Name: drv.value === OTHER ? drvName.value.trim() : undefined,
        ...Object.fromEntries(CHECKS.map(([k]) => [k, selects[k].value])), Remarks: remarks.value.trim(),
      };
      if (drv.value === OTHER && !v.Driver_Name) { errs.Driver_ID.textContent = 'type the driver name'; return false; }
      const payload = {};
      for (const [k, val] of Object.entries(v)) {
        if (val === undefined) continue;
        if (editing ? String(val) === String(record[k] ?? '') : val === '') continue;
        payload[k] = val;
      }
      if (editing && payload.Driver_Name !== undefined && record.Driver_ID) payload.Driver_ID = '';
      try {
        if (docs.busy()) { setError('Wait – a file is still uploading.'); return false; }
        if (!editing) {
          const miss = docs.missing();
          if (miss.length) { setError(`Attach first: ${miss.join(', ')}`); return false; }
          payload.documents = docs.documents();
        }
        if (editing && !Object.keys(payload).length) {
          if (docs.documents().length) { await docs.linkTo(record.Cleaning_ID); toast('Documents added'); load(); }
          return true;
        }
        const saved = editing
          ? await api.patch(`/api/v1/cleaning/${encodeURIComponent(record.Cleaning_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/cleaning', payload);
        if (editing && docs.documents().length) await docs.linkTo(record.Cleaning_ID);
        toast(editing ? `${saved.Cleaning_ID} updated` : `Added ${saved.Cleaning_ID} · ${saved.Eligible === 'Yes' ? 'eligible' : 'not eligible'}`);
        if (saved.Cleaning_Date.slice(0, 7) !== state.month) setMonth(saved.Cleaning_Date.slice(0, 7)); else loadAll();
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        if (err.code === 'CONFLICT') { load(); setError('Someone else changed this check. Reload and try again.'); } else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    }).classList.add('wide-modal');
  }

  /** Daily sheet: every driver who ran a trip that day, with the three checks, saved together. */
  async function openDaySheet() {
    const dateInput = h('input', { type: 'date', id: 'd-date', max: todayIst(), value: todayIst(), 'aria-label': 'Date' });
    const list = h('div', { class: 'tbl-wrap scroll day-sheet' });
    const info = h('div', { class: 's' });
    let lines = [];
    const addVeh = h('select', { 'aria-label': 'Add vehicle', 'data-no-seg': '' }, h('option', { value: '' }, '+ Add a vehicle not in trips'),
      activeVehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No)));
    async function loadDay() {
      mount(list, h('p', { class: 's' }, 'Loading…'));
      try {
        const d = await api.get(`/api/v1/cleaning/day?date=${dateInput.value}`);
        lines = d.lines.map((l) => ({ ...l, sel: Object.fromEntries(CHECKS.map(([k]) => [k, l.check ? l.check[k] : 'Not OK'])) }));
        info.textContent = `${formatNumber(d.lines.length)} drivers from that day's trips · ${formatNumber(d.entered)} already entered (shown greyed, not saved again).`;
        drawDay();
      } catch (err) { mount(list, h('p', { class: 'status error' }, err.message)); }
    }
    function drawDay() {
      // Drivers already on another line of this sheet are not offered again.
      const usedDrivers = new Set(lines.map((x) => x.Driver_ID).filter(Boolean));
      const drvOptions = (l) => {
        const s = h('select', { 'aria-label': 'Driver', onchange: (e) => { const d = drivers.find((x) => x.Driver_ID === e.target.value); l.Driver_ID = e.target.value; l.Driver_Name = d ? d.Driver_Name : ''; drawDay(); } },
          h('option', { value: '' }, '— Driver —'), drivers.filter((d) => d.Driver_ID === l.Driver_ID || !usedDrivers.has(d.Driver_ID))
            .map((d) => h('option', { value: d.Driver_ID, selected: l.Driver_ID === d.Driver_ID }, d.Driver_Name)));
        return s;
      };
      // "+ Add a vehicle not in trips" offers only vehicles that are not on the sheet yet.
      const onSheet = new Set(lines.map((x) => x.Vehicle_ID));
      while (addVeh.options.length > 1) addVeh.remove(1);
      activeVehicles.filter((v) => !onSheet.has(v.Vehicle_ID)).forEach((v) => addVeh.appendChild(h('option', { value: v.Vehicle_ID }, v.Vehicle_No)));
      addVeh.value = '';
      mount(list, h('table', {},
        h('thead', {}, h('tr', {}, ['Vehicle', 'Driver', 'Route'].map((x) => h('th', {}, x)),
          CHECKS.map(([k, l]) => {
            const open = lines.filter((x) => !x.check);
            const all = h('input', {
              type: 'checkbox', class: 'ok-tick', title: `Tick ${l} OK for every line`, 'aria-label': `${l} OK for every line`,
              checked: open.length > 0 && open.every((x) => x.sel[k] === 'OK'),
              onchange: (e) => { open.forEach((x) => { x.sel[k] = e.target.checked ? 'OK' : 'Not OK'; }); drawDay(); },
            });
            return h('th', { class: 'tick-col' }, h('label', { class: 'tick-box' }, all, h('span', {}, l === 'Alcohol check' ? 'Alcohol' : l)));
          }), h('th', {}, ''))),
        h('tbody', {}, lines.length ? lines.map((l, i) => h('tr', { class: l.check ? 'done' : '' },
          h('td', { class: 'nowrap' }, h('b', {}, l.Vehicle_No)),
          h('td', {}, l.check || (l.Driver_Name && !l.added) ? l.Driver_Name || '—' : drvOptions(l)),
          h('td', { class: 's' }, l.Route_Name || '—'),
          CHECKS.map(([k, lbl]) => h('td', { class: 'tick-col' }, l.check ? statusPill(l.check[k]) : h('input', {
            type: 'checkbox', class: 'ok-tick', 'aria-label': `${lbl} OK – ${l.Vehicle_No}`, checked: l.sel[k] === 'OK',
            onchange: (e) => { l.sel[k] = e.target.checked ? 'OK' : 'Not OK'; },
          }))),
          h('td', {}, l.check ? h('span', { class: 's' }, l.check.Cleaning_ID) : h('button', { class: 'link', type: 'button', title: 'Leave out', onclick: () => { lines.splice(i, 1); drawDay(); } }, '✕'))))
          : h('tr', {}, h('td', { colspan: 7, class: 'empty' }, 'No trips on this day. Add vehicles below.')))));
    }
    addVeh.addEventListener('change', () => {
      const v = activeVehicles.find((x) => x.Vehicle_ID === addVeh.value);
      if (v) {
        const line = { Vehicle_ID: v.Vehicle_ID, Vehicle_No: v.Vehicle_No, Driver_ID: '', Driver_Name: '', Route_ID: '', Route_Name: '', added: true, sel: { Cleaning_Status: 'Not OK', Alcohol_Check: 'Not OK', Uniform_Check: 'Not OK' } };
        lines.push(line); drawDay();
        // Its usual driver (not one already on the sheet), changeable in the line's driver box.
        driverFor(v.Vehicle_ID, dateInput.value).then((r) => {
          const used = new Set(lines.map((x) => x.Driver_ID).filter(Boolean));
          const d = r && [r.driver, ...r.others].find((x) => x && !used.has(x.Driver_ID) && drivers.some((y) => y.Driver_ID === x.Driver_ID));
          if (d && !line.Driver_ID) { line.Driver_ID = d.Driver_ID; line.Driver_Name = d.Driver_Name; drawDay(); }
        });
      }
    });
    dateInput.addEventListener('change', loadDay);
    // The day's gate entry register and alcohol check report – attached once, linked to every check saved.
    const dayDocs = docsBox('cleaning', { title: 'Documents for this day – gate entry register and alcohol check report' });
    dialog('Daily cleaning sheet', h('div', {},
      h('div', { class: 'cln-setup' }, h('label', {}, h('b', {}, 'Date '), dateInput), info),
      h('p', { class: 's' }, 'Tick each check that is OK (not ticked = Not OK). The box in a column heading ticks that check for every line.'),
      list, addVeh, dayDocs.el),
    async (setError) => {
      const todo = lines.filter((l) => !l.check);
      if (!todo.length) { setError('Nothing new to save for this day.'); return false; }
      if (todo.some((l) => !l.Driver_ID && !l.Driver_Name)) { setError('Choose the driver for every added vehicle.'); return false; }
      if (dayDocs.busy()) { setError('Wait – a file is still uploading.'); return false; }
      const miss = dayDocs.missing();
      if (miss.length) { setError(`Attach first: ${miss.join(', ')}`); return false; }
      try {
        const res = await api.post('/api/v1/cleaning/day', {
          documents: dayDocs.documents(),
          date: dateInput.value,
          entries: todo.map((l) => ({ Vehicle_ID: l.Vehicle_ID, Driver_ID: l.Driver_ID || undefined, Driver_Name: l.Driver_ID ? undefined : l.Driver_Name, Route_ID: l.Route_ID || undefined, ...l.sel })),
        });
        toast(`Saved ${formatNumber(res.saved)} checks for ${formatDate(res.date)}${res.skipped ? ` · ${res.skipped} already entered` : ''}`);
        if (res.date.slice(0, 7) !== state.month) setMonth(res.date.slice(0, 7)); else loadAll();
        return true;
      } catch (err) {
        const lineErr = err.details && err.details.lines && err.details.lines[0];
        setError(lineErr ? `Line ${lineErr.line}: ${Object.entries(lineErr.fields || {}).map(([k, m]) => `${k} ${m}`).join(', ') || lineErr.message}` : err.message);
        return false;
      }
    }, 'Save checks').classList.add('wide-modal');
    loadDay();
  }

  async function remove(r) {
    if (!await confirmDialog('Delete check?', `${r.Cleaning_ID} – ${r.Driver_Name}, ${r.Vehicle_No}, ${formatDate(r.Cleaning_Date)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/cleaning/${encodeURIComponent(r.Cleaning_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Cleaning_ID}`); } catch (err) { toast(err.message, 'bad'); }
    loadAll();
  }

  async function exportChecks(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/cleaning?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-cleaning-checks-${state.month}.csv`, ['Cleaning_ID', 'Cleaning_Date', 'Vehicle_No', 'Driver_ID', 'Driver_Name', 'Route_Name',
        'Cleaning_Status', 'Alcohol_Check', 'Uniform_Check', 'Eligible', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export checks');
  exportBtn.addEventListener('click', () => exportChecks(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Daily checks ', h('small', {}, ' latest entered first'), ' ', driverChip),
      exportBtn,
      can.create ? h('button', { class: 'btn', onclick: openDaySheet }, 'Daily sheet') : null,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'list-cards' },
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Vehicle no', 'Driver name', 'Route', 'Cleaning', 'Alcohol check', 'Uniform', 'Result'].map((x) => h('th', {}, x)), h('th', {}, ''))),
      tbody)),
    pagerBox,
    busy,
    h('p', { class: 'note' }, 'Saved in the Cleaning_Transactions sheet. The monthly cleaning amount (working days, payout per driver) is in Reports. Deleted checks stay in the sheet marked as deleted.'));
  await loadAll();
}
