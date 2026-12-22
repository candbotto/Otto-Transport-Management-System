import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, tiles, pager, downloadCsv, dateRange, toast, periodButtons, autoLatestMonth,
} from './expense.parts.js';

const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`; };

/** Maintenance: bills with vendor from the vendor master, vehicle-wise / vendor-wise / monthly expense. */
export async function render(outlet) {
  const can = { delete: auth.can('maintenance:delete'), manage: auth.can('maintenance:manage') };
  const vehicles = await api.get('/api/v1/vehicles').catch(() => []);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', vtype: '', vendor: '', scope: 'all', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const typeSel = h('select', { 'aria-label': 'Vehicle type', onchange: change('vtype') }, h('option', { value: '' }, 'All vehicle types'));
  const vendorSel = h('select', { 'aria-label': 'Vendor', onchange: change('vendor'), id: 'f-vendor' }, h('option', { value: '' }, 'All vendors'), h('option', { value: 'none' }, 'Not in vendor master'));
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'all' }, 'All bills'), h('option', { value: 'master' }, 'Vehicle master vehicles'), h('option', { value: 'outside' }, 'No vehicle / not in master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    typeSel, vendorSel,
    h('input', { type: 'search', placeholder: 'Search work, bill no, vendor…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const tileBox = h('div', { class: 'tiles' });
  const vehBox = h('div');
  const monthBox = h('div', { class: 'card' });
  const vendorBox = h('div', { class: 'card' });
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
      const res = await api.get(`/api/v1/maintenance?${qs({ pageSize: 25 })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) { if (mine === seq) toast(err.message, 'bad'); } finally { if (mine === seq) busy.hidden = true; }
  }

  const pick = (key, id, value) => { state[key] = value; document.getElementById(id).value = value; state.page = 1; load(); };

  function draw(res) {
    const s = res.summary;
    if (typeSel.options.length === 1) s.vehicleTypes.forEach((x) => typeSel.appendChild(h('option', { value: x }, x)));
    if (vendorSel.options.length === 2) s.vendors.forEach((v) => vendorSel.appendChild(h('option', { value: v.id }, v.name)));
    tiles(tileBox, [
      ['Maintenance expense', money(s.total), `${formatNumber(s.entries)} bills`],
      ['Spares', money(s.spares)],
      ['Labour', money(s.labour)],
      ['Vehicles', formatNumber(s.vehicles), `${formatNumber(s.vendorLinked)} bills from vendor master vendors`],
    ]);

    const vTot = res.byVehicle.reduce((a, v) => ({ jobs: a.jobs + v.jobs, spares: a.spares + v.spares, labour: a.labour + v.labour, total: a.total + v.total }), { jobs: 0, spares: 0, labour: 0, total: 0 });
    const max = Math.max(1, ...res.byVehicle.map((v) => v.total));
    mount(vehBox, h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Vehicle no'), h('th', {}, 'Vehicle type'), ['Bills', 'Spares', 'Labour', 'Total expense'].map((x) => h('th', { class: 'num' }, x)), h('th', {}, 'Share %'))),
      h('tbody', {},
        res.byVehicle.length ? null : h('tr', {}, h('td', { colspan: 7, class: 'empty' }, 'No bills for vehicle master vehicles in this period.')),
        res.byVehicle.map((v) => h('tr', {},
          h('td', {}, h('button', { class: 'link', title: 'Show this vehicle only', onclick: () => pick('vehicle', 'f-vehicle', v.Vehicle_ID) }, h('b', {}, v.Vehicle_No))),
          h('td', {}, v.Vehicle_Type || h('span', { class: 's' }, '—')),
          h('td', { class: 'num' }, formatNumber(v.jobs)), h('td', { class: 'num' }, money(v.spares)), h('td', { class: 'num' }, money(v.labour)),
          h('td', { class: 'num' }, h('b', {}, money(v.total))),
          h('td', { class: 'bar-cell' }, h('span', { class: 'bar' }, h('i', { style: { width: `${(v.total / max) * 100}%` } })), h('span', { class: 's' }, ` ${v.share.toFixed(1)}%`)))),
        res.byVehicle.length ? h('tr', { class: 'total' }, h('td', {}, `Total – ${formatNumber(res.byVehicle.length)} vehicles`), h('td', {}),
          h('td', { class: 'num' }, formatNumber(vTot.jobs)), h('td', { class: 'num' }, money(vTot.spares)), h('td', { class: 'num' }, money(vTot.labour)),
          h('td', { class: 'num' }, money(vTot.total)), h('td', {}, '100%')) : null,
        res.outside.rows && state.scope !== 'master' ? h('tr', { class: 'sub' }, h('td', { colspan: 2 }, 'No vehicle or not in the vehicle master (not in totals above)'),
          h('td', { class: 'num' }, formatNumber(res.outside.rows)), h('td', {}), h('td', {}), h('td', { class: 'num' }, money(res.outside.amount)), h('td', {})) : null))));

    const mTot = res.byMonth.reduce((a, m) => ({ jobs: a.jobs + m.jobs, spares: a.spares + m.spares, labour: a.labour + m.labour, total: a.total + m.total }), { jobs: 0, spares: 0, labour: 0, total: 0 });
    mount(monthBox, h('h2', {}, 'Every month – vehicle master vehicles', h('small', {}, ' all dates')),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Month'), ['Vehicles', 'Bills', 'Spares', 'Labour', 'Total'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byMonth.map((m) => h('tr', {},
            h('td', {}, h('button', { class: 'link', title: 'Show this month', onclick: () => { const [y, mo] = m.month.split('-').map(Number); setRange(`${m.month}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)); } }, monthName(m.month))),
            h('td', { class: 'num' }, formatNumber(m.vehicles)), h('td', { class: 'num' }, formatNumber(m.jobs)),
            h('td', { class: 'num' }, money(m.spares)), h('td', { class: 'num' }, money(m.labour)), h('td', { class: 'num' }, money(m.total)))),
          res.byMonth.length ? h('tr', { class: 'total' }, h('td', {}, 'Overall'), h('td', {}), h('td', { class: 'num' }, formatNumber(mTot.jobs)),
            h('td', { class: 'num' }, money(Math.round(mTot.spares))), h('td', { class: 'num' }, money(Math.round(mTot.labour))), h('td', { class: 'num' }, money(Math.round(mTot.total)))) : null))));

    mount(vendorBox, h('h2', {}, 'Vendor-wise expense', h('small', {}, ` ${state.from ? `${formatDate(state.from)} – ${formatDate(state.to || todayIst())}` : 'all dates'}`)),
      h('div', { class: 'tbl-wrap scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Vendor'), ['Bills', 'Amount', 'Share'].map((x) => h('th', { class: 'num' }, x)))),
        h('tbody', {},
          res.byVendor.map((v) => h('tr', {},
            h('td', {}, v.Vendor_ID ? h('button', { class: 'link', title: 'Show this vendor only', onclick: () => pick('vendor', 'f-vendor', v.Vendor_ID) }, h('b', {}, v.vendor)) : h('span', {}, v.vendor, h('span', { class: 'pill muted' }, 'not in master'))),
            h('td', { class: 'num' }, formatNumber(v.jobs)), h('td', { class: 'num' }, money(v.total)), h('td', { class: 'num' }, `${v.share.toFixed(1)}%`)))))));

    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 12, class: 'empty' }, 'No maintenance bills match these filters.')));
    for (const r of res.data) {
      tbody.appendChild(h('tr', {},
        h('td', {}, r.Maintenance_ID),
        h('td', { class: 'nowrap' }, formatDate(r.Maintenance_Date)),
        h('td', { class: 'nowrap' }, r.Bill_Date ? formatDate(r.Bill_Date) : h('span', { class: 's' }, '—')),
        h('td', { class: 'nowrap' }, r.Vehicle_No ? h('b', {}, r.Vehicle_No) : h('span', { class: 's' }, '—')),
        h('td', {}, r.Vehicle_Type || h('span', { class: 's' }, '—')),
        h('td', {}, r.Vendor_Name, r.Vendor_ID ? null : h('div', {}, h('span', { class: 'pill muted' }, 'not in master'))),
        h('td', { class: 'work-cell' }, r.Work_Description, r.Remarks ? h('div', { class: 's' }, r.Remarks) : null),
        h('td', { class: 'nowrap' }, r.Bill_No || h('span', { class: 's' }, '—')),
        h('td', { class: 'num' }, r.Spare_Amount ? money(r.Spare_Amount) : h('span', { class: 's' }, '—')),
        h('td', { class: 'num' }, r.Labour_Amount ? money(r.Labour_Amount) : h('span', { class: 's' }, '—')),
        h('td', { class: 'num' }, h('b', {}, money(r.Total_Amount))),
        can.delete ? h('td', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete')) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'bills', go: (p) => { state.page = p; load(); } });
  }

  async function remove(r) {
    if (!await confirmDialog('Delete maintenance bill?', `${r.Maintenance_ID} – ${r.Vehicle_No || 'no vehicle'}, ${formatDate(r.Maintenance_Date)}, ${money(r.Total_Amount)}. It stays in the sheet marked as deleted.`, 'Delete')) return;
    try { await api.del(`/api/v1/maintenance/${encodeURIComponent(r.Maintenance_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.Maintenance_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/maintenance?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-maintenance-${state.from || 'all'}-to-${state.to || todayIst()}.csv`, ['Maintenance_ID', 'Maintenance_Date', 'Bill_Date', 'Bill_No', 'Vendor_ID', 'Vendor_Name',
        'Vehicle_ID', 'Vehicle_No', 'Vehicle_Type', 'Work_Description', 'Spare_Amount', 'Labour_Amount', 'Other_Amount', 'Total_Amount', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  async function runImport() {
    if (!await confirmDialog('Import old maintenance bills?', 'Reads the IMPORT_Maintenance_Transactions tab and adds every readable row, with vendors matched to the vendor master. Exact repeats and rows that cannot be read are listed in Maintenance_Import_Review. Bills already in OTMS are skipped.', 'Import')) return;
    try {
      const r = await api.post('/api/v1/maintenance/import', { dryRun: false });
      toast(`${formatNumber(r.imported)} bills imported (${dateRange(r.firstDate, r.lastDate)}); ${formatNumber(r.vendorLinked)} linked to the vendor master.`);
      first = true;
      load();
    } catch (err) { toast(err.message, 'bad'); }
  }

  async function relink() {
    if (!await confirmDialog('Link vendors again?', 'Bills that are not linked to a vendor are matched again against the vendor master as it is now (for example after adding new vendors). Linked bills are not changed.', 'Link vendors')) return;
    try {
      const r = await api.post('/api/v1/maintenance/relink-vendors', { dryRun: false });
      toast(r.linked ? `${formatNumber(r.linked)} bills linked: ${Object.entries(r.byVendor).map(([n, c]) => `${n} (${formatNumber(c)})`).join(', ')}` : 'No more bills could be linked to the vendor master.');
      vendorSel.length = 2;
      load();
    } catch (err) { toast(err.message, 'bad'); }
  }

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    tileBox,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Maintenance by vehicle – vehicle master vehicles'),
      can.manage ? h('button', { class: 'btn', onclick: relink, title: 'Match unlinked bills to the vendor master again' }, 'Link vendors again') : null,
      can.manage ? h('button', { class: 'btn', onclick: runImport }, 'Import old maintenance') : null, exportBtn),
    busy, vehBox,
    monthBox, vendorBox,
    h('h2', { class: 'sec-title' }, 'Bills'),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['ID', 'Entry date', 'Bill date', 'Vehicle no', 'Vehicle type', 'Vendor', 'Work'].map((x) => h('th', {}, x)), h('th', {}, 'Bill no'),
        ['Spares', 'Labour', 'Total'].map((x) => h('th', { class: 'num' }, x)), can.delete ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'Entry date is the date the work was entered (the period filters and monthly totals use it); Bill date is the date on the vendor\'s bill. Vendors are linked to the vendor master where the name could be matched; other names are kept as written. Saved in the Maintenance_Transactions sheet.'));
  await load();
}
