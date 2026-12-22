import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, tiles, vehicleTable, pager, downloadCsv, dateRange, toast, periodButtons, autoLatestMonth,
} from './expense.parts.js';

/** Fuel: fuel expense and litres per vehicle (vehicle master by default), fills list, import of the old fuel sheet. */
export async function render(outlet) {
  const can = { delete: auth.can('fuel:delete'), manage: auth.can('fuel:manage') };
  const vehicles = await api.get('/api/v1/vehicles').catch(() => []);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', product: '', scope: 'master', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const productSel = h('select', { 'aria-label': 'Product', onchange: change('product') }, h('option', { value: '' }, 'All products'));
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'master' }, 'Vehicle master only'), h('option', { value: 'all' }, 'All vehicles and generator'), h('option', { value: 'outside' }, 'Only not in the master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    productSel,
    h('input', { type: 'search', placeholder: 'Search bill no, bunk, remarks…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const tileBox = h('div', { class: 'tiles' });
  const productBox = h('div', { class: 'product-cards' });
  const monthBox = h('div', { class: 'card' });
  const bunkBox = h('div', { class: 'card' });
  const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`; };
  const L = (n) => `${formatNumber(n)} L`;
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
      const res = await api.get(`/api/v1/fuel?${qs({ pageSize: 25 })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    if (productSel.options.length === 1) s.products.forEach((p) => productSel.appendChild(h('option', { value: p }, p)));
    tiles(tileBox, [
      ['Fuel expense', money(s.amount), `${formatNumber(s.fills)} fills`],
      ['Total litres', L(Math.round(Object.values(res.byProduct).reduce((a, g) => a + g.litres, 0) * 100) / 100), 'all products'],
      ['Vehicles', formatNumber(s.vehicles)],
      ['Average per fill', s.fills ? money(Math.round((s.amount / s.fills) * 100) / 100) : '—'],
    ]);
    const P = res.byProduct;
    mount(productBox, [
      ['Petrol', P.PETROL, 'petrol'], ['Diesel', P.DIESEL, 'diesel'], ['AdBlue', P.ADBLUE, 'adblue'], ['Coolant', P.COOLANT, 'coolant'],
      ['Other products', P.OTHER, 'other'],
    ].map(([name, g, cls]) => h('div', { class: `tile product ${cls}` },
      h('div', { class: 'k' }, name),
      h('div', { class: 'v' }, money(g.amount)),
      h('div', { class: 'pq' }, h('span', {}, L(g.litres)), h('span', { class: 's' }, `${formatNumber(g.fills)} fills`)),
      cls === 'other' && g.products.length ? h('div', { class: 's' }, g.products.join(', ')) : null)));

    const mTot = res.byMonth.reduce((a, m) => ({ fills: a.fills + m.fills, litres: a.litres + m.litres, diesel: a.diesel + m.dieselLitres, amount: a.amount + m.amount }), { fills: 0, litres: 0, diesel: 0, amount: 0 });
    mount(monthBox,
      h('h2', {}, 'Every month – vehicle master vehicles', h('small', {}, ' all dates')),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Month'), ['Vehicles', 'Fills', 'Diesel (L)', 'All litres', 'Amount'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byMonth.length ? null : h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'No fills for vehicles in the master.')),
          res.byMonth.map((m) => h('tr', {},
            h('td', {}, h('button', { class: 'link', title: 'Show this month', onclick: () => { const [y, mo] = m.month.split('-').map(Number); setRange(`${m.month}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)); } }, monthName(m.month))),
            h('td', { class: 'num' }, formatNumber(m.vehicles)), h('td', { class: 'num' }, formatNumber(m.fills)),
            h('td', { class: 'num' }, formatNumber(m.dieselLitres)), h('td', { class: 'num' }, formatNumber(m.litres)),
            h('td', { class: 'num' }, money(m.amount)))),
          res.byMonth.length ? h('tr', { class: 'total' }, h('td', {}, 'Overall'), h('td', {}),
            h('td', { class: 'num' }, formatNumber(mTot.fills)), h('td', { class: 'num' }, formatNumber(Math.round(mTot.diesel * 100) / 100)),
            h('td', { class: 'num' }, formatNumber(Math.round(mTot.litres * 100) / 100)), h('td', { class: 'num' }, money(Math.round(mTot.amount * 100) / 100))) : null))));

    const bTot = res.byBunk.reduce((a, b) => a + b.amount, 0);
    mount(bunkBox,
      h('h2', {}, 'Bunk-wise expense', h('small', {}, ` ${state.from ? `${formatDate(state.from)} – ${formatDate(state.to || todayIst())}` : 'all dates'}`)),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Bunk'), ['Fills', 'Litres', 'Amount', 'Share'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byBunk.length ? null : h('tr', {}, h('td', { colspan: 5, class: 'empty' }, 'No fills in this period.')),
          res.byBunk.map((b) => h('tr', {},
            h('td', {}, h('b', {}, b.bunk)), h('td', { class: 'num' }, formatNumber(b.fills)), h('td', { class: 'num' }, formatNumber(b.litres)),
            h('td', { class: 'num' }, money(b.amount)), h('td', { class: 'num' }, bTot ? `${((b.amount / bTot) * 100).toFixed(1)}%` : '—'))),
          res.byBunk.length ? h('tr', { class: 'total' }, h('td', {}, 'Total'), h('td', { class: 'num' }, formatNumber(res.byBunk.reduce((a, b) => a + b.fills, 0))),
            h('td', { class: 'num' }, formatNumber(Math.round(res.byBunk.reduce((a, b) => a + b.litres, 0) * 100) / 100)), h('td', { class: 'num' }, money(Math.round(bTot * 100) / 100)), h('td', {})) : null))));

    vehicleTable(vehBox, {
      list: res.byVehicle, outside: res.outside, countLabel: 'Fills', extra: { label: 'Litres', key: 'litres' }, showType: true, showOutside: state.scope !== 'master',
      onPick: (id) => { state.vehicle = id; document.getElementById('f-vehicle').value = id; state.page = 1; load(); },
    });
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
        can.delete ? h('td', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete')) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'fills', go: (p) => { state.page = p; load(); } });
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

  async function runImport() {
    const ok = await confirmDialog('Import old fuel fills?', 'Reads the IMPORT_Fuel_Transactions tab and adds only rows that check out (real date, vehicle, rate, litres, and amount = rate × litres). Other rows are listed in Fuel_Import_Review. Fills already in OTMS are skipped.', 'Import');
    if (!ok) return;
    try {
      const r = await api.post('/api/v1/fuel/import', { dryRun: false });
      toast(`${formatNumber(r.imported)} fills imported (${dateRange(r.firstDate, r.lastDate)}); ${formatNumber(r.reviewRows)} rows in Fuel_Import_Review.`);
      load();
    } catch (err) { toast(err.message, 'bad'); }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    tileBox,
    h('h2', { class: 'sec-title' }, 'By product'),
    productBox,
    h('div', { class: 'two-cards' }, monthBox, bunkBox),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Fuel by vehicle'),
      can.manage ? h('button', { class: 'btn', onclick: runImport }, 'Import old fuel fills') : null, exportBtn),
    busy, vehBox,
    h('h2', { class: 'sec-title' }, 'Fills'),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Date', 'Vehicle', 'Vehicle type', 'Bunk', 'Product'].map((x) => h('th', {}, x)),
        ['Litres', 'Rate', 'Amount', 'KM'].map((x) => h('th', { class: 'num' }, x)), h('th', {}, 'Bill no'), can.delete ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'The vehicle table counts vehicles in the vehicle master only. Saved in the Fuel_Transactions sheet.'));
  await load();
}
