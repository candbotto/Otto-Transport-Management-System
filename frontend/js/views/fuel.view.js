import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, pager, downloadCsv, toast, periodButtons, autoLatestMonth, entryForm,
} from './expense.parts.js';

/** Fuel: fuel by vehicle (vehicle master by default), fills list, add / edit a fill. */
export async function render(outlet) {
  const can = { create: auth.can('fuel:create'), update: auth.can('fuel:update'), delete: auth.can('fuel:delete') };
  const [vehicles, drivers, vendors, cards] = await Promise.all([
    api.get('/api/v1/vehicles').catch(() => []), api.get('/api/v1/drivers?active=1').catch(() => []),
    api.get('/api/v1/vendors').catch(() => []), api.get('/api/v1/fuel-cards').catch(() => []),
  ]);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', vtype: '', product: '', scope: 'master', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const productSel = h('select', { 'aria-label': 'Product', onchange: change('product') }, h('option', { value: '' }, 'All products'));
  const typeSel = h('select', { 'aria-label': 'Vehicle type', onchange: change('vtype') }, h('option', { value: '' }, 'All vehicle types'));
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'master' }, 'Vehicle master only'), h('option', { value: 'all' }, 'All vehicles and generator'), h('option', { value: 'outside' }, 'Only not in the master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    typeSel,
    productSel,
    h('input', { type: 'search', placeholder: 'Search bill no, bunk, remarks…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const vehBox = h('div');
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
      const res = await api.get(`/api/v1/fuel?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    if (productSel.options.length === 1) s.products.forEach((p) => productSel.appendChild(h('option', { value: p }, p)));
    if (typeSel.options.length === 1) (s.vehicleTypes || []).forEach((t) => typeSel.appendChild(h('option', { value: t }, t)));
    drawFuelByVehicle(res.fuelByVehicle || []);
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 11, class: 'empty' }, 'No fuel fills match these filters.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Fuel_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Transaction_Date)),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No)),
        h('td', {}, r.Vehicle_Type || h('span', { class: 's' }, '—')),
        h('td', {}, r.Bunk_Vendor_Name),
        h('td', {}, r.Product_Type),
        h('td', { class: 'num' }, r.Quantity === '' ? '' : formatNumber(r.Quantity)),
        h('td', { class: 'num' }, r.Rate_Per_Unit === '' ? '' : formatNumber(r.Rate_Per_Unit)),
        h('td', { class: 'num' }, money(r.Total_Amount)),
        h('td', { class: 'num' }, r.Odometer_KM === '' ? '—' : formatNumber(r.Odometer_KM)),
        h('td', {}, r.Invoice_Receipt_No, r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        can.update || can.delete ? h('td', { class: 'actions' },
          can.update ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'fills', go: (p) => { state.page = p; load(); } });
  }

  const pretty = (p) => ({ DIESEL: 'Diesel', PETROL: 'Petrol', ADBLUE: 'AdBlue', COOLANT: 'Coolant', OIL: 'Oil', LPG: 'LPG', 'DISTILLED WATER': 'Distilled water' }[p] || p);
  function drawFuelByVehicle(list) {
    const max = Math.max(1, ...list.map((v) => v.amount));
    const sum = (f) => Math.round(list.reduce((a, v) => a + f(v), 0) * 100) / 100;
    const qtyCell = (x) => (x.litres ? [formatNumber(x.litres), h('div', { class: 's' }, money(x.amount))] : h('span', { class: 's' }, '—'));
    const extras = [['coolant', 'Coolant (L)'], ['oil', 'Oil (L)'], ['water', 'Distilled water (L)']];
    mount(vehBox, h('div', { class: 'tbl-wrap' }, h('table', { class: 'fuel-veh' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Vehicle no'), h('th', {}, 'Vehicle type'), h('th', {}, 'Fuel type'),
        h('th', { class: 'num' }, 'Fuel (L)'), h('th', { class: 'num' }, 'Fuel expense'),
        h('th', { class: 'num' }, 'AdBlue (L)'), h('th', { class: 'num' }, 'AdBlue amount'),
        extras.map(([, label]) => h('th', { class: 'num' }, label)),
        h('th', { class: 'num' }, 'Overall expense'), h('th', {}, 'Share %'))),
      h('tbody', {},
        list.length ? null : h('tr', {}, h('td', { colspan: 12, class: 'empty' }, 'No fills for vehicle master vehicles in this period.')),
        list.map((v) => h('tr', {},
          h('td', {}, h('button', { class: 'link', title: 'Show this vehicle only', onclick: () => { state.vehicle = v.Vehicle_ID; document.getElementById('f-vehicle').value = v.Vehicle_ID; state.page = 1; load(); } }, h('b', {}, v.Vehicle_No))),
          h('td', {}, v.Vehicle_Type || h('span', { class: 's' }, '—')),
          h('td', {}, v.Fuel_Type ? h('span', { class: `prod-chip ${v.Fuel_Type.toLowerCase()}`, title: v.fuelTypeFrom === 'fills' ? 'Not set in the vehicle master – taken from the fills' : 'From the vehicle master' }, pretty(v.Fuel_Type)) : h('span', { class: 's' }, '—')),
          h('td', { class: 'num' }, v.fuelLitres ? [formatNumber(v.fuelLitres), h('div', { class: 's' }, `${formatNumber(v.fuelFills)} fills`)] : h('span', { class: 's' }, '—')),
          h('td', { class: 'num' }, v.fuelAmount ? money(v.fuelAmount) : h('span', { class: 's' }, '—')),
          h('td', { class: 'num' }, v.adblue.litres ? formatNumber(v.adblue.litres) : h('span', { class: 's' }, '—')),
          h('td', { class: 'num' }, v.adblue.amount ? money(v.adblue.amount) : h('span', { class: 's' }, '—')),
          extras.map(([k]) => h('td', { class: 'num' }, qtyCell(v[k]))),
          h('td', { class: 'num' }, h('b', {}, money(v.amount))),
          h('td', { class: 'bar-cell' }, h('span', { class: 'bar' }, h('i', { style: { width: `${(v.amount / max) * 100}%` } })), h('span', { class: 's' }, ` ${v.share.toFixed(1)}%`)))),
        list.length ? h('tr', { class: 'total' },
          h('td', {}, `Total – ${formatNumber(list.length)} vehicles`), h('td', {}), h('td', {}),
          h('td', { class: 'num' }, formatNumber(sum((v) => v.fuelLitres))), h('td', { class: 'num' }, money(sum((v) => v.fuelAmount))),
          h('td', { class: 'num' }, formatNumber(sum((v) => v.adblue.litres))), h('td', { class: 'num' }, money(sum((v) => v.adblue.amount))),
          extras.map(([k]) => h('td', { class: 'num' }, formatNumber(sum((v) => v[k].litres)))),
          h('td', { class: 'num' }, money(sum((v) => v.amount))), h('td', {}, '100%')) : null))));
  }

  const PRODUCTS = [['DIESEL', 'Diesel'], ['PETROL', 'Petrol'], ['ADBLUE', 'AdBlue'], ['COOLANT', 'Coolant'], ['OIL', 'Oil'], ['DISTILLED WATER', 'Distilled water'], ['LPG', 'LPG']];
  function openForm(record) {
    const rec = record ? { ...record, Driver_Name: record.Driver_ID ? '' : record.Driver_Name, Bunk_Vendor_Name: record.Vendor_ID ? '' : record.Bunk_Vendor_Name } : null;
    entryForm({
      title: record ? record.Fuel_ID : 'fuel fill',
      record: rec,
      fields: [
        { key: 'Transaction_Date', label: 'Date', type: 'date', required: true, value: todayIst() },
        { key: 'Vehicle_ID', label: 'Vehicle no', type: 'select', required: true, options: vehicles.filter((v) => v.Status !== 'Inactive').map((v) => [v.Vehicle_ID, `${v.Vehicle_No}${v.Vehicle_Type ? ` · ${v.Vehicle_Type}` : ''}`]), missingLabel: (r) => r.Vehicle_No },
        { key: 'Product_Type', label: 'Product', type: 'select', required: true, options: PRODUCTS, value: 'DIESEL' },
        { key: 'Quantity', label: 'Litres', type: 'number', step: '0.01', required: true },
        { key: 'Rate_Per_Unit', label: 'Rate per litre (₹)', type: 'number', step: '0.01', required: true },
        { key: 'Total_Amount', label: 'Amount (₹)', type: 'number', step: '0.01', hint: 'Leave blank – worked out as rate × litres' },
        { key: 'Vendor_ID', label: 'Bunk', type: 'select', options: vendors.filter((v) => /fuel/i.test(v.Vendor_Category || '')).concat(vendors.filter((v) => !/fuel/i.test(v.Vendor_Category || ''))).map((v) => [v.Vendor_ID, v.Vendor_Name]), emptyLabel: '— Not in vendor master —', missingLabel: (r) => r.Bunk_Vendor_Name },
        { key: 'Bunk_Vendor_Name', label: 'Bunk name (if not in the list)', upper: true, max: 100 },
        { key: 'Driver_ID', label: 'Driver', type: 'select', options: drivers.map((d) => [d.Driver_ID, d.Driver_Name]), missingLabel: (r) => r.Driver_Name },
        { key: 'Odometer_KM', label: 'Odometer KM', type: 'number', step: '1' },
        { key: 'Invoice_Receipt_No', label: 'Bill no', max: 40 },
        { key: 'Fuel_Card_ID', label: 'Fuel card', type: 'select', options: cards.map((c) => [c.Card_ID, `${c.Card_Reference || c.Card_ID}${c.Vehicle_No ? ` · ${c.Vehicle_No}` : ''}`]) },
        { key: 'Remarks', label: 'Remarks', type: 'textarea', wide: true },
      ],
      extra: (els) => {
        const out = h('div', { class: 's' });
        const calc = () => {
          const q = Number(els.Quantity.value); const r = Number(els.Rate_Per_Unit.value);
          out.textContent = q > 0 && r > 0 ? `Rate × litres = ${money(Math.round(q * r * 100) / 100)}` : '';
        };
        els.Quantity.addEventListener('input', calc); els.Rate_Per_Unit.addEventListener('input', calc); calc();
        return out;
      },
      note: 'The same vehicle, date, bill no, litres and amount cannot be entered twice.',
      save: async (payload) => {
        const saved = record
          ? await api.patch(`/api/v1/fuel/${encodeURIComponent(record.Fuel_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/fuel', payload);
        toast(record ? `${saved.Fuel_ID} updated` : `Added ${saved.Fuel_ID} · ${money(saved.Total_Amount)}`);
        load();
      },
    });
  }

  async function remove(r) {
    if (!await confirmDialog('Delete fuel fill?', `${r.Fuel_ID} – ${r.Vehicle_No}, ${formatDate(r.Transaction_Date)}, ${money(r.Total_Amount)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/fuel/${encodeURIComponent(r.Fuel_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Fuel_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/fuel?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-fuel-${state.from || 'all'}-to-${state.to || todayIst()}.csv`, ['Fuel_ID', 'Transaction_Date', 'Vehicle_ID', 'Vehicle_No', 'Vehicle_Type', 'Vendor_ID', 'Bunk_Vendor_Name',
        'Product_Type', 'Quantity', 'Rate_Per_Unit', 'Total_Amount', 'Odometer_KM', 'Invoice_Receipt_No', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Fills', h('small', {}, ' latest entered first')),
      exportBtn, can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Vehicle', 'Vehicle type', 'Bunk', 'Product'].map((x) => h('th', {}, x)),
        ['Litres', 'Rate', 'Amount', 'KM'].map((x) => h('th', { class: 'num' }, x)), h('th', {}, 'Bill no'), can.update || can.delete ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('h2', { class: 'sec-title' }, 'Fuel by vehicle – vehicle master vehicles'),
    vehBox,
    h('p', { class: 'note' }, 'The vehicle table counts vehicles in the vehicle master only. Saved in the Fuel_Transactions sheet.'));
  await load();
}
