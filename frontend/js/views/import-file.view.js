import { h, mount, clear, formatDate, formatNumber } from '../core/dom.js';
import { api } from '../core/api.js';
import { auth } from '../core/auth.js';
import { confirmDialog } from '../core/dialog.js';
import { readTableFile } from '../core/fileread.js';
import { downloadXlsx } from '../core/xlsx.js';
import { money } from './expense.parts.js';

/**
 * 30 Dec 2026 (audit priority 2): trips and fuel bills from an Excel / CSV file, with the same checks as the forms
 * (no duplicates, no overlapping KM, bill numbers, rate × litres, locked months, bills in approval).
 * Preview first – nothing is saved until "Import". This replaces pasting rows straight into the Google Sheet.
 */
const KINDS = {
  trips: {
    title: 'Import trips from Excel',
    noun: 'trips',
    url: '/api/v1/trips/import-file',
    poll: (id) => `/api/v1/trips/import-file/${encodeURIComponent(id)}`,
    template: 'OTMS trips import template',
    columns: ['Trip_Date', 'Vehicle_No', 'Driver_Name', 'Route_Name', 'Start_KM', 'Closing_KM', 'Trip_Type', 'Employees_Travelled', 'Start_Time', 'End_Time', 'Remarks'],
    dateCols: ['Trip_Date'], sep: '-',
    help: [
      'Use the template: one trip per row, Trip_Date as dd-mm-yyyy, Start_KM and Closing_KM as whole numbers.',
      'Trips already in OTMS (same vehicle, date and KM) are skipped, so the same file can be uploaded again safely.',
      'Rows with overlapping KM, missing or wrong values, future dates or a locked month are listed and not imported.',
    ],
  },
  fuel: {
    title: 'Import fuel bills from Excel',
    noun: 'fuel bills',
    url: '/api/v1/fuel/import-file',
    template: 'OTMS fuel import template',
    columns: ['DATE', 'VEHICLE NO', 'BUNK NAME', 'BILL NO', 'KM', 'OTHERS', 'RATE', 'LITRES', 'AMOUNT'],
    dateCols: ['DATE'], sep: '/',
    help: [
      'Use the template (the fuel sheet layout): DATE as dd/mm/yyyy, RATE × LITRES must equal AMOUNT (AMOUNT may be left blank).',
      'A bill number already entered for the same bunk and vehicle is skipped, so nothing is counted twice.',
      'Rows with wrong values, future dates or a locked month are listed and not imported.',
    ],
  },
};

// Excel keeps dates as day numbers (45996 = 5 Dec 2025): turn them back into dd-mm-yyyy before sending.
function excelDate(v, sep) {
  if (typeof v !== 'number' && !/^\d{5}(\.\d+)?$/.test(String(v).trim())) return v;
  const n = Number(v);
  if (n < 20000 || n > 80000) return v;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getUTCDate())}${sep}${p(d.getUTCMonth() + 1)}${sep}${d.getUTCFullYear()}`;
}

export function openFileImport(kind, onDone) {
  const k = KINDS[kind];
  const showMoney = auth.can('reports:read');
  const picker = h('input', { type: 'file', accept: '.xlsx,.csv', 'aria-label': `Choose the ${k.noun} file` });
  const status = h('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const out = h('div', { class: 'import-out' });
  const templateBtn = h('button', { class: 'btn', type: 'button' }, 'Download template');
  const previewBtn = h('button', { class: 'btn', type: 'button' }, 'Preview');
  const runBtn = h('button', { class: 'btn primary', type: 'button', hidden: true }, 'Import');
  const dlg = h('dialog', { class: 'modal wide-modal', 'aria-label': k.title },
    h('h2', {}, k.title),
    h('ul', { class: 's' }, k.help.map((t) => h('li', {}, t))),
    h('div', { class: 'field' }, h('label', {}, 'File (.xlsx or .csv)'), picker), status, out,
    h('div', { class: 'modal-actions' }, templateBtn, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Close'), previewBtn, runBtn));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();

  templateBtn.addEventListener('click', () => downloadXlsx(k.template, [{
    name: 'Import', title: k.template, meta: [k.help[0]], head: k.columns, rows: [], types: k.columns.map(() => 'text'),
  }]));

  let rows = null;
  let file = null;
  picker.addEventListener('change', () => { rows = null; file = picker.files[0] || null; runBtn.hidden = true; clear(out); status.textContent = ''; status.className = 'status'; });

  async function send(dryRun) {
    if (kind === 'fuel') return api.post(k.url, { rows, file: file.name, dryRun });
    let job = await api.post(k.url, { rows, file: file.name, dryRun });
    while (job.state === 'running') {
      status.textContent = `${job.phase || 'Working'}${job.progress && job.progress.total ? ` – ${formatNumber(job.progress.done)} of ${formatNumber(job.progress.total)}` : ''}…`;
      await new Promise((r) => setTimeout(r, 800)); // eslint-disable-line no-await-in-loop
      job = await api.get(k.poll(job.id)); // eslint-disable-line no-await-in-loop
    }
    if (job.state === 'failed') throw new Error((job.error && job.error.message) || 'The import stopped.');
    return job.summary;
  }

  function show(s, dryRun) {
    const line = (label, v, tone) => h('tr', {}, h('td', {}, label), h('td', { class: `num${tone ? ` tone-${tone}` : ''}` }, typeof v === 'number' ? formatNumber(v) : v));
    const n = dryRun ? s.toImport : s.imported;
    const rowsTable = kind === 'trips'
      ? [line('Rows read', s.sourceRows),
        line(dryRun ? 'Trips to import' : 'Trips imported', n, 'good'),
        s.firstDate ? line('Dates', `${formatDate(s.firstDate)} – ${formatDate(s.lastDate)}`) : null,
        s.totalKm ? line('Total KM in the new trips', s.totalKm) : null,
        line('Already in OTMS (skipped)', s.alreadyInOtms),
        line('Repeated or overlapping KM (not imported)', (s.duplicates || 0) + (s.overlaps || 0), (s.duplicates || s.overlaps) ? 'warn' : ''),
        line('Rows with a problem (not imported)', s.invalid, s.invalid ? 'bad' : ''),
        s.driverNotLinked ? line('Driver name not found in the Driver master (saved without Driver ID)', s.driverNotLinked, 'warn') : null,
        s.vehicleNotInMaster ? line('Vehicle not in the Vehicle master (saved, not in reports)', s.vehicleNotInMaster, 'warn') : null]
      : [line('Rows read', s.sourceRows),
        line(dryRun ? 'Fuel bills to import' : 'Fuel bills imported', n, 'good'),
        s.firstDate ? line('Dates', `${formatDate(s.firstDate)} – ${formatDate(s.lastDate)}`) : null,
        s.litres ? line('Litres in the new bills', s.litres) : null,
        showMoney && s.amount ? line('Amount in the new bills', money(s.amount)) : null,
        line('Already in OTMS (skipped)', s.alreadyIn),
        line('Repeated bill numbers (not imported)', s.repeated, s.repeated ? 'warn' : ''),
        line('Rows with a problem (not imported)', s.invalid, s.invalid ? 'bad' : ''),
        s.outsideMaster ? line('Vehicle not in the Vehicle master (saved, not in reports)', s.outsideMaster, 'warn') : null];
    const review = s.review || [];
    const cols = kind === 'trips'
      ? [['Row', 'Source_Row'], ['Date', 'Trip_Date'], ['Vehicle', 'Vehicle_No'], ['Driver', 'Driver_Name'], ['Start KM', 'Start_KM'], ['Closing KM', 'Closing_KM'], ['Problem', 'Problem'], ['Clashes with', 'Clashes_With']]
      : [['Row', 'Source_Row'], ['Date', 'Date'], ['Vehicle', 'Vehicle_No'], ['Bunk', 'Bunk'], ['Bill no', 'Bill_No'], ['Litres', 'Litres'], ['Problem', 'Problem']];
    mount(out,
      h('table', { class: 'kv' }, h('tbody', {}, rowsTable)),
      review.length ? h('details', { open: review.length <= 20 },
        h('summary', {}, `Rows not imported (${formatNumber(review.length)}) – correct them in the file and upload it again`),
        h('div', { class: 'tbl-wrap scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, cols.map(([t]) => h('th', {}, t)))),
          h('tbody', {}, review.map((r) => h('tr', {}, cols.map(([, key]) => h('td', { class: key === 'Problem' ? 'bad' : null }, String(r[key] ?? ''))))))))) : null);
  }

  async function go(dryRun) {
    if (!file) { status.className = 'status error'; status.textContent = 'Choose a file first.'; return; }
    previewBtn.disabled = true; runBtn.disabled = true; templateBtn.disabled = true; status.className = 'status';
    try {
      if (!rows) {
        status.textContent = `Reading ${file.name}…`;
        rows = (await readTableFile(file)).map((r) => {
          const o = { ...r };
          for (const c of k.dateCols) if (c in o) o[c] = excelDate(o[c], k.sep);
          return o;
        });
        if (!rows.length) throw new Error(`${file.name}: no rows found. Use the template and keep the column names in the first row.`);
      }
      status.textContent = dryRun ? 'Checking every row…' : 'Importing…';
      const s = await send(dryRun);
      show(s, dryRun);
      if (dryRun) {
        status.textContent = s.toImport ? 'Preview ready – nothing has been saved yet.' : `Nothing to import: no new ${k.noun} in this file.`;
        runBtn.hidden = !s.toImport;
        runBtn.textContent = `Import ${formatNumber(s.toImport)} ${k.noun}`;
      } else {
        status.className = 'status ok';
        status.textContent = `Done. ${formatNumber(s.imported)} ${k.noun} imported and recorded in the audit log.`;
        runBtn.hidden = true;
        onDone();
      }
    } catch (err) {
      status.className = 'status error';
      status.textContent = err.message;
    } finally { previewBtn.disabled = false; runBtn.disabled = false; templateBtn.disabled = false; }
  }
  previewBtn.addEventListener('click', () => go(true));
  runBtn.addEventListener('click', async () => {
    if (await confirmDialog(k.title, `${runBtn.textContent}? They are added with new IDs and recorded in the audit log.`, 'Import')) go(false);
  });
}
