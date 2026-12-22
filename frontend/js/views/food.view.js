import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { dialog, confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, tiles, vehicleTable, pager, downloadCsv, importDialog, dateRange, toast, periodButtons, autoLatestMonth,
} from './expense.parts.js';

const OTHER = '__other__';

/** Food allowance: expense per vehicle (vehicle master), entries with add/edit, import of the old sheet. */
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
    h('input', { type: 'search', placeholder: 'Driver', 'aria-label': 'Driver', oninput: typed('driver') }),
    h('input', { type: 'search', placeholder: 'Search purpose, remarks…', 'aria-label': 'Search', oninput: typed('q') }));

  const tileBox = h('div', { class: 'tiles' });
  const vehBox = h('div');
  const driverBox = h('div', { class: 'card' });
  const monthBox = h('div', { class: 'card' });
  const driverChip = h('span');
  const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`; };
  const tbody = h('tbody');
  const pagerBox = h('div', { class: 'pager' });
  const busy = h('div', { class: 'progress', hidden: true }, h('i'));
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...state, ...extra }).filter(([, v]) => v !== '' && v !== undefined)).toString();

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
      const res = await api.get(`/api/v1/food?${qs({ pageSize: 25 })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    tiles(tileBox, [
      ['Food expense', money(s.amount), `${formatNumber(s.entries)} entries`],
      ['Linked to vehicles', money(s.vehicleAmount), `${formatNumber(s.vehicles)} vehicles in the master`],
      ['Not linked to a vehicle', money(s.amount - s.vehicleAmount)],
      ['Drivers', formatNumber(s.drivers)],
    ]);
    mount(driverChip, state.driverKey ? h('span', { class: 'pill warn' }, `Driver: ${(res.byDriver[0] || {}).Driver_Name || state.driverKey} `,
      h('button', { class: 'link', title: 'Show all drivers', onclick: () => { state.driverKey = ''; state.page = 1; load(); } }, '✕')) : null);
    const dTot = res.byDriver.reduce((a, d) => ({ entries: a.entries + d.entries, amount: a.amount + d.amount }), { entries: 0, amount: 0 });
    mount(driverBox, h('h2', {}, 'Driver-wise food expense', h('small', {}, ` ${state.from ? `${formatDate(state.from)} – ${formatDate(state.to || todayIst())}` : 'all dates'}`)),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Driver'), h('th', {}, 'Emp no'), h('th', {}, 'Vehicles'), ['Entries', 'Amount', 'Share'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byDriver.length ? null : h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'No entries in this period.')),
          res.byDriver.map((d) => h('tr', {},
            h('td', {}, h('button', { class: 'link', title: 'Show this driver only', onclick: () => { state.driverKey = d.key; state.page = 1; load(); } }, h('b', {}, d.Driver_Name))),
            h('td', {}, d.empNos.join(', ') || h('span', { class: 's' }, '—')),
            h('td', { class: 's' }, d.vehicles.slice(0, 3).join(', ') + (d.vehicles.length > 3 ? ` +${d.vehicles.length - 3}` : '') || '—'),
            h('td', { class: 'num' }, formatNumber(d.entries)), h('td', { class: 'num' }, money(d.amount)), h('td', { class: 'num' }, `${d.share.toFixed(1)}%`))),
          res.byDriver.length ? h('tr', { class: 'total' }, h('td', {}, `Total – ${formatNumber(res.byDriver.length)} drivers`), h('td', {}), h('td', {}),
            h('td', { class: 'num' }, formatNumber(dTot.entries)), h('td', { class: 'num' }, money(Math.round(dTot.amount * 100) / 100)), h('td', {})) : null))));

    const mTot = res.byMonth.reduce((a, m) => ({ entries: a.entries + m.entries, amount: a.amount + m.amount, vehicleAmount: a.vehicleAmount + m.vehicleAmount }), { entries: 0, amount: 0, vehicleAmount: 0 });
    mount(monthBox, h('h2', {}, 'Every month', h('small', {}, ' all dates')),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Month'), ['Drivers', 'Vehicles', 'Entries', 'Amount', 'Linked to vehicles'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byMonth.map((m) => h('tr', {},
            h('td', {}, h('button', { class: 'link', title: 'Show this month', onclick: () => { const [y, mo] = m.month.split('-').map(Number); setRange(`${m.month}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)); } }, monthName(m.month))),
            h('td', { class: 'num' }, formatNumber(m.drivers)), h('td', { class: 'num' }, formatNumber(m.vehicles)), h('td', { class: 'num' }, formatNumber(m.entries)),
            h('td', { class: 'num' }, money(m.amount)), h('td', { class: 'num' }, money(m.vehicleAmount)))),
          res.byMonth.length ? h('tr', { class: 'total' }, h('td', {}, 'Overall'), h('td', {}), h('td', {}), h('td', { class: 'num' }, formatNumber(mTot.entries)),
            h('td', { class: 'num' }, money(Math.round(mTot.amount))), h('td', { class: 'num' }, money(Math.round(mTot.vehicleAmount)))) : null))));

    vehicleTable(vehBox, {
      list: res.byVehicle, outside: res.outside, countLabel: 'Entries',
      onPick: (id) => { state.vehicle = id; document.getElementById('f-vehicle').value = id; state.page = 1; load(); },
    });
    const actions = can.update || can.delete;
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
        actions ? h('td', { class: 'actions' },
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'entries', go: (p) => { state.page = p; load(); } });
  }

  function openForm(record) {
    const editing = Boolean(record);
    const src = record || { Allowance_Date: todayIst() };
    const errs = {};
    const field = (key, label, el, req, hint) => {
      errs[key] = h('div', { class: 'field-error' });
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
    const type = h('input', { id: 'f-type', maxlength: 40, value: src.Allocation_Type || '', placeholder: 'e.g. Breakfast, Lunch, OT' });
    const amount = h('input', { id: 'f-amt', type: 'number', min: 1, step: '0.01', inputmode: 'decimal', value: src.Allowance_Amount ?? '' });
    const remarks = h('textarea', { id: 'f-rem', rows: 2, maxlength: 500 }, src.Remarks || '');

    dialog(editing ? `Edit ${record.Food_ID}` : 'Add food allowance', h('div', { class: 'form-grid' },
      field('Allowance_Date', 'Date', date, true),
      field('Allowance_Amount', 'Amount (₹)', amount, true),
      field('Driver_ID', 'Driver', h('div', { class: 'stack' }, drv, drvName), true),
      field('Employee_No', 'Employee no', emp, false, h('div', { class: 's' }, 'Filled from the driver master when the driver has one.')),
      field('Vehicle_ID', 'Vehicle', veh, false, h('div', { class: 's' }, 'Needed for the vehicle-wise report.')),
      field('Purpose_Of_Work', 'Purpose / route', purpose),
      field('Allocation_Type', 'Allowance type', type),
      h('div', { class: 'wide' }, field('Remarks', 'Remarks', remarks)),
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
      try {
        if (editing && !Object.keys(payload).length) return true;
        const saved = editing
          ? await api.patch(`/api/v1/food/${encodeURIComponent(record.Food_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/food', payload);
        toast(editing ? `${saved.Food_ID} updated` : `Added ${saved.Food_ID} · ${money(saved.Allowance_Amount)}`);
        load();
        return true;
      } catch (err) {
        const fields = (err.details && err.details.fields) || {};
        Object.entries(fields).forEach(([k, m]) => { if (errs[k]) errs[k].textContent = m; });
        if (err.code === 'CONFLICT') { load(); setError('Someone else changed this entry. Reload and try again.'); } else if (!Object.keys(fields).some((k) => errs[k])) setError(err.message);
        return false;
      }
    }).classList.add('wide-modal');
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

  const openImport = () => importDialog({
    title: 'Import food expenses',
    intro: 'Choose the food expenses Excel file (columns Date, Emp No & Vehicle No, Driver Name, Route, Amt). Rows are matched to the Food_Allowance columns. A vehicle number in the file links the row to that vehicle; otherwise the vehicle the same driver drove that day (from Trips) is used when only one fits – import trips first for the best match. Duplicates are skipped.',
    endpoint: '/api/v1/food/import', accept: '.xlsx,.csv,.xls', multiple: false,
    summaryRows: (s, dry) => [
      ['Rows read', s.rows],
      [dry ? 'Entries to import' : 'Entries imported', dry ? s.toImport : s.imported, 'good'],
      s.firstDate ? ['Dates', dateRange(s.firstDate, s.lastDate)] : null,
      ['Total amount', money(s.amount)],
      ['Linked to a vehicle', money(s.vehicleAmount)],
      ['Vehicle from the file', s.vehicleFromSheet],
      ['Vehicle from that day\'s trip', s.vehicleFromTrips],
      ['No vehicle found (kept, shown as "not linked")', s.noVehicle, s.noVehicle ? 'warn' : ''],
      ['Driver linked by employee number', s.driverLinked],
      ['Duplicates skipped (in file / already in OTMS)', `${formatNumber(s.repeatedInFile || 0)} / ${formatNumber(s.alreadyIn || 0)}`],
      ['Unreadable rows', s.unreadable, s.unreadable ? 'bad' : ''],
    ],
    onDone: load,
  });

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    tileBox,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Expense by vehicle'),
      can.manage ? h('button', { class: 'btn', onclick: openImport }, 'Import food expenses') : null, exportBtn,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy, vehBox,
    driverBox, monthBox,
    h('h2', { class: 'sec-title' }, 'Entries ', driverChip),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Driver', 'Emp no', 'Vehicle', 'Purpose'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'), (can.update || can.delete) ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'The vehicle table counts only vehicles in the vehicle master. Saved in the Food_Allowance sheet; deleted entries stay there marked as deleted.'));
  await load();
}
