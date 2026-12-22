import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import {
  money, monthStart, tiles, vehicleTable, pager, downloadCsv, importDialog, dateRange, toast, periodButtons, autoLatestMonth,
} from './expense.parts.js';

const STATUSES = ['Toll', 'Toll correction', 'Tag fee', 'Recharge', 'Balance transfer'];
const PILL = { Toll: 'good', 'Toll correction': 'warn', 'Tag fee': 'warn', Recharge: 'muted', 'Balance transfer': 'muted' };

/** FASTag: toll expense per vehicle (vehicle master only by default), transactions, statement import. */
export async function render(outlet) {
  const can = { import: auth.can('fastag:create'), delete: auth.can('fastag:delete') };
  const vehicles = await api.get('/api/v1/vehicles').catch(() => []);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', status: '', scope: 'master', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'master' }, 'Vehicle master only'), h('option', { value: 'all' }, 'All vehicles on the statement'),
      h('option', { value: 'outside' }, 'Only vehicles not in the master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('select', { 'aria-label': 'Type', onchange: change('status') }, h('option', { value: '' }, 'All types'), STATUSES.map((s) => h('option', { value: s }, s))),
    h('input', { type: 'search', placeholder: 'Search plaza, reference…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

  const tileBox = h('div', { class: 'tiles' });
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
      const res = await api.get(`/api/v1/fastag?${qs({ pageSize: 25 })}`, { full: true });
      if (mine !== seq) return;
      if (first) { first = false; if (autoLatestMonth(res, state, setRange)) return; }
      state.page = res.page;
      draw(res);
    } catch (err) {
      if (mine === seq) toast(err.message, 'bad');
    } finally { if (mine === seq) busy.hidden = true; }
  }

  function draw(res) {
    const s = res.summary;
    tiles(tileBox, [
      ['FASTag expense', money(s.expense), 'Tolls + corrections + tag fees'],
      ['Toll crossings', formatNumber(s.crossings), `Tolls ${money(s.tolls)}`],
      ['Vehicles', formatNumber(s.vehicles)],
      ['Recharged', money(s.recharged), 'Money added to the tags (not an expense)'],
    ]);
    vehicleTable(vehBox, {
      list: res.byVehicle, outside: res.outside, countLabel: 'Crossings', showOutside: state.scope !== 'master',
      onPick: (id) => { state.vehicle = id; document.getElementById('f-vehicle').value = id; state.page = 1; load(); },
    });
    clear(tbody);
    if (!res.data.length) tbody.appendChild(h('tr', {}, h('td', { colspan: 7, class: 'empty' }, 'No FASTag transactions match these filters.')));
    for (const r of res.data) {
      const when = String(r.Transaction_Date || '');
      tbody.appendChild(h('tr', {},
        h('td', { class: 'nowrap' }, formatDate(when.slice(0, 10)), h('div', { class: 's' }, when.slice(11, 16))),
        h('td', { class: 'nowrap' }, h('b', {}, r.Vehicle_No), r.Vehicle_ID ? null : h('div', {}, h('span', { class: 'pill muted' }, 'Not in master'))),
        h('td', {}, r.Plaza_Name || h('span', { class: 's' }, r.Remarks)),
        h('td', {}, h('span', { class: `pill ${PILL[r.Transaction_Status] || 'muted'}` }, r.Transaction_Status)),
        h('td', { class: 'num' }, money(r.Toll_Amount)),
        h('td', { class: 's' }, r.Transaction_Reference),
        can.delete ? h('td', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete')) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'transactions', go: (p) => { state.page = p; load(); } });
  }

  async function remove(r) {
    if (!await confirmDialog('Delete FASTag transaction?', `${r.FASTag_Transaction_ID} – ${r.Vehicle_No}, ${money(r.Toll_Amount)}. It stays in the sheet marked as deleted. Importing the same statement again will not bring it back.`, 'Delete')) return;
    try { await api.del(`/api/v1/fastag/${encodeURIComponent(r.FASTag_Transaction_ID)}?expectedVersion=${r.Version}`); toast(`Deleted ${r.FASTag_Transaction_ID}`); } catch (err) { toast(err.message, 'bad'); }
    load();
  }

  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      const res = await api.get(`/api/v1/fastag?${qs({ export: '1', pageSize: 50000, page: 1 })}`, { full: true });
      downloadCsv(`otms-fastag-${state.from}-to-${state.to}.csv`, ['FASTag_Transaction_ID', 'Transaction_Date', 'Vehicle_ID', 'Vehicle_No_Snapshot', 'FASTag_Card_ID',
        'Plaza_Name', 'Lane_ID', 'Toll_Amount', 'Transaction_Status', 'Transaction_Reference', 'Remarks'], res.data);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  }

  const openImport = () => importDialog({
    title: 'Import FASTag statements',
    intro: 'Choose one or more FASTag account statements as downloaded from the bank (the monthly .xls files). Every row is kept, matched to the FASTag sheet columns. Rows already imported (same Unique Transaction ID) are skipped, so the same month can be imported again safely. Vehicles not in the vehicle master are saved but left out of the vehicle reports.',
    endpoint: '/api/v1/fastag/import', accept: '.xls,.xlsx,.html,.htm,.csv', multiple: true,
    summaryRows: (s, dry) => [
      ['Rows read', s.rows],
      [dry ? 'New transactions to import' : 'Transactions imported', dry ? s.toImport : s.imported, 'good'],
      s.firstDate ? ['Dates', dateRange(s.firstDate, s.lastDate)] : null,
      ['FASTag expense (vehicle master)', money(s.expense)],
      ['Already in OTMS (skipped)', s.alreadyIn],
      ['Repeated in the files (skipped)', s.repeatedInFile, s.repeatedInFile ? 'warn' : ''],
      ['Vehicle not in the vehicle master (saved, not in reports)', s.outsideMaster, s.outsideMaster ? 'warn' : ''],
      ['Total lines / unreadable rows', `${formatNumber(s.totals || 0)} / ${formatNumber(s.unreadable || 0)}`],
    ],
    onDone: load,
  });

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', {}, filters, periodButtons(setRange)),
    tileBox,
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Expense by vehicle'),
      can.import ? h('button', { class: 'btn primary', onclick: openImport }, 'Import statements') : null, exportBtn),
    busy, vehBox,
    h('h2', { class: 'sec-title' }, 'Transactions'),
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Date', 'Vehicle', 'Plaza', 'Type'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'), h('th', {}, 'Reference'), can.delete ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'Amount: money spent is positive, money received (recharges, refunds) negative. FASTag expense = tolls + toll corrections + tag fees; recharges and transfers between tags are not counted. Saved in the FASTag_Transactions sheet.'));
  await load();
}
