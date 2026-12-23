import { h, mount, clear, formatDate, formatNumber, todayIst } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import { readTableFile } from '../core/fileread.js';
import {
  money, monthStart, pager, downloadCsv, toast, autoLatestMonth, entryForm, filterBar, latestEntry,
} from './expense.parts.js';

const STATUSES = ['Toll', 'Toll correction', 'Tag fee', 'Recharge', 'Balance transfer'];
const PILL = { Toll: 'good', 'Toll correction': 'warn', 'Tag fee': 'warn', Recharge: 'muted', 'Balance transfer': 'muted' };

const ENTRY_TYPES = ['Toll', 'Tag fee', 'Toll correction', 'Recharge'];

/** FASTag: toll expense per vehicle (vehicle master only by default), transactions, add / edit a transaction. */
export async function render(outlet) {
  const can = { create: auth.can('fastag:create'), update: auth.can('fastag:update'), delete: auth.can('fastag:delete') };
  const vehicles = await api.get('/api/v1/vehicles').catch(() => []);
  const state = { from: monthStart(), to: todayIst(), vehicle: '', status: '', scope: 'all', q: '', page: 1 };

  const change = (key) => (e) => { state[key] = e.target.value.trim(); state.page = 1; load(); };
  let t;
  const filters = h('div', { class: 'filters trip-filters' },
    h('label', {}, h('b', {}, 'From '), h('input', { type: 'date', id: 'f-from', value: state.from, 'aria-label': 'From date', onchange: change('from') })),
    h('label', {}, h('b', {}, 'To '), h('input', { type: 'date', id: 'f-to', value: state.to, 'aria-label': 'To date', onchange: change('to') })),
    h('select', { 'aria-label': 'Vehicles', onchange: change('scope') },
      h('option', { value: 'all' }, 'All vehicles'), h('option', { value: 'master' }, 'Vehicle master only'),
      h('option', { value: 'outside' }, 'Only vehicles not in the master')),
    h('select', { 'aria-label': 'Vehicle', onchange: change('vehicle'), id: 'f-vehicle' }, h('option', { value: '' }, 'Every vehicle'),
      vehicles.map((v) => h('option', { value: v.Vehicle_ID }, v.Vehicle_No))),
    h('select', { 'aria-label': 'Type', onchange: change('status') }, h('option', { value: '' }, 'All types'), STATUSES.map((s) => h('option', { value: s }, s))),
    h('input', { type: 'search', placeholder: 'Search plaza, reference…', 'aria-label': 'Search', oninput: (e) => { clearTimeout(t); t = setTimeout(() => change('q')(e), 400); } }));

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
      const res = await api.get(`/api/v1/fastag?${qs({ pageSize: 15, sort: 'entered' })}`, { full: true });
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
        can.update || can.delete ? h('td', { class: 'actions' },
          can.update && ENTRY_TYPES.includes(r.Transaction_Status) ? h('button', { class: 'btn small', onclick: () => openForm(r) }, 'Edit') : null,
          can.delete ? h('button', { class: 'btn small', onclick: () => remove(r) }, 'Delete') : null) : null));
    }
    pager(pagerBox, { page: res.page, pages: res.pages, total: res.total, noun: 'transactions', go: (p) => { state.page = p; load(); } });
  }

  async function copyLast() {
    const last = await latestEntry('/api/v1/fastag').catch(() => null);
    if (!last) { toast('No transaction entered yet', 'warn'); return; }
    const type = ['Toll', 'Tag fee', 'Toll correction', 'Recharge'].includes(last.Transaction_Status) ? last.Transaction_Status : 'Toll';
    openForm(null, { Vehicle_ID: last.Vehicle_ID, Transaction_Status: type, Plaza_Name: last.Plaza_Name, Plaza_Location: last.Plaza_Location, Amount: Math.abs(Number(last.Toll_Amount) || 0) || '', FASTag_Card_ID: last.FASTag_Card_ID });
  }

  function openForm(record, prefill) {
    const when = record ? String(record.Transaction_Date || '') : '';
    const rec = record ? {
      ...record, Transaction_Date: when.slice(0, 10), Transaction_Time: when.slice(11, 16) === '00:00' ? '' : when.slice(11, 16),
      Amount: Math.abs(Number(record.Toll_Amount) || 0), Transaction_Reference: String(record.Transaction_Reference || '').startsWith('MANUAL-') ? '' : record.Transaction_Reference,
    } : null;
    entryForm({
      title: record ? record.FASTag_Transaction_ID : 'FASTag transaction',
      record: rec,
      prefill,
      sticky: ['Transaction_Date', 'Vehicle_ID', 'Transaction_Status', 'FASTag_Card_ID'],
      fields: [
        { key: 'Transaction_Date', label: 'Date', type: 'date', required: true, value: todayIst() },
        { key: 'Transaction_Time', label: 'Time', type: 'time' },
        { key: 'Vehicle_ID', label: 'Vehicle no', type: 'select', required: true, options: vehicles.filter((v) => v.Status !== 'Inactive').map((v) => [v.Vehicle_ID, v.Vehicle_No]), missingLabel: (r) => r.Vehicle_No },
        { key: 'Transaction_Status', label: 'Type', type: 'select', required: true, options: ENTRY_TYPES.map((x) => [x, x]), value: 'Toll' },
        { key: 'Plaza_Name', label: 'Toll plaza', upper: true, max: 120, hint: 'Needed for a toll' },
        { key: 'Amount', label: 'Amount (₹)', type: 'number', step: '0.01', required: true, hint: 'Type it as a positive number' },
        { key: 'Plaza_Location', label: 'Plaza location', max: 120 },
        { key: 'Lane_ID', label: 'Lane', upper: true, max: 20 },
        { key: 'FASTag_Card_ID', label: 'FASTag / tag ID', upper: true, max: 40 },
        { key: 'Transaction_Reference', label: 'Bank reference', max: 60, hint: 'Optional – the same reference cannot be entered twice' },
        { key: 'Remarks', label: 'Remarks', type: 'textarea', wide: true },
      ],
      note: 'Toll correction and Recharge are money received and are saved as negative amounts, like the bank statement.',
      save: async (payload) => {
        const saved = record
          ? await api.patch(`/api/v1/fastag/${encodeURIComponent(record.FASTag_Transaction_ID)}`, { expectedVersion: record.Version, ...payload })
          : await api.post('/api/v1/fastag', payload);
        toast(record ? `${saved.FASTag_Transaction_ID} updated` : `Added ${saved.FASTag_Transaction_ID} · ${money(saved.Toll_Amount)}`);
        load();
      },
    });
  }

  async function remove(r) {
    if (!await confirmDialog('Delete FASTag transaction?', `${r.FASTag_Transaction_ID} – ${r.Vehicle_No}, ${money(r.Toll_Amount)}. It stays in the sheet marked as deleted. `, 'Delete')) return;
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

  const exportBtn = h('button', { class: 'btn' }, 'Export CSV');
  exportBtn.addEventListener('click', () => exportCsv(exportBtn));
  mount(outlet,
    h('header', { class: 'filter-bar' }, filterBar(filters, setRange)),
    h('div', { class: 'tbl-tools' }, h('h2', { class: 'sec-title grow' }, 'Transactions', h('small', {}, ' latest entered first')),
      exportBtn,
      can.create ? h('button', { class: 'btn', onclick: () => importStatements(load), title: 'Upload the monthly FASTag statement from the bank instead of typing every toll' }, 'Import statement') : null,
      can.create ? h('button', { class: 'btn', onclick: copyLast, title: 'Open a new transaction with the vehicle, plaza and amount of the last one entered' }, 'Copy last entry') : null,
      can.create ? h('button', { class: 'btn primary', onclick: () => openForm(null) }, 'Add entry') : null),
    busy,
    h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Date', 'Vehicle', 'Plaza', 'Type'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'), h('th', {}, 'Reference'), can.update || can.delete ? h('th', {}, '') : null)),
      tbody)),
    pagerBox,
    h('p', { class: 'note' }, 'FASTag totals by vehicle are in Reports. Amount: money spent is positive, money received (recharges, refunds) negative. FASTag expense = tolls + toll corrections + tag fees; recharges and transfers between tags are not counted. Saved in the FASTag_Transactions sheet.'));
  await load();
}

/**
 * Import statement: the bank's monthly FASTag statement (.xls download – really an HTML table – .xlsx or .csv).
 * Preview first, nothing is saved until "Import". Rows already imported (same Unique Transaction ID) and tolls
 * already typed in daily (same vehicle, date, type and amount) are skipped; the daily matches are listed.
 */
function importStatements(onDone) {
  const showMoney = auth.can('reports:read');
  const picker = h('input', { type: 'file', accept: '.xls,.xlsx,.html,.htm,.csv', multiple: true, 'aria-label': 'Choose statement files' });
  const status = h('div', { class: 'status', role: 'status' });
  const out = h('div', { class: 'import-out' });
  const previewBtn = h('button', { class: 'btn', type: 'button' }, 'Preview');
  const runBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Import');
  const dlg = h('dialog', { class: 'modal wide-modal', 'aria-label': 'Import FASTag statement' },
    h('h2', {}, 'Import FASTag statement'),
    h('p', {}, 'Choose the monthly FASTag statement downloaded from the bank (the .xls file as it comes, .xlsx or .csv). You can pick several months at once. ',
      'Nothing is saved until you press Import.'),
    h('ul', { class: 's' },
      h('li', {}, 'Rows already imported earlier (same Unique Transaction ID) are skipped, so a month can be uploaded again safely.'),
      h('li', {}, 'Tolls already typed in daily (same vehicle, date, type and amount) are skipped and listed below, so nothing is counted twice.'),
      h('li', {}, 'Vehicles not in the Vehicle master are saved but left out of the vehicle reports.')),
    h('div', { class: 'field' }, picker), status, out,
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Close'), previewBtn, runBtn));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  let files = [];
  picker.addEventListener('change', () => { files = [...picker.files]; runBtn.hidden = true; clear(out); status.textContent = ''; });

  async function go(dryRun) {
    if (!files.length) { status.className = 'status error'; status.textContent = 'Choose a statement file first.'; return; }
    previewBtn.disabled = true; runBtn.disabled = true; clear(out); status.className = 'status';
    const t = { rows: 0, toImport: 0, imported: 0, alreadyIn: 0, enteredDaily: 0, repeatedInFile: 0, outsideMaster: 0, unreadable: 0, totals: 0, expense: 0, firstDate: '', lastDate: '' };
    const daily = [];
    try {
      for (const [i, f] of files.entries()) {
        status.textContent = `${dryRun ? 'Checking' : 'Importing'} ${f.name} (${i + 1} of ${files.length})…`;
        const rows = await readTableFile(f);
        if (!rows.length) throw new Error(`${f.name}: no table found in the file`);
        const r = await api.post('/api/v1/fastag/import', { rows, file: f.name, dryRun });
        for (const k of Object.keys(t)) {
          if (typeof t[k] === 'number') t[k] += r[k] || 0;
        }
        if (r.firstDate && (!t.firstDate || r.firstDate < t.firstDate)) t.firstDate = r.firstDate;
        if (r.lastDate && r.lastDate > t.lastDate) t.lastDate = r.lastDate;
        daily.push(...(r.daily || []));
      }
      const line = (k, v, tone) => h('tr', {}, h('td', {}, k), h('td', { class: `num${tone ? ` tone-${tone}` : ''}` }, typeof v === 'number' ? formatNumber(v) : v));
      mount(out,
        h('table', { class: 'kv' }, h('tbody', {},
          line('Rows read', t.rows),
          line(dryRun ? 'New transactions to import' : 'Transactions imported', dryRun ? t.toImport : t.imported, 'good'),
          t.firstDate ? line('Dates', `${formatDate(t.firstDate)} – ${formatDate(t.lastDate)}`) : null,
          showMoney ? line('FASTag expense in the new rows (vehicle master)', money(t.expense)) : null,
          line('Already typed in daily (skipped)', t.enteredDaily, t.enteredDaily ? 'warn' : ''),
          line('Already imported earlier (skipped)', t.alreadyIn),
          t.repeatedInFile ? line('Repeated in the files (skipped)', t.repeatedInFile, 'warn') : null,
          t.outsideMaster ? line('Vehicle not in the Vehicle master (saved, not in reports)', t.outsideMaster, 'warn') : null,
          line('Total lines / unreadable rows', `${formatNumber(t.totals)} / ${formatNumber(t.unreadable)}`))),
        daily.length ? h('details', { open: daily.length <= 15 },
          h('summary', {}, `Statement rows already typed in daily (${formatNumber(daily.length)})`),
          h('div', { class: 'tbl-wrap scroll' }, h('table', {},
            h('thead', {}, h('tr', {}, ['Date', 'Vehicle', 'Type', 'Plaza', 'Daily entry', 'Bank txn ID'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Amount'))),
            h('tbody', {}, daily.map((d) => h('tr', {},
              h('td', { class: 'nowrap' }, formatDate(String(d.date).slice(0, 10))), h('td', { class: 'nowrap' }, d.vehicle), h('td', {}, d.status),
              h('td', {}, d.plaza || '—'), h('td', {}, d.dailyId), h('td', { class: 's' }, d.reference), h('td', { class: 'num' }, money(d.amount)))))))) : null);
      if (dryRun) {
        status.textContent = t.toImport ? 'Preview ready – nothing has been saved yet.' : 'Nothing new to import: everything in these files is already in OTMS.';
        runBtn.hidden = !t.toImport;
        runBtn.textContent = `Import ${formatNumber(t.toImport)} transactions`;
      } else {
        status.className = 'status ok';
        status.textContent = `Done. ${formatNumber(t.imported)} transactions imported.`;
        runBtn.hidden = true;
        onDone();
      }
    } catch (err) {
      status.className = 'status error';
      status.textContent = err.message;
    } finally { previewBtn.disabled = false; runBtn.disabled = false; }
  }
  previewBtn.addEventListener('click', () => go(true));
  runBtn.addEventListener('click', async () => {
    if (await confirmDialog('Import FASTag statement?', `${runBtn.textContent}. They are added to the FASTag sheet and recorded in the audit log.`, 'Import')) go(false);
  });
}
