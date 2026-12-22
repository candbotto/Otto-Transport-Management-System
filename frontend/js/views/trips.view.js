import { h, mount, clear, toast, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import { periodButtons, autoLatestMonth } from './expense.parts.js';

const PAGE = 25;
const OTHER = '__other__';

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const monthStart = () => `${todayIst().slice(0, 8)}01`;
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
  const [vehicles, drivers, routes] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []),
    api.get('/api/v1/drivers?active=1').catch(() => []),
    api.get('/api/v1/routes?active=1').catch(() => []),
  ]);
  const activeVehicles = vehicles.filter((v) => v.Status !== 'Inactive');
  const state = { from: monthStart(), to: todayIst(), vehicle: '', driver: '', route: '', type: '', q: '', page: 1, result: null };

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
  const select = (label, key, options) => h('select', {
    'aria-label': label, onchange: (e) => { state[key] = e.target.value; state.page = 1; load(); },
  }, options.map(([v, t]) => h('option', { value: v, selected: state[key] === v }, t)));

  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), input({ type: 'date', id: 'f-from', 'aria-label': 'From date', max: todayIst() }, 'from')),
    h('label', {}, h('b', {}, 'To '), input({ type: 'date', id: 'f-to', 'aria-label': 'To date', max: todayIst() }, 'to')),
    select('Vehicle', 'vehicle', [['', 'All vehicles'], ...vehicles.map((v) => [v.Vehicle_ID, v.Vehicle_No])]),
    select('Trip type', 'type', [['', 'All types'], ['Regular Route', 'Regular Route'], ['Other', 'Other']]),
    input({ type: 'search', placeholder: 'Driver', 'aria-label': 'Driver name' }, 'driver', 400),
    input({ type: 'search', placeholder: 'Route', 'aria-label': 'Route name' }, 'route', 400),
    input({ type: 'search', placeholder: 'Search trip ID, remarks…', 'aria-label': 'Search trips' }, 'q', 400));

  const tiles = h('div', { class: 'tiles' });
  const tbody = h('tbody');
  const pager = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));

  const query = (extra = {}) => {
    const p = new URLSearchParams();
    for (const k of ['from', 'to', 'vehicle', 'driver', 'route', 'type', 'q']) if (state[k]) p.set(k, state[k]);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return p.toString();
  };

  function setRange(from, to) {
    state.from = from; state.to = to; state.page = 1;
    document.getElementById('f-from').value = from; document.getElementById('f-to').value = to;
    load();
  }
  let first = true;
  let seq = 0;
  async function load() {
    const mine = ++seq;
    busy.hidden = false;
    try {
      const res = await api.get(`/api/v1/trips?${query({ page: state.page, pageSize: PAGE })}`, { full: true });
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
    const { data, summary, total, pages, page } = state.result;
    mount(tiles, [
      ['Trips', summary.trips], ['Total KM', summary.km], ['Vehicles', summary.vehicles], ['Employees travelled', summary.employees],
    ].map(([k, v]) => h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, formatNumber(v)))));

    const actions = can.update || can.delete;
    clear(tbody);
    if (!data.length) {
      tbody.appendChild(h('tr', {}, h('td', { colspan: actions ? 11 : 10, class: 'empty' }, 'No trips match these filters.')));
    }
    for (const r of data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Trip_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Trip_Date)),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Driver_Name),
        h('td', {}, r.Route_Name, r.Trip_Type === 'Other' ? h('div', {}, h('span', { class: 'pill muted' }, 'Other')) : null),
        h('td', { class: 'num' }, km(r.Start_KM)),
        h('td', { class: 'num' }, km(r.Closing_KM)),
        h('td', { class: 'num' }, h('b', {}, km(r.Total_KM))),
        h('td', { class: 'num' }, km(r.Employees_Travelled)),
        h('td', { class: 's nowrap' }, [r.Start_Time, r.End_Time].filter(Boolean).join(' – ')),
        actions ? h('td', { class: 'actions' },
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    mount(pager,
      h('span', { class: 'info' }, `${formatNumber(total)} trip${total === 1 ? '' : 's'} · Page ${page} of ${pages}`),
      h('button', { disabled: page === 1, onclick: () => { state.page -= 1; load(); } }, 'Previous'),
      pageButtons(page, pages).map((p) => (p === '…' ? h('span', { class: 'gap' }, '…')
        : h('button', { class: page === p ? 'on' : '', onclick: () => { state.page = p; load(); } }, String(p)))),
      h('button', { disabled: page === pages, onclick: () => { state.page += 1; load(); } }, 'Next'));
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
      errs[key] = h('div', { class: 'field-error' });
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
    const route = pickWithOther('t-route', routes, 'Route_ID',
      (r) => (r.From_Location && r.To_Location ? `${r.Route_Name} (${r.From_Location} → ${r.To_Location})` : r.Route_Name),
      src.Route_ID, src.Route_Name, 'Other – type the route');
    const type = h('select', { id: 't-type' }, ['Regular Route', 'Other'].map((t) => h('option', { value: t, selected: src.Trip_Type === t }, t)));

    const num = (id, v, attrs = {}) => h('input', { id, type: 'number', inputmode: 'numeric', min: 0, step: 1, value: v === undefined || v === null ? '' : String(v), ...attrs });
    const start = num('t-start', src.Start_KM);
    const close = num('t-close', src.Closing_KM);
    const total = h('div', { class: 'trip-total', 'aria-live': 'polite' });
    const employees = num('t-emp', src.Employees_Travelled, { max: 200 });
    const tStart = h('input', { id: 't-st', type: 'time', value: src.Start_Time || '' });
    const tEnd = h('input', { id: 't-et', type: 'time', value: src.End_Time || '' });
    const remarks = h('textarea', { id: 't-rem', rows: 2, maxlength: 500 }, src.Remarks || '');
    const keepOpen = h('input', { type: 'checkbox', id: 't-keep' });

    const showTotal = () => {
      const s = Number(start.value); const c = Number(close.value);
      if (start.value === '' || close.value === '') { total.textContent = ''; total.className = 'trip-total'; return; }
      const t = c - s;
      total.textContent = t > 0 ? `Total ${formatNumber(t)} KM` : 'Closing KM must be more than Start KM';
      total.className = `trip-total${t > 0 ? '' : ' bad'}`;
    };
    start.addEventListener('input', showTotal);
    close.addEventListener('input', showTotal);
    showTotal();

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

    const body = h('div', { class: 'form-grid' },
      field('Trip_Date', 'Trip date', date, { req: true }),
      field('Vehicle_ID', 'Vehicle', vehicle, { req: true, hint: lastHint }),
      field('Driver_ID', 'Driver', h('div', { class: 'stack' }, driver.sel, driver.text), { req: true }),
      field('Trip_Type', 'Trip type', type),
      field('Route_ID', 'Route', h('div', { class: 'stack' }, route.sel, route.text), { wide: true, hint: h('div', { class: 's' }, 'Required for Regular Route trips.') }),
      field('Start_KM', 'Start KM', start, { req: true }),
      field('Closing_KM', 'Closing KM', close, { req: true, hint: total }),
      field('Employees_Travelled', 'Employees travelled', employees),
      h('div', { class: 'field two' }, field('Start_Time', 'Start time', tStart), field('End_Time', 'End time', tEnd)),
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
        Route_ID: route.sel.value === OTHER ? '' : route.sel.value,
        Route_Name: route.sel.value === OTHER ? route.text.value.trim() : undefined,
        Trip_Type: type.value,
        Start_KM: start.value === '' ? '' : Number(start.value),
        Closing_KM: close.value === '' ? '' : Number(close.value),
        Employees_Travelled: employees.value === '' ? '' : Number(employees.value),
        Start_Time: tStart.value, End_Time: tEnd.value, Remarks: remarks.value.trim(),
      };
      if (driver.sel.value === OTHER && !values.Driver_Name) { errs.Driver_ID.textContent = 'type the driver name'; return false; }
      if (route.sel.value === OTHER && !values.Route_Name) { errs.Route_ID.textContent = 'type the route'; return false; }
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
        'Start_KM', 'Closing_KM', 'Total_KM', 'Trip_Type', 'Employees_Travelled', 'Start_Time', 'End_Time', 'Remarks'];
      const lines = [cols.join(','), ...res.data.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
      const blob = new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `otms-trips-${state.from || 'all'}-to-${state.to || todayIst()}.csv` });
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      if (res.total > res.data.length) toast(`Exported the first ${formatNumber(res.data.length)} of ${formatNumber(res.total)} trips. Narrow the dates for the rest.`, 'warn');
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- import of old trips (Super Admin) ----------
  function openImport() {
    const out = h('div', { class: 'import-out' });
    const status = h('div', { class: 'status', role: 'status' });
    const previewBtn = h('button', { class: 'btn', type: 'button' }, 'Preview');
    const runBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Import');
    const dlg = h('dialog', { class: 'modal wide-modal', 'aria-label': 'Import old trips' },
      h('h2', {}, 'Import old trips'),
      h('p', {}, 'Reads the IMPORT_Trip_Transactions tab and adds its trips to Trip_Transactions with new Trip IDs. ',
        'Exact duplicates are skipped. Rows whose KM overlap another trip, or with missing or impossible KM, are not imported – they are listed in the Trip_Import_Review tab so you can correct them in the IMPORT tab and run this again. Trips already in OTMS are never added twice.'),
      status, out,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Close'), previewBtn, runBtn));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();

    const row = (k, v, tone) => h('tr', {}, h('td', {}, k), h('td', { class: `num${tone ? ` tone-${tone}` : ''}` }, typeof v === 'number' ? formatNumber(v) : (v || '—')));
    const showSummary = (job) => {
      const s = job.summary;
      mount(out, h('table', { class: 'kv' }, h('tbody', {},
        row('Rows in the IMPORT tab', s.sourceRows),
        row(job.dryRun ? 'Trips to import' : 'Trips imported', job.dryRun ? s.toImport : s.imported, 'good'),
        s.firstDate ? row('Dates', `${formatDate(s.firstDate)} – ${formatDate(s.lastDate)}`) : null,
        s.totalKm ? row('Total KM', s.totalKm) : null,
        !job.dryRun && s.firstId ? row('Trip IDs', `${s.firstId} – ${s.lastId}`) : null,
        row('Already in OTMS (skipped)', s.alreadyInOtms),
        row('Exact duplicates (skipped)', s.duplicates, s.duplicates ? 'warn' : ''),
        row('KM overlaps (not imported, see review tab)', s.overlaps, s.overlaps ? 'bad' : ''),
        row('Missing / impossible KM or date (see review tab)', s.invalid, s.invalid ? 'bad' : ''),
        row('Drivers linked to the driver master', s.driverLinked),
        row('Driver names kept as typed', s.driverNotLinked),
        row('Vehicle not in vehicle master', s.vehicleNotInMaster, s.vehicleNotInMaster ? 'warn' : ''))));
    };

    async function start(dryRun) {
      previewBtn.disabled = true; runBtn.disabled = true; clear(out);
      status.className = 'status'; status.textContent = 'Starting…';
      try {
        let job = await api.post('/api/v1/trips/import', { dryRun });
        while (job.state === 'running') {
          const p = job.progress && job.progress.total ? ` (${formatNumber(job.progress.done)} / ${formatNumber(job.progress.total)})` : '';
          status.textContent = `${job.phase}${p}…`;
          await new Promise((r) => setTimeout(r, 1500));
          if (!dlg.open) return;
          job = await api.get(`/api/v1/trips/import/${job.id}`);
        }
        if (job.state === 'failed') throw Object.assign(new Error(job.error.message), { code: job.error.code });
        showSummary(job);
        if (dryRun) {
          status.textContent = 'Preview ready. Nothing has been written to Trip_Transactions yet. Problem rows are listed in the Trip_Import_Review tab.';
          runBtn.hidden = !job.summary.toImport;
          runBtn.textContent = `Import ${formatNumber(job.summary.toImport)} trips`;
        } else {
          status.className = 'status ok';
          status.textContent = `Done. ${formatNumber(job.summary.imported)} trips imported.`;
          runBtn.hidden = true;
          load();
        }
      } catch (err) {
        status.className = 'status error';
        status.textContent = err.message;
      } finally {
        previewBtn.disabled = false; runBtn.disabled = false;
      }
    }
    previewBtn.addEventListener('click', () => start(true));
    runBtn.addEventListener('click', async () => {
      const ok = await confirmDialog('Import trips?', `${runBtn.textContent} into Trip_Transactions. This adds rows to the sheet and is recorded in the audit log.`, 'Import');
      if (ok) start(false);
    });
  }

  const exportBtn = h('button', { class: 'btn', title: 'Download the filtered trips as CSV' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    tiles,
    h('div', { class: 'tbl-tools' }, h('span', { class: 'grow' }),
      can.manage ? h('button', { class: 'btn', onclick: openImport }, 'Import old trips') : null,
      exportBtn,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add trip') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        ['Trip ID', 'Date', 'Vehicle', 'Driver', 'Route'].map((t) => h('th', {}, t)),
        ['Start KM', 'Closing KM', 'KM', 'Employees'].map((t) => h('th', { class: 'num' }, t)),
        h('th', {}, 'Time'), (can.update || can.delete) ? h('th', {}, '') : null)),
      tbody)),
    pager,
    h('p', { class: 'note' }, 'Totals are for all trips matching the filters. Trips are saved in the Trip_Transactions sheet; deleted trips stay there marked as deleted, and every change is recorded in the audit log.'));
  await load();
}
